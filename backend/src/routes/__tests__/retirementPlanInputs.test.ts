import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import type { RetirementModelAnswer, RetirementPlanSettings } from '@nuggets/shared';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { addMonths, firstOfMonth } from '../../utils/calendarDate.js';

/**
 * The plan's new inputs through the routes: a loan's payoff and the items that pay it, one-off
 * months left out of an item's actual figure, what the spending leaves out, the healthcare and
 * in-payment benefit of a plan person, contributions as a percent with a match, and a ledger
 * outside US dollars.
 */
describe('Retirement plan inputs', () => {
  let app: Express;
  let tenant: TestTenant;
  let euro: TestTenant;
  let today: string;
  type Ref = { id: number; uuid: string };
  const one = async <T = Ref>(text: string, params: unknown[] = [], on: TestTenant = tenant) => (await on.pool.query(text, params)).rows[0] as T;
  const appFor = (t: TestTenant): Express => {
    const a = express();
    a.use(express.json());
    a.use(t.context());
    a.use((req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: t.tenantId, isAdmin: true };
      next();
    });
    a.use('/api/household-people', createHouseholdPeopleRoutes());
    a.use('/api/retirement', createRetirementRoutes());
    return a;
  };
  const model = async (planUuid: string, on: Express = app) => {
    const res = await request(on).get(`/api/retirement/plans/${planUuid}/model`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as RetirementModelAnswer;
  };

  let self: Ref;
  let checking: Ref;
  let mortgage: Ref;
  let mortgageItem: Ref;
  let furniture: Ref;
  let health: Ref;
  let k401: Ref;
  let plan: string;
  /** The first of the month `k` months from this one. */
  const month = (k: number) => addMonths(firstOfMonth(today), k);

  beforeAll(async () => {
    tenant = await createTestTenant('Retirement inputs');
    euro = await createTestTenant('Retirement inputs EUR');
    app = appFor(tenant);
    today = (await one<{ today: string }>('SELECT app_today()::text AS today')).today;

    self = await one(`INSERT INTO household_people (name, birth_date, relationship) VALUES ('Morgan', '1975-03-15', 'self') RETURNING id, uuid`);
    checking = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 90000, $2, 'starting balance', 'Start')`, [checking.id, month(-14)]);
    k401 = await one(`INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Workplace', 'investment', 'investments', 'Asset', '401k') RETURNING id, uuid`);
    // A mortgage owed $200,000 before the window, paid $2,000 a month for its 12 months: $176,000 now.
    mortgage = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Mortgage', 'mortgage', 'loans', 'Liability') RETURNING id, uuid`);
    await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -200000, $2, 'starting balance', 'Start')`, [mortgage.id, month(-14)]);
    mortgageItem = await one(`INSERT INTO budget_items (name, expense_type, default_budget_amount) VALUES ('Mortgage payment', 'Transfer: Payment', 2000) RETURNING id, uuid`);
    const client = await tenant.pool.connect();
    try {
      for (let k = -12; k < 0; k += 1) {
        await client.query('BEGIN');
        const out = await client.query<{ id: number }>(
          `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id) VALUES ($1, -2000, $2, 'payment', 'Mortgage', $3) RETURNING id`,
          [checking.id, addMonths(month(k), 0).slice(0, 8) + '05', mortgageItem.id],
        );
        const into = await client.query<{ id: number }>(
          `INSERT INTO transactions (account_id, amount, transaction_date, type, description, transfer_source_account_id) VALUES ($1, 2000, $2, 'payment', 'Mortgage', $3) RETURNING id`,
          [mortgage.id, month(k).slice(0, 8) + '05', checking.id],
        );
        await client.query('UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [into.rows[0]?.id, out.rows[0]?.id]);
        await client.query('UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [out.rows[0]?.id, into.rows[0]?.id]);
        await client.query('COMMIT');
      }
    } finally {
      client.release();
    }
    // Furniture: $100 a month, and one month of $3,000.
    furniture = await one(`INSERT INTO budget_items (name, expense_type, default_budget_amount) VALUES ('Furniture', 'Expense', 100) RETURNING id, uuid`);
    for (let k = -12; k < 0; k += 1) {
      await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, review_status) VALUES ($1, $2, $3, 'expense', 'Furniture', $4, 'reviewed')`, [
        checking.id,
        k === -3 ? -3000 : -100,
        month(k).slice(0, 8) + '10',
        furniture.id,
      ]);
    }
    // A health insurance premium the household pays itself, unreviewed.
    const category = await one(`INSERT INTO categories (name) VALUES ('Health Insurance') RETURNING id, uuid`);
    health = await one(`INSERT INTO budget_items (name, expense_type, default_budget_amount, category_id) VALUES ('Premium', 'Expense', 400, $1) RETURNING id, uuid`, [category.id]);
    await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id) VALUES ($1, -400, $2, 'expense', 'Premium', $3)`, [checking.id, month(-2).slice(0, 8) + '03', health.id]);
    // An item archived since, with spending in the window.
    const old = await one(`INSERT INTO budget_items (name, expense_type, status) VALUES ('Old gym', 'Expense', 'archived') RETURNING id, uuid`);
    await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, review_status) VALUES ($1, -600, $2, 'expense', 'Gym', $3, 'reviewed')`, [checking.id, month(-6).slice(0, 8) + '03', old.id]);

    const created = await request(app).post('/api/retirement/plans').send({ name: 'Base' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    plan = (created.body as { uuid: string }).uuid;
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await euro?.cleanup();
  });

  it('derives a loan’s payoff from how its balance fell, and ends the item that pays it then', async () => {
    const answer = await model(plan);
    expect(answer.liabilities).toEqual([
      { account_uuid: mortgage.uuid, name: 'Mortgage', account_type: 'mortgage', owed_cents: 17_600_000, monthly_payment_cents: 200_000, payoff_date: month(88), budget_item_uuids: [mortgageItem.uuid] },
    ]);
    const meta = answer.spending.find((s) => s.budget_item_uuid === mortgageItem.uuid);
    expect(meta).toMatchObject({ loan_account_uuid: mortgage.uuid, loan_payoff_date: month(88), actual_monthly_cents: 200_000, row: null });
    expect(answer.model.spending.find((s) => s.budget_item_uuid === mortgageItem.uuid)).toMatchObject({ fate: 'ends', milestone: { kind: 'date', date: month(88) }, monthly_cents: 200_000 });
    expect(answer.warnings.map((w) => w.code)).not.toContain('LOAN_END_UNSET');
  });

  it('stores an "ends when paid off" fate for the loan, refusing an account that isn’t a loan', async () => {
    const bad = await request(app).put(`/api/retirement/plans/${plan}/spending/${furniture.uuid}`).send({ fate: 'ends', milestone_kind: 'loan_payoff', milestone_account_uuid: checking.uuid });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_REFERENCE');
    const missing = await request(app).put(`/api/retirement/plans/${plan}/spending/${furniture.uuid}`).send({ fate: 'ends', milestone_kind: 'loan_payoff' });
    expect(missing.status).toBe(400);
    const res = await request(app).put(`/api/retirement/plans/${plan}/spending/${furniture.uuid}`).send({ fate: 'ends', milestone_kind: 'loan_payoff', milestone_account_uuid: mortgage.uuid });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ fate: 'ends', milestone_kind: 'loan_payoff', milestone_account_uuid: mortgage.uuid });
    expect(res.body).not.toHaveProperty('milestone_account_id');
    expect((await model(plan)).model.spending.find((s) => s.budget_item_uuid === furniture.uuid)?.milestone).toEqual({ kind: 'date', date: month(88) });
    // Another milestone clears the account.
    const later = await request(app).put(`/api/retirement/plans/${plan}/spending/${furniture.uuid}`).send({ fate: 'ends', milestone_kind: 'retirement' });
    expect(later.body).toMatchObject({ milestone_kind: 'retirement', milestone_account_uuid: null });
    await request(app).delete(`/api/retirement/plans/${plan}/spending/${furniture.uuid}`).expect(200);
  });

  it('leaves a one-off month out of the actual figure, listed, unless the item includes it', async () => {
    const meta = (await model(plan)).spending.find((s) => s.budget_item_uuid === furniture.uuid);
    expect(meta).toMatchObject({ actual_monthly_cents: 10_000, actual_with_one_offs_monthly_cents: Math.round(410_000 / 12), short_history: false });
    expect(meta?.one_offs).toEqual([{ month: month(-3).slice(0, 7), cents: 300_000 }]);
    await request(app).put(`/api/retirement/plans/${plan}/spending/${furniture.uuid}`).send({ include_one_offs: true }).expect(200);
    expect((await model(plan)).model.spending.find((s) => s.budget_item_uuid === furniture.uuid)?.monthly_cents).toBe(Math.round(410_000 / 12));
    await request(app).delete(`/api/retirement/plans/${plan}/spending/${furniture.uuid}`).expect(200);
    // Fewer than 12 months of history is marked.
    expect((await model(plan)).spending.find((s) => s.budget_item_uuid === health.uuid)).toMatchObject({ short_history: true });
  });

  it('says what the spending leaves out: unreviewed transactions and archived items', async () => {
    const answer = await model(plan);
    expect(answer.spending_basis).toMatchObject({ window_start: month(-12), unreviewed: { count: 1, cents: 40_000 }, archived: { count: 1, monthly_cents: 5_000, names: ['Old gym'] }, loan_transfers: { count: 0 } });
    const warning = answer.warnings.find((w) => w.code === 'SPENDING_UNDERSTATED');
    expect(warning?.message).toMatch(/1 unreviewed transaction \(\$400\).*\$50 a month spent under 1 archived item/);
  });

  it('buys healthcare after work, flags a health insurance item going on beside it, and takes the person’s own figures', async () => {
    let answer = await model(plan);
    expect(answer.model.people.find((p) => p.uuid === self.uuid)?.healthcare).toEqual({ pre65_monthly_cents: null, medicare_monthly_cents: null });
    expect(answer.warnings.find((w) => w.code === 'HEALTHCARE_DOUBLE_COUNTED')?.message).toMatch(/Premium goes on after retirement too/);
    const res = await request(app).put(`/api/retirement/plans/${plan}/people/${self.uuid}`).send({ healthcare_pre65_monthly: '900.00', ss_benefit_in_payment: '1800.50' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ healthcare_included: true, healthcare_pre65_monthly: '900.00', healthcare_medicare_monthly: null, ss_benefit_in_payment: '1800.50' });
    answer = await model(plan);
    expect(answer.model.people.find((p) => p.uuid === self.uuid)).toMatchObject({ healthcare: { pre65_monthly_cents: 90_000, medicare_monthly_cents: null }, ss_benefit_in_payment_cents: 180_050 });
    await request(app).put(`/api/retirement/plans/${plan}/people/${self.uuid}`).send({ healthcare_included: false }).expect(200);
    answer = await model(plan);
    expect(answer.model.people.find((p) => p.uuid === self.uuid)?.healthcare).toBeNull();
    expect(answer.warnings.map((w) => w.code)).not.toContain('HEALTHCARE_DOUBLE_COUNTED');
  });

  it('takes a contribution as a percent of salary and a match, both parts of a match or neither', async () => {
    const half = await request(app).put(`/api/retirement/plans/${plan}/accounts/${k401.uuid}`).send({ employer_match_percent: '50' });
    expect(half.status).toBe(400);
    const res = await request(app).put(`/api/retirement/plans/${plan}/accounts/${k401.uuid}`).send({ contribution_percent: '8', employer_match_percent: '50', employer_match_limit_percent: '6' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ contribution_percent: '8.00', employer_match_percent: '50.00', employer_match_limit_percent: '6.00' });
    expect((await model(plan)).model.accounts.find((a) => a.uuid === k401.uuid)).toMatchObject({ contribution_percent: 8, employer_match: { percent: 50, up_to_percent: 6 }, rule_of_55: true, early_withdrawal_exempt: false });
  });

  it('starts a plan of a ledger outside US dollars on flat rates with Social Security off, and says why', async () => {
    await euro.pool.query(`INSERT INTO tenant_settings (setting_key, setting_value) VALUES ('application_currency', 'EUR')`);
    await euro.pool.query(`INSERT INTO household_people (name, birth_date, relationship) VALUES ('Sasha', '1980-01-01', 'self')`);
    const euroApp = appFor(euro);
    const created = await request(euroApp).post('/api/retirement/plans').send({ name: 'Base' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const answer = await model((created.body as { uuid: string }).uuid, euroApp);
    const settings: RetirementPlanSettings = answer.model.settings;
    expect(settings).toMatchObject({ tax_mode: 'flat', social_security_enabled: false });
    expect(answer.money).toEqual({ currency: 'EUR', us: false });
    expect(answer.warnings.find((w) => w.code === 'NOT_US_CURRENCY')?.message).toMatch(/money is in EUR.*flat tax rates with Social Security off/);
    expect((await model(plan)).money).toEqual({ currency: 'USD', us: true });
  });

  it('leaves periodic spending whole: an item spent in fewer than half its months has no one-offs', async () => {
    const tax = await one(`INSERT INTO budget_items (name, expense_type) VALUES ('Property tax', 'Expense') RETURNING id, uuid`);
    for (const k of [-12, -9, -6, -3]) {
      await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, review_status) VALUES ($1, -2000, $2, 'expense', 'Tax', $3, 'reviewed')`, [checking.id, month(k).slice(0, 8) + '15', tax.id]);
    }
    const meta = (await model(plan)).spending.find((s) => s.budget_item_uuid === tax.uuid);
    expect(meta).toMatchObject({ actual_monthly_cents: Math.round(800_000 / 12), one_offs: [] });
  });

  it('ends an item that pays a loan already closed, now, rather than never', async () => {
    const car = await one(`INSERT INTO accounts (name, account_type, account_group, type, close_account) VALUES ('Car loan', 'loan', 'loans', 'Liability', true) RETURNING id, uuid`);
    const carItem = await one(`INSERT INTO budget_items (name, expense_type) VALUES ('Car payment', 'Expense') RETURNING id, uuid`);
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN');
      const out = await client.query<{ id: number }>(`INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id) VALUES ($1, -500, $2, 'transfer', 'Car', $3) RETURNING id`, [checking.id, month(-2).slice(0, 8) + '07', carItem.id]);
      const into = await client.query<{ id: number }>(`INSERT INTO transactions (account_id, amount, transaction_date, type, description, transfer_source_account_id) VALUES ($1, 500, $2, 'transfer', 'Car', $3) RETURNING id`, [car.id, month(-2).slice(0, 8) + '07', checking.id]);
      await client.query('UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [into.rows[0]?.id, out.rows[0]?.id]);
      await client.query('UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [out.rows[0]?.id, into.rows[0]?.id]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const answer = await model(plan);
    expect(answer.liabilities.map((l) => l.account_uuid)).not.toContain(car.uuid);
    expect(answer.model.spending.find((s) => s.budget_item_uuid === carItem.uuid)).toMatchObject({ fate: 'ends', milestone: { kind: 'date', date: month(0) } });
  });

  it('takes a scenario’s amount over the base’s percent, and refuses a match on an account that isn’t a workplace plan', async () => {
    await request(app).put(`/api/retirement/plans/${plan}/accounts/${k401.uuid}`).send({ contribution_percent: '8' }).expect(200);
    const scenario = await request(app).post('/api/retirement/plans').send({ name: 'Less', parent_plan_uuid: plan });
    expect(scenario.status, JSON.stringify(scenario.body)).toBe(201);
    const uuid = (scenario.body as { uuid: string }).uuid;
    const res = await request(app).put(`/api/retirement/plans/${uuid}/accounts/${k401.uuid}`).send({ annual_contribution: '1000.00' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.overridden_fields).toEqual(['annual_contribution', 'contribution_percent', 'contributions_as_of']);
    expect((await model(uuid)).model.accounts.find((a) => a.uuid === k401.uuid)).toMatchObject({ annual_contribution_cents: 100_000, contribution_percent: null });
    expect((await model(plan)).model.accounts.find((a) => a.uuid === k401.uuid)).toMatchObject({ contribution_percent: 8 });
    // A scenario's fate names the loan's account by its uuid in its overridden fields.
    const fate = await request(app).put(`/api/retirement/plans/${uuid}/spending/${furniture.uuid}`).send({ fate: 'ends', milestone_kind: 'loan_payoff', milestone_account_uuid: mortgage.uuid });
    expect(fate.body.overridden_fields).toContain('milestone_account_uuid');
    expect(fate.body.overridden_fields).not.toContain('milestone_account_id');
    const match = await request(app).put(`/api/retirement/plans/${plan}/accounts/${checking.uuid}`).send({ employer_match_percent: '50', employer_match_limit_percent: '6' });
    expect(match.status).toBe(400);
    // An amount and a percent together are refused.
    const both = await request(app).put(`/api/retirement/plans/${plan}/accounts/${k401.uuid}`).send({ contribution_percent: '8', annual_contribution: '5000.00' });
    expect(both.status).toBe(400);
  });

  it('pays no match on an account no longer a workplace plan, and still saves its other settings', async () => {
    await request(app).put(`/api/retirement/plans/${plan}/accounts/${k401.uuid}`).send({ employer_match_percent: '50', employer_match_limit_percent: '6' }).expect(200);
    await tenant.pool.query(`UPDATE accounts SET tax_treatment = 'taxable' WHERE id = $1`, [k401.id]);
    try {
      const res = await request(app).put(`/api/retirement/plans/${plan}/accounts/${k401.uuid}`).send({ expected_return_percent: '5' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await model(plan)).model.accounts.find((a) => a.uuid === k401.uuid)?.employer_match).toBeNull();
    } finally {
      await tenant.pool.query(`UPDATE accounts SET tax_treatment = NULL WHERE id = $1`, [k401.id]);
    }
  });

  it('follows a refinance: an item paying a paid-off loan and a new one goes with the new one', async () => {
    const pay = async (item: Ref | null, loan: Ref, k: number, amount: number) => {
      const client = await tenant.pool.connect();
      try {
        await client.query('BEGIN');
        const out = await client.query<{ id: number }>(`INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id) VALUES ($1, $2, $3, 'transfer', 'Loan', $4) RETURNING id`, [checking.id, -amount, month(k).slice(0, 8) + '09', item?.id ?? null]);
        const into = await client.query<{ id: number }>(`INSERT INTO transactions (account_id, amount, transaction_date, type, description, transfer_source_account_id) VALUES ($1, $2, $3, 'transfer', 'Loan', $4) RETURNING id`, [loan.id, amount, month(k).slice(0, 8) + '09', checking.id]);
        await client.query('UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [into.rows[0]?.id, out.rows[0]?.id]);
        await client.query('UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [out.rows[0]?.id, into.rows[0]?.id]);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    };
    const old = await one(`INSERT INTO accounts (name, account_type, account_group, type, close_account) VALUES ('Old HELOC', 'line_of_credit', 'loans', 'Liability', true) RETURNING id, uuid`);
    const fresh = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('New HELOC', 'line_of_credit', 'loans', 'Liability') RETURNING id, uuid`);
    await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -30000, $2, 'starting balance', 'Start')`, [fresh.id, month(-1)]);
    const heloc = await one(`INSERT INTO budget_items (name, expense_type) VALUES ('HELOC payment', 'Expense') RETURNING id, uuid`);
    for (const k of [-12, -11, -10, -9, -8]) await pay(heloc, old, k, 900);
    await pay(heloc, fresh, -1, 300);
    // And a payment into the closed loan under no item: over, not spending left out.
    await pay(null, old, -7, 900);
    const answer = await model(plan);
    expect(answer.model.spending.find((s) => s.budget_item_uuid === heloc.uuid)).toMatchObject({ fate: 'continues', milestone: null });
    expect(answer.spending.find((s) => s.budget_item_uuid === heloc.uuid)).toMatchObject({ loan_account_uuid: fresh.uuid, loan_payoff_date: null });
    expect(answer.warnings.find((w) => w.code === 'LOAN_END_UNSET')?.message).toMatch(/HELOC payment/);
    expect(answer.spending_basis.loan_transfers.count).toBe(0);
  });
});
