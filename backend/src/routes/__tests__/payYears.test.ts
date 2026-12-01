import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { promises as fsp } from 'fs';
import {
  answerProblem,
  attachmentUploadResponseSchema,
  employerResponseSchema,
  paycheckBulkResponseSchema,
  paycheckCategoryNodeSchema,
  paycheckBulkCreateSchema,
  paycheckCreateSchema,
  paycheckResponseSchema,
  payYearListResponseSchema,
  payYearStatementSchema,
  payYearSummarySchema,
  w2ResponseSchema,
  type PayYearSummary,
} from '@nuggets/shared';
import { z } from 'zod';
import { createPayYearRoutes } from '../payYears.js';
import { createEmployersRoutes, createPaycheckCategoriesRoutes, createPaychecksRoutes } from '../paychecks.js';
import { createW2Routes } from '../w2s.js';
import { createHouseholdPeopleRoutes } from '../retirement.js';
import { rejectMalformedIds as ids } from '../../middleware/routeParams.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, paycheckCategoryIds, type TestTenant } from '../../test/testTenant.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { UPLOAD_DIR } from '../../services/attachments/AttachmentService.js';
import { sql } from 'kysely';
import { getDb, withTenant } from '../../db/withTenant.js';
import { createPaycheck, createPaychecks } from '../../services/paychecks/paychecks.js';
import { closePayYear } from '../../services/payYears/payYears.js';
import { assertPayYearsOpen, lockPayYear } from '../../services/payYears/locks.js';

/**
 * Pay years through their routes (services/payYears): a person's year of pay from their W-2s
 * (box 5) and, where an employer has none, their paystubs' gross pay; each employer's W-2s
 * compared with its stubs box by box (box 3's cap, the broad tax totals, an employer with no W-2
 * or no stubs); the checks (a missing W-2, the Social Security statement, each box that differs);
 * closing an ended year (any member), its saved summary and what differs since a category
 * changed; the locks a close puts on the year's paychecks and W-2s (every write refused 409
 * PAY_YEAR_CLOSED, deposits and documents still allowed), with a write and a close racing on two
 * connections; reopening (ledger admins); another ledger's person refused; the list. Made-up figures.
 */

type Ref = { id: number; uuid: string };

/** The answer as `schema` reads it, with nothing it would drop: the answers are the contract's exactly. */
function parsed<T extends z.ZodType>(schema: T, res: request.Response): z.infer<T> {
  expect(answerProblem(schema, res.body), JSON.stringify(res.body).slice(0, 500)).toBeNull();
  return schema.parse(res.body);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// Every file this sends is named with this run's mark: other files' tests upload at the same time.
const MARK = `payyear${process.pid}${Date.now().toString(36)}`;

describe('pay year routes', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let alex: Ref;
  let sam: Ref;
  let othersPerson: Ref;
  const employers = {} as Record<'acme' | 'side' | 'temp' | 'old', string>;
  let defaults: Map<string, { id: number; uuid: string; effect: string }>;
  let incomeAny: string;
  let payrollAny: string;
  /** Alex's first 2024 paycheck from Acme, and Acme's two 2024 W-2s. */
  let acmeJanuary: string;
  let acmeW2: string;
  let acmeW2Second: string;
  let samsJune: string;
  let deposit: Ref;
  const written: string[] = [];
  const one = async (on: TestTenant, text: string, params: unknown[] = []) => (await on.pool.query(text, params)).rows[0] as Ref;

  const asMember = (req: request.Test) => req.set('x-test-role', 'member');
  const cat = (key: string): string => {
    const found = defaults.get(key);
    if (!found) throw new Error(`No default ${key}`);
    return found.uuid;
  };
  const line = (category_uuid: string, amount: string, description = '') => ({ category_uuid, amount, description });

  /** Acme's monthly stub for Alex: 100,000 pay; every tax and deduction of a kind; what Acme pays on top. */
  const acmeStub = (pay_date: string, overrides: Record<string, unknown> = {}) => ({
    person_uuid: alex.uuid,
    employer_uuid: employers.acme,
    pay_date,
    gross_pay: '100000.00',
    net_pay: '56150.00',
    line_items: [
      line(cat('regular_pay'), '100000.00', 'SALARY'),
      line(cat('federal_income_tax'), '-15000.00', 'FED WH'),
      line(cat('social_security'), '-6200.00', 'OASDI'),
      line(cat('medicare'), '-1450.00', 'MEDICARE'),
      line(cat('state_income_tax'), '-4000.00', 'CA WH'),
      line(cat('local_income_tax'), '-500.00', 'SF WH'),
      line(cat('pretax_retirement_deferral'), '-10000.00', '401K'),
      line(cat('roth_retirement_deferral'), '-2000.00', 'ROTH 401K'),
      line(cat('hsa'), '-1000.00', 'HSA'),
      line(cat('dependent_care_fsa'), '-2500.00', 'DCAP'),
      line(cat('medical'), '-1200.00', 'MEDICAL'),
      line(cat('employer_hsa'), '500.00', 'ER HSA'),
      line(cat('employer_retirement_match'), '3000.00', 'ER MATCH'),
    ],
    ...overrides,
  });
  /** Side Gig's stub: its taxes filed under the broad income tax and payroll tax, and some federal. */
  const sideStub = () => ({
    person_uuid: alex.uuid,
    employer_uuid: employers.side,
    pay_date: '2024-03-01',
    gross_pay: '5000.00',
    net_pay: '3617.50',
    line_items: [
      line(cat('regular_pay'), '5000.00', 'GIG PAY'),
      line(cat('federal_income_tax'), '-400.00', 'FIT'),
      line(incomeAny, '-600.00', 'INCOME TAX'),
      line(payrollAny, '-382.50', 'FICA'),
    ],
  });
  /** A small stub: `person`'s from `employer`. */
  const smallStub = (person: string, employer: string, pay_date: string) => ({
    person_uuid: person,
    employer_uuid: employer,
    pay_date,
    gross_pay: '1200.00',
    net_pay: '1100.00',
    line_items: [line(cat('regular_pay'), '1200.00', 'PAY'), line(cat('federal_income_tax'), '-100.00', 'FIT')],
  });
  /** A W-2 with only the boxes given (the others 0). */
  const w2Form = (person: string, employer: string, tax_year: number, fields: Record<string, unknown>) => ({ person_uuid: person, employer_uuid: employer, tax_year, ...fields });
  const acmeW2Form = (overrides: Record<string, unknown> = {}) =>
    w2Form(alex.uuid, employers.acme, 2024, {
      wages: '170600.00',
      federal_income_tax: '31000.00',
      social_security_wages: '168600.00',
      social_security_tax: '12400.00',
      medicare_wages: '190600.00',
      medicare_tax: '2900.00',
      dependent_care_benefits: '5000.00',
      lines: [
        { box: 'box_12', code: 'D', amount: '20000.00' },
        { box: 'box_12', code: 'W', amount: '3000.00' },
        { box: 'box_12', code: 'DD', amount: '2400.00' },
        { box: 'state_local', state: 'CA', state_wages: '170600.00', state_income_tax: '8000.00' },
        { box: 'state_local', locality: 'SF', local_wages: '170600.00', local_income_tax: '1000.00' },
      ],
      ...overrides,
    });

  const createPaycheckOk = async (body: object): Promise<string> => {
    const res = await request(app).post('/api/paychecks').send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return parsed(paycheckResponseSchema, res).uuid;
  };
  const createW2 = async (body: object): Promise<string> => {
    const res = await request(app).post('/api/w2s').send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return parsed(w2ResponseSchema, res).uuid;
  };
  const getYear = async (person: string, year: number): Promise<PayYearSummary> => parsed(payYearSummarySchema, await request(app).get(`/api/pay-years/${person}/${year}`).expect(200));
  const close = (person: string, year: number) => asMember(request(app).post(`/api/pay-years/${person}/${year}/close`));
  const reopen = (person: string, year: number) => request(app).post(`/api/pay-years/${person}/${year}/reopen`);
  /** An employer's rows, by key, as [w2_amount, stub_amount, difference]. */
  const rowsOf = (summary: PayYearSummary, employer: string) =>
    Object.fromEntries(
      (summary.employers.find((e) => e.employer.uuid === employer)?.rows ?? []).map((row) => [row.key, [row.w2_amount, row.stub_amount, row.difference]]),
    );
  /** What a write to a closed year answers. */
  const closedAnswer = (person: string, year: number) => ({ code: 'PAY_YEAR_CLOSED', person_uuid: person, tax_year: year });

  beforeAll(async () => {
    tenant = await createTestTenant('pay year routes');
    other = await createTestTenant('pay year routes other');
    defaults = await paycheckCategoryIds(tenant.pool);
    app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use(tenant.context());
    // What requireTenantMember sets: a ledger admin unless the request says it is a member's.
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as TenantRequest).tenant = { id: tenant.tenantId, isAdmin: req.get('x-test-role') !== 'member' };
      next();
    });
    app.use('/api/pay-years', ids(createPayYearRoutes()));
    app.use('/api/paychecks', ids(createPaychecksRoutes()));
    app.use('/api/employers', ids(createEmployersRoutes()));
    app.use('/api/paycheck-categories', ids(createPaycheckCategoriesRoutes()));
    app.use('/api/w2s', ids(createW2Routes()));
    app.use('/api/household-people', ids(createHouseholdPeopleRoutes()));
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));

    alex = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Alex', '1985-04-01', 'self') RETURNING id, uuid`);
    sam = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Sam', '1987-09-12', 'spouse') RETURNING id, uuid`);
    for (const [key, name] of [['acme', 'Acme Corp'], ['side', 'Side Gig LLC'], ['temp', 'Temp Agency'], ['old', 'Old Job']] as const) {
      employers[key] = parsed(employerResponseSchema, await request(app).post('/api/employers').send({ name }).expect(201)).uuid;
    }
    const category = async (name: string, counts_as: string) =>
      parsed(paycheckCategoryNodeSchema, await request(app).post('/api/paycheck-categories').send({ name, group_uuid: cat('taxes'), counts_as }).expect(201)).uuid;
    incomeAny = await category('Income tax (any)', 'income_tax');
    payrollAny = await category('Payroll tax (any)', 'payroll_tax');
    const checking = await one(tenant, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    deposit = await one(tenant, `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 56150.00, '2024-01-12', 'income', 'ACME PAYROLL') RETURNING id, uuid`, [checking.id]);

    // Alex's 2024: Acme (stubs and two W-2s), Side Gig (a stub and a W-2), Temp Agency (a stub,
    // no W-2), Old Job (a W-2, no stubs); and their Social Security statement.
    acmeJanuary = await createPaycheckOk(acmeStub('2024-01-12'));
    await createPaycheckOk(acmeStub('2024-07-12'));
    await createPaycheckOk(sideStub());
    await createPaycheckOk(smallStub(alex.uuid, employers.temp, '2024-05-01'));
    acmeW2 = await createW2(acmeW2Form());
    // A second W-2 from Acme, for the box 12 code that didn't fit.
    acmeW2Second = await createW2(w2Form(alex.uuid, employers.acme, 2024, { sequence: 2, lines: [{ box: 'box_12', code: 'AA', amount: '4000.00' }] }));
    await createW2(w2Form(alex.uuid, employers.side, 2024, {
      wages: '5000.00', federal_income_tax: '1000.00', social_security_wages: '5000.00', social_security_tax: '310.00', medicare_wages: '5000.00', medicare_tax: '72.50',
    }));
    await createW2(w2Form(alex.uuid, employers.old, 2024, {
      wages: '3000.00', social_security_wages: '3000.00', social_security_tax: '186.00', medicare_wages: '3000.00', medicare_tax: '43.50',
    }));
    await tenant.pool.query(
      `INSERT INTO social_security_statements (person_id, statement_date, earnings) VALUES ($1, '2025-03-01', $2)`,
      [alex.id, JSON.stringify([{ year: 2024, fica: '176600.00', medicare: '198600' }, { year: 2023, fica: null, medicare: null }])],
    );

    // Sam's: 2024 a stub (open beside Alex's closed year), 2023 stubs only, 2022 a W-2 only.
    samsJune = await createPaycheckOk(smallStub(sam.uuid, employers.temp, '2024-06-01'));
    await createPaycheckOk(smallStub(sam.uuid, employers.temp, '2023-02-01'));
    await createW2(w2Form(sam.uuid, employers.old, 2022, { wages: '50000.00', social_security_wages: '50000.00', medicare_wages: '50000.00' }));
    await tenant.pool.query(
      `INSERT INTO social_security_statements (person_id, statement_date, earnings) VALUES ($1, '2025-03-01', $2)`,
      [sam.id, JSON.stringify([{ year: 2022, fica: '50000.00', medicare: '49000.00' }])],
    );

    othersPerson = await one(other, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Theirs', '1980-01-01', 'self') RETURNING id, uuid`);
  });

  afterAll(async () => {
    await Promise.all(written.map((file) => fsp.unlink(path.join(UPLOAD_DIR, file)).catch(() => undefined)));
    await tenant?.cleanup();
    await other?.cleanup();
  });

  describe('a year’s summary', () => {
    it('compares each employer’s W-2s with its stubs, box by box', async () => {
      const year = await getYear(alex.uuid, 2024);
      expect(year.employers.map((e) => [e.employer.name, e.pay, e.pay_source, e.stub_gross_pay, e.paycheck_count, e.w2_count])).toEqual([
        ['Acme Corp', 190600, 'w2_box_5', 200000, 2, 2],
        ['Old Job', 3000, 'w2_box_5', null, 0, 1],
        ['Side Gig LLC', 5000, 'w2_box_5', 5000, 1, 1],
        ['Temp Agency', 1200, 'stubs', 1200, 1, 0],
      ]);
      expect(rowsOf(year, employers.acme)).toEqual({
        // 200,000 gross less the pre-tax lines (401(k), HSA, dependent care, medical: 29,400).
        box_1: [170600, 170600, 0],
        box_2: [31000, 30000, 1000],
        // The pre-tax lines but the 401(k), capped at 2024's wage base.
        box_3: [168600, 168600, 0],
        box_4: [12400, 12400, 0],
        box_5: [190600, 190600, 0],
        box_6: [2900, 2900, 0],
        box_10: [5000, 5000, 0],
        box_12_deferrals: [20000, 20000, 0],
        // From the second W-2.
        box_12_roth: [4000, 4000, 0],
        // The employee's 2,000 and Acme's 1,000.
        box_12_hsa: [3000, 3000, 0],
        box_17: [8000, 8000, 0],
        box_19: [1000, 1000, 0],
      });
      const box3 = year.employers[0]?.rows.find((row) => row.key === 'box_3');
      expect(box3).toMatchObject({ label: 'Box 3, Social Security wages', capped_at: 168600 });
      expect(box3?.note).toMatch(/wage base/);
      expect(year.employers[0]?.rows.find((row) => row.key === 'box_1')).toMatchObject({ capped_at: null, note: null });
      // The broad income and payroll tax lines: the kinds on their own, and all of them together.
      expect(rowsOf(year, employers.side)).toEqual({
        box_1: [5000, 5000, 0],
        box_2: [1000, 400, 600],
        box_3: [5000, 5000, 0],
        box_4: [310, 0, 310],
        box_5: [5000, 5000, 0],
        box_6: [72.5, 0, 72.5],
        income_tax_all: [1000, 1000, 0],
        payroll_tax_all: [382.5, 382.5, 0],
      });
      // No W-2: no W-2 side. No stubs: stubs of 0.
      expect(rowsOf(year, employers.temp)).toEqual({ box_1: [null, 1200, null], box_2: [null, 100, null], box_3: [null, 1200, null], box_5: [null, 1200, null] });
      expect(rowsOf(year, employers.old)).toEqual({ box_1: [3000, 0, 3000], box_3: [3000, 0, 3000], box_4: [186, 0, 186], box_5: [3000, 0, 3000], box_6: [43.5, 0, 43.5] });
    });

    it('takes the year’s pay from each employer’s W-2s’ box 5, else its stubs, and says where it came from', async () => {
      const year = await getYear(alex.uuid, 2024);
      expect(year).toMatchObject({
        person: { uuid: alex.uuid, name: 'Alex' },
        tax_year: 2024,
        status: 'open',
        closed_at: null,
        closed_by_name: null,
        year_ended: true,
        can_close: true,
        pay: 199800,
        pay_source: 'mixed',
        stub_gross_pay: 206200,
        paycheck_count: 4,
        w2_count: 4,
        employer_count: 4,
        since_close: null,
      });
      expect(await getYear(sam.uuid, 2023)).toMatchObject({ pay: 1200, pay_source: 'stubs', stub_gross_pay: 1200, w2_count: 0 });
      expect(await getYear(sam.uuid, 2022)).toMatchObject({ pay: 50000, pay_source: 'w2_box_5', stub_gross_pay: null, paycheck_count: 0 });
      // Nothing in it: nothing to pay, no source.
      expect(await getYear(sam.uuid, 2019)).toMatchObject({ pay: 0, pay_source: null, stub_gross_pay: null, employer_count: 0, employers: [], status: 'open' });
    });

    it('checks for a missing W-2, the Social Security statement and every box that differs', async () => {
      const year = await getYear(alex.uuid, 2024);
      expect(year.checks.map((c) => [c.kind, c.ok, c.blocks_close, c.employer?.name ?? null, c.row_key])).toEqual([
        ['year_ended', true, true, null, null],
        ['missing_w2', false, false, 'Temp Agency', null],
        // 190,600 + 5,000 + 3,000 of box 5 against SSA's 198,600.
        ['ssa_medicare_earnings', true, false, null, null],
        // Side Gig's boxes 2, 4 and 6 differ on their own, but it files taxes under the broad
        // income and payroll tax: its "all kinds" rows speak for them, and agree.
        ['box_difference', false, false, 'Acme Corp', 'box_2'],
      ]);
      expect(year.checks[2]).toMatchObject({ w2_amount: 198600, compared_amount: 198600, difference: 0 });
      expect(year.checks[3]).toMatchObject({ w2_amount: 31000, compared_amount: 30000, difference: 1000 });
      expect(year.checks[3]?.message).toMatch(/^Box 2, federal income tax: the W-2 reports more than the stubs on file/);
      expect(year.issue_count).toBe(2);
      // Side Gig's rows stay, and say which "all kinds" row speaks for them.
      const sideNotes = Object.fromEntries((year.employers.find((e) => e.employer.uuid === employers.side)?.rows ?? []).map((row) => [row.key, row.note]));
      expect(sideNotes).toMatchObject({
        box_2: expect.stringMatching(/income tax is filed as “any kind”: see Income tax, all kinds/),
        box_4: expect.stringMatching(/payroll tax is filed as “any kind”: see Payroll tax, all kinds/),
        box_6: expect.stringMatching(/payroll tax is filed as “any kind”: see Payroll tax, all kinds/),
        box_1: null,
        income_tax_all: null,
        payroll_tax_all: null,
      });
      // Sam's statement has 49,000 for 2022; the W-2 says 50,000.
      const sams = await getYear(sam.uuid, 2022);
      expect(sams.checks.find((c) => c.kind === 'ssa_medicare_earnings')).toMatchObject({ ok: false, w2_amount: 50000, compared_amount: 49000, difference: 1000 });
      // A year the statement doesn't post (2023's is null) has no such check.
      expect((await getYear(alex.uuid, 2023)).checks.map((c) => c.kind)).toEqual(['year_ended']);
    });

    it('refuses another ledger’s person, an unknown one, and a year that can’t be one', async () => {
      for (const res of [
        await request(app).get(`/api/pay-years/${othersPerson.uuid}/2024`),
        await close(othersPerson.uuid, 2020),
        await reopen(othersPerson.uuid, 2020),
        await request(app).get('/api/pay-years/not-a-uuid/2024'),
      ]) {
        expect(res.status, JSON.stringify(res.body)).toBe(404);
      }
      for (const year of ['1969', '2101', '20x4', '202', '02024']) {
        const res = await request(app).get(`/api/pay-years/${alex.uuid}/${year}`);
        expect(res.status, year).toBe(400);
        expect(res.body.code).toBe('VALIDATION_ERROR');
      }
      expect(parsed(payYearListResponseSchema, await request(app).get(`/api/pay-years?person=${othersPerson.uuid}`).expect(200))).toEqual({ pay_years: [] });
      expect(await other.pool.query('SELECT count(*)::int AS n FROM pay_years')).toMatchObject({ rows: [{ n: 0 }] });
    });
  });

  describe('closing a year', () => {
    it('is refused until the year has ended', async () => {
      const res = await close(alex.uuid, 2099);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'PAY_YEAR_NOT_ENDED', tax_year: 2099, ends_on: '2099-12-31' });
      const year = await getYear(alex.uuid, 2099);
      expect(year).toMatchObject({ year_ended: false, can_close: false, status: 'open' });
      expect(year.checks[0]).toMatchObject({ kind: 'year_ended', ok: false, blocks_close: true });
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM pay_years')).rows[0].n).toBe(0);
    });

    it('saves the summary, which the year then answers, with what differs since a category changed', async () => {
      const before = await getYear(alex.uuid, 2024);
      const res = await close(alex.uuid, 2024);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const closed = parsed(payYearSummarySchema, res);
      expect(closed).toMatchObject({ status: 'closed', can_close: false, closed_by_name: expect.any(String), statement_unreadable: false, since_close: { rows: [], checks: closed.checks } });
      expect(closed.closed_at).not.toBeNull();
      const { closed_at: _a, closed_by_name: _b, status: _c, can_close: _d, since_close: _e, ...figures } = closed;
      const { closed_at: _f, closed_by_name: _g, status: _h, can_close: _i, since_close: _j, ...figuresBefore } = before;
      expect(figures).toEqual(figuresBefore);
      const row = (await tenant.pool.query('SELECT closed_at, closed_by_user_id, statement FROM pay_years WHERE person_id = $1 AND tax_year = 2024', [alex.id])).rows[0];
      expect(row.closed_by_user_id).toBe(tenant.userId);
      expect(payYearStatementSchema.parse(row.statement)).toMatchObject({ version: 1, pay_cents: 19_980_000, pay_source: 'mixed', w2_count: 4, paycheck_count: 4 });
      // Closing it again changes nothing.
      const again = parsed(payYearSummarySchema, await close(alex.uuid, 2024).expect(200));
      expect(again.closed_at).toBe(closed.closed_at);

      // The broad income tax category now counts as federal income tax: Side Gig's box 2 agrees,
      // and its "all kinds" row is gone. The year answers what was saved, and what differs.
      await request(app).put(`/api/paycheck-categories/${incomeAny}`).send({ counts_as: 'federal_income_tax' }).expect(200);
      const since = await getYear(alex.uuid, 2024);
      expect(since.employers).toEqual(closed.employers);
      expect(since.checks).toEqual(closed.checks);
      expect(since.since_close?.rows).toEqual([
        { employer: { uuid: employers.side, name: 'Side Gig LLC' }, key: 'box_2', label: 'Box 2, federal income tax', saved: { w2_amount: 1000, stub_amount: 400, difference: 600 }, now: { w2_amount: 1000, stub_amount: 1000, difference: 0 } },
        { employer: { uuid: employers.side, name: 'Side Gig LLC' }, key: 'income_tax_all', label: 'Income tax, all kinds (boxes 2, 17, 19)', saved: { w2_amount: 1000, stub_amount: 1000, difference: 0 }, now: null },
      ]);
      // Today's checks, every one: Side Gig's payroll tax is still broad, so its boxes 4 and 6 raise none.
      expect(since.since_close?.checks.map((c) => `${c.kind} ${c.employer?.name ?? ''} ${c.row_key ?? ''}`.trim())).toEqual([
        'year_ended',
        'missing_w2 Temp Agency',
        'ssa_medicare_earnings',
        'box_difference Acme Corp box_2',
      ]);
      // The Social Security statement's Medicare earnings for 2024 corrected since: the saved check
      // still agrees, today's doesn't.
      const statement = (await tenant.pool.query('SELECT earnings FROM social_security_statements WHERE person_id = $1', [alex.id])).rows[0].earnings;
      await tenant.pool.query('UPDATE social_security_statements SET earnings = $1 WHERE person_id = $2', [JSON.stringify([{ year: 2024, fica: '176600.00', medicare: '190000' }]), alex.id]);
      const ssa = await getYear(alex.uuid, 2024);
      expect(ssa.checks.find((c) => c.kind === 'ssa_medicare_earnings')).toMatchObject({ ok: true, w2_amount: 198600, compared_amount: 198600 });
      expect(ssa.since_close?.checks.find((c) => c.kind === 'ssa_medicare_earnings')).toMatchObject({ ok: false, w2_amount: 198600, compared_amount: 190000, difference: 8600 });
      // The rows are the stubs' and the W-2s': the statement moves none.
      expect(ssa.since_close?.rows).toEqual(since.since_close?.rows);
      await tenant.pool.query('UPDATE social_security_statements SET earnings = $1 WHERE person_id = $2', [JSON.stringify(statement), alex.id]);
      // A renamed employer answers by its name today.
      await request(app).put(`/api/employers/${employers.side}`).send({ name: 'Side Gig Inc' }).expect(200);
      expect((await getYear(alex.uuid, 2024)).employers.map((e) => e.employer.name)).toContain('Side Gig Inc');
      await request(app).put(`/api/employers/${employers.side}`).send({ name: 'Side Gig LLC' }).expect(200);
      await request(app).put(`/api/paycheck-categories/${incomeAny}`).send({ counts_as: 'income_tax' }).expect(200);
      expect((await getYear(alex.uuid, 2024)).since_close?.rows).toEqual([]);
    });

    it('lists every person’s years, newest first, a closed one by its saved summary', async () => {
      const list = parsed(payYearListResponseSchema, await request(app).get('/api/pay-years').expect(200)).pay_years;
      expect(list.map((y) => [y.person.name, y.tax_year, y.status])).toEqual([
        ['Alex', 2024, 'closed'],
        ['Sam', 2024, 'open'],
        ['Sam', 2023, 'open'],
        ['Sam', 2022, 'open'],
      ]);
      expect(list[0]).toMatchObject({
        person: { uuid: alex.uuid, name: 'Alex' },
        year_ended: true,
        statement_unreadable: false,
        pay: 199800,
        pay_source: 'mixed',
        stub_gross_pay: 206200,
        w2_count: 4,
        paycheck_count: 4,
        employer_count: 4,
        issue_count: 2,
      });
      expect(list[0]?.closed_at).toEqual(expect.any(String));
      expect(list[3]).toMatchObject({ pay: 50000, pay_source: 'w2_box_5', stub_gross_pay: null, issue_count: 1, closed_at: null });
      const alexs = parsed(payYearListResponseSchema, await request(app).get(`/api/pay-years?person=${alex.uuid}`).expect(200)).pay_years;
      expect(alexs.map((y) => y.tax_year)).toEqual([2024]);
    });
  });

  describe('a closed year’s paychecks and W-2s', () => {
    const refusedAs = (res: request.Response, person: string, year: number) => {
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body).toMatchObject(closedAnswer(person, year));
    };
    let acme2025: string;
    let acmeW2For2025: string;

    it('refuses a paycheck paid in it, alone or in a bulk import (one there already is `exists`)', async () => {
      refusedAs(await request(app).post('/api/paychecks').send(acmeStub('2024-12-20')), alex.uuid, 2024);
      const bulk = parsed(
        paycheckBulkResponseSchema,
        await request(app).post('/api/paychecks/bulk').send({ paychecks: [acmeStub('2024-01-12'), acmeStub('2024-11-01'), acmeStub('2025-01-10')] }).expect(200),
      );
      // The refused row names the closed year, as a single paycheck's refusal does.
      expect(bulk.results.map((r) => [r.status, r.code, r.person_uuid, r.tax_year])).toEqual([
        ['exists', null, null, null],
        ['refused', 'PAY_YEAR_CLOSED', alex.uuid, 2024],
        ['created', null, null, null],
      ]);
      expect(bulk.results[0]?.uuid).toBe(acmeJanuary);
      acme2025 = bulk.results[2]?.uuid ?? '';
    });

    it('refuses changing one, or moving one in or out by its pay date or its person', async () => {
      refusedAs(await request(app).put(`/api/paychecks/${acmeJanuary}`).send(acmeStub('2024-01-12', { notes: 'changed' })), alex.uuid, 2024);
      // Out of 2024, and into it from 2025.
      refusedAs(await request(app).put(`/api/paychecks/${acmeJanuary}`).send(acmeStub('2025-01-12')), alex.uuid, 2024);
      refusedAs(await request(app).put(`/api/paychecks/${acme2025}`).send(acmeStub('2024-12-30')), alex.uuid, 2024);
      // Sam's 2024 is open: Sam's paycheck changes, but doesn't move to Alex's closed year.
      await request(app).put(`/api/paychecks/${samsJune}`).send({ ...smallStub(sam.uuid, employers.temp, '2024-06-01'), notes: 'checked' }).expect(200);
      refusedAs(await request(app).put(`/api/paychecks/${samsJune}`).send(smallStub(alex.uuid, employers.temp, '2024-06-01')), alex.uuid, 2024);
      // 2025 is open.
      await request(app).put(`/api/paychecks/${acme2025}`).send(acmeStub('2025-01-17')).expect(200);
    });

    it('refuses replacing or adding its line items, and deleting it', async () => {
      const lineItems = { line_items: acmeStub('2024-01-12').line_items, gross_pay: '100000.00', net_pay: '56150.00' };
      refusedAs(await request(app).put(`/api/paychecks/${acmeJanuary}/line-items`).send(lineItems), alex.uuid, 2024);
      refusedAs(
        await request(app).post(`/api/paychecks/${acmeJanuary}/line-items`).send({ line_items: [line(cat('bonus'), '100.00', 'BONUS')], gross_pay: '100100.00', net_pay: '56250.00' }),
        alex.uuid,
        2024,
      );
      refusedAs(await request(app).delete(`/api/paychecks/${acmeJanuary}`), alex.uuid, 2024);
      expect((await tenant.pool.query('SELECT gross_pay, notes FROM paychecks WHERE uuid = $1', [acmeJanuary])).rows[0]).toEqual({ gross_pay: '100000.00', notes: null });
    });

    it('still links its deposits and takes its documents: neither is a figure', async () => {
      const linked = parsed(paycheckResponseSchema, await request(app).put(`/api/paychecks/${acmeJanuary}/deposits`).send({ transaction_uuids: [deposit.uuid] }).expect(200));
      expect(linked.deposit_count).toBe(1);
      const attached = parsed(
        attachmentUploadResponseSchema,
        await request(app).post(`/api/paychecks/${acmeJanuary}/attachments/base64`).send({ file_name: `${MARK}-stub.pdf`, content_base64: Buffer.from('%PDF-1.4 a stub').toString('base64') }).expect(201),
      ).attachments;
      written.push(...attached.map((a) => a.safe_filename));
      const w2Attached = parsed(
        attachmentUploadResponseSchema,
        await request(app).post(`/api/w2s/${acmeW2}/attachments/base64`).send({ file_name: `${MARK}-w2.pdf`, content_base64: Buffer.from('%PDF-1.4 a W-2').toString('base64') }).expect(201),
      ).attachments;
      written.push(...w2Attached.map((a) => a.safe_filename));
    });

    it('refuses a W-2 of it: created, replaced, moved in or out, deleted', async () => {
      refusedAs(await request(app).post('/api/w2s').send(acmeW2Form({ sequence: 3 })), alex.uuid, 2024);
      // One already recorded is found by its uuid first, as an import run again expects.
      const again = await request(app).post('/api/w2s').send(acmeW2Form());
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'W2_ALREADY_RECORDED', uuid: acmeW2 });
      refusedAs(await request(app).put(`/api/w2s/${acmeW2}`).send(acmeW2Form({ notes: 'W-2c' })), alex.uuid, 2024);
      refusedAs(await request(app).put(`/api/w2s/${acmeW2}`).send(acmeW2Form({ tax_year: 2025 })), alex.uuid, 2024);
      acmeW2For2025 = await createW2(w2Form(alex.uuid, employers.acme, 2025, { wages: '1.00' }));
      refusedAs(await request(app).put(`/api/w2s/${acmeW2For2025}`).send(w2Form(alex.uuid, employers.acme, 2024, { sequence: 3 })), alex.uuid, 2024);
      // Moved to Sam: out of Alex's closed year.
      refusedAs(await request(app).put(`/api/w2s/${acmeW2Second}`).send(w2Form(sam.uuid, employers.acme, 2024, {})), alex.uuid, 2024);
      refusedAs(await request(app).delete(`/api/w2s/${acmeW2Second}`), alex.uuid, 2024);
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM w2s WHERE person_id = $1 AND tax_year = 2024', [alex.id])).rows[0].n).toBe(4);
    });

    it('keeps the person while a year of theirs is closed, even one with nothing in it', async () => {
      const kit = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Kit', '1990-01-01', 'other') RETURNING id, uuid`);
      const empty = parsed(payYearSummarySchema, await close(kit.uuid, 2020).expect(200));
      expect(empty).toMatchObject({ status: 'closed', pay: 0, pay_source: null, employers: [], issue_count: 0 });
      const refused = await request(app).delete(`/api/household-people/${kit.uuid}`);
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(refused.body).toMatchObject({ code: 'PERSON_HAS_CLOSED_PAY_YEARS', pay_year_count: 1 });
      await reopen(kit.uuid, 2020).expect(200);
      // The reopened year's row goes with them.
      await request(app).delete(`/api/household-people/${kit.uuid}`).expect(200);
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM pay_years WHERE person_id = $1', [kit.id])).rows[0].n).toBe(0);
    });

    it('is reopened by a ledger admin only, and then takes its writes again', async () => {
      const refused = await asMember(request(app).post(`/api/pay-years/${alex.uuid}/2024/reopen`));
      expect(refused.status).toBe(403);
      expect((await getYear(alex.uuid, 2024)).status).toBe('closed');
      const reopened = parsed(payYearSummarySchema, await reopen(alex.uuid, 2024).expect(200));
      expect(reopened).toMatchObject({ status: 'open', closed_at: null, closed_by_name: null, can_close: true, since_close: null, pay: 199800 });
      expect((await tenant.pool.query('SELECT closed_at, closed_by_user_id, statement FROM pay_years WHERE person_id = $1 AND tax_year = 2024', [alex.id])).rows).toEqual([
        { closed_at: null, closed_by_user_id: null, statement: null },
      ]);
      // Reopening an open year changes nothing.
      await reopen(alex.uuid, 2024).expect(200);
      await request(app).put(`/api/paychecks/${acmeJanuary}`).send(acmeStub('2024-01-12', { notes: 'after the reopen' })).expect(200);
      await request(app).delete(`/api/w2s/${acmeW2For2025}`).expect(200);
      // The list keeps the reopened year as open.
      const list = parsed(payYearListResponseSchema, await request(app).get(`/api/pay-years?person=${alex.uuid}`).expect(200)).pay_years;
      expect(list.map((y) => [y.tax_year, y.status])).toEqual([
        [2025, 'open'],
        [2024, 'open'],
      ]);
    });
  });

  describe('a write and a close at the same time', () => {
    const actor = () => ({ userId: tenant.userId });

    it('closes after the write that was under way, and counts it', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const isLocked = new Promise<void>((resolve) => (locked = resolve));
      const writer = withTenant(tenant.tenantId, async () => {
        await assertPayYearsOpen([{ personId: sam.id, taxYear: 2021 }]);
        locked();
        await gate;
        await createPaycheck(paycheckCreateSchema.parse(smallStub(sam.uuid, employers.temp, '2021-06-01')), actor());
      });
      await isLocked;
      let closed = false;
      const closing = withTenant(tenant.tenantId, () => closePayYear(sam.uuid, 2021, tenant.userId)).then((summary) => {
        closed = true;
        return summary;
      });
      await sleep(300);
      expect(closed).toBe(false);
      release();
      await writer;
      const summary = await closing;
      expect(summary).toMatchObject({ status: 'closed', paycheck_count: 1, pay: 1200 });
    });

    it('refuses the write that comes during a close, once the close has committed', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let done!: () => void;
      const isClosed = new Promise<void>((resolve) => (done = resolve));
      const closer = withTenant(tenant.tenantId, async () => {
        const summary = await closePayYear(sam.uuid, 2020, tenant.userId);
        done();
        await gate;
        return summary;
      });
      await isClosed;
      let settled = false;
      const write = withTenant(tenant.tenantId, () => createPaycheck(paycheckCreateSchema.parse(smallStub(sam.uuid, employers.temp, '2020-03-01')), actor()));
      write.then(
        () => (settled = true),
        () => (settled = true),
      );
      await sleep(300);
      expect(settled).toBe(false);
      release();
      expect(await closer).toMatchObject({ status: 'closed', paycheck_count: 0 });
      await expect(write).rejects.toMatchObject({ status: 409, code: 'PAY_YEAR_CLOSED', details: { person_uuid: sam.uuid, tax_year: 2020 } });
      expect((await tenant.pool.query(`SELECT count(*)::int AS n FROM paychecks WHERE person_id = $1 AND pay_date = '2020-03-01'`, [sam.id])).rows[0].n).toBe(0);
    });

    it('fails a whole bulk import when a year is busy past the lock timeout, rather than each row waiting again', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let held!: () => void;
      const isHeld = new Promise<void>((resolve) => (held = resolve));
      // A close of Sam's 2017 under way: its lock, held.
      const holder = withTenant(tenant.tenantId, async () => {
        await lockPayYear({ personId: sam.id, taxYear: 2017 }, 'nothing was closed');
        held();
        await gate;
      });
      await isHeld;
      const body = paycheckBulkCreateSchema.parse({
        paychecks: [smallStub(sam.uuid, employers.temp, '2016-02-01'), smallStub(sam.uuid, employers.temp, '2017-02-01'), smallStub(sam.uuid, employers.temp, '2017-03-01')],
      });
      const started = Date.now();
      const bulk = withTenant(tenant.tenantId, async () => {
        await sql`SET LOCAL lock_timeout = '200ms'`.execute(getDb());
        return createPaychecks(body, actor());
      });
      await expect(bulk).rejects.toMatchObject({ status: 409, code: 'RECORD_BUSY' });
      expect(Date.now() - started).toBeLessThan(5000);
      release();
      await holder;
      // Nothing of it was kept, the open year's row included.
      expect((await tenant.pool.query(`SELECT count(*)::int AS n FROM paychecks WHERE person_id = $1 AND pay_date < '2018-01-01'`, [sam.id])).rows[0].n).toBe(0);
    });
  });

  describe('an employer whose W-2 shows no box 5', () => {
    it('reads its pay as 0, and says why', async () => {
      const robin = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Robin', '1992-02-02', 'other') RETURNING id, uuid`);
      await createPaycheckOk(smallStub(robin.uuid, employers.old, '2021-04-01'));
      // Box 1 entered, box 5 left blank.
      await createW2(w2Form(robin.uuid, employers.old, 2021, { wages: '1200.00', federal_income_tax: '100.00' }));
      const year = await getYear(robin.uuid, 2021);
      expect(year.employers).toEqual([expect.objectContaining({ pay: 0, pay_source: 'w2_box_5', stub_gross_pay: 1200, paycheck_count: 1, w2_count: 1 })]);
      expect(year).toMatchObject({ pay: 0, stub_gross_pay: 1200 });
      const flagged = year.checks.filter((c) => c.kind === 'w2_without_medicare_wages');
      expect(flagged).toEqual([
        {
          kind: 'w2_without_medicare_wages',
          ok: false,
          blocks_close: false,
          employer: { uuid: employers.old, name: 'Old Job' },
          row_key: null,
          message: expect.stringMatching(/^This employer’s W-2 shows no Medicare wages \(box 5\)/),
          w2_amount: 0,
          compared_amount: 1200,
          difference: -1200,
        },
      ]);
      expect(flagged[0]?.message).not.toMatch(/Old Job|1200/);
      // Counted with the other issues (boxes 3 and 5 differ too), and it doesn't hold up a close.
      expect(year.issue_count).toBe(year.checks.filter((c) => !c.ok && !c.blocks_close).length);
      expect(year.checks.filter((c) => c.kind === 'box_difference').map((c) => c.row_key)).toEqual(['box_3', 'box_5']);
      expect(year.issue_count).toBe(3);
      const closed = parsed(payYearSummarySchema, await close(robin.uuid, 2021).expect(200));
      expect(closed.checks).toEqual(year.checks);
      expect(parsed(payYearListResponseSchema, await request(app).get(`/api/pay-years?person=${robin.uuid}`).expect(200)).pay_years).toEqual([
        expect.objectContaining({ tax_year: 2021, status: 'closed', pay: 0, issue_count: 3 }),
      ]);
    });
  });

  describe('a closed year whose saved summary doesn’t read', () => {
    it('answers today’s figures and says so, in the year and in the list', async () => {
      await close(sam.uuid, 2022).expect(200);
      // A statement of a shape this code doesn't read (a later version's, say).
      await tenant.pool.query(`UPDATE pay_years SET statement = '{"version": 2}'::jsonb WHERE person_id = $1 AND tax_year = 2022`, [sam.id]);
      const year = await getYear(sam.uuid, 2022);
      expect(year).toMatchObject({ status: 'closed', statement_unreadable: true, since_close: null, pay: 50000, pay_source: 'w2_box_5', can_close: false });
      expect(year.closed_at).not.toBeNull();
      // Today's figures: what the year answers open.
      expect(year.employers).toEqual([expect.objectContaining({ employer: { uuid: employers.old, name: 'Old Job' }, pay: 50000 })]);
      const listed = parsed(payYearListResponseSchema, await request(app).get(`/api/pay-years?person=${sam.uuid}`).expect(200)).pay_years.find((y) => y.tax_year === 2022);
      expect(listed).toMatchObject({ status: 'closed', statement_unreadable: true, pay: 50000 });
      // Reopened and closed again, its summary is saved anew.
      await reopen(sam.uuid, 2022).expect(200);
      const again = parsed(payYearSummarySchema, await close(sam.uuid, 2022).expect(200));
      expect(again).toMatchObject({ status: 'closed', statement_unreadable: false, since_close: { rows: [] } });
      await reopen(sam.uuid, 2022).expect(200);
      expect(await getYear(sam.uuid, 2022)).toMatchObject({ status: 'open', statement_unreadable: false, since_close: null });
    });
  });

  describe('the list', () => {
    it('leaves out a reopened year with nothing in it, and a year a pay year can’t be', async () => {
      await close(sam.uuid, 2018).expect(200);
      const years = async () => parsed(payYearListResponseSchema, await request(app).get(`/api/pay-years?person=${sam.uuid}`).expect(200)).pay_years.map((y) => [y.tax_year, y.status]);
      expect(await years()).toContainEqual([2018, 'closed']);
      await reopen(sam.uuid, 2018).expect(200);
      expect((await years()).map(([year]) => year)).not.toContain(2018);
      // Paychecks may be dated 1800 to 2999; a pay year is 1970 to 2100.
      await createPaycheckOk(smallStub(sam.uuid, employers.temp, '2150-03-01'));
      await createPaycheckOk(smallStub(sam.uuid, employers.temp, '1965-03-01'));
      const listed = (await years()).map(([year]) => year);
      expect(listed).not.toContain(2150);
      expect(listed).not.toContain(1965);
      expect(listed).toEqual(expect.arrayContaining([2024, 2023, 2022, 2021, 2020]));
    });
  });
});
