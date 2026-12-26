import { sql } from 'kysely';
import { securityType, type RetirementModelSingleStock } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { addDays } from '../../utils/calendarDate.js';
import type { HeldSecurity } from '../investments/AccountAllocationService.js';
import type { GrantedSecurity } from './planStockGrants.js';
import { comparableFromSql } from './stockPrices.js';

/** How far back the closes a volatility is measured from go. */
const VOLATILITY_DAYS = 5 * 365;
/** The fewest closes, and days between the first and the last of them, that measure one. */
const VOLATILITY_MIN_CLOSES = 60;
const VOLATILITY_MIN_DAYS = 90;

/**
 * Each security's volatility, in percent a year, by its id: from the changes between its closes over
 * the VOLATILITY_DAYS days to `today`, from its last split on (closes are kept as they were on the
 * day). A change counts for the days it spans, so a gap in the closes doesn't read as a jump in one.
 * A security with too few closes has none.
 */
async function volatilitiesOf(securityIds: readonly number[], today: string): Promise<Map<number, number>> {
  if (securityIds.length === 0) return new Map();
  const { rows } = await sql<{ id: number; volatility: number }>`
    WITH stocks AS MATERIALIZED (${comparableFromSql(securityIds)})
    SELECT id, (100 * sqrt(sum(change * change) / sum(days) * 365))::float8 AS volatility
      FROM (
        SELECT p.security_id AS id,
               ln(p.close / lag(p.close) OVER w) AS change,
               p.price_date - lag(p.price_date) OVER w AS days
          FROM stocks
          JOIN security_prices p ON p.security_id = stocks.id AND p.price_date >= stocks.since
         WHERE p.close > 0
           AND p.price_date > ${addDays(today, -VOLATILITY_DAYS)}::date AND p.price_date <= ${today}::date
        WINDOW w AS (PARTITION BY p.security_id ORDER BY p.price_date)
      ) changes
     WHERE change IS NOT NULL
     GROUP BY id
    HAVING count(*) >= ${VOLATILITY_MIN_CLOSES - 1} AND sum(days) >= ${VOLATILITY_MIN_DAYS}
  `.execute(getDb());
  return new Map(rows.map((row) => [row.id, Math.round(row.volatility * 10) / 10]));
}

/**
 * The single companies' stocks a retirement plan's market simulation may give swings of their own
 * (retirementOwnStock.ts, @nuggets/shared): each security of type `stock` an account in `held` has a
 * priced holding of, and each of `granted`. Which of them are large enough is the plan's to say.
 */
export async function planSingleStocks(today: string, granted: readonly GrantedSecurity[], accountUuids: ReadonlyMap<number, string>, held: ReadonlyMap<number, readonly HeldSecurity[]>): Promise<RetirementModelSingleStock[]> {
  const stocks = new Map<number, Omit<RetirementModelSingleStock, 'volatility_percent'>>(
    granted.map((s) => [s.id, { uuid: s.uuid, ticker: s.ticker, name: s.name, holdings: [] }])
  );
  for (const [accountId, list] of held) {
    const account = accountUuids.get(accountId);
    if (account === undefined) continue;
    for (const holding of list) {
      if (holding.valueCents === null || holding.valueCents <= 0) continue;
      if (holding.securityType !== securityType.enum.stock && !stocks.has(holding.securityId)) continue;
      const stock = stocks.get(holding.securityId) ?? { uuid: holding.securityUuid, ticker: holding.ticker, name: holding.name, holdings: [] };
      stock.holdings.push({ account_uuid: account, value_cents: holding.valueCents });
      stocks.set(holding.securityId, stock);
    }
  }
  const volatilities = await volatilitiesOf([...stocks.keys()], today);
  return [...stocks].map(([id, stock]) => ({ ...stock, volatility_percent: volatilities.get(id) ?? null }));
}
