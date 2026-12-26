import type { RetirementModelStockGrants } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { stockPricesOf } from './stockPrices.js';

/** A price of at most 4 decimals in cents, without its float's noise. */
const cents = (price: number): number => Math.round(price * 10_000) / 100;

/** A stock the ledger has a grant in. */
export interface GrantedSecurity {
  id: number;
  uuid: string;
  ticker: string;
  name: string;
}

/** Every stock granted, by ticker. */
export const grantedSecurities = (): Promise<GrantedSecurity[]> =>
  getDb()
    .selectFrom('securities as s')
    .where('s.id', 'in', (eb) => eb.selectFrom('stock_grants').select('security_id'))
    .select(['s.id', 's.uuid', 's.ticker', 's.name'])
    .orderBy('s.ticker')
    .orderBy('s.id')
    .execute();

/**
 * The ledger's stock grants as a retirement plan reads them (retirementStock.ts, @nuggets/shared):
 * the vests after `today` that aren't forfeited, and the price of each of `securities`
 * (grantedSecurities). Undefined when no grant is recorded. Every plan and scenario reads the same:
 * which vests count is their settings'.
 */
export async function planStockGrants(today: string, securities: readonly GrantedSecurity[]): Promise<RetirementModelStockGrants | undefined> {
  if (securities.length === 0) return undefined;
  const vests = await getDb()
    .selectFrom('stock_vests as v')
    .innerJoin('stock_grants as g', 'g.id', 'v.grant_id')
    .innerJoin('household_people as p', 'p.id', 'g.person_id')
    .innerJoin('securities as s', 's.id', 'g.security_id')
    .where('v.vest_date', '>', today)
    .where('v.forfeited_on', 'is', null)
    .select(['p.uuid as person_uuid', 's.uuid as security_uuid', 'v.vest_date', 'v.shares'])
    .orderBy('v.vest_date')
    .orderBy('v.id')
    .execute();
  const prices = await stockPricesOf(securities.map((s) => s.id), today);
  return {
    securities: securities.map((s) => {
      const price = prices.get(s.id);
      return {
        uuid: s.uuid,
        ticker: s.ticker,
        name: s.name,
        price: price
          ? { latest_cents: cents(price.latest), latest_date: price.latest_date, median_cents: cents(price.median), average_cents: cents(price.average), closes: price.closes, since: price.since }
          : null,
      };
    }),
    vests: vests.map((v) => ({ ...v, shares: Number(v.shares) })),
  };
}
