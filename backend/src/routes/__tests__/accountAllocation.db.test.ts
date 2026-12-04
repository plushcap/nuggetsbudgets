import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import {
  accountAllocationResponseSchema,
  accountRetirementPlanResponseSchema,
  investmentsOverviewResponseSchema,
  type RetirementModelAnswer,
} from '@nuggets/shared';
import { createAccountsRoutes } from '../accounts.js';
import { createInvestmentsRoutes } from '../investments.js';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

// The one allocation definition (AccountAllocationService): GET /api/accounts/:uuid/allocation, the
// Investments Overview (GET /api/investments/overview), and the retirement model, which reads the
// same mix; and the account's "In the retirement plan" (GET /api/accounts/:uuid/retirement-plan).
describe('Account allocation, the Overview and the plan', () => {
  let app: Express;
  let tenant: TestTenant;
  let today: string;
  let fund: string;
  let stock: string;
  let unpriced: string;
  let stale: string;
  type Ref = { id: number; uuid: string };

  const account = async (name: string, facts: { use_look_through?: boolean; asset_mix?: object; asset_mix_as_of?: string; subtype?: string } = {}) =>
    (
      await tenant.pool.query(
        `INSERT INTO accounts (name, account_type, account_group, type, use_look_through, asset_mix, asset_mix_as_of, subtype)
         VALUES ($1, 'investment', 'investments', 'Asset', $2, $3, $4, $5) RETURNING id, uuid`,
        [`${name} ${Date.now()}`, facts.use_look_through ?? false, facts.asset_mix ? JSON.stringify(facts.asset_mix) : null, facts.asset_mix_as_of ?? null, facts.subtype ?? null],
      )
    ).rows[0] as Ref;
  const security = async (prefix: string, type: string, passThrough = false) =>
    (await request(app).post('/api/investments/securities').send({ ticker: `${prefix}${Date.now() % 100000}`, name: `${prefix} Co`, security_type: type, is_pass_through: passThrough }).expect(201)).body.uuid as string;
  const buy = (into: string, sec: string, shares: number, price: number) =>
    request(app).post('/api/investments/events/buy').send({ account_uuid: into, security_uuid: sec, event_date: '2024-01-15', shares, price_per_share: price }).expect(201);
  /** Sets the account's balance to `dollars` with a starting-balance transaction for the difference. */
  const balanceOf = async (a: Ref, dollars: number) => {
    const now = Number((await tenant.pool.query('SELECT calculate_account_balance($1) AS b', [a.id])).rows[0].b);
    await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, $2, '2024-01-01', 'starting balance', 'Start')`, [a.id, (dollars - now).toFixed(2)]);
  };
  const allocation = async (a: Ref) => {
    const res = await request(app).get(`/api/accounts/${a.uuid}/allocation`).expect(200);
    const parsed = accountAllocationResponseSchema.safeParse(res.body);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    return accountAllocationResponseSchema.parse(res.body);
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Account allocation');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    });
    app.use('/api/accounts', createAccountsRoutes());
    app.use('/api/investments', createInvestmentsRoutes());
    app.use('/api/household-people', createHouseholdPeopleRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    today = (await tenant.pool.query('SELECT app_today()::text AS d')).rows[0].d;
    const daysAgo = (await tenant.pool.query('SELECT (app_today() - 10)::text AS d')).rows[0].d;
    // A balanced fund (60% stock, 40% bonds by its composition), a stock with no composition, one with no price, one priced 10 days ago.
    fund = await security('AF', 'mutual_fund', true);
    stock = await security('AS', 'stock');
    unpriced = await security('AU', 'bond');
    stale = await security('AT', 'bond', true);
    for (const [sec, weights] of [[fund, [['Domestic Stock', 60], ['Bond', 40]]], [stale, [['Bond', 100]]]] as const) {
      await request(app)
        .post('/api/investments/compositions')
        .send({ security_uuid: sec, snapshot_date: '2024-03-31', dimensions: { asset_class: weights.map(([dimension_value, weight_percentage]) => ({ dimension_value, weight_percentage })) } })
        .expect(201);
    }
    await request(app).post('/api/investments/prices').send({ security_uuid: fund, price_date: today, close: 30 }).expect(201);
    await request(app).post('/api/investments/prices').send({ security_uuid: stock, price_date: today, close: 20 }).expect(201);
    await request(app).post('/api/investments/prices').send({ security_uuid: stale, price_date: daysAgo, close: 10 }).expect(201);
  });

  afterAll(async () => {
    await tenant.cleanup();
  });

  it('reads the holdings through: by composition, a holding with none as unknown, the balance beside them as cash', async () => {
    const a = await account('AA Look', { use_look_through: true, asset_mix: { stock: 10, bond: 10, cash: 80 }, asset_mix_as_of: '2024-01-31' });
    await buy(a.uuid, fund, 100, 25); // $3,000 at $30: $1,800 stock, $1,200 bonds
    await buy(a.uuid, stock, 50, 10); // $1,000 at $20, no composition: unknown
    await buy(a.uuid, unpriced, 10, 10); // no price: its value unknown, left out
    await balanceOf(a, 4500);
    const answer = await allocation(a);
    expect(answer).toMatchObject({
      source: 'look_through',
      allocation: { stock: 1800, bond: 1200, cash: 500, unknown: 1000 },
      percent: { stock: 40, bond: 26.67, cash: 11.11, unknown: 22.22 },
      // The plans' mix: the holdings only, the stock with no composition by its type.
      plan_percent: { stock: 70, bond: 30, cash: 0 },
      as_of: '2024-03-31',
      prices_as_of: today,
      has_holdings: true,
      totals: { holdings_value: 4000, cost_basis: 3000, unrealized_gain: 1000, securities: 3 },
      reconciliation: { holdings_value: 4000, balance: 4500, cash_beside_holdings: 500, holdings_exceed_balance: false, excess: 0 },
    });
    expect(answer.holdings.map((h) => [h.security_uuid, h.market_value, h.share_percent, h.class_label, h.gaps, h.cost_basis, h.unrealized_gain])).toEqual([
      [fund, 3000, 75, 'Domestic Stock', [], 2500, 500],
      [stock, 1000, 25, null, ['no_composition'], 500, 500],
      [unpriced, null, null, null, ['no_price', 'no_composition'], 100, null],
    ]);
    expect(answer.holdings[0]!.breakdown).toEqual({ stock: 60, bond: 40, cash: 0 });
    expect(answer.holdings[1]!.breakdown).toBeNull();
  });

  it('names a price over a week old as stale', async () => {
    const a = await account('AA Stale', { use_look_through: true });
    await buy(a.uuid, stale, 10, 10);
    expect((await allocation(a)).holdings[0]!.gaps).toEqual(['stale_price']);
  });

  it('flags holdings worth more than the balance, by how much, and counts no cash', async () => {
    const a = await account('AA Short', { use_look_through: true });
    await buy(a.uuid, fund, 100, 25);
    await balanceOf(a, 1000);
    const answer = await allocation(a);
    expect(answer.reconciliation).toEqual({ holdings_value: 3000, balance: 1000, cash_beside_holdings: 0, holdings_exceed_balance: true, excess: 2000 });
    expect(answer.allocation).toEqual({ stock: 1800, bond: 1200, cash: 0, unknown: 0 });
  });

  it('reads a typed mix of the balance, and says which securities sell by their own method', async () => {
    const a = await account('AA Typed', { asset_mix: { stock: 70, bond: 20, cash: 10 }, asset_mix_as_of: '2024-01-31' });
    await buy(a.uuid, fund, 10, 25);
    await balanceOf(a, 1000);
    await request(app).post('/api/investments/cost-basis-method').send({ account_uuid: a.uuid, method: 'hifo' }).expect(200);
    await request(app).post('/api/investments/cost-basis-method').send({ account_uuid: a.uuid, security_uuid: fund, method: 'specific_id' }).expect(200);
    expect(await allocation(a)).toMatchObject({
      source: 'typed',
      allocation: { stock: 700, bond: 200, cash: 100, unknown: 0 },
      percent: { stock: 70, bond: 20, cash: 10, unknown: 0 },
      as_of: '2024-01-31',
      method: 'hifo',
      method_set: true,
      holdings: [{ security_uuid: fund, method_override: 'specific_id' }],
    });
  });

  it('answers none with no holdings and no typed mix, and 404 for an account it cannot see', async () => {
    const empty = await account('AA Empty');
    expect(await allocation(empty)).toMatchObject({ source: 'none', allocation: null, percent: null, plan_percent: null, has_holdings: false, holdings: [], method: 'fifo', method_set: false });
    expect((await request(app).get('/api/accounts/0190a000-0000-7000-8000-000000000000/allocation')).status).toBe(404);
  });

  it("gives the retirement model the account's plan mix and as-of", async () => {
    const a = await account('AA Plan', { use_look_through: true });
    await buy(a.uuid, fund, 100, 25);
    await buy(a.uuid, stock, 50, 10);
    await balanceOf(a, 4000);
    const typed = await account('AA Plan typed', { asset_mix: { stock: 55, bond: 35, cash: 10 }, asset_mix_as_of: '2024-01-31' });
    await balanceOf(typed, 1000);
    await request(app).post('/api/household-people').send({ name: 'Morgan', birth_date: '1966-04-15', relationship: 'self' }).expect(201);
    const plan = (await request(app).post('/api/retirement/plans').send({ name: 'Our plan' }).expect(201)).body.uuid as string;
    const model = (await request(app).get(`/api/retirement/plans/${plan}/model`).expect(200)).body as RetirementModelAnswer;
    for (const [ref, source] of [[a, 'look_through'], [typed, 'account']] as const) {
      const answer = await allocation(ref);
      const engine = model.model.accounts.find((m) => m.uuid === ref.uuid)!;
      const meta = model.accounts.find((m) => m.account_uuid === ref.uuid)!;
      expect(meta.allocation_source).toBe(source);
      expect(meta.allocation_as_of).toBe(answer.as_of);
      for (const part of ['stock', 'bond', 'cash'] as const) expect(engine.allocation[part] * 100).toBeCloseTo(answer.plan_percent![part], 6);
    }

    // "In the retirement plan": the base plan includes an account of value by default, with no contributions.
    const inPlan = accountRetirementPlanResponseSchema.parse((await request(app).get(`/api/accounts/${a.uuid}/retirement-plan`).expect(200)).body);
    expect(inPlan).toMatchObject({ plan: { uuid: plan, name: 'Our plan' }, included: true, annual_contribution: 0, contribution_percent: null });
    await request(app).put(`/api/retirement/plans/${plan}/accounts/${a.uuid}`).send({ included: true, annual_contribution: '12000.00' }).expect(200);
    expect((await request(app).get(`/api/accounts/${a.uuid}/retirement-plan`).expect(200)).body).toMatchObject({ included: true, annual_contribution: '12000.00' });
    // After-tax money stored from when the account was a workplace plan: none, as the plan reads it.
    await tenant.pool.query(`UPDATE retirement_account_settings SET annual_after_tax_contribution = 5000 WHERE account_id = $1`, [a.id]);
    expect((await request(app).get(`/api/accounts/${a.uuid}/retirement-plan`).expect(200)).body).toMatchObject({ annual_after_tax_contribution: '0.00' });

    // The Overview sums every investment account by the same definition, and says which the plan includes.
    const overview = investmentsOverviewResponseSchema.parse((await request(app).get('/api/investments/overview').expect(200)).body);
    const row = overview.accounts.find((r) => r.account_uuid === a.uuid)!;
    expect(row).toMatchObject({ source: 'look_through', balance: 4000, in_retirement_plan: true, tax_treatment: 'taxable' });
    expect(overview.accounts.find((r) => r.account_uuid === typed.uuid)).toMatchObject({ source: 'typed', as_of: '2024-01-31' });
    expect(overview.retirement_plan).toEqual({ uuid: plan, name: 'Our plan' });
    // The unknown holdings name the stock with no composition, across the accounts read through.
    expect(overview.unknown_holdings.map((h) => h.security_uuid)).toContain(stock);
    expect(overview.top_holdings[0]).toMatchObject({ security_uuid: fund });
    // Every class is the sum of the accounts' (an account worth more in holdings than its balance counts its holdings).
    expect(overview.allocation.bond).toBeGreaterThan(0);
  });

  // One definition of what the plan includes: the model's (planAccountInclusion). A row that includes
  // an account the model can't have (taxed as none) doesn't make it "in the plan".
  it('says an account is in the plan only when the model includes it', async () => {
    const outside = await account('AA Not planned', { asset_mix: { stock: 50, bond: 50, cash: 0 }, asset_mix_as_of: '2024-01-31' });
    await balanceOf(outside, 500);
    await tenant.pool.query(`UPDATE accounts SET tax_treatment = 'none' WHERE id = $1`, [outside.id]);
    const plan = (await tenant.pool.query(`SELECT id FROM retirement_plans WHERE parent_plan_id IS NULL`)).rows[0].id as number;
    await tenant.pool.query(`INSERT INTO retirement_account_settings (plan_id, account_id, included, included_chosen) VALUES ($1, $2, true, true)`, [plan, outside.id]);
    expect((await request(app).get(`/api/accounts/${outside.uuid}/retirement-plan`).expect(200)).body).toMatchObject({ included: false });
    const overview = investmentsOverviewResponseSchema.parse((await request(app).get('/api/investments/overview').expect(200)).body);
    expect(overview.accounts.find((r) => r.account_uuid === outside.uuid)).toMatchObject({ in_retirement_plan: false });
  });

  it('answers no plan for "In the retirement plan" in a ledger without one', async () => {
    const other = await createTestTenant('Account allocation, no plan');
    try {
      const bare = express();
      bare.use(express.json());
      bare.use(other.context());
      bare.use('/api/accounts', createAccountsRoutes());
      const a = (await other.pool.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Solo', 'investment', 'investments', 'Asset') RETURNING uuid`)).rows[0].uuid;
      expect((await request(bare).get(`/api/accounts/${a}/retirement-plan`).expect(200)).body).toMatchObject({ plan: null, included: false });
    } finally {
      await other.cleanup();
    }
  });

  it('reinvests a dividend by the account’s DRIP when the security has no setting of its own', async () => {
    const a = await account('AA Drip', { use_look_through: true });
    await buy(a.uuid, fund, 10, 25);
    await request(app).post('/api/investments/cost-basis-method').send({ account_uuid: a.uuid, method: 'fifo', drip_enabled: true }).expect(200);
    const dividend = await request(app)
      .post('/api/investments/events/dividend')
      .send({ account_uuid: a.uuid, security_uuid: fund, event_date: today, total_amount: 30, price_per_share: 30 })
      .expect(201);
    expect(dividend.body.reinvest).toBe(true);
    // The security's own setting wins over the account's.
    await request(app).post('/api/investments/cost-basis-method').send({ account_uuid: a.uuid, security_uuid: fund, method: 'fifo', drip_enabled: false }).expect(200);
    const second = await request(app)
      .post('/api/investments/events/dividend')
      .send({ account_uuid: a.uuid, security_uuid: fund, event_date: today, total_amount: 30, price_per_share: 30 })
      .expect(201);
    expect(second.body.reinvest).toBe(false);
  });
});
