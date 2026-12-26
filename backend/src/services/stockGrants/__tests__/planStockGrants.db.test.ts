import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_RETIREMENT_SETTINGS } from '@nuggets/shared';
import { withTenant } from '../../../db/withTenant.js';
import { createTestTenant, type TestTenant } from '../../../test/testTenant.js';
import { addDays } from '../../../utils/calendarDate.js';
import { buildRetirementModel } from '../../retirement/RetirementModelService.js';

/**
 * The stock grants a retirement plan's model carries (planStockGrants.ts), from the ledger: the
 * vests still to come of two people at two stocks, each stock's price, and what the accounts hold
 * of those stocks. Made-up figures.
 */
describe('the stock grants of a plan’s model', () => {
  let tenant: TestTenant;
  let other: TestTenant;
  let today: string;
  const one = async (on: TestTenant, text: string, params: unknown[] = []) => (await on.pool.query<{ id: number; uuid: string }>(text, params)).rows[0]!;
  const day = (offset: number) => addDays(today, offset);
  const person = (on: TestTenant, name: string) => one(on, `INSERT INTO household_people (name, birth_date, relationship) VALUES ($1, '1985-04-01', 'self') RETURNING id, uuid`, [name]);
  const stock = (on: TestTenant, ticker: string) => one(on, `INSERT INTO securities (ticker, name, security_type) VALUES ($1::varchar, $1::varchar || ' Inc', 'stock') RETURNING id, uuid`, [ticker]);
  const grant = async (on: TestTenant, personId: number, securityId: number, vests: [string, string, string | null][]) => {
    const employer = await one(on, `INSERT INTO employers (name) VALUES ('Employer ' || $1::int) RETURNING id, uuid`, [securityId]);
    const row = await one(on, `INSERT INTO stock_grants (person_id, employer_id, security_id, grant_date, shares) VALUES ($1, $2, $3, '2025-01-01', 1000) RETURNING id, uuid`, [personId, employer.id, securityId]);
    for (const [vestDate, shares, forfeited] of vests) await on.pool.query('INSERT INTO stock_vests (grant_id, vest_date, shares, forfeited_on) VALUES ($1, $2, $3, $4)', [row.id, vestDate, shares, forfeited]);
  };
  const plan = (on: TestTenant) => one(on, `INSERT INTO retirement_plans (name) VALUES ('Plan') RETURNING id, uuid`);
  const modelOf = (on: TestTenant, planUuid: string) => withTenant(on.tenantId, async () => (await buildRetirementModel(planUuid)).model);

  beforeAll(async () => {
    tenant = await createTestTenant('plan stock grants');
    other = await createTestTenant('plan stock grants other');
    today = (await tenant.pool.query<{ today: string }>('SELECT app_today() AS today')).rows[0]!.today;
  });
  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('carries the vests to come, the prices, and beside them the held shares of this ledger, and nothing without a grant', async () => {
    const { uuid: planUuid } = await plan(tenant);
    expect(await modelOf(tenant, planUuid)).not.toHaveProperty('stock_grants');

    const [alex, sam] = [await person(tenant, 'Alex'), await person(tenant, 'Sam')];
    const [acme, privateCo] = [await stock(tenant, 'ACME'), await stock(tenant, 'PRIV')];
    await grant(tenant, alex.id, acme.id, [
      [day(-10), '10', null],
      [today, '11', null],
      [day(40), '12.5', null],
      [day(400), '13', day(-1)],
    ]);
    await grant(tenant, sam.id, privateCo.id, [[day(20), '7', null]]);
    await tenant.pool.query(`INSERT INTO security_prices (security_id, price_date, close) SELECT $1, app_today() - n, c FROM unnest($2::int[], $3::numeric[]) AS t(n, c)`, [acme.id, [3, 2, 1], ['100.1234', '130', '110']]);

    const brokerage = await one(tenant, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Brokerage', 'investment', 'investments', 'Asset') RETURNING id, uuid`);
    const event = await one(
      tenant,
      `INSERT INTO holding_events (account_id, security_id, event_type, event_date, shares, price_per_share, total_amount, description) VALUES ($1, $2, 'buy', app_today() - 30, 4, 90, 360, 'Fixture') RETURNING id, uuid`,
      [brokerage.id, acme.id],
    );
    await tenant.pool.query(
      `INSERT INTO tax_lots (account_id, security_id, created_by_event_id, acquisition_date, holding_period_start, shares_original, shares_remaining, cost_basis_per_share, total_cost_basis, acquisition_method, is_open)
       VALUES ($1, $2, $3, app_today() - 30, app_today() - 30, 4, 4, 90, 360, 'purchase', true)`,
      [brokerage.id, acme.id, event.id],
    );
    // Another ledger's grant, which never shows here.
    await grant(other, (await person(other, 'Theirs')).id, (await stock(other, 'THEIRS')).id, [[day(5), '99', null]]);

    const model = await modelOf(tenant, planUuid);
    expect(model.settings.stock_grants).toEqual(DEFAULT_RETIREMENT_SETTINGS.stock_grants);
    expect(model.stock_grants).toEqual({
      securities: [
        { uuid: acme.uuid, ticker: 'ACME', name: 'ACME Inc', price: { latest_cents: 11_000, latest_date: day(-1), median_cents: 11_000, average_cents: 11_337.45, closes: 3, since: day(-3) } },
        { uuid: privateCo.uuid, ticker: 'PRIV', name: 'PRIV Inc', price: null },
      ],
      vests: [
        { person_uuid: sam.uuid, security_uuid: privateCo.uuid, vest_date: day(20), shares: 7 },
        { person_uuid: alex.uuid, security_uuid: acme.uuid, vest_date: day(40), shares: 12.5 },
      ],
    });
    expect(model.single_stocks?.find((s) => s.uuid === acme.uuid)?.holdings).toEqual([{ account_uuid: brokerage.uuid, value_cents: 44_000 }]);
  });
});
