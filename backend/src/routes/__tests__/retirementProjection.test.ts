import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import {
  CONFIDENCE_WORK_BUDGET,
  SCOPE_TEXT,
  retirementConfidence,
  DISCLOSURE_TEXT,
  RETIREMENT_RETURN_RISK,
  RETIREMENT_RETURN_SETS,
  RETIREMENT_ROUTE_SIMULATION_MAX_PATHS,
  RETIREMENT_TAX_AS_OF,
  RETIREMENT_TAX_NOT_MODELLED,
  RETIREMENT_TAX_SOURCES,
  SIMULATION_METHOD_TEXT,
  earliestRetirement,
  maxSustainableSpending,
  projectRetirement,
  simulateRetirement,
  type RetirementModelAnswer,
  type RetirementProjectionAnswer,
  type RetirementProjectionYearDetail,
} from '@nuggets/shared';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { createAccountsRoutes } from '../accounts.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { tokenRefusal } from '../../middleware/tokenAccess.js';

/**
 * The routes the MCP tools use beyond the page's: a plan's projection worked out on the server
 * (GET /api/retirement/plans/:uuid/projection), which must give the figures the shared engine
 * gives on the plan's model, and the narrow account update of its retirement facts
 * (PUT /api/accounts/:uuid/retirement), with the whole-account PUT's rules.
 */
describe('Retirement projection and account facts routes', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;

  type Ref = { id: number; uuid: string };
  const one = async <T = Ref>(text: string, params: unknown[] = [], on: TestTenant = tenant) =>
    (await on.pool.query(text, params)).rows[0] as T;
  const get = (url: string) => request(app).get(url);
  const post = (url: string, body: object) => request(app).post(url).send(body);
  const put = (url: string, body: object) => request(app).put(url).send(body);

  let self: Ref;
  let brokerage: Ref;
  let workplace: Ref;
  let planUuid: string;
  let scenarioUuid: string;

  /** Cents as the answer's decimal text. */
  const amount = (cents: number) => `${cents < 0 ? '-' : ''}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;

  beforeAll(async () => {
    tenant = await createTestTenant('Retirement projection');
    other = await createTestTenant('Retirement projection other');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/household-people', createHouseholdPeopleRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    app.use('/api/accounts', createAccountsRoutes());

    self = await one(`INSERT INTO household_people (name, birth_date, relationship) VALUES ('Alex', '1975-03-10', 'self') RETURNING id, uuid`);
    brokerage = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Brokerage', 'investment', 'investments', 'Asset') RETURNING id, uuid`);
    await tenant.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 400000, app_today() - 30, 'starting balance', 'Start')`,
      [brokerage.id],
    );
    workplace = await one(
      `INSERT INTO accounts (name, account_type, account_group, type, subtype) VALUES ('Workplace 401k', 'investment', 'investments', 'Asset', '401k') RETURNING id, uuid`,
    );
    await tenant.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 250000, app_today() - 30, 'starting balance', 'Start')`,
      [workplace.id],
    );
    await one(`INSERT INTO budget_items (name, expense_type, priority, default_budget_amount) VALUES ('Groceries', 'Expense', 'Essential', 900) RETURNING id, uuid`);
    await one(`INSERT INTO budget_items (name, expense_type, priority, default_budget_amount) VALUES ('Travel', 'Expense', 'Optional', 500) RETURNING id, uuid`);

    const created = await post('/api/retirement/plans', { name: 'Our plan' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    planUuid = created.body.uuid;
    const person = await put(`/api/retirement/plans/${planUuid}/people/${self.uuid}`, {
      retirement_age_months: 62 * 12,
      annual_salary: '120000.00',
      ss_benefit_at_fra: '2500.00',
      ss_claim_age_months: 67 * 12,
      planning_age_years: 92,
    });
    expect(person.status, JSON.stringify(person.body)).toBe(200);
    await put(`/api/retirement/plans/${planUuid}/accounts/${workplace.uuid}`, { annual_contribution: 20000, annual_employer_contribution: 5000 }).expect(200);
    const scenario = await post('/api/retirement/plans', { name: 'Retire at 67', parent_plan_uuid: planUuid });
    expect(scenario.status).toBe(201);
    scenarioUuid = scenario.body.uuid;
    await put(`/api/retirement/plans/${scenarioUuid}/people/${self.uuid}`, { retirement_age_months: 67 * 12 }).expect(200);
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  // Each projection also solves the headline at the target confidence (seconds of CPU a call): more than the default limit on a busy machine.
  describe('GET /api/retirement/plans/:uuid/projection', { timeout: 60_000 }, () => {
    const modelOf = async (uuid: string) => (await get(`/api/retirement/plans/${uuid}/model`).expect(200)).body as RetirementModelAnswer;

    it('answers the engine’s figures on the plan’s model, in dollars, with the solvers, the disclosure and the assumptions', async () => {
      const res = await get(`/api/retirement/plans/${planUuid}/projection`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const answer = res.body as RetirementProjectionAnswer;
      const { model, plan } = await modelOf(planUuid);
      const projection = projectRetirement(model);
      const earliest = earliestRetirement(model);
      const sustainable = maxSustainableSpending(model);

      expect(answer.plan).toEqual(plan);
      expect(answer.detail).toBe('summary');
      expect(answer.start_date).toBe(model.start_date);
      expect(answer.summary).toEqual({
        success: projection.summary.success,
        depletion_year: projection.summary.depletion_year,
        final_year: projection.years.at(-1)!.year,
        ending_balance: amount(projection.summary.ending_balance_cents),
        total_shortfall: amount(projection.summary.total_shortfall_cents),
        target_ending_balance: amount(projection.summary.target_ending_cents),
      });
      expect(answer.earliest_retirement).toEqual(
        earliest.map((e) => ({ person_uuid: e.person_uuid, name: 'Alex', planned_age_months: 744, age_months: e.age_months, date: e.date })),
      );
      expect(answer.earliest_retirement).toHaveLength(1);
      expect(answer.sustainable_spending).toEqual({
        scope: sustainable.scope,
        multiplier: sustainable.multiplier,
        monthly_spending: amount(sustainable.monthly_spending_cents),
        year: sustainable.year,
        achievable: sustainable.achievable,
        capped: sustainable.capped,
      });
      // The compact series: a row a year, the engine's figures.
      expect(answer.years).toHaveLength(projection.years.length);
      projection.years.forEach((y, i) => {
        expect(answer.years[i]).toEqual({
          year: y.year,
          months: y.months,
          ages: y.ages,
          total_balance: amount(y.total_balance_cents),
          income_total: amount(y.income.total_cents),
          spending_total: amount(y.spending.total_cents),
          contributions: amount(y.contributions_cents),
          withdrawals_total: amount(y.withdrawals_total_cents),
          taxes: amount(y.taxes_cents),
          tax_mode: 'federal',
          rmd: amount(y.tax.rmd_cents),
          marginal_rate_percent: y.tax.marginal_rate_percent,
          early_withdrawal_penalty: amount(y.tax.early_withdrawal_penalty_cents),
          healthcare: amount(y.spending.healthcare_cents),
          surplus: amount(y.surplus_cents),
          shortfall: amount(y.shortfall_cents),
          alive: y.alive,
          filing_status: y.filing_status,
          survivor_household: y.survivor_household,
        });
      });
      // The figures move: salary before retirement, Social Security after the claim.
      expect(projection.years.some((y) => y.income.salary_cents > 0)).toBe(true);
      expect(projection.years.some((y) => y.income.social_security_cents > 0)).toBe(true);

      // Alex: born 1975, full retirement age 67; claims at 67, so the whole benefit.
      expect(answer.people).toEqual([
        expect.objectContaining({
          person_uuid: self.uuid, name: 'Alex', in_plan: true, retirement_age_months: 744, planning_age_years: 92,
          full_retirement_age_months: 804, ss_claim_age_months: 804, ss_claim_factor: 1, ss_benefit_at_fra: '2500.00', ss_monthly_benefit: '2500.00',
        }),
      ]);
      expect(answer.disclosure).toBe(DISCLOSURE_TEXT);
      // Neither account has a mix of its own (nor uses its holdings' look-through): the default 60/40, with a prompt each.
      // And Alex's typed benefit goes with stopping work at 62, five years before claiming at 67.
      expect(answer.warnings.map((w) => [w.code, w.account_uuid]).sort()).toEqual(
        [...[brokerage.uuid, workplace.uuid].map((uuid) => ['ASSET_MIX_MISSING', uuid]), ['SS_BENEFIT_ASSUMES_WORK', null]].sort(),
      );
      expect(answer.people[0]).toMatchObject({ ss_benefit_source: 'typed', ss_typed_benefit_at_fra: '2500.00', ss_statement: null });
      expect(answer.assumptions.settings).toEqual(model.settings);
      const set = RETIREMENT_RETURN_SETS.vanguard_2026_09;
      expect(answer.assumptions.returns).toEqual({ stock_percent: set.stock_percent, bond_percent: set.bond_percent, cash_percent: set.cash_percent });
      expect(answer.assumptions.return_set).toEqual({ id: 'vanguard_2026_09', label: set.label, as_of: set.as_of, source_url: set.source_url, source_note: set.source_note });
      // The federal tax engine, the default, with its tables and sources.
      expect(answer.assumptions.tax).toEqual({ mode: 'federal', as_of: RETIREMENT_TAX_AS_OF, table_years: [2026, 2027], sources: [...RETIREMENT_TAX_SOURCES], not_modelled: RETIREMENT_TAX_NOT_MODELLED });
      // Alex works to 62 on 120,000 a year: federal and payroll tax while working; required distributions from 75 (born 1975).
      const working = projection.years[1]!;
      expect(working.tax.federal_ordinary_cents).toBeGreaterThan(0);
      expect(working.tax.payroll_cents).toBeGreaterThan(0);
      const rmdYears = projection.years.filter((y) => y.tax.rmd_cents > 0).map((y) => y.year);
      if (rmdYears.length > 0) expect(rmdYears[0]).toBeGreaterThanOrEqual(1975 + 75);
    });

    it('answers every figure of every year with detail=years, and refuses another detail', async () => {
      const res = await get(`/api/retirement/plans/${planUuid}/projection?detail=years`).expect(200);
      const { model } = await modelOf(planUuid);
      const projection = projectRetirement(model);
      const first = (res.body as RetirementProjectionAnswer).years[0] as RetirementProjectionYearDetail;
      const y = projection.years[0]!;
      expect(res.body.detail).toBe('years');
      expect(first.balances.traditional).toBe(amount(y.balances.traditional));
      expect(first.balances.taxable).toBe(amount(y.balances.taxable));
      expect(first.withdrawals.roth).toBe(amount(y.withdrawals.roth));
      expect(first.income).toEqual({
        salary: amount(y.income.salary_cents),
        social_security: amount(y.income.social_security_cents),
        pension_annuity: amount(y.income.pension_annuity_cents),
        other: amount(y.income.other_cents),
        total: amount(y.income.total_cents),
      });
      expect(first.spending).toEqual({ essential: amount(y.spending.essential_cents), optional: amount(y.spending.optional_cents), total: amount(y.spending.total_cents) });
      expect(first.tax).toEqual({
        mode: 'federal',
        federal_ordinary: amount(y.tax.federal_ordinary_cents),
        capital_gains: amount(y.tax.capital_gains_cents),
        niit: amount(y.tax.niit_cents),
        state: amount(y.tax.state_cents),
        payroll: amount(y.tax.payroll_cents),
        total: amount(y.tax.total_cents),
        taxable_social_security: amount(y.tax.taxable_social_security_cents),
        rmd: amount(y.tax.rmd_cents),
        agi: amount(y.tax.agi_cents),
        taxable_income: amount(y.tax.taxable_income_cents),
        capital_gains_income: amount(y.tax.capital_gains_income_cents),
        marginal_rate_percent: y.tax.marginal_rate_percent,
        returns: 1,
      });
      expect(first.tax.total).toBe(first.taxes);
      expect(first.social_security_by_person).toEqual(
        y.social_security_by_person.map((p) => ({ person_uuid: p.person_uuid, own: amount(p.own_cents), spousal: amount(p.spousal_cents), survivor: amount(p.survivor_cents), children: amount(p.children_cents), withheld: amount(p.withheld_cents), total: amount(p.total_cents) })),
      );

      const bad = await get(`/api/retirement/plans/${planUuid}/projection?detail=everything`);
      expect(bad.status).toBe(400);
    });

    it('adds the market simulation with simulate=true, in dollars, the engine’s figures for the seed', async () => {
      const plain = (await get(`/api/retirement/plans/${planUuid}/projection`).expect(200)).body as RetirementProjectionAnswer;
      expect(plain.simulation).toBeNull();
      const res = await get(`/api/retirement/plans/${planUuid}/projection?simulate=true&paths=200&seed=77`).expect(200);
      const sim = (res.body as RetirementProjectionAnswer).simulation;
      const { model } = await modelOf(planUuid);
      const run = simulateRetirement(model, { paths: 200, seed: 77 });
      expect(sim).toMatchObject({
        paths: 200,
        paths_capped: false,
        seed: 77,
        target_success_percent: 85,
        success_rate: run.success_rate,
        shortfall_chance: run.shortfall_chance,
        method: SIMULATION_METHOD_TEXT,
        depletion: { ...run.depletion, name: 'Alex' },
        ending_balance: { p10: amount(run.ending_balance.p10_cents), p50: amount(run.ending_balance.p50_cents), p90: amount(run.ending_balance.p90_cents) },
      });
      expect(sim?.spending_supported.monthly_spending).toBe(amount(run.confidence_spending?.monthly_spending_cents ?? -1));
      expect(sim?.bands).toHaveLength(run.bands.length);
      expect(sim?.bands[0]).toEqual({
        year: run.bands[0]?.year,
        p10: amount(run.bands[0]?.p10_cents ?? 0),
        p25: amount(run.bands[0]?.p25_cents ?? 0),
        p50: amount(run.bands[0]?.p50_cents ?? 0),
        p75: amount(run.bands[0]?.p75_cents ?? 0),
        p90: amount(run.bands[0]?.p90_cents ?? 0),
      });
      expect(sim?.assumptions).toMatchObject({ volatility_percent: RETIREMENT_RETURN_RISK.volatility_percent, correlation: RETIREMENT_RETURN_RISK.correlation, as_of: RETIREMENT_RETURN_RISK.as_of });
      expect(sim?.assumptions.sources.length).toBeGreaterThan(0);
      // The shortfall's size and timing, and the noise note.
      expect(sim?.shortfall).toEqual({
        median_total: run.shortfall.median_total_cents === null ? null : amount(run.shortfall.median_total_cents),
        median_first_year: run.shortfall.median_first_year,
        median_first_person_uuid: run.shortfall.median_first_person_uuid,
        median_first_name: run.shortfall.median_first_person_uuid === null ? null : 'Alex',
        median_first_age: run.shortfall.median_first_age,
        before_age_chance: run.shortfall.before_age_chance,
        early_age: 85,
      });
      expect(sim?.noise_points).toBe(2);
      // The headline's confidence on the same seed.
      expect((res.body as RetirementProjectionAnswer).confidence).toEqual(retirementConfidence(model, { seed: 77, work_budget: CONFIDENCE_WORK_BUDGET / 2 }));
    });

    it('leads with the earliest retirement at the target confidence, with the steady-returns answer, the scope and what was assumed', async () => {
      const answer = (await get(`/api/retirement/plans/${planUuid}/projection`).expect(200)).body as RetirementProjectionAnswer;
      const { model } = await modelOf(planUuid);
      expect(answer.confidence).toEqual(retirementConfidence(model));
      expect(answer.confidence.target_success_percent).toBe(85);
      expect(answer.confidence.steady.earliest.map((e) => e.age_months)).toEqual(answer.earliest_retirement.map((e) => e.age_months));
      expect(answer.scope).toBe(SCOPE_TEXT);
      expect(answer.scope).toMatch(/^Not financial, tax or legal advice/);
      expect(answer.amounts_in).toBe('today');
      expect(answer.assumed.map((a) => a.key)).toEqual(expect.arrayContaining(['state_tax', 'ss_cut', 'return_horizon']));
      expect(answer.assumptions.healthcare).toMatchObject({ medicare_monthly: '435.89', aca_age_40_monthly: '625.00' });
    });

    it('caps the plan’s paths at the route’s limit, and refuses paths and a seed out of range', async () => {
      await put(`/api/retirement/plans/${scenarioUuid}`, { settings: { simulation: { paths: 5000 } } }).expect(200);
      const capped = (await get(`/api/retirement/plans/${scenarioUuid}/projection?simulate=true`).expect(200)).body as RetirementProjectionAnswer;
      expect(capped.simulation).toMatchObject({ paths: RETIREMENT_ROUTE_SIMULATION_MAX_PATHS, paths_capped: true, seed: 20_261_116 });
      await put(`/api/retirement/plans/${scenarioUuid}`, { settings: {} }).expect(200);
      for (const query of ['paths=99', 'paths=2001', 'seed=0', 'seed=2147483648', 'simulate=yes']) {
        expect((await get(`/api/retirement/plans/${planUuid}/projection?simulate=true&${query}`)).status, query).toBe(400);
      }
      await put(`/api/retirement/plans/${planUuid}`, { settings: { simulation: { paths: 50 } } }).expect(400);
    });

    it('taxes a scenario at the flat rates when it chooses the flat mode, and adds a state tax in the federal one', async () => {
      const flat = await post('/api/retirement/plans', { name: 'Flat taxes', parent_plan_uuid: planUuid });
      await put(`/api/retirement/plans/${flat.body.uuid}`, { settings: { tax_mode: 'flat' } }).expect(200);
      const answer = (await get(`/api/retirement/plans/${flat.body.uuid}/projection?detail=years`).expect(200)).body as RetirementProjectionAnswer;
      expect(answer.assumptions.tax.mode).toBe('flat');
      const year = answer.years[1] as RetirementProjectionYearDetail;
      expect(year.tax_mode).toBe('flat');
      expect(year.marginal_rate_percent).toBeNull();
      expect(year.tax).toMatchObject({ mode: 'flat', federal_ordinary: '0.00', rmd: '0.00', total: year.taxes });

      const state = await post('/api/retirement/plans', { name: 'Moves to a taxing state', parent_plan_uuid: planUuid });
      await put(`/api/retirement/plans/${state.body.uuid}`, { settings: { state_tax_percent: 5 } }).expect(200);
      const taxed = ((await get(`/api/retirement/plans/${state.body.uuid}/projection?detail=years`).expect(200)).body as RetirementProjectionAnswer).years[1] as RetirementProjectionYearDetail;
      expect(Number(taxed.tax.state)).toBeCloseTo(Number(taxed.tax.taxable_income) * 0.05, 1);
      expect(Number(taxed.tax.state)).toBeGreaterThan(0);
      // A state rate out of range is refused.
      await put(`/api/retirement/plans/${state.body.uuid}`, { settings: { state_tax_percent: 25 } }).expect(400);
      await request(app).delete(`/api/retirement/scenarios/${flat.body.uuid}`).expect(200);
      await request(app).delete(`/api/retirement/scenarios/${state.body.uuid}`).expect(200);
    });

    it('runs a scenario merged over the base, its settings included', async () => {
      await put(`/api/retirement/plans/${scenarioUuid}`, { settings: { return_set: 'custom', custom_returns: { stock_percent: 6 } } }).expect(200);
      const answer = (await get(`/api/retirement/plans/${scenarioUuid}/projection`).expect(200)).body as RetirementProjectionAnswer;
      const { model } = await modelOf(scenarioUuid);
      expect(answer.plan).toMatchObject({ uuid: scenarioUuid, is_scenario: true, base_plan_uuid: planUuid });
      expect(answer.summary.ending_balance).toBe(amount(projectRetirement(model).summary.ending_balance_cents));
      expect(answer.earliest_retirement[0]).toMatchObject({ planned_age_months: 804 });
      expect(answer.assumptions.return_set).toEqual({ id: 'custom', label: 'Custom', as_of: null, source_url: null, source_note: null });
      expect(answer.assumptions.returns).toEqual({ stock_percent: 6, bond_percent: 4.3, cash_percent: 3.0 });
    });

    it('answers each person’s spousal and survivor benefits, and a scenario’s early death', async () => {
      const spouse = await one(`INSERT INTO household_people (name, birth_date, relationship) VALUES ('Blake', '1975-03-10', 'spouse') RETURNING id, uuid`);
      await put(`/api/retirement/plans/${planUuid}/people/${spouse.uuid}`, { retirement_age_months: null, ss_benefit_at_fra: '1000.00', ss_claim_age_months: 67 * 12, planning_age_years: 92 }).expect(200);
      const early = (await post('/api/retirement/plans', { name: 'Alex dies at 75', parent_plan_uuid: planUuid }).expect(201)).body.uuid as string;
      const death = await put(`/api/retirement/plans/${early}/people/${self.uuid}`, { death_age_years: 75 });
      expect(death.status, JSON.stringify(death.body)).toBe(200);
      expect(death.body).toMatchObject({ death_age_years: 75, overridden_fields: ['death_age_years'] });

      // Both born 1975 (full retirement age 67), both dying in 2067: Blake's own $1,000, and half of
      // Alex's $2,500 less it, a $250 top-up, from both claims (April 2042); no survivor benefit.
      const base = (await get(`/api/retirement/plans/${planUuid}/projection`).expect(200)).body as RetirementProjectionAnswer;
      expect(base.people.find((p) => p.person_uuid === spouse.uuid)).toMatchObject({
        spouse_eligibility: 'spouse',
        ss_monthly_benefit: '1000.00',
        ss_spousal: { start_age_months: 804, start_year: 2042, monthly_benefit: '250.00' },
        ss_survivor: null,
        death_age_years: 92,
        death_year: 2067,
      });
      expect(base.people.find((p) => p.person_uuid === self.uuid)).toMatchObject({ spouse_eligibility: 'spouse', ss_spousal: null, ss_survivor: null, death_year: 2067 });

      // Alex dies at the end of 2050: Blake takes Alex's $2,500 from 2051, $1,500 over their own.
      const res = await get(`/api/retirement/plans/${early}/projection?detail=years`).expect(200);
      const answer = res.body as RetirementProjectionAnswer;
      expect(answer.people.find((p) => p.person_uuid === spouse.uuid)).toMatchObject({
        ss_survivor: { start_year: 2051, monthly_benefit: '2500.00', top_up: '1500.00' },
      });
      expect(answer.people.find((p) => p.person_uuid === self.uuid)).toMatchObject({ death_age_years: 75, death_year: 2050 });
      const years = answer.years as RetirementProjectionYearDetail[];
      const y2050 = years.find((y) => y.year === 2050)!;
      const y2051 = years.find((y) => y.year === 2051)!;
      expect(y2050).toMatchObject({ filing_status: 'married', survivor_household: false });
      expect(y2051).toMatchObject({ filing_status: 'single', survivor_household: true });
      expect(y2051.alive).toEqual([
        { person_uuid: self.uuid, alive: false },
        { person_uuid: spouse.uuid, alive: true },
      ]);
      // After the plan's 22% cut from 2033: $1,500 × 12 × 0.78.
      expect(y2051.social_security_by_person.find((p) => p.person_uuid === spouse.uuid)).toMatchObject({ own: '9360.00', spousal: '0.00', survivor: '14040.00' });
      // Spending drops to 75%: the household's, not the healthcare the plan buys each person (Blake's goes on, Alex's stops).
      expect(Number(y2051.spending.total) - Number(y2051.healthcare)).toBeCloseTo((Number(y2050.spending.total) - Number(y2050.healthcare)) * 0.75, 0);
      // The horizon still runs to Blake's planning age.
      expect(answer.summary.final_year).toBe(2067);
      const { model } = await modelOf(early);
      expect(answer.summary.ending_balance).toBe(amount(projectRetirement(model).summary.ending_balance_cents));

      // A death age already passed (Alex is 51): a warning naming them, in the projection and the model.
      const passed = (await post('/api/retirement/plans', { name: 'Alex died at 40', parent_plan_uuid: planUuid }).expect(201)).body.uuid as string;
      await put(`/api/retirement/plans/${passed}/people/${self.uuid}`, { death_age_years: 40 }).expect(200);
      const warned = (await get(`/api/retirement/plans/${passed}/projection`).expect(200)).body as RetirementProjectionAnswer;
      expect(warned.warnings.filter((w) => w.code === 'DEATH_AGE_PASSED')).toEqual([
        expect.objectContaining({ code: 'DEATH_AGE_PASSED', person_uuid: self.uuid, account_uuid: null, message: expect.stringContaining('Alex’s death age, 40') }),
      ]);
      expect((await modelOf(passed)).warnings.map((w) => w.code)).toContain('DEATH_AGE_PASSED');
    });

    it('is not found for another ledger’s plan', async () => {
      const theirs = await one(`INSERT INTO retirement_plans (name) VALUES ('Theirs') RETURNING id, uuid`, [], other);
      await get(`/api/retirement/plans/${theirs.uuid}/projection`).expect(404);
    });
  });

  describe('PUT /api/accounts/:uuid/retirement', () => {
    const facts = (uuid: string, body: object) => put(`/api/accounts/${uuid}/retirement`, body);

    it('sets a mixed account’s treatment, owner and split, and changes only what is sent', async () => {
      const res = await facts(workplace.uuid, {
        tax_treatment: 'mixed', owner_person_id: self.id, tax_split: { traditional: 70, roth: 30 }, tax_split_as_of: '2026-09-30',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({
        uuid: workplace.uuid, name: 'Workplace 401k', tax_treatment: 'mixed', owner_person_id: self.id, tax_split: { traditional: 70, roth: 30 }, tax_split_as_of: '2026-09-30',
      });
      // The split alone; the rest stays.
      const split = await facts(workplace.uuid, { tax_split: { traditional: 60, roth: 40 } });
      expect(split.status, JSON.stringify(split.body)).toBe(200);
      const after = await get(`/api/accounts/${workplace.uuid}`).expect(200);
      expect(after.body).toMatchObject({ name: 'Workplace 401k', tax_treatment: 'mixed', owner_person_id: self.id, tax_split: { traditional: 60, roth: 40 }, tax_split_as_of: '2026-09-30' });
      // The model reads it.
      const model = (await get(`/api/retirement/plans/${planUuid}/model`).expect(200)).body as RetirementModelAnswer;
      expect(model.model.accounts.find((a) => a.uuid === workplace.uuid)).toMatchObject({ tax_treatment: 'mixed', tax_split: { traditional: 0.6, roth: 0.4 }, owner_person_uuid: self.uuid });
    });

    it('has the whole-account PUT’s rules: a mixed account has a split, no other has one', async () => {
      const away = await facts(workplace.uuid, { tax_treatment: 'roth' });
      expect(away.status).toBe(400);
      expect(away.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'tax_split' });
      const splitOnTaxable = await facts(brokerage.uuid, { tax_treatment: 'taxable', tax_split: { traditional: 50, roth: 50 } });
      expect(splitOnTaxable.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'tax_split' });
      const mixedNoSplit = await facts(brokerage.uuid, { tax_treatment: 'mixed' });
      expect(mixedNoSplit.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'tax_split' });
      // A split that doesn't add up, or of one part, or an unknown treatment.
      expect((await facts(workplace.uuid, { tax_split: { traditional: 60, roth: 30 } })).status).toBe(400);
      expect((await facts(workplace.uuid, { tax_split: { traditional: 100 } })).status).toBe(400);
      expect((await facts(workplace.uuid, { tax_treatment: 'bitcoin' })).status).toBe(400);
      // A field of a plan's account settings is not one of the account's: refused, not dropped.
      const unknown = await facts(workplace.uuid, { included: false });
      expect(unknown.status).toBe(400);
      expect((await get(`/api/accounts/${workplace.uuid}`).expect(200)).body).toMatchObject({ tax_treatment: 'mixed', tax_split: { traditional: 60, roth: 40 } });

      // Off mixed with the split cleared, then unset.
      const moved = await facts(workplace.uuid, { tax_treatment: 'traditional', tax_split: null, tax_split_as_of: null });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      expect(moved.body).toMatchObject({ tax_treatment: 'traditional', tax_split: null, tax_split_as_of: null, owner_person_id: self.id });
      const unset = await facts(workplace.uuid, { tax_treatment: null, owner_person_id: null });
      expect(unset.body).toMatchObject({ tax_treatment: null, owner_person_id: null });
    });

    it('refuses another ledger’s person and account', async () => {
      const theirs = await one(`INSERT INTO household_people (name, birth_date, relationship) VALUES ('Theirs', '1970-01-01', 'self') RETURNING id, uuid`, [], other);
      const foreign = await facts(brokerage.uuid, { owner_person_id: theirs.id });
      expect(foreign.status).toBe(400);
      expect(foreign.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'owner_person_id' });
      const theirAccount = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Theirs', 'checking', 'cash', 'Asset') RETURNING id, uuid`, [], other);
      await facts(theirAccount.uuid, { tax_treatment: 'cash' }).expect(404);
      const untouched = await other.pool.query('SELECT tax_treatment FROM accounts WHERE id = $1', [theirAccount.id]);
      expect(untouched.rows[0].tax_treatment).toBeNull();
    });
  });

  describe('personal access tokens', () => {
    const PLAN = '019a3b2c-1d2e-7f00-8a00-000000000001';
    it('lets a read token read a plan and its projection, and refuses it every retirement write', () => {
      for (const path of ['/api/retirement/plans', `/api/retirement/plans/${PLAN}/projection?detail=years`, `/api/retirement/plans/${PLAN}/model`, '/api/household-people']) {
        expect(tokenRefusal('GET', path, 'read'), path).toBeNull();
      }
      const writes: Array<[string, string]> = [
        ['PUT', `/api/accounts/${PLAN}/retirement`],
        ['POST', '/api/retirement/plans'],
        ['PUT', `/api/retirement/plans/${PLAN}/people/${PLAN}`],
        ['DELETE', `/api/retirement/plans/${PLAN}/cash-flows/${PLAN}`],
        ['POST', '/api/household-people'],
      ];
      for (const [method, path] of writes) {
        expect(tokenRefusal(method, path, 'read')?.code, `${method} ${path}`).toBe('TOKEN_READ_ONLY');
        expect(tokenRefusal(method, path, 'read_write'), `${method} ${path}`).toBeNull();
      }
    });
  });
});
