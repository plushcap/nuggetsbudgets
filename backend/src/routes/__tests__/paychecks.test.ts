import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { promises as fsp } from 'fs';
import {
  PAYCHECK_CATEGORY_DEFAULTS,
  answerProblem,
  attachmentListResponseSchema,
  attachmentUploadResponseSchema,
  employerResponseSchema,
  paycheckBulkResponseSchema,
  paycheckCategoryMergeResponseSchema,
  paycheckCategoryNodeSchema,
  paycheckCategoryRuleResponseSchema,
  paycheckCategoryTreeSchema,
  paycheckGroupNodeSchema,
  paycheckListResponseSchema,
  paycheckMatchText,
  paycheckReportSchema,
  paycheckResponseSchema,
  paycheckRestoreDefaultsResponseSchema,
  type PaycheckGroupNode,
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
import { createTestTenant, paycheckCategoryIds, type TestTenant } from '../../test/testTenant.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { UPLOAD_DIR } from '../../services/attachments/AttachmentService.js';
import { refusingTextTooLong } from '../../services/paychecks/PaycheckError.js';
import { getDb, withTenant } from '../../db/withTenant.js';

/**
 * Paychecks through their routes (services/paychecks): a paycheck and its line items, their
 * totals by each line item's group's effect (checked by the service first, and by the database
 * at COMMIT), the bulk import and its re-run, references to another ledger's rows refused, hours
 * only under a group that adds to gross pay, the ledger's own groups and categories (seeded with
 * the defaults; created, changed, moved, merged, reordered, deleted, restored) and their rules
 * in the service and the database, the category rules a line item makes, deposits, documents,
 * the summary, and the person and employer a paycheck keeps; and what a write never fails on (a
 * description that lower-cases past its rule's column, a bulk row the database refuses, a re-run
 * after a deposit or a category has gone, a PUT without a sequence, a ledger switched before
 * COMMIT). Made-up figures.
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
  let othersGroup: Ref;
  /** This ledger's default categories and groups, by default_key. */
  let defaults: Map<string, { id: number; uuid: string; effect: string }>;
  const written: string[] = [];
  const one = async (on: TestTenant, text: string, params: unknown[] = []) => (await on.pool.query(text, params)).rows[0] as Ref;

  const asMember = (req: request.Test) => req.set('x-test-role', 'member');
  /** The uuid of this ledger's default group or category `key`. */
  const cat = (key: string): string => {
    const found = defaults.get(key);
    if (!found) throw new Error(`No default ${key}`);
    return found.uuid;
  };

  const line = (key: string, amount: string, extra: Record<string, unknown> = {}): { category_uuid: string; amount: string; description?: string } & Record<string, unknown> => ({
    category_uuid: cat(key),
    amount,
    ...extra,
  });
  /** A biweekly stub: 3,000.00 regular pay, 80 hours at 37.50; 450 federal, 186 Social Security, 43.50 Medicare, 300 traditional 401(k), 120 medical; a 150 match. */
  const stub = (pay_date: string, overrides: Record<string, unknown> = {}) => ({
    person_uuid: person.uuid,
    employer_uuid: employer,
    pay_date,
    period_start: '2026-05-31',
    period_end: '2026-06-13',
    gross_pay: '3000.00',
    net_pay: '1900.50',
    line_items: [
      line('regular_pay', '3000.00', { description: 'REGULAR', hours: '80.00', rate: '37.5000', ytd_amount: '36000.00' }),
      line('federal_income_tax', '-450.00', { description: 'FED WH' }),
      line('social_security', '-186.00', { description: 'SOC SEC' }),
      line('medicare', '-43.50', { description: 'MEDICARE' }),
      line('pretax_retirement_deferral', '-300.00', { description: '401K PRETAX' }),
      line('medical', '-120.00', { description: 'MED  PRETAX' }),
      line('employer_retirement_match', '150.00', { description: 'ER MATCH' }),
    ],
    ...overrides,
  });
  /** A stub's totals by group, as [group name, amount], and by effect. */
  const STUB_TOTALS = [
    ['Earnings', 3000],
    ['Taxes', -679.5],
    ['Retirement', -300],
    ['Health & benefits', -120],
    ['Employer-paid', 150],
  ];
  const STUB_EFFECT_TOTALS = { adds_to_gross: 3000, comes_off_net: -1099.5, no_effect: 150 };
  const totalsOf = (p: { totals: { group: { name: string }; amount: number }[] }) => p.totals.map((t) => [t.group.name, t.amount]);

  const create = async (body: object): Promise<PaycheckResponse> => {
    const res = await request(app).post('/api/paychecks').send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return parsed(paycheckResponseSchema, res);
  };
  const tree = async (): Promise<PaycheckGroupNode[]> => parsed(paycheckCategoryTreeSchema, await request(app).get('/api/paycheck-categories').expect(200)).groups;
  const postCategory = (body: object) => request(app).post('/api/paycheck-categories').send(body);
  const putCategory = (uuid: string, body: object) => request(app).put(`/api/paycheck-categories/${uuid}`).send(body);
  const merge = (uuid: string, into: string) => request(app).post(`/api/paycheck-categories/${uuid}/merge`).send({ into_uuid: into });

  beforeAll(async () => {
    tenant = await createTestTenant('paycheck routes');
    other = await createTestTenant('paycheck routes other');
    defaults = await paycheckCategoryIds(tenant.pool);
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
    othersGroup = await one(other, `SELECT id, uuid FROM paycheck_categories WHERE default_key = 'earnings'`);
    othersCategory = await one(other, `INSERT INTO paycheck_categories (parent_id, name) VALUES ($1, 'Their earnings') RETURNING id, uuid`, [othersGroup.id]);
    const othersAccount = await one(other, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Their checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    othersTransaction = await one(other, `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 10, '2026-06-15', 'income', 'Theirs') RETURNING id, uuid`, [othersAccount.id]);
  });

  afterAll(async () => {
    await Promise.all(written.map((file) => fsp.unlink(path.join(UPLOAD_DIR, file)).catch(() => undefined)));
    await tenant?.cleanup();
    await other?.cleanup();
  });

  describe('a paycheck', () => {
    it('is created with its line items, their categories and groups, and answered whole', async () => {
      const paycheck = await create(stub('2026-01-02'));
      expect(paycheck).toMatchObject({
        person: { uuid: person.uuid, name: 'Alex' },
        employer: { uuid: employer, name: 'Acme Corp' },
        pay_date: '2026-01-02',
        sequence: 1,
        gross_pay: 3000,
        net_pay: 1900.5,
        effect_totals: STUB_EFFECT_TOTALS,
        deposits_total: 0,
        deposit_count: 0,
        attachment_count: 0,
        notes: null,
        deposits: [],
      });
      expect(totalsOf(paycheck)).toEqual(STUB_TOTALS);
      expect(paycheck.totals[0]?.group).toEqual({ uuid: cat('earnings'), name: 'Earnings', effect: 'adds_to_gross' });
      expect(paycheck.line_items.map((l) => [l.category.group.name, l.category.name, l.amount, l.position])).toEqual([
        ['Earnings', 'Regular pay', 3000, 0],
        ['Taxes', 'Federal income tax', -450, 1],
        ['Taxes', 'Social Security', -186, 2],
        ['Taxes', 'Medicare', -43.5, 3],
        ['Retirement', 'Traditional 401(k)/403(b)', -300, 4],
        ['Health & benefits', 'Medical', -120, 5],
        ['Employer-paid', '401(k) match', 150, 6],
      ]);
      expect(paycheck.line_items[0]).toMatchObject({ hours: 80, rate: 37.5, ytd_amount: 36000, description: 'REGULAR' });
      expect(paycheck.line_items[4]?.category).toEqual({
        uuid: cat('pretax_retirement_deferral'),
        name: 'Traditional 401(k)/403(b)',
        path: 'Retirement › Traditional 401(k)/403(b)',
        group: { uuid: cat('retirement'), name: 'Retirement', effect: 'comes_off_net' },
        tax_treatment: 'pre_tax',
        counts_as: 'pretax_retirement_deferral',
      });
      const got = parsed(paycheckResponseSchema, await request(app).get(`/api/paychecks/${paycheck.uuid}`).expect(200));
      expect(got).toEqual(paycheck);
    });

    it('refuses line items that don’t make its gross and net pay, saying what they make', async () => {
      const gross = await request(app).post('/api/paychecks').send(stub('2026-01-03', { gross_pay: '3100.00' }));
      expect(gross.status).toBe(409);
      expect(gross.body).toMatchObject({ code: 'PAYCHECK_TOTALS_MISMATCH', expected_gross_pay: 3000, expected_net_pay: 1900.5, gross_pay: 3100, net_pay: 1900.5 });
      const net = await request(app).post('/api/paychecks').send(stub('2026-01-03', { net_pay: '1900.51' }));
      expect(net.status).toBe(409);
      expect(net.body).toMatchObject({ code: 'PAYCHECK_TOTALS_MISMATCH', expected_net_pay: 1900.5, net_pay: 1900.51 });
      expect(net.body.message).toMatch(/1900\.50, not 1900\.51/);
    });

    it('refuses hours or a rate under a group that doesn’t add to gross pay, and an amount past the cent', async () => {
      const body = stub('2026-01-04');
      body.line_items[1] = line('federal_income_tax', '-450.00', { hours: '1' });
      const hours = await request(app).post('/api/paychecks').send(body);
      expect(hours.status).toBe(400);
      expect(hours.body).toMatchObject({ code: 'HOURS_NOT_ALLOWED', field: 'line_items[1]' });
      const rate = stub('2026-01-04');
      rate.line_items[6] = line('employer_retirement_match', '150.00', { rate: '2.5' });
      expect((await request(app).post('/api/paychecks').send(rate)).body.code).toBe('HOURS_NOT_ALLOWED');
      const cents = stub('2026-01-04', { gross_pay: '3000.001' });
      const res = await request(app).post('/api/paychecks').send(cents);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'INVALID_AMOUNT', field: 'gross_pay' });
    });

    it('files a line item under a category, never a group', async () => {
      const res = await request(app).post('/api/paychecks').send(stub('2026-01-05', { gross_pay: '10.00', net_pay: '10.00', line_items: [{ category_uuid: cat('earnings'), amount: '10.00' }] }));
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'GROUP_NOT_CATEGORY', field: 'line_items[0].category_uuid' });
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
        stub('2026-01-05', { gross_pay: '10.00', net_pay: '10.00', line_items: [{ category_uuid: othersCategory.uuid, amount: '10.00' }] }),
        'line_items[0].category_uuid',
      );
      await refused(stub('2026-01-05', { deposit_transaction_uuids: [deposit1.uuid, othersTransaction.uuid] }), 'deposit_transaction_uuids[1]');
      expect((await other.pool.query('SELECT count(*)::int AS n FROM paychecks')).rows[0].n).toBe(0);
    });

    it('is one per person, employer, pay date and sequence: a second check of the day is sequence 2', async () => {
      const first = await create(stub('2026-01-16'));
      const again = await request(app).post('/api/paychecks').send(stub('2026-01-16'));
      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ code: 'DUPLICATE_PAYCHECK', uuid: first.uuid });
      const bonus = await create(stub('2026-01-16', { sequence: 2, gross_pay: '500.00', net_pay: '400.00', line_items: [line('bonus', '500.00'), line('federal_income_tax', '-100.00')] }));
      expect(bonus.sequence).toBe(2);
      // Another person's, or another employer's, on the same day is another paycheck.
      await create(stub('2026-01-16', { person_uuid: person2.uuid }));
      await create(stub('2026-01-16', { employer_uuid: employer2 }));
    });

    it('is replaced whole by PUT, its identity kept unique', async () => {
      const paycheck = await create(stub('2026-01-30'));
      const put = await request(app)
        .put(`/api/paychecks/${paycheck.uuid}`)
        .send({ ...stub('2026-01-31'), notes: 'Corrected', gross_pay: '1000.00', net_pay: '900.00', line_items: [line('regular_pay', '1000.00', { hours: '20' }), line('state_income_tax', '-100.00', { description: 'OH WH' })] });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      const updated = parsed(paycheckResponseSchema, put);
      expect(updated).toMatchObject({ uuid: paycheck.uuid, pay_date: '2026-01-31', notes: 'Corrected', gross_pay: 1000, net_pay: 900 });
      expect(updated.line_items.map((l) => l.category.name)).toEqual(['Regular pay', 'State income tax']);
      expect(totalsOf(updated)).toEqual([['Earnings', 1000], ['Taxes', -100]]);
      const taken = await request(app).put(`/api/paychecks/${paycheck.uuid}`).send(stub('2026-01-02'));
      expect(taken.status).toBe(409);
      expect(taken.body.code).toBe('DUPLICATE_PAYCHECK');
      expect((await request(app).put(`/api/paychecks/${'0'.repeat(8)}-0000-7000-8000-000000000000`).send(stub('2026-02-01'))).status).toBe(404);
    });

    it('takes its line items replaced or added, with the gross and net pay they make', async () => {
      const paycheck = await create(stub('2026-02-13'));
      const added = await request(app)
        .post(`/api/paychecks/${paycheck.uuid}/line-items`)
        .send({ line_items: [line('dental', '-12.34', { description: 'DENTAL' }), line('overtime', '100.00', { hours: '2', rate: '50' })], gross_pay: '3100.00', net_pay: '1988.16' });
      expect(added.status, JSON.stringify(added.body)).toBe(200);
      const withMore = parsed(paycheckResponseSchema, added);
      expect(withMore.line_items.slice(-2).map((l) => [l.category.name, l.position])).toEqual([['Dental', 7], ['Overtime', 8]]);
      expect(withMore).toMatchObject({ gross_pay: 3100, net_pay: 1988.16 });
      // Added line items that leave the totals as they were: refused, nothing added.
      const wrong = await request(app).post(`/api/paychecks/${paycheck.uuid}/line-items`).send({ line_items: [line('vision', '-5.00')], gross_pay: '3100.00', net_pay: '1988.16' });
      expect(wrong.status).toBe(409);
      expect(wrong.body).toMatchObject({ code: 'PAYCHECK_TOTALS_MISMATCH', expected_net_pay: 1983.16 });
      const replaced = await request(app).put(`/api/paychecks/${paycheck.uuid}/line-items`).send({ line_items: [line('regular_pay', '50.00')], gross_pay: '50.00', net_pay: '50.00' });
      expect(replaced.status).toBe(200);
      expect(parsed(paycheckResponseSchema, replaced).line_items).toHaveLength(1);
    });

    it('is deleted with its line items and deposit links, and its deposits stay', async () => {
      const paycheck = await create(stub('2026-02-27', { deposit_transaction_uuids: [deposit1.uuid] }));
      const res = await request(app).delete(`/api/paychecks/${paycheck.uuid}`).expect(200);
      expect(res.body).toEqual({ deleted: true, uuid: paycheck.uuid });
      expect((await request(app).get(`/api/paychecks/${paycheck.uuid}`)).body.code).toBe('PAYCHECK_NOT_FOUND');
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM paycheck_line_items WHERE paycheck_id NOT IN (SELECT id FROM paychecks)')).rows[0].n).toBe(0);
      expect((await tenant.pool.query('SELECT count(*)::int AS n FROM transactions WHERE id = $1', [deposit1.id])).rows[0].n).toBe(1);
      expect((await request(app).delete(`/api/paychecks/${paycheck.uuid}`)).status).toBe(404);
    });
  });

  describe('the totals, as the database checks them at COMMIT', () => {
    it('refuses a paycheck whose line items don’t add up by their groups’ effects, at COMMIT, and lets one be written header first', async () => {
      const client = await tenant.pool.connect();
      try {
        const employerId = (await client.query('SELECT id FROM employers WHERE uuid = $1', [employer])).rows[0].id;
        const id = (key: string) => defaults.get(key)?.id;
        const insert = async (date: string, gross: string, net: string, lines: Array<[string, string]>) => {
          const p = await client.query(`INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [person.id, employerId, date, gross, net]);
          for (const [key, amount] of lines) {
            await client.query(`INSERT INTO paycheck_line_items (paycheck_id, category_id, amount) VALUES ($1, $2, $3)`, [p.rows[0].id, id(key), amount]);
          }
          return p.rows[0].id as number;
        };
        await client.query('BEGIN');
        // Header, then line items: the check waits for COMMIT, so the header alone isn't refused.
        // The employer's HSA has no effect on pay: it never counts.
        await insert('2027-01-01', '100.00', '90.00', [['regular_pay', '100.00'], ['medicare', '-10.00'], ['employer_hsa', '25.00']]);
        await client.query('COMMIT');
        await client.query('BEGIN');
        await insert('2027-01-02', '100.00', '95.00', [['regular_pay', '100.00'], ['medicare', '-10.00']]);
        await expect(client.query('COMMIT')).rejects.toMatchObject({ code: '23514', constraint: 'paychecks_totals' });
        await client.query('BEGIN');
        const paid = await insert('2027-01-03', '100.00', '100.00', [['regular_pay', '100.00']]);
        await client.query('COMMIT');
        // A line item removed, its amount changed, or moved under a category of another effect, leaves it short: refused too.
        await expect(client.query('UPDATE paycheck_line_items SET amount = 99 WHERE paycheck_id = $1', [paid])).rejects.toMatchObject({ code: '23514', constraint: 'paychecks_totals' });
        await expect(client.query('UPDATE paycheck_line_items SET category_id = $2 WHERE paycheck_id = $1', [paid, id('employer_health_cost')])).rejects.toMatchObject({
          code: '23514',
          constraint: 'paychecks_totals',
        });
        await expect(client.query('UPDATE paychecks SET net_pay = 1 WHERE id = $1', [paid])).rejects.toMatchObject({ code: '23514' });
        await expect(client.query('DELETE FROM paycheck_line_items WHERE paycheck_id = $1', [paid])).rejects.toMatchObject({ code: '23514' });
        // Under a category of the same effect, it still adds up.
        await client.query('UPDATE paycheck_line_items SET category_id = $2 WHERE paycheck_id = $1', [paid, id('overtime')]);
        // The paycheck deleted with its line items is fine.
        await client.query('DELETE FROM paychecks WHERE id = $1', [paid]);
        // A line item is filed under a category, not a group; hours only under a group that adds to gross pay.
        await client.query('BEGIN');
        const header = await insert('2027-01-04', '0.00', '0.00', []);
        await expect(client.query(`INSERT INTO paycheck_line_items (paycheck_id, category_id, amount) VALUES ($1, $2, 0)`, [header, id('earnings')])).rejects.toMatchObject({
          code: '23514',
          constraint: 'paycheck_line_items_category',
        });
        await client.query('ROLLBACK');
        await client.query('BEGIN');
        const hours = await insert('2027-01-05', '0.00', '0.00', []);
        await expect(client.query(`INSERT INTO paycheck_line_items (paycheck_id, category_id, amount, hours) VALUES ($1, $2, 0, 1)`, [hours, id('medicare')])).rejects.toMatchObject({
          constraint: 'paycheck_line_items_hours',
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
      expect(latest.line_items.length).toBeGreaterThan(0);
      const none = await request(app).get(`/api/paychecks/latest?person=${person2.uuid}&employer=${employer2}`);
      expect(none.status).toBe(404);
      expect(none.body.code).toBe('PAYCHECK_NOT_FOUND');
    });

    it('adds the line items up by month or year, group, category and hours', async () => {
      const person3 = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Jo', '1990-01-01', 'partner') RETURNING id, uuid`);
      const mine = (date: string, overrides: Record<string, unknown> = {}) => stub(date, { person_uuid: person3.uuid, ...overrides });
      await create(mine('2025-11-14'));
      await create(mine('2025-12-12'));
      await create(mine('2025-12-26', { gross_pay: '3200.00', net_pay: '2100.50', line_items: [...stub('x').line_items, line('overtime', '200.00', { hours: '4.5', rate: '44.4444' })] }));
      const monthly = parsed(paycheckReportSchema, await request(app).get(`/api/paychecks/summary?person=${person3.uuid}`).expect(200));
      expect(monthly.period).toBe('month');
      expect(monthly.periods.map((p) => [p.period, p.paycheck_count, p.gross_pay, p.net_pay, totalsOf(p), p.effect_totals])).toEqual([
        ['2025-11', 1, 3000, 1900.5, STUB_TOTALS, STUB_EFFECT_TOTALS],
        [
          '2025-12',
          2,
          6200,
          4001,
          [['Earnings', 6200], ['Taxes', -1359], ['Retirement', -600], ['Health & benefits', -240], ['Employer-paid', 300]],
          { adds_to_gross: 6200, comes_off_net: -2199, no_effect: 300 },
        ],
      ]);
      const december = monthly.rows.filter((r) => r.period === '2025-12');
      // In the tree's order: each group's, then each of its categories'.
      expect(december.map((r) => [r.category.path, r.amount, r.hours])).toEqual([
        ['Earnings › Regular pay', 6000, 160],
        ['Earnings › Overtime', 200, 4.5],
        ['Taxes › Federal income tax', -900, null],
        ['Taxes › Social Security', -372, null],
        ['Taxes › Medicare', -87, null],
        ['Retirement › Traditional 401(k)/403(b)', -600, null],
        ['Health & benefits › Medical', -240, null],
        ['Employer-paid › 401(k) match', 300, null],
      ]);
      expect(december[0]?.category).toMatchObject({ uuid: cat('regular_pay'), counts_as: 'regular_pay', group: { name: 'Earnings', effect: 'adds_to_gross' } });
      const yearly = parsed(paycheckReportSchema, await request(app).get(`/api/paychecks/summary?person=${person3.uuid}&period=year&from=2025-12-01`).expect(200));
      expect(yearly.periods).toEqual([expect.objectContaining({ period: '2025', paycheck_count: 2, gross_pay: 6200 })]);
      const nobody = parsed(paycheckReportSchema, await request(app).get(`/api/paychecks/summary?employer=${othersEmployer.uuid}`).expect(200));
      expect(nobody).toEqual({ period: 'month', periods: [], rows: [] });
    });
  });

  describe('the categories', () => {
    it('start as the defaults: groups with their effects, categories with their treatments and counts-as, in order, with line counts', async () => {
      const groups = await tree();
      expect(groups.map((g) => [g.name, g.effect, g.default_key, g.categories.length])).toEqual(
        PAYCHECK_CATEGORY_DEFAULTS.map((g) => [g.name, g.effect, g.default_key, g.categories.length]),
      );
      const health = groups.find((g) => g.default_key === 'health_benefits');
      const medical = health?.categories.find((c) => c.default_key === 'medical');
      expect(medical).toMatchObject({
        level: 'category',
        name: 'Medical',
        path: 'Health & benefits › Medical',
        group: { uuid: health?.uuid, name: 'Health & benefits', effect: 'comes_off_net' },
        tax_treatment: 'pre_tax',
        counts_as: 'health_premium',
      });
      expect(medical?.line_count).toBeGreaterThan(0);
      expect(medical?.rule_count).toBeGreaterThan(0);
      expect(health?.line_count).toBe(health?.categories.reduce((sum, c) => sum + c.line_count, 0));
      const taxes = groups.find((g) => g.default_key === 'taxes');
      expect(taxes?.categories.find((c) => c.default_key === 'federal_income_tax')).toMatchObject({ tax_treatment: null, counts_as: 'federal_income_tax', path: 'Taxes › Federal income tax' });
      expect(groups.flatMap((g) => g.categories).find((c) => c.default_key === 'roth_retirement_deferral')).toMatchObject({ tax_treatment: 'after_tax', counts_as: 'roth_retirement_deferral' });
    });

    it('take groups and categories of the ledger’s own, by the rules of their group’s effect', async () => {
      // A group: a name and an effect, never a treatment or a counts-as.
      const stipends = parsed(paycheckGroupNodeSchema, await postCategory({ name: 'Stipends', effect: 'adds_to_gross' }).expect(201));
      expect(stipends).toMatchObject({ level: 'group', name: 'Stipends', effect: 'adds_to_gross', default_key: null, line_count: 0, categories: [] });
      expect((await postCategory({ name: ' earnings ', effect: 'no_effect' })).body.code).toBe('CATEGORY_NAME_TAKEN');
      expect((await postCategory({ name: 'Perks', effect: 'no_effect', counts_as: 'employer_retirement_match' })).body.code).toBe('VALIDATION_ERROR');
      expect((await postCategory({ name: 'Nowhere' })).body.code).toBe('VALIDATION_ERROR');
      // A category: under a group, what it counts as fitting the group's effect.
      const pension = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'Pension', group_uuid: cat('retirement'), tax_treatment: 'pre_tax' }).expect(201));
      expect(pension).toMatchObject({ level: 'category', path: 'Retirement › Pension', tax_treatment: 'pre_tax', counts_as: null, default_key: null, line_count: 0, rule_count: 0 });
      expect((await postCategory({ name: 'Wages', group_uuid: cat('retirement'), counts_as: 'regular_pay' })).body).toMatchObject({ code: 'CATEGORY_COUNTS_AS_MISMATCH', field: 'counts_as' });
      expect((await postCategory({ name: 'Tips', group_uuid: cat('earnings'), tax_treatment: 'pre_tax' })).body).toMatchObject({ code: 'CATEGORY_TREATMENT_NOT_ALLOWED', field: 'tax_treatment' });
      // A counts-as that fixes the treatment: refused another, given it when left out.
      expect((await postCategory({ name: 'Mine', group_uuid: cat('retirement'), counts_as: 'roth_retirement_deferral', tax_treatment: 'pre_tax' })).body.code).toBe('CATEGORY_TREATMENT_FIXED');
      expect((await postCategory({ name: 'City tax', group_uuid: cat('taxes'), counts_as: 'income_tax', tax_treatment: 'after_tax' })).body.code).toBe('CATEGORY_TREATMENT_FIXED');
      const roth = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'Roth 457(b)', group_uuid: cat('retirement'), counts_as: 'roth_retirement_deferral' }).expect(201));
      expect(roth).toMatchObject({ tax_treatment: 'after_tax', counts_as: 'roth_retirement_deferral' });
      // A name is the group's: taken in it, free in another.
      expect((await postCategory({ name: ' medical ', group_uuid: cat('health_benefits') })).body.code).toBe('CATEGORY_NAME_TAKEN');
      const tips = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'Medical', group_uuid: stipends.uuid, counts_as: 'irregular_pay' }).expect(201));
      // Under a group only, and this ledger's.
      expect((await postCategory({ name: 'Deeper', group_uuid: pension.uuid })).body).toMatchObject({ code: 'CATEGORY_NOT_GROUP', field: 'group_uuid' });
      expect((await postCategory({ name: 'Theirs', group_uuid: othersGroup.uuid })).body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'group_uuid' });
      // The tree has them in place: each after its group's others, the group after the groups.
      const groups = await tree();
      expect(groups[groups.length - 1]?.uuid).toBe(stipends.uuid);
      expect(groups.find((g) => g.uuid === stipends.uuid)?.categories.map((c) => c.uuid)).toEqual([tips.uuid]);
      const retirement = groups.find((g) => g.default_key === 'retirement')?.categories.map((c) => c.name);
      expect(retirement?.slice(-2)).toEqual(['Pension', 'Roth 457(b)']);
    });

    it('rename, change a treatment or counts-as, move a category, and change a group’s effect while nothing is filed under it', async () => {
      const allowances = parsed(paycheckGroupNodeSchema, await postCategory({ name: 'Allowances', effect: 'adds_to_gross' }).expect(201));
      const car = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'Car', group_uuid: allowances.uuid, counts_as: 'regular_pay' }).expect(201));
      expect(parsed(paycheckCategoryNodeSchema, await putCategory(car.uuid, { name: 'Car allowance' }).expect(200)).name).toBe('Car allowance');
      // To a group of the same effect; to one of another, only what fits it.
      const moved = parsed(paycheckCategoryNodeSchema, await putCategory(car.uuid, { group_uuid: cat('earnings') }).expect(200));
      expect(moved).toMatchObject({ path: 'Earnings › Car allowance', group: { uuid: cat('earnings') } });
      expect((await putCategory(car.uuid, { group_uuid: cat('employer_paid') })).body).toMatchObject({ code: 'CATEGORY_COUNTS_AS_MISMATCH' });
      const perk = parsed(paycheckCategoryNodeSchema, await putCategory(car.uuid, { group_uuid: cat('employer_paid'), counts_as: null }).expect(200));
      expect(perk).toMatchObject({ path: 'Employer-paid › Car allowance', counts_as: null });
      await putCategory(car.uuid, { group_uuid: allowances.uuid, counts_as: 'regular_pay' }).expect(200);
      // A counts-as that fixes the treatment sets it; another treatment is refused.
      const pension = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'Pension plan', group_uuid: cat('retirement'), tax_treatment: 'pre_tax' }).expect(201));
      expect(parsed(paycheckCategoryNodeSchema, await putCategory(pension.uuid, { counts_as: 'roth_retirement_deferral' }).expect(200))).toMatchObject({ tax_treatment: 'after_tax' });
      expect((await putCategory(pension.uuid, { tax_treatment: 'pre_tax' })).body.code).toBe('CATEGORY_TREATMENT_FIXED');
      expect(parsed(paycheckCategoryNodeSchema, await putCategory(pension.uuid, { counts_as: null, tax_treatment: null }).expect(200))).toMatchObject({ tax_treatment: null, counts_as: null });
      // A group's effect, while nothing is filed under it, to one its categories fit.
      expect((await putCategory(allowances.uuid, { effect: 'no_effect' })).body).toMatchObject({ code: 'CATEGORY_COUNTS_AS_MISMATCH', field: 'effect' });
      await putCategory(car.uuid, { counts_as: null }).expect(200);
      expect(parsed(paycheckGroupNodeSchema, await putCategory(allowances.uuid, { name: 'Perks', effect: 'no_effect' }).expect(200))).toMatchObject({ name: 'Perks', effect: 'no_effect' });
      // The other level's fields are refused.
      expect((await putCategory(allowances.uuid, { tax_treatment: 'pre_tax' })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'tax_treatment' });
      expect((await putCategory(car.uuid, { effect: 'comes_off_net' })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'effect' });
      expect((await putCategory(car.uuid, { group_uuid: pension.uuid })).body.code).toBe('CATEGORY_NOT_GROUP');
      expect((await putCategory(car.uuid, { name: '401(k) match', group_uuid: cat('employer_paid') })).body.code).toBe('CATEGORY_NAME_TAKEN');
      expect((await putCategory(`${'0'.repeat(8)}-0000-7000-8000-000000000000`, { name: 'x' })).status).toBe(404);
    });

    it('keep a group’s effect, and a category’s, while line items are filed under it: their totals were saved by it', async () => {
      const shifts = parsed(paycheckGroupNodeSchema, await postCategory({ name: 'Shift pay', effect: 'adds_to_gross' }).expect(201));
      const night = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'Night', group_uuid: shifts.uuid }).expect(201));
      await create(stub('2026-07-03', { gross_pay: '100.00', net_pay: '90.00', line_items: [{ category_uuid: night.uuid, amount: '100.00' }, line('medicare', '-10.00')] }));
      const effect = await putCategory(shifts.uuid, { effect: 'no_effect' });
      expect(effect.status).toBe(409);
      expect(effect.body).toMatchObject({ code: 'CATEGORY_EFFECT_LOCKED', line_count: 1, field: 'effect' });
      const move = await putCategory(night.uuid, { group_uuid: cat('employer_paid') });
      expect(move.status).toBe(409);
      expect(move.body).toMatchObject({ code: 'CATEGORY_EFFECT_LOCKED', line_count: 1, field: 'group_uuid' });
      // To a group of the same effect, or a new name: fine.
      expect(parsed(paycheckCategoryNodeSchema, await putCategory(night.uuid, { group_uuid: cat('earnings') }).expect(200)).path).toBe('Earnings › Night');
      await putCategory(shifts.uuid, { effect: 'no_effect' }).expect(200);
    });

    it('aren’t deleted in use: a category is merged into another of the same effect, a group into another group', async () => {
      const legacy = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'Old medical', group_uuid: cat('health_benefits'), counts_as: 'health_premium', tax_treatment: 'pre_tax' }).expect(201));
      const paycheck = await create(stub('2026-07-10', { gross_pay: '100.00', net_pay: '90.00', line_items: [line('regular_pay', '100.00'), { category_uuid: legacy.uuid, description: 'OLD MED', amount: '-10.00' }] }));
      expect(paycheck.line_items[1]?.category).toMatchObject({ uuid: legacy.uuid, name: 'Old medical', path: 'Health & benefits › Old medical', tax_treatment: 'pre_tax', counts_as: 'health_premium' });
      const inUse = await request(app).delete(`/api/paycheck-categories/${legacy.uuid}`);
      expect(inUse.status).toBe(409);
      expect(inUse.body).toMatchObject({ code: 'CATEGORY_IN_USE', line_count: 1, category_count: 0 });
      expect((await merge(legacy.uuid, cat('employer_health_cost'))).body).toMatchObject({ code: 'CATEGORY_EFFECT_MISMATCH', field: 'into_uuid' });
      expect((await merge(legacy.uuid, legacy.uuid)).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'into_uuid' });
      expect((await merge(legacy.uuid, cat('health_benefits'))).body).toMatchObject({ code: 'GROUP_NOT_CATEGORY', field: 'into_uuid' });
      expect((await merge(legacy.uuid, othersCategory.uuid)).body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'into_uuid' });
      const merged = parsed(paycheckCategoryMergeResponseSchema, await merge(legacy.uuid, cat('vision')).expect(200));
      expect(merged).toEqual({ merged: true, line_items_moved: 1, rules_moved: 1, categories_moved: 0 });
      const after = parsed(paycheckResponseSchema, await request(app).get(`/api/paychecks/${paycheck.uuid}`).expect(200));
      expect(after.line_items[1]?.category).toMatchObject({ uuid: cat('vision'), name: 'Vision' });
      expect((await tree()).flatMap((g) => g.categories).some((c) => c.uuid === legacy.uuid)).toBe(false);

      // A group with categories: merge it instead, its categories into the other's of the same name or under it.
      const extras = parsed(paycheckGroupNodeSchema, await postCategory({ name: 'Extras', effect: 'adds_to_gross' }).expect(201));
      const phone = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'Phone', group_uuid: extras.uuid }).expect(201));
      const extraPay = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'regular PAY', group_uuid: extras.uuid, counts_as: 'regular_pay' }).expect(201));
      const filed = await create(stub('2026-07-11', { gross_pay: '100.00', net_pay: '100.00', line_items: [{ category_uuid: extraPay.uuid, description: 'EXTRA PAY', amount: '100.00' }] }));
      expect((await request(app).delete(`/api/paycheck-categories/${extras.uuid}`)).body).toMatchObject({ code: 'CATEGORY_IN_USE', category_count: 2 });
      expect((await merge(extras.uuid, cat('taxes'))).body.code).toBe('CATEGORY_EFFECT_MISMATCH');
      expect((await merge(extras.uuid, cat('regular_pay'))).body).toMatchObject({ code: 'CATEGORY_NOT_GROUP', field: 'into_uuid' });
      const groupMerged = parsed(paycheckCategoryMergeResponseSchema, await merge(extras.uuid, cat('earnings')).expect(200));
      expect(groupMerged).toEqual({ merged: true, line_items_moved: 1, rules_moved: 1, categories_moved: 2 });
      const earnings = (await tree()).find((g) => g.default_key === 'earnings');
      expect(earnings?.categories.find((c) => c.uuid === phone.uuid)).toMatchObject({ path: 'Earnings › Phone' });
      expect(earnings?.categories.some((c) => c.uuid === extraPay.uuid)).toBe(false);
      expect(parsed(paycheckResponseSchema, await request(app).get(`/api/paychecks/${filed.uuid}`).expect(200)).line_items[0]?.category.uuid).toBe(cat('regular_pay'));
      expect((await request(app).get(`/api/paycheck-categories`)).body.groups.some((g: PaycheckGroupNode) => g.uuid === extras.uuid)).toBe(false);
      // A category with nothing filed is deleted, its rules with it.
      await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: 'PHONE', category_uuid: phone.uuid }).expect(201);
      expect((await request(app).delete(`/api/paycheck-categories/${phone.uuid}`).expect(200)).body).toEqual({ deleted: true });
      expect((await tenant.pool.query(`SELECT count(*)::int AS n FROM paycheck_category_rules WHERE match_text = 'phone'`)).rows[0].n).toBe(0);
    });

    it('are put in order, the groups or one group’s categories, all of them', async () => {
      const before = await tree();
      const groupUuids = before.map((g) => g.uuid);
      const reversed = parsed(paycheckCategoryTreeSchema, await request(app).put('/api/paycheck-categories/order').send({ uuids: [...groupUuids].reverse() }).expect(200));
      expect(reversed.groups.map((g) => g.uuid)).toEqual([...groupUuids].reverse());
      const taxes = before.find((g) => g.default_key === 'taxes')?.categories.map((c) => c.uuid) ?? [];
      const reordered = parsed(paycheckCategoryTreeSchema, await request(app).put('/api/paycheck-categories/order').send({ uuids: [...taxes].reverse() }).expect(200));
      expect(reordered.groups.find((g) => g.default_key === 'taxes')?.categories.map((c) => c.uuid)).toEqual([...taxes].reverse());
      // Not all of them, both levels, another ledger's: refused.
      expect((await request(app).put('/api/paycheck-categories/order').send({ uuids: groupUuids.slice(1) })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'uuids' });
      expect((await request(app).put('/api/paycheck-categories/order').send({ uuids: [groupUuids[0], taxes[0]] })).body).toMatchObject({ code: 'VALIDATION_ERROR', field: 'uuids' });
      expect((await request(app).put('/api/paycheck-categories/order').send({ uuids: [othersGroup.uuid] })).body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'uuids[0]' });
      expect((await request(app).put('/api/paycheck-categories/order').send({ uuids: [groupUuids[0], groupUuids[0]] })).body.code).toBe('VALIDATION_ERROR');
      // Back as they were.
      await request(app).put('/api/paycheck-categories/order').send({ uuids: groupUuids }).expect(200);
      await request(app).put('/api/paycheck-categories/order').send({ uuids: taxes }).expect(200);
      expect((await tree()).map((g) => g.uuid)).toEqual(groupUuids);
    });

    it('get the missing defaults back, and nothing there changes', async () => {
      // A ledger of its own, so its whole tree can be cut down.
      const fresh = await createTestTenant('paycheck restore defaults');
      try {
        const own = express();
        own.use(express.json());
        own.use(fresh.context());
        own.use((req: Request, _res: Response, next: NextFunction) => {
          (req as TenantRequest).tenant = { id: fresh.tenantId, isAdmin: true };
          next();
        });
        own.use('/api/paycheck-categories', ids(createPaycheckCategoriesRoutes()));
        own.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
        const restore = async () => parsed(paycheckRestoreDefaultsResponseSchema, await request(own).post('/api/paycheck-categories/restore-defaults').expect(200));
        const groups = async () => parsed(paycheckCategoryTreeSchema, await request(own).get('/api/paycheck-categories').expect(200)).groups;
        const keys = await paycheckCategoryIds(fresh.pool);
        const uuidOf = (key: string) => keys.get(key)?.uuid ?? '';
        // Nothing missing: nothing added.
        expect(await restore()).toEqual({ groups_added: 0, categories_added: 0, skipped: [] });
        // A renamed default keeps its key; a deleted one is added back, after the others; one whose name is taken isn't.
        await request(own).put(`/api/paycheck-categories/${uuidOf('union_dues')}`).send({ name: 'Dues' }).expect(200);
        await request(own).delete(`/api/paycheck-categories/${uuidOf('garnishment')}`).expect(200);
        await request(own).delete(`/api/paycheck-categories/${uuidOf('charity')}`).expect(200);
        await request(own).post('/api/paycheck-categories').send({ name: 'Charity', group_uuid: uuidOf('other_deductions'), tax_treatment: 'pre_tax' }).expect(201);
        expect(await restore()).toEqual({ groups_added: 0, categories_added: 1, skipped: [{ default_key: 'charity', name: 'Charity', reason: 'name_taken' }] });
        const deductions = (await groups()).find((g) => g.default_key === 'other_deductions');
        expect(deductions?.categories.map((c) => [c.name, c.default_key, c.tax_treatment])).toEqual([
          ['Dues', 'union_dues', 'after_tax'],
          ['Other deduction', 'other_deduction', 'after_tax'],
          ['Charity', null, 'pre_tax'],
          ['Garnishment', 'garnishment', 'after_tax'],
        ]);
        // A group gone with its categories comes back whole, last.
        for (const category of PAYCHECK_CATEGORY_DEFAULTS.find((g) => g.default_key === 'employer_paid')?.categories ?? []) {
          await request(own).delete(`/api/paycheck-categories/${uuidOf(category.default_key)}`).expect(200);
        }
        await request(own).delete(`/api/paycheck-categories/${uuidOf('employer_paid')}`).expect(200);
        const charityTaken = { default_key: 'charity', name: 'Charity', reason: 'name_taken' };
        expect(await restore()).toEqual({ groups_added: 1, categories_added: 3, skipped: [charityTaken] });
        const back = (await groups()).at(-1);
        expect(back).toMatchObject({ name: 'Employer-paid', effect: 'no_effect', default_key: 'employer_paid' });
        expect(back?.categories.map((c) => [c.name, c.counts_as])).toEqual([['401(k) match', 'employer_retirement_match'], ['Employer HSA', 'employer_hsa_contribution'], ['Employer health cost', null]]);
        // A group whose name is taken by another of another effect: neither it nor its categories.
        const taxes = PAYCHECK_CATEGORY_DEFAULTS.find((g) => g.default_key === 'taxes');
        for (const category of taxes?.categories ?? []) await request(own).delete(`/api/paycheck-categories/${uuidOf(category.default_key)}`).expect(200);
        await request(own).delete(`/api/paycheck-categories/${uuidOf('taxes')}`).expect(200);
        await request(own).post('/api/paycheck-categories').send({ name: 'Taxes', effect: 'no_effect' }).expect(201);
        expect(await restore()).toEqual({
          groups_added: 0,
          categories_added: 0,
          skipped: [
            { default_key: 'taxes', name: 'Taxes', reason: 'name_taken' },
            ...(taxes?.categories ?? []).map((c) => ({ default_key: c.default_key, name: c.name, reason: 'effect_differs' })),
            charityTaken,
          ],
        });
        // The other ledger's tree is its own.
        expect((await tree()).find((g) => g.default_key === 'taxes')?.categories.length).toBeGreaterThan(0);
      } finally {
        await fresh.cleanup();
      }
    });

    it('are a ledger admin’s to change, and a member’s to read and file under', async () => {
      await asMember(request(app).get('/api/paycheck-categories')).expect(200);
      const refused = await asMember(request(app).post('/api/paycheck-categories').send({ name: 'Nope', effect: 'adds_to_gross' }));
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe('TENANT_ADMIN_REQUIRED');
      for (const req of [
        request(app).put(`/api/paycheck-categories/${cat('bonus')}`).send({ name: 'Nope' }),
        request(app).delete(`/api/paycheck-categories/${cat('bonus')}`),
        request(app).post(`/api/paycheck-categories/${cat('bonus')}/merge`).send({ into_uuid: cat('overtime') }),
        request(app).put('/api/paycheck-categories/order').send({ uuids: [cat('earnings')] }),
        request(app).post('/api/paycheck-categories/restore-defaults'),
      ]) {
        expect((await asMember(req)).status).toBe(403);
      }
      // Members file line items, and make rules, under the categories there are.
      await asMember(request(app).post('/api/paychecks').send(stub('2026-07-24'))).expect(201);
    });

    it('are checked by the database too: two levels, the effect, what a category counts as and its treatment', async () => {
      const client = await tenant.pool.connect();
      const id = (key: string) => defaults.get(key)?.id;
      /** `text` in a transaction of its own, rolled back: refused with `constraint`. */
      const refused = async (text: string, params: unknown[], constraint: string, isolation = '') => {
        await client.query(`BEGIN ${isolation}`);
        try {
          await expect(client.query(text, params)).rejects.toMatchObject({ code: '23514', constraint });
        } finally {
          await client.query('ROLLBACK');
        }
      };
      try {
        const group = (await client.query(`INSERT INTO paycheck_categories (name, effect) VALUES ('Db group', 'adds_to_gross') RETURNING id`)).rows[0].id;
        const category = (await client.query(`INSERT INTO paycheck_categories (parent_id, name, counts_as) VALUES ($1, 'Db category', 'regular_pay') RETURNING id`, [group])).rows[0].id;
        await refused(`INSERT INTO paycheck_categories (parent_id, name) VALUES ($1, 'Too deep')`, [category], 'paycheck_categories_tree');
        await refused(`UPDATE paycheck_categories SET parent_id = $2, effect = NULL WHERE id = $1`, [group, id('earnings')], 'paycheck_categories_tree');
        await refused(`UPDATE paycheck_categories SET parent_id = NULL, effect = 'no_effect', counts_as = NULL WHERE id = $1`, [id('regular_pay')], 'paycheck_categories_tree');
        await refused(`INSERT INTO paycheck_categories (parent_id, name) VALUES ($1, 'Read again')`, [group], 'paycheck_categories_tree', 'ISOLATION LEVEL REPEATABLE READ');
        await refused(`INSERT INTO paycheck_categories (name) VALUES ('No effect')`, [], 'paycheck_categories_group_check');
        await refused(`INSERT INTO paycheck_categories (name, effect, counts_as) VALUES ('Group meaning', 'adds_to_gross', 'regular_pay')`, [], 'paycheck_categories_group_check');
        await refused(`INSERT INTO paycheck_categories (parent_id, name, effect) VALUES ($1, 'With effect', 'adds_to_gross')`, [group], 'paycheck_categories_category_check');
        await refused(`INSERT INTO paycheck_categories (parent_id, name, counts_as) VALUES ($1, 'Misfiled', 'health_premium')`, [group], 'paycheck_categories_fit');
        await refused(`INSERT INTO paycheck_categories (parent_id, name, tax_treatment) VALUES ($1, 'Treated pay', 'pre_tax')`, [group], 'paycheck_categories_fit');
        await refused(`INSERT INTO paycheck_categories (parent_id, name, counts_as, tax_treatment) VALUES ($1, 'Roth', 'roth_retirement_deferral', 'pre_tax')`, [id('retirement')], 'paycheck_categories_treatment_fixed_check');
        await refused(`UPDATE paycheck_categories SET effect = 'no_effect' WHERE id = $1`, [id('earnings')], 'paycheck_categories_effect_locked');
        await refused(`UPDATE paycheck_categories SET parent_id = $2, counts_as = NULL WHERE id = $1`, [id('regular_pay'), id('employer_paid')], 'paycheck_categories_effect_locked');
        await refused(`UPDATE paycheck_categories SET effect = 'comes_off_net' WHERE id = $1`, [group], 'paycheck_categories_fit');
        // Nothing filed under a group, and a category's own: never a group.
        const paycheckId = (await client.query(`SELECT id FROM paychecks LIMIT 1`)).rows[0].id;
        const employerId = (await client.query('SELECT id FROM employers WHERE uuid = $1', [employer])).rows[0].id;
        await refused(`INSERT INTO paycheck_line_items (paycheck_id, category_id, amount) VALUES ($1, $2, 0)`, [paycheckId, group], 'paycheck_line_items_category');
        await refused(`INSERT INTO paycheck_category_rules (employer_id, match_text, category_id) VALUES ($1, 'db group', $2)`, [employerId, group], 'paycheck_category_rules_category');
        // Unused, both may change: the group's effect, the category to a group of another effect.
        await client.query(`UPDATE paycheck_categories SET parent_id = $2, counts_as = NULL WHERE id = $1`, [category, id('employer_paid')]);
        await client.query(`UPDATE paycheck_categories SET effect = 'comes_off_net' WHERE id = $1`, [group]);
        await client.query('DELETE FROM paycheck_categories WHERE id IN ($1, $2)', [category, group]);
      } finally {
        client.release();
      }
    });
  });

  describe('category rules', () => {
    it('are made the first time a description is filed, and not rewritten by a line item filed differently', async () => {
      const rules = parsed(ruleListSchema, await request(app).get(`/api/paycheck-category-rules?employer=${employer}`).expect(200)).rules;
      const byText = new Map(rules.map((r) => [r.match_text, r]));
      // "MED  PRETAX" compared as "med pretax".
      expect(byText.get('med pretax')?.category).toMatchObject({ uuid: cat('medical'), path: 'Health & benefits › Medical' });
      expect(byText.get('fed wh')?.category.uuid).toBe(cat('federal_income_tax'));
      expect(byText.get('fed wh')?.employer).toEqual({ uuid: employer, name: 'Acme Corp' });
      // A later paycheck files "FED WH" under state tax: the rule stays.
      await create(stub('2026-08-07', { line_items: stub('x').line_items.map((l) => (l.description === 'FED WH' ? { ...l, category_uuid: cat('state_income_tax') } : l)) }));
      const after = parsed(ruleListSchema, await request(app).get(`/api/paycheck-category-rules?employer=${employer}`).expect(200)).rules;
      expect(after.find((r) => r.match_text === 'fed wh')?.category.uuid).toBe(cat('federal_income_tax'));
      // Another employer's line items make its own.
      const side = parsed(ruleListSchema, await request(app).get(`/api/paycheck-category-rules?employer=${employer2}`).expect(200)).rules;
      expect(side.every((r) => r.employer.uuid === employer2)).toBe(true);
      expect(side.length).toBeGreaterThan(0);
      const all = parsed(ruleListSchema, await request(app).get('/api/paycheck-category-rules').expect(200)).rules;
      expect(all.length).toBe(after.length + side.length);
    });

    it('are made, changed and deleted on purpose, one per employer and description, each under a category', async () => {
      const made = parsed(paycheckCategoryRuleResponseSchema, await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: ' Union   DUES ', category_uuid: cat('union_dues') }).expect(201));
      expect(made).toMatchObject({ match_text: 'union dues', category: { path: 'Other deductions › Union dues', tax_treatment: 'after_tax', counts_as: null } });
      const twice = await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: 'UNION DUES', category_uuid: cat('charity') });
      expect(twice.status).toBe(409);
      expect(twice.body).toMatchObject({ code: 'RULE_EXISTS', uuid: made.uuid });
      expect((await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: othersEmployer.uuid, description: 'X', category_uuid: cat('bonus') })).body).toMatchObject({
        code: 'INVALID_REFERENCE',
        field: 'employer_uuid',
      });
      expect((await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: 'X', category_uuid: othersCategory.uuid })).body.code).toBe('INVALID_REFERENCE');
      expect((await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: 'X', category_uuid: cat('other_deductions') })).body).toMatchObject({
        code: 'GROUP_NOT_CATEGORY',
        field: 'category_uuid',
      });
      const changed = parsed(paycheckCategoryRuleResponseSchema, await request(app).put(`/api/paycheck-category-rules/${made.uuid}`).send({ category_uuid: cat('garnishment') }).expect(200));
      expect(changed.category.name).toBe('Garnishment');
      expect((await request(app).put(`/api/paycheck-category-rules/${made.uuid}`).send({ category_uuid: cat('taxes') })).body.code).toBe('GROUP_NOT_CATEGORY');
      expect((await request(app).delete(`/api/paycheck-category-rules/${made.uuid}`).expect(200)).body).toEqual({ deleted: true });
      expect((await request(app).delete(`/api/paycheck-category-rules/${made.uuid}`)).status).toBe(404);
      expect((await request(app).put(`/api/paycheck-category-rules/${made.uuid}`).send({ category_uuid: cat('bonus') })).status).toBe(404);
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
      await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: spare.uuid, description: 'BONUS', category_uuid: cat('bonus') }).expect(201);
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
    // Other bytes: a file the library has already isn't stored again.
    const copy = Buffer.from('%PDF-1.4 a paystub, scanned');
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
        .send({ file_name: named('stub-copy.pdf'), content_base64: copy.toString('base64'), notes: 'From the agent' });
      expect(base64.status, JSON.stringify(base64.body)).toBe(201);
      const attached = parsed(attachmentUploadResponseSchema, base64).attachments;
      written.push(...attached.map((a) => a.safe_filename));
      expect(attached[0]).toMatchObject({ name: named('stub-copy.pdf'), original_filename: named('stub-copy.pdf'), notes: 'From the agent', file_size: copy.length });
      expect(await fsp.readFile(path.join(UPLOAD_DIR, attached[0]?.safe_filename ?? ''))).toEqual(copy);

      const listed = parsed(attachmentListResponseSchema, await request(app).get(`/api/paychecks/${paycheck.uuid}/attachments`).expect(200)).attachments;
      expect(listed.map((a) => a.uuid)).toEqual([attached[0]?.uuid, uploaded[0]?.uuid]);
      expect(parsed(paycheckResponseSchema, await request(app).get(`/api/paychecks/${paycheck.uuid}`).expect(200)).attachment_count).toBe(2);
      const download = await binary(request(app).get(`/api/attachments/file/${attached[0]?.uuid}`)).expect(200);
      expect((download.body as Buffer).equals(copy)).toBe(true);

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

      // Deleting the paycheck keeps its documents in the library, files and all, linked to nothing.
      await request(app).delete(`/api/paychecks/${paycheck.uuid}`).expect(200);
      for (const file of [...uploaded, ...attached]) {
        await expect(fsp.stat(path.join(UPLOAD_DIR, file.safe_filename))).resolves.toBeDefined();
      }
      const kept = await tenant.pool.query(
        `SELECT a.uuid, (SELECT count(*)::int FROM attachment_links l WHERE l.attachment_id = a.id) AS links
           FROM attachments a WHERE a.uuid = ANY($1::uuid[]) ORDER BY a.uuid`,
        [[...uploaded, ...attached].map((file) => file.uuid)]
      );
      expect(kept.rows.map((row) => row.links)).toEqual([0, 0]);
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

    it('keeps blank notes on a base64 document as none, as a form and a W-2 do', async () => {
      const paycheck = await create(stub('2026-10-02'));
      const res = await request(app)
        .post(`/api/paychecks/${paycheck.uuid}/attachments/base64`)
        .send({ file_name: named('blank-notes.pdf'), content_base64: Buffer.from('%PDF-1.4 a stub without notes').toString('base64'), notes: '   ' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const attached = parsed(attachmentUploadResponseSchema, res).attachments;
      written.push(...attached.map((a) => a.safe_filename));
      expect(attached[0]?.notes).toBeNull();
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
      const latest = parsed(paycheckListResponseSchema, await request(app).get('/api/paychecks?limit=1').expect(200)).paychecks[0];
      expect((await request(theirs).get('/api/paychecks')).body).toEqual({ paychecks: [], pagination: { page: 1, limit: 50, total: 0 } });
      expect((await request(theirs).get(`/api/paychecks/${latest?.uuid}`)).status).toBe(404);
      expect((await request(theirs).delete(`/api/paychecks/${latest?.uuid}`)).status).toBe(404);
      expect((await request(theirs).get('/api/employers')).body.employers.map((e: { name: string }) => e.name)).toEqual(['Their employer']);
      expect((await request(theirs).get('/api/paycheck-category-rules')).body).toEqual({ rules: [] });
      // Their own categories: the defaults, and theirs; none of these.
      const theirTree = parsed(paycheckCategoryTreeSchema, await request(theirs).get('/api/paycheck-categories').expect(200)).groups;
      expect(theirTree.map((g) => g.name)).toEqual(PAYCHECK_CATEGORY_DEFAULTS.map((g) => g.name));
      expect(theirTree.flatMap((g) => g.categories).filter((c) => c.default_key === null).map((c) => c.name)).toEqual(['Their earnings']);
      const mine = new Set((await tree()).flatMap((g) => [g.uuid, ...g.categories.map((c) => c.uuid)]));
      expect(theirTree.flatMap((g) => [g.uuid, ...g.categories.map((c) => c.uuid)]).filter((u) => mine.has(u))).toEqual([]);
      expect((await request(theirs).get('/api/paychecks/summary')).body.periods).toEqual([]);
    });
  });

  // Sam's paychecks from Side Gig LLC, in 2028: apart from every figure above.
  describe('what a write never fails on', () => {
    const sams = (pay_date: string, overrides: Record<string, unknown> = {}) =>
      stub(pay_date, { person_uuid: person2.uuid, employer_uuid: employer2, gross_pay: '100.00', net_pay: '100.00', line_items: [line('regular_pay', '100.00', { description: 'SALARY' })], ...overrides });

    it('files a description that lower-cases past 200 characters, its rule comparing the first 200', async () => {
      // 200 characters, 400 once lower case ("İ" is "i" and a combining dot).
      const long = 'İ'.repeat(200);
      expect(long.toLowerCase().length).toBe(400);
      const paycheck = await create(sams('2028-01-07', { line_items: [line('regular_pay', '100.00', { description: long })] }));
      expect(paycheck.line_items[0]?.description).toBe(long);
      const rules = parsed(ruleListSchema, await request(app).get(`/api/paycheck-category-rules?employer=${employer2}`).expect(200)).rules;
      const rule = rules.find((r) => r.match_text === paycheckMatchText(long));
      expect(rule?.match_text.length).toBe(200);
      expect(rule?.match_text).toBe(long.toLowerCase().slice(0, 200));
      // The rules route reads it the same: that rule is there.
      const again = await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: long, category_uuid: cat('bonus') });
      expect(again.status, JSON.stringify(again.body)).toBe(409);
      expect(again.body).toMatchObject({ code: 'RULE_EXISTS', uuid: rule?.uuid });
      const other = parsed(paycheckCategoryRuleResponseSchema, await request(app).post('/api/paycheck-category-rules').send({ employer_uuid: employer2, description: `B${long.slice(1)}`, category_uuid: cat('bonus') }).expect(201));
      expect(other.match_text).toBe(paycheckMatchText(`B${long.slice(1)}`));
      expect([...other.match_text].length).toBeLessThanOrEqual(200);
      // And beside another in bulk: both saved.
      const bulk = parsed(paycheckBulkResponseSchema, await request(app).post('/api/paychecks/bulk').send({ paychecks: [sams('2028-01-21', { line_items: [line('regular_pay', '100.00', { description: `C${long.slice(1)}` })] }), sams('2028-02-04')] }).expect(200));
      expect(bulk).toMatchObject({ created: 2, exists: 0, refused: 0 });
    });

    it('refuses a negative rate, as the form does, and takes negative hours (a reversal)', async () => {
      const negative = await request(app).post('/api/paychecks').send(sams('2028-06-09', { line_items: [line('regular_pay', '100.00', { hours: '4', rate: '-25.0000' })] }));
      expect(negative.status).toBe(400);
      expect(negative.body).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ field: 'line_items.0.rate', message: expect.stringMatching(/never negative/) }] });
      const bulk = await request(app).post('/api/paychecks/bulk').send({ paychecks: [sams('2028-06-09', { line_items: [line('regular_pay', '100.00', { rate: -1 })] })] });
      expect(bulk.status).toBe(400);
      const reversal = await create(sams('2028-06-09', { gross_pay: '-50.00', net_pay: '-50.00', line_items: [line('regular_pay', '-50.00', { hours: '-2', rate: '25' })] }));
      expect(reversal.line_items[0]).toMatchObject({ hours: -2, rate: 25, amount: -50 });
      const zero = await create(sams('2028-06-23', { line_items: [line('regular_pay', '100.00', { rate: '0' })] }));
      expect(zero.line_items[0]?.rate).toBe(0);
    });

    it('refuses a text too long for its column rather than failing', async () => {
      const employerId = (await tenant.pool.query('SELECT id FROM employers WHERE uuid = $1', [employer2])).rows[0].id as number;
      const write = withTenant(tenant.tenantId, () =>
        refusingTextTooLong(() => getDb().insertInto('paycheck_category_rules').values({ employer_id: employerId, match_text: 'x'.repeat(201), category_id: defaults.get('bonus')?.id ?? 0 }).execute()),
      );
      await expect(write).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    });

    it('refuses only the bulk row whose value the database refuses, and keeps the others', async () => {
      // A NUL can't be stored in text (the app refuses one before any route; this app doesn't).
      const res = await request(app)
        .post('/api/paychecks/bulk')
        .send({ paychecks: [sams('2028-02-18'), sams('2028-03-03', { line_items: [line('regular_pay', '100.00', { description: 'NUL\u0000HERE' })] }), sams('2028-03-17')] });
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
      const night = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'Night shift', group_uuid: cat('earnings'), counts_as: 'regular_pay' }).expect(201));
      const account = await one(tenant, `SELECT id, uuid FROM accounts WHERE name = 'Checking'`);
      const deposit = await one(tenant, `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, 100.00, '2028-03-31', 'income', 'SIDE GIG') RETURNING id, uuid`, [account.id]);
      const row = sams('2028-03-31', { line_items: [{ category_uuid: night.uuid, description: 'NIGHT', amount: '100.00' }], deposit_transaction_uuids: [deposit.uuid] });
      const first = parsed(paycheckBulkResponseSchema, await request(app).post('/api/paychecks/bulk').send({ paychecks: [row] }).expect(200));
      expect(first).toMatchObject({ created: 1 });
      // The deposit's transaction is deleted, and the category merged into Regular pay.
      await tenant.pool.query('DELETE FROM transactions WHERE id = $1', [deposit.id]);
      await merge(night.uuid, cat('regular_pay')).expect(200);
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

    it('refuses hours under a group whose effect changed while the paycheck was being written, rather than failing', async () => {
      const tipsGroup = parsed(paycheckGroupNodeSchema, await postCategory({ name: 'Tips paid', effect: 'adds_to_gross' }).expect(201));
      const cash = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'Cash tips', group_uuid: tipsGroup.uuid }).expect(201));
      const lock = await tenant.pool.connect();
      try {
        // The paycheck's header waits on this lock, after its line items' categories were read.
        await lock.query('BEGIN');
        await lock.query('LOCK TABLE paychecks IN SHARE MODE');
        const pending = request(app)
          .post('/api/paychecks')
          .send(sams('2028-07-07', { gross_pay: '50.00', net_pay: '50.00', line_items: [{ category_uuid: cash.uuid, amount: '50.00', hours: '2.00', rate: '25.0000' }] }))
          .then((res) => res);
        const waiting = async () => (await tenant.pool.query(`SELECT count(*)::int AS n FROM pg_locks WHERE relation = 'paychecks'::regclass AND NOT granted`)).rows[0].n > 0;
        for (let i = 0; i < 200 && !(await waiting()); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
        expect(await waiting()).toBe(true);
        // Nothing is filed under the group yet, so its effect may change.
        await putCategory(tipsGroup.uuid, { effect: 'no_effect' }).expect(200);
        await lock.query('COMMIT');
        const res = await pending;
        expect(res.status, JSON.stringify(res.body)).toBe(400);
        expect(res.body).toMatchObject({ code: 'HOURS_NOT_ALLOWED', field: 'line_items' });
      } finally {
        await lock.query('ROLLBACK').catch(() => undefined);
        lock.release();
      }
      expect((await tenant.pool.query(`SELECT count(*)::int AS n FROM paychecks WHERE pay_date = '2028-07-07'`)).rows[0].n).toBe(0);
    });

    it('says group and category in its refusals, never type, detail or subcategory', async () => {
      const allowances = parsed(paycheckGroupNodeSchema, await postCategory({ name: 'Expenses paid', effect: 'adds_to_gross' }).expect(201));
      const car = parsed(paycheckCategoryNodeSchema, await postCategory({ name: 'Mileage', group_uuid: allowances.uuid }).expect(201));
      const answers = [
        await request(app).delete(`/api/paycheck-categories/${allowances.uuid}`),
        await postCategory({ name: 'Cafeteria', group_uuid: allowances.uuid, counts_as: 'health_premium' }),
        await postCategory({ name: 'Mine', group_uuid: cat('retirement'), counts_as: 'roth_retirement_deferral', tax_treatment: 'pre_tax' }),
        await postCategory({ name: 'Treated', group_uuid: allowances.uuid, tax_treatment: 'pre_tax' }),
        await postCategory({ name: 'Deeper', group_uuid: car.uuid }),
        await putCategory(car.uuid, { effect: 'no_effect' }),
        await merge(car.uuid, cat('medicare')),
        await merge(car.uuid, allowances.uuid),
        await postCategory({ name: 'Nowhere' }),
        await request(app).post('/api/paychecks').send(sams('2028-05-26', { line_items: [{ category_uuid: allowances.uuid, amount: '100.00' }] })),
      ];
      for (const res of answers) {
        expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
        // What a person reads: the message, and each field's.
        const text = [res.body.message, ...((res.body.details ?? []) as { message: string }[]).map((d) => d.message)].join(' ');
        expect(text).toMatch(/categor|group/i);
        expect(text).not.toMatch(/\b(type|types|detail|details|subcategor\w*|lines)\b/i);
      }
    });
  });
});
