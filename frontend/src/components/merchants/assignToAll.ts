import { transactionType } from '@nuggets/shared';
import type { Transaction } from '../../services/api';
import { isLockedByClosedPeriod } from '../transactions/transactionRows';

const plural = (count: number, one: string, many: string): string => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/**
 * Which of a merchant's transactions "Assign a budget item to all" files, and a sentence for
 * each kind it leaves out:
 * - a closed budget period's, which keep their budget item (the server refuses a request that
 *   names one);
 * - a savings move's sides (both sides of one have its merchant): only one side of each counts in
 *   the budget, which that side's own page chooses, and the server refuses both (409
 *   SAVINGS_MOVE_ONE_SIDE).
 */
export function assignToAllTargets(transactions: readonly Transaction[]): { uuids: string[]; lockedCount: number; movesCount: number; notes: string[] } {
  const open = transactions.filter((t) => !isLockedByClosedPeriod(t));
  const uuids = open.filter((t) => t.type !== transactionType.enum['savings move']).map((t) => t.uuid);
  const lockedCount = transactions.length - open.length;
  const movesCount = open.length - uuids.length;
  const notes = [
    lockedCount > 0 &&
      `${plural(lockedCount, 'transaction', 'transactions')} in a closed budget period ${lockedCount === 1 ? 'stays as it is' : 'stay as they are'}.`,
    movesCount > 0 &&
      `${plural(movesCount, 'side of a savings move', 'sides of savings moves')} ${movesCount === 1 ? 'stays as it is' : 'stay as they are'}: only one side of each counts in the budget, so give that side its budget item on its own page.`,
  ].filter((note): note is string => typeof note === 'string');
  return { uuids, lockedCount, movesCount, notes };
}
