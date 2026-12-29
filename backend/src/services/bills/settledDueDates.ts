import { sql } from 'kysely';
import { billPaymentMatch } from '@nuggets/shared';
import { currentTenant, getDb } from '../../db/withTenant.js';
import { addMonths, dueDateIn, monthsBetween, paidTolerance } from './schedule.js';

/**
 * What each of `billIds` has nothing left to pay on: its due dates from `today` on that are skipped,
 * paid (early) or marked paid ('YYYY-MM-DD'), and the months ('YYYY-MM') it was paid in, this one's
 * days gone by included: a bill is due once a month, so one paid before its day changed isn't due
 * again on the new day.
 */
export async function settledDueDates(billIds: readonly number[], today: string): Promise<Map<number, Set<string>>> {
  const settled = new Map<number, Set<string>>();
  if (billIds.length === 0) return settled;
  const { rows } = await sql<{ budget_item_id: number; due_date: string; paid: boolean }>`
    SELECT o.budget_item_id, o.due_date, o.resolution IS DISTINCT FROM 'skipped' AS paid
      FROM bill_occurrences o
      LEFT JOIN LATERAL (
            SELECT SUM(-t.amount) AS paid
              FROM bill_occurrence_transactions l
              JOIN transactions t ON t.id = l.transaction_id
             WHERE l.bill_occurrence_id = o.id AND l.matched_by <> ${billPaymentMatch.enum.excluded}
           ) x ON true
     WHERE o.tenant_id = ${currentTenant}
       AND o.budget_item_id = ANY(${[...billIds]}::int[])
       AND o.due_date >= date_trunc('month', ${today}::timestamp)::date
       AND CASE WHEN o.due_date >= ${today}::date
                THEN o.resolution IS NOT NULL OR (x.paid > 0 AND x.paid >= -o.expected_amount * ${1 - paidTolerance})
                -- Gone by: whatever was paid of it, the bill's next payment is next month's.
                ELSE o.resolution = 'paid_manually' OR (o.resolution IS NULL AND x.paid > 0) END
  `.execute(getDb());
  for (const row of rows) {
    const days = settled.get(row.budget_item_id) ?? new Set<string>();
    days.add(row.due_date);
    if (row.paid) days.add(row.due_date.slice(0, 7));
    settled.set(row.budget_item_id, days);
  }
  return settled;
}

/** The first day from `today` on that a bill due every month from `anchor` is due and not settled ({@link settledDueDates}'s days and months). */
export function nextUnsettledDue(anchor: string, today: string, settled: ReadonlySet<string> | undefined): string {
  let month = monthsBetween(anchor, today) > 0 ? today.slice(0, 7) : anchor.slice(0, 7);
  for (;;) {
    const due = dueDateIn(anchor, 1, month);
    if (due !== null && due >= today && !settled?.has(due) && !settled?.has(month)) return due;
    month = addMonths(month, 1);
  }
}
