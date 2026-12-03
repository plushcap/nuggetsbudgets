import { sql } from 'kysely';
import type { MerchantSpendingAnswer } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { oneRow } from '../../utils/present.js';
import { merchantNotFoundBrief } from './MerchantError.js';

/**
 * A merchant's spending summary for its detail page, in one request:
 * GET /api/merchant-spending/:uuid.
 *
 * The page used to fetch every one of the merchant's transactions to draw two charts and
 * paginate a table in the browser. The table now pages on the server
 * (GET /transactions/paginated?merchant_uuid=…); this answers the charts and the header's counts.
 *
 * The merchant's transactions without a parent (a split's children aren't listed; the parent
 * carries the merchant and the whole amount), over the 24 months to the household's today
 * (app_today()). Each row has two NUMERIC sums, sent as strings:
 * - `net`, the plain SUM(amount) of the pre-signed amounts: what the page shows. Spending is
 *   below zero, a refund takes from it, and a transfer's two sides cancel.
 * - `total`, the sum of the sizes (ABS(amount)), as the page first drew its bars: how much
 *   moved either way, which counts a refund as more and a transfer twice.
 *
 * By budget item, a split counts through its parts, each under its own budget item: the parent
 * has none, so its whole amount went under "no budget item".
 */

const MONTHS = 24;

/**
 * A merchant's own transactions, as its page and the Spending by merchant report count them: those
 * without a parent. A split's children aren't counted; the parent carries the merchant and the
 * whole amount. Its net is the plain SUM(amount) of these, pre-signed.
 */
export const merchantOwnTransactions = sql`t.parent_transaction_id IS NULL`;

/** The summary as the route sends it: `@nuggets/shared`'s merchantSpendingResponseSchema. */
export type MerchantSpending = MerchantSpendingAnswer;

/** The merchant's spending summary; a 404 refusal when no merchant has `uuid`. */
export async function getMerchantSpending(uuid: string): Promise<MerchantSpending> {
  const merchant = await getDb()
    .selectFrom('merchants')
    .select(['id', 'uuid'])
    .where('uuid', '=', uuid)
    .executeTakeFirst();
  if (!merchant) throw merchantNotFoundBrief();

  const sinceResult = await sql<{ since: string }>`
    SELECT (app_today() - make_interval(months => ${MONTHS}))::date AS since
  `.execute(getDb());
  const since = oneRow(sinceResult.rows, 'the since date').since;

  const monthly = await sql<{ month: string; total: string; net: string }>`
    SELECT to_char(t.transaction_date, 'YYYY-MM') AS month, SUM(ABS(t.amount)) AS total, SUM(t.amount) AS net
      FROM transactions t
     WHERE t.merchant_id = ${merchant.id}
       AND ${merchantOwnTransactions}
       AND t.transaction_date >= ${since}::date
     GROUP BY 1
     ORDER BY 1
  `.execute(getDb());

  const byBudgetItem = await sql<{ budget_item_uuid: string | null; budget_item_name: string | null; total: string; net: string }>`
    WITH own AS (
      SELECT t.id, t.budget_item_id, t.amount
        FROM transactions t
       WHERE t.merchant_id = ${merchant.id}
         AND ${merchantOwnTransactions}
         AND t.transaction_date >= ${since}::date
    ),
    -- A split's parts in its place (they add up to it); any other transaction itself.
    parts AS (
      SELECT own.budget_item_id, own.amount
        FROM own
       WHERE NOT EXISTS (SELECT 1 FROM transactions c WHERE c.parent_transaction_id = own.id)
      UNION ALL
      SELECT c.budget_item_id, c.amount
        FROM own
        JOIN transactions c ON c.parent_transaction_id = own.id
    ),
    totals AS (
      SELECT parts.budget_item_id, SUM(ABS(parts.amount)) AS total, SUM(parts.amount) AS net
        FROM parts
       GROUP BY parts.budget_item_id
    )
    SELECT bi.uuid AS budget_item_uuid, bi.name AS budget_item_name, totals.total, totals.net
      FROM totals
      LEFT JOIN budget_items bi ON bi.id = totals.budget_item_id
     WHERE totals.total > 0
     ORDER BY totals.total DESC, bi.name NULLS LAST
  `.execute(getDb());

  const counts = await sql<{ transactions: string; rules: string }>`
    SELECT (SELECT COUNT(*) FROM transactions t WHERE t.merchant_id = ${merchant.id}) AS transactions,
           (SELECT COUNT(*) FROM merchant_matching_rules mr WHERE mr.merchant_id = ${merchant.id}) AS rules
  `.execute(getDb());
  const totals = oneRow(counts.rows, 'the counts');

  return {
    merchant_uuid: merchant.uuid,
    since,
    transaction_count: parseInt(totals.transactions, 10),
    rule_count: parseInt(totals.rules, 10),
    monthly: monthly.rows,
    by_budget_item: byBudgetItem.rows,
  };
}
