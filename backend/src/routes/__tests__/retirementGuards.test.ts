import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { Worker } from 'node:worker_threads';
import { RETIREMENT_LIMITS, type RetirementModelAnswer, type RetirementProjectionAnswer } from '@nuggets/shared';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { createAccountsRoutes } from '../accounts.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { accountBalanceService } from '../../services/AccountBalanceService.js';
import { MODEL_WARNINGS_INLINE_ROWS } from '../../services/retirement/simulationRunner.js';
import { projectionJob } from '../../services/retirement/RetirementProjectionService.js';

/**
 * The retirement routes' guards: the limits on a plan's size (people, household, cash flows,
 * scenarios, birth dates and the horizon) and the bounded projection; a person deleted once
 * nothing reads them (a scenario row's columns it doesn't override don't count), the refusal
 * naming where they are used; stale writes refused and concurrent ones serialized; and the
 * smaller checks (the single spending PUT's items, a balance past what a plan reads, a departed
 * member's id, who changed an account's facts).
 */
describe('Retirement planning guards', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let today: string;

  type Ref = { id: number; uuid: string };
  const one = async <T = Ref>(text: string, params: unknown[] = [], on: TestTenant = tenant) => (await on.pool.query(text, params)).rows[0] as T;
  const get = (url: string) => request(app).get(url);
  const post = (url: string, body: object) => request(app).post(url).send(body);
  const put = (url: string, body: object) => request(app).put(url).send(body);
  const del = (url: string) => request(app).delete(url);

  let self: Ref;
  let child: Ref;
  let checking: Ref;
  let base: { uuid: string; id: number };

  const person = (name: string, birth: string, relationship = 'other') =>
    one(`INSERT INTO household_people (name, birth_date, relationship) VALUES ($1, $2, $3) RETURNING id, uuid`, [name, birth, relationship]);

  beforeAll(async () => {
    tenant = await createTestTenant('Retirement guards');
    other = await createTestTenant('Retirement guards other');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    });
    app.use('/api/household-people', createHouseholdPeopleRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    app.use('/api/accounts', createAccountsRoutes());
    today = (await one<{ today: string }>('SELECT app_today()::text AS today')).today;

    self = await person('Alex', '1980-04-10', 'self');
    child = await person('Robin', '2015-06-01', 'child');
    checking = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 50000, app_today() - 30, 'starting balance', 'Start')`, [checking.id]);
    const created = (await post('/api/retirement/plans', { name: 'Guarded' }).expect(201)).body as { uuid: string };
    base = { uuid: created.uuid, id: (await one<{ id: number }>('SELECT id FROM retirement_plans WHERE uuid = $1', [created.uuid])).id };
    await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { retirement_age_months: 65 * 12, annual_salary: 80000 }).expect(200);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await tenant?.cleanup();
    await other?.cleanup();
  });

  describe('limits', () => {
    it('refuses a birth date after today, on a new person and a change', async () => {
      const tomorrow = (await one<{ d: string }>('SELECT (app_today() + 1)::text AS d')).d;
      const created = await post('/api/household-people', { name: 'Unborn', birth_date: tomorrow, relationship: 'child' });
      expect(created.status).toBe(400);
      expect(created.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'birth_date' });
      const changed = await put(`/api/household-people/${child.uuid}`, { birth_date: '2999-01-01' });
      expect(changed.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'birth_date' });
      // Today's is a birth date.
      const born = await post('/api/household-people', { name: 'Newborn', birth_date: today, relationship: 'child' });
      expect(born.status, JSON.stringify(born.body)).toBe(201);
      await del(`/api/household-people/${born.body.uuid}`).expect(200);
    });

    it('models at most 8 people in a plan, a scenario’s with the base’s', async () => {
      const extra: Ref[] = [];
      for (let i = 0; i < RETIREMENT_LIMITS.plan_people; i += 1) extra.push(await person(`Extra ${i}`, '1990-01-01'));
      try {
        // Alex and 7 more: 8.
        for (const p of extra.slice(0, RETIREMENT_LIMITS.plan_people - 1)) await put(`/api/retirement/plans/${base.uuid}/people/${p.uuid}`, {}).expect(200);
        const ninth = await put(`/api/retirement/plans/${base.uuid}/people/${extra.at(-1)!.uuid}`, {});
        expect(ninth.status).toBe(409);
        expect(ninth.body).toMatchObject({ code: 'PLAN_PEOPLE_LIMIT', limit: RETIREMENT_LIMITS.plan_people });
        // A change of someone already in it is no addition.
        await put(`/api/retirement/plans/${base.uuid}/people/${extra[0]!.uuid}`, { planning_age_years: 90 }).expect(200);
        // A scenario models the base's 8 and can't add a ninth.
        const scenario = (await post('/api/retirement/plans', { name: 'Nine', parent_plan_uuid: base.uuid }).expect(201)).body as { uuid: string };
        expect((await put(`/api/retirement/plans/${scenario.uuid}/people/${extra.at(-1)!.uuid}`, {})).body.code).toBe('PLAN_PEOPLE_LIMIT');
        await del(`/api/retirement/scenarios/${scenario.uuid}`).expect(200);
      } finally {
        for (const p of extra) {
          await del(`/api/retirement/plans/${base.uuid}/people/${p.uuid}`);
          await del(`/api/household-people/${p.uuid}`).expect(200);
        }
      }
    });

    it('makes a scenario’s write wait for a write of its base, so the two can’t pass the people limit together', async () => {
      const scenario = (await post('/api/retirement/plans', { name: 'Waits', parent_plan_uuid: base.uuid }).expect(201)).body as { uuid: string };
      const extra = await person('Waiting', '1990-01-01');
      const holder = await tenant.pool.connect();
      try {
        await holder.query('BEGIN');
        // As a base write in flight holds it.
        await holder.query('SELECT 1 FROM retirement_plans WHERE id = $1 FOR NO KEY UPDATE', [base.id]);
        let done = false;
        const write = put(`/api/retirement/plans/${scenario.uuid}/people/${extra.uuid}`, {}).then((r) => {
          done = true;
          return r;
        });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(done).toBe(false);
        await holder.query('COMMIT');
        expect((await write).status).toBe(200);
      } finally {
        holder.release();
        await del(`/api/retirement/scenarios/${scenario.uuid}`).expect(200);
        await del(`/api/household-people/${extra.uuid}`).expect(200);
      }
    });

    it('includes at most 40 accounts in a plan: refused on include, and the rest left out with a warning', async () => {
      // Hidden: the default leaves it out, so including it is a choice of the plan's.
      const extra = await one(`INSERT INTO accounts (name, account_type, account_group, type, hide_account) VALUES ('Zz extra', 'checking', 'cash', 'Asset', true) RETURNING id, uuid`);
      await put(`/api/retirement/plans/${base.uuid}/accounts/${extra.uuid}`, { included: false }).expect(200);
      // Checking and 39 more: 40, every one included by default.
      await tenant.pool.query(
        `INSERT INTO accounts (name, account_type, account_group, type) SELECT 'Filler ' || lpad(g::text, 2, '0'), 'checking', 'cash', 'Asset' FROM generate_series(1, $1) g`,
        [RETIREMENT_LIMITS.plan_accounts - 1],
      );
      try {
        const refused = await put(`/api/retirement/plans/${base.uuid}/accounts/${extra.uuid}`, { included: true });
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ code: 'PLAN_ACCOUNT_LIMIT', limit: RETIREMENT_LIMITS.plan_accounts });
        // An account the model can't have (a split that doesn't add up) isn't counted: then it fits.
        await tenant.pool.query(`UPDATE accounts SET tax_treatment = 'mixed', tax_split = '{"traditional": 60, "roth": 30}' WHERE name = 'Filler 01'`);
        await put(`/api/retirement/plans/${base.uuid}/accounts/${extra.uuid}`, { included: true }).expect(200);
        await put(`/api/retirement/plans/${base.uuid}/accounts/${extra.uuid}`, { included: false }).expect(200);
        await tenant.pool.query(`UPDATE accounts SET tax_treatment = NULL, tax_split = NULL WHERE name = 'Filler 01'`);
        // Two more: one included by default (no row, no balance, first by name), one the plan chose
        // (a row including a hidden account, which the default leaves out; stored before the limit).
        // The model keeps the chosen first, then the largest balances, and leaves out the rest: the
        // newest of the empty ones, not the last by name.
        const over = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Aa over', 'investment', 'investments', 'Asset') RETURNING id, uuid`);
        const explicit = await one(`INSERT INTO accounts (name, account_type, account_group, type, hide_account) VALUES ('Zz explicit', 'investment', 'investments', 'Asset', true) RETURNING id, uuid`);
        await tenant.pool.query('INSERT INTO retirement_account_settings (plan_id, account_id, included, included_chosen) VALUES ($1, $2, true, true)', [base.id, explicit.id]);
        const model = (await get(`/api/retirement/plans/${base.uuid}/model`).expect(200)).body as RetirementModelAnswer;
        const includedNames = model.model.accounts.filter((a) => a.included).map((a) => a.name);
        expect(includedNames).toHaveLength(RETIREMENT_LIMITS.plan_accounts);
        expect(includedNames).toEqual(expect.arrayContaining(['Checking', 'Zz explicit']));
        expect(includedNames).not.toContain('Aa over');
        expect(includedNames).not.toContain(`Filler ${String(RETIREMENT_LIMITS.plan_accounts - 1).padStart(2, '0')}`);
        expect(model.accounts.filter((a) => a.left_out_for_limit).map((a) => a.account_uuid).sort()).toHaveLength(2);
        expect(model.accounts.find((a) => a.account_uuid === over.uuid)?.left_out_for_limit).toBe(true);
        const limit = model.warnings.find((w) => w.code === 'PLAN_ACCOUNT_LIMIT');
        expect(limit?.message).toContain('Aa over');
        // A left-out account gets no warning of its own (it has no mix: it would ask for one).
        expect(model.warnings.filter((w) => w.account_uuid === over.uuid)).toEqual([]);

        // Including one the limit left out is refused (it would push another out), as often as asked;
        // a save of its other settings isn't, and moves no one (a row that says what the default says is no choice).
        for (let i = 0; i < 2; i += 1) {
          const again = await put(`/api/retirement/plans/${base.uuid}/accounts/${over.uuid}`, { included: true });
          expect(again.status).toBe(409);
          expect(again.body.code).toBe('PLAN_ACCOUNT_LIMIT');
        }
        await put(`/api/retirement/plans/${base.uuid}/accounts/${over.uuid}`, { annual_contribution: 100 }).expect(200);
        const after = (await get(`/api/retirement/plans/${base.uuid}/model`).expect(200)).body as RetirementModelAnswer;
        expect(after.accounts.find((a) => a.account_uuid === over.uuid)?.left_out_for_limit).toBe(true);
        // One the model can't have (no tax treatment) isn't refused: it wouldn't count.
        await tenant.pool.query(`UPDATE accounts SET tax_treatment = 'none' WHERE id = $1`, [extra.id]);
        await put(`/api/retirement/plans/${base.uuid}/accounts/${extra.uuid}`, { included: true }).expect(200);
        // Leaving a left-out one out on purpose takes it off the warning.
        await put(`/api/retirement/plans/${base.uuid}/accounts/${over.uuid}`, { included: false }).expect(200);
        const leftOut = (await get(`/api/retirement/plans/${base.uuid}/model`).expect(200)).body as RetirementModelAnswer;
        expect(leftOut.warnings.find((w) => w.code === 'PLAN_ACCOUNT_LIMIT')?.message ?? '').not.toContain('Aa over');
      } finally {
        await tenant.pool.query(`DELETE FROM retirement_account_settings WHERE account_id IN (SELECT id FROM accounts WHERE name LIKE 'Filler %' OR name LIKE 'Zz %' OR name LIKE 'Aa %')`);
        await tenant.pool.query(`DELETE FROM accounts WHERE name LIKE 'Filler %' OR name LIKE 'Zz %' OR name LIKE 'Aa %'`);
      }
    });

    it('keeps at most 30 people in a household', async () => {
      const { n } = await one<{ n: number }>('SELECT count(*)::int AS n FROM household_people');
      await tenant.pool.query(
        `INSERT INTO household_people (name, birth_date, relationship) SELECT 'Filler ' || g, '1990-01-01', 'other' FROM generate_series(1, $1) g`,
        [RETIREMENT_LIMITS.household_people - n - 1],
      );
      try {
        await post('/api/household-people', { name: 'Last one', birth_date: '1990-01-01', relationship: 'other' }).expect(201);
        const over = await post('/api/household-people', { name: 'One more', birth_date: '1990-01-01', relationship: 'other' });
        expect(over.status).toBe(409);
        expect(over.body).toMatchObject({ code: 'HOUSEHOLD_PEOPLE_LIMIT', limit: RETIREMENT_LIMITS.household_people });
      } finally {
        await tenant.pool.query(`DELETE FROM household_people WHERE name LIKE 'Filler %' OR name = 'Last one'`);
      }
    });

    it('has at most 20 scenarios of a plan and 200 cash flows in one', async () => {
      const made: string[] = [];
      try {
        for (let i = 0; i < RETIREMENT_LIMITS.scenarios_per_plan; i += 1) made.push((await post('/api/retirement/plans', { name: `S${i}`, parent_plan_uuid: base.uuid }).expect(201)).body.uuid);
        const over = await post('/api/retirement/plans', { name: 'One too many', parent_plan_uuid: base.uuid });
        expect(over.status).toBe(409);
        expect(over.body).toMatchObject({ code: 'SCENARIO_LIMIT', limit: RETIREMENT_LIMITS.scenarios_per_plan });
      } finally {
        for (const uuid of made) await del(`/api/retirement/scenarios/${uuid}`).expect(200);
      }

      await tenant.pool.query(
        `INSERT INTO retirement_cash_flows (plan_id, name, direction, kind, amount, frequency) SELECT $1, 'Filler ' || g, 'expense', 'expense', 1, 'monthly' FROM generate_series(1, $2) g`,
        [base.id, RETIREMENT_LIMITS.cash_flows_per_plan - 1],
      );
      try {
        const flow = { name: 'Last', direction: 'expense', kind: 'expense', amount: 1, frequency: 'monthly' };
        await post(`/api/retirement/plans/${base.uuid}/cash-flows`, flow).expect(201);
        const over = await post(`/api/retirement/plans/${base.uuid}/cash-flows`, flow);
        expect(over.status).toBe(409);
        expect(over.body).toMatchObject({ code: 'CASH_FLOW_LIMIT', limit: RETIREMENT_LIMITS.cash_flows_per_plan });
      } finally {
        await tenant.pool.query('DELETE FROM retirement_cash_flows WHERE plan_id = $1', [base.id]);
      }
    });

    it('works out a large model’s own warnings in a worker thread, not on the main thread', async () => {
      const postMessage = vi.spyOn(Worker.prototype, 'postMessage');
      try {
        // A small one's run here: milliseconds.
        await get(`/api/retirement/plans/${base.uuid}/model`).expect(200);
        expect(postMessage).not.toHaveBeenCalled();
        await tenant.pool.query(
          `INSERT INTO budget_items (name, expense_type, default_budget_amount) SELECT 'Line ' || g, 'Expense', 1 FROM generate_series(1, $1) g`,
          [MODEL_WARNINGS_INLINE_ROWS + 1],
        );
        const answer = (await get(`/api/retirement/plans/${base.uuid}/model`).expect(200)).body as RetirementModelAnswer;
        expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'warnings' }));
        // The model's own warnings are in the answer, from the worker: Alex earns, so no salary warning, and the checking account saves the surplus.
        expect(answer.warnings.map((w) => w.code)).not.toContain('SURPLUS_NO_ACCOUNT');
        expect(answer.spending.length).toBeGreaterThan(MODEL_WARNINGS_INLINE_ROWS);
      } finally {
        postMessage.mockRestore();
        await tenant.pool.query(`DELETE FROM budget_items WHERE name LIKE 'Line %'`);
      }
    });

    it('refuses a simulation past the work budget at the fewest paths, and runs fewer paths for a large plan', async () => {
      const model = (await get(`/api/retirement/plans/${base.uuid}/model`).expect(200)).body as RetirementModelAnswer;
      // The plan as it is: within the budget, at the paths asked.
      expect(projectionJob(model, 'summary', { paths: 500 }).simulation).toMatchObject({ paths: 500, wanted: 500 });
      // Thousands of budget lines each with a change of its own: they can't be summed, and it would run a minute.
      const lines = Array.from({ length: 6_000 }, (_, i) => ({
        budget_item_uuid: `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`,
        name: `Line ${i}`,
        monthly_cents: 1_000,
        essential: false,
        fate: 'changes' as const,
        change_percent: -(i % 99) - Math.floor(i / 99) / 100,
        milestone: { kind: 'retirement' as const, person_uuid: null },
        inflation_class: 'general' as const,
        follows_curve: false,
      }));
      const huge = { ...model, model: { ...model.model, spending: lines } };
      expect(() => projectionJob(huge, 'summary', { paths: 500 })).toThrow(expect.objectContaining({ status: 422, code: 'SIMULATION_TOO_LARGE' }));
      // Without the simulation it answers.
      expect(projectionJob(huge, 'summary', null).simulation).toBeNull();
    });

    it('refuses to project a plan stored past the horizon, and bounds the answer within it', async () => {
      // A birth date stored before they were checked: a plan of nine centuries.
      const late = await person('Far future', '2999-01-01');
      await put(`/api/retirement/plans/${base.uuid}/people/${late.uuid}`, {}).expect(200);
      try {
        const started = Date.now();
        const refused = await get(`/api/retirement/plans/${base.uuid}/projection`);
        expect(refused.status).toBe(400);
        expect(refused.body).toMatchObject({ code: 'PLAN_TOO_LONG', limit: RETIREMENT_LIMITS.horizon_years });
        // The model still answers, at once, saying why it can't be projected.
        const model = (await get(`/api/retirement/plans/${base.uuid}/model`).expect(200)).body as RetirementModelAnswer;
        expect(model.warnings.map((w) => w.code)).toContain('PLAN_TOO_LARGE');
        expect(Date.now() - started).toBeLessThan(5_000);
      } finally {
        await del(`/api/retirement/plans/${base.uuid}/people/${late.uuid}`).expect(200);
        await del(`/api/household-people/${late.uuid}`).expect(200);
      }
      // The longest a plan may be: someone born today, to 120. Every year once, each with its people.
      // An adult of the plan (a child alone doesn't keep a plan going): a partner, for the test's sake.
      const newborn = await person('Newborn', today, 'partner');
      await put(`/api/retirement/plans/${base.uuid}/people/${newborn.uuid}`, { planning_age_years: 120 }).expect(200);
      try {
        const years = (await get(`/api/retirement/plans/${base.uuid}/projection?detail=years`).expect(200)).body as RetirementProjectionAnswer;
        expect(years.years).toHaveLength(RETIREMENT_LIMITS.horizon_years);
        expect(years.years.every((y) => y.ages.length <= RETIREMENT_LIMITS.plan_people)).toBe(true);
      } finally {
        await del(`/api/retirement/plans/${base.uuid}/people/${newborn.uuid}`).expect(200);
        await del(`/api/household-people/${newborn.uuid}`).expect(200);
      }
    });
  });

  describe('deleting a person', () => {
    it('deletes a person once the base has moved off them, whatever a scenario’s other columns held', async () => {
      const flow = (
        await post(`/api/retirement/plans/${base.uuid}/cash-flows`, { name: 'Allowance', direction: 'expense', kind: 'expense', amount: 100, frequency: 'monthly', owner_person_id: child.id, end_kind: 'person_age', end_person_id: child.id, end_age_years: 18 }).expect(201)
      ).body as { id: number; uuid: string };
      const item = await one(`INSERT INTO budget_items (name, expense_type, default_budget_amount) VALUES ('School', 'Expense', 200) RETURNING id, uuid`);
      await put(`/api/retirement/plans/${base.uuid}/spending/${item.uuid}`, { fate: 'ends', milestone_kind: 'person_age', milestone_person_id: child.id, milestone_age_years: 18 }).expect(200);
      const scenario = (await post('/api/retirement/plans', { name: 'Bigger allowance', parent_plan_uuid: base.uuid }).expect(201)).body as { uuid: string };
      try {
        // The scenario changes only the amount and the inflation: it reads the child through the base's columns.
        await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { overrides_cash_flow_id: flow.id, amount: 150 }).expect(201);
        await put(`/api/retirement/plans/${scenario.uuid}/spending/${item.uuid}`, { inflation_class: 'education' }).expect(200);
        // While the base names the child, the refusal says where.
        const refused = await del(`/api/household-people/${child.uuid}`);
        expect(refused.status).toBe(409);
        expect(refused.body.code).toBe('PERSON_IN_USE');
        expect(refused.body.used_in).toEqual(
          expect.arrayContaining([
            { plan_uuid: base.uuid, plan_name: 'Guarded', is_scenario: false, kind: 'cash_flow', name: 'Allowance' },
            { plan_uuid: base.uuid, plan_name: 'Guarded', is_scenario: false, kind: 'spending', name: 'School' },
          ]),
        );
        expect(refused.body.used_in).toHaveLength(2);
        expect(refused.body.message).toContain('Allowance');
        // The base moves off the child; the scenario's rows changed nothing about the child.
        await put(`/api/retirement/plans/${base.uuid}/cash-flows/${flow.uuid}`, { owner_person_id: null, end_kind: 'never', end_person_id: null, end_age_years: null }).expect(200);
        await put(`/api/retirement/plans/${base.uuid}/spending/${item.uuid}`, { fate: 'continues' }).expect(200);
        // The scenario's rows name no one.
        const stored = await one<{ owner_person_id: number | null; end_person_id: number | null }>(
          'SELECT owner_person_id, end_person_id FROM retirement_cash_flows WHERE overrides_cash_flow_id = $1',
          [flow.id],
        );
        expect(stored).toEqual({ owner_person_id: null, end_person_id: null });
        await del(`/api/household-people/${child.uuid}`).expect(200);
        child = await person('Robin', '2015-06-01', 'child');
      } finally {
        await del(`/api/retirement/scenarios/${scenario.uuid}`).expect(200);
        await del(`/api/retirement/plans/${base.uuid}/cash-flows/${flow.uuid}`).expect(200);
        await del(`/api/retirement/plans/${base.uuid}/spending/${item.uuid}`);
      }
    });
  });

  describe('concurrent and stale writes', () => {
    it('deletes a person and a base plan at once without a deadlock', async () => {
      // A ledger of its own: it makes and deletes base plans.
      const fresh = await createTestTenant('Retirement guards deadlock');
      const freshApp = express();
      freshApp.use(express.json());
      freshApp.use(fresh.context());
      freshApp.use((req, _res, next) => {
        (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: fresh.tenantId, isAdmin: true };
        next();
      });
      freshApp.use('/api/household-people', createHouseholdPeopleRoutes());
      freshApp.use('/api/retirement', createRetirementRoutes());
      const q = async (text: string, params: unknown[] = []) => (await fresh.pool.query(text, params)).rows[0] as { id: number; uuid: string };
      try {
        const failures: string[] = [];
        for (let round = 0; round < 15; round += 1) {
          const p = await q(`INSERT INTO household_people (name, birth_date, relationship) VALUES ($1, '1980-01-01', 'other') RETURNING id, uuid`, [`U${round}`]);
          const plan = (await request(freshApp).post('/api/retirement/plans').send({ name: `B${round}` }).expect(201)).body as { uuid: string };
          const baseId = (await q('SELECT id FROM retirement_plans WHERE uuid = $1', [plan.uuid])).id;
          const scenario = (await request(freshApp).post('/api/retirement/plans').send({ name: 'S', parent_plan_uuid: plan.uuid }).expect(201)).body as { uuid: string };
          const scenarioId = (await q('SELECT id FROM retirement_plans WHERE uuid = $1', [scenario.uuid])).id;
          await fresh.pool.query(`INSERT INTO retirement_cash_flows (plan_id, name, direction, kind, amount, frequency) SELECT $1, 'f' || g, 'expense', 'expense', 1, 'monthly' FROM generate_series(1, 150) g`, [baseId]);
          // As an older write left them: each change names the person in a group it doesn't override.
          await fresh.pool.query(
            `INSERT INTO retirement_cash_flows (plan_id, name, direction, kind, amount, frequency, owner_person_id, start_kind, start_person_id, start_age_years, overrides_cash_flow_id, overridden_fields)
             SELECT $1, f.name, 'expense', 'expense', 2, 'monthly', $2, 'person_age', $2, 60, f.id, ARRAY['amount'] FROM retirement_cash_flows f WHERE f.plan_id = $3`,
            [scenarioId, p.id, baseId],
          );
          const answers = await Promise.all([request(freshApp).delete(`/api/household-people/${p.uuid}`), request(freshApp).delete(`/api/retirement/plans/${plan.uuid}`)]);
          for (const a of answers) if (a.status >= 500) failures.push(`${a.status} ${JSON.stringify(a.body)}`);
          await request(freshApp).delete(`/api/retirement/plans/${plan.uuid}`);
          await request(freshApp).delete(`/api/household-people/${p.uuid}`);
        }
        expect(failures).toEqual([]);
      } finally {
        await fresh.cleanup();
      }
    }, 120_000);

    it('refuses a write whose if_updated_at is stale, and takes the current one', async () => {
      const plan = (await get('/api/retirement/plans').expect(200)).body.base as { uuid: string; updated_at: string };
      const fresh = await put(`/api/retirement/plans/${plan.uuid}`, { notes: 'First', if_updated_at: plan.updated_at });
      expect(fresh.status, JSON.stringify(fresh.body)).toBe(200);
      // The reader's copy is now stale: a whole settings document laid over the change is refused.
      const stale = await put(`/api/retirement/plans/${plan.uuid}`, { settings: { inflation_percent: 3 }, if_updated_at: plan.updated_at });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('STALE_WRITE');
      expect((await get('/api/retirement/plans').expect(200)).body.base.notes).toBe('First');
      await put(`/api/retirement/plans/${plan.uuid}`, { notes: null, if_updated_at: fresh.body.updated_at }).expect(200);

      const row = (await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { salary_growth_percent: 1 }).expect(200)).body as { updated_at: string };
      await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { salary_growth_percent: 0.5, if_updated_at: row.updated_at }).expect(200);
      expect((await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { salary_growth_percent: 2, if_updated_at: row.updated_at })).body.code).toBe('STALE_WRITE');
      await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { salary_growth_percent: 0 }).expect(200);
    });

    it('serializes two saves of different fields of one row: neither is lost', async () => {
      // A third connection holds the row, so both saves have read it before either writes (as they would without the plan's lock).
      const holder = await tenant.pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM retirement_plan_people WHERE plan_id = $1 AND person_id = $2 FOR UPDATE', [base.id, self.id]);
        const first = put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { annual_salary: 91000 }).then((r) => r);
        const second = put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { planning_age_years: 97 }).then((r) => r);
        await new Promise((resolve) => setTimeout(resolve, 300));
        await holder.query('COMMIT');
        expect((await first).status).toBe(200);
        expect((await second).status).toBe(200);
      } finally {
        holder.release();
      }
      const stored = await one<{ annual_salary: string; planning_age_years: number }>(
        'SELECT annual_salary, planning_age_years FROM retirement_plan_people WHERE plan_id = $1 AND person_id = $2',
        [base.id, self.id],
      );
      expect(stored).toEqual({ annual_salary: '91000.00', planning_age_years: 97 });
      await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { annual_salary: 80000, planning_age_years: 95 }).expect(200);
    });
  });

  describe('smaller checks', () => {
    it('refuses a salary without a retirement age, and warns of one stored so', async () => {
      const at = await person('At home', '1985-01-01', 'other');
      try {
        await put(`/api/retirement/plans/${base.uuid}/people/${at.uuid}`, {}).expect(200);
        const salary = await put(`/api/retirement/plans/${base.uuid}/people/${at.uuid}`, { annual_salary: 50000 });
        expect(salary.status).toBe(400);
        expect(salary.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'annual_salary' });
        // With the age it goes; taking the age away again, the salary kept, is refused naming the age.
        await put(`/api/retirement/plans/${base.uuid}/people/${at.uuid}`, { annual_salary: 50000, retirement_age_months: 65 * 12 }).expect(200);
        const noAge = await put(`/api/retirement/plans/${base.uuid}/people/${at.uuid}`, { retirement_age_months: null });
        expect(noAge.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'retirement_age_months' });
        // A row stored so before the check: the model says the salary is left out.
        await tenant.pool.query('UPDATE retirement_plan_people SET retirement_age_months = NULL WHERE plan_id = $1 AND person_id = $2', [base.id, at.id]);
        const model = (await get(`/api/retirement/plans/${base.uuid}/model`).expect(200)).body as RetirementModelAnswer;
        expect(model.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SALARY_WITHOUT_RETIREMENT_AGE', person_uuid: at.uuid })]));
        // An unrelated change of that row still saves.
        await put(`/api/retirement/plans/${base.uuid}/people/${at.uuid}`, { planning_age_years: 90 }).expect(200);
      } finally {
        await del(`/api/retirement/plans/${base.uuid}/people/${at.uuid}`).expect(200);
        await del(`/api/household-people/${at.uuid}`).expect(200);
      }
    });

    it('refuses a single spending PUT for an income item or an archived one, as the bulk one does', async () => {
      const income = await one(`INSERT INTO budget_items (name, expense_type, default_budget_amount) VALUES ('Pay', 'Income', 5000) RETURNING id, uuid`);
      const archived = await one(`INSERT INTO budget_items (name, expense_type, status, default_budget_amount) VALUES ('Gone', 'Expense', 'archived', 5) RETURNING id, uuid`);
      for (const item of [income, archived]) {
        const res = await put(`/api/retirement/plans/${base.uuid}/spending/${item.uuid}`, { fate: 'excluded' });
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'budget_item_uuid' });
      }
      const { n } = await one<{ n: number }>('SELECT count(*)::int AS n FROM retirement_spending_items WHERE budget_item_id = ANY($1)', [[income.id, archived.id]]);
      expect(n).toBe(0);
    });

    it('leaves out a balance past what a plan reads, with a warning', async () => {
      vi.spyOn(accountBalanceService, 'tryGetBalances').mockResolvedValueOnce(new Map([[checking.id, 2e11]]));
      const model = (await get(`/api/retirement/plans/${base.uuid}/model`).expect(200)).body as RetirementModelAnswer;
      expect(model.model.accounts.map((a) => a.uuid)).not.toContain(checking.uuid);
      expect(model.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'BALANCE_UNAVAILABLE', account_uuid: checking.uuid })]));
    });

    it('answers a household person’s user only while that user is a member of the ledger', async () => {
      const linked = (await post('/api/household-people', { name: 'Member', birth_date: '1982-01-01', relationship: 'spouse', user_id: tenant.userId }).expect(201)).body as { uuid: string; user_id: number | null };
      try {
        expect(linked.user_id).toBe(tenant.userId);
        // As though that user had left: another ledger's user, not a member here.
        await tenant.pool.query('UPDATE household_people SET user_id = $1 WHERE uuid = $2', [other.userId, linked.uuid]);
        const people = (await get('/api/household-people').expect(200)).body.people as { uuid: string; user_id: number | null }[];
        expect(people.find((p) => p.uuid === linked.uuid)?.user_id).toBeNull();
      } finally {
        await del(`/api/household-people/${linked.uuid}`).expect(200);
      }
    });

    it('records who last changed an account’s retirement facts', async () => {
      await put(`/api/accounts/${checking.uuid}/retirement`, { tax_treatment: 'cash' }).expect(200);
      const audit = await one<{ by: number | null; at: Date | null }>('SELECT retirement_facts_updated_by_user_id AS by, retirement_facts_updated_at AS at FROM accounts WHERE id = $1', [checking.id]);
      expect(audit.by).toBe(tenant.userId);
      expect(audit.at).toBeInstanceOf(Date);
    });
  });
});
