import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import type { RetirementModelAnswer } from '@nuggets/shared';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { createAccountsRoutes } from '../accounts.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { addMonths, firstOfMonth, lastOfMonth } from '../../utils/calendarDate.js';
import { accountBalanceService } from '../../services/AccountBalanceService.js';

/**
 * Retirement planning through its routes: household people, the one base plan and its scenarios,
 * a plan's people, accounts, spending fates and cash flows, the scenario merge, and the model the
 * engine reads (balances, allocation from holdings, fees, the 12-month actuals and their fallbacks).
 * Another ledger's rows are refused (404 for a path id, 400 INVALID_REFERENCE for a body one).
 */
describe('Retirement planning routes', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let today: string;

  type Ref = { id: number; uuid: string };
  const one = async <T = Ref>(text: string, params: unknown[] = [], on: TestTenant = tenant) =>
    (await on.pool.query(text, params)).rows[0] as T;

  const get = (url: string) => request(app).get(url);
  const post = (url: string, body: object) => request(app).post(url).send(body);
  const put = (url: string, body: object) => request(app).put(url).send(body);
  const del = (url: string) => request(app).delete(url);
  /** A plan's numeric id (the answers carry only its uuid), for the fixtures' own queries. */
  const planId = async (uuid: string) => (await one<{ id: number }>('SELECT id FROM retirement_plans WHERE uuid = $1', [uuid])).id;
  /** As a ledger member who isn't its admin (the app is the admin's otherwise). */
  const asMember = { 'x-test-member': '1' };
  /** The model, its warnings but those about inputs the fixtures leave out on purpose (no Social Security or contributions, unreviewed spending, a health insurance item, a small early withdrawal): `rawModel` has them all. */
  const BACKGROUND_WARNINGS: ReadonlySet<string> = new Set(['SS_BENEFIT_MISSING', 'NO_CONTRIBUTIONS', 'SPENDING_UNDERSTATED', 'HEALTHCARE_DOUBLE_COUNTED', 'EARLY_WITHDRAWAL_PENALTY']);
  const rawModel = async (planUuid: string) => {
    const res = await get(`/api/retirement/plans/${planUuid}/model`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as RetirementModelAnswer;
  };
  const model = async (planUuid: string) => {
    const answer = await rawModel(planUuid);
    return { ...answer, warnings: answer.warnings.filter((w) => !BACKGROUND_WARNINGS.has(w.code)) };
  };

  let self: Ref;
  let spouse: Ref;
  let child: Ref;
  let checking: Ref;
  let brokerage: Ref;
  let workplace: Ref;
  let groceries: Ref;
  let hobby: Ref;
  let insurance: Ref;
  let newItem: Ref;
  let salary: Ref;
  let basePlan: { uuid: string; id: number };

  /** A budget period for the month k months from this one. */
  const period = (k: number) => {
    const start = addMonths(firstOfMonth(today), k);
    return one(
      `INSERT INTO budget_period (name, month, year, month_number, start_date, end_date)
       VALUES ($1, $1, $2, $3, $4, $5) RETURNING id, uuid`,
      [`Retirement ${start}`, Number(start.slice(0, 4)), Number(start.slice(5, 7)), start, lastOfMonth(start)],
    );
  };
  const spend = (item: Ref, periodId: number, date: string, amount: string, type = 'expense') =>
    tenant.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, budget_period_id)
       VALUES ($1, $2, $3, $4, 'Fixture', $5, $6)`,
      [checking.id, amount, date, type, item.id, periodId],
    );

  /** A security with a price of 100.00 and 10 shares in the brokerage: 1,000.00. */
  const holding = async (ticker: string, securityType: string, expenseRatio: string | null) => {
    const security = await one(
      'INSERT INTO securities (ticker, name, security_type, expense_ratio_percentage) VALUES ($1, $1, $2, $3) RETURNING id, uuid',
      [ticker, securityType, expenseRatio],
    );
    const event = await one(
      `INSERT INTO holding_events (account_id, security_id, event_type, event_date, shares, price_per_share, total_amount, description)
       VALUES ($1, $2, 'buy', app_today() - 30, 10, 100, 1000, 'Fixture') RETURNING id, uuid`,
      [brokerage.id, security.id],
    );
    await tenant.pool.query(
      `INSERT INTO tax_lots (account_id, security_id, created_by_event_id, acquisition_date, holding_period_start,
         shares_original, shares_remaining, cost_basis_per_share, total_cost_basis, acquisition_method, is_open)
       VALUES ($1, $2, $3, app_today() - 30, app_today() - 30, 10, 10, 100, 1000, 'purchase', true)`,
      [brokerage.id, security.id, event.id],
    );
    await tenant.pool.query('INSERT INTO security_prices (security_id, price_date, close) VALUES ($1, app_today() - 1, 100)', [security.id]);
    return security;
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Retirement routes');
    other = await createTestTenant('Retirement routes other');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    // The ledger's admin, unless the request says it is a member's (requireTenantAdmin reads req.tenant).
    app.use((req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: req.header('x-test-member') !== '1' };
      next();
    });
    app.use('/api/household-people', createHouseholdPeopleRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    app.use('/api/accounts', createAccountsRoutes());
    today = (await one<{ today: string }>('SELECT app_today()::text AS today')).today;

    checking = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    await tenant.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 25000, app_today() - 400, 'starting balance', 'Start')`,
      [checking.id],
    );
    brokerage = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Brokerage', 'investment', 'investments', 'Asset') RETURNING id, uuid`);
    await tenant.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 2000, app_today() - 30, 'starting balance', 'Start')`,
      [brokerage.id],
    );
    workplace = await one(
      `INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Workplace 401k', 'investment', 'investments', 'Asset', '401k') RETURNING id, uuid`,
    );
    await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Card', 'credit_card', 'credit_cards', 'Liability') RETURNING id, uuid`);

    // A fund 60/40 by its composition, and a bond fund by its type: 1,000.00 each.
    const fund = await holding(`RF${Date.now() % 1e6}`, 'mutual_fund', '0.1000');
    await holding(`RB${Date.now() % 1e6}`, 'bond', '0.5000');
    await tenant.pool.query(
      `INSERT INTO fund_compositions (security_id, dimension, dimension_value, weight_percentage, snapshot_date)
       VALUES ($1, 'asset_class', 'Domestic Stock', 60, app_today() - 10), ($1, 'asset_class', 'Domestic Bond', 40, app_today() - 10),
              ($1, 'asset_class', 'Cash', 100, app_today() - 400)`,
      [fund.id],
    );

    const food = await one(`INSERT INTO categories (name) VALUES ('Food') RETURNING id, uuid`);
    const health = await one(`INSERT INTO categories (name) VALUES ('Health Insurance') RETURNING id, uuid`);
    groceries = await one(
      `INSERT INTO budget_items (name, expense_type, priority, category_id, default_budget_amount) VALUES ('Groceries', 'Expense', 'Essential', $1, 400) RETURNING id, uuid`,
      [food.id],
    );
    hobby = await one(`INSERT INTO budget_items (name, expense_type, priority, default_budget_amount) VALUES ('Hobby', 'Expense', 'Optional', 80) RETURNING id, uuid`);
    insurance = await one(
      `INSERT INTO budget_items (name, expense_type, priority, category_id, isbill, recurring_payment_amount, recurring_payment_frequency, recurring_next_payment_date)
       VALUES ('Insurance', 'Expense', 'Essential', $1, true, 600, 6, app_today() + 10) RETURNING id, uuid`,
      [health.id],
    );
    newItem = await one(`INSERT INTO budget_items (name, expense_type, default_budget_amount) VALUES ('New thing', 'Expense', 50) RETURNING id, uuid`);
    await one(`INSERT INTO budget_items (name, expense_type, status, default_budget_amount) VALUES ('Old thing', 'Expense', 'archived', 70) RETURNING id, uuid`);
    salary = await one(`INSERT INTO budget_items (name, expense_type, default_budget_amount) VALUES ('Paycheck', 'Income', 5000) RETURNING id, uuid`);

    // Groceries: 100.00 in each of the last 12 complete months, and 999.00 outside them (13 months
    // back, and this month). Hobby: 30.00 in only the last 3. Paycheck: 6,000.00 a month.
    for (let k = -13; k <= 0; k++) {
      const p = await period(k);
      const day = addMonths(firstOfMonth(today), k).slice(0, 8) + '05';
      await spend(groceries, p.id, day, k === -13 || k === 0 ? '-999.00' : '-100.00');
      if (k >= -3 && k <= -1) await spend(hobby, p.id, day, '-30.00');
      if (k >= -12 && k <= -1) await spend(salary, p.id, day, '6000.00', 'income');
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  describe('household people', () => {
    it('creates, lists, edits and deletes people, with a member as a label only', async () => {
      const created = await post('/api/household-people', { name: 'Alex', birth_date: '1980-03-15', relationship: 'self', user_id: tenant.userId });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body).toMatchObject({ name: 'Alex', birth_date: '1980-03-15', relationship: 'self', user_id: tenant.userId, sex: null, sort_order: 0 });
      self = created.body;
      spouse = (await post('/api/household-people', { name: 'Sam', birth_date: '1982-07-01', relationship: 'spouse', sex: 'female', sort_order: 1 })).body;
      child = (await post('/api/household-people', { name: 'Kid', birth_date: '2015-01-01', relationship: 'child', sort_order: 2 })).body;

      const list = await get('/api/household-people').expect(200);
      expect(list.body.people.map((p: { name: string }) => p.name)).toEqual(['Alex', 'Sam', 'Kid']);

      const edited = await put(`/api/household-people/${spouse.uuid}`, { name: 'Samantha' }).expect(200);
      expect(edited.body).toMatchObject({ name: 'Samantha', birth_date: '1982-07-01', sex: 'female' });

      const temp = (await post('/api/household-people', { name: 'Temp', birth_date: '1990-01-01', relationship: 'other' })).body;
      await del(`/api/household-people/${temp.uuid}`).expect(200);
      await del(`/api/household-people/${temp.uuid}`).expect(404);
    });

    it("refuses a user who isn't a member, a bad relationship, and an unknown person", async () => {
      const notMember = await post('/api/household-people', { name: 'X', birth_date: '1990-01-01', relationship: 'other', user_id: other.userId });
      expect(notMember.status).toBe(400);
      expect(notMember.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'user_id' });
      expect((await post('/api/household-people', { name: 'X', birth_date: '1990-01-01', relationship: 'cousin' })).status).toBe(400);
      expect((await post('/api/household-people', { name: 'X', birth_date: '1990-02-30', relationship: 'other' })).status).toBe(400);
      await put('/api/household-people/00000000-0000-0000-0000-000000000000', { name: 'X' }).expect(404);
    });
  });

  describe('plans and scenarios', () => {
    it('creates no plan on GET, then one base plan with the household adults in it', async () => {
      const empty = await get('/api/retirement/plans').expect(200);
      expect(empty.body).toEqual({ base: null, scenarios: [] });

      const created = await post('/api/retirement/plans', { name: 'Our plan' });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(created.body).toMatchObject({ name: 'Our plan', parent_plan_uuid: null });
      // The base holds a whole settings document.
      expect(created.body.settings).toMatchObject({ inflation_percent: 2.4, return_set: 'vanguard_2026_09' });
      basePlan = { uuid: created.body.uuid, id: await planId(created.body.uuid) };
      // No numeric ids in a plan's answer: its uuid and its parent's.
      expect(created.body).not.toHaveProperty('id');

      const answer = await model(basePlan.uuid);
      const inPlan = answer.model.people.filter((p) => p.in_plan).map((p) => p.name);
      expect(inPlan).toEqual(['Alex', 'Samantha']);
      expect(answer.people.find((p) => p.person_uuid === child.uuid)?.source).toBe('default');
      // Each starts with no salary, so as not working: no retirement age until one is given.
      expect(answer.model.people.find((p) => p.uuid === self.uuid)).toMatchObject({ retirement_age_months: null, annual_salary_cents: 0, planning_age_years: 95 });
      // The rest of the file has Alex working, to 67.
      await put(`/api/retirement/plans/${basePlan.uuid}/people/${self.uuid}`, { retirement_age_months: 804 }).expect(200);
    });

    it('refuses a second base plan and a scenario of a scenario', async () => {
      const second = await post('/api/retirement/plans', { name: 'Another' });
      expect(second.status).toBe(409);
      expect(second.body.code).toBe('BASE_PLAN_EXISTS');

      const scenario = (await post('/api/retirement/plans', { name: 'Retire early', parent_plan_uuid: basePlan.uuid }).expect(201)).body;
      expect(scenario.parent_plan_uuid).toBe(basePlan.uuid);
      expect(scenario.settings).toEqual({});
      const deeper = await post('/api/retirement/plans', { name: 'Deeper', parent_plan_uuid: scenario.uuid });
      expect(deeper.status).toBe(400);
      expect(deeper.body.code).toBe('SCENARIO_OF_SCENARIO');

      const unknown = await post('/api/retirement/plans', { name: 'X', parent_plan_uuid: '00000000-0000-0000-0000-000000000000' });
      expect(unknown.status).toBe(400);
      expect(unknown.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'parent_plan_uuid' });

      const list = await get('/api/retirement/plans').expect(200);
      expect(list.body.base.uuid).toBe(basePlan.uuid);
      expect(list.body.scenarios.map((s: { uuid: string }) => s.uuid)).toEqual([scenario.uuid]);

      // Deleting the base deletes its scenarios: shown on a throwaway pair in a fresh ledger below.
      await del(`/api/retirement/scenarios/${scenario.uuid}`).expect(200);
      await get(`/api/retirement/plans/${scenario.uuid}/model`).expect(404);
    });

    it('stores a base plan\'s settings whole and a scenario\'s as sent, and refuses unknown settings', async () => {
      const base = await put(`/api/retirement/plans/${basePlan.uuid}`, { settings: { inflation_percent: 2.0 }, notes: 'Notes' }).expect(200);
      expect(base.body.settings).toMatchObject({ inflation_percent: 2, healthcare_extra_inflation_percent: 1.5 });
      expect(base.body.notes).toBe('Notes');
      expect((await put(`/api/retirement/plans/${basePlan.uuid}`, { settings: { nonsense: 1 } })).status).toBe(400);
      // Slow-go at or after no-go: on the base, the other age the default's; on a scenario, merged over the base's.
      const reversed = await put(`/api/retirement/plans/${basePlan.uuid}`, { settings: { phases: { slow_go_age: 90 } } });
      expect(reversed.status).toBe(400);
      expect(reversed.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'settings.phases.slow_go_age' });
      const probe = (await post('/api/retirement/plans', { name: 'Phase probe', parent_plan_uuid: basePlan.uuid }).expect(201)).body;
      // The field named is the one sent: no-go here, before the (default) slow-go of 75.
      const merged = await put(`/api/retirement/plans/${probe.uuid}`, { settings: { phases: { no_go_age: 70 } } });
      expect(merged.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'settings.phases.no_go_age' });
      const baseNoGo = await put(`/api/retirement/plans/${basePlan.uuid}`, { settings: { phases: { no_go_age: 70 } } });
      expect(baseNoGo.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'settings.phases.no_go_age' });
      await put(`/api/retirement/plans/${probe.uuid}`, { settings: { phases: { no_go_age: 80 } } }).expect(200);
      await del(`/api/retirement/scenarios/${probe.uuid}`).expect(200);
      await put(`/api/retirement/plans/${basePlan.uuid}`, { settings: {} }).expect(200);
    });
  });

  describe('accounts: tax treatment, owner and the Roth share', () => {
    const accountBody = { name: 'Workplace 401k', account_type: 'investment', account_group: 'investments', type: 'Asset', subtype: '401k' };

    it('takes tax_treatment, owner_person_id and a mixed account\'s split on the account update, and keeps them when not sent', async () => {
      const res = await put(`/api/accounts/${workplace.uuid}`, {
        ...accountBody,
        tax_treatment: 'mixed',
        owner_person_id: self.id,
        tax_split: { traditional: 55, roth: 35, taxable: 10 },
        tax_split_as_of: '2026-09-30',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ tax_treatment: 'mixed', owner_person_id: self.id, tax_split: { traditional: 55, roth: 35, taxable: 10 }, tax_split_as_of: '2026-09-30' });

      await put(`/api/accounts/${workplace.uuid}`, { ...accountBody, notes: 'Edited' }).expect(200);
      const after = await get(`/api/accounts/${workplace.uuid}`).expect(200);
      expect(after.body).toMatchObject({ tax_treatment: 'mixed', owner_person_id: self.id, tax_split: { traditional: 55, roth: 35, taxable: 10 }, notes: 'Edited' });
      const list = await get('/api/accounts').expect(200);
      expect(list.body.accounts.find((a: { uuid: string }) => a.uuid === workplace.uuid)).toMatchObject({ tax_treatment: 'mixed', tax_split: { roth: 35 } });

      // As FormData sends it: the split as JSON text.
      const asText = await put(`/api/accounts/${workplace.uuid}`, { ...accountBody, tax_split: JSON.stringify({ traditional: 55, roth: 35, taxable: 10 }) });
      expect(asText.status, JSON.stringify(asText.body)).toBe(200);
    });

    it('refuses a split without mixed, mixed without a split, a split that does not add up, and another ledger\'s person', async () => {
      const notMixed = await put(`/api/accounts/${brokerage.uuid}`, { name: 'Brokerage', account_type: 'investment', account_group: 'investments', tax_split: { traditional: 50, roth: 50 } });
      expect(notMixed.status).toBe(400);
      expect(notMixed.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'tax_split' });
      const noSplit = await put(`/api/accounts/${brokerage.uuid}`, { name: 'Brokerage', account_type: 'investment', account_group: 'investments', tax_treatment: 'mixed' });
      expect(noSplit.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'tax_split' });
      // Moving the 401(k) off mixed while its split stands is refused, until the split is cleared with it.
      const away = await put(`/api/accounts/${workplace.uuid}`, { ...accountBody, tax_treatment: 'traditional' });
      expect(away.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'tax_split' });
      expect((await put(`/api/accounts/${workplace.uuid}`, { ...accountBody, tax_split: { traditional: 60, roth: 30 } })).status).toBe(400);
      expect((await put(`/api/accounts/${workplace.uuid}`, { ...accountBody, tax_split: { traditional: 100 } })).status).toBe(400);
      expect((await put(`/api/accounts/${workplace.uuid}`, { ...accountBody, tax_treatment: 'bitcoin' })).status).toBe(400);
      const moved = await put(`/api/accounts/${brokerage.uuid}`, { name: 'Brokerage', account_type: 'investment', account_group: 'investments', tax_treatment: 'taxable', tax_split: null });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      await put(`/api/accounts/${brokerage.uuid}`, { name: 'Brokerage', account_type: 'investment', account_group: 'investments', tax_treatment: null }).expect(200);

      const theirs = await one('INSERT INTO household_people (name, birth_date, relationship) VALUES ($1, $2, $3) RETURNING id, uuid', ['Theirs', '1970-01-01', 'self'], other);
      const foreign = await put(`/api/accounts/${workplace.uuid}`, { ...accountBody, owner_person_id: theirs.id });
      expect(foreign.status).toBe(400);
      expect(foreign.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'owner_person_id' });
    });

    it('takes an asset mix, its date and the look-through choice as the account\'s facts, each kept when not sent', async () => {
      const facts = await put(`/api/accounts/${workplace.uuid}/retirement`, { asset_mix: { stock: 70, bond: 20, cash: 10 }, asset_mix_as_of: '2026-09-30' });
      expect(facts.status, JSON.stringify(facts.body)).toBe(200);
      expect(facts.body).toMatchObject({ asset_mix: { stock: 70, bond: 20, cash: 10 }, asset_mix_as_of: '2026-09-30', use_look_through: false, tax_treatment: 'mixed' });
      await put(`/api/accounts/${brokerage.uuid}/retirement`, { use_look_through: true }).expect(200);

      // The whole-account PUT leaves them as they are when it doesn't send them, and sets them when it does.
      await put(`/api/accounts/${workplace.uuid}`, { ...accountBody, notes: 'Mix kept' }).expect(200);
      const after = (await get(`/api/accounts/${workplace.uuid}`).expect(200)).body;
      expect(after).toMatchObject({ asset_mix: { stock: 70, bond: 20, cash: 10 }, asset_mix_as_of: '2026-09-30', use_look_through: false });
      const list = (await get('/api/accounts').expect(200)).body;
      expect(list.accounts.find((a: { uuid: string }) => a.uuid === brokerage.uuid)).toMatchObject({ asset_mix: null, asset_mix_as_of: null, use_look_through: true });
      // As FormData sends them: the mix as JSON text, the flag as "true"/"false".
      const asText = await put(`/api/accounts/${workplace.uuid}`, { ...accountBody, asset_mix: JSON.stringify({ stock: 70, bond: 20, cash: 10 }), use_look_through: 'false' });
      expect(asText.status, JSON.stringify(asText.body)).toBe(200);
      expect(asText.body).toMatchObject({ asset_mix: { stock: 70, bond: 20, cash: 10 }, use_look_through: false });
    });

    it('refuses a mix that does not add up to 100, has more than 2 decimals, misses a part or has another key, and leaves it as it was', async () => {
      const refused = async (body: object) => {
        const res = await put(`/api/accounts/${workplace.uuid}/retirement`, body);
        expect(res.status, JSON.stringify(res.body)).toBe(400);
        expect(res.body.code).toBe('VALIDATION_ERROR');
        return res.body as { message: string; details: { field: string }[] };
      };
      const sum = await refused({ asset_mix: { stock: 70, bond: 20, cash: 5 } });
      expect(sum.details[0]?.field).toBe('asset_mix');
      expect(sum.message).toBe('Stock, bonds and cash add up to 100.');
      await refused({ asset_mix: { stock: 70.005, bond: 19.995, cash: 10 } });
      await refused({ asset_mix: { stock: 80, bond: 20 } });
      await refused({ asset_mix: { stock: 110, bond: -10, cash: 0 } });
      await refused({ asset_mix: { stock: 60, bond: 30, cash: 10, gold: 0 } });
      await refused({ asset_mix: { stock: '60', bond: 30, cash: 10 } });
      await refused({ asset_mix: [60, 30, 10] });
      await refused({ asset_mix_as_of: '2026-02-30' });
      await refused({ use_look_through: 'yes' });
      // A plan's old mix fields are refused on both routes, not dropped.
      await refused({ stock_percent: 60 });
      const planMix = await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${workplace.uuid}`, { stock_percent: 60, bond_percent: 40, cash_percent: 0 });
      expect(planMix.status).toBe(400);
      // More than 2 decimals in the number's shortest form is refused, never stored or rounded.
      expect((await refused({ asset_mix: { stock: 33.3300000001, bond: 33.33, cash: 33.3399999999 } })).message).toBe('Each part of a mix has at most 2 decimals.');
      // Two decimals are fine.
      await put(`/api/accounts/${workplace.uuid}/retirement`, { asset_mix: { stock: 33.33, bond: 33.33, cash: 33.34 } }).expect(200);
      await put(`/api/accounts/${workplace.uuid}/retirement`, { asset_mix: { stock: 70, bond: 20, cash: 10 } }).expect(200);
      expect((await get(`/api/accounts/${workplace.uuid}`).expect(200)).body).toMatchObject({ asset_mix: { stock: 70, bond: 20, cash: 10 }, asset_mix_as_of: '2026-09-30' });

      // Another ledger's account is not found, and stays as it was.
      const theirs = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Their brokerage', 'investment', 'investments', 'Asset') RETURNING id, uuid`, [], other);
      await put(`/api/accounts/${theirs.uuid}/retirement`, { asset_mix: { stock: 100, bond: 0, cash: 0 }, use_look_through: true }).expect(404);
      const untouched = await one<{ asset_mix: unknown; use_look_through: boolean }>('SELECT asset_mix, use_look_through FROM accounts WHERE id = $1', [theirs.id], other);
      expect(untouched).toEqual({ asset_mix: null, use_look_through: false });
      // The split likewise.
      expect((await refused({ tax_split: { traditional: 55.0000000001, roth: 34.9999999999, taxable: 10 } })).message).toBe('Each part of a split has at most 2 decimals.');
      // The database refuses a mix that isn't an object.
      await expect(tenant.pool.query(`UPDATE accounts SET asset_mix = '[60, 40, 0]' WHERE id = $1`, [workplace.id])).rejects.toMatchObject({ code: '23514' });
    });

    it('keeps a mix and a split with their statement dates: each needs its date, a date needs its value, and clearing one clears its date', async () => {
      const facts = (uuid: string, body: object) => put(`/api/accounts/${uuid}/retirement`, body);
      const stored = async (uuid: string) => (await get(`/api/accounts/${uuid}`).expect(200)).body as Record<string, unknown>;
      // The brokerage has no mix: one without a date is refused, on both routes.
      const undated = await facts(brokerage.uuid, { asset_mix: { stock: 60, bond: 40, cash: 0 } });
      expect(undated.status).toBe(400);
      expect(undated.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'asset_mix_as_of' });
      const undatedWhole = await put(`/api/accounts/${brokerage.uuid}`, { name: 'Brokerage', account_type: 'investment', account_group: 'investments', asset_mix: { stock: 60, bond: 40, cash: 0 } });
      expect(undatedWhole.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'asset_mix_as_of' });
      expect((await facts(brokerage.uuid, { asset_mix: { stock: 60, bond: 40, cash: 0 }, asset_mix_as_of: null })).body).toMatchObject({ field: 'asset_mix_as_of' });
      // A date alone, with no mix, is refused.
      expect((await facts(brokerage.uuid, { asset_mix_as_of: '2026-10-31' })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'asset_mix_as_of' });
      expect(await stored(brokerage.uuid)).toMatchObject({ asset_mix: null, asset_mix_as_of: null });

      // The 401(k) has both: a new mix keeps the stored date, a new date the stored mix.
      await facts(workplace.uuid, { asset_mix: { stock: 65, bond: 25, cash: 10 } }).expect(200);
      expect(await stored(workplace.uuid)).toMatchObject({ asset_mix: { stock: 65, bond: 25, cash: 10 }, asset_mix_as_of: '2026-09-30' });
      // Clearing the mix clears its date; a date sent with the clearing is refused.
      expect((await facts(workplace.uuid, { asset_mix: null, asset_mix_as_of: '2026-09-30' })).body).toMatchObject({ field: 'asset_mix_as_of' });
      await facts(workplace.uuid, { asset_mix: null }).expect(200);
      expect(await stored(workplace.uuid)).toMatchObject({ asset_mix: null, asset_mix_as_of: null });
      await facts(workplace.uuid, { asset_mix: { stock: 70, bond: 20, cash: 10 }, asset_mix_as_of: '2026-09-30' }).expect(200);

      // A split the same: its date is kept with a new split, refused without one, and cleared with it.
      expect((await facts(workplace.uuid, { tax_split_as_of: null })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'tax_split_as_of' });
      await facts(workplace.uuid, { tax_split: { traditional: 55, roth: 35, taxable: 10 } }).expect(200);
      expect(await stored(workplace.uuid)).toMatchObject({ tax_split_as_of: '2026-09-30' });
      const off = await facts(workplace.uuid, { tax_treatment: 'traditional', tax_split: null });
      expect(off.status, JSON.stringify(off.body)).toBe(200);
      expect(off.body).toMatchObject({ tax_split: null, tax_split_as_of: null });
      const backUndated = await facts(workplace.uuid, { tax_treatment: 'mixed', tax_split: { traditional: 55, roth: 35, taxable: 10 } });
      expect(backUndated.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'tax_split_as_of' });
      expect((await facts(brokerage.uuid, { tax_split_as_of: '2026-09-30' })).body).toMatchObject({ field: 'tax_split_as_of' });
      await facts(workplace.uuid, { tax_treatment: 'mixed', tax_split: { traditional: 55, roth: 35, taxable: 10 }, tax_split_as_of: '2026-09-30' }).expect(200);

      // A value stored without its date (from before this rule) doesn't block an edit of anything else.
      await tenant.pool.query('UPDATE accounts SET asset_mix_as_of = NULL WHERE id = $1', [workplace.id]);
      try {
        await facts(workplace.uuid, { use_look_through: false }).expect(200);
        await put(`/api/accounts/${workplace.uuid}`, { ...accountBody, notes: 'Undated mix' }).expect(200);
      } finally {
        await tenant.pool.query(`UPDATE accounts SET asset_mix_as_of = '2026-09-30' WHERE id = $1`, [workplace.id]);
      }
    });
  });

  describe('a plan\'s rows', () => {
    it('upserts a plan person and refuses another ledger\'s person or values out of range', async () => {
      const res = await put(`/api/retirement/plans/${basePlan.uuid}/people/${self.uuid}`, {
        retirement_age_months: 65 * 12 + 6,
        annual_salary: '90000.00',
        salary_growth_percent: 1.5,
        ss_benefit_at_fra: 2800,
        ss_claim_age_months: 804,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ person_uuid: self.uuid, retirement_age_months: 786, annual_salary: '90000.00', salary_growth_percent: '1.500', planning_age_years: 95 });
      expect((await put(`/api/retirement/plans/${basePlan.uuid}/people/${self.uuid}`, { ss_claim_age_months: 700 })).status).toBe(400);
      // Money with more than 2 decimals, or past numeric(12,2), is refused, never rounded.
      for (const annual_salary of [1.234, '1.234', '9999999999.995', 99999999999, -1]) {
        expect((await put(`/api/retirement/plans/${basePlan.uuid}/people/${self.uuid}`, { annual_salary })).status, String(annual_salary)).toBe(400);
      }

      const theirs = await one('SELECT id, uuid FROM household_people LIMIT 1', [], other);
      await put(`/api/retirement/plans/${basePlan.uuid}/people/${theirs.uuid}`, { planning_age_years: 90 }).expect(404);
    });

    it('checks a spending fate whole, and refuses another ledger\'s milestone person', async () => {
      const ends = await put(`/api/retirement/plans/${basePlan.uuid}/spending/${hobby.uuid}`, { fate: 'ends' });
      expect(ends.status).toBe(400);
      expect(ends.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'milestone_kind' });
      const ok = await put(`/api/retirement/plans/${basePlan.uuid}/spending/${hobby.uuid}`, {
        fate: 'changes',
        change_percent: -30,
        milestone_kind: 'retirement',
        follows_curve: true,
      });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body).toMatchObject({ fate: 'changes', change_percent: '-30.00', milestone_kind: 'retirement', amount_basis: 'actual', inflation_class: 'general' });

      const theirs = await one('SELECT id FROM household_people LIMIT 1', [], other);
      const foreign = await put(`/api/retirement/plans/${basePlan.uuid}/spending/${hobby.uuid}`, {
        fate: 'ends',
        change_percent: null,
        milestone_kind: 'person_age',
        milestone_person_id: theirs.id,
        milestone_age_years: 70,
      });
      expect(foreign.status).toBe(400);
      expect(foreign.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'milestone_person_id' });
      const custom = await put(`/api/retirement/plans/${basePlan.uuid}/spending/${newItem.uuid}`, { amount_basis: 'custom' });
      expect(custom.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'custom_monthly_amount' });

      // A fate sent alone clears what it no longer takes.
      await put(`/api/retirement/plans/${basePlan.uuid}/spending/${newItem.uuid}`, { fate: 'changes', change_percent: 10, milestone_kind: 'date', milestone_date: '2040-01-01' }).expect(200);
      const back = await put(`/api/retirement/plans/${basePlan.uuid}/spending/${newItem.uuid}`, { fate: 'continues' });
      expect(back.status, JSON.stringify(back.body)).toBe(200);
      expect(back.body).toMatchObject({ fate: 'continues', change_percent: null, milestone_kind: null, milestone_date: null });
      await del(`/api/retirement/plans/${basePlan.uuid}/spending/${newItem.uuid}`).expect(200);
    });

    it('takes account settings, and refuses another ledger\'s account', async () => {
      const ok = await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${workplace.uuid}`, {
        annual_contribution: 12000,
        annual_employer_contribution: 4000,
        contribution_split: { traditional: 25, roth: 75 },
        employer_contribution_treatment: 'roth',
      });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body).toMatchObject({ included: true, annual_contribution: '12000.00', contribution_split: { traditional: 25, roth: 75 }, employer_contribution_treatment: 'roth' });
      expect(ok.body).not.toHaveProperty('stock_percent');
      // A contribution split is a mixed account's.
      const notMixed = await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${checking.uuid}`, { contribution_split: { traditional: 50, roth: 50 } });
      expect(notMixed.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'contribution_split' });
      expect((await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${workplace.uuid}`, { employer_contribution_treatment: 'taxable' })).status).toBe(400);
      // After-tax money is a workplace plan's, converted to Roth unless said otherwise; a contribution split of one part will do.
      const afterTax = await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${workplace.uuid}`, { annual_after_tax_contribution: 40300, after_tax_to_roth: false, contribution_split: { roth: 100 } });
      expect(afterTax.status, JSON.stringify(afterTax.body)).toBe(200);
      expect(afterTax.body).toMatchObject({ annual_contribution: '12000.00', annual_after_tax_contribution: '40300.00', after_tax_to_roth: false, contribution_split: { roth: 100 } });
      expect((await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${workplace.uuid}`, { contribution_split: { roth: 0 } })).status).toBe(400);
      // Its parts may have 6 decimals (pre-tax and Roth amounts as a split, to the cent), not 7.
      const fine = await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${workplace.uuid}`, { contribution_split: { traditional: 72.307692, roth: 27.692308 } });
      expect(fine.status, JSON.stringify(fine.body)).toBe(200);
      expect(fine.body).toMatchObject({ contribution_split: { traditional: 72.307692, roth: 27.692308 } });
      expect((await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${workplace.uuid}`, { contribution_split: { traditional: 72.3076923, roth: 27.6923077 } })).status).toBe(400);
      const notWorkplace = await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${brokerage.uuid}`, { annual_after_tax_contribution: 1000 });
      expect(notWorkplace.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'annual_after_tax_contribution' });
      await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${brokerage.uuid}`, { annual_after_tax_contribution: 0 }).expect(200);
      // Back as the model's test reads it.
      await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${workplace.uuid}`, { annual_after_tax_contribution: 0, after_tax_to_roth: true, contribution_split: { traditional: 25, roth: 75 } }).expect(200);

      const theirs = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Theirs', 'checking', 'cash', 'Asset') RETURNING id, uuid`, [], other);
      await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${theirs.uuid}`, { included: true }).expect(404);
    });

    it('adds base cash flows, checked whole, and refuses another ledger\'s person and scenario-only fields', async () => {
      const pension = await post(`/api/retirement/plans/${basePlan.uuid}/cash-flows`, {
        name: 'Pension',
        direction: 'income',
        kind: 'pension',
        amount: 1000,
        frequency: 'monthly',
        start_kind: 'person_age',
        start_person_id: self.id,
        start_age_years: 65,
        cola_percent: 1,
      });
      expect(pension.status, JSON.stringify(pension.body)).toBe(201);
      expect(pension.body).toMatchObject({ name: 'Pension', amount: '1000.00', start_kind: 'person_age', end_kind: 'never', excluded: false, overrides_cash_flow_uuid: null });
      await post(`/api/retirement/plans/${basePlan.uuid}/cash-flows`, { name: 'Car', direction: 'expense', kind: 'expense', amount: 30000, frequency: 'once', every_n_years: 8 }).expect(201);

      expect((await post(`/api/retirement/plans/${basePlan.uuid}/cash-flows`, { name: 'X', direction: 'income' })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'kind' });
      const startless = await post(`/api/retirement/plans/${basePlan.uuid}/cash-flows`, { name: 'X', direction: 'income', kind: 'other', amount: 1, frequency: 'annual', start_kind: 'date' });
      expect(startless.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'start_date' });
      const backwards = await post(`/api/retirement/plans/${basePlan.uuid}/cash-flows`, {
        name: 'X', direction: 'income', kind: 'other', amount: 1, frequency: 'annual', start_kind: 'date', start_date: '2050-01-01', end_kind: 'date', end_date: '2040-01-01',
      });
      expect(backwards.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'end_date' });
      expect((await post(`/api/retirement/plans/${basePlan.uuid}/cash-flows`, { name: 'X', direction: 'income', kind: 'other', amount: '9999999999.999', frequency: 'annual' })).status).toBe(400);
      const once = await post(`/api/retirement/plans/${basePlan.uuid}/cash-flows`, { name: 'X', direction: 'income', kind: 'windfall', amount: 1, frequency: 'once', end_kind: 'retirement' });
      expect(once.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'end_kind' });
      const override = await post(`/api/retirement/plans/${basePlan.uuid}/cash-flows`, { overrides_cash_flow_id: pension.body.id, amount: 2 });
      expect(override.status).toBe(400);
      expect(override.body.field).toBe('overrides_cash_flow_id');

      const theirs = await one('SELECT id FROM household_people LIMIT 1', [], other);
      const foreign = await post(`/api/retirement/plans/${basePlan.uuid}/cash-flows`, {
        name: 'X', direction: 'income', kind: 'other', amount: 1, frequency: 'annual', owner_person_id: theirs.id,
      });
      expect(foreign.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'owner_person_id' });

      const edited = await put(`/api/retirement/plans/${basePlan.uuid}/cash-flows/${pension.body.uuid}`, { amount: 1100 });
      expect(edited.status, JSON.stringify(edited.body)).toBe(200);
      expect(edited.body).toMatchObject({ amount: '1100.00', start_age_years: 65 });
      const list = await get(`/api/retirement/plans/${basePlan.uuid}/cash-flows`).expect(200);
      expect(list.body.cash_flows.map((f: { name: string }) => f.name)).toEqual(['Pension', 'Car']);
    });

    it('refuses to delete a person a plan names, and deletes one it no longer names', async () => {
      const inUse = await del(`/api/household-people/${spouse.uuid}`);
      expect(inUse.status).toBe(409);
      expect(inUse.body.code).toBe('PERSON_IN_USE');
      await del(`/api/retirement/plans/${basePlan.uuid}/people/${spouse.uuid}`).expect(200);
      await del(`/api/retirement/plans/${basePlan.uuid}/people/${spouse.uuid}`).expect(404);
      // Still named by nothing else: now it may go. (Put back for the model below.)
      const temp = (await post('/api/household-people', { name: 'Temp', birth_date: '1990-01-01', relationship: 'other' })).body;
      await put(`/api/retirement/plans/${basePlan.uuid}/spending/${newItem.uuid}`, { fate: 'ends', milestone_kind: 'person_age', milestone_person_id: temp.id, milestone_age_years: 18 }).expect(200);
      expect((await del(`/api/household-people/${temp.uuid}`)).body.code).toBe('PERSON_IN_USE');
      await del(`/api/retirement/plans/${basePlan.uuid}/spending/${newItem.uuid}`).expect(200);
      await del(`/api/household-people/${temp.uuid}`).expect(200);
      await put(`/api/retirement/plans/${basePlan.uuid}/people/${spouse.uuid}`, { annual_salary: 50000, retirement_age_months: 67 * 12 }).expect(200);
    });
  });

  describe('the model', () => {
    it('reads a taxable account’s gains share from its lots’ unrealized gain', async () => {
      // Each lot's basis from 100.00 a share to 60.00: 40.00 of gain on each of 20 shares, 800.00 over 2,000.00.
      await tenant.pool.query('UPDATE tax_lots SET cost_basis_per_share = 60, total_cost_basis = 600 WHERE account_id = $1', [brokerage.id]);
      try {
        const answer = await model(basePlan.uuid);
        expect(answer.model.accounts.find((a) => a.uuid === brokerage.uuid)?.gains_fraction).toBeCloseTo(0.4, 10);
      } finally {
        await tenant.pool.query('UPDATE tax_lots SET cost_basis_per_share = 100, total_cost_basis = 1000 WHERE account_id = $1', [brokerage.id]);
      }
    });

    it('reads balances, allocation and fees: the look-through where it is chosen, the account\'s mix, and the treatment', async () => {
      const answer = await model(basePlan.uuid);
      expect(answer.plan).toEqual({ uuid: basePlan.uuid, name: 'Our plan', is_scenario: false, base_plan_uuid: basePlan.uuid });
      expect(answer.warnings).toEqual([]);
      expect(answer.model.start_date).toBe(today);

      const acct = (uuid: string) => answer.model.accounts.find((a) => a.uuid === uuid);
      const meta = (uuid: string) => answer.accounts.find((a) => a.account_uuid === uuid);
      // Liabilities aren't in the plan.
      expect(answer.accounts.map((a) => a.name)).toEqual(['Brokerage', 'Checking', 'Workplace 401k']);

      const checkingBalance = await one<{ cents: number }>('SELECT (calculate_account_balance($1) * 100)::int AS cents', [checking.id]);
      expect(acct(checking.uuid)).toMatchObject({ balance_cents: checkingBalance.cents, tax_treatment: 'cash', included: true, allocation: { stock: 0, bond: 0, cash: 1 }, fee_percent: 0 });
      expect(meta(checking.uuid)).toMatchObject({ allocation_source: 'default', allocation_as_of: null, tax_treatment: null, suggested_tax_treatment: 'cash', source: 'default' });

      // The fund's latest snapshot (60/40, not the older all-cash one) and the bond fund by its type: 30/70.
      const b = acct(brokerage.uuid);
      expect(b).toMatchObject({ balance_cents: 200_000, tax_treatment: 'taxable' });
      expect(b?.allocation.stock).toBeCloseTo(0.3, 10);
      expect(b?.allocation.bond).toBeCloseTo(0.7, 10);
      expect(b?.allocation.cash).toBeCloseTo(0, 10);
      // Value-weighted: (0.10 + 0.50) / 2.
      expect(b?.fee_percent).toBeCloseTo(0.3, 10);
      // Bought at the price it has: no gain, so withdrawals from it are all basis. Accounts without lots say nothing.
      expect(b?.gains_fraction).toBe(0);
      expect(acct(checking.uuid)?.gains_fraction).toBeNull();
      expect(acct(workplace.uuid)?.gains_fraction).toBeNull();
      // As of the oldest data it rests on: the fund's composition snapshot, 10 days old (the prices are a day old).
      const days = await one<{ ten: string; one: string }>('SELECT (app_today() - 10)::text AS ten, (app_today() - 1)::text AS one');
      expect(meta(brokerage.uuid)).toMatchObject({
        allocation_source: 'look_through', allocation_as_of: days.ten, prices_as_of: days.one, holdings_value_cents: 200_000,
        has_holdings: true, use_look_through: true, asset_mix: null, look_through_unavailable: false,
      });

      // The account's own mix, the contributions and the Roth parts.
      expect(acct(workplace.uuid)).toMatchObject({
        tax_treatment: 'mixed',
        owner_person_uuid: self.uuid,
        allocation: { stock: 0.7, bond: 0.2, cash: 0.1 },
        annual_contribution_cents: 1_200_000,
        annual_employer_contribution_cents: 400_000,
        tax_split: { traditional: 0.55, roth: 0.35, taxable: 0.1 },
        tax_split_as_of: '2026-09-30',
        contribution_split: { traditional: 0.25, roth: 0.75 },
        employer_contribution_treatment: 'roth',
      });
      expect(meta(workplace.uuid)).toMatchObject({
        allocation_source: 'account', allocation_as_of: '2026-09-30', source: 'base', asset_mix: { stock: 70, bond: 20, cash: 10 },
        asset_mix_as_of: '2026-09-30', use_look_through: false, has_holdings: false, prices_as_of: null,
      });
    });

    it('takes the account\'s mix over the holdings unless the look-through is chosen, keeping the holdings\' fee either way', async () => {
      const facts = (uuid: string, body: object) => put(`/api/accounts/${uuid}/retirement`, body).expect(200);
      const brokerageOf = (answer: RetirementModelAnswer) => ({
        account: answer.model.accounts.find((a) => a.uuid === brokerage.uuid),
        meta: answer.accounts.find((a) => a.account_uuid === brokerage.uuid),
      });
      try {
        // Unchecked, with a mix: the mix, dated by its statement; the prices still date the fee.
        await facts(brokerage.uuid, { use_look_through: false, asset_mix: { stock: 90, bond: 10, cash: 0 }, asset_mix_as_of: '2026-10-31' });
        let { account, meta } = brokerageOf(await model(basePlan.uuid));
        expect(account?.allocation).toEqual({ stock: 0.9, bond: 0.1, cash: 0 });
        expect(meta).toMatchObject({ allocation_source: 'account', allocation_as_of: '2026-10-31', has_holdings: true, holdings_value_cents: 200_000, look_through_unavailable: false });
        expect(meta?.prices_as_of).not.toBeNull();
        expect(account?.fee_percent).toBeCloseTo(0.3, 10);

        // Checked: the look-through wins over the mix.
        await facts(brokerage.uuid, { use_look_through: true });
        ({ account, meta } = brokerageOf(await model(basePlan.uuid)));
        expect(meta?.allocation_source).toBe('look_through');
        expect(account?.allocation.stock).toBeCloseTo(0.3, 10);
        expect(account?.fee_percent).toBeCloseTo(0.3, 10);

        // Unchecked without a mix: the default 60/40 for an investment account, with a prompt to set one.
        await facts(brokerage.uuid, { use_look_through: false, asset_mix: null, asset_mix_as_of: null });
        let answer = await model(basePlan.uuid);
        ({ account, meta } = brokerageOf(answer));
        expect(account?.allocation).toEqual({ stock: 0.6, bond: 0.4, cash: 0 });
        expect(meta).toMatchObject({ allocation_source: 'default', allocation_as_of: null });
        expect(account?.fee_percent).toBeCloseTo(0.3, 10);
        expect(answer.warnings).toEqual([expect.objectContaining({ code: 'ASSET_MIX_MISSING', account_uuid: brokerage.uuid })]);

        // Left out of the plan: no prompt.
        await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${brokerage.uuid}`, { included: false }).expect(200);
        expect((await model(basePlan.uuid)).warnings).toEqual([]);
        await del(`/api/retirement/plans/${basePlan.uuid}/accounts/${brokerage.uuid}`).expect(200);

        // Checked on an account with no priced holdings (the 401(k)): its mix, and the source says the look-through was unavailable.
        await facts(workplace.uuid, { use_look_through: true });
        answer = await model(basePlan.uuid);
        const workplaceMeta = answer.accounts.find((a) => a.account_uuid === workplace.uuid);
        expect(workplaceMeta).toMatchObject({ allocation_source: 'account', use_look_through: true, has_holdings: false, look_through_unavailable: true, allocation_as_of: '2026-09-30' });
        expect(answer.model.accounts.find((a) => a.uuid === workplace.uuid)?.allocation).toEqual({ stock: 0.7, bond: 0.2, cash: 0.1 });
        // …and without a mix either, the default, with the prompt.
        await facts(workplace.uuid, { asset_mix: null });
        answer = await model(basePlan.uuid);
        expect(answer.accounts.find((a) => a.account_uuid === workplace.uuid)).toMatchObject({ allocation_source: 'default', look_through_unavailable: true });
        expect(answer.warnings.filter((w) => w.account_uuid === workplace.uuid)).toEqual([
          expect.objectContaining({ code: 'ASSET_MIX_MISSING', message: expect.stringContaining('no priced holdings') }),
        ]);

        // A cash account at the default is all cash, and no prompt.
        expect(answer.warnings.some((w) => w.account_uuid === checking.uuid)).toBe(false);

        // A scenario reads the same mix: it is the account's.
        const probe = (await post('/api/retirement/plans', { name: 'Mix probe', parent_plan_uuid: basePlan.uuid }).expect(201)).body;
        await facts(workplace.uuid, { asset_mix: { stock: 50, bond: 50, cash: 0 }, asset_mix_as_of: '2026-10-31' });
        const inScenario = await model(probe.uuid);
        expect(inScenario.model.accounts.find((a) => a.uuid === workplace.uuid)?.allocation).toEqual({ stock: 0.5, bond: 0.5, cash: 0 });
        await del(`/api/retirement/scenarios/${probe.uuid}`).expect(200);
      } finally {
        await facts(brokerage.uuid, { use_look_through: true, asset_mix: null, asset_mix_as_of: null });
        await facts(workplace.uuid, { use_look_through: false, asset_mix: { stock: 70, bond: 20, cash: 10 }, asset_mix_as_of: '2026-09-30' });
      }
    });

    it('leaves out accounts whose balance is unavailable, with a warning for each', async () => {
      vi.spyOn(accountBalanceService, 'tryGetBalances').mockResolvedValueOnce(null);
      const answer = await model(basePlan.uuid);
      expect(answer.model.accounts).toEqual([]);
      expect(answer.warnings.filter((w) => w.account_uuid !== null).map((w) => [w.code, w.account_uuid]).sort()).toEqual(
        [checking.uuid, brokerage.uuid, workplace.uuid].map((uuid) => ['BALANCE_UNAVAILABLE', uuid]).sort(),
      );
      // With no account left, the salary's surplus has nowhere to go but the unallocated savings: said too.
      expect(answer.warnings.filter((w) => w.account_uuid === null).map((w) => w.code)).toEqual(['SURPLUS_NO_ACCOUNT']);
      expect(answer.accounts.every((a) => a.balance_unavailable && a.balance_cents === null && !a.in_model)).toBe(true);
    });

    it('leaves out a mixed account whose stored split no longer adds up, with a warning', async () => {
      await tenant.pool.query(`UPDATE accounts SET tax_split = '{"traditional": 60, "roth": 30}' WHERE id = $1`, [workplace.id]);
      try {
        const answer = await model(basePlan.uuid);
        expect(answer.warnings).toEqual([expect.objectContaining({ code: 'TAX_SPLIT_INVALID', account_uuid: workplace.uuid })]);
        expect(answer.model.accounts.find((a) => a.uuid === workplace.uuid)).toBeUndefined();
      } finally {
        await tenant.pool.query(`UPDATE accounts SET tax_split = '{"traditional": 55, "roth": 35, "taxable": 10}' WHERE id = $1`, [workplace.id]);
      }
    });

    it('averages the last 12 complete months of each expense item, with the bill and plan fallbacks', async () => {
      const answer = await model(basePlan.uuid);
      const meta = (uuid: string) => answer.spending.find((s) => s.budget_item_uuid === uuid);
      const line = (uuid: string) => answer.model.spending.find((s) => s.budget_item_uuid === uuid);
      // Expense items only, not archived; the income item is a hint.
      expect(answer.spending.map((s) => s.name).sort()).toEqual(['Groceries', 'Hobby', 'Insurance', 'New thing']);
      expect(answer.income_items).toEqual([
        { budget_item_uuid: salary.uuid, name: 'Paycheck', actual_monthly_cents: 600_000, history_months: 12, planned_monthly_cents: 500_000 },
      ]);

      // 100.00 a month over 12 (the 999.00 outside the window not counted).
      expect(meta(groceries.uuid)).toMatchObject({ actual_monthly_cents: 10_000, actual_source: 'history', history_months: 12, planned_monthly_cents: 40_000, source: 'default', row: null });
      expect(line(groceries.uuid)).toMatchObject({ monthly_cents: 10_000, essential: true, fate: 'continues', inflation_class: 'general', milestone: null });
      // Three months of 30.00 since its spending began: 30.00, not 7.50.
      expect(meta(hobby.uuid)).toMatchObject({ actual_monthly_cents: 3_000, history_months: 3, source: 'base' });
      expect(line(hobby.uuid)).toMatchObject({ essential: false, fate: 'changes', change_percent: -30, milestone: { kind: 'retirement', person_uuid: null }, follows_curve: true });
      // A bill without history: 600.00 every 6 months is 100.00 a month; healthcare by its category's name.
      expect(meta(insurance.uuid)).toMatchObject({ actual_monthly_cents: 10_000, actual_source: 'bill', history_months: 0 });
      expect(line(insurance.uuid)).toMatchObject({ inflation_class: 'healthcare' });
      // No history and no bill: its plan amount.
      expect(meta(newItem.uuid)).toMatchObject({ actual_monthly_cents: 5_000, actual_source: 'planned' });
    });

    it("carries each spending item's category and its parent, and reads a subcategory's path for the healthcare default", async () => {
      const answer = await model(basePlan.uuid);
      const meta = (uuid: string) => answer.spending.find((s) => s.budget_item_uuid === uuid);
      // A top-level category: no parent.
      expect(meta(groceries.uuid)).toMatchObject({ category_name: 'Food', parent_category_uuid: null, parent_category_name: null });
      expect(meta(groceries.uuid)?.category_uuid).toEqual(expect.any(String));
      // No category at all.
      expect(meta(hobby.uuid)).toMatchObject({ category_uuid: null, category_name: null, parent_category_uuid: null, parent_category_name: null });

      // A subcategory: its own name, and its parent's. "Premiums" alone says nothing of health; under
      // "Medical" its default fate grows with healthcare's inflation.
      const medical = await one(`INSERT INTO categories (name) VALUES ('Medical') RETURNING id, uuid`);
      const premiums = await one(`INSERT INTO categories (name, parent_id) VALUES ('Premiums', $1) RETURNING id, uuid`, [medical.id]);
      const dental = await one(`INSERT INTO budget_items (name, expense_type, priority, category_id, default_budget_amount) VALUES ('Dental plan', 'Expense', 'Essential', $1, 20) RETURNING id, uuid`, [premiums.id]);
      try {
        const after = await model(basePlan.uuid);
        expect(after.spending.find((s) => s.budget_item_uuid === dental.uuid)).toMatchObject({
          category_uuid: premiums.uuid,
          category_name: 'Premiums',
          parent_category_uuid: medical.uuid,
          parent_category_name: 'Medical',
          source: 'default',
        });
        expect(after.model.spending.find((s) => s.budget_item_uuid === dental.uuid)).toMatchObject({ inflation_class: 'healthcare', essential: true });
        // The items come grouped by category: the top-level category's name, then its subcategories'.
        const names = after.spending.map((s) => [s.parent_category_name ?? s.category_name, s.parent_category_name ? s.category_name : null]);
        const medicalAt = names.findIndex(([top]) => top === 'Medical');
        expect(medicalAt).toBeGreaterThan(names.findIndex(([top]) => top === 'Health Insurance'));
      } finally {
        await tenant.pool.query('DELETE FROM budget_items WHERE id = $1', [dental.id]);
        await tenant.pool.query('DELETE FROM categories WHERE id = ANY($1)', [[premiums.id, medical.id]]);
      }
    });

    it('groups an item four levels down under its top-level category, with the path below it', async () => {
      const top = await one(`INSERT INTO categories (name) VALUES ('Living') RETURNING id, uuid`);
      const mid = await one(`INSERT INTO categories (name, parent_id) VALUES ('Health', $1) RETURNING id, uuid`, [top.id]);
      const low = await one(`INSERT INTO categories (name, parent_id) VALUES ('Cover', $1) RETURNING id, uuid`, [mid.id]);
      const leaf = await one(`INSERT INTO categories (name, parent_id) VALUES ('Vision', $1) RETURNING id, uuid`, [low.id]);
      const glasses = await one(`INSERT INTO budget_items (name, expense_type, priority, category_id, default_budget_amount) VALUES ('Glasses', 'Expense', 'Essential', $1, 15) RETURNING id, uuid`, [leaf.id]);
      const checkup = await one(`INSERT INTO budget_items (name, expense_type, priority, category_id, default_budget_amount) VALUES ('Checkup', 'Expense', 'Essential', $1, 10) RETURNING id, uuid`, [mid.id]);
      try {
        const after = await model(basePlan.uuid);
        const meta = (uuid: string) => after.spending.find((s) => s.budget_item_uuid === uuid);
        expect(meta(glasses.uuid)).toMatchObject({ category_uuid: leaf.uuid, category_name: 'Health › Cover › Vision', parent_category_uuid: top.uuid, parent_category_name: 'Living' });
        expect(meta(checkup.uuid)).toMatchObject({ category_uuid: mid.uuid, category_name: 'Health', parent_category_uuid: top.uuid, parent_category_name: 'Living' });
        // "Health" in the path makes it healthcare, as a subcategory's parent did.
        expect(after.model.spending.find((s) => s.budget_item_uuid === glasses.uuid)).toMatchObject({ inflation_class: 'healthcare' });
      } finally {
        await tenant.pool.query('DELETE FROM budget_items WHERE id = ANY($1)', [[glasses.id, checkup.id]]);
        await tenant.pool.query('DELETE FROM categories WHERE id = ANY($1)', [[leaf.id, low.id, mid.id, top.id]]);
      }
    });

    it('divides by calendar months, counting a month the ledger has no budget period for', async () => {
      // An item begun on the 20th three months back (a part month, counted whole), spent in that
      // month and last month; the month between has no budget period at all.
      const start = addMonths(firstOfMonth(today), -3);
      const gym = await one(
        `INSERT INTO budget_items (name, expense_type, default_budget_amount, created_at) VALUES ('Gym', 'Expense', 999, ($1::date + 19) + time '12:00') RETURNING id, uuid`,
        [start],
      );
      const gap = addMonths(firstOfMonth(today), -2);
      await tenant.pool.query('DELETE FROM budget_period WHERE start_date = $1', [gap]);
      expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM budget_period WHERE start_date = $1', [gap])).n).toBe(0);
      for (const [k, amount] of [[-3, '-45.00'], [-2, '-15.00'], [-1, '-30.00']] as const) {
        await tenant.pool.query(
          `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id) VALUES ($1, $2, $3, 'expense', 'Fixture', $4)`,
          [checking.id, amount, addMonths(firstOfMonth(today), k).slice(0, 8) + '25', gym.id],
        );
      }
      const answer = await model(basePlan.uuid);
      // 90.00 over 3 calendar months, the gap month included.
      expect(answer.spending.find((s) => s.budget_item_uuid === gym.uuid)).toMatchObject({ actual_monthly_cents: 3_000, actual_source: 'history', history_months: 3 });
      // Groceries' gap-month transaction lost its period, and still counts: 100.00 a month over 12.
      expect(answer.spending.find((s) => s.budget_item_uuid === groceries.uuid)).toMatchObject({ actual_monthly_cents: 10_000, history_months: 12 });
      await tenant.pool.query('DELETE FROM transactions WHERE budget_item_id = $1', [gym.id]);
      await tenant.pool.query('DELETE FROM budget_items WHERE id = $1', [gym.id]);
    });

    it('uses the planned or a custom amount by the basis', async () => {
      await put(`/api/retirement/plans/${basePlan.uuid}/spending/${groceries.uuid}`, { amount_basis: 'planned' }).expect(200);
      expect((await model(basePlan.uuid)).model.spending.find((s) => s.budget_item_uuid === groceries.uuid)?.monthly_cents).toBe(40_000);
      await put(`/api/retirement/plans/${basePlan.uuid}/spending/${groceries.uuid}`, { amount_basis: 'custom', custom_monthly_amount: '123.45' }).expect(200);
      expect((await model(basePlan.uuid)).model.spending.find((s) => s.budget_item_uuid === groceries.uuid)?.monthly_cents).toBe(12_345);
      await del(`/api/retirement/plans/${basePlan.uuid}/spending/${groceries.uuid}`).expect(200);
    });

    it('carries the people and cash flows', async () => {
      const answer = await model(basePlan.uuid);
      expect(answer.model.people.find((p) => p.uuid === self.uuid)).toMatchObject({
        in_plan: true,
        birth_date: '1980-03-15',
        retirement_age_months: 786,
        annual_salary_cents: 9_000_000,
        salary_growth_percent: 1.5,
        ss_benefit_at_fra_cents: 280_000,
        ss_claim_age_months: 804,
      });
      const pension = answer.model.cash_flows.find((f) => f.name === 'Pension');
      expect(pension).toMatchObject({
        amount_cents: 110_000,
        frequency: 'monthly',
        start: { kind: 'person_age', person_uuid: self.uuid, age_years: 65 },
        end: { kind: 'never' },
        cola_percent: 1,
      });
      expect(answer.model.cash_flows.find((f) => f.name === 'Car')).toMatchObject({ frequency: 'once', every_n_years: 8, start: { kind: 'now' }, end: { kind: 'never' } });
      expect(answer.model.settings.inflation_percent).toBe(2.4);
    });
  });

  describe('survivors: a death age, the survivor spending share and a pension\'s survivor share', () => {
    it('takes them in a scenario over the base, and refuses them out of range', async () => {
      const scenario = (await post('/api/retirement/plans', { name: 'Early death', parent_plan_uuid: basePlan.uuid }).expect(201)).body as { uuid: string };
      const row = await put(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}`, { death_age_years: 72 });
      expect(row.status, JSON.stringify(row.body)).toBe(200);
      expect(row.body).toMatchObject({ death_age_years: 72, planning_age_years: 95, overridden_fields: ['death_age_years'] });
      for (const death_age_years of [121, -1, 72.5, 'old']) {
        expect((await put(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}`, { death_age_years })).status, String(death_age_years)).toBe(400);
      }
      expect((await model(scenario.uuid)).model.people.find((p) => p.uuid === self.uuid)?.death_age_years).toBe(72);
      expect((await model(basePlan.uuid)).model.people.find((p) => p.uuid === self.uuid)?.death_age_years).toBeNull();

      await put(`/api/retirement/plans/${scenario.uuid}`, { settings: { survivor_spending_percent: 60 } }).expect(200);
      expect((await model(scenario.uuid)).model.settings.survivor_spending_percent).toBe(60);
      expect((await model(basePlan.uuid)).model.settings.survivor_spending_percent).toBe(75);
      expect((await put(`/api/retirement/plans/${scenario.uuid}`, { settings: { survivor_spending_percent: 101 } })).status).toBe(400);

      const flow = await post(`/api/retirement/plans/${basePlan.uuid}/cash-flows`, {
        name: 'Joint pension', direction: 'income', kind: 'pension', amount: 500, frequency: 'monthly', owner_person_id: self.id, survivor_percent: 50,
      });
      expect(flow.status, JSON.stringify(flow.body)).toBe(201);
      expect(flow.body).toMatchObject({ survivor_percent: '50.00' });
      for (const survivor_percent of [100.5, -1, 33.333]) {
        expect((await put(`/api/retirement/plans/${basePlan.uuid}/cash-flows/${flow.body.uuid}`, { survivor_percent })).status, String(survivor_percent)).toBe(400);
      }
      const change = await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { overrides_cash_flow_id: flow.body.id, survivor_percent: 100 });
      expect(change.status, JSON.stringify(change.body)).toBe(201);
      expect(change.body).toMatchObject({ survivor_percent: '100.00', overridden_fields: ['survivor_percent'] });
      expect((await model(scenario.uuid)).model.cash_flows.find((f) => f.uuid === change.body.uuid)?.survivor_percent).toBe(100);
      expect((await model(basePlan.uuid)).model.cash_flows.find((f) => f.uuid === flow.body.uuid)?.survivor_percent).toBe(50);
      // The base flow cleared to null reads as none.
      const cleared = await put(`/api/retirement/plans/${basePlan.uuid}/cash-flows/${flow.body.uuid}`, { survivor_percent: null });
      expect(cleared.body).toMatchObject({ survivor_percent: null });

      await del(`/api/retirement/plans/${basePlan.uuid}/cash-flows/${flow.body.uuid}`).expect(200);
      await del(`/api/retirement/scenarios/${scenario.uuid}`).expect(200);
    });
  });

  describe('a scenario, merged over the base', () => {
    let scenario: { uuid: string; id: number };

    it('overrides a person from the base row, and "Use base" brings the base back', async () => {
      const made = (await post('/api/retirement/plans', { name: 'Work longer', parent_plan_uuid: basePlan.uuid }).expect(201)).body as { uuid: string };
      scenario = { uuid: made.uuid, id: await planId(made.uuid) };
      const row = await put(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}`, { retirement_age_months: 70 * 12 });
      expect(row.status, JSON.stringify(row.body)).toBe(200);
      // Only the age sent: the rest is the base's.
      expect(row.body).toMatchObject({ retirement_age_months: 840, annual_salary: '90000.00', ss_benefit_at_fra: '2800.00' });

      let answer = await model(scenario.uuid);
      expect(answer.plan).toMatchObject({ is_scenario: true, base_plan_uuid: basePlan.uuid });
      expect(answer.model.people.find((p) => p.uuid === self.uuid)?.retirement_age_months).toBe(840);
      expect(answer.people.find((p) => p.person_uuid === self.uuid)?.source).toBe('scenario');
      expect(answer.people.find((p) => p.person_uuid === spouse.uuid)?.source).toBe('base');

      await del(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}`).expect(200);
      answer = await model(scenario.uuid);
      expect(answer.model.people.find((p) => p.uuid === self.uuid)?.retirement_age_months).toBe(786);
      expect(answer.people.find((p) => p.person_uuid === self.uuid)?.source).toBe('base');
      // The base plan never saw it.
      expect((await model(basePlan.uuid)).model.people.find((p) => p.uuid === self.uuid)?.retirement_age_months).toBe(786);
    });

    it('merges settings, accounts and spending', async () => {
      await put(`/api/retirement/plans/${scenario.uuid}`, { settings: { inflation_percent: 3, ss_cut: { percent: 30 } } }).expect(200);
      await put(`/api/retirement/plans/${scenario.uuid}/accounts/${checking.uuid}`, { included: false }).expect(200);
      await put(`/api/retirement/plans/${scenario.uuid}/spending/${groceries.uuid}`, { fate: 'excluded' }).expect(200);
      const answer = await model(scenario.uuid);
      expect(answer.model.settings).toMatchObject({ inflation_percent: 3, ss_cut: { enabled: true, from_year: 2033, percent: 30 }, return_set: 'vanguard_2026_09' });
      expect(answer.model.accounts.find((a) => a.uuid === checking.uuid)?.included).toBe(false);
      expect(answer.accounts.find((a) => a.account_uuid === checking.uuid)?.source).toBe('scenario');
      // The workplace row is the base's.
      expect(answer.model.accounts.find((a) => a.uuid === workplace.uuid)?.annual_contribution_cents).toBe(1_200_000);
      expect(answer.accounts.find((a) => a.account_uuid === workplace.uuid)?.source).toBe('base');
      expect(answer.model.spending.find((s) => s.budget_item_uuid === groceries.uuid)?.fate).toBe('excluded');
      expect(answer.spending.find((s) => s.budget_item_uuid === groceries.uuid)?.source).toBe('scenario');
      // The hobby's fate is the base's.
      expect(answer.spending.find((s) => s.budget_item_uuid === hobby.uuid)).toMatchObject({ source: 'base' });
      expect((await model(basePlan.uuid)).model.settings.inflation_percent).toBe(2.4);
    });

    it('replaces, removes and adds cash flows, and brings a base flow back when its change goes', async () => {
      const baseFlows = (await get(`/api/retirement/plans/${basePlan.uuid}/cash-flows`).expect(200)).body.cash_flows as Array<{ id: number; uuid: string; name: string }>;
      const pension = baseFlows.find((f) => f.name === 'Pension')!;
      const car = baseFlows.find((f) => f.name === 'Car')!;

      const changed = await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { overrides_cash_flow_id: pension.id, amount: 1500 });
      expect(changed.status, JSON.stringify(changed.body)).toBe(201);
      // Its other fields are the base flow's.
      expect(changed.body).toMatchObject({ name: 'Pension', amount: '1500.00', start_age_years: 65, overrides_cash_flow_uuid: pension.uuid });
      const again = await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { overrides_cash_flow_id: pension.id, amount: 1 });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('CASH_FLOW_OVERRIDE_EXISTS');
      const removed = await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { overrides_cash_flow_id: car.id, excluded: true });
      expect(removed.status, JSON.stringify(removed.body)).toBe(201);
      const added = (await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { name: 'Part-time', direction: 'income', kind: 'part_time', amount: 2000, frequency: 'monthly', start_kind: 'retirement', end_kind: 'person_age', end_person_id: self.id, end_age_years: 70 }).expect(201)).body;
      // A scenario's own flow can't override another of its own.
      const ownOverride = await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { overrides_cash_flow_id: added.id, amount: 1 });
      expect(ownOverride.status).toBe(400);
      expect(ownOverride.body.field).toBe('overrides_cash_flow_id');

      let answer = await model(scenario.uuid);
      expect(answer.model.cash_flows.map((f) => [f.name, f.amount_cents])).toEqual([['Pension', 150_000], ['Part-time', 200_000]]);
      expect(answer.cash_flows).toEqual([
        { uuid: changed.body.uuid, source: 'scenario', overrides_cash_flow_uuid: pension.uuid, overridden_fields: ['amount'] },
        { uuid: added.uuid, source: 'scenario', overrides_cash_flow_uuid: null, overridden_fields: [] },
      ]);
      expect(answer.removed_cash_flows).toEqual([{ base_cash_flow_uuid: car.uuid, exclusion_uuid: removed.body.uuid }]);
      expect(answer.model.cash_flows.find((f) => f.name === 'Part-time')).toMatchObject({ start: { kind: 'retirement', person_uuid: null }, end: { kind: 'person_age', person_uuid: self.uuid, age_years: 70 } });

      // Use base for both: the base flows come back.
      await del(`/api/retirement/plans/${scenario.uuid}/cash-flows/${changed.body.uuid}`).expect(200);
      await del(`/api/retirement/plans/${scenario.uuid}/cash-flows/${removed.body.uuid}`).expect(200);
      answer = await model(scenario.uuid);
      expect(answer.model.cash_flows.map((f) => [f.name, f.amount_cents])).toEqual([['Pension', 110_000], ['Car', 3_000_000], ['Part-time', 200_000]]);
      expect(answer.cash_flows.map((f) => f.source)).toEqual(['base', 'base', 'scenario']);
      // A flow of another plan isn't this one's: 404.
      await put(`/api/retirement/plans/${scenario.uuid}/cash-flows/${pension.uuid}`, { amount: 1 }).expect(404);
    });

    it('keeps only the fields a scenario changed: a later change of the base reaches the rest', async () => {
      const row = await put(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}`, { retirement_age_months: 70 * 12 });
      expect(row.body.overridden_fields).toEqual(['retirement_age_months']);
      await put(`/api/retirement/plans/${basePlan.uuid}/people/${self.uuid}`, { annual_salary: 95000 }).expect(200);
      try {
        const answer = await model(scenario.uuid);
        expect(answer.model.people.find((p) => p.uuid === self.uuid)).toMatchObject({ retirement_age_months: 840, annual_salary_cents: 9_500_000 });
        expect(answer.people.find((p) => p.person_uuid === self.uuid)).toMatchObject({ source: 'scenario', overridden_fields: ['retirement_age_months'] });
        // A second change adds to the list; the base row's list stays empty.
        const second = await put(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}`, { planning_age_years: 100 });
        expect(second.body.overridden_fields).toEqual(['retirement_age_months', 'planning_age_years']);
        const baseRow = await one<{ overridden_fields: string[] }>('SELECT overridden_fields FROM retirement_plan_people WHERE plan_id = $1 AND person_id = $2', [basePlan.id, self.id]);
        expect(baseRow.overridden_fields).toEqual([]);
      } finally {
        await put(`/api/retirement/plans/${basePlan.uuid}/people/${self.uuid}`, { annual_salary: 90000 }).expect(200);
        await del(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}`).expect(200);
      }
    });

    it("lays a changed flow's fields over the base flow: a renamed base flow reaches its change", async () => {
      const baseFlows = (await get(`/api/retirement/plans/${basePlan.uuid}/cash-flows`).expect(200)).body.cash_flows as Array<{ id: number; uuid: string; name: string }>;
      const pension = baseFlows.find((f) => f.name === 'Pension')!;
      const changed = (await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { overrides_cash_flow_id: pension.id, amount: 1500 }).expect(201)).body;
      expect(changed.overridden_fields).toEqual(['amount']);
      await put(`/api/retirement/plans/${basePlan.uuid}/cash-flows/${pension.uuid}`, { name: 'Union pension', start_age_years: 66 }).expect(200);
      try {
        let answer = await model(scenario.uuid);
        expect(answer.model.cash_flows.find((f) => f.uuid === changed.uuid)).toMatchObject({ name: 'Union pension', amount_cents: 150_000, start: { kind: 'person_age', age_years: 66 } });
        expect(answer.cash_flows.find((f) => f.uuid === changed.uuid)?.overridden_fields).toEqual(['amount']);
        // The scenario's list answers the change as it reads, not as it was written.
        const listed = (await get(`/api/retirement/plans/${scenario.uuid}/cash-flows`).expect(200)).body.cash_flows as Array<{ uuid: string; name: string; amount: string }>;
        expect(listed.find((f) => f.uuid === changed.uuid)).toMatchObject({ name: 'Union pension', amount: '1500.00' });
        // A change of the start overrides the whole start (its kind, person, age and date) together.
        const edited = await put(`/api/retirement/plans/${scenario.uuid}/cash-flows/${changed.uuid}`, { start_age_years: 67 });
        expect(edited.status, JSON.stringify(edited.body)).toBe(200);
        expect(edited.body.overridden_fields).toEqual(['amount', 'start_kind', 'start_person_id', 'start_age_years', 'start_date']);
        await put(`/api/retirement/plans/${basePlan.uuid}/cash-flows/${pension.uuid}`, { start_age_years: 60, name: 'Pension' }).expect(200);
        answer = await model(scenario.uuid);
        expect(answer.model.cash_flows.find((f) => f.uuid === changed.uuid)).toMatchObject({ name: 'Pension', start: { kind: 'person_age', age_years: 67 } });
      } finally {
        await put(`/api/retirement/plans/${basePlan.uuid}/cash-flows/${pension.uuid}`, { name: 'Pension', start_age_years: 65 }).expect(200);
        await del(`/api/retirement/plans/${scenario.uuid}/cash-flows/${changed.uuid}`).expect(200);
      }
    });

    it('leaves out a change the base moved under, with a warning, and takes a later write that doesn\'t touch the problem', async () => {
      const baseFlows = (await get(`/api/retirement/plans/${basePlan.uuid}/cash-flows`).expect(200)).body.cash_flows as Array<{ id: number; uuid: string; name: string }>;
      const pension = baseFlows.find((f) => f.name === 'Pension')!;
      // The scenario ends the pension at 70; the base then moves its start to 75, past that end.
      const changed = (await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { overrides_cash_flow_id: pension.id, end_kind: 'person_age', end_person_id: self.id, end_age_years: 70 }).expect(201)).body;
      await put(`/api/retirement/plans/${basePlan.uuid}/cash-flows/${pension.uuid}`, { start_age_years: 75 }).expect(200);
      try {
        let answer = await model(scenario.uuid);
        expect(answer.model.cash_flows.find((f) => f.uuid === changed.uuid)).toBeUndefined();
        expect(answer.warnings).toEqual([expect.objectContaining({ code: 'CASH_FLOW_INVALID', account_uuid: null, cash_flow_uuid: changed.uuid })]);
        expect(answer.cash_flows.find((f) => f.uuid === changed.uuid)?.left_out).toMatchObject({
          flow: { uuid: changed.uuid, name: 'Pension', start: { kind: 'person_age', age_years: 75 }, end: { kind: 'person_age', age_years: 70 } },
          problem: expect.stringContaining('end before it starts'),
        });
        // The base plan reads its own flow, whole.
        expect((await model(basePlan.uuid)).warnings).toEqual([]);

        // A change of another field is taken: the problem is the start's and the end's.
        const renamed = await put(`/api/retirement/plans/${scenario.uuid}/cash-flows/${changed.uuid}`, { amount: 1200 });
        expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
        expect(renamed.body.overridden_fields).toEqual(['amount', 'end_kind', 'end_person_id', 'end_age_years', 'end_date']);
        // A change of the end that still ends before the start is refused.
        const still = await put(`/api/retirement/plans/${scenario.uuid}/cash-flows/${changed.uuid}`, { end_age_years: 72 });
        expect(still.status).toBe(400);
        expect(still.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'end_age_years' });
        // One that mends it: the flow is back in the projection.
        const mended = await put(`/api/retirement/plans/${scenario.uuid}/cash-flows/${changed.uuid}`, { start_age_years: 66 });
        expect(mended.status, JSON.stringify(mended.body)).toBe(200);
        answer = await model(scenario.uuid);
        expect(answer.warnings).toEqual([]);
        expect(answer.model.cash_flows.find((f) => f.uuid === changed.uuid)).toMatchObject({ amount_cents: 120_000, start: { kind: 'person_age', age_years: 66 }, end: { kind: 'person_age', age_years: 70 } });
        expect(answer.cash_flows.find((f) => f.uuid === changed.uuid)?.left_out).toBeUndefined();
      } finally {
        await put(`/api/retirement/plans/${basePlan.uuid}/cash-flows/${pension.uuid}`, { start_age_years: 65 }).expect(200);
        await del(`/api/retirement/plans/${scenario.uuid}/cash-flows/${changed.uuid}`).expect(200);
      }
    });

    it('stores nothing for a scenario PUT that changes nothing of a row it doesn\'t have, and answers the row as it reads', async () => {
      const rows = async () =>
        (
          await one<{ n: number }>(
            `SELECT (SELECT count(*) FROM retirement_plan_people WHERE plan_id = $1) + (SELECT count(*) FROM retirement_account_settings WHERE plan_id = $1)
                    + (SELECT count(*) FROM retirement_spending_items WHERE plan_id = $1) AS n`,
            [scenario.id],
          )
        ).n;
      const before = Number(await rows());
      const person = await put(`/api/retirement/plans/${scenario.uuid}/people/${spouse.uuid}`, {});
      expect(person.status, JSON.stringify(person.body)).toBe(200);
      const baseSpouse = await one<{ uuid: string; retirement_age_months: number }>('SELECT uuid, retirement_age_months FROM retirement_plan_people WHERE plan_id = $1 AND person_id = $2', [basePlan.id, spouse.id]);
      // The base's row: the scenario follows it. Its uuid, no numeric ids.
      expect(person.body).toMatchObject({ uuid: baseSpouse.uuid, retirement_age_months: baseSpouse.retirement_age_months, overridden_fields: [] });
      expect(person.body).not.toHaveProperty('id');
      expect(person.body).not.toHaveProperty('plan_id');
      const item = await put(`/api/retirement/plans/${scenario.uuid}/spending/${newItem.uuid}`, {});
      expect(item.status, JSON.stringify(item.body)).toBe(200);
      // No row in either plan: the defaults, with no id.
      expect(item.body).toMatchObject({ uuid: null, budget_item_uuid: newItem.uuid, fate: 'continues', overridden_fields: [] });
      expect(item.body).not.toHaveProperty('plan_id');
      expect((await put(`/api/retirement/plans/${scenario.uuid}/accounts/${brokerage.uuid}`, {})).status).toBe(200);
      expect(Number(await rows())).toBe(before);
      const answer = await model(scenario.uuid);
      expect(answer.people.find((p) => p.person_uuid === spouse.uuid)?.source).toBe('base');
      expect(answer.spending.find((s) => s.budget_item_uuid === newItem.uuid)?.source).toBe('default');
      // A person the base doesn't model: the scenario's row is what puts them in its plan, so one is made.
      const added = await put(`/api/retirement/plans/${scenario.uuid}/people/${child.uuid}`, {});
      expect(added.status, JSON.stringify(added.body)).toBe(200);
      expect(added.body).toMatchObject({ uuid: expect.any(String), person_uuid: child.uuid });
      expect((await model(scenario.uuid)).model.people.find((p) => p.uuid === child.uuid)?.in_plan).toBe(true);
      await del(`/api/retirement/plans/${scenario.uuid}/people/${child.uuid}`).expect(200);
      // A base plan's PUT still writes its row.
      expect((await put(`/api/retirement/plans/${basePlan.uuid}/spending/${newItem.uuid}`, {})).body.uuid).toEqual(expect.any(String));
      await del(`/api/retirement/plans/${basePlan.uuid}/spending/${newItem.uuid}`).expect(200);
    });

    it("lays a scenario's change of a budget item the base has no row for over the defaults, and a later base row under it", async () => {
      const own = await put(`/api/retirement/plans/${scenario.uuid}/spending/${newItem.uuid}`, { follows_curve: true });
      expect(own.status, JSON.stringify(own.body)).toBe(200);
      expect(own.body.overridden_fields).toEqual(['follows_curve']);
      let answer = await model(scenario.uuid);
      expect(answer.model.spending.find((s) => s.budget_item_uuid === newItem.uuid)).toMatchObject({ fate: 'continues', follows_curve: true });
      await put(`/api/retirement/plans/${basePlan.uuid}/spending/${newItem.uuid}`, { fate: 'ends', milestone_kind: 'retirement' }).expect(200);
      try {
        answer = await model(scenario.uuid);
        expect(answer.model.spending.find((s) => s.budget_item_uuid === newItem.uuid)).toMatchObject({ fate: 'ends', milestone: { kind: 'retirement', person_uuid: null }, follows_curve: true });
      } finally {
        await del(`/api/retirement/plans/${basePlan.uuid}/spending/${newItem.uuid}`).expect(200);
        await del(`/api/retirement/plans/${scenario.uuid}/spending/${newItem.uuid}`).expect(200);
      }
    });

    it("falls back to the base's phases, with a warning, when the base moved past a scenario's", async () => {
      const before = (await get('/api/retirement/plans').expect(200)).body.base.settings;
      await put(`/api/retirement/plans/${scenario.uuid}`, { settings: { phases: { slow_go_age: 80 } } }).expect(200);
      // The base may change its phases: the scenario's no longer fit them, and that refuses nothing.
      await put(`/api/retirement/plans/${basePlan.uuid}`, { settings: { ...before, phases: { ...before.phases, no_go_age: 78 } } }).expect(200);
      try {
        const answer = await model(scenario.uuid);
        expect(answer.model.settings.phases).toMatchObject({ slow_go_age: 75, no_go_age: 78 });
        expect(answer.warnings).toEqual([expect.objectContaining({ code: 'SETTINGS_INVALID', account_uuid: null })]);
        expect((await model(basePlan.uuid)).warnings).toEqual([]);
      } finally {
        await put(`/api/retirement/plans/${basePlan.uuid}`, { settings: before }).expect(200);
        await put(`/api/retirement/plans/${scenario.uuid}`, { settings: {} }).expect(200);
      }
    });

    it('drops a contribution split once the account is no longer mixed, rather than refuse the next change', async () => {
      const split = async () =>
        (await tenant.pool.query<{ plan_id: number; contribution_split: unknown }>('SELECT plan_id, contribution_split FROM retirement_account_settings WHERE account_id = $1 ORDER BY plan_id', [workplace.id])).rows;
      await put(`/api/retirement/plans/${scenario.uuid}/accounts/${workplace.uuid}`, { contribution_split: { traditional: 50, roth: 50 } }).expect(200);
      expect((await split()).every((r) => r.contribution_split !== null)).toBe(true);
      const stored = (await get(`/api/accounts/${workplace.uuid}`).expect(200)).body;
      // Off mixed: every plan's split goes with it, in the same request.
      await put(`/api/accounts/${workplace.uuid}/retirement`, { tax_treatment: 'traditional', tax_split: null }).expect(200);
      try {
        expect((await split()).map((r) => r.contribution_split)).toEqual([null, null]);
        // One left stored (written before this rule) doesn't block a partial change: it is dropped.
        await tenant.pool.query(`UPDATE retirement_account_settings SET contribution_split = '{"traditional": 50, "roth": 50}' WHERE account_id = $1 AND plan_id = $2`, [workplace.id, basePlan.id]);
        const partial = await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${workplace.uuid}`, { annual_contribution: 13000 });
        expect(partial.status, JSON.stringify(partial.body)).toBe(200);
        expect(partial.body).toMatchObject({ annual_contribution: '13000.00', contribution_split: null });
        // One sent for an account that isn't mixed is still refused.
        const sent = await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${workplace.uuid}`, { contribution_split: { traditional: 50, roth: 50 } });
        expect(sent.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'contribution_split' });
      } finally {
        await put(`/api/accounts/${workplace.uuid}/retirement`, { tax_treatment: 'mixed', tax_split: stored.tax_split, tax_split_as_of: stored.tax_split_as_of }).expect(200);
        await put(`/api/retirement/plans/${basePlan.uuid}/accounts/${workplace.uuid}`, { annual_contribution: 12000, contribution_split: { traditional: 25, roth: 75 } }).expect(200);
        await del(`/api/retirement/plans/${scenario.uuid}/accounts/${workplace.uuid}`).expect(200);
      }
    });

    it('deletes the scenarios with the base plan', async () => {
      const fresh = await createTestTenant('Retirement plan delete');
      try {
        const freshApp = express();
        freshApp.use(express.json());
        freshApp.use(fresh.context());
        freshApp.use((req, _res, next) => {
          (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: fresh.tenantId, isAdmin: req.header('x-test-member') !== '1' };
          next();
        });
        freshApp.use('/api/retirement', createRetirementRoutes());
        const base = (await request(freshApp).post('/api/retirement/plans').send({ name: 'Base' }).expect(201)).body;
        const child = (await request(freshApp).post('/api/retirement/plans').send({ name: 'Child', parent_plan_uuid: base.uuid }).expect(201)).body;
        // The base plan is a ledger admin's to delete; a member deletes a scenario, never the base.
        expect((await request(freshApp).delete(`/api/retirement/plans/${base.uuid}`).set(asMember)).body.code).toBe('TENANT_ADMIN_REQUIRED');
        expect((await request(freshApp).delete(`/api/retirement/scenarios/${base.uuid}`).set(asMember)).body.code).toBe('NOT_A_SCENARIO');
        await request(freshApp).delete(`/api/retirement/plans/${base.uuid}`).expect(200);
        await request(freshApp).get(`/api/retirement/plans/${child.uuid}/model`).expect(404);
        expect((await request(freshApp).get('/api/retirement/plans').expect(200)).body).toEqual({ base: null, scenarios: [] });
      } finally {
        await fresh.cleanup();
      }
    });
  });

  describe('spending fates in bulk', () => {
    const rowsOf = (planId: number, items: Ref[]) =>
      tenant.pool
        .query<{ budget_item_id: number; fate: string; change_percent: string | null; milestone_kind: string | null; inflation_class: string; overridden_fields: string[] }>(
          'SELECT budget_item_id, fate, change_percent, milestone_kind, inflation_class, overridden_fields FROM retirement_spending_items WHERE plan_id = $1 AND budget_item_id = ANY($2) ORDER BY budget_item_id',
          [planId, items.map((i) => i.id)],
        )
        .then((r) => r.rows);

    it('applies one fate to several items of the base plan, checked whole, and resets them', async () => {
      const url = `/api/retirement/plans/${basePlan.uuid}/spending`;
      const set = await put(url, { budget_item_uuids: [newItem.uuid, insurance.uuid, newItem.uuid], fate: 'ends', milestone_kind: 'retirement' });
      expect(set.status, JSON.stringify(set.body)).toBe(200);
      expect(set.body).toEqual({ saved: 2 });
      const rows = await rowsOf(basePlan.id, [newItem, insurance]);
      expect(rows.map((r) => [r.budget_item_id, r.fate, r.milestone_kind, r.overridden_fields])).toEqual([
        [insurance.id, 'ends', 'retirement', []],
        [newItem.id, 'ends', 'retirement', []],
      ].sort((a, b) => Number(a[0]) - Number(b[0])));
      // Each item keeps what the body doesn't send: the insurance its healthcare inflation (its category's default).
      expect(rows.find((r) => r.budget_item_id === insurance.id)?.inflation_class).toBe('healthcare');

      // All or none: the hobby (changes −30%) takes a new percent, the new item (ends) can't, so neither changes.
      const hobbyBefore = await rowsOf(basePlan.id, [hobby]);
      const refused = await put(url, { budget_item_uuids: [hobby.uuid, newItem.uuid], change_percent: 15 });
      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'change_percent', budget_item_uuid: newItem.uuid });
      expect(await rowsOf(basePlan.id, [hobby])).toEqual(hobbyBefore);

      // A body with no field, another ledger's person, too many items.
      const empty = await put(url, { budget_item_uuids: [newItem.uuid] });
      expect(empty.status).toBe(400);
      expect(empty.body.code).toBe('VALIDATION_ERROR');
      const theirs = await one('SELECT id FROM household_people LIMIT 1', [], other);
      const foreign = await put(url, { budget_item_uuids: [newItem.uuid], milestone_kind: 'person_age', milestone_person_id: theirs.id, milestone_age_years: 70 });
      expect(foreign.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'milestone_person_id' });
      const tooMany = await put(url, { budget_item_uuids: Array.from({ length: 501 }, () => crypto.randomUUID()), fate: 'excluded' });
      expect(tooMany.status).toBe(400);
      expect(tooMany.body.code).toBe('VALIDATION_ERROR');

      const reset = await post(`${url}/reset`, { budget_item_uuids: [newItem.uuid, insurance.uuid, groceries.uuid] });
      expect(reset.status, JSON.stringify(reset.body)).toBe(200);
      expect(reset.body).toEqual({ reset: 2, unchanged: 1 });
      expect(await rowsOf(basePlan.id, [newItem, insurance])).toEqual([]);
    });

    it("refuses an income item, an archived one, another ledger's and an unknown one, changing nothing", async () => {
      const url = `/api/retirement/plans/${basePlan.uuid}/spending`;
      const archived = await one(`SELECT id, uuid FROM budget_items WHERE name = 'Old thing'`);
      const theirs = await one(`INSERT INTO budget_items (name, expense_type, default_budget_amount) VALUES ('Theirs', 'Expense', 10) RETURNING id, uuid`, [], other);
      for (const bad of [salary.uuid, archived.uuid, theirs.uuid, crypto.randomUUID()]) {
        const res = await put(url, { budget_item_uuids: [newItem.uuid, bad], fate: 'excluded' });
        expect(res.status, bad).toBe(400);
        expect(res.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'budget_item_uuids' });
        const reset = await post(`${url}/reset`, { budget_item_uuids: [bad] });
        expect(reset.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'budget_item_uuids' });
      }
      expect(await rowsOf(basePlan.id, [newItem])).toEqual([]);
      const theirRows = await one<{ n: number }>('SELECT count(*)::int AS n FROM retirement_spending_items WHERE budget_item_id = $1', [theirs.id], other);
      expect(theirRows.n).toBe(0);
    });

    it("stores only the fields sent in a scenario's overrides, and reset brings the base's back", async () => {
      const made = (await post('/api/retirement/plans', { name: 'Bulk fates', parent_plan_uuid: basePlan.uuid }).expect(201)).body as { uuid: string };
      const bulk = { uuid: made.uuid, id: await planId(made.uuid) };
      try {
        const url = `/api/retirement/plans/${bulk.uuid}/spending`;
        await put(url, { budget_item_uuids: [hobby.uuid, groceries.uuid], inflation_class: 'healthcare' }).expect(200);
        const rows = await rowsOf(bulk.id, [hobby, groceries]);
        expect(rows.map((r) => r.overridden_fields)).toEqual([['inflation_class'], ['inflation_class']]);
        // The fate it doesn't override is stored neutral (never read: the base's is), naming no one.
        expect(rows.map((r) => [r.fate, r.milestone_kind])).toEqual([['continues', null], ['continues', null]]);
        let answer = await model(bulk.uuid);
        // The hobby keeps the base's fate (changes −30%) with the scenario's inflation; groceries the default fate.
        expect(answer.model.spending.find((s) => s.budget_item_uuid === hobby.uuid)).toMatchObject({ fate: 'changes', change_percent: -30, inflation_class: 'healthcare' });
        expect(answer.model.spending.find((s) => s.budget_item_uuid === groceries.uuid)).toMatchObject({ fate: 'continues', inflation_class: 'healthcare' });
        expect(answer.spending.find((s) => s.budget_item_uuid === hobby.uuid)).toMatchObject({ source: 'scenario' });

        // A fate sent with what it takes joins the overrides; the inflation stays the scenario's.
        await put(url, { budget_item_uuids: [hobby.uuid], fate: 'excluded' }).expect(200);
        const [hobbyRow] = await rowsOf(bulk.id, [hobby]);
        expect(hobbyRow?.overridden_fields).toEqual(expect.arrayContaining(['inflation_class', 'fate']));
        expect(hobbyRow?.overridden_fields).not.toContain('amount_basis');
        expect(hobbyRow).toMatchObject({ fate: 'excluded', change_percent: null, milestone_kind: null, inflation_class: 'healthcare' });
        // The base row is untouched.
        expect((await rowsOf(basePlan.id, [hobby]))[0]).toMatchObject({ fate: 'changes', overridden_fields: [] });

        expect((await post(`${url}/reset`, { budget_item_uuids: [hobby.uuid, groceries.uuid] }).expect(200)).body).toEqual({ reset: 2, unchanged: 0 });
        answer = await model(bulk.uuid);
        expect(answer.spending.find((s) => s.budget_item_uuid === hobby.uuid)).toMatchObject({ source: 'base' });
        expect(answer.model.spending.find((s) => s.budget_item_uuid === hobby.uuid)).toMatchObject({ fate: 'changes', inflation_class: 'general' });
      } finally {
        await del(`/api/retirement/scenarios/${bulk.uuid}`).expect(200);
      }
    });
  });

  describe("another ledger's plan", () => {
    it('is not found by its uuid, and the database refuses a cross-ledger reference', async () => {
      const theirs = await one(`INSERT INTO retirement_plans (name) VALUES ('Theirs') RETURNING id, uuid`, [], other);
      await get(`/api/retirement/plans/${theirs.uuid}/model`).expect(404);
      await put(`/api/retirement/plans/${theirs.uuid}`, { name: 'Hijack' }).expect(404);
      await get(`/api/retirement/plans/${theirs.uuid}/cash-flows`).expect(404);
      const scenarioOfTheirs = await post('/api/retirement/plans', { name: 'X', parent_plan_uuid: theirs.uuid });
      expect(scenarioOfTheirs.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'parent_plan_uuid' });
      // A row of this ledger pointing at theirs: the composite key refuses it.
      await expect(
        tenant.pool.query('INSERT INTO retirement_plan_people (plan_id, person_id) VALUES ($1, $2)', [theirs.id, self.id]),
      ).rejects.toMatchObject({ code: '23503' });
      const unchanged = await one<{ name: string }>('SELECT name FROM retirement_plans WHERE id = $1', [theirs.id], other);
      expect(unchanged.name).toBe('Theirs');
    });

    it('refuses a scenario of a scenario in the database too', async () => {
      const base = await one<{ id: number }>('SELECT id, uuid FROM retirement_plans WHERE parent_plan_id IS NULL');
      const s = await one(`INSERT INTO retirement_plans (name, parent_plan_id) VALUES ('S', $1) RETURNING id, uuid`, [base.id]);
      await expect(tenant.pool.query(`INSERT INTO retirement_plans (name, parent_plan_id) VALUES ('SS', $1)`, [s.id])).rejects.toMatchObject({ code: '23514' });
      await expect(tenant.pool.query(`INSERT INTO retirement_plans (name) VALUES ('Second base')`)).rejects.toMatchObject({ code: '23505' });
      await tenant.pool.query('DELETE FROM retirement_plans WHERE id = $1', [s.id]);
    });
  });
});
