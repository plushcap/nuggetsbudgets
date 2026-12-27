import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { promises as fsp } from 'fs';
import { attachmentListResponseSchema, answerProblem, type RecordAttachmentResponse } from '@nuggets/shared';
import { createBudgetItemHistoryRoutes } from '../budgetItemHistory.js';
import { createDocumentLibraryRoutes } from '../documentLibrary.js';
import type { TenantRequest } from '../../middleware/tenant.js';
import { UPLOAD_DIR } from '../../services/attachments/AttachmentService.js';
import { BudgetItemArchiveService } from '../../services/budgetItems/BudgetItemArchiveService.js';
import { withTenant } from '../../db/withTenant.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

let made = 0;
/** A PDF of its own bytes each time (one the library has already isn't stored again). */
const pdf = () => Buffer.from(`%PDF-1.4\n%${(made += 1)}\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`, 'latin1');

/**
 * A budget item's documents (/api/budget-items/:uuid/attachments): an upload goes on the item, and
 * the list has its transactions' documents too, each once, by day.
 */
describe('a budget item’s documents', () => {
  let app: Express;
  let tenant: TestTenant;
  let other: TestTenant;
  let account: number;
  const item = { id: 0, uuid: '' };
  const otherItem = { id: 0, uuid: '' };

  const row = async <T extends object>(on: TestTenant, text: string, values: unknown[] = []) => (await on.pool.query<T>(text, values)).rows[0]!;
  const makeItem = (on: TestTenant, name: string) =>
    row<{ id: number; uuid: string }>(on, `INSERT INTO budget_items (name, type, expense_type) VALUES ($1, 'Monthly', 'Expense') RETURNING id, uuid`, [name]);
  const makeTransaction = (day: string, description: string, budgetItemId: number | null) =>
    row<{ id: number; uuid: string }>(
      tenant,
      `INSERT INTO transactions (account_id, amount, type, transaction_date, description, budget_item_id) VALUES ($1, -9.99, 'expense', $2, $3, $4) RETURNING id, uuid`,
      [account, day, description, budgetItemId]
    );
  /** A document of the library, on no record. */
  const makeDocument = async (name: string) =>
    ((await request(app).post('/api/documents/upload').attach('attachments', pdf(), name).expect(201)).body.documents[0] as { uuid: string }).uuid;
  const link = (document: string, kind: string, record_uuid: string) => request(app).post(`/api/documents/${document}/links`).send({ kind, record_uuid }).expect((res) => expect(res.status).toBeLessThan(300));
  const list = async (uuid: string) => {
    const { body } = await request(app).get(`/api/budget-items/${uuid}/attachments`).expect(200);
    expect(answerProblem(attachmentListResponseSchema, body)).toBeNull();
    return body.attachments as RecordAttachmentResponse[];
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Budget item documents');
    other = await createTestTenant('Budget item documents, another ledger');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as TenantRequest).tenant = { id: tenant.tenantId, isAdmin: false };
      next();
    });
    app.use('/api/budget-items', createBudgetItemHistoryRoutes());
    app.use('/api/documents', createDocumentLibraryRoutes());
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    await fsp.mkdir(UPLOAD_DIR, { recursive: true });
    account = (await row<{ id: number }>(tenant, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Made-up checking', 'checking', 'cash', 'Asset') RETURNING id`)).id;
    Object.assign(item, await makeItem(tenant, 'Made-up streaming'));
    Object.assign(otherItem, await makeItem(tenant, 'Made-up phone'));
  });

  afterAll(async () => {
    const files = await tenant?.pool.query<{ safe_filename: string }>('SELECT safe_filename FROM attachments');
    await Promise.all((files?.rows ?? []).map((file) => fsp.unlink(path.join(UPLOAD_DIR, file.safe_filename)).catch(() => undefined)));
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('takes an upload onto the item, in its own folder in Bills, listed by the day it was uploaded', async () => {
    const mine = await makeItem(tenant, 'Made-up gym');
    expect(await list(mine.uuid)).toEqual([]);
    const sent = await request(app).post(`/api/budget-items/${mine.uuid}/attachments`).attach('attachments', pdf(), 'receipt.pdf').expect(201);
    const [document, ...rest] = await list(mine.uuid);
    expect(rest).toEqual([]);
    const today = (await row<{ day: string }>(tenant, 'SELECT app_today()::text AS day')).day;
    expect(document).toMatchObject({ uuid: sent.body.attachments[0].uuid, name: 'receipt.pdf', day: today, on_record: true, transactions: [] });
    const folder = await row<{ name: string; parent: string }>(tenant, 'SELECT f.name, p.default_key AS parent FROM document_folders f JOIN document_folders p ON p.id = f.parent_id WHERE f.uuid = $1', [document!.folder_uuid]);
    expect(folder).toMatchObject({ name: 'Made-up gym', parent: 'bills' });
  });

  it('lists its transactions’ documents with its own, each once, latest first', async () => {
    const [march, april] = [await makeTransaction('2026-03-05', 'Made-up streaming', item.id), await makeTransaction('2026-04-05', '', item.id)];
    const elsewhere = await makeTransaction('2026-04-06', 'Made-up phone', otherItem.id);
    const own = await makeDocument('terms.pdf');
    const marchs = await makeDocument('march.pdf');
    const both = await makeDocument('both.pdf');
    const phone = await makeDocument('phone.pdf');
    await link(own, 'budget_item', item.uuid);
    await link(marchs, 'transaction', march.uuid);
    await link(both, 'transaction', march.uuid);
    await link(both, 'transaction', april.uuid);
    await link(both, 'budget_item', item.uuid);
    await link(phone, 'transaction', elsewhere.uuid);

    const listed = await list(item.uuid);
    expect(listed.map((d) => [d.name, d.on_record, d.transactions])).toEqual([
      ['terms.pdf', true, []],
      ['both.pdf', true, [
        { uuid: april.uuid, transaction_date: '2026-04-05', name: null },
        { uuid: march.uuid, transaction_date: '2026-03-05', name: 'Made-up streaming' },
      ]],
      ['march.pdf', false, [{ uuid: march.uuid, transaction_date: '2026-03-05', name: 'Made-up streaming' }]],
    ]);
    expect(listed.slice(1).map((d) => d.day)).toEqual(['2026-04-05', '2026-03-05']);

    // Taken off the item, it is still listed through its transactions; the transaction refiled, its document goes with it.
    await request(app).delete(`/api/documents/${both}/links/${item.uuid}`).expect(200);
    expect((await list(item.uuid)).find((d) => d.uuid === both)).toMatchObject({ on_record: false });
    await tenant.pool.query('UPDATE transactions SET budget_item_id = $1 WHERE id = $2', [otherItem.id, march.id]);
    expect((await list(item.uuid)).map((d) => d.name)).toEqual(['terms.pdf', 'both.pdf']);
    expect((await list(otherItem.uuid)).map((d) => d.name)).toEqual(['phone.pdf', 'both.pdf', 'march.pdf']);
  });

  it('brings a split transaction’s receipt to each item its splits are filed under', async () => {
    const groceries = await makeItem(tenant, 'Made-up groceries');
    const client = await tenant.pool.connect();
    let parentUuid: string;
    try {
      await client.query('BEGIN');
      const parent = (
        await client.query<{ id: number; uuid: string }>(
          `INSERT INTO transactions (account_id, amount, type, transaction_date, description, is_split_parent) VALUES ($1, -30, 'expense', '2026-05-02', 'Made-up warehouse', true) RETURNING id, uuid`,
          [account]
        )
      ).rows[0]!;
      parentUuid = parent.uuid;
      for (const amount of [-10, -20]) {
        await client.query(
          `INSERT INTO transactions (account_id, amount, type, transaction_date, description, budget_item_id, parent_transaction_id) VALUES ($1, $2, 'expense', '2026-05-02', 'Made-up split', $3, $4)`,
          [account, amount, groceries.id, parent.id]
        );
      }
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const receipt = await makeDocument('warehouse.pdf');
    await link(receipt, 'transaction', parentUuid);
    expect(await list(groceries.uuid)).toMatchObject([
      { uuid: receipt, day: '2026-05-02', on_record: false, transactions: [{ uuid: parentUuid, name: 'Made-up warehouse' }] },
    ]);
  });

  it('goes with the item’s history when the item is merged into another', async () => {
    const [from, into] = [await makeItem(tenant, 'Made-up video'), await makeItem(tenant, 'Made-up video plus')];
    const [own, shared, bill] = [await makeDocument('own.pdf'), await makeDocument('shared.pdf'), await makeDocument('bill.pdf')];
    await link(own, 'budget_item', from.uuid);
    await link(shared, 'budget_item', from.uuid);
    await link(shared, 'budget_item', into.uuid);
    await link(bill, 'transaction', (await makeTransaction('2026-02-01', 'Made-up video', from.id)).uuid);
    const user = await row<{ id: number }>(tenant, 'SELECT id FROM users ORDER BY id LIMIT 1');
    await withTenant(tenant.tenantId, () => new BudgetItemArchiveService().merge(from.uuid, into.uuid, true, user.id));
    expect((await list(into.uuid)).map((d) => [d.name, d.on_record])).toEqual([['shared.pdf', true], ['own.pdf', true], ['bill.pdf', false]]);
    expect(await list(from.uuid)).toEqual([]);
  });

  it('answers 404 for another ledger’s item, before a file is written', async () => {
    const theirs = await makeItem(other, 'Made-up theirs');
    const missing = await request(app).get(`/api/budget-items/${theirs.uuid}/attachments`);
    expect([missing.status, missing.body.error]).toEqual([404, 'Budget item not found']);
    expect((await request(app).post(`/api/budget-items/${theirs.uuid}/attachments`).attach('attachments', pdf(), 'x.pdf')).status).toBe(404);
  });
});
