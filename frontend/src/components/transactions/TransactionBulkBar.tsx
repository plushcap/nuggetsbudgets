import React, { useId, useState } from 'react';
import { toast } from 'react-hot-toast';
import { Button, Dialog, DropdownMenu, Flex, Text } from '@radix-ui/themes';
import { Lock } from 'lucide-react';
import { BULK_TAG_MAX_TAGS, BULK_TAG_MAX_TRANSACTIONS, transactionReviewStatus } from '@nuggets/shared';
import type { BudgetItem, Tag, Transaction, User } from '../../services/api';
import { isSessionExpiredError } from '../../services/api/base';
import { useApplyTagsToTransactionsMutation, useBulkUpdateTransactionsMutation } from '../../hooks/queries';
import { apiErrorMessage } from '../../utils/errors';
import { bothSidesRefusal } from '../../utils/savingsMoves';
import { logger } from '../../utils/logger';
import { personName } from '../../utils/personName';
import RadixBudgetItemSelector from '../RadixBudgetItemSelector';
import TagSelector from '../TagSelector';
import { SMALL_TEXT } from '../templateStyles';
import { isLockedByClosedPeriod } from './transactionRows';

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

/** That `n` selected rows are a closed budget period's, which review and the budget item leave as they are. */
const closedSentence = (n: number): string =>
  `${count(n)} in a closed budget period ${n === 1 ? 'stays as it is' : 'stay as they are'}.`;

/** A change's message, with the rows of a closed budget period it left out (when it left any). */
const withSkipped = (message: string, lockedCount: number): string =>
  lockedCount === 0 ? message : `${message}. ${closedSentence(lockedCount)}`;

/**
 * What can be done to the selected transactions at once: mark them reviewed, give them a
 * budget item, assign them to someone, tag them. It shows while any row is selected; each
 * action says how many it changed and clears the selection.
 *
 * Rows a closed budget period locks (the list's `closed_period_name`) keep their review status
 * and budget item, and the server refuses a request that names one. So those two actions go to
 * the other rows and say how many were left out, as a split's are from "Set budget item"; with
 * nothing but locked rows selected they are off, with the reason. Assigning and tagging take
 * every row: a closed period doesn't hold those.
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

  // A closed budget period's rows keep their review status and their budget item.
  const open = selected.filter((transaction) => !isLockedByClosedPeriod(transaction));
  const lockedCount = selected.length - open.length;
  // A split parent's budget items are on its splits: the server keeps its own empty.
  const withoutSplits = open.filter((transaction) => !transaction.is_split_parent);
  const splitCount = open.length - withoutSplits.length;
  const lockedNoteId = useId();

  const fail = (error: unknown, fallback: string) => {
    // An expired session has its own message (AuthContext); don't add a second.
    if (isSessionExpiredError(error)) return;
    logger.error({ err: error, selected: selected.length }, fallback);
    // Both sides of one savings move given a budget item: said as that, not as the server's
    // words for a side whose other side was filed before.
    toast.error(bothSidesRefusal(error, selected.map((transaction) => transaction.uuid)) ?? apiErrorMessage(error, fallback));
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
    update(
      open,
      { review_status: transactionReviewStatus.enum.reviewed },
      (n) => withSkipped(`${count(n)} marked as reviewed`, lockedCount),
      'Failed to mark the transactions as reviewed',
    );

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
        return withSkipped(name ? `Budget item of ${count(n)} set to ${name}` : `Budget item of ${count(n)} cleared`, lockedCount);
      },
      'Failed to set the budget item',
    );

  const applyTags = async () => {
    if (chosenTags.length === 0) return;
    // What one request takes; a page of transactions is well under it.
    if (selected.length > BULK_TAG_MAX_TRANSACTIONS || chosenTags.length > BULK_TAG_MAX_TAGS) {
      toast.error(`Tag at most ${BULK_TAG_MAX_TRANSACTIONS} transactions with at most ${BULK_TAG_MAX_TAGS} tags at a time`);
      return;
    }
    const names = chosenTags.map((tag) => tag.name).join(', ');
    try {
      // One request for all of them: every one is tagged, or none is. A tag a transaction
      // already has stays, so the whole selection is sent.
      const { added } = await applyTagsTo.mutateAsync([selected.map((transaction) => transaction.uuid), chosenTags.map((tag) => tag.uuid)]);
      setChosenTags([]);
      finish(added === 0 ? `${count(selected.length)} already tagged ${names}` : `${count(selected.length)} tagged ${names}`);
    } catch (error) {
      fail(error, 'Failed to apply the tags. Nothing was tagged.');
    }
  };

  return (
    <Flex align="center" gap="2" wrap="wrap" role="group" aria-label="Selected transactions">
      <Text weight="medium" className={SMALL_TEXT} aria-live="polite">
        {selected.length} selected
      </Text>
      <Button
        type="button"
        size="2"
        variant="soft"
        color="gold"
        disabled={busy || open.length === 0}
        {...(lockedCount > 0 ? { 'aria-describedby': lockedNoteId } : {})}
        onClick={markReviewed}
      >
        Mark reviewed
      </Button>
      <Button
        type="button"
        size="2"
        variant="soft"
        color="gray"
        disabled={busy || open.length === 0}
        {...(lockedCount > 0 ? { 'aria-describedby': lockedNoteId } : {})}
        onClick={() => setDialog('budgetItem')}
      >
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
      {lockedCount > 0 && (
        <Flex as="span" id={lockedNoteId} align="center" gap="1" width="100%" className={`${SMALL_TEXT} text-[var(--gray-11)]`} data-locked-note="">
          <Lock size={13} aria-hidden="true" className="shrink-0" />
          <Text as="span">
            {closedSentence(lockedCount)} Mark reviewed and Set budget item leave {lockedCount === 1 ? 'it' : 'them'} out; assigning and tagging still apply.
          </Text>
        </Flex>
      )}

      <Dialog.Root open={dialog === 'budgetItem'} onOpenChange={(open) => !open && setDialog(null)}>
        <Dialog.Content maxWidth="450px">
          <Dialog.Title>Set budget item</Dialog.Title>
          <Dialog.Description size="2" color="gray" mb="4">
            For {count(withoutSplits.length)}.
            {lockedCount > 0 && ` ${closedSentence(lockedCount)}`}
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
