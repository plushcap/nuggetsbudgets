import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { promises as fsp } from 'fs';
import {
  answerProblem,
  attachmentListResponseSchema,
  attachmentUploadResponseSchema,
  employerResponseSchema,
  paycheckBulkResponseSchema,
  paycheckCategoryNodeSchema,
  paycheckCategoryRuleResponseSchema,
  paycheckCategoryTreeSchema,
  paycheckListResponseSchema,
  paycheckMatchText,
  paycheckReportSchema,
  paycheckResponseSchema,
  type PaycheckCategoryNode,
  type PaycheckResponse,
} from '@nuggets/shared';
import { z } from 'zod';
import {
  createEmployersRoutes,
  createPaycheckCategoriesRoutes,
  createPaycheckCategoryRulesRoutes,
  createPaychecksRoutes,
} from '../paychecks.js';
import { createHouseholdPeopleRoutes } from '../retirement.js';
import { createTransactionsRoutes } from '../transactions.js';
import { createAttachmentRoutes } from '../attachments.js';
import { rejectMalformedIds as ids } from '../../middleware/routeParams.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { UPLOAD_DIR } from '../../services/attachments/AttachmentService.js';
import { refusingTextTooLong } from '../../services/paychecks/PaycheckError.js';
import { getDb, withTenant } from '../../db/withTenant.js';

/**
 * Paychecks through their routes (services/paychecks): a paycheck and its lines, their totals
 * (checked by the service first, and by the database at COMMIT), the bulk import and its
 * re-run, references to another ledger's rows refused, hours only on earnings, the category
 * tree's rules, the category rules a line makes, deposits, documents, the summary, and the
 * person and employer a paycheck keeps; and what a write never fails on (a description that
 * lower-cases past its rule's column, a bulk row the database refuses, a re-run after a deposit
 * or a category has gone, a PUT without a sequence, a ledger switched before COMMIT). Made-up
 * figures.
 */

type Ref = { id: number; uuid: string };

// The list answers, as the pages read them.
const ruleListSchema = z.object({ rules: z.array(paycheckCategoryRuleResponseSchema) });
const employerListSchema = z.object({ employers: z.array(employerResponseSchema) });

/** The answer as `schema` reads it, with nothing it would drop: the answers are the contract's exactly. */
function parsed<T extends z.ZodType>(schema: T, res: request.Response): z.infer<T> {
  expect(answerProblem(schema, res.body), JSON.stringify(res.body).slice(0, 500)).toBeNull();
  return schema.parse(res.body);
}

describe('paycheck routes', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let person: Ref;
  let person2: Ref;
  let othersPerson: Ref;
  let othersTransaction: Ref;
  let deposit1: Ref;
  let deposit2: Ref;
  let employer: string;
  let employer2: string;
  let othersEmployer: Ref;
  let othersCategory: Ref;
  const written: string[] = [];
  const one = async (on: TestTenant, text: string, params: unknown[] = []) => (await on.pool.query(text, params)).rows[0] as Ref;

  const asMember = (req: request.Test) => req.set('x-test-role', 'member');

  const line = (type_key: string, amount: string, extra: Record<string, unknown> = {}): { type_key: string; amount: string; description?: string } & Record<string, unknown> => ({ type_key, amount, ...extra });
  /** A biweekly stub: 3,000.00 regular pay, 80 hours at 37.50; 450 federal, 186 Social Security, 43.50 Medicare, 300 traditional 401(k), 120 medical; a 150 match. */
  const stub = (pay_date: string, overrides: Record<string, unknown> = {}) => ({
    person_uuid: person.uuid,
    employer_uuid: employer,
    pay_date,
    period_start: '2026-05-31',
    period_end: '2026-06-13',
    gross_pay: '3000.00',
    net_pay: '1900.50',
    lines: [
      line('regular_pay', '3000.00', { description: 'REGULAR', hours: '80.00', rate: '37.5000', ytd_amount: '36000.00' }),
      line('federal_income_tax', '-450.00', { description: 'FED WH' }),
      line('social_security', '-186.00', { description: 'SOC SEC' }),
      line('medicare', '-43.50', { description: 'MEDICARE' }),
      line('traditional_401k', '-300.00', { description: '401K PRETAX' }),
      line('medical', '-120.00', { description: 'MED  PRETAX' }),
      line('employer_401k_match', '150.00', { description: 'ER MATCH' }),
    ],
    ...overrides,
  });

  const create = async (body: object): Promise<PaycheckResponse> => {
    const res = await request(app).post('/api/paychecks').send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return parsed(paycheckResponseSchema, res);
  };
  const tree = async (): Promise<PaycheckCategoryNode[]> => parsed(paycheckCategoryTreeSchema, await request(app).get('/api/paycheck-categories').expect(200)).categories;

  beforeAll(async () => {
    tenant = await createTestTenant('paycheck routes');
    other = await createTestTenant('paycheck routes other');
    app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use(tenant.context());
    // What requireTenantMember sets: a ledger admin unless the request says it is a member's.
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as TenantRequest).tenant = { id: tenant.tenantId, isAdmin: req.get('x-test-role') !== 'member' };
      next();
    });
    app.use('/api/paychecks', ids(createPaychecksRoutes()));
    app.use('/api/employers', ids(createEmployersRoutes()));
    app.use('/api/paycheck-categories', ids(createPaycheckCategoriesRoutes()));
    app.use('/api/paycheck-category-rules', ids(createPaycheckCategoryRulesRoutes()));
    app.use('/api/household-people', ids(createHouseholdPeopleRoutes()));
    app.use('/api/transactions', ids(createTransactionsRoutes()));
    app.use('/api/attachments', ids(createAttachmentRoutes()));
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));

    person = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Alex', '1985-04-01', 'self') RETURNING id, uuid`);
    person2 = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Sam', '1987-09-12', 'spouse') RETURNING id, uuid`);
    const checking = await one(tenant, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    const savings = await one(tenant, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Savings', 'savings', 'cash', 'Asset') RETURNING id, uuid`);
    deposit1 = await one(tenant, `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 1700.50, '2026-06-15', 'income', 'ACME PAYROLL') RETURNING id, uuid`, [checking.id]);
    deposit2 = await one(tenant, `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 200.00, '2026-06-15', 'income', 'ACME PAYROLL') RETURNING id, uuid`, [savings.id]);
    employer = parsed(employerResponseSchema, await request(app).post('/api/employers').send({ name: 'Acme Corp', notes: 'Biweekly' }).expect(201)).uuid;
    employer2 = parsed(employerResponseSchema, await request(app).post('/api/employers').send({ name: 'Side Gig LLC' }).expect(201)).uuid;

    othersPerson = await one(other, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Theirs', '1980-01-01', 'self') RETURNING id, uuid`);
    othersEmployer = await one(other, `INSERT INTO employers (name) VALUES ('Their employer') RETURNING id, uuid`);
    othersCategory = await one(other, `INSERT INTO paycheck_categories (line_group, name) VALUES ('earnings', 'Their earnings') RETURNING id, uuid`);
    const othersAccount = await one(other, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Their checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    othersTransaction = await one(other, `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 10, '2026-06-15', 'income', 'Theirs') RETURNING id, uuid`, [othersAccount.id]);
  });

  afterAll(async () => {
    await Promise.all(written.map((file) => fsp.unlink(path.join(UPLOAD_DIR, file)).catch(() => undefined)));
    await tenant?.cleanup();
    await other?.cleanup();
  });

  describe('a paycheck', () => {
    it('is created with its lines, their groups and categories, and answered whole', async () => {
      const paycheck = await create(stub('2026-01-02'));
      expect(paycheck).toMatchObject({
        person: { uuid: person.uuid, name: 'Alex' },
        employer: { uuid: employer, name: 'Acme Corp' },
        pay_date: '2026-01-02',
        sequence: 1,
        gross_pay: 3000,
        net_pay: 1900.5,
        totals: { earnings: 3000, taxes: -679.5, retirement: -300, health_benefits: -120, other_deductions: 0, employer_paid: 150 },
        deposits_total: 0,
        deposit_count: 0,
        attachment_count: 0,
        notes: null,
        deposits: [],
      });
      expect(paycheck.lines.map((l) => [l.line_group, l.category.key, l.amount, l.position])).toEqual([
        ['earnings', 'regular_pay', 3000, 0],
        ['taxes', 'federal_income_tax', -450, 1],
        ['taxes', 'social_security', -186, 2],
        ['taxes', 'medicare', -43.5, 3],
        ['retirement', 'traditional_401k', -300, 4],
        ['health_benefits', 'medical', -120, 5],
        ['employer_paid', 'employer_401k_match', 150, 6],
      ]);
      expect(paycheck.lines[0]).toMatchObject({ hours: 80, rate: 37.5, ytd_amount: 36000, description: 'REGULAR' });
      expect(paycheck.lines[4]?.category).toEqual({
        key: 'traditional_401k', uuid: null, line_group: 'retirement', type_name: 'Traditional 401(k)/403(b)', detail_name: null,
        path: 'Retirement › Traditional 401(k)/403(b)', effective_treatment: 'pre_tax',
      });
      const got = parsed(paycheckResponseSchema, await request(app).get(`/api/paychecks/${paycheck.uuid}`).expect(200));
      expect(got).toEqual(paycheck);
    });

    it('refuses lines that don’t make its gross and net pay, saying what they make', async () => {
      const gross = await request(app).post('/api/paychecks').send(stub('2026-01-03', { gross_pay: '3100.00' }));
      expect(gross.status).toBe(409);
      expect(gross.body).toMatchObject({ code: 'PAYCHECK_TOTALS_MISMATCH', expected_gross_pay: 3000, expected_net_pay: 1900.5, gross_pay: 3100, net_pay: 1900.5 });
      const net = await request(app).post('/api/paychecks').send(stub('2026-01-03', { net_pay: '1900.51' }));
      expect(net.status).toBe(409);
      expect(net.body).toMatchObject({ code: 'PAYCHECK_TOTALS_MISMATCH', expected_net_pay: 1900.5, net_pay: 1900.51 });
      expect(net.body.message).toMatch(/1900\.50, not 1900\.51/);
    });

    it('refuses hours or a rate outside Earnings, and an amount past the cent', async () => {
      const body = stub('2026-01-04');
      body.lines[1] = line('federal_income_tax', '-450.00', { hours: '1' });
      const hours = await request(app).post('/api/paychecks').send(body);
      expect(hours.status).toBe(400);
      expect(hours.body).toMatchObject({ code: 'HOURS_ON_NON_EARNINGS', field: 'lines[1]' });
      const rate = stub('2026-01-04');
      rate.lines[6] = line('employer_401k_match', '150.00', { rate: '2.5' });
      expect((await request(app).post('/api/paychecks').send(rate)).body.code).toBe('HOURS_ON_NON_EARNINGS');
      const cents = stub('2026-01-04', { gross_pay: '3000.001' });
      const res = await request(app).post('/api/paychecks').send(cents);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'INVALID_AMOUNT', field: 'gross_pay' });
    });

    it('refuses another ledger’s person, employer, category and deposit as if they weren’t there', async () => {
      const refused = async (body: object, field: string) => {
        const res = await request(app).post('/api/paychecks').send(body);
        expect(res.status, JSON.stringify(res.body)).toBe(400);
        expect(res.body).toMatchObject({ code: 'INVALID_REFERENCE', field });
      };
      await refused(stub('2026-01-05', { person_uuid: othersPerson.uuid }), 'person_uuid');
      await refused(stub('2026-01-05', { employer_uuid: othersEmployer.uuid }), 'employer_uuid');
      await refused(
        stub('2026-01-05', { gross_pay: '10.00', net_pay: '10.00', lines: [{ category_uuid: othersCategory.uuid, amount: '10.00' }] }),
        'lines[0].category_uuid',
      );
      await refused(stub('2026-01-05', { deposit_transaction_uuids: [deposit1.uuid, othersTransaction.uuid] }), 'deposit_transaction_uuids[1]');
      expect((await other.pool.query('SELECT count(*)::int AS n FROM paychecks')).rows[0].n).toBe(0);
    });

    it('is one per person, employer, pay date and sequence: a second check of the day is sequence 2', async () => {
      const first = await create(stub('2026-01-16'));
      const again = await request(app).post('/api/paychecks').send(stub('2026-01-16'));
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'DUPLICATE_PAYCHECK', uuid: first.uuid });
      const bonus = await create(stub('2026-01-16', { sequence: 2, gross_pay: '500.00', net_pay: '400.00', lines: [line('bonus', '500.00'), line('federal_income_tax', '-100.00')] }));
      expect(bonus.sequence).toBe(2);
      // Another person's, or another employer's, on the same day is another paycheck.
      await create(stub('2026-01-16', { person_uuid: person2.uuid }));
      await create(stub('2026-01-16', { employer_uuid: employer2 }));
    });

    it('is replaced whole by PUT, its identity kept unique', async () => {
      const paycheck = await create(stub('2026-01-30'));
      const put = await request(app)
        .put(`/api/paychecks/${paycheck.uuid}`)
        .send({ ...stub('2026-01-31'), notes: 'Corrected', gross_pay: '1000.00', net_pay: '900.00', lines: [line('regular_pay', '1000.00', { hours: '20' }), line('state_income_tax', '-100.00', { description: 'OH WH' })] });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      const updated = parsed(paycheckResponseSchema, put);
      expect(updated).toMatchObject({ uuid: paycheck.uuid, pay_date: '2026-01-31', notes: 'Corrected', gross_pay: 1000, net_pay: 900 });
      expect(updated.lines.map((l) => l.category.key)).toEqual(['regular_pay', 'state_income_tax']);
      const taken = await request(app).put(`/api/paychecks/${paycheck.uuid}`).send(stub('2026-01-02'));
      expect(taken.status).toBe(409);
      expect(taken.body.code).toBe('DUPLICATE_PAYCHECK');
      expect((await request(app).put(`/api/paychecks/${'0'.repeat(8)}-0000-7000-8000-000000000000`).send(stub('2026-02-01'))).status).toBe(404);
    });

    it('takes its lines replaced or added, with the gross and net pay they make', async () => {
      const paycheck = await create(stub('2026-02-13'));
      const added = await request(app)
        .post(`/api/paychecks/${paycheck.uuid}/lines`)
        .send({ lines: [line('dental', '-12.34', { description: 'DENTAL' }), line('overtime', '100.00', { hours: '2', rate: '50' })], gross_pay: '3100.00', net_pay: '1988.16' });
      expect(added.status, JSON.stringify(added.body)).toBe(200);
      const withMore = parsed(paycheckResponseSchema, added);
      expect(withMore.lines.slice(-2).map((l) => [l.category.key, l.position])).toEqual([['dental', 7], ['overtime', 8]]);
      expect(withMore).toMatchObject({ gross_pay: 3100, net_pay: 1988.16 });
      // Added lines that leave the totals as they were: refused, nothing added.
      const wrong = await request(app).post(`/api/paychecks/${paycheck.uuid}/lines`).send({ lines: [line('vision', '-5.00')], gross_pay: '3100.00', net_pay: '1988.16' });
      expect(wrong.status).toBe(409);
      expect(wrong.body).toMatchObject({ code: 'PAYCHECK_TOTALS_MISMATCH', expected_net_pay: 1983.16 });
      const replaced = await request(app).put(`/api/paychecks/${paycheck.uuid}/lines`).send({ lines: [line('regular_pay', '50.00')], gross_pay: '50.00', net_pay: '50.00' });
      expect(replaced.status).toBe(200);
      expect(parsed(paycheckResponseSchema, replaced).lines).toHaveLength(1);
    });

    it('is deleted with its lines and deposit links, and its deposits stay', async () => {
      const paycheck = await create(stub('2026-02-27', { deposit_transaction_uuids: [deposit1.uuid] }));
      const res = await request(app).delete(`/api/paychecks/${paycheck.uuid}`).expect(200);
      expect(res.body).toEqual({ deleted: true, uuid: paycheck.uuid });
      expect((await request(app).get(`/api/paychecks/${paycheck.uuid}`)).body.code).toBe('PAYCHECK_NOT_FOUND');
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM paycheck_lines WHERE paycheck_id NOT IN (SELECT id FROM paychecks)')).rows[0].n).toBe(0);
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM transactions WHERE id = $1', [deposit1.id])).rows[0].n).toBe(1);
      expect((await request(app).delete(`/api/paychecks/${paycheck.uuid}`)).status).toBe(404);
    });
  });

  describe('the totals, as the database checks them at COMMIT', () => {
    it('refuses a paycheck whose lines don’t add up, at COMMIT, and lets one be written header first', async () => {
      const client = await tenant.pool.connect();
      try {
        const employerId = (await client.query('SELECT id FROM employers WHERE uuid = $1', [employer])).rows[0].id;
        const insert = async (date: string, gross: string, net: string, lines: Array<[string, string, string]>) => {
          const p = await client.query(`INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [person.id, employerId, date, gross, net]);
          for (const [group, key, amount] of lines) {
            await client.query(`INSERT INTO paycheck_lines (paycheck_id, line_group, builtin_type, amount) VALUES ($1, $2, $3, $4)`, [p.rows[0].id, group, key, amount]);
          }
          return p.rows[0].id as number;
        };
        await client.query('BEGIN');
        // Header, then lines: the check waits for COMMIT, so the header alone isn't refused.
        await insert('2027-01-01', '100.00', '90.00', [['earnings', 'regular_pay', '100.00'], ['taxes', 'medicare', '-10.00'], ['employer_paid', 'employer_hsa', '25.00']]);
        await client.query('COMMIT');
        await client.query('BEGIN');
        await insert('2027-01-02', '100.00', '95.00', [['earnings', 'regular_pay', '100.00'], ['taxes', 'medicare', '-10.00']]);
        await expect(client.query('COMMIT')).rejects.toMatchObject({ code: '23514', constraint: 'paychecks_totals' });
        await client.query('BEGIN');
        const id = await insert('2027-01-03', '100.00', '100.00', [['earnings', 'regular_pay', '100.00']]);
        await client.query('COMMIT');
        // A line removed, or its amount changed, leaves it short: refused too.
        await expect(client.query('UPDATE paycheck_lines SET amount = 99 WHERE paycheck_id = $1', [id])).rejects.toMatchObject({ code: '23514', constraint: 'paychecks_totals' });
        await expect(client.query('UPDATE paychecks SET net_pay = 1 WHERE id = $1', [id])).rejects.toMatchObject({ code: '23514' });
        await expect(client.query('DELETE FROM paycheck_lines WHERE paycheck_id = $1', [id])).rejects.toMatchObject({ code: '23514' });
        // The paycheck deleted with its lines is fine.
        await client.query('DELETE FROM paychecks WHERE id = $1', [id]);
        // A line's group is its category's: a built-in key's, and hours only on earnings.
        await client.query('BEGIN');
        const mixed = await insert('2027-01-04', '0.00', '0.00', []);
        await expect(client.query(`INSERT INTO paycheck_lines (paycheck_id, line_group, builtin_type, amount) VALUES ($1, 'taxes', 'regular_pay', 1)`, [mixed])).rejects.toMatchObject({
          code: '23514',
          constraint: 'paycheck_lines_builtin_group_check',
        });
        await client.query('ROLLBACK');
        await client.query('BEGIN');
        const hours = await insert('2027-01-05', '0.00', '0.00', []);
        await expect(client.query(`INSERT INTO paycheck_lines (paycheck_id, line_group, builtin_type, amount, hours) VALUES ($1, 'taxes', 'medicare', 0, 1)`, [hours])).rejects.toMatchObject({
          constraint: 'paycheck_lines_hours_check',
        });
        await client.query('ROLLBACK');
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    });
  });

  describe('the bulk import', () => {
    it('saves each paycheck whole or not at all, and answers each', async () => {
      const bad = stub('2026-03-27', { net_pay: '1.00' });
      const refusedRef = stub('2026-04-10', { person_uuid: othersPerson.uuid });
      const res = await request(app).post('/api/paychecks/bulk').send({ paychecks: [stub('2026-03-13'), bad, refusedRef, stub('2026-04-24', { deposit_transaction_uuids: [deposit2.uuid] })] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const answer = parsed(paycheckBulkResponseSchema, res);
      expect(answer).toMatchObject({ created: 2, exists: 0, refused: 2 });
      expect(answer.results.map((r) => [r.index, r.status, r.code])).toEqual([
        [0, 'created', null],
        [1, 'refused', 'PAYCHECK_TOTALS_MISMATCH'],
        [2, 'refused', 'INVALID_REFERENCE'],
        [3, 'created', null],
      ]);
      const created = answer.results[3]?.uuid;
      expect(parsed(paycheckResponseSchema, await request(app).get(`/api/paychecks/${created}`).expect(200)).deposits.map((d) => d.transaction_uuid)).toEqual([deposit2.uuid]);
      // Nothing of the refused ones was kept.
      expect((await tenant.pool.query(`SELECT count(*)::int AS n FROM paychecks WHERE pay_date IN ('2026-03-27', '2026-04-10')`)).rows[0].n).toBe(0);

      // Re-run: the saved ones are there, and nothing changes.
      const again = parsed(paycheckBulkResponseSchema, await request(app).post('/api/paychecks/bulk').send({ paychecks: [stub('2026-03-13'), stub('2026-04-24')] }).expect(200));
      expect(again).toMatchObject({ created: 0, exists: 2, refused: 0 });
      expect(again.results.map((r) => r.uuid)).toEqual([answer.results[0]?.uuid, created]);
    });
  });

  describe('deposits', () => {
    it('links several, refuses another ledger’s, and loses one whose transaction is deleted', async () => {
      const paycheck = await create(stub('2026-05-08'));
      const linked = parsed(paycheckResponseSchema, await request(app).put(`/api/paychecks/${paycheck.uuid}/deposits`).send({ transaction_uuids: [deposit1.uuid, deposit2.uuid] }).expect(200));
      expect(linked).toMatchObject({ deposit_count: 2, deposits_total: 1900.5 });
      expect(linked.deposits).toEqual([
        { transaction_uuid: deposit1.uuid, transaction_date: '2026-06-15', amount: 1700.5, account_name: 'Checking', description: 'ACME PAYROLL' },
        { transaction_uuid: deposit2.uuid, transaction_date: '2026-06-15', amount: 200, account_name: 'Savings', description: 'ACME PAYROLL' },
      ]);
      const theirs = await request(app).put(`/api/paychecks/${paycheck.uuid}/deposits`).send({ transaction_uuids: [othersTransaction.uuid] });
      expect(theirs.status).toBe(400);
      expect(theirs.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'transaction_uuids[0]' });
      // The unlinked list leaves it out while it has deposits.
      const unlinked = parsed(paycheckListResponseSchema, await request(app).get('/api/paychecks?unlinked=true&limit=200').expect(200));
      expect(unlinked.paychecks.some((p) => p.uuid === paycheck.uuid)).toBe(false);
      const single = parsed(paycheckResponseSchema, await request(app).put(`/api/paychecks/${paycheck.uuid}/deposits`).send({ transaction_uuids: [deposit2.uuid] }).expect(200));
      expect(single.deposits.map((d) => d.transaction_uuid)).toEqual([deposit2.uuid]);
      // A transaction deleted takes its link.
      const temporary = await one(
        tenant,
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description) SELECT account_id, 5, transaction_date, 'income', 'Temp' FROM transactions WHERE id = $1 RETURNING id, uuid`,
        [deposit2.id],
      );
      await request(app).put(`/api/paychecks/${paycheck.uuid}/deposits`).send({ transaction_uuids: [temporary.uuid] }).expect(200);
      await request(app).delete(`/api/transactions/${temporary.uuid}`).expect(200);
      const after = parsed(paycheckResponseSchema, await request(app).get(`/api/paychecks/${paycheck.uuid}`).expect(200));
      expect(after).toMatchObject({ deposit_count: 0, deposits: [] });
      const empty = parsed(paycheckResponseSchema, await request(app).put(`/api/paychecks/${paycheck.uuid}/deposits`).send({ transaction_uuids: [] }).expect(200));
      expect(empty.deposit_count).toBe(0);
    });
  });

  describe('the list, the last paycheck and the summary', () => {
    it('lists newest first, by person, employer and pay dates, paged', async () => {
      const all = parsed(paycheckListResponseSchema, await request(app).get('/api/paychecks?limit=200').expect(200));
      const dates = all.paychecks.map((p) => p.pay_date);
      expect([...dates].sort().reverse()).toEqual(dates);
      expect(all.pagination.total).toBe(all.paychecks.length);
      const spouse = parsed(paycheckListResponseSchema, await request(app).get(`/api/paychecks?person=${person2.uuid}`).expect(200));
      expect(spouse.paychecks.map((p) => p.person.uuid)).toEqual([person2.uuid]);
      const side = parsed(paycheckListResponseSchema, await request(app).get(`/api/paychecks?employer=${employer2}`).expect(200));
      expect(side.paychecks.map((p) => p.employer.name)).toEqual(['Side Gig LLC']);
      const january = parsed(paycheckListResponseSchema, await request(app).get('/api/paychecks?from=2026-01-01&to=2026-01-31').expect(200));
      expect(january.paychecks.every((p) => p.pay_date >= '2026-01-01' && p.pay_date <= '2026-01-31')).toBe(true);
      const page = parsed(paycheckListResponseSchema, await request(app).get('/api/paychecks?limit=2&page=2').expect(200));
      expect(page.paychecks.map((p) => p.uuid)).toEqual(all.paychecks.slice(2, 4).map((p) => p.uuid));
      expect(page.pagination).toEqual({ page: 2, limit: 2, total: all.pagination.total });
      expect((await request(app).get('/api/paychecks?person=nope')).status).toBe(400);
    });

    it('answers the person’s last paycheck from the employer, to copy, and 404 for none', async () => {
      const latest = parsed(paycheckResponseSchema, await request(app).get(`/api/paychecks/latest?person=${person.uuid}&employer=${employer}`).expect(200));
      const newest = parsed(paycheckListResponseSchema, await request(app).get(`/api/paychecks?person=${person.uuid}&employer=${employer}&limit=1`).expect(200)).paychecks[0];
      expect(latest.uuid).toBe(newest?.uuid);
      expect(latest.lines.length).toBeGreaterThan(0);
      const none = await request(app).get(`/api/paychecks/latest?person=${person2.uuid}&employer=${employer2}`);
      expect(none.status).toBe(404);
      expect(none.body.code).toBe('PAYCHECK_NOT_FOUND');
    });

    it('adds the lines up by month or year, category and hours', async () => {
      const person3 = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Jo', '1990-01-01', 'partner') RETURNING id, uuid`);
      const mine = (date: string, overrides: Record<string, unknown> = {}) => stub(date, { person_uuid: person3.uuid, ...overrides });
      await create(mine('2025-11-14'));
      await create(mine('2025-12-12'));
      await create(mine('2025-12-26', { gross_pay: '3200.00', net_pay: '2100.50', lines: [...stub('x').lines, line('overtime', '200.00', { hours: '4.5', rate: '44.4444' })] }));
      const monthly = parsed(paycheckReportSchema, await request(app).get(`/api/paychecks/summary?person=${person3.uuid}`).expect(200));
      expect(monthly.period).toBe('month');
      expect(monthly.periods).toEqual([
        { period: '2025-11', paycheck_count: 1, gross_pay: 3000, net_pay: 1900.5, totals: { earnings: 3000, taxes: -679.5, retirement: -300, health_benefits: -120, other_deductions: 0, employer_paid: 150 } },
        { period: '2025-12', paycheck_count: 2, gross_pay: 6200, net_pay: 4001, totals: { earnings: 6200, taxes: -1359, retirement: -600, health_benefits: -240, other_deductions: 0, employer_paid: 300 } },
      ]);
      const december = monthly.rows.filter((r) => r.period === '2025-12');
      expect(december.map((r) => [r.category.key, r.amount, r.hours])).toEqual([
        ['regular_pay', 6000, 160],
        ['overtime', 200, 4.5],
        ['federal_income_tax', -900, null],
        ['social_security', -372, null],
        ['medicare', -87, null],
        ['traditional_401k', -600, null],
        ['medical', -240, null],
        ['employer_401k_match', 300, null],
      ]);
      const yearly = parsed(paycheckReportSchema, await request(app).get(`/api/paychecks/summary?person=${person3.uuid}&period=year&from=2025-12-01`).expect(200));
      expect(yearly.periods).toEqual([expect.objectContaining({ period: '2025', paycheck_count: 2, gross_pay: 6200 })]);
      const nobody = parsed(paycheckReportSchema, await request(app).get(`/api/paychecks/summary?employer=${othersEmployer.uuid}`).expect(200));
      expect(nobody).toEqual({ period: 'month', periods: [], rows: [] });
    });
  });

  describe('the category tree', () => {
    it('lists the built-in types in every group, with their treatments and line counts', async () => {
      const nodes = await tree();
      const medical = nodes.find((n) => n.key === 'medical');
      expect(medical).toMatchObject({ builtin: true, level: 'type', line_group: 'health_benefits', tax_treatment: 'pre_tax', treatment_fixed: false, parent: null, uuid: null });
      expect(medical?.line_count).toBeGreaterThan(0);
      expect(nodes.find((n) => n.key === 'roth_401k')).toMatchObject({ effective_treatment: 'after_tax', treatment_fixed: true });
      expect(nodes.find((n) => n.key === 'federal_income_tax')).toMatchObject({ tax_treatment: null, path: 'Taxes › Federal income tax' });
      const groups = nodes.map((n) => n.line_group);
      expect([...new Set(groups)]).toEqual(['earnings', 'taxes', 'retirement', 'health_benefits', 'other_deductions', 'employer_paid']);
    });

    it('adds a type of the ledger’s own and details, by the rules of their groups', async () => {
      const post = (body: object) => request(app).post('/api/paycheck-categories').send(body);
      const pension = parsed(paycheckCategoryNodeSchema, await post({ name: 'Pension', line_group: 'retirement', tax_treatment: 'pre_tax' }).expect(201));
      expect(pension).toMatchObject({ builtin: false, level: 'type', key: null, path: 'Retirement › Pension', effective_treatment: 'pre_tax', parent: null, line_count: 0 });
      // A type in a group with treatments needs one; the other groups have none.
      expect((await post({ name: 'Cafeteria plan', line_group: 'health_benefits' })).body.code).toBe('CATEGORY_TREATMENT_REQUIRED');
      expect((await post({ name: 'Tips', line_group: 'earnings', tax_treatment: 'pre_tax' })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'tax_treatment' });
      // A built-in type's name, or a sibling's, is taken; another group's isn't.
      expect((await post({ name: ' medical ', line_group: 'health_benefits', tax_treatment: 'pre_tax' })).body.code).toBe('CATEGORY_NAME_TAKEN');
      expect((await post({ name: 'PENSION', line_group: 'retirement', tax_treatment: 'after_tax' })).body.code).toBe('CATEGORY_NAME_TAKEN');
      await post({ name: 'Pension', line_group: 'employer_paid' }).expect(201);

      // A detail under a built-in type inherits its treatment, or sets one where it isn't fixed.
      const ppo = parsed(paycheckCategoryNodeSchema, await post({ name: 'Anthem PPO', parent_type_key: 'medical' }).expect(201));
      expect(ppo).toMatchObject({ level: 'detail', line_group: 'health_benefits', path: 'Health & benefits › Medical › Anthem PPO', tax_treatment: null, effective_treatment: 'pre_tax', parent: { key: 'medical', uuid: null } });
      const dental = parsed(paycheckCategoryNodeSchema, await post({ name: 'After-tax dental', parent_type_key: 'dental', tax_treatment: 'after_tax' }).expect(201));
      expect(dental.effective_treatment).toBe('after_tax');
      expect((await post({ name: 'Mine', parent_type_key: 'roth_401k', tax_treatment: 'pre_tax' })).body.code).toBe('CATEGORY_TREATMENT_FIXED');
      expect((await post({ name: 'Ohio', parent_type_key: 'state_income_tax', line_group: 'earnings' })).body.code).toBe('CATEGORY_GROUP_MISMATCH');
      const ohio = parsed(paycheckCategoryNodeSchema, await post({ name: 'Ohio', parent_type_key: 'state_income_tax' }).expect(201));
      // Under the ledger's type; a detail has no details of its own.
      const plan = parsed(paycheckCategoryNodeSchema, await post({ name: 'Plan A', parent_uuid: pension.uuid }).expect(201));
      expect(plan).toMatchObject({ effective_treatment: 'pre_tax', parent: { key: null, uuid: pension.uuid }, path: 'Retirement › Pension › Plan A' });
      const deeper = await post({ name: 'Deeper', parent_uuid: plan.uuid });
      expect(deeper.status).toBe(400);
      expect(deeper.body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'parent_uuid' });
      expect((await post({ name: 'Theirs', parent_uuid: othersCategory.uuid })).body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'parent_uuid' });

      // The tree shows them in place.
      const nodes = await tree();
      const at = (uuid: string | null) => nodes.findIndex((n) => n.uuid === uuid);
      expect(at(ppo.uuid)).toBe(nodes.findIndex((n) => n.key === 'medical') + 1);
      expect(at(plan.uuid)).toBe(at(pension.uuid) + 1);
      expect(nodes[at(ohio.uuid) - 1]?.key).toBe('state_income_tax');
    });

    it('renames, changes a treatment, and moves a detail within its group only', async () => {
      const post = (body: object) => request(app).post('/api/paycheck-categories').send(body);
      const put = (uuid: string | null, body: object) => request(app).put(`/api/paycheck-categories/${uuid}`).send(body);
      const tips = parsed(paycheckCategoryNodeSchema, await post({ name: 'Tips', line_group: 'earnings' }).expect(201));
      const detail = parsed(paycheckCategoryNodeSchema, await post({ name: 'Cash tips', parent_uuid: tips.uuid }).expect(201));
      expect(parsed(paycheckCategoryNodeSchema, await put(detail.uuid, { name: 'Card tips' }).expect(200)).name).toBe('Card tips');
      const moved = parsed(paycheckCategoryNodeSchema, await put(detail.uuid, { parent_type_key: 'other_earnings' }).expect(200));
      expect(moved).toMatchObject({ parent: { key: 'other_earnings', uuid: null }, path: 'Earnings › Other earnings › Card tips' });
      expect((await put(detail.uuid, { parent_type_key: 'bonus', tax_treatment: 'pre_tax' })).body.code).toBe('VALIDATION_ERROR');
      expect((await put(detail.uuid, { parent_type_key: 'medicare' })).body.code).toBe('CATEGORY_GROUP_MISMATCH');
      expect((await put(tips.uuid, { parent_type_key: 'bonus' })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'parent_type_key' });
      const union = parsed(paycheckCategoryNodeSchema, await post({ name: 'Local 12', parent_type_key: 'union_dues' }).expect(201));
      expect(parsed(paycheckCategoryNodeSchema, await put(union.uuid, { tax_treatment: 'pre_tax' }).expect(200))).toMatchObject({ tax_treatment: 'pre_tax', effective_treatment: 'pre_tax' });
      const hsa = parsed(paycheckCategoryNodeSchema, await post({ name: 'Family HSA', parent_type_key: 'hsa' }).expect(201));
      expect((await put(hsa.uuid, { tax_treatment: 'after_tax' })).body.code).toBe('CATEGORY_TREATMENT_FIXED');
      const charityType = parsed(paycheckCategoryNodeSchema, await post({ name: 'Giving', line_group: 'other_deductions', tax_treatment: 'after_tax' }).expect(201));
      expect((await put(charityType.uuid, { tax_treatment: null })).body.code).toBe('CATEGORY_TREATMENT_REQUIRED');
      expect((await put(`${'0'.repeat(8)}-0000-7000-8000-000000000000`, { name: 'x' })).status).toBe(404);
    });

    it('refuses deleting one in use, and merges it into another of its group', async () => {
      const post = (body: object) => request(app).post('/api/paycheck-categories').send(body);
      const legacy = parsed(paycheckCategoryNodeSchema, await post({ name: 'Old medical', parent_type_key: 'medical' }).expect(201));
      const paycheck = await create(stub('2026-07-10', { gross_pay: '100.00', net_pay: '90.00', lines: [line('regular_pay', '100.00'), { category_uuid: legacy.uuid, description: 'OLD MED', amount: '-10.00' }] }));
      expect(paycheck.lines[1]?.category).toMatchObject({ uuid: legacy.uuid, key: null, type_name: 'Medical', detail_name: 'Old medical', effective_treatment: 'pre_tax' });
      const inUse = await request(app).delete(`/api/paycheck-categories/${legacy.uuid}`);
      expect(inUse.status).toBe(409);
      expect(inUse.body).toMatchObject({ code: 'CATEGORY_IN_USE', line_count: 1, detail_count: 0 });
      expect((await request(app).post(`/api/paycheck-categories/${legacy.uuid}/merge`).send({ type_key: 'federal_income_tax' })).body.code).toBe('CATEGORY_GROUP_MISMATCH');
      expect((await request(app).post(`/api/paycheck-categories/${legacy.uuid}/merge`).send({ category_uuid: legacy.uuid })).body.code).toBe('VALIDATION_ERROR');
      const merged = await request(app).post(`/api/paycheck-categories/${legacy.uuid}/merge`).send({ type_key: 'vision' }).expect(200);
      expect(merged.body).toEqual({ merged: true, lines_moved: 1, rules_moved: 1 });
      const after = parsed(paycheckResponseSchema, await request(app).get(`/api/paychecks/${paycheck.uuid}`).expect(200));
      expect(after.lines[1]?.category).toMatchObject({ key: 'vision', uuid: null });
      expect((await request(app).get('/api/paycheck-categories')).body.categories.some((n: PaycheckCategoryNode) => n.uuid === legacy.uuid)).toBe(false);
      // A type with details: delete or merge them first.
      const type = parsed(paycheckCategoryNodeSchema, await post({ name: 'Stipends', line_group: 'earnings' }).expect(201));
      await post({ name: 'Phone', parent_uuid: type.uuid }).expect(201);
      expect((await request(app).delete(`/api/paycheck-categories/${type.uuid}`)).body).toMatchObject({ code: 'CATEGORY_IN_USE', detail_count: 1 });
      expect((await request(app).post(`/api/paycheck-categories/${type.uuid}/merge`).send({ type_key: 'other_earnings' })).body.code).toBe('CATEGORY_IN_USE');
      const unused = parsed(paycheckCategoryNodeSchema, await post({ name: 'Unused', line_group: 'earnings' }).expect(201));
      expect((await request(app).delete(`/api/paycheck-categories/${unused.uuid}`).expect(200)).body).toEqual({ deleted: true });
    });

    it('is a ledger admin’s to change, and a member’s to read', async () => {
      await asMember(request(app).get('/api/paycheck-categories')).expect(200);
      const refused = await asMember(request(app).post('/api/paycheck-categories').send({ name: 'Nope', line_group: 'earnings' }));
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('TENANT_ADMIN_REQUIRED');
      const node = (await tree()).find((n) => !n.builtin);
      for (const req of [
        request(app).put(`/api/paycheck-categories/${node?.uuid}`).send({ name: 'Nope' }),
        request(app).delete(`/api/paycheck-categories/${node?.uuid}`),
        request(app).post(`/api/paycheck-categories/${node?.uuid}/merge`).send({ type_key: 'bonus' }),
      ]) {
        expect((await asMember(req)).status).toBe(403);
      }
      // Members file lines, and make rules, under the built-in types.
      await asMember(request(app).post('/api/paychecks').send(stub('2026-07-24'))).expect(201);
    });

    it('is checked by the database too: depth, group and treatment', async () => {
      const client = await tenant.pool.connect();
      try {
        const type = (await client.query(`INSERT INTO paycheck_categories (line_group, name) VALUES ('earnings', 'Db type') RETURNING id`)).rows[0].id;
        const detail = (await client.query(`INSERT INTO paycheck_categories (line_group, name, parent_id) VALUES ('earnings', 'Db detail', $1) RETURNING id`, [type])).rows[0].id;
        const refused = (text: string, params: unknown[], constraint: string) => expect(client.query(text, params)).rejects.toMatchObject({ code: '23514', constraint });
        await refused(`INSERT INTO paycheck_categories (line_group, name, parent_id) VALUES ('earnings', 'Too deep', $1)`, [detail], 'paycheck_categories_tree');
        await refused(`INSERT INTO paycheck_categories (line_group, name, parent_id) VALUES ('taxes', 'Wrong group', $1)`, [type], 'paycheck_categories_tree');
        await refused(`UPDATE paycheck_categories SET line_group = 'taxes' WHERE id = $1`, [type], 'paycheck_categories_tree');
        await refused(`UPDATE paycheck_categories SET builtin_parent = 'bonus' WHERE id = $1`, [type], 'paycheck_categories_tree');
        await refused(`INSERT INTO paycheck_categories (line_group, name, builtin_parent) VALUES ('taxes', 'Wrong key', 'bonus')`, [], 'paycheck_categories_builtin_group_check');
        await refused(`INSERT INTO paycheck_categories (line_group, name) VALUES ('retirement', 'No treatment')`, [], 'paycheck_categories_type_treatment_check');
        await refused(`INSERT INTO paycheck_categories (line_group, name, tax_treatment) VALUES ('taxes', 'Treated tax', 'pre_tax')`, [], 'paycheck_categories_treatment_group_check');
        await refused(`INSERT INTO paycheck_categories (line_group, name, builtin_parent, tax_treatment) VALUES ('retirement', 'Fixed', 'roth_401k', 'pre_tax')`, [], 'paycheck_categories_treatment_fixed_check');
        // A line under a row is in the row's group.
        const paycheck = (await client.query(`SELECT id FROM paychecks LIMIT 1`)).rows[0].id;
        await refused(`INSERT INTO paycheck_lines (paycheck_id, line_group, category_id, amount) VALUES ($1, 'taxes', $2, 0)`, [paycheck, type], 'paycheck_lines_category_group');
        await client.query('DELETE FROM paycheck_categories WHERE id IN ($1, $2)', [detail, type]);
      } finally {
        client.release();
      }
    });
  });

  describe('category rules', () => {
    it('are made the first time a description is filed, and not rewritten by a line filed differently', async () => {
      const rules = parsed(ruleListSchema, await request(app).get(`/api/paycheck-category-rules?employer=${employer}`).expect(200)).rules;
      const byText = new Map(rules.map((r) => [r.match_text, r]));
      // "MED  PRETAX" compared as "med pretax".
      expect(byText.get('med pretax')?.category).toMatchObject({ key: 'medical' });
      expect(byText.get('fed wh')?.category.key).toBe('federal_income_tax');
      expect(byText.get('fed wh')?.employer).toEqual({ uuid: employer, name: 'Acme Corp' });
      // A later paycheck files "FED WH" under state tax: the rule stays.
      await create(stub('2026-08-07', { lines: stub('x').lines.map((l) => (l.description === 'FED WH' ? { ...l, type_key: 'state_income_tax' } : l)) }));
      const after = parsed(ruleListSchema, await request(app).get(`/api/paycheck-category-rules?employer=${employer}`).expect(200)).rules;
      expect(after.find((r) => r.match_text === 'fed wh')?.category.key).toBe('federal_income_tax');
      // Another employer's lines make its own.
      const side = parsed(ruleListSchema, await request(app).get(`/api/paycheck-category-rules?employer=${employer2}`).expect(200)).rules;
      expect(side.every((r) => r.employer.uuid === employer2)).toBe(true);
      expect(side.length).toBeGreaterThan(0);
      const all = parsed(ruleListSchema, await request(app).get('/api/paycheck-category-rules').expect(200)).rules;
      expect(all.length).toBe(after.length + side.length);
    });

    it('are made, changed and deleted on purpose, one per employer and description', async () => {
      const made = parsed(paycheckCategoryRuleResponseSchema, await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: ' Union   DUES ', type_key: 'union_dues' }).expect(201));
      expect(made).toMatchObject({ match_text: 'union dues', category: { key: 'union_dues', path: 'Other deductions › Union dues', effective_treatment: 'after_tax' } });
      const twice = await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: 'UNION DUES', type_key: 'charity' });
      expect(twice.status).toBe(409);
      expect(twice.body).toMatchObject({ code: 'RULE_EXISTS', uuid: made.uuid });
      expect((await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: othersEmployer.uuid, description: 'X', type_key: 'bonus' })).body).toMatchObject({
        code: 'INVALID_REFERENCE',
        field: 'employer_uuid',
      });
      expect((await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: 'X', category_uuid: othersCategory.uuid })).body.code).toBe('INVALID_REFERENCE');
      const changed = parsed(paycheckCategoryRuleResponseSchema, await request(app).put(`/api/paycheck-category-rules/${made.uuid}`).send({ type_key: 'garnishment' }).expect(200));
      expect(changed.category.key).toBe('garnishment');
      expect((await request(app).delete(`/api/paycheck-category-rules/${made.uuid}`).expect(200)).body).toEqual({ deleted: true });
      expect((await request(app).delete(`/api/paycheck-category-rules/${made.uuid}`)).status).toBe(404);
      expect((await request(app).put(`/api/paycheck-category-rules/${made.uuid}`).send({ type_key: 'bonus' })).status).toBe(404);
    });
  });

  describe('employers and people', () => {
    it('names an employer once, archives one with paychecks, and deletes one without', async () => {
      expect((await request(app).post('/api/employers').send({ name: ' ACME corp ' })).body.code).toBe('EMPLOYER_NAME_TAKEN');
      const list = parsed(employerListSchema, await request(app).get('/api/employers').expect(200)).employers;
      expect(list.find((e) => e.uuid === employer)).toMatchObject({ name: 'Acme Corp', notes: 'Biweekly', archived: false });
      expect(list.find((e) => e.uuid === employer)?.paycheck_count).toBeGreaterThan(0);
      const refused = await request(app).delete(`/api/employers/${employer2}`);
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('EMPLOYER_HAS_PAYCHECKS');
      const archived = parsed(employerResponseSchema, await request(app).put(`/api/employers/${employer2}`).send({ archived: true, notes: 'Ended' }).expect(200));
      expect(archived).toMatchObject({ archived: true, notes: 'Ended', name: 'Side Gig LLC' });
      expect(parsed(employerListSchema, await request(app).get('/api/employers').expect(200)).employers.some((e) => e.uuid === employer2)).toBe(false);
      expect(parsed(employerListSchema, await request(app).get('/api/employers?include_archived=true').expect(200)).employers.some((e) => e.uuid === employer2)).toBe(true);
      expect((await request(app).put(`/api/employers/${employer2}`).send({ name: 'acme CORP' })).body.code).toBe('EMPLOYER_NAME_TAKEN');
      await request(app).put(`/api/employers/${employer2}`).send({ archived: false }).expect(200);
      const spare = parsed(employerResponseSchema, await request(app).post('/api/employers').send({ name: 'Spare' }).expect(201));
      await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: spare.uuid, description: 'BONUS', type_key: 'bonus' }).expect(201);
      expect((await request(app).delete(`/api/employers/${spare.uuid}`).expect(200)).body).toEqual({ deleted: true });
      expect((await request(app).put(`/api/employers/${spare.uuid}`).send({ name: 'Gone' })).status).toBe(404);
    });

    it('keeps a person who has paychecks', async () => {
      const res = await request(app).delete(`/api/household-people/${person2.uuid}`);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('PERSON_HAS_PAYCHECKS');
    });
  });

  describe('documents', () => {
    const pdf = Buffer.from('%PDF-1.4 a paystub');
    // Every file this sends is named with this run's mark: other files' tests upload at the same time.
    const MARK = `pc${process.pid}${Date.now().toString(36)}`;
    const named = (name: string) => `${MARK}-${name}`;
    const binary = (req: request.Test) =>
      req.buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      });

    it('attaches a stub as a form and as base64, checks its bytes, lists and removes it', async () => {
      const paycheck = await create(stub('2026-09-04'));
      const form = await request(app)
        .post(`/api/paychecks/${paycheck.uuid}/attachments`)
        .field('name', 'September stub')
        .field('notes', 'From the portal')
        .attach('attachments', pdf, named('stub-2026-09-04.pdf'));
      expect(form.status, JSON.stringify(form.body)).toBe(201);
      const uploaded = parsed(attachmentUploadResponseSchema, form).attachments;
      expect(uploaded).toEqual([expect.objectContaining({ name: 'September stub', notes: 'From the portal', original_filename: named('stub-2026-09-04.pdf'), mime_type: 'application/pdf' })]);
      written.push(...uploaded.map((a) => a.safe_filename));
      const base64 = await request(app)
        .post(`/api/paychecks/${paycheck.uuid}/attachments/base64`)
        .send({ file_name: named('stub-copy.pdf'), content_base64: pdf.toString('base64'), notes: 'From the agent' });
      expect(base64.status, JSON.stringify(base64.body)).toBe(201);
      const attached = parsed(attachmentUploadResponseSchema, base64).attachments;
      written.push(...attached.map((a) => a.safe_filename));
      expect(attached[0]).toMatchObject({ name: named('stub-copy.pdf'), original_filename: named('stub-copy.pdf'), notes: 'From the agent', file_size: pdf.length });
      expect(await fsp.readFile(path.join(UPLOAD_DIR, attached[0]?.safe_filename ?? ''))).toEqual(pdf);

      const listed = parsed(attachmentListResponseSchema, await request(app).get(`/api/paychecks/${paycheck.uuid}/attachments`).expect(200)).attachments;
      expect(listed.map((a) => a.uuid)).toEqual([attached[0]?.uuid, uploaded[0]?.uuid]);
      expect(parsed(paycheckResponseSchema, await request(app).get(`/api/paychecks/${paycheck.uuid}`).expect(200)).attachment_count).toBe(2);
      const download = await binary(request(app).get(`/api/attachments/file/${attached[0]?.uuid}`)).expect(200);
      expect((download.body as Buffer).equals(pdf)).toBe(true);

      // Bytes that aren't what the name says, a kind uploads don't take, text that isn't base64, too large.
      const lying = await request(app).post(`/api/paychecks/${paycheck.uuid}/attachments/base64`).send({ file_name: named('stub.pdf'), content_base64: Buffer.from('<html>').toString('base64') });
      expect(lying.status).toBe(400);
      expect(lying.body.code).toBe('UPLOAD_REJECTED');
      expect((await request(app).post(`/api/paychecks/${paycheck.uuid}/attachments/base64`).send({ file_name: named('stub.svg'), content_base64: pdf.toString('base64') })).body.code).toBe('UPLOAD_REJECTED');
      expect((await request(app).post(`/api/paychecks/${paycheck.uuid}/attachments/base64`).send({ file_name: named('stub.pdf'), content_base64: 'not base64!' })).body.code).toBe('UPLOAD_REJECTED');
      const formLying = await request(app).post(`/api/paychecks/${paycheck.uuid}/attachments`).attach('attachments', Buffer.from('<html>'), named('stub.pdf'));
      expect(formLying.body.code).toBe('UPLOAD_REJECTED');
      const none = await request(app).post(`/api/paychecks/${paycheck.uuid}/attachments`).attach('attachments', pdf, named('stub.svg'));
      expect(none.status).toBe(400);
      // Another ledger's paycheck, or none: nothing is written.
      const missing = `${'0'.repeat(8)}-0000-7000-8000-000000000000`;
      expect((await request(app).post(`/api/paychecks/${missing}/attachments`).attach('attachments', pdf, named('stub.pdf'))).status).toBe(404);
      expect((await request(app).post(`/api/paychecks/not-a-uuid/attachments`).attach('attachments', pdf, named('stub.pdf'))).status).toBe(404);
      expect((await request(app).post(`/api/paychecks/${missing}/attachments/base64`).send({ file_name: named('stub.pdf'), content_base64: pdf.toString('base64') })).status).toBe(404);
      expect((await request(app).get(`/api/paychecks/${missing}/attachments`)).status).toBe(404);
      const temporary = (await fsp.readdir(UPLOAD_DIR)).filter((f) => f.includes(MARK) && !written.includes(f));
      expect(temporary).toEqual([]);

      // Deleting the paycheck takes its documents, files and all.
      await request(app).delete(`/api/paychecks/${paycheck.uuid}`).expect(200);
      for (const file of [...uploaded, ...attached]) {
        await expect(fsp.stat(path.join(UPLOAD_DIR, file.safe_filename))).rejects.toMatchObject({ code: 'ENOENT' });
      }
    });

    it('refuses a decoded file over 5 MB', async () => {
      const paycheck = await create(stub('2026-09-18'));
      const big = Buffer.alloc(5 * 1024 * 1024 + 3, 32);
      big.write('%PDF-1.4');
      // Past the test app's 1 MB parser: the route's own reads up to 8 MB (the app's skips it).
      const local = express();
      local.use(tenant.context());
      local.use('/api/paychecks', ids(createPaychecksRoutes()));
      local.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
      const res = await request(local).post(`/api/paychecks/${paycheck.uuid}/attachments/base64`).send({ file_name: named('big.pdf'), content_base64: big.toString('base64') });
      expect(res.status).toBe(413);
      expect(res.body.code).toBe('UPLOAD_REJECTED');
    });
  });

  describe('another ledger', () => {
    it('sees none of these paychecks, employers, categories or rules', async () => {
      const theirs = express();
      theirs.use(express.json());
      theirs.use(other.context());
      theirs.use('/api/paychecks', ids(createPaychecksRoutes()));
      theirs.use('/api/employers', ids(createEmployersRoutes()));
      theirs.use('/api/paycheck-categories', ids(createPaycheckCategoriesRoutes()));
      theirs.use('/api/paycheck-category-rules', ids(createPaycheckCategoryRulesRoutes()));
      theirs.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
      const mine = parsed(paycheckListResponseSchema, await request(app).get('/api/paychecks?limit=1').expect(200)).paychecks[0];
      expect((await request(theirs).get('/api/paychecks')).body).toEqual({ paychecks: [], pagination: { page: 1, limit: 50, total: 0 } });
      expect((await request(theirs).get(`/api/paychecks/${mine?.uuid}`)).status).toBe(404);
      expect((await request(theirs).delete(`/api/paychecks/${mine?.uuid}`)).status).toBe(404);
      expect((await request(theirs).get('/api/employers')).body.employers.map((e: { name: string }) => e.name)).toEqual(['Their employer']);
      expect((await request(theirs).get('/api/paycheck-category-rules')).body).toEqual({ rules: [] });
      const nodes = (await request(theirs).get('/api/paycheck-categories')).body.categories as PaycheckCategoryNode[];
      expect(nodes.filter((n) => !n.builtin).map((n) => n.name)).toEqual(['Their earnings']);
      expect((await request(theirs).get('/api/paychecks/summary')).body.periods).toEqual([]);
    });
  });

  // Sam's paychecks from Side Gig LLC, in 2028: apart from every figure above.
  describe('what a write never fails on', () => {
    const sams = (pay_date: string, overrides: Record<string, unknown> = {}) =>
      stub(pay_date, { person_uuid: person2.uuid, employer_uuid: employer2, gross_pay: '100.00', net_pay: '100.00', lines: [line('regular_pay', '100.00', { description: 'SALARY' })], ...overrides });

    it('files a description that lower-cases past 200 characters, its rule comparing the first 200', async () => {
      // 200 characters, 400 once lower case ("İ" is "i" and a combining dot).
      const long = 'İ'.repeat(200);
      expect(long.toLowerCase().length).toBe(400);
      const paycheck = await create(sams('2028-01-07', { lines: [line('regular_pay', '100.00', { description: long })] }));
      expect(paycheck.lines[0]?.description).toBe(long);
      const rules = parsed(ruleListSchema, await request(app).get(`/api/paycheck-category-rules?employer=${employer2}`).expect(200)).rules;
      const rule = rules.find((r) => r.match_text === paycheckMatchText(long));
      expect(rule?.match_text.length).toBe(200);
      expect(rule?.match_text).toBe(long.toLowerCase().slice(0, 200));
      // The rules route reads it the same: that rule is there.
      const again = await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: long, type_key: 'bonus' });
      expect(again.status, JSON.stringify(again.body)).toBe(409);
      expect(again.body).toMatchObject({ code: 'RULE_EXISTS', uuid: rule?.uuid });
      const other = parsed(paycheckCategoryRuleResponseSchema, await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: `B${long.slice(1)}`, type_key: 'bonus' }).expect(201));
      expect(other.match_text).toBe(paycheckMatchText(`B${long.slice(1)}`));
      expect([...other.match_text].length).toBeLessThanOrEqual(200);
      // And beside another in bulk: both saved.
      const bulk = parsed(paycheckBulkResponseSchema, await request(app).post('/api/paychecks/bulk').send({ paychecks: [sams('2028-01-21', { lines: [line('regular_pay', '100.00', { description: `C${long.slice(1)}` })] }), sams('2028-02-04')] }).expect(200));
      expect(bulk).toMatchObject({ created: 2, exists: 0, refused: 0 });
    });

    it('refuses a negative rate, as the form does, and takes negative hours (a reversal)', async () => {
      const negative = await request(app).post('/api/paychecks').send(sams('2028-06-09', { lines: [line('regular_pay', '100.00', { hours: '4', rate: '-25.0000' })] }));
      expect(negative.status).toBe(400);
      expect(negative.body).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ field: 'lines.0.rate', message: expect.stringMatching(/never negative/) }] });
      const bulk = await request(app).post('/api/paychecks/bulk').send({ paychecks: [sams('2028-06-09', { lines: [line('regular_pay', '100.00', { rate: -1 })] })] });
      expect(bulk.status).toBe(400);
      const reversal = await create(sams('2028-06-09', { gross_pay: '-50.00', net_pay: '-50.00', lines: [line('regular_pay', '-50.00', { hours: '-2', rate: '25' })] }));
      expect(reversal.lines[0]).toMatchObject({ hours: -2, rate: 25, amount: -50 });
      const zero = await create(sams('2028-06-23', { lines: [line('regular_pay', '100.00', { rate: '0' })] }));
      expect(zero.lines[0]?.rate).toBe(0);
    });

    it('refuses a text too long for its column rather than failing', async () => {
      const employerId = (await tenant.pool.query('SELECT id FROM employers WHERE uuid = $1', [employer2])).rows[0].id as number;
      const write = withTenant(tenant.tenantId, () =>
        refusingTextTooLong(() => getDb().insertInto('paycheck_category_rules').values({ employer_id: employerId, match_text: 'x'.repeat(201), builtin_type: 'bonus' }).execute()),
      );
      await expect(write).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    });

    it('refuses only the bulk row whose value the database refuses, and keeps the others', async () => {
      // A NUL can't be stored in text (the app refuses one before any route; this app doesn't).
      const res = await request(app)
        .post('/api/paychecks/bulk')
        .send({ paychecks: [sams('2028-02-18'), sams('2028-03-03', { lines: [line('regular_pay', '100.00', { description: 'NUL\u0000HERE' })] }), sams('2028-03-17')] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const answer = parsed(paycheckBulkResponseSchema, res);
      expect(answer.results.map((r) => [r.status, r.code])).toEqual([
        ['created', null],
        ['refused', 'PAYCHECK_NOT_SAVED'],
        ['created', null],
      ]);
      expect(answer.results[1]?.error).not.toMatch(/byte|encoding|0x00/i);
      expect((await tenant.pool.query(`SELECT pay_date FROM paychecks WHERE person_id = $1 AND pay_date BETWEEN '2028-02-18' AND '2028-03-17' ORDER BY pay_date`, [person2.id])).rows.map((r) => r.pay_date)).toEqual(['2028-02-18', '2028-03-17']);
    });

    it('answers a re-run import’s paycheck as there, though its category and its deposit are gone since', async () => {
      const night = parsed(paycheckCategoryNodeSchema, await request(app).post('/api/paycheck-categories').send({ name: 'Night shift', line_group: 'earnings' }).expect(201));
      const account = await one(tenant, `SELECT id, uuid FROM accounts WHERE name = 'Checking'`);
      const deposit = await one(tenant, `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 100.00, '2028-03-31', 'income', 'SIDE GIG') RETURNING id, uuid`, [account.id]);
      const row = sams('2028-03-31', { lines: [{ category_uuid: night.uuid, description: 'NIGHT', amount: '100.00' }], deposit_transaction_uuids: [deposit.uuid] });
      const first = parsed(paycheckBulkResponseSchema, await request(app).post('/api/paychecks/bulk').send({ paychecks: [row] }).expect(200));
      expect(first).toMatchObject({ created: 1 });
      // The deposit's transaction is deleted, and the category merged into Regular pay.
      await tenant.pool.query('DELETE FROM transactions WHERE id = $1', [deposit.id]);
      await request(app).post(`/api/paycheck-categories/${night.uuid}/merge`).send({ type_key: 'regular_pay' }).expect(200);
      const again = parsed(paycheckBulkResponseSchema, await request(app).post('/api/paychecks/bulk').send({ paychecks: [row] }).expect(200));
      expect(again).toMatchObject({ created: 0, exists: 1, refused: 0 });
      expect(again.results[0]?.uuid).toBe(first.results[0]?.uuid);
      const single = await request(app).post('/api/paychecks').send(row);
      expect(single.status).toBe(409);
      expect(single.body).toMatchObject({ code: 'DUPLICATE_PAYCHECK', uuid: first.results[0]?.uuid });
    });

    it('keeps a paycheck’s sequence on a PUT that leaves it out', async () => {
      const second = await create(sams('2028-04-14', { sequence: 2 }));
      expect(second.sequence).toBe(2);
      const kept = parsed(paycheckResponseSchema, await request(app).put(`/api/paychecks/${second.uuid}`).send(sams('2028-04-14', { notes: 'Kept' })).expect(200));
      expect(kept).toMatchObject({ sequence: 2, notes: 'Kept' });
      const changed = parsed(paycheckResponseSchema, await request(app).put(`/api/paychecks/${second.uuid}`).send(sams('2028-04-14', { sequence: 3 })).expect(200));
      expect(changed.sequence).toBe(3);
    });

    it('checks the totals at COMMIT under the paycheck’s own ledger, whatever ledger is set by then', async () => {
      const client = await tenant.pool.connect();
      try {
        const employerId = (await client.query('SELECT id FROM employers WHERE uuid = $1', [employer2])).rows[0].id;
        const unbalanced = () => client.query(`INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay) VALUES ($1, $2, '2028-05-12', 100.00, 90.00)`, [person2.id, employerId]);
        // Another ledger set before COMMIT: its rows hide this one, which is refused all the same.
        await client.query('BEGIN');
        await unbalanced();
        await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(other.tenantId)]);
        await expect(client.query('COMMIT')).rejects.toMatchObject({ code: '23514', constraint: 'paychecks_totals' });
        // No ledger set: refused.
        await client.query('BEGIN');
        await unbalanced();
        await client.query(`SELECT set_config('app.current_tenant_id', '', true)`);
        await expect(client.query('COMMIT')).rejects.toThrow(/tenant/);
        expect((await client.query(`SELECT count(*)::int AS n FROM paychecks WHERE pay_date = '2028-05-12'`)).rows[0].n).toBe(0);
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    });

    it('says category and subcategory in its refusals', async () => {
      const post = (body: object) => request(app).post('/api/paycheck-categories').send(body);
      const allowances = parsed(paycheckCategoryNodeSchema, await post({ name: 'Allowances', line_group: 'earnings' }).expect(201));
      const car = parsed(paycheckCategoryNodeSchema, await post({ name: 'Car', parent_uuid: allowances.uuid }).expect(201));
      const answers = [
        await request(app).delete(`/api/paycheck-categories/${allowances.uuid}`),
        await post({ name: 'Cafeteria', line_group: 'health_benefits' }),
        await post({ name: 'Mine', parent_type_key: 'roth_401k', tax_treatment: 'pre_tax' }),
        await post({ name: 'Deeper', parent_uuid: car.uuid }),
        await request(app).put(`/api/paycheck-categories/${allowances.uuid}`).send({ parent_type_key: 'bonus' }),
        await post({ name: 'Nowhere' }),
        await request(app).post('/api/paychecks').send(sams('2028-05-26', { lines: [{ type_key: 'regular_pay', category_uuid: car.uuid, amount: '100.00' }] })),
      ];
      for (const res of answers) {
        expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
        // What a person reads: the message, and each field's.
        const text = [res.body.message, ...((res.body.details ?? []) as { message: string }[]).map((d) => d.message)].join(' ');
        expect(text).toMatch(/categor/i);
        expect(text).not.toMatch(/\b(type|types|detail|details)\b/i);
      }
    });
  });
});
