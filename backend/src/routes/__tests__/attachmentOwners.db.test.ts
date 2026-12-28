import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { promises as fsp } from 'fs';
import { DOCUMENT_RECORD_KINDS } from '@nuggets/shared';
import pool from '../../db.js';
import { createAccountsRoutes } from '../accounts.js';
import { createDataManagementRoutes } from '../data-management.js';
import { createLoanRoutes } from '../loans.js';
import { createPaychecksRoutes } from '../paychecks.js';
import { createTransactionsRoutes } from '../transactions.js';
import { createTransferRoutes } from '../transfer.js';
import { createW2Routes } from '../w2s.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { BackupService } from '../../services/BackupService.js';
import { S3BackupService } from '../../services/backup/s3Backup.js';
import { KIND_FIELDS, UPLOAD_DIR } from '../../services/attachments/AttachmentService.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A document is on any number of records (attachment_links), and deleting a record takes only its
 * links: the document stays in the library, file and all, by whichever path the record goes (its
 * own delete, the other side of a transfer, a range of transactions, an account with its opening
 * balance and holding events, a paycheck, a W-2).
 *
 * A re-split or an unsplit deletes the splits there were: their documents move to the split
 * transaction, once each.
 */
describe('documents and the records they are on', () => {
  let app: Express;
  let tenant: TestTenant;
  let merchantId: number;
  let budgetItemId: number;
  let goalId: number;
  let loan: Row;
  const stored: string[] = [];
  type Row = { id: number; uuid: string };
  type Owners = Partial<Record<(typeof OWNER_COLUMNS)[number], number>>;
  const OWNER_COLUMNS = ['transaction_id', 'budget_item_id', 'merchant_id', 'holding_event_id', 'paycheck_id', 'goal_id', 'w2_id', 'account_id', 'loan_id', 'stock_grant_id', 'stock_vest_id', 'tax_filing_id'] as const;

  const one = async <T = Row>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;

  beforeAll(async () => {
    tenant = await createTestTenant('Attachment owners');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as TenantRequest).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    });
    app.use('/api/accounts', createAccountsRoutes());
    app.use('/api/data-management', createDataManagementRoutes({ backupService: new BackupService(pool), s3BackupService: new S3BackupService(new BackupService(pool)) }));
    app.use('/api/loans', createLoanRoutes());
    app.use('/api/paychecks', createPaychecksRoutes());
    app.use('/api/transactions', createTransactionsRoutes());
    app.use('/api/transfer', createTransferRoutes());
    app.use('/api/w2s', createW2Routes());
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    merchantId = (await one(`INSERT INTO merchants (name) VALUES ('Contractor') RETURNING id`)).id;
    budgetItemId = (await one(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Repairs', 'Expense', 'Monthly') RETURNING id`)).id;
    goalId = (await one(`INSERT INTO goals (name, target_amount) VALUES ('House', 1000) RETURNING id`)).id;
    const mortgage = await newAccount('Mortgage', 'mortgage', 'loans');
    loan = await one(`INSERT INTO loans (account_id, name) VALUES ($1, 'House loan') RETURNING id, uuid`, [mortgage.id]);
  });

  afterAll(async () => {
    await Promise.all(stored.map((file) => fsp.rm(file, { force: true })));
    await tenant?.cleanup();
  });

  const newAccount = (name: string, type = 'checking', group = 'cash') =>
    one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1, $2, $3, 'Asset') RETURNING id, uuid`, [name, type, group]);
  const newTransaction = (accountId: number, date = '2026-03-01', amount = -30, type = 'expense') =>
    one(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, $2, $3, $4, 'Owner fixture') RETURNING id, uuid`, [accountId, amount, date, type]);
  /** A document linked to everything `owners` names. */
  const attach = async (name: string, owners: Owners) => {
    const row = await one(
      `INSERT INTO attachments (name, original_filename, safe_filename, file_extension, file_name) VALUES ($1, $1, '', '', '') RETURNING id, uuid`,
      [`${name}.pdf`]
    );
    for (const [column, id] of Object.entries(owners)) {
      await tenant.pool.query(`INSERT INTO attachment_links (attachment_id, ${column}) VALUES ($1, $2)`, [row.id, id]);
    }
    return row;
  };
  /** Writes document `id`'s stored file; answers its path, removed again after the tests. */
  const storeFile = async (id: number) => {
    const { safe_filename } = await one<{ safe_filename: string }>('SELECT safe_filename FROM attachments WHERE id = $1', [id]);
    const file = path.join(UPLOAD_DIR, safe_filename);
    await fsp.mkdir(UPLOAD_DIR, { recursive: true });
    await fsp.writeFile(file, '%PDF-1.4 owners');
    stored.push(file);
    return file;
  };
  const isStored = (file: string) => fsp.access(file).then(() => true, () => false);
  /** What document `id` is on now (each record once), or null once it is deleted. */
  const ownersOf = async (id: number): Promise<Owners | null> => {
    if (!(await one<Row | undefined>('SELECT id FROM attachments WHERE id = $1', [id]))) return null;
    const links = (await tenant.pool.query<Record<string, number | null>>(`SELECT ${OWNER_COLUMNS.join(', ')} FROM attachment_links WHERE attachment_id = $1`, [id])).rows;
    const owners: Record<string, number> = {};
    for (const link of links) {
      for (const [column, owner] of Object.entries(link)) {
        if (owner === null) continue;
        expect(owners[column], `${column} twice`).toBeUndefined();
        owners[column] = owner;
      }
    }
    return owners;
  };
  const split = async (parent: Row, amounts: number[]) => {
    const res = await request(app).post(`/api/transactions/${parent.uuid}/split`).send({ splits: amounts.map((amount) => ({ amount })) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.split_children as Row[]).map(({ id, uuid }) => ({ id, uuid }));
  };
  const listed = async (uuid: string) =>
    ((await request(app).get(`/api/transactions/${uuid}/attachments`).expect(200)).body.attachments as Row[]).map((a) => a.uuid).sort();

  describe('deleting a transaction', () => {
    it('takes it off its documents, which stay, on whatever else they are on', async () => {
      const account = await newAccount('Shared attachments');
      const transaction = await newTransaction(account.id);
      const own = await attach('receipt', { transaction_id: transaction.id });
      const merchants = await attach('contract', { transaction_id: transaction.id, merchant_id: merchantId });
      const items = await attach('quote', { transaction_id: transaction.id, budget_item_id: budgetItemId });
      const goals = await attach('plan', { transaction_id: transaction.id, goal_id: goalId, merchant_id: merchantId });
      const file = await storeFile(own.id);

      await request(app).delete(`/api/transactions/${transaction.uuid}`).expect(200);

      expect(await ownersOf(own.id)).toEqual({});
      expect(await isStored(file)).toBe(true);
      expect(await ownersOf(merchants.id)).toEqual({ merchant_id: merchantId });
      expect(await ownersOf(items.id)).toEqual({ budget_item_id: budgetItemId });
      expect(await ownersOf(goals.id)).toEqual({ goal_id: goalId, merchant_id: merchantId });
    });

    it('does the same for its splits and for the other side of a transfer', async () => {
      const account = await newAccount('Split and transfer');
      const parent = await newTransaction(account.id);
      const [first] = await split(parent, [-10, -20]);
      const onSplit = await attach('split contract', { transaction_id: first!.id, merchant_id: merchantId });
      await request(app).delete(`/api/transactions/${parent.uuid}`).expect(200);
      expect(await ownersOf(onSplit.id)).toEqual({ merchant_id: merchantId });

      const savings = await newAccount('Transfer to', 'savings');
      const made = await request(app)
        .post('/api/transfer')
        .send({ transaction_date: '2026-03-02', type: 'transfer', source_account_uuid: account.uuid, destination_account_uuid: savings.uuid, amount: 50 });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      const sideOf = (accountId: number) => one(`SELECT id, uuid FROM transactions WHERE account_id = $1 AND type = 'transfer'`, [accountId]);
      const out = await sideOf(account.id);
      const into = await sideOf(savings.id);
      const otherSide = await attach('slip', { transaction_id: into.id });
      await request(app).delete(`/api/transactions/${out.uuid}`).expect(200);
      expect(await ownersOf(otherSide.id)).toEqual({});
    });

    it('does the same for a range of them, and deletes nothing when one has been linked since the preview', async () => {
      const account = await newAccount('Range');
      const transaction = await newTransaction(account.id, '2026-01-10');
      const own = await attach('range receipt', { transaction_id: transaction.id });
      const later = await attach('range contract', {});
      const range = { dateFrom: '2026-01-01', dateTo: '2026-01-31', excludeBudgetPeriod: false };
      const preview = async () => (await request(app).post('/api/data-management/preview-delete-transactions').send(range).expect(200)).body.selectionKey as string;
      const deleteWith = (selectionKey: string) => request(app).post('/api/data-management/delete-transactions').send({ ...range, createBackup: false, selectionKey });

      // Put on the transaction since the preview: the deletion would take a link the preview didn't show.
      const before = await preview();
      await tenant.pool.query('INSERT INTO attachment_links (attachment_id, transaction_id) VALUES ($1, $2)', [later.id, transaction.id]);
      const outdated = await deleteWith(before);
      expect([outdated.status, outdated.body.code]).toEqual([409, 'PREVIEW_OUTDATED']);
      expect(await ownersOf(later.id)).toEqual({ transaction_id: transaction.id });

      const res = await deleteWith(await preview());
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await ownersOf(own.id)).toEqual({});
      expect(await ownersOf(later.id)).toEqual({});
    });
  });

  it('deleting an account takes it, its opening balance and its holding events off their documents, which stay', async () => {
    const account = await newAccount('Brokerage', 'investment', 'investments');
    const opening = await newTransaction(account.id, '2026-01-01', 10, 'starting balance');
    const security = await one(`INSERT INTO securities (ticker, name) VALUES ('ATTO', 'Attachment owners fund') RETURNING id`);
    const event = await one(
      `INSERT INTO holding_events (account_id, security_id, event_type, event_date, total_amount) VALUES ($1, $2, 'dividend', '2026-01-02', 5) RETURNING id`,
      [account.id, security.id]
    );
    const statement = await attach('statement', { account_id: account.id, merchant_id: merchantId });
    const eventOwn = await attach('dividend slip', { holding_event_id: event.id });
    const both = await attach('year end', { transaction_id: opening.id, holding_event_id: event.id });

    const res = await request(app).delete(`/api/accounts/${account.uuid}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    expect(await ownersOf(statement.id)).toEqual({ merchant_id: merchantId });
    expect(await ownersOf(eventOwn.id)).toEqual({});
    expect(await ownersOf(both.id)).toEqual({});
  });

  it.each([
    { kind: 'paycheck', column: 'paycheck_id', route: 'paychecks' },
    { kind: 'W-2', column: 'w2_id', route: 'w2s' },
  ] as const)('deleting a $kind keeps its documents in the library, files and all', async ({ column, route }) => {
    const person = await one(`INSERT INTO household_people (name, birth_date, relationship) VALUES ($1, '1985-04-01', 'self') RETURNING id`, [`Alex ${route}`]);
    const employer = await one(`INSERT INTO employers (name) VALUES ($1) RETURNING id`, [`Acme ${route}`]);
    const record = route === 'w2s'
      ? await one(`INSERT INTO w2s (person_id, employer_id, tax_year) VALUES ($1, $2, 2024) RETURNING id, uuid`, [person.id, employer.id])
      : await one(`INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay) VALUES ($1, $2, '2026-02-13', 0, 0) RETURNING id, uuid`, [person.id, employer.id]);
    const own = await attach(`own ${route}`, { [column]: record.id });
    const shared = await attach(`shared ${route}`, { [column]: record.id, merchant_id: merchantId });
    const files = { own: await storeFile(own.id), shared: await storeFile(shared.id) };

    const res = await request(app).delete(`/api/${route}/${record.uuid}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    expect(await ownersOf(own.id)).toEqual({});
    expect(await isStored(files.own)).toBe(true);
    expect(await ownersOf(shared.id)).toEqual({ merchant_id: merchantId });
    expect(await isStored(files.shared)).toBe(true);
  });

  describe('a split transaction', () => {
    const splitWithAttachments = async (name: string) => {
      const parent = await newTransaction((await newAccount(name)).id);
      const [first, second] = await split(parent, [-10, -20]);
      const whole = await attach('whole receipt', { transaction_id: parent.id });
      // On the parent and a split: on the parent once afterwards.
      await tenant.pool.query('INSERT INTO attachment_links (attachment_id, transaction_id) VALUES ($1, $2)', [whole.id, first!.id]);
      const attachments = {
        parents: whole,
        firsts: await attach('first receipt', { transaction_id: first!.id }),
        seconds: await attach('second receipt', { transaction_id: second!.id, merchant_id: merchantId }),
      };
      return { parent, attachments, uuids: Object.values(attachments).map((a) => a.uuid).sort() };
    };

    it('gets its splits’ documents when it is split again', async () => {
      const { parent, attachments, uuids } = await splitWithAttachments('Re-split');
      const again = await split(parent, [-5, -25]);
      expect(await listed(parent.uuid)).toEqual(uuids);
      expect(await ownersOf(attachments.seconds.id)).toEqual({ transaction_id: parent.id, merchant_id: merchantId });
      expect(await ownersOf(attachments.parents.id)).toEqual({ transaction_id: parent.id });
      for (const child of again) expect(await listed(child.uuid)).toEqual([]);
    });

    it('gets them when it is unsplit', async () => {
      const { parent, attachments, uuids } = await splitWithAttachments('Unsplit');
      await request(app).delete(`/api/transactions/${parent.uuid}/unsplit`).expect(200);
      expect(await listed(parent.uuid)).toEqual(uuids);
      expect(await ownersOf(attachments.seconds.id)).toEqual({ transaction_id: parent.id, merchant_id: merchantId });
    });

    it('leaves them on the splits when the re-split is refused', async () => {
      const { parent, attachments } = await splitWithAttachments('Refused');
      const res = await request(app).post(`/api/transactions/${parent.uuid}/split`).send({ splits: [{ amount: -1 }, { amount: -2 }] });
      expect(res.status).toBe(400);
      expect(await listed(parent.uuid)).toEqual([attachments.parents.uuid]);
    });
  });

  it('takes a deleted loan off its documents, which stay', async () => {
    const note = await attach('loan note', { loan_id: loan.id, merchant_id: merchantId });
    await request(app).delete(`/api/loans/${loan.uuid}`).expect(200);
    expect(await ownersOf(note.id)).toEqual({ merchant_id: merchantId });
  });

  // A new kind of record is a column of attachment_links with a foreign key: this fails until the
  // code knows it (KIND_FIELDS, DOCUMENT_RECORD_KINDS) and the link's check counts it.
  it('knows every kind of record a link’s foreign keys name', async () => {
    const columns = (
      await tenant.pool.query<{ column: string }>(`
        SELECT a.attname AS "column"
          FROM pg_constraint k
          JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey) AND a.attname NOT IN ('tenant_id', 'attachment_id')
         WHERE k.conrelid = 'public.attachment_links'::regclass AND k.contype = 'f'
         ORDER BY 1`)
    ).rows.map((row) => row.column);
    expect(columns).toEqual([...OWNER_COLUMNS].sort());
    expect(DOCUMENT_RECORD_KINDS.map((kind) => KIND_FIELDS[kind]).sort()).toEqual([...OWNER_COLUMNS].sort());
    const check = await one<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'public.attachment_links'::regclass AND contype = 'c'`);
    for (const column of OWNER_COLUMNS) expect(check.def, column).toContain(column);
  });
});
