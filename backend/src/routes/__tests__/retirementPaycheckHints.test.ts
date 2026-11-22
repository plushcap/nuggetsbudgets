import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { CONTRIBUTION_LIMIT_TABLES, contributionLimitsFor, type RetirementModelAnswer, type RetirementPaycheckHint } from '@nuggets/shared';
import { createEmployersRoutes, createPaycheckCategoriesRoutes, createPaychecksRoutes } from '../paychecks.js';
import { createHouseholdPeopleRoutes, createRetirementRoutes } from '../retirement.js';
import { rejectMalformedIds as ids } from '../../middleware/routeParams.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { addDays, addMonths, firstOfMonth } from '../../utils/calendarDate.js';

/**
 * The retirement model's paycheck hints (paycheck_hints, services/retirement/paycheckHints.ts),
 * from paychecks made through their routes: each job's run rate (how often it pays, its regular
 * pay a payday) and a year's pay now with bonuses and commissions once, this year's deferrals
 * against the limit for their age with the match, and the premiums now. A line counts by its
 * built-in type or its detail's built-in parent; the ledger's own earnings categories are regular
 * pay, and its other categories (and their details) mean nothing here. Another ledger's paychecks
 * aren't read. Made-up figures; the dates are relative to app_today(), so the figures are worked
 * out from the fixtures' own dates (fixed days are paycheckHints.db.test.ts's).
 */

type Ref = { id: number; uuid: string };
type Line = { type_key?: string; category_uuid?: string; amount: string; description?: string };

describe('the retirement model’s paycheck hints', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let today: string;
  let yearWindowStart: string;
  let yearStart: string;
  let year: number;
  let planUuid: string;
  let alex: Ref;
  let sam: Ref;
  let pat: Ref;
  let lee: Ref;
  let kid: Ref;
  const one = async (on: TestTenant, text: string, params: unknown[] = []) => (await on.pool.query(text, params)).rows[0] as Ref;
  const created = (res: request.Response) => {
    expect(res.status, JSON.stringify(res.body).slice(0, 500)).toBe(201);
    return res.body as { uuid: string };
  };
  const paycheck = async (person: Ref, employer: string, payDate: string, gross: string, net: string, lines: Line[], period: { period_start: string; period_end: string } | null = null) =>
    created(
      await request(app)
        .post('/api/paychecks')
        .send({ person_uuid: person.uuid, employer_uuid: employer, pay_date: payDate, gross_pay: gross, net_pay: net, lines, ...(period ?? {}) }),
    );
  const hints = async (): Promise<RetirementPaycheckHint[]> => {
    const res = await request(app).get(`/api/retirement/plans/${planUuid}/model`);
    expect(res.status, JSON.stringify(res.body).slice(0, 500)).toBe(200);
    return (res.body as RetirementModelAnswer).paycheck_hints;
  };
  const hintOf = (all: RetirementPaycheckHint[], person: Ref): RetirementPaycheckHint => {
    const hint = all.find((h) => h.person_uuid === person.uuid);
    if (!hint) throw new Error(`No paycheck hint for ${person.uuid}`);
    return hint;
  };
  const limitsOf = (birthYear: number) => contributionLimitsFor(year, year, 0, year - birthYear, false);
  /** The IRS table a year's limits are read from: its own, else the nearest. */
  const tableYear = () => {
    const years = CONTRIBUTION_LIMIT_TABLES.map((t) => t.year);
    return years.includes(year) ? year : year < Math.min(...years) ? Math.min(...years) : Math.max(...years);
  };
  const inWindow = (from: string) => (date: string) => date >= from && date <= today;

  // Alex: monthly, a year and a month of them, and a bonus on a day of its own; built-in lines, a detail under Dental, and a ledger's own type.
  let alexDates: string[];
  let alexBonus: string;
  // Sam: every two weeks from the first of the month two months back; details under built-in types, the ledger's own retirement type and a detail of it; one dated after today.
  let samDates: string[];
  let samFuture: string;
  let samCommission: string;

  beforeAll(async () => {
    tenant = await createTestTenant('Retirement paycheck hints');
    other = await createTestTenant('Retirement paycheck hints other');
    app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use(tenant.context());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as TenantRequest).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    });
    app.use('/api/paychecks', ids(createPaychecksRoutes()));
    app.use('/api/employers', ids(createEmployersRoutes()));
    app.use('/api/paycheck-categories', ids(createPaycheckCategoriesRoutes()));
    app.use('/api/household-people', ids(createHouseholdPeopleRoutes()));
    app.use('/api/retirement', ids(createRetirementRoutes()));
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));

    today = (await tenant.pool.query<{ today: string }>('SELECT app_today()::text AS today')).rows[0].today;
    year = Number(today.slice(0, 4));
    yearStart = `${today.slice(0, 4)}-01-01`;
    // The day after today, 12 months back.
    yearWindowStart = addMonths(addDays(today, 1), -12);

    alex = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship, sort_order) VALUES ('Alex', '1970-05-15', 'self', 0) RETURNING id, uuid`);
    sam = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship, sort_order) VALUES ('Sam', '1990-02-01', 'spouse', 1) RETURNING id, uuid`);
    pat = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship, sort_order) VALUES ('Pat', '1964-08-30', 'other', 2) RETURNING id, uuid`);
    lee = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship, sort_order) VALUES ('Lee', '1955-03-03', 'other', 3) RETURNING id, uuid`);
    kid = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship, sort_order) VALUES ('Kid', '2015-01-01', 'child', 4) RETURNING id, uuid`);
    planUuid = created(await request(app).post('/api/retirement/plans').send({ name: 'Our plan' })).uuid;

    const acme = created(await request(app).post('/api/employers').send({ name: 'Acme Corp' })).uuid;
    const beta = created(await request(app).post('/api/employers').send({ name: 'Beta LLC' })).uuid;
    const category = async (body: object) => created(await request(app).post('/api/paycheck-categories').send(body)).uuid;
    const deltaDental = await category({ name: 'Delta PPO', parent_type_key: 'dental' });
    const petInsurance = await category({ name: 'Pet insurance', line_group: 'health_benefits', tax_treatment: 'after_tax' });
    const baseSalary = await category({ name: 'Base salary', parent_type_key: 'regular_pay' });
    const planA = await category({ name: 'Plan A pre-tax', parent_type_key: 'traditional_401k' });
    const eyeMed = await category({ name: 'EyeMed', parent_type_key: 'vision' });
    const shiftPremium = await category({ name: 'Shift premium', line_group: 'earnings' });
    const q3Commission = await category({ name: 'Q3 commission', parent_type_key: 'commission' });
    const buyback = await category({ name: 'Pension buyback', line_group: 'retirement', tax_treatment: 'after_tax' });
    const tier2 = await category({ name: 'Tier 2', parent_uuid: buyback });

    // Alex: 5,000.00 gross a month; 400 traditional and 100 Roth deferrals, 200 medical, 30 dental
    // (a detail of Dental), 50 under the ledger's own Pet insurance; a 250 match. A 3,000.00 bonus
    // three days after the paycheck of six months ago, with no deductions but its tax.
    alexDates = Array.from({ length: 13 }, (_, k) => addMonths(today, -k));
    for (const date of alexDates) {
      await paycheck(alex, acme, date, '5000.00', '3620.00', [
        { type_key: 'regular_pay', amount: '5000.00', description: 'REGULAR' },
        { type_key: 'federal_income_tax', amount: '-600.00', description: 'FED WH' },
        { type_key: 'traditional_401k', amount: '-400.00', description: '401K' },
        { type_key: 'roth_401k', amount: '-100.00', description: 'ROTH 401K' },
        { type_key: 'medical', amount: '-200.00', description: 'MEDICAL' },
        { category_uuid: deltaDental, amount: '-30.00', description: 'DENTAL' },
        { category_uuid: petInsurance, amount: '-50.00', description: 'PET INS' },
        { type_key: 'employer_401k_match', amount: '250.00', description: 'ER MATCH' },
      ]);
    }
    alexBonus = addDays(addMonths(today, -6), 3);
    await paycheck(alex, acme, alexBonus, '3000.00', '2340.00', [
      { type_key: 'bonus', amount: '3000.00', description: 'BONUS' },
      { type_key: 'federal_income_tax', amount: '-660.00', description: 'FED WH' },
    ]);

    // Sam: 2,000.00 gross every two weeks, 1,900.00 under a detail of Regular pay and 100.00 under
    // the ledger's own Shift premium (both regular pay); 150 to a detail of Traditional 401(k) and
    // 20 Roth, 10 to a detail of Vision, 40 and 5 to the ledger's own retirement type and its
    // detail; a 75 match. A 400.00 commission (a detail of Commission) on a day of its own.
    const samStart = firstOfMonth(addMonths(today, -2));
    samDates = [];
    for (let day = samStart; day <= today; day = addDays(day, 14)) samDates.push(day);
    samFuture = addDays(today, 7);
    for (const date of [...samDates, samFuture]) {
      await paycheck(sam, beta, date, '2000.00', '1775.00', [
        { category_uuid: baseSalary, amount: '1900.00', description: 'SALARY' },
        { category_uuid: shiftPremium, amount: '100.00', description: 'SHIFT' },
        { category_uuid: planA, amount: '-150.00', description: 'PLAN A' },
        { type_key: 'roth_401k', amount: '-20.00', description: 'ROTH' },
        { category_uuid: eyeMed, amount: '-10.00', description: 'VISION' },
        { category_uuid: buyback, amount: '-40.00', description: 'BUYBACK' },
        { category_uuid: tier2, amount: '-5.00', description: 'BUYBACK T2' },
        { type_key: 'employer_401k_match', amount: '75.00', description: 'MATCH' },
      ]);
    }
    samCommission = addDays(samDates[0], 3);
    await paycheck(sam, beta, samCommission, '400.00', '400.00', [{ category_uuid: q3Commission, amount: '400.00', description: 'COMMISSION' }]);

    // Pat: one paycheck, today, for two weeks: their pay began this month. The two weeks to today,
    // or to yesterday when they would start on a 1st or a 16th (Feb 16–29 is half a month, 24 a year).
    const patPeriodEnd = [1, 16].includes(Number(addDays(today, -13).slice(8, 10))) ? addDays(today, -1) : today;
    await paycheck(
      pat,
      acme,
      today,
      '1000.00',
      '840.00',
      [
        { type_key: 'regular_pay', amount: '1000.00' },
        { type_key: 'traditional_401k', amount: '-100.00' },
        { type_key: 'medical', amount: '-60.00' },
      ],
      { period_start: addDays(patPeriodEnd, -13), period_end: patPeriodEnd },
    );

    // Lee: last paid two years ago.
    await paycheck(lee, beta, addMonths(today, -24), '800.00', '700.00', [
      { type_key: 'regular_pay', amount: '800.00' },
      { type_key: 'medical', amount: '-100.00' },
    ]);

    // Another ledger's paycheck (its own person and employer), today, with no pay period; in one statement so its totals check at COMMIT.
    const theirs = await one(other, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Theirs', '1975-01-01', 'self') RETURNING id, uuid`);
    const theirEmployer = await one(other, `INSERT INTO employers (name) VALUES ('Their employer') RETURNING id, uuid`);
    await other.pool.query(
      `WITH pc AS (
         INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay) VALUES ($1, $2, $3::date, 9000.00, 7000.00) RETURNING id
       )
       INSERT INTO paycheck_lines (paycheck_id, line_group, builtin_type, amount, position)
       SELECT pc.id, v.line_group, v.builtin_type, v.amount, v.position
         FROM pc, (VALUES ('earnings', 'regular_pay', 9000.00, 0), ('retirement', 'traditional_401k', -1500.00, 1), ('health_benefits', 'medical', -500.00, 2)) AS v(line_group, builtin_type, amount, position)`,
      [theirs.id, theirEmployer.id, today],
    );
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('has one hint for each person with paychecks, in the people’s order, and none for another ledger’s', async () => {
    const all = await hints();
    expect(all.map((h) => h.person_uuid)).toEqual([alex.uuid, sam.uuid, pat.uuid, lee.uuid]);
    expect(all.find((h) => h.person_uuid === kid.uuid)).toBeUndefined();
    // The other ledger's paycheck is there, in its own ledger.
    expect((await other.pool.query('SELECT count(*)::int AS n FROM paychecks')).rows[0]).toEqual({ n: 1 });
  });

  it('runs a monthly job at its pay a payday, with a bonus on a day of its own added once', async () => {
    const hint = hintOf(await hints(), alex);
    const paydays = alexDates.filter(inWindow(yearWindowStart)).length;
    expect(hint.last_pay_date).toBe(today);
    expect(hint.jobs).toEqual([
      {
        employer: { uuid: expect.any(String), name: 'Acme Corp' },
        last_pay_date: today,
        regular_paydays: paydays,
        paychecks_a_year: 12,
        current: true,
        regular_per_payday_cents: 500_000,
        regular_annual_cents: 6_000_000,
        irregular_cents: 300_000,
        // 200 medical and 30 dental (a detail of Dental) a payday; Pet insurance, the ledger's own, isn't a premium.
        premiums_monthly_cents: 23_000,
      },
    ]);
    expect(hint.earnings).toEqual({ window_start: yearWindowStart, window_end: today, annual_cents: 6_300_000, regular_annual_cents: 6_000_000, irregular_cents: 300_000, unavailable: null });
    expect(hint.premiums).toEqual({ monthly_cents: 23_000, monthly_by_type: { medical: 20_000, dental: 3_000, vision: 0 } });
  });

  it('runs a two-weekly job begun this autumn at 26 a year, the ledger’s own earnings category as pay, a commission once, and nothing dated after today', async () => {
    const all = await hints();
    const samHint = hintOf(all, sam);
    expect(samHint.last_pay_date).toBe(samDates[samDates.length - 1]);
    expect(samHint.last_pay_date < samFuture).toBe(true);
    expect(samHint.jobs).toEqual([
      {
        employer: { uuid: expect.any(String), name: 'Beta LLC' },
        last_pay_date: samDates[samDates.length - 1],
        regular_paydays: samDates.length,
        paychecks_a_year: 26,
        current: true,
        regular_per_payday_cents: 200_000,
        regular_annual_cents: 5_200_000,
        irregular_cents: 40_000,
        premiums_monthly_cents: 2_167,
      },
    ]);
    expect(samHint.earnings).toMatchObject({ annual_cents: 5_240_000, regular_annual_cents: 5_200_000, irregular_cents: 40_000, unavailable: null });
    // A detail of Vision, 10.00 every two weeks: 26 a year over 12 months.
    expect(samHint.premiums).toEqual({ monthly_cents: 2_167, monthly_by_type: { medical: 0, dental: 0, vision: 2_167 } });
    expect(samCommission > samDates[0]).toBe(true);
    // One paycheck, for two weeks: 26 a year, from its pay period.
    expect(hintOf(all, pat)).toMatchObject({
      jobs: [{ regular_paydays: 1, paychecks_a_year: 26, current: true, regular_annual_cents: 2_600_000 }],
      earnings: { annual_cents: 2_600_000, unavailable: null },
      premiums: { monthly_cents: 13_000, monthly_by_type: { medical: 13_000, dental: 0, vision: 0 } },
    });
  });

  it('adds up this year’s deferrals (the Roth part apart) and the match, by built-in type or a detail’s, against the limit for the person’s age', async () => {
    const all = await hints();
    const alexThisYear = alexDates.filter(inWindow(yearStart)).length;
    expect(hintOf(all, alex).deferrals).toEqual({
      year,
      total_cents: alexThisYear * 50_000,
      roth_cents: alexThisYear * 10_000,
      limit_cents: limitsOf(1970).deferral_cents,
      catch_up_cents: limitsOf(1970).catch_up_cents,
      limit_year: tableYear(),
      employer_match_cents: alexThisYear * 25_000,
    });
    // Over 50 at the year's end: a catch-up. Sam isn't.
    expect(hintOf(all, alex).deferrals?.catch_up_cents).toBeGreaterThan(0);
    // The ledger's own retirement type and its detail (45.00 a paycheck) aren't deferrals.
    const samThisYear = samDates.filter(inWindow(yearStart)).length;
    const samPaidThisYear = samThisYear > 0 || samCommission >= yearStart;
    if (!samPaidThisYear) expect(hintOf(all, sam).deferrals).toBeNull();
    else
      expect(hintOf(all, sam).deferrals).toMatchObject({
        total_cents: samThisYear * 17_000,
        roth_cents: samThisYear * 2_000,
        limit_cents: limitsOf(1990).deferral_cents,
        catch_up_cents: 0,
        employer_match_cents: samThisYear * 7_500,
      });
    expect(hintOf(all, pat).deferrals).toMatchObject({ total_cents: 10_000, roth_cents: 0, limit_cents: limitsOf(1964).deferral_cents, employer_match_cents: 0 });
  });

  it('says nothing current of someone last paid long ago: their last pay date, and why there is no year of pay', async () => {
    expect(hintOf(await hints(), lee)).toEqual({
      person_uuid: lee.uuid,
      last_pay_date: addMonths(today, -24),
      jobs: [],
      earnings: { window_start: yearWindowStart, window_end: today, annual_cents: null, regular_annual_cents: 0, irregular_cents: 0, unavailable: 'not_paid_recently' },
      deferrals: null,
      premiums: null,
    });
  });

  it('reads another ledger’s paychecks only in that ledger’s own model', async () => {
    const otherApp = express();
    otherApp.use(express.json());
    otherApp.use(other.context());
    otherApp.use((req: Request, _res: Response, next: NextFunction) => {
      (req as TenantRequest).tenant = { id: other.tenantId, isAdmin: true };
      next();
    });
    otherApp.use('/api/retirement', ids(createRetirementRoutes()));
    otherApp.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    const plan = created(await request(otherApp).post('/api/retirement/plans').send({ name: 'Their plan' }));
    const res = await request(otherApp).get(`/api/retirement/plans/${plan.uuid}/model`).expect(200);
    const theirs = (res.body as RetirementModelAnswer).paycheck_hints;
    expect(theirs).toHaveLength(1);
    expect(theirs[0].person_uuid).not.toBe(alex.uuid);
    // One paycheck, no pay period: how often it pays isn't known yet, so no year of pay, and no premiums now.
    expect(theirs[0]).toMatchObject({
      jobs: [{ employer: { name: 'Their employer' }, regular_paydays: 1, paychecks_a_year: null, current: true, regular_per_payday_cents: 900_000, regular_annual_cents: null }],
      earnings: { annual_cents: null, unavailable: 'one_paycheck' },
      deferrals: { total_cents: 150_000 },
      premiums: null,
    });
  });
});
