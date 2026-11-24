import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { type Express } from 'express';
import { createTransactionsRoutes } from '../transactions.js';
import { createTransferRoutes } from '../transfer.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A transaction filed under a budget item that is deleted while the write waits for it (the
 * item's key check waits for the delete's lock on its row, then finds it gone) is refused as one
 * filed under an item that isn't there: 400 INVALID_REFERENCE, naming the field the request
 * named it by, never a 500. Each case holds the item's row FOR UPDATE as a delete does, sends
 * the write, then deletes the item and commits.
 */
describe('Filing a transaction under a budget item deleted meanwhile', () => {
  let tenant: TestTenant;
  let app: Express;
  let account: { id: number; uuid: string };
  let savings: { id: number; uuid: string };
  let period: { id: number; uuid: string; start_date: string };
  let seq = 0;

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;

  const item = async () => {
    const created = await one<{ id: number; uuid: string }>(
      `INSERT INTO budget_items (name, expense_type, type) VALUES ($1, 'Expense', 'Monthly') RETURNING id, uuid`, [`Doomed ${++seq}`]);
    await one('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id', [period.id, created.id]);
    return created;
  };
  const transaction = () => one<{ id: number; uuid: string }>(
    `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_period_id)
     VALUES ($1, -10, $2, 'expense', 'Unfiled', $3) RETURNING id, uuid`, [account.id, period.start_date, period.id]);

  /** Send `write` while the item's row is held as a delete holds it, then delete the item and commit; the write's answer. */
  async function whileDeleted(itemId: number, write: () => Promise<request.Response>): Promise<request.Response> {
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM budget_items WHERE id = $1 FOR UPDATE', [itemId]);
      const pending = write();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await client.query('DELETE FROM budget_period_items WHERE budget_item_id = $1', [itemId]);
      await client.query('DELETE FROM budget_items WHERE id = $1', [itemId]);
      await client.query('COMMIT');
      return await pending;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
  const refused = (res: request.Response, field: string) =>
    expect([res.status, res.body.code, res.body.field], JSON.stringify(res.body)).toEqual([400, 'INVALID_REFERENCE', field]);

  beforeAll(async () => {
    tenant = await createTestTenant('Filed under a deleted item');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/transactions', createTransactionsRoutes());
    app.use('/api/transfer', createTransferRoutes());
    account = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    savings = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Savings', 'savings', 'cash', 'Asset') RETURNING id, uuid`);
    period = await one(
      `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
       SELECT to_char(d, 'FMMonth YYYY'), to_char(d, 'FMMonth'), extract(month FROM d)::int, extract(year FROM d)::int, d, (d + interval '1 month - 1 day')::date
         FROM (SELECT date_trunc('month', app_today())::date AS d) m RETURNING id, uuid, start_date::text AS start_date`);
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('a new transaction, by the item’s uuid or its id', async () => {
    const byUuid = await item();
    refused(await whileDeleted(byUuid.id, () => request(app).post('/api/transactions').send({
      account_uuid: account.uuid, amount: -5, transaction_date: period.start_date, type: 'expense',
      budget_item_uuid: byUuid.uuid, budget_period_uuid: period.uuid,
    }).then((r) => r)), 'budget_item_uuid');
    const byId = await item();
    refused(await whileDeleted(byId.id, () => request(app).post('/api/transactions').send({
      account_uuid: account.uuid, amount: -5, transaction_date: period.start_date, type: 'expense',
      budget_item_id: byId.id, budget_period_uuid: period.uuid,
    }).then((r) => r)), 'budget_item_id');
  });

  it('a bulk create', async () => {
    const doomed = await item();
    refused(await whileDeleted(doomed.id, () => request(app).post('/api/transactions/bulk').send({
      transactions: [{ account_uuid: account.uuid, amount: -5, transaction_date: period.start_date, type: 'expense', budget_item_uuid: doomed.uuid, budget_period_uuid: period.uuid }],
    }).then((r) => r)), 'budget_item_uuid');
  });

  it('an edit, one transaction or many', async () => {
    const one1 = await item();
    const txn = await transaction();
    refused(await whileDeleted(one1.id, () => request(app).put(`/api/transactions/${txn.uuid}`).send({ budget_item_id: one1.id }).then((r) => r)), 'budget_item_id');
    const many = await item();
    const txn2 = await transaction();
    refused(await whileDeleted(many.id, () => request(app).put('/api/transactions/bulk').send({
      transactionUuids: [txn2.uuid], updates: { budget_item_id: many.id },
    }).then((r) => r)), 'budget_item_id');
  });

  it('a split’s part', async () => {
    const doomed = await item();
    const txn = await transaction();
    refused(await whileDeleted(doomed.id, () => request(app).post(`/api/transactions/${txn.uuid}/split`).send({
      splits: [{ amount: -4, budget_item_uuid: doomed.uuid }, { amount: -6 }],
    }).then((r) => r)), 'budget_item_uuid');
  });

  it('a savings move’s side', async () => {
    const doomed = await item();
    refused(await whileDeleted(doomed.id, () => request(app).post('/api/transfer').send({
      transaction_date: period.start_date, type: 'savings move', budget_period_uuid: period.uuid,
      source_account_uuid: account.uuid, destination_account_uuid: savings.uuid, amount: 15, from_budget_item_uuid: doomed.uuid,
    }).then((r) => r)), 'from_budget_item_uuid');
  });
});
