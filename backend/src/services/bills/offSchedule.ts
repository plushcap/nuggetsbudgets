import type { UnpaidDueDate } from '@nuggets/shared';
import { billPaymentMatch } from '@nuggets/shared';
import { currentTenant, getDb } from '../../db/withTenant.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { dueDateIn } from './schedule.js';

/**
 * Due dates a bill's schedule no longer has: its first due date or frequency changed after they were
 * made. One still ahead is dropped ({@link dropDueDatesOffSchedule}); one gone by may be a payment
 * really missed, so it stays until a person decides ({@link unpaidDueDatesOffSchedule}).
 */

/** The due dates neither skipped nor marked paid of the bill `billId`, or of every bill, each with its bill's schedule as it is now. */
function undecided(billId?: number) {
  const query = getDb()
    .selectFrom('bill_occurrences as o')
    .innerJoin('budget_items as bi', 'bi.id', 'o.budget_item_id')
    .select(['o.id', 'o.uuid', 'o.due_date', 'o.expected_amount', 'bi.recurring_next_payment_date as anchor', 'bi.recurring_payment_frequency as frequency'])
    .where('o.tenant_id', '=', currentTenant)
    .where('bi.isbill', '=', true)
    .where('o.resolution', 'is', null)
    .orderBy('o.due_date')
    .orderBy('o.id');
  return billId === undefined ? query : query.where('o.budget_item_id', '=', billId);
}

/** Whether a due date isn't one of its bill's schedule; a bill with no date or frequency has none. */
const isOff = (row: { due_date: string; anchor: string | null; frequency: number | null }): boolean =>
  row.anchor === null || dueDateIn(row.anchor, row.frequency ?? 0, row.due_date.slice(0, 7)) !== row.due_date;

/**
 * Drop the due dates from `today` on that their bill's schedule no longer has, unless someone skipped
 * or marked one paid, or a payment was ever linked to it (one unlinked by hand included). Of the bill
 * `billId`, or of every bill.
 *
 * It waits for no lock: one another request holds (a sync writing it, a payment being linked to it)
 * is left for the next sync. An edit holds its bill, which a sync that has written due dates then
 * waits for, so waiting here could deadlock the two.
 */
export async function dropDueDatesOffSchedule(today: string, billId?: number): Promise<void> {
  const unlinked = await undecided(billId)
    .where('o.due_date', '>=', today)
    .where((eb) => eb.not(eb.exists(eb.selectFrom('bill_occurrence_transactions as l').select('l.id').whereRef('l.bill_occurrence_id', '=', 'o.id'))))
    .execute();
  const off = unlinked.filter(isOff).map((row) => row.id);
  if (off.length === 0) return;

  const locked = await getDb()
    .selectFrom('bill_occurrences')
    .select('id')
    .where('id', 'in', off)
    .where('resolution', 'is', null)
    .orderBy('id')
    .forUpdate()
    .skipLocked()
    .execute();
  if (locked.length === 0) return;
  // Links are looked for again: one saved just before the lock would go with its due date.
  await getDb()
    .deleteFrom('bill_occurrences as o')
    .where('o.id', 'in', locked.map((row) => row.id))
    .where((eb) => eb.not(eb.exists(eb.selectFrom('bill_occurrence_transactions as l').select('l.id').whereRef('l.bill_occurrence_id', '=', 'o.id'))))
    .execute();
}

/** The bill's due dates before `today` that its schedule no longer has and nothing has paid, oldest first. */
export async function unpaidDueDatesOffSchedule(today: string, billId: number): Promise<UnpaidDueDate[]> {
  const unpaid = await undecided(billId)
    .where('o.due_date', '<', today)
    .where((eb) => eb.not(eb.exists(
      eb.selectFrom('bill_occurrence_transactions as l')
        .select('l.id')
        .whereRef('l.bill_occurrence_id', '=', 'o.id')
        .where('l.matched_by', '<>', billPaymentMatch.enum.excluded))))
    .execute();
  return unpaid.filter(isOff).map((row) => ({ uuid: row.uuid, due_date: row.due_date, expected: -centsToNumber(numericToCents(row.expected_amount)) }));
}
