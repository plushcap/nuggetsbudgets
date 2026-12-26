import { sql } from 'kysely';
import { corporateActionType, STOCK_PRICE_DAYS, type StockPrice } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { addDays } from '../../utils/calendarDate.js';

/**
 * The day a security's closes are comparable from: its last recorded split's (closes are kept as
 * they were on the day), or null.
 */
export const lastSplitSql = (securityId: ReturnType<typeof sql.ref>) => sql<string | null>`
  (SELECT max(ca.action_date) FROM security_corporate_actions ca WHERE ca.security_id = ${securityId} AND ca.action_type IN (${sql.lit(corporateActionType.enum.split)}, ${sql.lit(corporateActionType.enum.reverse_split)}))`;

/** Each security's id and the day its closes are comparable from (`since`), read once for all of them. */
export const comparableFromSql = (securityIds: readonly number[]) => sql`
  SELECT s.id, COALESCE(${lastSplitSql(sql.ref('s.id'))}, '-infinity'::date) AS since FROM unnest(${[...securityIds]}::int[]) AS s (id)`;

/**
 * Each security's price over the STOCK_PRICE_DAYS days to `today`, by its id: the latest close, the
 * median and the average, from its last split on. One with no close in them has none. The Stock
 * grants page and the retirement plan both read it, so they agree on a typical price.
 */
export async function stockPricesOf(securityIds: readonly number[], today: string): Promise<Map<number, StockPrice>> {
  if (securityIds.length === 0) return new Map();
  const { rows } = await sql<{
    id: number;
    uuid: string;
    ticker: string;
    name: string;
    latest: string;
    latest_date: string;
    median: string;
    average: string;
    closes: number;
    since: string;
  }>`
    WITH stocks AS MATERIALIZED (${comparableFromSql(securityIds)})
    SELECT s.id, s.uuid, s.ticker, s.name,
           (array_agg(p.close ORDER BY p.price_date DESC))[1] AS latest,
           max(p.price_date) AS latest_date,
           round(percentile_cont(0.5) WITHIN GROUP (ORDER BY p.close)::numeric, 4) AS median,
           round(avg(p.close), 4) AS average,
           count(*)::int AS closes,
           min(p.price_date) AS since
      FROM stocks
      JOIN securities s ON s.id = stocks.id
      JOIN security_prices p ON p.security_id = s.id AND p.price_date >= stocks.since
     WHERE p.price_date > ${addDays(today, -STOCK_PRICE_DAYS)}::date AND p.price_date <= ${today}::date
     GROUP BY s.id
  `.execute(getDb());
  return new Map(
    rows.map((row) => [
      row.id,
      {
        security: { uuid: row.uuid, ticker: row.ticker, name: row.name },
        latest: Number(row.latest),
        latest_date: row.latest_date,
        median: Number(row.median),
        average: Number(row.average),
        closes: row.closes,
        since: row.since,
      },
    ])
  );
}
