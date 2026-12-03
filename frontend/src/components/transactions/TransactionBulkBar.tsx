import React, { useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { Button, Dialog, DropdownMenu, Flex, Select, Text } from '@radix-ui/themes';
import { Lock } from 'lucide-react';
import { BUDGET_PERIOD_CLOSED_CODE, BULK_TAG_MAX_TAGS, BULK_TAG_MAX_TRANSACTIONS, transactionReviewStatus } from '@nuggets/shared';
import type { BudgetItem, BudgetPeriod, Tag, Transaction, TransactionBulkEdit, User } from '../../services/api';
import { isSessionExpiredError } from '../../services/api/base';
import { useApplyTagsToTransactionsMutation, useBulkUpdateTransactionsMutation } from '../../hooks/queries';
import { budgetKeys } from '../../hooks/queries/keys';
import { assignablePeriods, periodOptionLabel } from '../../utils/budgetPeriods';
import { apiErrorMessage, errorCode } from '../../utils/errors';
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
  /** The ledger's budget periods: the Edit dialog offers the open ones. */
  budgetPeriods: BudgetPeriod[];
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
 * That `n` selected rows are split, which the Edit dialog leaves as they are: their budget items
 * are on their splits, and moving a split transaction's own period would leave its splits behind.
 */
const splitSentence = (n: number): string =>
  n === 1
    ? `${count(n)} is split and stays as it is: its budget items are on its splits.`
    : `${count(n)} are split and stay as they are: their budget items are on their splits.`;

/** What the Edit dialog sets a field to: `null` keeps each transaction's own; `{ id: null }` clears it. */
type FieldChange = { id: number | null } | null;

/** The period picker's choices that aren't a period. */
const KEEP = 'keep';
const NONE = 'none';

/**
 * What can be done to the selected transactions at once: mark them reviewed, edit their budget
 * period and budget item, assign them to someone, tag them. It shows while any row is selected;
 * each action says how many it changed and clears the selection.
 *
 * Rows a closed budget period locks (the list's `closed_period_name`) keep their review status,
 * budget period and budget item, and the server refuses a request that names one. So Mark
 * reviewed and Edit go to the other rows and say how many were left out, as Edit leaves out the
 * split ones; with nothing but locked rows selected they are off, with the reason. Assigning and
 * tagging take every row: a closed period doesn't hold those.
 */
const TransactionBulkBar: React.FC<TransactionBulkBarProps> = ({ selected, budgetPeriods, budgetItems, users, tags, onDone, onUpdated }) => {
  const periodLabelId = useId();
  const itemLabelId = useId();
  const tagLabelId = useId();
  const queryClient = useQueryClient();
  const bulkUpdate = useBulkUpdateTransactionsMutation();
  const applyTagsTo = useApplyTagsToTransactionsMutation();
  const [dialog, setDialog] = useState<'edit' | 'tags' | null>(null);
  const [periodChange, setPeriodChange] = useState<FieldChange>(null);
  const [itemChange, setItemChange] = useState<FieldChange>(null);
  const [chosenTags, setChosenTags] = useState<Tag[]>([]);
  const tagging = applyTagsTo.isPending;
  const busy = bulkUpdate.isPending || tagging;

  // A closed budget period's rows keep their review status, budget period and budget item.
  const open = selected.filter((transaction) => !isLockedByClosedPeriod(transaction));
  const lockedCount = selected.length - open.length;
  // A split parent's budget items and their periods are on its splits (the server keeps its own
  // item empty), so Edit leaves it out: moving its own period alone would leave its splits behind.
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
    // A period closed since the list was read: fetch the periods again, so the Edit dialog
    // stops offering it.
    if (errorCode(error) === BUDGET_PERIOD_CLOSED_CODE) void queryClient.invalidateQueries({ queryKey: budgetKeys.periods() });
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

  const openEdit = () => {
    // Every field starts at "Keep as is".
    setPeriodChange(null);
    setItemChange(null);
    setDialog('edit');
  };

  const saveEdit = () => {
    const updates: TransactionBulkEdit = {};
    const changes: string[] = [];
    if (periodChange) {
      updates.budget_period_id = periodChange.id;
      const name = budgetPeriods.find((period) => period.id === periodChange.id)?.name;
      changes.push(name ? `budget period ${name}` : 'no budget period');
    }
    if (itemChange) {
      updates.budget_item_id = itemChange.id;
      const name = budgetItems.find((item) => item.id === itemChange.id)?.name;
      changes.push(name ? `budget item ${name}` : 'no budget item');
    }
    if (changes.length === 0) return;
    return update(
      withoutSplits,
      updates,
      (n) => {
        const message = withSkipped(`${count(n)} updated: ${changes.join(', ')}`, lockedCount);
        return splitCount === 0 ? message : `${message}${lockedCount === 0 ? '.' : ''} ${splitSentence(splitCount)}`;
      },
      'Failed to update the transactions',
    );
  };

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
        aria-label="Edit selected transactions"
        onClick={openEdit}
      >
        Edit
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
            {closedSentence(lockedCount)} Mark reviewed and Edit leave {lockedCount === 1 ? 'it' : 'them'} out; assigning and tagging still apply.
          </Text>
        </Flex>
      )}

      <Dialog.Root open={dialog === 'edit'} onOpenChange={(open) => !open && setDialog(null)}>
        <Dialog.Content maxWidth="450px">
          <Dialog.Title>Edit transactions</Dialog.Title>
          <Dialog.Description size="2" color="gray" mb="4">
            {withoutSplits.length > 0 && `Changes what you choose on ${count(withoutSplits.length)}; a field left as it is keeps each one's own.`}
            {lockedCount > 0 && ` ${closedSentence(lockedCount)}`}
            {splitCount > 0 && ` ${splitSentence(splitCount)}`}
          </Dialog.Description>
          <Flex direction="column" gap="4">
            <Flex direction="column" gap="2">
              <Text id={periodLabelId} weight="medium" className={SMALL_TEXT}>
                Budget period
              </Text>
              {/* The open periods: the server refuses to file anything under a closed one. */}
              <Select.Root
                value={periodChange ? (periodChange.id === null ? NONE : String(periodChange.id)) : KEEP}
                onValueChange={(value) => setPeriodChange(value === KEEP ? null : { id: value === NONE ? null : Number(value) })}
              >
                <Select.Trigger aria-labelledby={periodLabelId} />
                <Select.Content position="popper">
                  <Select.Item value={KEEP}>Keep as is</Select.Item>
                  <Select.Item value={NONE}>No budget period</Select.Item>
                  <Select.Separator />
                  {assignablePeriods(budgetPeriods).map((period) => (
                    <Select.Item key={period.id} value={String(period.id)}>
                      {periodOptionLabel(period)}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            </Flex>
            <Flex direction="column" gap="2">
              <Text id={itemLabelId} weight="medium" className={SMALL_TEXT}>
                Budget item
              </Text>
              <RadixBudgetItemSelector
                aria-labelledby={itemLabelId}
                value={itemChange?.id ?? null}
                onChange={(id) => setItemChange({ id })}
                keep={{ label: 'Keep as is', active: itemChange === null, onSelect: () => setItemChange(null) }}
                budgetItems={budgetItems}
                placeholder="No budget item"
              />
            </Flex>
          </Flex>
          <Flex gap="2" justify="end" mt="5">
            <Button type="button" size="2" variant="soft" color="gray" onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="2"
              loading={bulkUpdate.isPending}
              disabled={withoutSplits.length === 0 || (periodChange === null && itemChange === null)}
              onClick={() => void saveEdit()}
            >
              Save changes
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
