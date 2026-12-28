import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { answerProblem, taxFilingDeletedSchema, taxFilingDetailSchema, taxFilingListSchema, taxPaymentCandidatesSchema, type TaxFilingDetail, type TaxLine } from '@nuggets/shared';
import type { z } from 'zod';
import { promises as fsp } from 'fs';
import path from 'path';
import { UPLOAD_DIR } from '../../utils/uploadDir.js';
import { createTaxFilingRoutes } from '../taxFilings.js';
import { createHouseholdPeopleRoutes } from '../retirement.js';
import { rejectMalformedIds as ids } from '../../middleware/routeParams.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { getDb, withTenant } from '../../db/withTenant.js';
import { TaxEstimator } from '../../services/taxFilings/estimate.js';
import { paydaysOf, paydaysToCome } from '../../services/taxFilings/pay.js';
import { paidVestDays } from '../../services/taxFilings/records.js';
import { readFilings } from '../../services/taxFilings/filingRows.js';

/**
 * Tax filings through their routes (services/taxFilings): a year begun, its typed figures, returns,
 * payments and forms; what is refused; and the estimate gathered from the ledger's paychecks, W-2s,
 * vests and investments, on a fixed day. Made-up figures.
 */

type Ref = { id: number; uuid: string };
type L = [category: string, amount: number];

function parsed<T extends z.ZodType>(schema: T, res: request.Response): z.infer<T> {
  expect(answerProblem(schema, res.body), JSON.stringify(res.body).slice(0, 500)).toBeNull();
  return schema.parse(res.body);
}
const missing = '01a00000-0000-7000-8000-000000000000';

const appFor = (tenant: TestTenant): Express => {
  const app = express();
  app.use(express.json());
  app.use(tenant.context());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as TenantRequest).tenant = { id: tenant.tenantId, isAdmin: false };
    next();
  });
  app.use('/api/tax-filings', ids(createTaxFilingRoutes()));
  app.use('/api/household-people', ids(createHouseholdPeopleRoutes()));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
  return app;
};
const one = async (on: TestTenant, text: string, params: unknown[] = []) => (await on.pool.query(text, params)).rows[0] as Ref;
const refusal = (res: request.Response) => [res.status, res.body.code];

describe('tax filing routes', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let person: Ref;
  let account: Ref;
  let theirs: Ref;
  let theirAccount: Ref;
  let year = 2000;
  /** The files the uploads wrote. */
  const written: string[] = [];

  const create = async (overrides: Record<string, unknown> = {}): Promise<TaxFilingDetail> => {
    const res = await request(app).post('/api/tax-filings').send({ tax_year: ++year, filing_status: 'married', ...overrides });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return parsed(taxFilingDetailSchema, res);
  };
  const send = async (verb: 'put' | 'post' | 'delete', path: string, body?: object): Promise<TaxFilingDetail> => {
    const res = await request(app)[verb](`/api/tax-filings/${path}`).send(body);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    return parsed(taxFilingDetailSchema, res);
  };
  const transaction = (description: string, amount: number, date: string) =>
    one(tenant, `INSERT INTO transactions (account_id, transaction_date, amount, description, type, status) VALUES ($1, $2, $3, $4, $5, 'cleared') RETURNING id, uuid`, [account.id, date, amount, description, amount < 0 ? 'expense' : 'income']);

  beforeAll(async () => {
    tenant = await createTestTenant('tax filing routes');
    other = await createTestTenant('tax filing routes other');
    app = appFor(tenant);
    person = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Alex', '1985-04-01', 'self') RETURNING id, uuid`);
    account = await one(tenant, `INSERT INTO accounts (name, type, account_type, account_group) VALUES ('Everyday', 'Asset', 'checking', 'other') RETURNING id, uuid`);
    theirs = await one(other, `INSERT INTO tax_filings (tax_year, filing_status) VALUES (2001, 'single') RETURNING id, uuid`);
    theirAccount = await one(other, `INSERT INTO accounts (name, type, account_type, account_group) VALUES ('Theirs', 'Asset', 'savings', 'other') RETURNING id, uuid`);
  });
  afterAll(async () => {
    await Promise.all(written.map((file) => fsp.unlink(path.join(UPLOAD_DIR, file)).catch(() => undefined)));
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('begins a year once, changes it whole and deletes it', async () => {
    const made = await create({ filing_status: 'single', person_uuid: person.uuid, state: 'sc', children: 2, notes: ' ask about the credit ', amounts: { interest: '12.50', long_term_gains: -300 } });
    expect(made.filing).toMatchObject({ filing_status: 'single', person: { uuid: person.uuid, name: 'Alex' }, state: 'SC', children: 2, notes: 'ask about the credit' });
    // A year before the app's tax tables has no estimate, but still its typed figures.
    expect(made.estimate).toBeNull();
    expect(made.filing.amounts).toEqual({ interest: 12.5, long_term_gains: -300 });
    const again = await request(app).post('/api/tax-filings').send({ tax_year: made.filing.tax_year, filing_status: 'married' });
    expect([...refusal(again), again.body.uuid]).toEqual([409, 'TAX_YEAR_EXISTS', made.filing.uuid]);

    const changed = await send('put', made.filing.uuid, { filing_status: 'married', state_rate_percent: 4.25, state: 'NC' });
    expect(changed.filing).toMatchObject({ filing_status: 'married', person: null, state: 'NC', state_rate_percent: 4.25, children: 0, notes: null });
    expect((await tenant.pool.query('SELECT 1 FROM tax_filing_amounts a JOIN tax_filings f ON f.id = a.tax_filing_id WHERE f.uuid = $1', [made.filing.uuid])).rows).toEqual([]);

    parsed(taxFilingDeletedSchema, await request(app).delete(`/api/tax-filings/${made.filing.uuid}`).expect(200));
    expect(refusal(await request(app).get(`/api/tax-filings/${made.filing.uuid}`))).toEqual([404, 'TAX_FILING_NOT_FOUND']);
  });

  it('records a return as filed or extended, and takes it off', async () => {
    const { filing } = await create();
    const filed = await send('put', `${filing.uuid}/returns/federal`, { status: 'filed', filed_on: '2002-04-10', adjusted_gross_income: '90000.00', total_tax: 9000, refund: -120.5, effective_tax_rate_percent: '18.68' });
    expect(filed.returns).toEqual([{ jurisdiction: 'federal', status: 'filed', filed_on: '2002-04-10', adjusted_gross_income: 90000, taxable_income: null, total_tax: 9000, total_payments: null, refund: -120.5, effective_tax_rate_percent: 18.68 }]);
    // An old return's day may not be known; its figures are kept all the same.
    expect((await send('put', `${filing.uuid}/returns/state`, { status: 'filed', taxable_income: 80000 })).returns).toContainEqual(expect.objectContaining({ jurisdiction: 'state', status: 'filed', filed_on: null, taxable_income: 80000, effective_tax_rate_percent: null }));
    await send('delete', `${filing.uuid}/returns/state`);
    expect((await send('put', `${filing.uuid}/returns/federal`, { status: 'extension' })).returns).toMatchObject([{ status: 'extension', filed_on: null, total_tax: null }]);
    expect((await send('delete', `${filing.uuid}/returns/federal`)).returns).toEqual([]);
    for (const refused of [{ status: 'filed' }, { status: 'extension', filed_on: '2002-04-10' }, { status: 'filed', effective_tax_rate_percent: 101 }, { status: 'filed', effective_tax_rate_percent: 18.685 }]) {
      expect(refusal(await request(app).put(`/api/tax-filings/${filing.uuid}/returns/federal`).send(refused))).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect((await request(app).put(`/api/tax-filings/${filing.uuid}/returns/city`).send({ status: 'extension' })).status).toBe(404);
  });

  it('records payments, each linked to one transaction', async () => {
    const { filing } = await create({ tax_year: 2021 });
    const sent = await transaction('IRS USATAXPYMT', -500, '2021-06-15');
    const split = await transaction('Coffee', -5, '2021-06-16');
    const refund = await transaction('SCDOR STATE REFUND', 80, '2022-05-01');
    const offered = async () => parsed(taxPaymentCandidatesSchema, await request(app).get(`/api/tax-filings/${filing.uuid}/payment-candidates`).expect(200)).transactions.map((t) => t.uuid);
    expect(await offered()).toEqual([refund.uuid, sent.uuid]);

    const payment = { jurisdiction: 'federal', kind: 'estimated', paid_on: '2021-06-15', amount: 500, transaction_uuid: sent.uuid };
    const made = await send('post', `${filing.uuid}/payments`, payment);
    expect(made.payments).toMatchObject([{ kind: 'estimated', amount: 500, transaction: { uuid: sent.uuid, name: 'IRS USATAXPYMT' } }]);
    expect(await offered()).toEqual([refund.uuid]);
    const twice = await request(app).post(`/api/tax-filings/${filing.uuid}/payments`).send(payment);
    expect([...refusal(twice), twice.body.tax_year]).toEqual([409, 'TAX_PAYMENT_LINKED', 2021]);

    const { uuid } = made.payments[0]!;
    const moved = await send('put', `${filing.uuid}/payments/${uuid}`, { ...payment, kind: 'balance', transaction_uuid: split.uuid });
    expect(moved.payments).toMatchObject([{ uuid, kind: 'balance', transaction: { uuid: split.uuid } }]);
    await tenant.pool.query('DELETE FROM transactions WHERE id = $1', [split.id]);
    expect((await send('put', `${filing.uuid}/payments/${uuid}`, { ...payment, transaction_uuid: null })).payments).toMatchObject([{ uuid, transaction: null }]);
    expect((await send('delete', `${filing.uuid}/payments/${uuid}`)).payments).toEqual([]);
    expect(refusal(await request(app).delete(`/api/tax-filings/${filing.uuid}/payments/${uuid}`))).toEqual([404, 'TAX_PAYMENT_NOT_FOUND']);
  });

  it('expects the forms the year’s accounts and jobs send, and keeps what a person marked', async () => {
    const { filing } = await create({ tax_year: 2019 });
    const savings = await one(tenant, `INSERT INTO accounts (name, type, account_type, account_group) VALUES ('Rainy day', 'Asset', 'savings', 'other') RETURNING id, uuid`);
    const employer = await one(tenant, `INSERT INTO employers (name) VALUES ('Made-up Co') RETURNING id, uuid`);
    await tenant.pool.query(`INSERT INTO transactions (account_id, transaction_date, amount, description, type, status) VALUES ($1, '2019-03-01', 1, 'Interest', 'income', 'cleared')`, [savings.id]);
    await tenant.pool.query(`INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay) VALUES ($1, $2, '2019-02-01', 0, 0)`, [person.id, employer.id]);
    const forms = async () => (await request(app).get(`/api/tax-filings/${filing.uuid}`)).body.forms.map((f: Record<string, unknown>) => [f.form, f.issuer, f.status, f.from_records]);
    expect(await forms()).toEqual([['W-2', 'Made-up Co', 'expected', true], ['1099-INT', 'Rainy day', 'expected', true]]);

    await tenant.pool.query(`INSERT INTO w2s (person_id, employer_id, tax_year) VALUES ($1, $2, 2019)`, [person.id, employer.id]);
    const marked = await send('put', `${filing.uuid}/forms`, { form: '1099-INT', account_uuid: savings.uuid, status: 'received' });
    const added = await send('put', `${filing.uuid}/forms`, { form: '1095', issuer: 'Health plan', status: 'expected' });
    expect(await forms()).toEqual([['W-2', 'Made-up Co', 'received', true], ['1099-INT', 'Rainy day', 'received', true], ['1095', 'Health plan', 'expected', false]]);
    const list = parsed(taxFilingListSchema, await request(app).get('/api/tax-filings').expect(200));
    expect(list.filings.find((f) => f.uuid === filing.uuid)).toMatchObject({ forms_missing: 1, estimate: null });

    const plan = added.forms.find((f) => f.form === '1095')!;
    await send('put', `${filing.uuid}/forms`, { uuid: plan.uuid, form: '1095', issuer: 'Health plan', status: 'not_needed' });
    await send('delete', `${filing.uuid}/forms/${marked.forms.find((f) => f.form === '1099-INT')!.uuid}`);
    expect(await forms()).toEqual([['W-2', 'Made-up Co', 'received', true], ['1099-INT', 'Rainy day', 'expected', true], ['1095', 'Health plan', 'not_needed', false]]);
  });

  it('keeps its person from being deleted', async () => {
    const alone = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Robin', '1990-01-01', 'other') RETURNING id, uuid`);
    const { filing } = await create({ filing_status: 'single', person_uuid: alone.uuid });
    expect(refusal(await request(app).delete(`/api/household-people/${alone.uuid}`))).toEqual([409, 'PERSON_HAS_TAX_FILINGS']);
    await request(app).delete(`/api/tax-filings/${filing.uuid}`).expect(200);
    await request(app).delete(`/api/household-people/${alone.uuid}`).expect(200);
  });

  it('suggests the year’s documents in Taxes that aren’t on it', async () => {
    const { filing } = await create({ tax_year: 2018 });
    const add = (name: string, folder: number) =>
      one(tenant, `INSERT INTO attachments (name, original_filename, safe_filename, file_extension, file_name, folder_id) VALUES ($1::varchar, $1::varchar, $1::varchar, 'pdf', $1::varchar, $2) RETURNING id, uuid`, [name, folder]);
    const taxes = (await one(tenant, `SELECT id FROM document_folders WHERE default_key = 'taxes'`)).id;
    const make = async (name: string, parent: number) => (await one(tenant, 'INSERT INTO document_folders (name, parent_id) VALUES ($1, $2) RETURNING id', [name, parent])).id;
    const form = await add('Bank 1099 2018', taxes);
    await add('Bank 1099 2017', taxes);
    const filed = await add('W-2 Made-up Co', await make('W2s', await make('2018', taxes)));
    // One filed by the year it came, too.
    const late = await add('Statement of 2018', await make('2019', taxes));
    await add('Statement', await make('2017', taxes));
    await add('Vet bill 2018', (await one(tenant, `SELECT id FROM document_folders WHERE default_key = 'receipts'`)).id);
    const suggested = async () => (await request(app).get(`/api/tax-filings/${filing.uuid}`)).body.suggested_documents.map((d: { uuid: string }) => d.uuid);
    expect(await suggested()).toEqual([form.uuid, late.uuid, filed.uuid]);
    await tenant.pool.query('INSERT INTO attachment_links (attachment_id, tax_filing_id) VALUES ($1, $2)', [form.id, (await one(tenant, 'SELECT id FROM tax_filings WHERE uuid = $1', [filing.uuid])).id]);
    expect(await suggested()).toEqual([late.uuid, filed.uuid]);
  });

  it('files its documents in Taxes by its year, and by the form in the file’s name', async () => {
    const { filing } = await create({ tax_year: 2031 });
    const at = `/api/tax-filings/${filing.uuid}/attachments`;
    const goesTo = async () => (await request(app).get(at).expect(200)).body.upload_folder;
    const taxes = await one(tenant, `SELECT id, uuid FROM document_folders WHERE default_key = 'taxes'`);
    expect(await goesTo()).toEqual({ folder_uuid: taxes.uuid, new_folder_name: '2031', by_file_name: true });
    const sends = async (names: string[], query = '') => {
      let req = request(app).post(`${at}${query}`);
      for (const name of names) req = req.attach('attachments', Buffer.from(`%PDF-1.4 ${name} ${query}`), name);
      const files = (await req.expect(201)).body.attachments as { uuid: string; safe_filename: string }[];
      written.push(...files.map((file) => file.safe_filename));
      const { rows } = await tenant.pool.query<{ uuid: string; path: string | null }>(
        `SELECT a.uuid, concat_ws('/', g.name, p.name, f.name) AS path FROM attachments a LEFT JOIN document_folders f ON f.id = a.folder_id
           LEFT JOIN document_folders p ON p.id = f.parent_id LEFT JOIN document_folders g ON g.id = p.parent_id WHERE a.uuid = ANY($1::uuid[])`,
        [files.map((file) => file.uuid)]
      );
      return files.map((file) => rows.find((row) => row.uuid === file.uuid)!.path);
    };
    // One upload, each file in its form's folder.
    expect(await sends(['Bank 1099-INT.pdf', 'IRA 5498.pdf', 'W-2 Made-up Co.pdf', 'FormW2.pdf', '2031W2s.pdf', '2031 Return with 1099s.pdf', 'Form 1040.pdf', 'letter 510992.pdf'])).toEqual([
      'Taxes/2031/1099s', 'Taxes/2031/5498s', 'Taxes/2031/W2s', 'Taxes/2031/W2s', 'Taxes/2031/W2s', 'Taxes/2031/Tax Returns', 'Taxes/2031/Tax Returns', 'Taxes/2031/Tax Returns',
    ]);
    expect(await sends(['RobinW2.pdf', 'W 2 2031.pdf', '20311099.pdf', 'review 2.pdf'])).toEqual(['Taxes/2031/W2s', 'Taxes/2031/W2s', 'Taxes/2031/1099s', 'Taxes/2031/Tax Returns']);
    const yearFolder = await one(tenant, `SELECT id, uuid FROM document_folders WHERE name = '2031' AND parent_id = $1`, [taxes.id]);
    expect(await goesTo()).toEqual({ folder_uuid: yearFolder.uuid, new_folder_name: null, by_file_name: true });
    // A folder someone chose wins.
    expect(await sends(['1099-B.pdf'], `?folder=${yearFolder.uuid}`)).toEqual(['Taxes/2031']);

    // Taxes moved too deep to hold a year's folders takes them itself.
    const [a, b] = [await one(tenant, `INSERT INTO document_folders (name) VALUES ('Deep') RETURNING id`), await one(tenant, `INSERT INTO document_folders (name, parent_id) SELECT 'Deeper', id FROM document_folders WHERE name = 'Deep' RETURNING id`)];
    const c = await one(tenant, `INSERT INTO document_folders (name, parent_id) VALUES ('Deepest', $1) RETURNING id`, [b.id]);
    await tenant.pool.query('DELETE FROM document_folders WHERE parent_id IN (SELECT id FROM document_folders WHERE parent_id = $1)', [taxes.id]);
    await tenant.pool.query('DELETE FROM document_folders WHERE parent_id = $1', [taxes.id]);
    await tenant.pool.query('UPDATE document_folders SET parent_id = $1 WHERE id = $2', [c.id, taxes.id]);
    expect(await sends(['Another 1099.pdf'])).toEqual(['Deeper/Deepest/Taxes']);
    await tenant.pool.query('UPDATE document_folders SET parent_id = NULL WHERE id = $1', [taxes.id]);
    await tenant.pool.query('DELETE FROM document_folders WHERE id = $1', [a.id]).catch(() => undefined);
  });

  it('refuses another ledger’s rows and figures that can’t be', async () => {
    const { filing } = await create();
    const at = `/api/tax-filings/${filing.uuid}`;
    expect(refusal(await request(app).get(`/api/tax-filings/${theirs.uuid}`))).toEqual([404, 'TAX_FILING_NOT_FOUND']);
    expect(refusal(await request(app).delete(`/api/tax-filings/${theirs.uuid}`))).toEqual([404, 'TAX_FILING_NOT_FOUND']);
    expect(refusal(await request(app).put(`${at}/forms`).send({ form: '1099-INT', account_uuid: theirAccount.uuid, status: 'received' }))).toEqual([400, 'INVALID_REFERENCE']);
    expect(refusal(await request(app).put(`${at}/forms`).send({ uuid: missing, form: '1095', issuer: 'x', status: 'received' }))).toEqual([404, 'TAX_FORM_NOT_FOUND']);
    expect(refusal(await request(app).post(`${at}/payments`).send({ jurisdiction: 'state', kind: 'refund', paid_on: '2020-01-01', amount: 5, transaction_uuid: missing }))).toEqual([400, 'INVALID_REFERENCE']);
    expect(refusal(await request(app).put(at).send({ filing_status: 'single', person_uuid: missing }))).toEqual([400, 'INVALID_REFERENCE']);
    for (const body of [{ filing_status: 'married', person_uuid: person.uuid }, { filing_status: 'married', amounts: { interest: -1 } }, { filing_status: 'married', amounts: { salary: 1 } }, { filing_status: 'married', state: 'South' }, { filing_status: 'single', filers_65: 2 }]) {
      expect(refusal(await request(app).put(at).send(body)), JSON.stringify(body)).toEqual([400, 'VALIDATION_ERROR']);
    }
  });
});

describe('paydaysToCome', () => {
  const left = (perYear: number, year: number, ...paydays: string[]) => paydaysToCome(paydays, perYear, year);

  it('counts a monthly or half-monthly year by its months, whatever the days', () => {
    expect([left(12, 2026, '2026-09-30', '2026-10-30'), left(12, 2026, '2026-11-30', '2026-12-31'), left(12, 2027, '2026-10-30')]).toEqual([2, 0, 12]);
    // The 15th and last, the 5th and 20th.
    expect([left(24, 2026, '2026-11-30', '2026-12-15'), left(24, 2026, '2026-12-15', '2026-12-31'), left(24, 2027, '2026-12-31', '2027-01-15')]).toEqual([1, 0, 23]);
    expect([left(24, 2026, '2026-11-05', '2026-11-20'), left(24, 2026, '2026-11-20', '2026-12-04')]).toEqual([2, 1]);
    // One paystub on file, or a gap before it: by the day.
    expect([left(24, 2026, '2026-12-15'), left(24, 2026, '2026-10-15', '2026-12-30')]).toEqual([1, 0]);
  });

  it('expects January 1’s in December for a job paid on the 1st, unless one is dated that day', () => {
    // November 1 is a Sunday: paid October 30.
    expect([left(12, 2026, '2026-09-01', '2026-10-01'), left(12, 2026, '2026-10-01', '2026-10-30'), left(12, 2026, '2026-12-01'), left(12, 2026, '2026-12-01', '2026-12-31')]).toEqual([3, 2, 1, 0]);
    expect([left(24, 2026, '2026-10-01', '2026-10-15', '2026-10-30'), left(24, 2026, '2026-11-13', '2026-12-01'), left(24, 2026, '2026-12-01', '2026-12-15'), left(24, 2026, '2026-12-01', '2026-12-15', '2026-12-31')]).toEqual([4, 2, 1, 0]);
    expect(left(24, 2027, '2026-12-01', '2026-12-15')).toBe(24);
    expect([left(12, 2026, '2026-01-01', '2026-12-01'), left(24, 2026, '2026-01-01', '2026-12-01', '2026-12-15')]).toEqual([0, 0]);
  });

  it('doesn’t take the 3rd, moved back to the 1st, or a month’s end moved on for a job paid on the 1st', () => {
    expect(left(12, 2026, '2026-05-01', '2026-11-03', '2026-12-03')).toBe(0);
    expect(left(12, 2026, '2026-06-01', '2026-10-30', '2026-11-30')).toBe(1);
    expect(left(12, 2026, '2026-01-02', '2026-12-01')).toBe(0);
  });

  it('keeps the larger of two checks closer than the job pays, and paydays that got smaller', () => {
    const days = (perYear: number, ...checks: [string, number][]) => paydaysOf(checks.map(([day, cents]) => ({ day, cents })), perYear);
    expect(days(24, ['2026-11-30', 5000], ['2026-12-02', 200], ['2026-12-15', 5000], ['2026-12-23', 1])).toEqual(['2026-11-30', '2026-12-15']);
    expect(days(24, ['2026-11-30', 5000], ['2026-12-11', 4000], ['2026-12-15', 5000])).toEqual(['2026-11-30', '2026-12-15']);
    expect(days(26, ['2026-10-09', 4000], ['2026-10-23', 1500], ['2026-11-06', 1500])).toEqual(['2026-10-09', '2026-10-23', '2026-11-06']);
    expect(days(52, ['2026-12-10', 900], ['2026-12-17', 900])).toEqual(['2026-12-10', '2026-12-17']);
  });

  it('counts a weekly or two-weekly year by its days', () => {
    // January 1, 2027 is a payday: paid the day before.
    expect([left(26, 2026, '2026-11-20', '2026-12-04'), left(26, 2026, '2026-12-18'), left(26, 2027, '2026-12-18')]).toEqual([2, 1, 26]);
    // 53 Thursdays in 2026, the first paid in 2025.
    expect([left(52, 2026, '2025-12-25'), left(52, 2026, '2026-12-17')]).toEqual([52, 2]);
  });
});

describe('paidVestDays', () => {
  const paid = (vestDays: string[], stubDays: string[], linkedDays: string[] = []) => [...paidVestDays({ vestDays: new Set(vestDays), linkedDays: new Set(linkedDays), stubDays, today: '2026-10-01' })].sort();

  it('gives each stub the latest vest before it no other has', () => {
    // Paid at the month's end, a day before the next vest.
    expect(paid(['2026-06-01', '2026-07-01', '2026-08-01'], ['2026-06-30', '2026-07-31'])).toEqual(['2026-06-01', '2026-07-01']);
    expect(paid(['2026-10-15', '2026-11-15'], ['2026-11-10', '2026-11-30'])).toEqual(['2026-10-15', '2026-11-15']);
    // A stub missing leaves its own vest, not the last one.
    expect(paid(['2026-02-15', '2026-03-15', '2026-04-15'], ['2026-03-20', '2026-04-20'])).toEqual(['2026-03-15', '2026-04-15']);
    expect(paid(['2026-02-15', '2026-03-15'], ['2026-03-20'], ['2026-03-15'])).toEqual(['2026-02-15', '2026-03-15']);
  });

  it('takes one stub for vests of the same days, one dated just before its vest, and none too far off', () => {
    expect(paid(['2026-05-15', '2026-05-21'], ['2026-05-29'])).toEqual(['2026-05-15', '2026-05-21']);
    expect(paid(['2026-05-15'], ['2026-05-14'])).toEqual(['2026-05-15']);
    expect(paid(['2026-05-15'], ['2026-05-01', '2026-07-01'])).toEqual([]);
    // Still to come: only a stub of its day or after.
    expect(paid(['2026-12-30'], ['2026-12-24'])).toEqual([]);
    expect(paid(['2026-12-30'], ['2026-12-31'])).toEqual(['2026-12-30']);
  });
});

describe('the estimate, on 2026-12-26', () => {
  const today = '2026-12-26';
  let tenant: TestTenant;
  let person: Ref;
  let employer: Ref;
  let filings: Ref[];

  const pay = async (date: string, lines: L[]) => {
    const earned = new Set(['regular_pay', 'bonus', 'stock_vest']);
    const gross = lines.filter(([c]) => earned.has(c)).reduce((sum, [, a]) => sum + a, 0);
    const net = lines.reduce((sum, [, a]) => sum + a, 0);
    await tenant.pool.query(
      `WITH pc AS (INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay) VALUES ($1, $2, $3, $4, $5) RETURNING id)
       INSERT INTO paycheck_line_items (paycheck_id, category_id, amount, position)
       SELECT pc.id, c.id, l.a, l.n FROM pc, jsonb_to_recordset($6::jsonb) AS l(t text, a numeric, n int) JOIN paycheck_categories c ON l.t IN (c.default_key, c.name)`,
      [person.id, employer.id, date, gross, net, JSON.stringify(lines.map(([t, a], n) => ({ t, a, n })))],
    );
  };
  const regular: L[] = [['regular_pay', 5000], ['pretax_retirement_deferral', -500], ['federal_income_tax', -600], ['state_income_tax', -200]];
  const estimate = (year: number) =>
    withTenant(tenant.tenantId, async () => {
      const rows = await readFilings();
      const people = await getDb().selectFrom('household_people').select(['id', 'uuid', 'name', 'birth_date', 'relationship']).execute();
      const answer = await new TaxEstimator(rows, people, today).estimate(rows.find((row) => row.tax_year === year)!);
      return answer!;
    });
  const line = (answer: Awaited<ReturnType<typeof estimate>>, name: TaxLine) => answer.lines.find((l) => l.line === name);

  beforeAll(async () => {
    tenant = await createTestTenant('tax estimate');
    person = await one(tenant, `INSERT INTO household_people (name, birth_date, relationship) VALUES ('Alex', '1985-04-01', 'self') RETURNING id, uuid`);
    employer = await one(tenant, `INSERT INTO employers (name) VALUES ('Made-up Co') RETURNING id, uuid`);
    await tenant.pool.query(`INSERT INTO paycheck_categories (name, parent_id, counts_as) SELECT 'stock_vest', id, 'stock_vest_pay' FROM paycheck_categories WHERE default_key = 'earnings'`);
    // Paid twice a month since October; the last of the year is still to come.
    for (const date of ['2026-10-15', '2026-10-30', '2026-11-13', '2026-11-30', '2026-12-15']) await pay(date, regular);
    await pay('2026-12-16', [['regular_pay', 0.01], ['stock_vest', 10000], ['federal_income_tax', -2200]]);
    filings = [
      await one(tenant, `INSERT INTO tax_filings (tax_year, filing_status, state) VALUES (2026, 'married', 'SC') RETURNING id, uuid`),
      await one(tenant, `INSERT INTO tax_filings (tax_year, filing_status, state) VALUES (2027, 'married', 'SC') RETURNING id, uuid`),
    ];
    await tenant.pool.query(`INSERT INTO tax_filing_amounts (tax_filing_id, line, amount) VALUES ($1, 'property_taxes', 3000), ($1, 'dividends', 900)`, [filings[0]!.id]);
    await tenant.pool.query(`INSERT INTO tax_payments (tax_filing_id, jurisdiction, kind, paid_on, amount) VALUES ($1, 'federal', 'estimated', '2026-09-15', 100), ($1, 'federal', 'balance', '2027-04-10', 77), ($1, 'federal', 'extension', '2027-04-10', 50)`, [filings[0]!.id]);
    const brokerage = await one(tenant, `INSERT INTO accounts (name, type, account_type, account_group) VALUES ('Brokerage', 'Asset', 'investment', 'other') RETURNING id, uuid`);
    const roth = await one(tenant, `INSERT INTO accounts (name, type, account_type, account_group, tax_treatment) VALUES ('Roth', 'Asset', 'investment', 'other', 'roth') RETURNING id, uuid`);
    const stock = await one(tenant, `INSERT INTO securities (ticker, name) VALUES ('MADE', 'Made-up Co') RETURNING id, uuid`);
    for (const [on, amount, qualified] of [[brokerage, 40, true], [brokerage, 10, false], [roth, 1000, true]] as const) {
      const event = await one(tenant, `INSERT INTO holding_events (account_id, security_id, event_type, event_date, total_amount) VALUES ($1, $2, 'dividend', '2026-05-01', $3) RETURNING id, uuid`, [on.id, stock.id, amount]);
      await tenant.pool.query(`INSERT INTO dividend_records (event_id, account_id, security_id, pay_date, total_amount, is_qualified) VALUES ($1, $2, $3, '2026-05-01', $4, $5)`, [event.id, on.id, stock.id, amount, qualified]);
    }
    await tenant.pool.query(`INSERT INTO security_prices (security_id, price_date, close, source) VALUES ($1, '2026-12-01', 100, 'manual'), ($1, '2026-12-02', 120, 'manual'), ($1, '2026-12-24', 90, 'manual')`, [stock.id]);
    const grant = await one(tenant, `INSERT INTO stock_grants (person_id, employer_id, security_id, grant_date, shares) VALUES ($1, $2, $3, '2025-05-15', 200) RETURNING id, uuid`, [person.id, employer.id, stock.id]);
    await tenant.pool.query(`INSERT INTO stock_vests (grant_id, vest_date, shares) VALUES ($1, '2026-11-15', 20), ($1, '2027-05-15', 100)`, [grant.id]);
  });
  afterAll(() => tenant?.cleanup());

  it('counts this year’s paychecks, the one still to come at a regular payday’s, and what was paid in', async () => {
    const answer = await estimate(2026);
    // Six regular paydays of 4,500 taxable, and the vest.
    expect(answer.jobs).toEqual([
      { person: { uuid: person.uuid, name: 'Alex' }, employer: { uuid: employer.uuid, name: 'Made-up Co' }, source: 'paychecks', wages: 37000.01, federal_withheld: 5800, state_withheld: 1200, paychecks_to_come: 1 },
    ]);
    // The $100 estimated and the $50 with the extension; not the balance.
    expect(answer.without_vests.paid).toBe(595000);
    expect([answer.vests, answer.with_vests]).toEqual([null, null]);
  });

  it('takes a typed figure over the records’, in taxable accounts only', async () => {
    const answer = await estimate(2026);
    expect(line(answer, 'dividends')).toEqual({ line: 'dividends', amount: 900, source: 'entered', instead_of: 50 });
    expect(line(answer, 'qualified_dividends')).toEqual({ line: 'qualified_dividends', amount: 40, source: 'records', instead_of: null });
    expect(line(answer, 'interest')).toMatchObject({ amount: 0, source: 'none' });
  });

  it('expects next year’s pay at 24 paydays, with its vests at the lower price beside it, and carries what repeats', async () => {
    const answer = await estimate(2027);
    expect(answer.jobs).toMatchObject([{ source: 'expected', wages: 108000, federal_withheld: 14400, paychecks_to_come: 24 }]);
    // 100 shares at $90, under the $100 median.
    expect(answer.vests).toMatchObject({ count: 1, unpriced: 0, value: 9000, federal_withheld: 1980, state_withheld: 468.9 });
    expect(answer.with_vests!.wages - answer.without_vests.wages).toBe(900000);
    expect(line(answer, 'property_taxes')).toMatchObject({ amount: 3000, source: 'last_year' });
    expect(line(answer, 'prior_year_tax')).toMatchObject({ source: 'last_year', amount: (await estimate(2026)).without_vests.total_tax / 100 });
    expect(answer).toMatchObject({ federal_rules_year: 2027, state_rules_year: 2026 });
  });

  it('counts a vest that has happened before its paystub is in, at its price', async () => {
    // Nine weeks before the paystub that has a vest: its own isn’t in.
    const vest = await one(tenant, `INSERT INTO stock_vests (grant_id, vest_date, shares) SELECT id, '2026-10-12', 10 FROM stock_grants RETURNING id, uuid`);
    const counted = async () => {
      const answer = await estimate(2026);
      expect(answer.vests).toBeNull();
      return [answer.without_vests.wages / 100, answer.jobs[0]!.federal_withheld];
    };
    // At $90, the lower of the latest and the median, then at the price recorded; 22% of it withheld.
    expect(await counted()).toEqual([37900.01, 5998]);
    await tenant.pool.query('UPDATE stock_vests SET price_per_share = 95 WHERE id = $1', [vest.id]);
    expect(await counted()).toEqual([37950.01, 6009]);
    await tenant.pool.query(`UPDATE stock_vests SET paycheck_id = (SELECT id FROM paychecks WHERE pay_date = '2026-10-15') WHERE id = $1`, [vest.id]);
    expect(await counted()).toEqual([37000.01, 5800]);
    await tenant.pool.query('DELETE FROM stock_vests WHERE id = $1', [vest.id]);
  });

  it('counts each vest without a paystub near it once, and none twice', async () => {
    const wages = async (year = 2026) => {
      const answer = await estimate(year);
      return [answer.without_vests.wages / 100, answer.vests?.count ?? 0];
    };
    const vestOn = (date: string) => one(tenant, `INSERT INTO stock_vests (grant_id, vest_date, shares) SELECT id, $1::date, 10 FROM stock_grants RETURNING id, uuid`, [date]);
    const remove = (table: 'stock_vests' | 'paychecks', id: number) => tenant.pool.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
    // Both vests are within 45 days of the one paystub: it is the later one’s, linked or not.
    const near = await vestOn('2026-12-14');
    expect(await wages()).toEqual([37000.01 + 20 * 90, 0]);
    await tenant.pool.query(`UPDATE stock_vests SET paycheck_id = (SELECT id FROM paychecks WHERE pay_date = '2026-12-16') WHERE id = $1`, [near.id]);
    expect(await wages()).toEqual([37000.01 + 20 * 90, 0]);
    await remove('stock_vests', near.id);
    // Still to come, its paystub entered ahead: in the pay already.
    const ahead = await vestOn('2026-12-30');
    expect(await wages()).toEqual([37000.01, 1]);
    await pay('2026-12-30', [['regular_pay', 0.01], ['stock_vest', 900]]);
    expect(await wages()).toEqual([37900.02, 0]);
    await tenant.pool.query(`DELETE FROM paychecks WHERE pay_date = '2026-12-30'`);
    await remove('stock_vests', ahead.id);
  });

  it('counts an estimated payment sent after its last due day toward the tax, not the penalty check', async () => {
    const before = (await estimate(2026)).without_vests;
    await tenant.pool.query(`INSERT INTO tax_payments (tax_filing_id, jurisdiction, kind, paid_on, amount) VALUES ($1, 'federal', 'estimated', '2027-01-15', 10), ($1, 'federal', 'estimated', '2027-04-10', 20)`, [filings[0]!.id]);
    const after = (await estimate(2026)).without_vests;
    expect([after.paid - before.paid, after.underpayment.paid - before.underpayment.paid]).toEqual([3000, 1000]);
    await tenant.pool.query(`DELETE FROM tax_payments WHERE kind = 'estimated' AND amount IN (10, 20)`);
  });

  it('deducts state tax in the year it was sent, whichever year it was for', async () => {
    const paid = async (year: number) => (await estimate(year)).without_vests.deduction.state_and_local_paid / 100;
    const before = [await paid(2026), await paid(2027)];
    await tenant.pool.query(`INSERT INTO tax_payments (tax_filing_id, jurisdiction, kind, paid_on, amount) VALUES ($1, 'state', 'estimated', '2026-12-20', 30), ($1, 'state', 'estimated', '2027-01-15', 40), ($1, 'state', 'refund', '2027-04-15', 5)`, [filings[0]!.id]);
    expect([await paid(2026), await paid(2027)]).toEqual([before[0]! + 30, before[1]! + 40]);
    expect((await estimate(2026)).without_vests.state.paid).toBe(120000 + 7000);
    await tenant.pool.query(`DELETE FROM tax_payments WHERE jurisdiction = 'state'`);
  });

  it('counts a paystub entered before its payday once', async () => {
    const before = await estimate(2026);
    await pay('2026-12-31', regular);
    const after = await estimate(2026);
    expect(after.jobs[0]).toMatchObject({ wages: before.jobs[0]!.wages, paychecks_to_come: 0 });
    await tenant.pool.query(`DELETE FROM paychecks WHERE pay_date = '2026-12-31'`);
    await pay('2027-01-15', regular);
    const next = await estimate(2027);
    expect(next.jobs[0]).toMatchObject({ wages: 108000, paychecks_to_come: 23 });
    await tenant.pool.query(`DELETE FROM paychecks WHERE pay_date = '2027-01-15'`);
  });

  it('counts a W-2 instead of the paychecks once it is in', async () => {
    const w2 = await one(tenant, `INSERT INTO w2s (person_id, employer_id, tax_year, wages, federal_income_tax, medicare_wages) VALUES ($1, $2, 2026, 36500, 5700, 39500) RETURNING id, uuid`, [person.id, employer.id]);
    expect((await estimate(2026)).jobs).toMatchObject([{ source: 'w2', wages: 36500, federal_withheld: 5700, state_withheld: 0, paychecks_to_come: 0 }]);
    await tenant.pool.query('DELETE FROM w2s WHERE id = $1', [w2.id]);
  });
});
