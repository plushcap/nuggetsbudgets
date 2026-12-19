import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { promises as fsp } from 'fs';
import pool from '../../db.js';
import { createAccountsRoutes } from '../accounts.js';
import { createDataManagementRoutes } from '../data-management.js';
import { createPaychecksRoutes } from '../paychecks.js';
import { createTransactionsRoutes } from '../transactions.js';
import { createTransferRoutes } from '../transfer.js';
import { createW2Routes } from '../w2s.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { BackupService } from '../../services/BackupService.js';
import { UPLOAD_DIR } from '../../services/attachments/AttachmentService.js';
import { answerError } from '../../utils/apiError.js';
import { inTransaction } from '../../test/inTransaction.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * An attachment goes with its last owner. It can be on several things at once, and deleting one
 * whose rows take their attachments with them (a transaction, a holding event, a paycheck or a
 * W-2: ON DELETE CASCADE) deleted the whole row, so a merchant, a budget item or a goal lost its
 * document. Now the deleted row only comes off it (detach_shared_attachments), by whichever path
 * it goes: its own delete, the other side of a transfer, a range of transactions, an account with
 * its opening balance and holding events. One that was only the deleted row's still goes with it.
 *
 * A re-split or an unsplit deletes the splits there were, which took their attachments with them:
 * those move to the split transaction.
 */
describe('attachments and the rows they are on', () => {
  let app: Express;
  let tenant: TestTenant;
  let merchantId: number;
  let budgetItemId: number;
  let goalId: number;
  const stored: string[] = [];
  type Row = { id: number; uuid: string };
  type Owners = Partial<Record<(typeof OWNER_COLUMNS)[number], number>>;
  const OWNER_COLUMNS = ['transaction_id', 'budget_item_id', 'merchant_id', 'holding_event_id', 'paycheck_id', 'goal_id', 'w2_id'] as const;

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
    app.use('/api/data-management', createDataManagementRoutes({ backupService: new BackupService(pool) }));
    app.use('/api/paychecks', createPaychecksRoutes());
    app.use('/api/transactions', createTransactionsRoutes());
    app.use('/api/transfer', createTransferRoutes());
    app.use('/api/w2s', createW2Routes());
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    merchantId = (await one(`INSERT INTO merchants (name) VALUES ('Contractor') RETURNING id`)).id;
    budgetItemId = (await one(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Repairs', 'Expense', 'Monthly') RETURNING id`)).id;
    goalId = (await one(`INSERT INTO goals (name, target_amount) VALUES ('House', 1000) RETURNING id`)).id;
  });

  afterAll(async () => {
    await Promise.all(stored.map((file) => fsp.rm(file, { force: true })));
    await tenant?.cleanup();
  });

  const newAccount = (name: string, type = 'checking', group = 'cash') =>
    one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1, $2, $3, 'Asset') RETURNING id, uuid`, [name, type, group]);
  const newTransaction = (accountId: number, date = '2026-03-01', amount = -30, type = 'expense') =>
    one(`INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, $2, $3, $4, 'Owner fixture') RETURNING id, uuid`, [accountId, amount, date, type]);
  /** An attachment on everything `owners` names. */
  const attach = (name: string, owners: Owners) => {
    const columns = Object.keys(owners);
    return one(
      `INSERT INTO attachments (name, original_filename, safe_filename, file_extension, file_name, ${columns.join(', ')})
       VALUES ($1, $1, '', '', '', ${columns.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id, uuid`,
      [`${name}.pdf`, ...Object.values(owners)]
    );
  };
  /** Writes attachment `id`'s stored file; answers its path, removed again after the tests. */
  const storeFile = async (id: number) => {
    const { safe_filename } = await one<{ safe_filename: string }>('SELECT safe_filename FROM attachments WHERE id = $1', [id]);
    const file = path.join(UPLOAD_DIR, safe_filename);
    await fsp.mkdir(UPLOAD_DIR, { recursive: true });
    await fsp.writeFile(file, '%PDF-1.4 owners');
    stored.push(file);
    return file;
  };
  const isStored = (file: string) => fsp.access(file).then(() => true, () => false);
  /** What attachment `id` is on now, or null once it is deleted. */
  const ownersOf = async (id: number): Promise<Owners | null> => {
    const row = await one<Record<string, number | null> | undefined>(`SELECT ${OWNER_COLUMNS.join(', ')} FROM attachments WHERE id = $1`, [id]);
    return row ? Object.fromEntries(Object.entries(row).filter(([, owner]) => owner !== null)) : null;
  };
  /** The answer of the request `send` makes while `write` is uncommitted: it waits for it, and then `write` commits. */
  const whileHolding = async (write: string, params: unknown[], send: () => request.Test): Promise<request.Response> => {
    const { answer } = await inTransaction(tenant.pool, async (first) => {
      const pid = (await first.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await first.query(write, params);
      const answer = send().then((res) => res);
      await expect
        .poll(async () => (await tenant.pool.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid])).rowCount, { timeout: 8000 })
        .toBe(1);
      return { answer };
    });
    return answer;
  };
  const split = async (parent: Row, amounts: number[]) => {
    const res = await request(app).post(`/api/transactions/${parent.uuid}/split`).send({ splits: amounts.map((amount) => ({ amount })) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.split_children as Row[]).map(({ id, uuid }) => ({ id, uuid }));
  };
  const listed = async (uuid: string) =>
    ((await request(app).get(`/api/transactions/${uuid}/attachments`).expect(200)).body.attachments as Row[]).map((a) => a.uuid).sort();

  describe('deleting a transaction', () => {
    it('takes its own attachments, and only comes off those on something else too', async () => {
      const account = await newAccount('Shared attachments');
      const transaction = await newTransaction(account.id);
      const own = await attach('receipt', { transaction_id: transaction.id });
      const merchants = await attach('contract', { transaction_id: transaction.id, merchant_id: merchantId });
      const items = await attach('quote', { transaction_id: transaction.id, budget_item_id: budgetItemId });
      const goals = await attach('plan', { transaction_id: transaction.id, goal_id: goalId, merchant_id: merchantId });

      await request(app).delete(`/api/transactions/${transaction.uuid}`).expect(200);

      expect(await ownersOf(own.id)).toBeNull();
      expect(await ownersOf(merchants.id)).toEqual({ merchant_id: merchantId });
      expect(await ownersOf(items.id)).toEqual({ budget_item_id: budgetItemId });
      expect(await ownersOf(goals.id)).toEqual({ goal_id: goalId, merchant_id: merchantId });
    });

    it('does the same for its splits and for the other side of a transfer', async () => {
      const account = await newAccount('Split and transfer');
      const parent = await newTransaction(account.id);
      const [first] = await split(parent, [-10, -20]);
      const onSplit = await attach('split contract', { transaction_id: first!.id, merchant_id: merchantId });
      const splitOwn = await attach('split receipt', { transaction_id: first!.id });
      await request(app).delete(`/api/transactions/${parent.uuid}`).expect(200);
      expect(await ownersOf(onSplit.id)).toEqual({ merchant_id: merchantId });
      expect(await ownersOf(splitOwn.id)).toBeNull();

      const savings = await newAccount('Transfer to', 'savings');
      const made = await request(app)
        .post('/api/transfer')
        .send({ transaction_date: '2026-03-02', type: 'transfer', source_account_uuid: account.uuid, destination_account_uuid: savings.uuid, amount: 50 });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      const sideOf = (accountId: number) => one(`SELECT id, uuid FROM transactions WHERE account_id = $1 AND type = 'transfer'`, [accountId]);
      const out = await sideOf(account.id);
      const into = await sideOf(savings.id);
      const otherSide = await attach('statement', { transaction_id: into.id, merchant_id: merchantId });
      const otherSideOwn = await attach('slip', { transaction_id: into.id });
      await request(app).delete(`/api/transactions/${out.uuid}`).expect(200);
      expect(await ownersOf(otherSide.id)).toEqual({ merchant_id: merchantId });
      expect(await ownersOf(otherSideOwn.id)).toBeNull();
    });

    it('does the same for a range of them, and deletes nothing when one has been shared since the preview', async () => {
      const account = await newAccount('Range');
      const transaction = await newTransaction(account.id, '2026-01-10');
      const own = await attach('range receipt', { transaction_id: transaction.id });
      const shared = await attach('range contract', { transaction_id: transaction.id });
      const range = { dateFrom: '2026-01-01', dateTo: '2026-01-31', excludeBudgetPeriod: false };
      const preview = async () => (await request(app).post('/api/data-management/preview-delete-transactions').send(range).expect(200)).body.selectionKey as string;
      const deleteWith = (selectionKey: string) => request(app).post('/api/data-management/delete-transactions').send({ ...range, createBackup: false, selectionKey });

      // Put on a goal since the preview: it would stay now, where the preview's would have gone.
      const before = await preview();
      await tenant.pool.query('UPDATE attachments SET goal_id = $1 WHERE id = $2', [goalId, shared.id]);
      const outdated = await deleteWith(before);
      expect([outdated.status, outdated.body.code]).toEqual([409, 'PREVIEW_OUTDATED']);
      expect(await ownersOf(shared.id)).toEqual({ transaction_id: transaction.id, goal_id: goalId });

      const res = await deleteWith(await preview());
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(await ownersOf(own.id)).toBeNull();
      expect(await ownersOf(shared.id)).toEqual({ goal_id: goalId });
    });

    // Read as staying on the goal, then deleted with its transaction, once the goal's side was off it.
    it('waits, in a range, for a change of what an attachment is on, and then deletes nothing', async () => {
      const account = await newAccount('Range at once');
      const transaction = await newTransaction(account.id, '2025-11-10');
      const shared = await attach('range plan', { transaction_id: transaction.id, goal_id: goalId });
      const range = { dateFrom: '2025-11-01', dateTo: '2025-11-30', excludeBudgetPeriod: false };
      const { selectionKey } = (await request(app).post('/api/data-management/preview-delete-transactions').send(range).expect(200)).body as { selectionKey: string };

      const deletion = await whileHolding('UPDATE attachments SET goal_id = NULL WHERE id = $1', [shared.id], () =>
        request(app).post('/api/data-management/delete-transactions').send({ ...range, createBackup: false, selectionKey })
      );
      expect([deletion.status, deletion.body.code]).toEqual([409, 'PREVIEW_OUTDATED']);
      expect(await ownersOf(shared.id)).toEqual({ transaction_id: transaction.id });
    });
  });

  it('deleting an account takes it off what its opening balance and its holding events share', async () => {
    const account = await newAccount('Brokerage', 'investment', 'investments');
    const opening = await newTransaction(account.id, '2026-01-01', 10, 'starting balance');
    const security = await one(`INSERT INTO securities (ticker, name) VALUES ('ATTO', 'Attachment owners fund') RETURNING id`);
    const event = await one(
      `INSERT INTO holding_events (account_id, security_id, event_type, event_date, total_amount) VALUES ($1, $2, 'dividend', '2026-01-02', 5) RETURNING id`,
      [account.id, security.id]
    );
    const openingShared = await attach('opening statement', { transaction_id: opening.id, merchant_id: merchantId });
    const eventShared = await attach('trade confirmation', { holding_event_id: event.id, merchant_id: merchantId });
    const eventOwn = await attach('dividend slip', { holding_event_id: event.id });
    // On two rows the account takes with it, and nothing else: it goes with the second.
    const both = await attach('year end', { transaction_id: opening.id, holding_event_id: event.id });

    const res = await request(app).delete(`/api/accounts/${account.uuid}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    expect(await ownersOf(openingShared.id)).toEqual({ merchant_id: merchantId });
    expect(await ownersOf(eventShared.id)).toEqual({ merchant_id: merchantId });
    expect(await ownersOf(eventOwn.id)).toBeNull();
    expect(await ownersOf(both.id)).toBeNull();
  });

  it.each([
    { kind: 'paycheck', column: 'paycheck_id', route: 'paychecks' },
    { kind: 'W-2', column: 'w2_id', route: 'w2s' },
  ] as const)('deleting a $kind removes the files of its own documents, and keeps one on something else too, file and all', async ({ column, route }) => {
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

    expect(await ownersOf(own.id)).toBeNull();
    expect(await isStored(files.own)).toBe(false);
    expect(await ownersOf(shared.id)).toEqual({ merchant_id: merchantId });
    expect(await isStored(files.shared)).toBe(true);
  });

  // Each delete alone leaves the other owner; the second to commit must see that, and take the
  // row with it, not leave one on nothing (attachments_has_relationship would refuse the delete).
  it('goes with the second of its two owners when both are deleted at once', async () => {
    const account = await newAccount('Both at once');
    const transaction = await newTransaction(account.id);
    const person = await one(`INSERT INTO household_people (name, birth_date, relationship) VALUES ('Sam', '1987-09-12', 'self') RETURNING id`);
    const employer = await one(`INSERT INTO employers (name) VALUES ('Both at once') RETURNING id`);
    const w2 = await one(`INSERT INTO w2s (person_id, employer_id, tax_year) VALUES ($1, $2, 2023) RETURNING id, uuid`, [person.id, employer.id]);
    const attachment = await attach('both at once', { transaction_id: transaction.id, w2_id: w2.id });
    const file = await storeFile(attachment.id);
    const res = await whileHolding('DELETE FROM transactions WHERE id = $1', [transaction.id], () => request(app).delete(`/api/w2s/${w2.uuid}`));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await ownersOf(attachment.id)).toBeNull();
    expect(await isStored(file)).toBe(false);
  });

  describe('a split transaction', () => {
    const splitWithAttachments = async (name: string) => {
      const parent = await newTransaction((await newAccount(name)).id);
      const [first, second] = await split(parent, [-10, -20]);
      const attachments = {
        parents: await attach('whole receipt', { transaction_id: parent.id }),
        firsts: await attach('first receipt', { transaction_id: first!.id }),
        seconds: await attach('second receipt', { transaction_id: second!.id, merchant_id: merchantId }),
      };
      return { parent, attachments, uuids: Object.values(attachments).map((a) => a.uuid).sort() };
    };

    it('gets its splits’ attachments when it is split again', async () => {
      const { parent, attachments, uuids } = await splitWithAttachments('Re-split');
      const again = await split(parent, [-5, -25]);
      expect(await listed(parent.uuid)).toEqual(uuids);
      expect(await ownersOf(attachments.seconds.id)).toEqual({ transaction_id: parent.id, merchant_id: merchantId });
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

  // A new kind of owner is a column with a foreign key: these fail until it is in
  // attachment_is_shared, and, where its rows take their attachments with them, until its table
  // has the trigger, for that column.
  describe('every owner a foreign key names', () => {
    const ownerKeys = async () =>
      (
        await tenant.pool.query<{ column: string; owner: string; on_delete: string; detaches: boolean }>(`
          SELECT a.attname AS "column", k.confrelid::regclass::text AS owner, k.confdeltype AS on_delete,
                 EXISTS (SELECT 1 FROM pg_trigger t
                          WHERE t.tgrelid = k.confrelid AND t.tgfoid = 'public.detach_shared_attachments()'::regprocedure
                            AND t.tgenabled = 'O' AND pg_get_triggerdef(t.oid) ~ 'BEFORE DELETE .* FOR EACH ROW EXECUTE'
                            AND t.tgargs = convert_to(a.attname::text, 'UTF8') || '\\x00'::bytea) AS detaches
            FROM pg_constraint k
            JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey) AND a.attname <> 'tenant_id'
           WHERE k.conrelid = 'public.attachments'::regclass AND k.contype = 'f'
           ORDER BY 1`)
      ).rows;

    it('counts in attachment_is_shared', async () => {
      const columns = (await ownerKeys()).map((key) => key.column);
      expect(columns).toEqual([...OWNER_COLUMNS].sort());
      const shared = async (on: string[]) =>
        (
          await one<{ shared: boolean }>('SELECT attachment_is_shared(jsonb_populate_record(NULL::attachments, $1::jsonb)) AS shared', [
            JSON.stringify(Object.fromEntries(on.map((column) => [column, 1]))),
          ])
        ).shared;
      for (const [i, column] of columns.entries()) {
        expect(await shared([column]), column).toBe(false);
        const other = columns[(i + 1) % columns.length]!;
        expect(await shared([column, other]), `${column} and ${other}`).toBe(true);
      }
    });

    it('comes off its shared attachments before they cascade, where they do', async () => {
      const keys = await ownerKeys();
      expect(keys.some((key) => key.on_delete === 'c')).toBe(true);
      for (const key of keys) expect(key.detaches, key.owner).toBe(key.on_delete === 'c');
    });
  });
});
