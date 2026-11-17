import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import type { RetirementClaimingAnswer, RetirementModelAnswer, RetirementProjectionAnswer } from '@nuggets/shared';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { createAccountsRoutes } from '../accounts.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * Keeping a plan current and Social Security's family benefits, through the routes: the dates a
 * salary, a typed benefit and contributions carry (stamped when they change) and the warning when
 * one is over a year old; a former spouse and a child in high school on a household person; a
 * survivor's claim age; the claiming optimizer's route; and the paths no review had exercised: a
 * first run with nothing in the ledger, a saved asset mix, a bulk fate, and a member's view.
 */
describe('Retirement: current inputs and family benefits', () => {
  let app: Express;
  let tenant: TestTenant;
  let today: string;
  type Ref = { id: number; uuid: string };
  const one = async <T = Ref>(text: string, params: unknown[] = [], on: TestTenant = tenant) => (await on.pool.query(text, params)).rows[0] as T;
  const asMember = { 'x-test-member': '1' };
  const appFor = (t: TestTenant): Express => {
    const a = express();
    a.use(express.json());
    a.use(t.context());
    a.use((req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: t.tenantId, isAdmin: req.header('x-test-member') !== '1' };
      next();
    });
    a.use('/api/household-people', createHouseholdPeopleRoutes());
    a.use('/api/retirement', createRetirementRoutes());
    a.use('/api/accounts', createAccountsRoutes());
    return a;
  };
  const model = async (planUuid: string, on: Express = app) => {
    const res = await request(on).get(`/api/retirement/plans/${planUuid}/model`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as RetirementModelAnswer;
  };

  let self: Ref;
  let spouse: Ref;
  let child: Ref;
  let brokerage: Ref;
  let plan: string;

  beforeAll(async () => {
    tenant = await createTestTenant('Retirement current and family');
    app = appFor(tenant);
    today = (await one<{ today: string }>('SELECT app_today()::text AS today')).today;
    self = (await request(app).post('/api/household-people').send({ name: 'Morgan', birth_date: '1966-04-15', relationship: 'self' }).expect(201)).body as Ref;
    spouse = (await request(app).post('/api/household-people').send({ name: 'Rowan', birth_date: '1968-09-02', relationship: 'spouse' }).expect(201)).body as Ref;
    child = (await request(app).post('/api/household-people').send({ name: 'Kit', birth_date: '2010-02-02', relationship: 'child', in_high_school: true }).expect(201)).body as Ref;
    brokerage = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Brokerage', 'investment', 'investments', 'Asset') RETURNING id, uuid`);
    await tenant.pool.query(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 500000, app_today() - 30, 'starting balance', 'Start')`, [brokerage.id]);
    const created = await request(app).post('/api/retirement/plans').send({ name: 'Our plan' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    plan = created.body.uuid as string;
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  const putPerson = (person: Ref, body: object, on: Express = app, headers: Record<string, string> = {}) =>
    request(on).put(`/api/retirement/plans/${plan}/people/${person.uuid}`).set(headers).send(body);

  describe('the dates hand-entered figures carry', () => {
    it('stamps a salary’s and a typed benefit’s date when they change, keeps one sent, and clears it with the figure', async () => {
      const first = await putPerson(self, { retirement_age_months: 65 * 12, annual_salary: '90000', ss_benefit_at_fra: '2500' });
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(first.body).toMatchObject({ salary_as_of: today, ss_benefit_as_of: today });
      // A date sent is kept; the same salary sent back is no change.
      expect((await putPerson(self, { salary_as_of: '2025-01-31', ss_benefit_as_of: '2025-02-28' })).body).toMatchObject({ salary_as_of: '2025-01-31', ss_benefit_as_of: '2025-02-28' });
      expect((await putPerson(self, { annual_salary: '90000.00' })).body).toMatchObject({ salary_as_of: '2025-01-31' });
      // A raise stamps it again; a typed benefit taken away clears its date.
      expect((await putPerson(self, { annual_salary: '95000' })).body).toMatchObject({ salary_as_of: today });
      expect((await putPerson(self, { ss_benefit_at_fra: null })).body).toMatchObject({ ss_benefit_as_of: null });
      expect((await putPerson(self, { ss_benefit_at_fra: '2500' })).body).toMatchObject({ ss_benefit_as_of: today });
    });

    it('stamps the contributions’ date as they change', async () => {
      const res = await request(app).put(`/api/retirement/plans/${plan}/accounts/${brokerage.uuid}`).send({ annual_contribution: '6000' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ contributions_as_of: today });
      const sent = await request(app).put(`/api/retirement/plans/${plan}/accounts/${brokerage.uuid}`).send({ contributions_as_of: '2024-12-01' });
      expect(sent.body).toMatchObject({ contributions_as_of: '2024-12-01' });
      // A change of what isn't a contribution (the return) leaves the date as it is.
      expect((await request(app).put(`/api/retirement/plans/${plan}/accounts/${brokerage.uuid}`).send({ expected_return_percent: '5' })).body).toMatchObject({ contributions_as_of: '2024-12-01' });
    });

    it('warns on the Overview of each figure over a year old, naming it', async () => {
      const answer = await model(plan);
      const stale = answer.warnings.filter((w) => w.code === 'INPUT_STALE');
      // The benefit was stamped today; the salary (today) too; the contributions are from 2024-12-01.
      expect(stale).toEqual([expect.objectContaining({ account_uuid: brokerage.uuid, message: expect.stringContaining('Brokerage’s contributions were last set on 2024-12-01') })]);
      await putPerson(self, { salary_as_of: '2024-06-30' });
      const after = (await model(plan)).warnings.filter((w) => w.code === 'INPUT_STALE');
      expect(after.map((w) => w.person_uuid ?? w.account_uuid)).toEqual(expect.arrayContaining([self.uuid, brokerage.uuid]));
      expect(after.find((w) => w.person_uuid === self.uuid)?.message).toMatch(/Morgan’s salary was last set on 2024-06-30/);
      await putPerson(self, { salary_as_of: today });
      await request(app).put(`/api/retirement/plans/${plan}/accounts/${brokerage.uuid}`).send({ contributions_as_of: today }).expect(200);
    });

    it('in a scenario, overrides the date with the figure', async () => {
      const scenario = (await request(app).post('/api/retirement/plans').send({ name: 'Raise', parent_plan_uuid: plan }).expect(201)).body.uuid as string;
      const res = await request(app).put(`/api/retirement/plans/${scenario}/people/${self.uuid}`).send({ annual_salary: '120000' });
      expect(res.body.overridden_fields).toEqual(['annual_salary', 'salary_as_of']);
      expect(res.body.salary_as_of).toBe(today);
      await request(app).delete(`/api/retirement/scenarios/${scenario}`).expect(200);
    });
  });

  describe('family facts on a household person', () => {
    it('keeps a former spouse for an adult, answers it, and the model reads it', async () => {
      const res = await request(app)
        .put(`/api/household-people/${self.uuid}`)
        .send({ former_spouse: { benefit_at_fra: '2400', birth_date: '1962-01-15', marriage_years: 12, divorce_date: '2010-04-01' } });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.former_spouse).toEqual({ benefit_at_fra: '2400.00', birth_date: '1962-01-15', marriage_years: 12, divorce_date: '2010-04-01', death_date: null });
      const answer = await model(plan);
      expect(answer.model.people.find((p) => p.uuid === self.uuid)?.former_spouse).toEqual({ benefit_at_fra_cents: 240_000, birth_date: '1962-01-15', marriage_years: 12, divorce_date: '2010-04-01', death_date: null });
      // Married in the plan (Rowan is its spouse): the divorced spouse's benefit isn't paid, and the projection says why.
      const projection = (await request(app).get(`/api/retirement/plans/${plan}/projection`).expect(200)).body as RetirementProjectionAnswer;
      expect(projection.people.find((p) => p.person_uuid === self.uuid)).toMatchObject({ ss_divorced: null, ss_divorced_ineligible: 'married_in_plan' });
      // Removed with null.
      expect((await request(app).put(`/api/household-people/${self.uuid}`).send({ former_spouse: null })).body.former_spouse).toBeNull();
    });

    it('refuses a former spouse for a child, in high school for an adult, and a date after today', async () => {
      const forChild = await request(app).put(`/api/household-people/${child.uuid}`).send({ former_spouse: { benefit_at_fra: '1', birth_date: '1990-01-01', marriage_years: 10 } });
      expect(forChild.status).toBe(400);
      expect(forChild.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'former_spouse' });
      const school = await request(app).put(`/api/household-people/${self.uuid}`).send({ in_high_school: true });
      expect(school.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'in_high_school' });
      const future = await request(app).put(`/api/household-people/${self.uuid}`).send({ former_spouse: { benefit_at_fra: '1', birth_date: '1962-01-01', marriage_years: 10, death_date: '2999-01-01' } });
      expect(future.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'former_spouse.death_date' });
      const backwards = await request(app).put(`/api/household-people/${self.uuid}`).send({ former_spouse: { benefit_at_fra: '1', birth_date: '1962-01-01', marriage_years: 10, death_date: '1961-01-01' } });
      expect(backwards.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'former_spouse.death_date' });
      // An unknown field of the former spouse is refused, not dropped.
      expect((await request(app).put(`/api/household-people/${self.uuid}`).send({ former_spouse: { benefit_at_fra: '1', birth_date: '1962-01-01', marriage_years: 10, pia: 5 } })).status).toBe(400);
    });

    it('pays a child in high school to 19, and takes the flag off when they stop being a child', async () => {
      await putPerson(self, { ss_claim_age_months: 62 * 12 });
      const projection = (await request(app).get(`/api/retirement/plans/${plan}/projection`).expect(200)).body as RetirementProjectionAnswer;
      // Kit, born 2010-02-02, in high school: to 19, the end in January 2029 (the month before they attain it).
      expect(projection.people.find((p) => p.person_uuid === self.uuid)?.ss_children).toEqual([expect.objectContaining({ child_uuid: child.uuid, name: 'Kit', as: 'worker', end_year: 2029 })]);
      const moved = await request(app).put(`/api/household-people/${child.uuid}`).send({ relationship: 'dependent' });
      expect(moved.body).toMatchObject({ relationship: 'dependent', in_high_school: false });
      await request(app).put(`/api/household-people/${child.uuid}`).send({ relationship: 'child', in_high_school: true }).expect(200);
    });
  });

  describe('a survivor’s claim age', () => {
    it('is stored from 60 to 70, and the model reads it', async () => {
      expect((await putPerson(spouse, { ss_survivor_claim_age_months: 719 })).status).toBe(400);
      const res = await putPerson(spouse, { ss_benefit_at_fra: '1500', ss_survivor_claim_age_months: 60 * 12 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.ss_survivor_claim_age_months).toBe(720);
      expect((await model(plan)).model.people.find((p) => p.uuid === spouse.uuid)?.ss_survivor_claim_age_months).toBe(720);
    });
  });

  describe('GET /api/retirement/plans/:uuid/claiming', () => {
    it('answers the best claim ages, the top three and each person’s, in dollars, and changes nothing', async () => {
      const before = await model(plan);
      const res = await request(app).get(`/api/retirement/plans/${plan}/claiming`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const answer = res.body as RetirementClaimingAnswer;
      expect(answer.plan.uuid).toBe(plan);
      expect(answer.people.map((p) => p.person_uuid).sort()).toEqual([self.uuid, spouse.uuid].sort());
      expect(answer.best?.summary).toMatch(/^Claim at /);
      expect(answer.top.length).toBeGreaterThan(0);
      expect(Number(answer.best?.monthly_spending)).toBeGreaterThanOrEqual(Number(answer.current?.monthly_spending));
      expect(answer.amounts_in).toBe('today');
      // Read only: the plan's claim ages are as they were.
      expect((await model(plan)).model.people).toEqual(before.model.people);
    });

    it('is a 404 for a plan of no ledger’s, and a member’s to read', async () => {
      expect((await request(app).get('/api/retirement/plans/0190a000-0000-7000-8000-000000000000/claiming')).status).toBe(404);
      expect((await request(app).get(`/api/retirement/plans/${plan}/claiming`).set(asMember)).status).toBe(200);
    });
  });

  describe('paths no review had exercised', () => {
    it('a first run with no plan, no people, no accounts and no budget: starts a plan that projects and suggests nothing', async () => {
      const empty = await createTestTenant('Retirement first run');
      try {
        const fresh = appFor(empty);
        expect((await request(fresh).get('/api/retirement/plans').expect(200)).body).toEqual({ base: null, scenarios: [] });
        expect((await request(fresh).get('/api/household-people').expect(200)).body).toEqual({ people: [] });
        const created = await request(fresh).post('/api/retirement/plans').send({ name: 'First' });
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        const answer = await model(created.body.uuid as string, fresh);
        expect(answer.model.people).toEqual([]);
        expect(answer.model.accounts).toEqual([]);
        expect(answer.model.spending).toEqual([]);
        const projection = await request(fresh).get(`/api/retirement/plans/${created.body.uuid as string}/projection`);
        expect(projection.status, JSON.stringify(projection.body)).toBe(200);
        expect(projection.body.years).toEqual([]);
        const claiming = await request(fresh).get(`/api/retirement/plans/${created.body.uuid as string}/claiming`);
        expect(claiming.body).toMatchObject({ reason: 'no_one_to_claim', best: null, top: [] });
      } finally {
        await empty.cleanup();
      }
    });

    it('a saved asset mix is the account’s in every plan, read back as it was saved', async () => {
      const res = await request(app).put(`/api/accounts/${brokerage.uuid}/retirement`).send({ asset_mix: { stock: 70, bond: 25, cash: 5 }, asset_mix_as_of: '2026-09-30' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const answer = await model(plan);
      expect(answer.accounts.find((a) => a.account_uuid === brokerage.uuid)).toMatchObject({ allocation_source: 'account', asset_mix: { stock: 70, bond: 25, cash: 5 }, asset_mix_as_of: '2026-09-30' });
      expect(answer.model.accounts.find((a) => a.uuid === brokerage.uuid)?.allocation).toEqual({ stock: 0.7, bond: 0.25, cash: 0.05 });
    });

    it('a bulk fate applied reaches every item’s row and the model', async () => {
      const items = await Promise.all(
        ['Dining', 'Travel'].map((name) => one(`INSERT INTO budget_items (name, expense_type, default_budget_amount) VALUES ($1, 'Expense', 200) RETURNING id, uuid`, [name])),
      );
      const bulk = await request(app)
        .put(`/api/retirement/plans/${plan}/spending`)
        .send({ budget_item_uuids: items.map((i) => i.uuid), fate: 'changes', change_percent: '-50', milestone_kind: 'retirement' });
      expect(bulk.status, JSON.stringify(bulk.body)).toBe(200);
      expect(bulk.body).toEqual({ saved: 2 });
      const answer = await model(plan);
      for (const item of items) {
        expect(answer.model.spending.find((s) => s.budget_item_uuid === item.uuid)).toMatchObject({ fate: 'changes', change_percent: -50 });
      }
    });

    it('a member reads the model, the projection and the suggestions, and saves a person, but can’t delete the base plan', async () => {
      expect((await request(app).get(`/api/retirement/plans/${plan}/model`).set(asMember)).status).toBe(200);
      expect((await request(app).get(`/api/retirement/plans/${plan}/projection`).set(asMember)).status).toBe(200);
      expect((await putPerson(spouse, { ss_claim_age_months: 67 * 12 }, app, asMember)).status).toBe(200);
      const remove = await request(app).delete(`/api/retirement/plans/${plan}`).set(asMember);
      expect(remove.status).toBe(403);
      expect(remove.body.code).toBe('TENANT_ADMIN_REQUIRED');
    });
  });
});
