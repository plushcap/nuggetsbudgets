import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { RETIREMENT_LIMITS, type RetirementModelAnswer } from '@nuggets/shared';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * The planner's usability changes on the server: a person kept but out of the plan, one field of a
 * scenario's row back to the base's, the checks the forms share, a scenario duplicated, and the
 * bulk edits of cash flows.
 */
describe('Retirement planning usability', () => {
  let app: Express;
  let tenant: TestTenant;
  let today: string;
  type Ref = { id: number; uuid: string };
  const one = async <T = Ref>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;
  const get = (url: string) => request(app).get(url);
  const post = (url: string, body: object) => request(app).post(url).send(body);
  const put = (url: string, body: object) => request(app).put(url).send(body);
  const del = (url: string) => request(app).delete(url);

  let self: Ref;
  let spouse: Ref;
  let child: Ref;
  let base: { uuid: string; id: number };
  const model = async (planUuid: string) => (await get(`/api/retirement/plans/${planUuid}/model`).expect(200)).body as RetirementModelAnswer;
  const person = (name: string, birth: string, relationship = 'other') =>
    one(`INSERT INTO household_people (name, birth_date, relationship) VALUES ($1, $2, $3) RETURNING id, uuid`, [name, birth, relationship]);
  /** A birth date `years` years before the household's today. */
  const bornYearsAgo = async (years: number) => (await one<{ d: string }>(`SELECT (app_today() - make_interval(years => $1))::date::text AS d`, [years])).d;

  beforeAll(async () => {
    tenant = await createTestTenant('Retirement usability');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    });
    app.use('/api/household-people', createHouseholdPeopleRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    today = (await one<{ today: string }>('SELECT app_today()::text AS today')).today;
    self = await person('Alex', await bornYearsAgo(46), 'self');
    spouse = await person('Sam', await bornYearsAgo(44), 'spouse');
    child = await person('Robin', await bornYearsAgo(10), 'child');
    const created = (await post('/api/retirement/plans', { name: 'Usable' }).expect(201)).body as { uuid: string };
    base = { uuid: created.uuid, id: (await one<{ id: number }>('SELECT id FROM retirement_plans WHERE uuid = $1', [created.uuid])).id };
    await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { retirement_age_months: 65 * 12, annual_salary: 90000, ss_benefit_at_fra: 2500 }).expect(200);
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  describe('a person kept but out of the plan', () => {
    it('takes them out with their figures kept, and puts them back as they were', async () => {
      const out = await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { in_plan: false });
      expect(out.status, JSON.stringify(out.body)).toBe(200);
      expect(out.body).toMatchObject({ in_plan: false, annual_salary: '90000.00', retirement_age_months: 780 });
      let answer = await model(base.uuid);
      const alex = answer.model.people.find((p) => p.uuid === self.uuid)!;
      // Out of the plan, their figures still come through for the page.
      expect(alex).toMatchObject({ in_plan: false, annual_salary_cents: 9_000_000, retirement_age_months: 780 });
      expect(answer.model.people.find((p) => p.uuid === spouse.uuid)?.in_plan).toBe(true);
      await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { in_plan: true }).expect(200);
      answer = await model(base.uuid);
      expect(answer.model.people.find((p) => p.uuid === self.uuid)).toMatchObject({ in_plan: true, annual_salary_cents: 9_000_000 });
    });

    it('lets a scenario take out someone the base models, and "use base" of just that field put them back', async () => {
      const scenario = (await post('/api/retirement/plans', { name: 'Without Sam', parent_plan_uuid: base.uuid }).expect(201)).body as { uuid: string };
      const changed = await put(`/api/retirement/plans/${scenario.uuid}/people/${spouse.uuid}`, { in_plan: false, planning_age_years: 90 });
      expect(changed.body.overridden_fields).toEqual(['planning_age_years', 'in_plan']);
      expect((await model(scenario.uuid)).model.people.find((p) => p.uuid === spouse.uuid)?.in_plan).toBe(false);
      expect((await model(base.uuid)).model.people.find((p) => p.uuid === spouse.uuid)?.in_plan).toBe(true);
      await del(`/api/retirement/plans/${scenario.uuid}/people/${spouse.uuid}?fields=in_plan`).expect(200);
      const answer = await model(scenario.uuid);
      expect(answer.model.people.find((p) => p.uuid === spouse.uuid)).toMatchObject({ in_plan: true, planning_age_years: 90 });
      expect(answer.people.find((p) => p.person_uuid === spouse.uuid)?.overridden_fields).toEqual(['planning_age_years']);
      // The last field back to the base's removes the row.
      await del(`/api/retirement/plans/${scenario.uuid}/people/${spouse.uuid}?fields=planning_age_years`).expect(200);
      expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM retirement_plan_people r JOIN retirement_plans p ON p.id = r.plan_id WHERE p.uuid = $1', [scenario.uuid])).n).toBe(0);
      await del(`/api/retirement/scenarios/${scenario.uuid}`).expect(200);
    });

    it('doesn’t count someone out of the plan against the people limit', async () => {
      const extra: Ref[] = [];
      for (let i = 0; i < RETIREMENT_LIMITS.plan_people - 2; i += 1) extra.push(await person(`Extra ${i}`, '1990-01-01'));
      try {
        // Alex, Sam and 6 more: 8.
        for (const p of extra) await put(`/api/retirement/plans/${base.uuid}/people/${p.uuid}`, {}).expect(200);
        const ninth = await person('Ninth', '1990-01-01');
        expect((await put(`/api/retirement/plans/${base.uuid}/people/${ninth.uuid}`, {})).body.code).toBe('PLAN_PEOPLE_LIMIT');
        await put(`/api/retirement/plans/${base.uuid}/people/${extra[0]!.uuid}`, { in_plan: false }).expect(200);
        await put(`/api/retirement/plans/${base.uuid}/people/${ninth.uuid}`, {}).expect(200);
        // Putting the one out back in would make 9.
        const back = await put(`/api/retirement/plans/${base.uuid}/people/${extra[0]!.uuid}`, { in_plan: true });
        expect(back.status).toBe(409);
        expect(back.body.code).toBe('PLAN_PEOPLE_LIMIT');
        extra.push(ninth);
      } finally {
        for (const p of extra) {
          await del(`/api/retirement/plans/${base.uuid}/people/${p.uuid}`);
          await del(`/api/household-people/${p.uuid}`).expect(200);
        }
      }
    });

    it('deletes a household person kept out of every plan, with their rows; one in a plan is still refused', async () => {
      const gone = await person('Gone', '1990-01-01', 'other');
      await put(`/api/retirement/plans/${base.uuid}/people/${gone.uuid}`, { annual_salary: 0 }).expect(200);
      const refused = await del(`/api/household-people/${gone.uuid}`);
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('PERSON_IN_USE');
      await put(`/api/retirement/plans/${base.uuid}/people/${gone.uuid}`, { in_plan: false }).expect(200);
      await del(`/api/household-people/${gone.uuid}`).expect(200);
      expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM retirement_plan_people WHERE person_id = $1', [gone.id])).n).toBe(0);
    });
  });

  describe('one field back to the base', () => {
    let scenario: { uuid: string };
    let item: Ref;
    let flow: { id: number; uuid: string };

    beforeAll(async () => {
      scenario = (await post('/api/retirement/plans', { name: 'Fields', parent_plan_uuid: base.uuid }).expect(201)).body as { uuid: string };
      item = await one(`INSERT INTO budget_items (name, expense_type, default_budget_amount) VALUES ('Groceries', 'Expense', 600) RETURNING id, uuid`);
      flow = (await post(`/api/retirement/plans/${base.uuid}/cash-flows`, { name: 'Pension', direction: 'income', kind: 'pension', amount: 1500, frequency: 'monthly', start_kind: 'person_age', start_person_id: self.id, start_age_years: 65 }).expect(201)).body;
    });

    it('takes one field of a scenario’s account row, with its group, back to the base’s', async () => {
      const acct = await one(`INSERT INTO accounts (name, account_type, account_group, type, tax_treatment) VALUES ('401k', 'investment', 'investments', 'Asset', 'traditional') RETURNING id, uuid`);
      const row = await put(`/api/retirement/plans/${scenario.uuid}/accounts/${acct.uuid}`, { contribution_percent: 6, expected_return_percent: 5 });
      // The contributions' date follows them, so it is the scenario's too.
      expect(row.body.overridden_fields).toEqual(['annual_contribution', 'contribution_percent', 'expected_return_percent', 'contributions_as_of']);
      // contribution_percent's group is the amount's too, and the contributions' date goes with them.
      await del(`/api/retirement/plans/${scenario.uuid}/accounts/${acct.uuid}?fields=contribution_percent`).expect(200);
      const answer = await model(scenario.uuid);
      expect(answer.accounts.find((a) => a.account_uuid === acct.uuid)?.settings?.overridden_fields).toEqual(['expected_return_percent']);
      expect(answer.model.accounts.find((a) => a.uuid === acct.uuid)?.contribution_percent).toBeNull();
      await del(`/api/retirement/plans/${scenario.uuid}/accounts/${acct.uuid}?fields=expected_return_percent,contributions_as_of`).expect(200);
      expect((await model(scenario.uuid)).accounts.find((a) => a.account_uuid === acct.uuid)?.source).toBe('default');
    });

    it('stores a spending row’s person neutral once its fate is the base’s again', async () => {
      await put(`/api/retirement/plans/${scenario.uuid}/spending/${item.uuid}`, { fate: 'ends', milestone_kind: 'retirement', milestone_person_id: self.id, inflation_class: 'none' }).expect(200);
      await del(`/api/retirement/plans/${scenario.uuid}/spending/${item.uuid}?fields=milestone_person_id`).expect(200);
      const stored = await one<{ fate: string; milestone_person_id: number | null; overridden_fields: string[] }>(
        'SELECT r.fate, r.milestone_person_id, r.overridden_fields FROM retirement_spending_items r JOIN retirement_plans p ON p.id = r.plan_id WHERE p.uuid = $1 AND r.budget_item_id = $2',
        [scenario.uuid, item.id],
      );
      expect(stored).toEqual({ fate: 'continues', milestone_person_id: null, overridden_fields: ['inflation_class'] });
      // The API's name for the loan's account is taken too.
      await del(`/api/retirement/plans/${scenario.uuid}/spending/${item.uuid}?fields=milestone_account_uuid,inflation_class`).expect(200);
      expect((await model(scenario.uuid)).spending.find((s) => s.budget_item_uuid === item.uuid)?.source).toBe('default');
    });

    it('takes a change of a base flow back field by field, and deletes it when nothing is left', async () => {
      const change = (await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { overrides_cash_flow_id: flow.id, amount: 1200, start_age_years: 62 }).expect(201)).body as { uuid: string; overridden_fields: string[] };
      expect(change.overridden_fields).toEqual(['amount', 'start_kind', 'start_person_id', 'start_age_years', 'start_date']);
      await del(`/api/retirement/plans/${scenario.uuid}/cash-flows/${change.uuid}?fields=start_kind`).expect(200);
      const stored = await one<{ start_kind: string; start_person_id: number | null; overridden_fields: string[] }>('SELECT start_kind, start_person_id, overridden_fields FROM retirement_cash_flows WHERE uuid = $1', [change.uuid]);
      expect(stored).toEqual({ start_kind: 'now', start_person_id: null, overridden_fields: ['amount'] });
      expect((await model(scenario.uuid)).model.cash_flows.find((f) => f.uuid === change.uuid)).toMatchObject({ amount_cents: 120_000, start: { kind: 'person_age', age_years: 65 } });
      await del(`/api/retirement/plans/${scenario.uuid}/cash-flows/${change.uuid}?fields=amount`).expect(200);
      expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM retirement_cash_flows WHERE uuid = $1', [change.uuid])).n).toBe(0);
      expect((await model(scenario.uuid)).model.cash_flows.find((f) => f.uuid === flow.uuid)?.amount_cents).toBe(150_000);
    });

    it('refuses unknown fields, a base plan’s row and a scenario’s own flow', async () => {
      const unknown = await del(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}?fields=salary,annual_salary`);
      expect(unknown.status).toBe(400);
      expect(unknown.body).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(unknown.body.message).toContain('salary');
      const onBase = await del(`/api/retirement/plans/${base.uuid}/people/${self.uuid}?fields=annual_salary`);
      expect(onBase.status).toBe(400);
      expect(onBase.body.code).toBe('NOT_A_SCENARIO');
      const own = (await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { name: 'Boat', direction: 'expense', kind: 'expense', amount: 100, frequency: 'once' }).expect(201)).body as { uuid: string };
      const addition = await del(`/api/retirement/plans/${scenario.uuid}/cash-flows/${own.uuid}?fields=amount`);
      expect(addition.status).toBe(400);
      expect(addition.body.code).toBe('NO_BASE_ROW');
      // A scenario's row that isn't there: 404, as without fields.
      expect((await del(`/api/retirement/plans/${scenario.uuid}/people/${child.uuid}?fields=annual_salary`)).status).toBe(404);
      // Only an absent fields means the whole row: an empty one names nothing, and is refused, the row kept.
      const empty = await del(`/api/retirement/plans/${scenario.uuid}/cash-flows/${own.uuid}?fields=`);
      expect(empty.status).toBe(400);
      expect(empty.body.code).toBe('VALIDATION_ERROR');
      expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM retirement_cash_flows WHERE uuid = $1', [own.uuid])).n).toBe(1);
      await put(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}`, { planning_age_years: 92 }).expect(200);
      const emptyPerson = await del(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}?fields=`);
      expect(emptyPerson.status).toBe(400);
      expect(emptyPerson.body.code).toBe('VALIDATION_ERROR');
      expect((await model(scenario.uuid)).people.find((p) => p.person_uuid === self.uuid)?.overridden_fields).toEqual(['planning_age_years']);
      await del(`/api/retirement/plans/${scenario.uuid}/cash-flows/${own.uuid}`).expect(200);
      await del(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}`).expect(200);
    });

    it('takes the as-of date back with the figures it dates', async () => {
      const row = await put(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}`, { annual_salary: 120000, ss_benefit_at_fra: 3000, ss_benefit_in_payment: null, planning_age_years: 92 });
      expect(row.status, JSON.stringify(row.body)).toBe(200);
      expect(row.body.overridden_fields).toEqual(['annual_salary', 'ss_benefit_at_fra', 'planning_age_years', 'ss_benefit_in_payment', 'salary_as_of', 'ss_benefit_as_of']);
      await del(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}?fields=annual_salary`).expect(200);
      const overridden = async () => (await model(scenario.uuid)).people.find((p) => p.person_uuid === self.uuid)?.overridden_fields;
      expect(await overridden()).toEqual(['ss_benefit_at_fra', 'planning_age_years', 'ss_benefit_in_payment', 'ss_benefit_as_of']);
      // The benefit's date stays while one of its figures does.
      await del(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}?fields=ss_benefit_at_fra`).expect(200);
      expect(await overridden()).toEqual(['planning_age_years', 'ss_benefit_in_payment', 'ss_benefit_as_of']);
      await del(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}?fields=ss_benefit_in_payment`).expect(200);
      expect(await overridden()).toEqual(['planning_age_years']);
      await del(`/api/retirement/plans/${scenario.uuid}/people/${self.uuid}`).expect(200);
    });

    it('keeps a scenario’s row for someone the base doesn’t model when its last field goes back', async () => {
      const added = await put(`/api/retirement/plans/${scenario.uuid}/people/${child.uuid}`, { planning_age_years: 90 });
      expect(added.status).toBe(200);
      await del(`/api/retirement/plans/${scenario.uuid}/people/${child.uuid}?fields=planning_age_years`).expect(200);
      expect((await model(scenario.uuid)).model.people.find((p) => p.uuid === child.uuid)).toMatchObject({ in_plan: true, planning_age_years: 95 });
      await del(`/api/retirement/plans/${scenario.uuid}/people/${child.uuid}`).expect(200);
    });
  });

  describe('checks the forms share', () => {
    it('refuses raises above 10% a year, every 0 years, and a pension of nothing', async () => {
      const growth = await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { salary_growth_percent: 11 });
      expect(growth.status).toBe(400);
      expect(growth.body.message).toContain('Raises above inflation');
      await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { salary_growth_percent: 10 }).expect(200);
      const flow = { name: 'Gift', direction: 'income', kind: 'windfall', amount: 100, frequency: 'annual', every_n_years: 0 };
      const never = await post(`/api/retirement/plans/${base.uuid}/cash-flows`, flow);
      expect(never.status).toBe(400);
      expect(never.body.message).toContain('Every N years');
      const pension = await post(`/api/retirement/plans/${base.uuid}/cash-flows`, { name: 'Nothing', direction: 'income', kind: 'pension', amount: 0, frequency: 'monthly' });
      expect(pension.status).toBe(400);
      expect(pension.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'amount' });
      const annuity = (await post(`/api/retirement/plans/${base.uuid}/cash-flows`, { name: 'Annuity', direction: 'income', kind: 'annuity', amount: 10, frequency: 'monthly' }).expect(201)).body as { uuid: string };
      expect((await put(`/api/retirement/plans/${base.uuid}/cash-flows/${annuity.uuid}`, { amount: 0 })).body.field).toBe('amount');
      // A $0 windfall is fine.
      await post(`/api/retirement/plans/${base.uuid}/cash-flows`, { ...flow, amount: 0, every_n_years: 2 }).expect(201);
    });

    it('says the most an amount may be', async () => {
      const big = await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { annual_salary: '10000000000' });
      expect(big.status).toBe(400);
      expect(big.body.message).toBe('annual_salary must be at most 9,999,999,999.99');
      expect((await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { annual_salary: -1 })).body.message).toBe('annual_salary must be zero or more');
    });

    it('checks a retirement age against their age today and the plan-to age, only when an age is sent', async () => {
      const young = await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { retirement_age_months: 10 * 12 });
      expect(young.status).toBe(400);
      expect(young.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'retirement_age_months' });
      expect(young.body.message).toContain('Retirement age');
      const past = await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { retirement_age_months: 96 * 12 });
      expect(past.body.field).toBe('retirement_age_months');
      const planTo = await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { planning_age_years: 60 });
      expect(planTo.body).toMatchObject({ field: 'planning_age_years' });
      expect(planTo.body.message).toContain('Plan to age');
      const tooSoon = await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { planning_age_years: 50 });
      expect(tooSoon.body.field).toBe('planning_age_years');
      // Already retired: null is fine.
      await put(`/api/retirement/plans/${base.uuid}/people/${spouse.uuid}`, { retirement_age_months: null }).expect(200);
      // A row stored before the checks isn't refused for another change.
      await tenant.pool.query('UPDATE retirement_plan_people SET retirement_age_months = 120 WHERE plan_id = $1 AND person_id = $2', [base.id, self.id]);
      await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { ss_claim_age_months: 804 }).expect(200);
      await put(`/api/retirement/plans/${base.uuid}/people/${self.uuid}`, { retirement_age_months: 65 * 12 }).expect(200);
    });

    it('keeps one self, aged an adult', async () => {
      const second = await post('/api/household-people', { name: 'Also me', birth_date: '1980-01-01', relationship: 'self' });
      expect(second.status).toBe(409);
      expect(second.body.code).toBe('SELF_EXISTS');
      const changed = await put(`/api/household-people/${spouse.uuid}`, { relationship: 'self' });
      expect(changed.body.code).toBe('SELF_EXISTS');
      // The self itself may be saved as self.
      await put(`/api/household-people/${self.uuid}`, { relationship: 'self', name: 'Alex' }).expect(200);
      const baby = await post('/api/household-people', { name: 'Baby spouse', birth_date: today, relationship: 'spouse' });
      expect(baby.status).toBe(400);
      expect(baby.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'birth_date' });
      const childToPartner = await put(`/api/household-people/${child.uuid}`, { relationship: 'partner' });
      expect(childToPartner.status).toBe(400);
      expect((await put(`/api/household-people/${spouse.uuid}`, { birth_date: await bornYearsAgo(15) })).status).toBe(400);
      // A child of any age is fine, and 16 is an adult.
      await post('/api/household-people', { name: 'Newborn', birth_date: today, relationship: 'child' }).expect(201);
      const partner = await post('/api/household-people', { name: 'Partner', birth_date: await bornYearsAgo(16), relationship: 'partner' });
      expect(partner.status, JSON.stringify(partner.body)).toBe(201);
    });
  });

  describe('a scenario duplicated', () => {
    it('copies a scenario’s settings and rows into a new one; the base itself is refused', async () => {
      const source = (await post('/api/retirement/plans', { name: 'Source', parent_plan_uuid: base.uuid }).expect(201)).body as { uuid: string };
      await put(`/api/retirement/plans/${source.uuid}`, { settings: { inflation_percent: 3 } }).expect(200);
      await put(`/api/retirement/plans/${source.uuid}/people/${self.uuid}`, { retirement_age_months: 62 * 12 }).expect(200);
      const baseFlow = (await post(`/api/retirement/plans/${base.uuid}/cash-flows`, { name: 'Rent', direction: 'income', kind: 'rental', amount: 900, frequency: 'monthly' }).expect(201)).body as { id: number; uuid: string };
      await post(`/api/retirement/plans/${source.uuid}/cash-flows`, { overrides_cash_flow_id: baseFlow.id, excluded: true }).expect(201);
      await post(`/api/retirement/plans/${source.uuid}/cash-flows`, { name: 'Trip', direction: 'expense', kind: 'expense', amount: 5000, frequency: 'once' }).expect(201);

      const copy = await post('/api/retirement/plans', { name: 'Copy', parent_plan_uuid: base.uuid, copy_from_plan_uuid: source.uuid });
      expect(copy.status, JSON.stringify(copy.body)).toBe(201);
      expect(copy.body.settings).toEqual({ inflation_percent: 3 });
      const copied = await model(copy.body.uuid);
      expect(copied.model.people.find((p) => p.uuid === self.uuid)?.retirement_age_months).toBe(744);
      expect(copied.people.find((p) => p.person_uuid === self.uuid)?.overridden_fields).toEqual(['retirement_age_months']);
      expect(copied.model.cash_flows.map((f) => f.name)).toContain('Trip');
      expect(copied.model.cash_flows.map((f) => f.name)).not.toContain('Rent');
      expect(copied.removed_cash_flows).toHaveLength(1);
      // New rows: the source's own are untouched by a change of the copy.
      await put(`/api/retirement/plans/${copy.body.uuid}/people/${self.uuid}`, { retirement_age_months: 63 * 12 }).expect(200);
      expect((await model(source.uuid)).model.people.find((p) => p.uuid === self.uuid)?.retirement_age_months).toBe(744);

      const ofBase = await post('/api/retirement/plans', { name: 'Base copy', parent_plan_uuid: base.uuid, copy_from_plan_uuid: base.uuid });
      expect(ofBase.status).toBe(400);
      expect(ofBase.body.code).toBe('CANNOT_COPY_BASE');
      const none = await post('/api/retirement/plans', { name: 'None', parent_plan_uuid: base.uuid, copy_from_plan_uuid: '00000000-0000-7000-8000-000000000000' });
      expect(none.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'copy_from_plan_uuid' });
      expect((await post('/api/retirement/plans', { name: 'No parent', copy_from_plan_uuid: source.uuid })).status).toBe(400);
      await del(`/api/retirement/scenarios/${copy.body.uuid}`).expect(200);
      await del(`/api/retirement/scenarios/${source.uuid}`).expect(200);
      await del(`/api/retirement/plans/${base.uuid}/cash-flows/${baseFlow.uuid}`).expect(200);
    });
  });

  describe('bulk edits of cash flows', () => {
    it('deletes and retimes several flows, all or none; in a scenario a base flow is left out, not deleted', async () => {
      const make = async (name: string) => (await post(`/api/retirement/plans/${base.uuid}/cash-flows`, { name, direction: 'expense', kind: 'expense', amount: 100, frequency: 'monthly' }).expect(201)).body as { id: number; uuid: string };
      const a = await make('Bulk A');
      const b = await make('Bulk B');
      const c = await make('Bulk C');
      const retimed = await post(`/api/retirement/plans/${base.uuid}/cash-flows/bulk`, { action: 'update', flow_uuids: [a.uuid, b.uuid], changes: { start_kind: 'person_age', start_person_id: self.id, start_age_years: 70 } });
      expect(retimed.status, JSON.stringify(retimed.body)).toBe(200);
      expect(retimed.body).toEqual({ changed: 2 });
      const rows = await tenant.pool.query('SELECT start_kind, start_age_years FROM retirement_cash_flows WHERE id IN ($1, $2) ORDER BY id', [a.id, b.id]);
      expect(rows.rows).toEqual([{ start_kind: 'person_age', start_age_years: 70 }, { start_kind: 'person_age', start_age_years: 70 }]);
      // A start on a date sent without the date: the lot refused, naming the flow, and nothing kept.
      const bad = await post(`/api/retirement/plans/${base.uuid}/cash-flows/bulk`, { action: 'update', flow_uuids: [c.uuid, a.uuid], changes: { start_kind: 'date' } });
      expect(bad.status).toBe(400);
      expect(bad.body).toMatchObject({ code: 'VALIDATION_ERROR', cash_flow_uuid: c.uuid });

      const scenario = (await post('/api/retirement/plans', { name: 'Bulk', parent_plan_uuid: base.uuid }).expect(201)).body as { uuid: string };
      const own = (await post(`/api/retirement/plans/${scenario.uuid}/cash-flows`, { name: 'Own', direction: 'expense', kind: 'expense', amount: 5, frequency: 'monthly' }).expect(201)).body as { uuid: string };
      const removed = await post(`/api/retirement/plans/${scenario.uuid}/cash-flows/bulk`, { action: 'delete', flow_uuids: [a.uuid, own.uuid] });
      expect(removed.status, JSON.stringify(removed.body)).toBe(200);
      const answer = await model(scenario.uuid);
      expect(answer.model.cash_flows.map((f) => f.name)).not.toContain('Bulk A');
      expect(answer.model.cash_flows.map((f) => f.name)).not.toContain('Own');
      expect(answer.removed_cash_flows.map((r) => r.base_cash_flow_uuid)).toEqual([a.uuid]);
      expect((await model(base.uuid)).model.cash_flows.map((f) => f.name)).toContain('Bulk A');
      // Retiming a base flow in a scenario makes a change of it there.
      await post(`/api/retirement/plans/${scenario.uuid}/cash-flows/bulk`, { action: 'update', flow_uuids: [b.uuid], changes: { end_kind: 'person_age', end_person_id: self.id, end_age_years: 80 } }).expect(200);
      const changedB = (await model(scenario.uuid)).cash_flows.find((f) => f.overrides_cash_flow_uuid === b.uuid);
      expect(changedB?.overridden_fields).toEqual(['end_kind', 'end_person_id', 'end_age_years', 'end_date']);

      const unknown = await post(`/api/retirement/plans/${base.uuid}/cash-flows/bulk`, { action: 'delete', flow_uuids: [own.uuid] });
      expect(unknown.status).toBe(400);
      expect(unknown.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'flow_uuids' });
      expect((await post(`/api/retirement/plans/${base.uuid}/cash-flows/bulk`, { action: 'move', flow_uuids: [a.uuid] })).status).toBe(400);

      await post(`/api/retirement/plans/${base.uuid}/cash-flows/bulk`, { action: 'delete', flow_uuids: [a.uuid, b.uuid, c.uuid] }).expect(200);
      expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM retirement_cash_flows WHERE id IN ($1, $2, $3)', [a.id, b.id, c.id])).n).toBe(0);
      await del(`/api/retirement/scenarios/${scenario.uuid}`).expect(200);
    });
  });
});
