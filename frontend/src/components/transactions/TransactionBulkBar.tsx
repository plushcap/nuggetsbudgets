import React, { useId, useState } from 'react';
import { toast } from 'react-hot-toast';
import { Button, Dialog, DropdownMenu, Flex, Text } from '@radix-ui/themes';
import { transactionReviewStatus } from '@nuggets/shared';
import type { BudgetItem, Tag, Transaction, User } from '../../services/api';
import { isSessionExpiredError } from '../../services/api/base';
import { useApplyTagsToTransactionsMutation, useBulkUpdateTransactionsMutation } from '../../hooks/queries';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { personName } from '../../utils/personName';
import RadixBudgetItemSelector from '../RadixBudgetItemSelector';
import TagSelector from '../TagSelector';
import { SMALL_TEXT } from '../templateStyles';

interface TransactionBulkBarProps {
  /** The selected transactions of the page shown. */
  selected: Transaction[];
  budgetItems: BudgetItem[];
  users: User[];
  /** The tags that may be applied (the active ones). */
  tags: Tag[];
  /** Called once a change has been made, to clear the selection. */
  onDone: () => void;
  /** Called after a change saves (the lists that use React Query refresh on their own). */
  onUpdated?: (() => void) | undefined;
}

const count = (n: number): string => `${n} ${n === 1 ? 'transaction' : 'transactions'}`;

/**
 * What can be done to the selected transactions at once: mark them reviewed, give them a
 * budget item, assign them to someone, tag them. It shows while any row is selected; each
 * action says how many it changed and clears the selection.
 */
const TransactionBulkBar: React.FC<TransactionBulkBarProps> = ({ selected, budgetItems, users, tags, onDone, onUpdated }) => {
  const itemLabelId = useId();
  const tagLabelId = useId();
  const bulkUpdate = useBulkUpdateTransactionsMutation();
  const applyTagsTo = useApplyTagsToTransactionsMutation();
  const [dialog, setDialog] = useState<'budgetItem' | 'tags' | null>(null);
  const [budgetItemId, setBudgetItemId] = useState<number | null>(null);
  const [chosenTags, setChosenTags] = useState<Tag[]>([]);
  const tagging = applyTagsTo.isPending;
  const busy = bulkUpdate.isPending || tagging;

  // A split parent's budget items are on its splits: the server keeps its own empty.
  const withoutSplits = selected.filter((transaction) => !transaction.is_split_parent);
  const splitCount = selected.length - withoutSplits.length;

  const fail = (error: unknown, fallback: string) => {
    // An expired session has its own message (AuthContext); don't add a second.
    if (isSessionExpiredError(error)) return;
    logger.error({ err: error, selected: selected.length }, fallback);
    toast.error(apiErrorMessage(error, fallback));
  };

  const finish = (message: string) => {
    toast.success(message);
    setDialog(null);
    onUpdated?.();
    onDone();
  };

  const update = async (rows: Transaction[], updates: Parameters<typeof bulkUpdate.mutateAsync>[0][1], done: (updated: number) => string, failure: string) => {
    if (rows.length === 0) return;
    try {
      const result = await bulkUpdate.mutateAsync([rows.map((transaction) => transaction.uuid), updates]);
      finish(done(result.updated));
    } catch (error) {
      fail(error, failure);
    }
  };

  const markReviewed = () =>
    update(selected, { review_status: transactionReviewStatus.enum.reviewed }, (n) => `${count(n)} marked as reviewed`, 'Failed to mark the transactions as reviewed');

  const assign = (user: User | null) =>
    update(
      selected,
      { assigned_to: user ? user.id : null },
      (n) => (user ? `${count(n)} assigned to ${personName(user)}` : `${count(n)} unassigned`),
      'Failed to assign the transactions',
    );

  const setBudgetItem = () =>
    update(
      withoutSplits,
      { budget_item_id: budgetItemId },
      (n) => {
        const name = budgetItems.find((item) => item.id === budgetItemId)?.name;
        return name ? `Budget item of ${count(n)} set to ${name}` : `Budget item of ${count(n)} cleared`;
      },
      'Failed to set the budget item',
    );

  const applyTags = async () => {
    if (chosenTags.length === 0) return;
    // Each selected transaction and each chosen tag it doesn't carry yet.
    const pairs = selected.flatMap((transaction) =>
      chosenTags
        .filter((tag) => !transaction.tags?.some((existing) => existing.id === tag.id))
        .map((tag): [string, string] => [transaction.uuid, tag.uuid]),
    );
    const { failed, lastError } = await applyTagsTo.mutateAsync(pairs);
    if (failed > 0) {
      fail(lastError, 'Failed to apply a tag');
      return;
    }
    const names = chosenTags.map((tag) => tag.name).join(', ');
    setChosenTags([]);
    finish(`${count(selected.length)} tagged ${names}`);
  };

  return (
    <Flex align="center" gap="2" wrap="wrap" role="group" aria-label="Selected transactions">
      <Text weight="medium" className={SMALL_TEXT} aria-live="polite">
        {selected.length} selected
      </Text>
      <Button type="button" size="2" variant="soft" color="gold" disabled={busy} onClick={markReviewed}>
        Mark reviewed
      </Button>
      <Button type="button" size="2" variant="soft" color="gray" disabled={busy} onClick={() => setDialog('budgetItem')}>
        Set budget item
      </Button>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          <Button type="button" size="2" variant="soft" color="gray" disabled={busy}>
            Assign
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          {users.map((user) => (
            <DropdownMenu.Item key={user.id} onSelect={() => void assign(user)}>
              {personName(user)}
            </DropdownMenu.Item>
          ))}
          {users.length > 0 && <DropdownMenu.Separator />}
          <DropdownMenu.Item onSelect={() => void assign(null)}>Unassign</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <Button type="button" size="2" variant="soft" color="gray" disabled={busy || tags.length === 0} onClick={() => setDialog('tags')}>
        Tag
      </Button>
      {/* Named in full: the filter row it sits in has a "Clear" of its own, for the filters. */}
      <Button type="button" size="2" variant="ghost" disabled={busy} onClick={onDone}>
        Clear selection
      </Button>

      <Dialog.Root open={dialog === 'budgetItem'} onOpenChange={(open) => !open && setDialog(null)}>
        <Dialog.Content maxWidth="450px">
          <Dialog.Title>Set budget item</Dialog.Title>
          <Dialog.Description size="2" color="gray" mb="4">
            For {count(withoutSplits.length)}.
            {splitCount > 0 && ` ${count(splitCount)} ${splitCount === 1 ? 'is' : 'are'} split and ${splitCount === 1 ? 'keeps' : 'keep'} the items on ${splitCount === 1 ? 'its' : 'their'} splits.`}
          </Dialog.Description>
          <Flex direction="column" gap="2">
            <Text id={itemLabelId} weight="medium" className={SMALL_TEXT}>
              Budget item
            </Text>
            <RadixBudgetItemSelector
              aria-labelledby={itemLabelId}
              value={budgetItemId}
              onChange={setBudgetItemId}
              budgetItems={budgetItems}
              placeholder="No budget item"
            />
          </Flex>
          <Flex gap="2" justify="end" mt="5">
            <Button type="button" size="2" variant="soft" color="gray" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button type="button" size="2" loading={bulkUpdate.isPending} disabled={withoutSplits.length === 0} onClick={() => void setBudgetItem()}>
              {budgetItemId === null ? 'Clear budget item' : 'Set budget item'}
            </Button>
          </Flex>
        </Dialog.Content>
      </Dialog.Root>

      <Dialog.Root open={dialog === 'tags'} onOpenChange={(open) => !open && setDialog(null)}>
        <Dialog.Content maxWidth="450px">
          <Dialog.Title>Tag transactions</Dialog.Title>
          <Dialog.Description size="2" color="gray" mb="4">
            Adds the tags you choose to {count(selected.length)}. Tags they already have stay.
          </Dialog.Description>
          <Flex direction="column" gap="2">
            <Text id={tagLabelId} weight="medium" className={SMALL_TEXT}>
              Tags
            </Text>
            <TagSelector aria-labelledby={tagLabelId} selectedTags={chosenTags} tags={tags} onChange={setChosenTags} placeholder="Search tags..." />
          </Flex>
          <Flex gap="2" justify="end" mt="5">
            <Button type="button" size="2" variant="soft" color="gray" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button type="button" size="2" loading={tagging} disabled={chosenTags.length === 0} onClick={() => void applyTags()}>
              Apply tags
            </Button>
          </Flex>
        </Dialog.Content>
      </Dialog.Root>
    </Flex>
  );
};

export default TransactionBulkBar;
