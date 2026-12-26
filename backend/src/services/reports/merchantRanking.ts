import { sql, type RawBuilder } from 'kysely';
import type { MerchantSpendingLine, SpendingByMerchantResponse } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { oneRow } from '../../utils/present.js';
import { notReinvestment } from '../dividends/found.js';
import { merchantOwnTransactions } from '../merchants/merchantSpending.js';

/**
 * The Spending by merchant report (GET /api/reports/spending-by-merchant): the merchants of a
 * range of days, ranked by what was spent with them.
 *
 * A merchant's figure is its page's net (merchantSpending.ts: the pre-signed SUM(amount) of its
 * own transactions, a split counted once, by its parent), over the rows that are spending: income
 * and expense, as the budget's actuals count them (calculate_actual_for_period_item). A
 * transfer, a card payment, a savings move (whose filed side the budget counts too), an opening
 * balance or a balance adjustment moves money between the household's own accounts, so it isn't
 * spending with anyone. A refund is income or an expense
 * above zero, and takes from the merchant's spending. Only merchants with net spending (below
 * zero) are ranked: one that paid the household more than it took isn't a place money went.
 *
 * The range is the transaction's own calendar day, inclusive. Under RLS, on plain columns.
 */

/** The transaction types that are spending (and refunds of it). */
const SPENDING_TYPES = ['expense', 'income'];

/** How many merchants the chart shows. */
const TOP = 10;

interface RankedRow {
  merchant_uuid: string;
  name: string;
  net: string;
  transaction_count: number;
  last_date: string;
}

const inRange = (range: { start: string; end: string }) => sql`
  ${merchantOwnTransactions}
  AND t.transaction_date >= ${range.start}::date
  AND t.transaction_date <= ${range.end}::date`;
const spending = (range: { start: string; end: string }) => sql`t.type = ANY(${SPENDING_TYPES}) AND ${inRange(range)}`;
/**
 * Spending without a merchant: the expense rows (a refund booked as an expense above zero takes
 * from it). Income without a merchant is a paycheck as often as a refund, and there is no merchant
 * to net it against, so it is left out: the figure is never money that came in. `counted` leaves
 * out what a reinvested dividend bought.
 */
const noMerchantSpending = (range: { start: string; end: string }, counted: RawBuilder<boolean>) => sql`t.merchant_id IS NULL AND t.type = 'expense' AND ${counted} AND ${inRange(range)}`;

/** Each merchant's net over the range, the ones below zero: the ranking, unordered. */
const ranked = (range: { start: string; end: string }) => sql`
  SELECT t.merchant_id, SUM(t.amount) AS net, COUNT(*)::int AS transaction_count, MAX(t.transaction_date) AS last_date
    FROM transactions t
   WHERE t.merchant_id IS NOT NULL AND ${spending(range)}
   GROUP BY t.merchant_id
  HAVING SUM(t.amount) < 0`;

const toLine = (row: RankedRow): MerchantSpendingLine => ({
  merchant_uuid: row.merchant_uuid,
  name: row.name,
  net: centsToNumber(numericToCents(row.net)),
  transaction_count: row.transaction_count,
  last_date: row.last_date,
});

/** A page of the ranking, the most spent first, the merchant's id breaking a tie. */
async function rankingPage(range: { start: string; end: string }, limit: number, offset: number): Promise<MerchantSpendingLine[]> {
  const { rows } = await sql<RankedRow>`
    WITH ranked AS MATERIALIZED (${ranked(range)}),
         page AS (SELECT * FROM ranked ORDER BY net ASC, merchant_id ASC LIMIT ${limit} OFFSET ${offset})
    SELECT m.uuid AS merchant_uuid, m.name, page.net, page.transaction_count, page.last_date
      FROM page
      JOIN merchants m ON m.id = page.merchant_id
     ORDER BY page.net ASC, page.merchant_id ASC
  `.execute(getDb());
  return rows.map(toLine);
}

export async function spendingByMerchant(query: {
  startDate: string;
  endDate: string;
  page: number;
  limit: number;
}): Promise<SpendingByMerchantResponse> {
  const range = { start: query.startDate, end: query.endDate };
  const offset = (query.page - 1) * query.limit;
  const counted = await notReinvestment();

  const summary = await sql<{ merchant_count: number; total_net: string | null; no_merchant_net: string | null; no_merchant_count: number }>`
    SELECT (SELECT COUNT(*)::int FROM (${ranked(range)}) r) AS merchant_count,
           (SELECT SUM(r.net) FROM (${ranked(range)}) r) AS total_net,
           (SELECT SUM(t.amount) FROM transactions t WHERE ${noMerchantSpending(range, counted)}) AS no_merchant_net,
           (SELECT COUNT(*)::int FROM transactions t WHERE ${noMerchantSpending(range, counted)}) AS no_merchant_count
  `.execute(getDb());
  const totals = oneRow(summary.rows, 'the ranking totals');

  return {
    start_date: query.startDate,
    end_date: query.endDate,
    total_net: centsToNumber(numericToCents(totals.total_net)),
    merchant_count: totals.merchant_count,
    no_merchant: { net: centsToNumber(numericToCents(totals.no_merchant_net)), transaction_count: totals.no_merchant_count },
    top: await rankingPage(range, TOP, 0),
    page: query.page,
    limit: query.limit,
    merchants: await rankingPage(range, query.limit, offset),
  };
}
