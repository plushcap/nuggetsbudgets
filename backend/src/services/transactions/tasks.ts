import { sql, type RawBuilder } from 'kysely';
import { transactionReviewStatus, transactionType } from '@nuggets/shared';

/**
 * What waits for a review: the one definition of a task, and of what keeps a budget period from
 * closing. The two differ on purpose only where a split's parts and their parent are in different
 * periods.
 *
 * A split's parts keep a review status of their own, so a charge marked reviewed can have parts
 * that aren't. While the parent waits, it stands for its parts (one charge is one task, and marking
 * it reviewed marks them: update.ts); once it doesn't, each part still waiting is a task itself.
 */

const NEEDS_REVIEW = sql.lit(transactionReviewStatus.enum['needs review']);

/**
 * On a transaction row `alias`: it is a task. It needs review, and it isn't a part of a split
 * whose parent needs review too. The Tasks page, Home's counts, the MCP `list_tasks` tool, the
 * review reminders and the weekly digest all count by it.
 */
export function isTask(alias: string): RawBuilder<boolean> {
  const column = (name: string) => sql.ref(`${alias}.${name}`);
  return sql<boolean>`(${column('review_status')} = ${NEEDS_REVIEW}
    AND (${column('parent_transaction_id')} IS NULL
         OR NOT EXISTS (SELECT 1 FROM transactions parent
                         WHERE parent.id = ${column('parent_transaction_id')}
                           AND parent.review_status = ${NEEDS_REVIEW})))`;
}

/**
 * On a transaction row `alias`: it needs review, and so keeps `period` from closing. It is filed
 * under the period, or it is of the period's days and filed under none (splits and opening
 * balances aside), which closing would leave behind as the Home page's warning.
 *
 * A part of a split is left out only while its parent waits in this same period, and so is counted
 * for it. A part whose parent waits in another period, or in none, still counts: otherwise the
 * period could close with an unreviewed part in it. The close-out check counts these rows, and
 * its link lists them on Tasks (`close_out_period`, list.ts).
 */
export function keepsPeriodOpen(alias: string, period: { id: number; start_date: string; end_date: string }): RawBuilder<boolean> {
  const column = (name: string) => sql.ref(`${alias}.${name}`);
  return sql<boolean>`(${column('review_status')} = ${NEEDS_REVIEW}
    AND ((${column('budget_period_id')} = ${period.id}
          AND NOT EXISTS (SELECT 1 FROM transactions parent
                           WHERE parent.id = ${column('parent_transaction_id')}
                             AND parent.review_status = ${NEEDS_REVIEW}
                             AND parent.budget_period_id = ${period.id}))
         OR (${column('budget_period_id')} IS NULL
             AND ${column('parent_transaction_id')} IS NULL
             AND ${column('type')} IS DISTINCT FROM ${sql.lit(transactionType.enum['starting balance'])}
             AND ${column('transaction_date')} BETWEEN ${period.start_date}::date AND ${period.end_date}::date)))`;
}
