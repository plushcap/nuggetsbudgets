import { useState } from 'react';
import toast from 'react-hot-toast';
import { transactionCategorySource, type TransactionSplitChild, type TransactionTag, type TransactionWithSplits } from '@nuggets/shared';
import { useSplitTransactionMutation, useUnsplitTransactionMutation } from '../../hooks/queries';
import type { UseConfirmationReturn } from '../../hooks/useConfirmation';
import type { SplitItem } from '../../services/api/transactions';
import { toCents } from '../../utils/currency';
import { logger } from '../../utils/logger';
import { localMediumDate } from '../../utils/dateUtils';
import { errorMessage } from '../../utils/errors';

/**
 * A split's category that stays (a person's, or one a one-way rule gave, which stays as a
 * person's does even once the rule no longer matches): the one the editor shows as chosen. A
 * two-way rule's, or its budget item's, is "Automatic".
 */
const chosenByHand = (child: TransactionSplitChild): boolean => child.category_source === transactionCategorySource.enum.manual;

/** What the editor sets on a split, its amount positive. */
interface SplitFields {
  amount: number;
  budget_item_id: number | null;
  budget_period_id: number | null;
  tags: TransactionTag[];
  category_uuid: string | null;
}

/** A split in the editor's list. */
export interface PendingSplit extends SplitFields {
  /** A split the transaction has: its uuid, and its fields as the editing began. None for a new one. */
  kept?: { uuid: string; was: SplitFields };
}

const tagIdsOf = (split: SplitFields): number[] => split.tags.map((tag) => tag.id);
const sameIds = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((id) => b.includes(id));

/**
 * A split as a save sends it, `sign`ed as its transaction is. One the transaction has goes by its
 * uuid, with its amount and only what was changed here, so the server changes it in place and the
 * rest of it stays.
 */
function toSplitItem({ kept, ...split }: PendingSplit, sign: 1 | -1): SplitItem {
  const amount = sign * Math.abs(split.amount);
  const { budget_item_id, budget_period_id, category_uuid } = split;
  if (!kept) return { amount, budget_item_id, budget_period_id, tag_ids: tagIdsOf(split), category_uuid };
  const { uuid, was } = kept;
  return {
    uuid,
    amount,
    ...(budget_item_id !== was.budget_item_id && { budget_item_id }),
    ...(budget_period_id !== was.budget_period_id && { budget_period_id }),
    ...(!sameIds(tagIdsOf(split), tagIdsOf(was)) && { tag_ids: tagIdsOf(split) }),
    ...(category_uuid !== was.category_uuid && { category_uuid }),
  };
}

/**
 * What to say before the splits `removed` go: the bills they paid, which lose the payment (a bill
 * can't count the whole transaction for one split of it). Null when they paid none.
 */
function billsLosingPayment(removed: readonly TransactionSplitChild[]): string | null {
  const bills = removed.flatMap(({ paid_bill: bill }) => (bill ? [`${bill.name}, due ${localMediumDate(bill.due_date)}`] : []));
  if (bills.length === 0) return null;
  return bills.length === 1
    ? `${bills[0]}, was paid by a split this removes. It will show as unpaid unless another payment covers it.`
    : `These bills were paid by splits this removes, and will show as unpaid unless another payment covers them:\n\n${bills.join('\n')}`;
}

interface SplitEditorOptions {
  transaction: TransactionWithSplits;
  confirmAsync: UseConfirmationReturn['confirmAsync'];
  /** Runs a write with the page's buttons waiting (useTransactionEditor). */
  whileSaving: (write: () => Promise<void>) => Promise<void>;
}

/**
 * The detail page's split editor: a transaction's splits are added, changed and removed one at a
 * time, each a positive amount, a budget item, a category and tags, until they add up to the
 * transaction; and Unsplit.
 *
 * A split the transaction has is changed in place, so its notes, links and whatever isn't
 * changed here stay ({@link toSplitItem}). Before one that paid a bill goes, removed or unsplit, the
 * person is told which bill loses its payment. Splits whose tags or categories the page doesn't have
 * aren't edited: a production build keeps an answer that didn't match its schema, and one
 * without them would show none, and drop them once its tags were changed.
 */
export function useSplitEditor({ transaction, confirmAsync, whileSaving }: SplitEditorOptions) {
  const splitMutation = useSplitTransactionMutation();
  const unsplitMutation = useUnsplitTransactionMutation();

  const [isEditing, setIsEditing] = useState(false);
  const [pendingSplits, setPendingSplits] = useState<PendingSplit[]>([]);
  /** The listed split the form is changing; null while it is for a new one. */
  const [changing, setChanging] = useState<number | null>(null);
  const [newAmount, setNewAmount] = useState('');
  const [newBudgetItem, setNewBudgetItem] = useState<number | null>(null);
  const [newTags, setNewTags] = useState<TransactionTag[]>([]);
  const [newCategory, setNewCategory] = useState<string | null>(null);

  /** Empty the form, ready for a new split. */
  const resetNewSplit = () => {
    setChanging(null);
    setNewAmount('');
    setNewBudgetItem(null);
    setNewTags([]);
    setNewCategory(null);
  };

  /** Start editing: the splits there are (none for a transaction not split yet). */
  const start = () => {
    // The split answer's type: a split there may come without its tags.
    const children: TransactionSplitChild[] = transaction.split_children ?? [];
    if (children.some((child) => child.tags === undefined || child.category_source === undefined)) {
      toast.error("This transaction's splits came without their tags or categories, so editing them now would drop them. Reload the page and try again.");
      return;
    }
    setPendingSplits(
      children.map((child) => {
        const was: SplitFields = {
          amount: Math.abs(child.amount),
          budget_item_id: child.budget_item_id || null,
          budget_period_id: child.budget_period_id || null,
          tags: child.tags ?? [],
          category_uuid: chosenByHand(child) ? (child.category_uuid ?? null) : null,
        };
        return { ...was, kept: { uuid: child.uuid, was } };
      }),
    );
    setIsEditing(true);
  };

  /** Put the listed split `index` in the form, to change it in its place. */
  const changeSplit = (index: number) => {
    const split = pendingSplits[index];
    if (!split) return;
    setChanging(index);
    setNewAmount(String(split.amount));
    setNewBudgetItem(split.budget_item_id);
    setNewTags(split.tags);
    setNewCategory(split.category_uuid);
  };

  /** Put the split in the form in the list: a new one last, one being changed in its place. */
  const addSplit = () => {
    // Above zero, which NaN (text the box can't read) isn't.
    if (!(parseFloat(newAmount) > 0)) {
      toast.error('Please enter a valid amount');
      return;
    }
    const before = changing === null ? undefined : pendingSplits[changing];
    const split: PendingSplit = {
      ...before,
      amount: parseFloat(newAmount),
      budget_item_id: newBudgetItem,
      // A split keeps its period; one filed under another budget item needs one, or the budget doesn't count it.
      budget_period_id:
        before && (before.budget_period_id !== null || newBudgetItem === before.budget_item_id) ? before.budget_period_id : transaction.budget_period_id || null,
      tags: newTags,
      category_uuid: newCategory,
    };
    setPendingSplits(before ? pendingSplits.map((each) => (each === before ? split : each)) : [...pendingSplits, split]);
    resetNewSplit();
  };

  const removeSplit = (index: number) => {
    setPendingSplits(pendingSplits.filter((_, i) => i !== index));
  };

  // Added in whole cents: the splits must match the amount to the cent.
  const totalCents = pendingSplits.reduce((sum, split) => sum + toCents(split.amount), 0);
  const remainingCents = Math.abs(toCents(transaction.amount || 0)) - totalCents;
  // Not while one is being changed: the save would leave out what is in the form.
  const canSave = remainingCents === 0 && pendingSplits.length >= 2 && changing === null;

  /** Save the listed splits as the transaction's. */
  const save = async () => {
    if (!canSave) return;
    const keptUuids = pendingSplits.map((split) => split.kept?.uuid);
    const losing = billsLosingPayment((transaction.split_children ?? []).filter((child) => !keptUuids.includes(child.uuid)));
    if (losing !== null) {
      const confirmed = await confirmAsync({
        title: 'Remove the payment from a bill?',
        message: losing,
        variant: 'warning',
        confirmText: 'Save splits',
        cancelText: 'Cancel',
      });
      if (!confirmed) return;
    }
    // The splits are entered positive; the server takes them signed.
    const sign = transaction.amount < 0 ? -1 : 1;
    try {
      await splitMutation.mutateAsync([transaction.uuid, pendingSplits.map((split) => toSplitItem(split, sign))]);
      setPendingSplits([]);
      setIsEditing(false);
      toast.success('Transaction split successfully');
    } catch (err) {
      toast.error(errorMessage(err, 'Failed to split transaction'));
    }
  };

  const cancel = () => {
    setIsEditing(false);
    setPendingSplits([]);
    resetNewSplit();
  };

  /** Put the transaction back together, once confirmed. */
  const unsplit = async () => {
    const losing = billsLosingPayment(transaction.split_children ?? []);
    const confirmed = await confirmAsync({
      title: 'Unsplit transaction',
      message: [
        'This will remove all splits and restore the original transaction. The original budget assignment will need to be reassigned.',
        ...(losing === null ? [] : [losing]),
        'Continue?',
      ].join(losing === null ? ' ' : '\n\n'),
      variant: 'warning',
      confirmText: 'Unsplit',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;

    await whileSaving(async () => {
      try {
        await unsplitMutation.mutateAsync(transaction.uuid);
        toast.success('Transaction unsplit successfully');
      } catch (error) {
        logger.error({ err: error, uuid: transaction.uuid }, 'Failed to unsplit transaction');
        toast.error('Failed to unsplit transaction');
      }
    });
  };

  return {
    isEditing,
    pendingSplits,
    newSplit: { amount: newAmount, budgetItem: newBudgetItem, tags: newTags, category: newCategory },
    setNewAmount,
    setNewBudgetItem,
    setNewTags,
    setNewCategory,
    start,
    changing,
    changeSplit,
    stopChanging: resetNewSplit,
    addSplit,
    removeSplit,
    totalCents,
    remainingCents,
    canSave,
    save,
    cancel,
    unsplit,
  };
}

export type SplitEditor = ReturnType<typeof useSplitEditor>;
