import { sql, type RawBuilder } from 'kysely';
import { billPaymentMatch, type UnpaidDueDate } from '@nuggets/shared';
import { currentTenant, getDb } from '../../db/withTenant.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { dueDateIn } from './schedule.js';

/**
 * Due dates a bill's schedule no longer has: its first due date or frequency changed after they were
 * made. One still ahead is dropped ({@link dropDueDatesOffSchedule}); one gone by may be a payment
 * really missed, so it stays until a person decides ({@link unpaidDueDatesOffSchedule}).
 */

/** Whether bill `billId` has another due date in the month of `due` for which `condition` (on `p`) holds. */
const hasAnotherDay = (billId: RawBuilder<number>, due: RawBuilder<string>, condition: RawBuilder<unknown>): RawBuilder<boolean> => sql<boolean>`EXISTS (
  SELECT 1 FROM bill_occurrences p
   WHERE p.budget_item_id = ${billId}
     AND p.due_date <> ${due}
     AND p.due_date >= date_trunc('month', ${due}::timestamp)::date
     AND p.due_date < (date_trunc('month', ${due}::timestamp) + interval '1 month')::date
     AND ${condition})`;

/**
 * Whether bill `billId` was paid, in full or in part, on another due date in the month of `due`. A
 * bill is due at most once a month, so on `due` it is then due no more: its day changed since.
 */
export const paidOnAnotherDay = (billId: RawBuilder<number>, due: RawBuilder<string>): RawBuilder<boolean> =>
  hasAnotherDay(billId, due, sql`(p.resolution = 'paid_manually' OR (p.resolution IS NULL AND EXISTS (
    SELECT 1 FROM bill_occurrence_transactions l WHERE l.bill_occurrence_id = p.id AND l.matched_by <> 'excluded')))`);

/** Whether bill `billId` has another due date in the month of `due` that isn't skipped, paid or not. */
export const dueOnAnotherDay = (billId: RawBuilder<number>, due: RawBuilder<string>): RawBuilder<boolean> =>
  hasAnotherDay(billId, due, sql`p.resolution IS DISTINCT FROM 'skipped'`);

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

/** No payment was ever linked to the due date `o`, one unlinked by hand included. */
const neverLinked = sql<boolean>`NOT EXISTS (SELECT 1 FROM bill_occurrence_transactions l WHERE l.bill_occurrence_id = o.id)`;

/** Whether a due date isn't one of its bill's schedule; a bill with no date or frequency has none. */
const isOff = (row: { due_date: string; anchor: string | null; frequency: number | null }): boolean =>
  row.anchor === null || dueDateIn(row.anchor, row.frequency ?? 0, row.due_date.slice(0, 7)) !== row.due_date;

/**
 * Drop the due dates from `today` on that their bill's schedule no longer has, unless someone skipped
 * or marked one paid, or a payment was ever linked to it (one unlinked by hand included). Of the bill
 * `billId`, or of every bill.
 */
export async function dropDueDatesOffSchedule(today: string, billId?: number): Promise<void> {
  const unlinked = await undecided(billId)
    .where('o.due_date', '>=', today)
    .where(neverLinked)
    .execute();
  await dropUnlinked(unlinked.filter(isOff).map((row) => row.id));
}

/** Drop every bill's due dates from `today` on, open and never linked to a payment, in a month it was paid on another day. */
export async function dropDueDatesPaidOnAnotherDay(today: string): Promise<void> {
  const paid = await undecided()
    .where('o.due_date', '>=', today)
    .where(neverLinked)
    .where(paidOnAnotherDay(sql.ref('o.budget_item_id'), sql.ref('o.due_date')))
    .execute();
  await dropUnlinked(paid.map((row) => row.id));
}

/**
 * Delete the due dates `ids`, but for one decided or linked to a payment since they were read.
 *
 * It waits for no lock: one another request holds (a sync writing it, a payment being linked to it)
 * is left for the next sync. An edit holds its bill, which a sync that has written due dates then
 * waits for, so waiting here could deadlock the two.
 */
async function dropUnlinked(ids: readonly number[]): Promise<void> {
  if (ids.length === 0) return;

  const locked = await getDb()
    .selectFrom('bill_occurrences')
    .select('id')
    .where('id', 'in', ids)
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
    .where(neverLinked)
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
