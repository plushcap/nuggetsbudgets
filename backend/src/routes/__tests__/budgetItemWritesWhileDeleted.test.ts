import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { type Express, type RequestHandler } from 'express';
import { createBudgetRoutes } from '../budgets.js';
import { createTagsRoutes } from '../tags.js';
import { createTagRulesRoutes } from '../tagRules.js';
import { createConversationRoutes } from '../conversations.js';
import { createRetirementRoutes } from '../retirement.js';
import { createBillRoutes } from '../bills.js';
import { createAttachmentRoutes } from '../attachments.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A write that names a budget item while the item is being deleted: the delete holds the item's
 * row FOR UPDATE, so the write's key check (or its own lock) waits, then finds the item gone. The
 * write answers as it does for an item that isn't there (a 404, or 400 INVALID_REFERENCE for an
 * id or uuid in the body), never a 500. Each case holds the row as the delete does, sends the
 * write, deletes the item and commits.
 */
describe('Writes that name a budget item being deleted', () => {
  let tenant: TestTenant;
  let app: Express;
  let period: { id: number; start_date: string };
  let account: { id: number };
  let seq = 0;

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;
  const item = async (extra = '') => {
    const created = await one<{ id: number; uuid: string }>(
      `INSERT INTO budget_items (name, expense_type, type${extra ? ', status' : ''}) VALUES ($1, 'Expense', 'Monthly'${extra ? `, '${extra}'` : ''}) RETURNING id, uuid`,
      [`Going ${++seq}`]);
    await one('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id', [period.id, created.id]);
    return created;
  };

  async function whileDeleted(itemId: number, write: () => Promise<request.Response>, first: string[] = []): Promise<request.Response> {
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM budget_items WHERE id = $1 FOR UPDATE', [itemId]);
      // What the delete removes before it gets to the item, already gone (uncommitted) when the write arrives.
      for (const statement of first) await client.query(statement, [itemId]);
      const pending = write();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await client.query('DELETE FROM budget_item_matching_rules WHERE budget_item_id = $1', [itemId]);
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
  const answered = (res: request.Response) => `${res.status} ${res.body?.code ?? ''} ${res.body?.field ?? ''}`.trim();

  beforeAll(async () => {
    tenant = await createTestTenant('Writes while an item is deleted');
    app = express();
    app.use(express.json());
    app.use(((req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    }) as RequestHandler);
    app.use(tenant.context());
    app.use('/api/budgets', createBudgetRoutes());
    app.use('/api/tags', createTagsRoutes());
    app.use('/api/tag-rules', createTagRulesRoutes());
    app.use('/api/conversations', createConversationRoutes());
    app.use('/api/retirement', createRetirementRoutes());
    app.use('/api/bills', createBillRoutes());
    app.use('/api/attachments', createAttachmentRoutes());
    account = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`);
    period = await one(
      `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
       SELECT to_char(d, 'FMMonth YYYY'), to_char(d, 'FMMonth'), extract(month FROM d)::int, extract(year FROM d)::int, d, (d + interval '1 month - 1 day')::date
         FROM (SELECT date_trunc('month', app_today())::date AS d) m RETURNING id, start_date::text AS start_date`);
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('a matching rule made for it, by its uuid or its id: 400 INVALID_REFERENCE naming the field', async () => {
    const byUuid = await item();
    expect(answered(await whileDeleted(byUuid.id, () => request(app).post('/api/budgets/item-matching-rules')
      .send({ budget_item_uuid: byUuid.uuid, method: 'contains', matching_text: 'GOING' }).then((r) => r)))).toBe('400 INVALID_REFERENCE budget_item_uuid');
    const byId = await item();
    expect(answered(await whileDeleted(byId.id, () => request(app).post('/api/budgets/item-matching-rules')
      .send({ budget_item_id: byId.id, method: 'contains', matching_text: 'GOING' }).then((r) => r)))).toBe('400 INVALID_REFERENCE budget_item_id');
  });

  it('another item’s matching rule moved to it: 400 INVALID_REFERENCE', async () => {
    const kept = await item();
    const rule = await one<{ uuid: string }>(`INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text) VALUES ($1, 'contains', 'KEPT') RETURNING uuid`, [kept.id]);
    const doomed = await item();
    expect(answered(await whileDeleted(doomed.id, () => request(app).put(`/api/budgets/item-matching-rules/${rule.uuid}`)
      .send({ budget_item_uuid: doomed.uuid, method: 'contains', matching_text: 'KEPT' }).then((r) => r)))).toBe('400 INVALID_REFERENCE budget_item_uuid');
  });

  it('the Bills page making the due dates of a bill being deleted: the page loads, without that bill', async () => {
    const bill = await one<{ id: number; uuid: string }>(
      `INSERT INTO budget_items (name, expense_type, type, isbill, recurring_payment_frequency, recurring_next_payment_date, recurring_payment_amount)
       VALUES ('Going bill page', 'Expense', 'Monthly', true, 1, $1, 25) RETURNING id, uuid`, [period.start_date]);
    const res = await whileDeleted(bill.id, () => request(app).get(`/api/bills?month=${period.start_date.slice(0, 7)}`).then((r) => r));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(bill.uuid);
  });

  it('a payment linked to a due date of a bill being deleted (the delete removes its due dates first): 404', async () => {
    const bill = await one<{ id: number; uuid: string }>(
      `INSERT INTO budget_items (name, expense_type, type, isbill, recurring_payment_frequency, recurring_next_payment_date, recurring_payment_amount)
       VALUES ('Going bill link', 'Expense', 'Monthly', true, 1, $1, 30) RETURNING id, uuid`, [period.start_date]);
    const due = await one<{ uuid: string }>(
      'INSERT INTO bill_occurrences (budget_item_id, due_date, expected_amount) VALUES ($1, $2, -30) RETURNING uuid', [bill.id, period.start_date]);
    const paid = await one<{ uuid: string }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -30, $2, 'expense', 'Bill') RETURNING uuid`,
      [account.id, period.start_date]);
    const res = await whileDeleted(bill.id, () => request(app).post(`/api/bills/occurrences/${due.uuid}/payments`)
      .send({ transaction_uuid: paid.uuid }).then((r) => r), ['DELETE FROM bill_occurrences WHERE budget_item_id = $1']);
    expect(answered(res), JSON.stringify(res.body)).toBe('404 NOT_FOUND');
  });

  it('restoring it: 404', async () => {
    const doomed = await item('archived');
    expect(answered(await whileDeleted(doomed.id, () => request(app).post(`/api/budgets/items/${doomed.uuid}/restore`).then((r) => r)))).toBe('404 NOT_FOUND');
  });

  it('a tag, a report root’s tag, a tag rule, a chat message, a retirement spending row, a bill payment, an attachment: as for an item that isn’t there, no server error', async () => {
    const tag = await one<{ id: number; uuid: string }>(`INSERT INTO tags (name) VALUES ('Going tag') RETURNING id, uuid`);
    const results: Record<string, string> = {};
    let doomed = await item();
    results.tag = answered(await whileDeleted(doomed.id, () => request(app).post(`/api/tags/budget-items/${doomed.uuid}/tags`).send({ tag_id: tag.id }).then((r) => r)));
    // A report root's tag, which replaces the item's tag of the root.
    const root = await one<{ id: number }>(`INSERT INTO tags (name, is_report_root) VALUES ('Going root', true) RETURNING id`);
    const had = await one<{ id: number }>(`INSERT INTO tags (name, parent_id) VALUES ('Going had', $1) RETURNING id`, [root.id]);
    const child = await one<{ id: number }>(`INSERT INTO tags (name, parent_id) VALUES ('Going child', $1) RETURNING id`, [root.id]);
    doomed = await item();
    await tenant.pool.query(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'budget_item', $2)`, [had.id, doomed.id]);
    results.rootTag = answered(await whileDeleted(doomed.id, () => request(app).post(`/api/tags/budget-items/${doomed.uuid}/tags`).send({ tag_id: child.id }).then((r) => r)));
    doomed = await item();
    results.rule = answered(await whileDeleted(doomed.id, () => request(app).post('/api/tag-rules').send({
      name: 'Going rule', tag_uuid: tag.uuid, applies_to: 'budget_items',
      conditions: { field: 'group', conditions: [{ field: 'budget_item', uuids: [doomed.uuid] }] },
    }).then((r) => r)));
    doomed = await item();
    results.message = answered(await whileDeleted(doomed.id, () => request(app).post('/api/conversations')
      .send({ body: 'Going', links: [{ type: 'budget_item', uuid: doomed.uuid }] }).then((r) => r)));
    const plan = await one<{ uuid: string }>(`INSERT INTO retirement_plans (name) VALUES ('Going plan') RETURNING uuid`);
    doomed = await item();
    results.spending = answered(await whileDeleted(doomed.id, () => request(app).put(`/api/retirement/plans/${plan.uuid}/spending/${doomed.uuid}`)
      .send({ fate: 'excluded' }).then((r) => r)));
    const bill = await one<{ id: number; uuid: string }>(
      `INSERT INTO budget_items (name, expense_type, type, isbill, recurring_payment_frequency, recurring_next_payment_date, recurring_payment_amount)
       VALUES ('Going bill', 'Expense', 'Monthly', true, 1, $1, 40) RETURNING id, uuid`, [period.start_date]);
    const paid = await one<{ uuid: string }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -40, $2, 'expense', 'Bill') RETURNING uuid`,
      [account.id, period.start_date]);
    results.bill = answered(await whileDeleted(bill.id, () => request(app).post(`/api/bills/${bill.uuid}/payments`)
      .send({ transaction_uuid: paid.uuid, due_date: period.start_date }).then((r) => r)));
    doomed = await item();
    results.attachment = answered(await whileDeleted(doomed.id, () => request(app).post('/api/attachments/upload')
      .field('budget_item_id', String(doomed.id))
      .attach('attachments', Buffer.from('%PDF-1.4\n%going\n'), { filename: 'going.pdf', contentType: 'application/pdf' })
      .then((r) => r)));
    // Each answers as for an item that isn't there.
    expect(results).toEqual({
      tag: '404 NOT_FOUND',
      rootTag: '404 NOT_FOUND',
      rule: '400 INVALID_REFERENCE conditions (budget item)',
      message: '400 INVALID_REFERENCE links',
      spending: '404 NOT_FOUND',
      bill: '404 NOT_FOUND',
      attachment: '404 NOT_FOUND',
    });
  });
});
