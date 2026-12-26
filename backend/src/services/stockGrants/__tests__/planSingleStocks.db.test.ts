import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../../../db/withTenant.js';
import { createTestTenant, type TestTenant } from '../../../test/testTenant.js';
import { addDays } from '../../../utils/calendarDate.js';
import type { HeldSecurity } from '../../investments/AccountAllocationService.js';
import { grantedSecurities, type GrantedSecurity } from '../planStockGrants.js';
import { planSingleStocks } from '../planSingleStocks.js';

/** The single stocks a retirement plan reads, and the volatility measured from their closes. Made-up prices. */
describe('planSingleStocks', () => {
  const TODAY = '2026-06-30';
  const ACCOUNTS = new Map([[1, 'account-one'], [2, 'account-two']]);
  let tenant: TestTenant;
  let made = 0;

  const security = async (type = 'stock'): Promise<HeldSecurity> => {
    made += 1;
    const { rows } = await tenant.pool.query(`INSERT INTO securities (ticker, name, security_type) VALUES ($1, 'Made-up Co', $2) RETURNING id, uuid, ticker, name`, [`SGL${made}`, type]);
    const row = rows[0];
    return { securityId: row.id, securityUuid: row.uuid, ticker: row.ticker, name: row.name, securityType: type, shares: '1', valueCents: 10_000, exactValue: '100', basisCents: 0, mix: null, classLabel: null, priceDate: null, snapshotDate: null };
  };
  /** `count` closes `every` days apart to TODAY, going up and down by `change` in turn. */
  const closes = (of: HeldSecurity, count: number, every: number, change: number, end = TODAY) =>
    tenant.pool.query(
      `INSERT INTO security_prices (security_id, price_date, close, source) SELECT $1, d, c, 'manual' FROM unnest($2::date[], $3::numeric[]) AS t(d, c)`,
      [of.securityId, Array.from({ length: count }, (_, i) => addDays(end, -every * i)), Array.from({ length: count }, (_, i) => (i % 2 === 0 ? 100 : 100 * (1 + change)))]
    );
  const read = (held: Map<number, HeldSecurity[]>, granted: GrantedSecurity[] = []) => withTenant(tenant.tenantId, () => planSingleStocks(TODAY, granted, ACCOUNTS, held));
  const volatilityOf = async (of: HeldSecurity) => (await read(new Map([[1, [of]]])))[0]?.volatility_percent;

  beforeAll(async () => {
    tenant = await createTestTenant('plan single stocks');
  });
  afterAll(async () => {
    await tenant.cleanup();
  });

  it('reads each stock once, with what each account holds of it, and no fund or unpriced holding', async () => {
    const acme = await security();
    const fund = await security('etf');
    const unpriced = await security();
    const held = new Map([[1, [acme, fund, { ...unpriced, valueCents: null }]], [2, [{ ...acme, valueCents: 500 }]], [3, [acme]]]);
    expect(await read(held)).toEqual([
      { uuid: acme.securityUuid, ticker: acme.ticker, name: 'Made-up Co', volatility_percent: null, holdings: [{ account_uuid: 'account-one', value_cents: 10_000 }, { account_uuid: 'account-two', value_cents: 500 }] },
    ]);
  });

  it('reads a holding of a granted security that isn’t of type stock', async () => {
    const other = await security('other');
    const grantedOf = (s: HeldSecurity): GrantedSecurity => ({ id: s.securityId, uuid: s.securityUuid, ticker: s.ticker, name: s.name });
    expect(await read(new Map([[1, [other]]]))).toEqual([]);
    expect(await read(new Map([[1, [other]]]), [grantedOf(other)])).toMatchObject([{ uuid: other.securityUuid, holdings: [{ value_cents: 10_000 }] }]);
  });

  it('measures a year’s volatility from the closes, whatever the days between them', async () => {
    // A change of ln(1.02) a day is 1.98% × √365 = 37.8% a year; of ln(1.04) a week, 3.92% × √(365/7) = 28.3%.
    const daily = await security();
    await closes(daily, 200, 1, 0.02);
    expect(await volatilityOf(daily)).toBe(37.8);
    const weekly = await security();
    await closes(weekly, 100, 7, 0.04);
    expect(await volatilityOf(weekly)).toBe(28.3);
  });

  it('has none for a stock with too few closes, or closes over too few days', async () => {
    const few = await security();
    await closes(few, 59, 7, 0.02);
    expect(await volatilityOf(few)).toBeNull();
    const short = await security();
    await closes(short, 80, 1, 0.02);
    expect(await volatilityOf(short)).toBeNull();
  });

  it('starts from the last split, so it doesn’t read as a fall', async () => {
    const split = await security();
    await closes(split, 200, 1, 0.02);
    await closes(split, 100, 1, 9, addDays(TODAY, -200));
    await tenant.pool.query(`INSERT INTO security_corporate_actions (security_id, action_type, action_date, numerator, denominator) VALUES ($1, 'split', $2, 10, 1)`, [split.securityId, addDays(TODAY, -199)]);
    expect(await volatilityOf(split)).toBe(37.8);
  });

  it('includes a granted stock nobody holds yet', async () => {
    const granted = await security();
    const person = (await tenant.pool.query(`INSERT INTO household_people (name, birth_date, relationship) VALUES ('Alex', '1985-04-01', 'self') RETURNING id`)).rows[0];
    const employer = (await tenant.pool.query(`INSERT INTO employers (name) VALUES ('Made-up Co') RETURNING id`)).rows[0];
    await tenant.pool.query(`INSERT INTO stock_grants (person_id, employer_id, security_id, grant_date, shares) VALUES ($1, $2, $3, '2025-05-15', 10)`, [person.id, employer.id, granted.securityId]);
    expect(await read(new Map(), await withTenant(tenant.tenantId, grantedSecurities))).toMatchObject([{ uuid: granted.securityUuid, holdings: [] }]);
  });
});
