import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import fs from 'fs';
import path from 'path';
import request from 'supertest';
import express, { type Express, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import {
  answerProblem,
  budgetItemDeletionReportResponseSchema,
  deletionDeleteAttachmentsResponseSchema,
  deletionMoveAttachmentsResponseSchema,
  deletionMoveBalanceResponseSchema,
  deletionMoveTransfersResponseSchema,
  deletionTransactionsFixResponseSchema,
  type BudgetItemDeletionReport,
} from '@nuggets/shared';
import { createBudgetRoutes } from '../budgets.js';
import { createBudgetPeriodRoutes } from '../budget-periods.js';
import { createTransferRoutes } from '../transfer.js';
import { UPLOAD_DIR } from '../../services/attachments/AttachmentService.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * The fixes for what keeps a budget item from being deleted, each a member's, each its own
 * request: its transactions moved to an item of the same kind or unfiled, an envelope's money
 * moved to another envelope of the same kind, its attachments moved or deleted, and its side of a
 * budget move with an outside item moved to another item of the same kind. Each keeps the rules
 * every other write keeps: one of another kind is refused, a closed month's history stays, the
 * money rules hold, and the other item's figures don't move.
 */
describe('Fixing what keeps a budget item from being deleted', () => {
  let tenant: TestTenant;
  let other: TestTenant;
  let app: Express;
  type Ref = { id: number; uuid: string; name: string };
  type Period = { id: number; uuid: string; name: string; start_date: string };
  let checking: { id: number; uuid: string };
  let savings: { id: number; uuid: string };
  let m2: Period;
  let m1: Period;
  let m0: Period;
  let seq = 0;

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = [], pool: Pool = tenant.pool) =>
    (await pool.query(text, params)).rows[0] as T;
  const all = async <T = Record<string, unknown>>(text: string, params: unknown[] = [], pool: Pool = tenant.pool) =>
    (await pool.query(text, params)).rows as T[];

  async function item(name: string, kind: { expense_type?: string; type?: string; rollover?: boolean } = {}): Promise<Ref> {
    const res = await request(app).post('/api/budgets/items').send({
      name: `${name} ${++seq}`, expense_type: kind.expense_type ?? 'Expense', type: kind.type ?? 'Monthly', rollover: kind.rollover ?? false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { id: res.body.id, uuid: res.body.uuid, name: res.body.name };
  }
  async function line(itemId: number, periodId: number): Promise<{ id: number; uuid: string }> {
    const found = await one<{ id: number; uuid: string } | undefined>(
      'SELECT id, uuid FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2', [itemId, periodId]);
    return found ?? one('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id, uuid', [periodId, itemId]);
  }
  async function event(itemId: number, periodId: number, amount: number, type = 'budget_update') {
    const { id } = await line(itemId, periodId);
    return one<{ id: number; uuid: string }>(
      `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, uuid`, [id, itemId, amount >= 0 ? 'add' : 'remove', type, Math.abs(amount)]);
  }
  /** A budget move; answers its two sides, the from side first. */
  async function move(fromId: number, toId: number, periodId: number, amount: number) {
    const from = await line(fromId, periodId);
    const to = await line(toId, periodId);
    const { uuid } = await one<{ uuid: string }>('SELECT record_transfer_event($1, $2, $3, $4, NULL) AS uuid', [from.id, to.id, amount, 'Moved']);
    const sides = await all<{ id: number; uuid: string; transaction_type: string }>(
      `SELECT id, uuid, transaction_type FROM budget_period_transactions WHERE metadata->>'transfer_uuid' = $1 ORDER BY transaction_type DESC`, [uuid]);
    return { out: sides[0] as { id: number; uuid: string }, in: sides[1] as { id: number; uuid: string } };
  }
  async function spend(itemId: number | null, periodId: number, amount: number, extra: { parent?: number; split?: boolean } = {}) {
    return one<{ id: number; uuid: string }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, budget_period_id, parent_transaction_id, is_split_parent, review_status)
       SELECT $1, $2, start_date, $3, 'Spent', $4, id, $6, $7, 'reviewed' FROM budget_period WHERE id = $5 RETURNING id, uuid`,
      [checking.id, amount, amount < 0 ? 'expense' : 'income', itemId, periodId, extra.parent ?? null, extra.split ?? false]);
  }
  /** A split of `amount` into the two parts, the first filed under `itemId`, in one transaction (the database checks the sum at COMMIT). */
  async function split(itemId: number, otherId: number, periodId: number, parts: [number, number]) {
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN');
      const insert = (amount: number, item: number | null, parent: number | null, isParent: boolean) => client.query(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, budget_period_id, parent_transaction_id, is_split_parent, review_status)
         SELECT $1, $2, start_date, 'expense', 'Split', $3, id, $5, $6, 'reviewed' FROM budget_period WHERE id = $4 RETURNING id, uuid`,
        [checking.id, amount, item, periodId, parent, isParent]);
      const parent = (await insert(parts[0] + parts[1], null, null, true)).rows[0] as { id: number; uuid: string };
      const mine = (await insert(parts[0], itemId, parent.id, false)).rows[0] as { id: number; uuid: string };
      await insert(parts[1], otherId, parent.id, false);
      await client.query('COMMIT');
      return { parent, mine };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
  const fix = (ref: Ref, name: string, body: Record<string, unknown> = {}) =>
    request(app).post(`/api/budgets/items/${ref.uuid}/deletion-fixes/${name}`).send(body);
  const reportOf = async (...uuids: string[]): Promise<BudgetItemDeletionReport> => {
    const res = await request(app).get(`/api/budgets/item-deletion/report?items=${uuids.join(',')}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(answerProblem(budgetItemDeletionReportResponseSchema, res.body)).toBeNull();
    return res.body as BudgetItemDeletionReport;
  };
  const figures = (itemId: number, periodId: number) => one<{ budget: string; actual: string; remaining: string }>(
    `SELECT calculate_budget_for_period_item(id)::text AS budget, calculate_actual_for_period_item(id)::text AS actual,
            calculate_remaining_for_period_item(id)::text AS remaining
       FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2`, [itemId, periodId]);
  const balances = () => all(`SELECT id, calculate_account_balance(id)::text AS balance FROM accounts ORDER BY id`);

  beforeAll(async () => {
    tenant = await createTestTenant('Budget item delete fixes');
    other = await createTestTenant('Budget item delete fixes, another ledger');
    app = express();
    app.use(express.json());
    app.use(((req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: false };
      next();
    }) as RequestHandler);
    app.use(tenant.context());
    app.use('/api/budgets', createBudgetRoutes());
    app.use('/api/budget-periods', createBudgetPeriodRoutes());
    app.use('/api/transfer', createTransferRoutes());
    checking = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    savings = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Savings', 'savings', 'cash', 'Asset') RETURNING id, uuid`);
    const months = await all<{ year: number; month: number }>(
      `SELECT extract(year FROM d)::int AS year, extract(month FROM d)::int AS month
         FROM generate_series(date_trunc('month', app_today()) - interval '2 months', date_trunc('month', app_today()), interval '1 month') AS d
        ORDER BY d`);
    const periods: Period[] = [];
    for (const { year, month } of months) {
      const res = await request(app).post('/api/budget-periods').send({ year, month, associate_transactions: false });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      periods.push(await one('SELECT id, uuid, name, start_date::text AS start_date FROM budget_period WHERE id = $1', [res.body.period_id]));
    }
    [m2, m1, m0] = periods as [Period, Period, Period];
    await tenant.pool.query('UPDATE budget_period SET closed_at = CURRENT_TIMESTAMP WHERE id = $1', [m2.id]);
  }, 60_000);

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  describe('its transactions', () => {
    it('moves them only to an item of the same kind: another is 409 BUDGET_ITEM_KIND_MISMATCH, itself 400, an archived one 400; nothing moved', async () => {
      const source = await item('Fuel');
      const income = await item('Bonus', { expense_type: 'Income' });
      const archived = await item('Old fuel');
      await tenant.pool.query(`UPDATE budget_items SET status = 'archived' WHERE id = $1`, [archived.id]);
      await spend(source.id, m0.id, -40);
      const kind = await fix(source, 'reassign-transactions', { into_uuid: income.uuid });
      expect([kind.status, kind.body.code, kind.body.fields]).toEqual([409, 'BUDGET_ITEM_KIND_MISMATCH', ['expense_type']]);
      expect(kind.body.message).toContain(`${source.name} is filed as Expense and ${income.name} as Income`);
      const self = await fix(source, 'reassign-transactions', { into_uuid: source.uuid });
      expect([self.status, self.body.code]).toEqual([400, 'SAME_BUDGET_ITEM']);
      const old = await fix(source, 'reassign-transactions', { into_uuid: archived.uuid });
      expect([old.status, old.body.code]).toEqual([400, 'BUDGET_ITEM_ARCHIVED']);
      expect(await one('SELECT count(*)::int AS n FROM transactions WHERE budget_item_id = $1', [source.id])).toEqual({ n: 1 });
    });

    it('moves the open months’ ones (a split’s part and a savings move’s side too), each in its period, and leaves a closed month’s', async () => {
      const source = await item('Cafe');
      const target = await item('Restaurants');
      const bystander = await item('Lunch');
      await line(source.id, m2.id);
      const closed = await spend(source.id, m2.id, -9);
      const plain = await spend(source.id, m1.id, -20);
      const { mine } = await split(source.id, bystander.id, m0.id, [-12, -8]);
      const saved = await request(app).post('/api/transfer').send({
        transaction_date: m0.start_date, type: 'savings move', budget_period_uuid: m0.uuid,
        source_account_uuid: checking.uuid, destination_account_uuid: savings.uuid, amount: 15, from_budget_item_uuid: source.uuid,
      });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      // The target has no line last month: the fix gives it one there (an open month).
      await tenant.pool.query('DELETE FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2', [target.id, m1.id]);
      const accountsBefore = await balances();
      const bystanderBefore = await figures(bystander.id, m0.id);

      const res = await fix(source, 'reassign-transactions', { into_uuid: target.uuid });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(answerProblem(deletionTransactionsFixResponseSchema, res.body)).toBeNull();
      expect(res.body).toEqual({ moved: 3, left_in_closed_months: 1 });

      const rows = await all<{ id: number; budget_item_id: number; budget_period_id: number; line_item: number | null }>(
        `SELECT t.id, t.budget_item_id, t.budget_period_id, bpi.budget_item_id AS line_item
           FROM transactions t LEFT JOIN budget_period_items bpi ON bpi.id = t.budget_period_item_id
          WHERE t.id = ANY($1::int[]) ORDER BY t.id`,
        [[plain.id, mine.id, closed.id, saved.body.source_transaction_id ?? -1]]);
      expect(rows.find((r) => r.id === plain.id)).toMatchObject({ budget_item_id: target.id, budget_period_id: m1.id, line_item: target.id });
      expect(rows.find((r) => r.id === mine.id)).toMatchObject({ budget_item_id: target.id, budget_period_id: m0.id, line_item: target.id });
      expect(rows.find((r) => r.id === closed.id)).toMatchObject({ budget_item_id: source.id, budget_period_id: m2.id });
      const side = await one<{ budget_item_id: number; type: string }>('SELECT budget_item_id, type FROM transactions WHERE uuid = $1', [saved.body.source_transaction_uuid]);
      expect(side).toEqual({ budget_item_id: target.id, type: 'savings move' });
      expect((await figures(target.id, m0.id)).actual).toBe('-27.00');
      expect((await figures(target.id, m1.id)).actual).toBe('-20.00');
      expect((await figures(source.id, m0.id)).actual).toBe('0.00');
      expect(await balances()).toEqual(accountsBefore);
      expect(await figures(bystander.id, m0.id)).toEqual(bystanderBefore);

      const read = await reportOf(source.uuid);
      expect(read.items[0]?.blockers.transactions).toMatchObject({ count: 1, movable: 0, locked: 1 });
    });

    it('unfiles them: no budget item, the period kept, back to review (a split’s parent goes back); a closed month’s stay', async () => {
      const source = await item('Snacks');
      const bystander = await item('Treats');
      await line(source.id, m2.id);
      const closed = await spend(source.id, m2.id, -3);
      const plain = await spend(source.id, m0.id, -6);
      const { parent, mine } = await split(source.id, bystander.id, m1.id, [-4, -5]);
      const accountsBefore = await balances();
      const res = await fix(source, 'unfile-transactions');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toEqual({ moved: 2, left_in_closed_months: 1 });
      const rows = await all<{ id: number; budget_item_id: number | null; budget_period_id: number | null; review_status: string }>(
        'SELECT id, budget_item_id, budget_period_id, review_status FROM transactions WHERE id = ANY($1::int[]) ORDER BY id',
        [[closed.id, plain.id, parent.id, mine.id]]);
      const byId = new Map(rows.map((r) => [r.id, r]));
      expect(byId.get(plain.id)).toMatchObject({ budget_item_id: null, budget_period_id: m0.id, review_status: 'needs review' });
      expect(byId.get(mine.id)).toMatchObject({ budget_item_id: null, budget_period_id: m1.id });
      expect(byId.get(parent.id)).toMatchObject({ review_status: 'needs review' });
      expect(byId.get(closed.id)).toMatchObject({ budget_item_id: source.id, review_status: 'reviewed' });
      expect(await balances()).toEqual(accountsBefore);
    });
  });

  describe('an envelope’s money left', () => {
    it('reports its starting balance in an open month among what goes, with the month’s planned amounts', async () => {
      const envelope = await item('Camping gear', { type: 'Envelope', rollover: true });
      await event(envelope.id, m0.id, 80, 'starting_balance');
      await event(envelope.id, m0.id, 20);
      const read = await reportOf(envelope.uuid);
      const month = read.planned_months.find((entry) => entry.period.uuid === m0.uuid);
      expect(month?.items).toEqual([{ uuid: envelope.uuid, planned: 20, starting_balance: 80 }]);
      expect(read.items[0]?.warnings.plans_in_open_months).toBe(2);
    });

    it('previews, then moves it to an envelope of the same kind in this month: this one’s plan falls by it, the other’s rises', async () => {
      const source = await item('Holiday', { type: 'Envelope', rollover: true });
      const target = await item('Travel fund', { type: 'Envelope', rollover: true });
      await event(source.id, m1.id, 100);
      await event(source.id, m0.id, 50);
      await spend(source.id, m0.id, -30);
      await event(target.id, m0.id, 20);
      const eventsBefore = await all('SELECT id FROM budget_period_transactions ORDER BY id');

      const preview = await fix(source, 'move-balance', { into_uuid: target.uuid, preview: true });
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      expect(answerProblem(deletionMoveBalanceResponseSchema, preview.body)).toBeNull();
      expect(preview.body).toMatchObject({
        preview: true,
        period: { uuid: m0.uuid },
        amount: 120,
        from: { uuid: source.uuid, planned: { before: 50, after: -70 }, balance: { before: 120, after: 0 } },
        to: { uuid: target.uuid, planned: { before: 20, after: 140 }, balance: { before: 20, after: 140 } },
      });
      expect(await all('SELECT id FROM budget_period_transactions ORDER BY id')).toEqual(eventsBefore);

      const res = await fix(source, 'move-balance', { into_uuid: target.uuid });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect({ ...res.body, preview: true }).toEqual(preview.body);
      expect(await figures(source.id, m0.id)).toMatchObject({ budget: '-70.00', remaining: '0.00' });
      expect(await figures(target.id, m0.id)).toMatchObject({ budget: '140.00', remaining: '140.00' });
      // Last month's figures stay.
      expect(await figures(source.id, m1.id)).toMatchObject({ budget: '100.00', remaining: '100.00' });
      // Two ordinary budget changes, nothing linking them.
      const added = await all<{ type: string; related_transaction_id: number | null; metadata: unknown }>(
        'SELECT type, related_transaction_id, metadata FROM budget_period_transactions WHERE NOT (id = ANY($1::int[])) ORDER BY id',
        [eventsBefore.map((e) => (e as { id: number }).id)]);
      expect(added).toEqual([
        { type: 'budget_update', related_transaction_id: null, metadata: null },
        { type: 'budget_update', related_transaction_id: null, metadata: null },
      ]);
      expect((await reportOf(source.uuid)).items[0]?.blockers.envelope).toBeNull();
    });

    it('refuses another kind (409), an item that doesn’t roll over (400), and an envelope with nothing left moves nothing', async () => {
      const source = await item('Camping', { type: 'Envelope', rollover: true });
      const monthly = await item('Monthly fun');
      await event(source.id, m0.id, 10);
      const kind = await fix(source, 'move-balance', { into_uuid: monthly.uuid });
      expect([kind.status, kind.body.code]).toEqual([409, 'BUDGET_ITEM_KIND_MISMATCH']);
      const notEnvelope = await fix(monthly, 'move-balance', { into_uuid: (await item('More fun')).uuid });
      expect([notEnvelope.status, notEnvelope.body.code]).toEqual([400, 'NOT_AN_ENVELOPE']);
      const empty = await item('Empty envelope', { type: 'Envelope', rollover: true });
      const nothing = await fix(empty, 'move-balance', { into_uuid: source.uuid });
      expect(nothing.status, JSON.stringify(nothing.body)).toBe(200);
      expect(nothing.body).toMatchObject({ amount: 0, from: { balance: { before: 0, after: 0 } }, to: { balance: { before: 10, after: 10 } } });
    });
  });

  it('moves an envelope’s money from where the report says it is: one with no line this month, and one whose lines are all in closed months', async () => {
    const own = await createTestTenant('Budget item delete fixes, no line this month');
    try {
      const ownApp = express();
      ownApp.use(express.json());
      ownApp.use(own.context());
      ownApp.use('/api/budgets', createBudgetRoutes());
      const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await own.pool.query(text, params)).rows[0] as T;
      // Last month (closed), this month and next month.
      const month = (offset: number) => q<{ id: number; uuid: string }>(
        `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
         SELECT to_char(d, 'FMMonth YYYY'), to_char(d, 'FMMonth'), extract(month FROM d)::int, extract(year FROM d)::int, d, (d + interval '1 month - 1 day')::date
           FROM (SELECT (date_trunc('month', app_today()) + make_interval(months => $1))::date AS d) m RETURNING id, uuid`, [offset]);
      const last = await month(-1);
      const now = await month(0);
      const next = await month(1);
      await own.pool.query('UPDATE budget_period SET closed_at = CURRENT_TIMESTAMP WHERE id = $1', [last.id]);
      const envelope = (name: string) => q<{ id: number; uuid: string }>(
        `INSERT INTO budget_items (name, expense_type, type, rollover) VALUES ($1, 'Expense', 'Envelope', true) RETURNING id, uuid`, [name]);
      const lineIn = (itemId: number, periodId: number) =>
        q<{ id: number }>('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id', [periodId, itemId]);
      const plan = (itemId: number, lineId: number, amount: number) => q(
        `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount) VALUES ($1, $2, 'add', 'budget_update', $3) RETURNING id`,
        [lineId, itemId, amount]);
      const report = async (uuid: string) => (await request(ownApp).get(`/api/budgets/item-deletion/report?items=${uuid}`)).body as BudgetItemDeletionReport;

      // A line next month (with 40 planned there), none this month.
      const ahead = await envelope('Next month only');
      await plan(ahead.id, (await lineIn(ahead.id, next.id)).id, 40);
      const receiver = await envelope('Receiver');
      await lineIn(receiver.id, now.id);
      await lineIn(receiver.id, next.id);
      const blocker = (await report(ahead.uuid)).items[0]?.blockers.envelope;
      expect(blocker).toEqual({ balance: 40, period: { uuid: next.uuid, name: expect.any(String), year: expect.any(Number), month_number: expect.any(Number) } });
      const preview = await request(ownApp).post(`/api/budgets/items/${ahead.uuid}/deletion-fixes/move-balance`).send({ into_uuid: receiver.uuid, preview: true });
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      // What the fix would move, and where, is what the report says.
      expect([preview.body.period.uuid, preview.body.amount]).toEqual([blocker?.period?.uuid, blocker?.balance]);
      expect(preview.body.from.balance).toEqual({ before: 40, after: 0 });
      const moved = await request(ownApp).post(`/api/budgets/items/${ahead.uuid}/deletion-fixes/move-balance`).send({ into_uuid: receiver.uuid });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      expect((await report(ahead.uuid)).items[0]?.blockers.envelope).toBeNull();
      // No line was made for it this month.
      expect(await q('SELECT count(*)::int AS n FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2', [ahead.id, now.id])).toEqual({ n: 0 });

      // Every line in a closed month: no period to move it in, as the report says.
      const shut = await envelope('Closed only');
      await plan(shut.id, (await lineIn(shut.id, last.id)).id, 15);
      expect((await report(shut.uuid)).items[0]?.blockers.envelope).toEqual({ balance: 15, period: null });
      const refused = await request(ownApp).post(`/api/budgets/items/${shut.uuid}/deletion-fixes/move-balance`).send({ into_uuid: receiver.uuid });
      expect([refused.status, refused.body.code]).toEqual([409, 'NO_OPEN_BUDGET_PERIOD']);
    } finally {
      await own.cleanup();
    }
  });

  describe('its attachments', () => {
    const attach = async (itemId: number, file: string, transactionId: number | null = null) => one<{ uuid: string }>(
      `WITH a AS (
         INSERT INTO attachments (name, original_filename, safe_filename, file_extension, file_name)
         VALUES ('Doc', 'doc.pdf', $3, 'pdf', 'doc.pdf') RETURNING id, uuid
       ), l AS (
         INSERT INTO attachment_links (attachment_id, budget_item_id, transaction_id)
         SELECT id, $1::int, NULL::int FROM a UNION ALL SELECT id, NULL, $2::int FROM a WHERE $2::int IS NOT NULL
       )
       SELECT uuid FROM a`, [itemId, transactionId, file]);
    /** The records a document is on, as `budget_item_id` / `transaction_id` pairs. */
    const linksOf = (uuid: string) => all(
      `SELECT l.budget_item_id, l.transaction_id FROM attachment_links l JOIN attachments a ON a.id = l.attachment_id
        WHERE a.uuid = $1 ORDER BY l.id`, [uuid]);

    it('moves them to any other budget item; one not on the item is a 404, nothing moved', async () => {
      const source = await item('Insurance');
      const target = await item('Paperwork', { expense_type: 'Income' });
      const a = await attach(source.id, `fix-move-${seq}-a.pdf`);
      const b = await attach(source.id, `fix-move-${seq}-b.pdf`);
      const stranger = await attach(target.id, `fix-move-${seq}-c.pdf`);
      const refused = await fix(source, 'move-attachments', { into_uuid: target.uuid, attachment_uuids: [a.uuid, stranger.uuid] });
      expect([refused.status, refused.body.code]).toEqual([404, 'ATTACHMENT_NOT_ON_ITEM']);
      expect(await linksOf(a.uuid)).toEqual([{ budget_item_id: source.id, transaction_id: null }]);
      const res = await fix(source, 'move-attachments', { into_uuid: target.uuid, attachment_uuids: [a.uuid, b.uuid] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(answerProblem(deletionMoveAttachmentsResponseSchema, res.body)).toBeNull();
      expect(res.body).toEqual({ moved: 2 });
      expect((await reportOf(source.uuid)).items[0]?.blockers.attachments).toEqual([]);
      expect(await linksOf(a.uuid)).toEqual([{ budget_item_id: target.id, transaction_id: null }]);
    });

    it('deletes the ones named, and their files; one also on a transaction is only taken off the item', async () => {
      const source = await item('Receipts');
      const txn = await spend(null, m0.id, -5);
      const file = `fix-delete-${Date.now()}-${seq}.pdf`;
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      fs.writeFileSync(path.join(UPLOAD_DIR, file), 'receipt');
      const only = await attach(source.id, file);
      const shared = await attach(source.id, `fix-delete-shared-${seq}.pdf`, txn.id);
      const res = await fix(source, 'delete-attachments', { attachment_uuids: [only.uuid, shared.uuid] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(answerProblem(deletionDeleteAttachmentsResponseSchema, res.body)).toBeNull();
      expect(res.body).toEqual({ deleted: 1, detached: 1 });
      expect(await one('SELECT count(*)::int AS n FROM attachments WHERE uuid = $1', [only.uuid])).toEqual({ n: 0 });
      expect(fs.existsSync(path.join(UPLOAD_DIR, file))).toBe(false);
      expect(await linksOf(shared.uuid)).toEqual([{ budget_item_id: null, transaction_id: txn.id }]);
      const again = await fix(source, 'delete-attachments', { attachment_uuids: [only.uuid] });
      expect([again.status, again.body.code]).toEqual([404, 'ATTACHMENT_NOT_ON_ITEM']);
    });

    it('deletes one whose file is already gone from the disk: the row goes, nothing fails', async () => {
      const source = await item('Old receipts');
      const file = `fix-delete-gone-${Date.now()}-${seq}.pdf`;
      expect(fs.existsSync(path.join(UPLOAD_DIR, file))).toBe(false);
      const gone = await attach(source.id, file);
      const res = await fix(source, 'delete-attachments', { attachment_uuids: [gone.uuid] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toEqual({ deleted: 1, detached: 0 });
      expect(await one('SELECT count(*)::int AS n FROM attachments WHERE uuid = $1', [gone.uuid])).toEqual({ n: 0 });
    });
  });

  describe('its side of a budget move with an item outside the delete', () => {
    it('moves it to an item of the same kind in the same month (previewed first); the other item keeps its side and its figures', async () => {
      const source = await item('Clothes');
      const outside = await item('Shoes');
      const target = await item('Wardrobe');
      await event(source.id, m0.id, 60);
      await event(target.id, m0.id, 10);
      const sides = await move(source.id, outside.id, m0.id, 25);
      const outsideBefore = await figures(outside.id, m0.id);
      const sourceLine = await line(source.id, m0.id);
      const targetLine = await line(target.id, m0.id);

      const preview = await fix(source, 'move-transfers', { into_uuid: target.uuid, event_uuids: [sides.out.uuid], preview: true });
      expect(preview.status, JSON.stringify(preview.body)).toBe(200);
      expect(answerProblem(deletionMoveTransfersResponseSchema, preview.body)).toBeNull();
      expect(preview.body).toEqual({
        preview: true,
        moved: 1,
        months: [{
          period: { uuid: m0.uuid, name: m0.name, year: expect.any(Number), month_number: expect.any(Number) },
          into: { uuid: target.uuid, name: target.name, planned: { before: 10, after: -15 }, left: { before: 10, after: -15 } },
        }],
      });
      expect(await one('SELECT budget_item_id FROM budget_period_transactions WHERE id = $1', [sides.out.id])).toEqual({ budget_item_id: source.id });

      const res = await fix(source, 'move-transfers', { into_uuid: target.uuid, event_uuids: [sides.out.uuid] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect({ ...res.body, preview: true }).toEqual(preview.body);
      expect(await one('SELECT budget_item_id, budget_period_item_id FROM budget_period_transactions WHERE id = $1', [sides.out.id]))
        .toEqual({ budget_item_id: target.id, budget_period_item_id: targetLine.id });
      // The other side records where the money came from: the target's line now, not the source's.
      expect(await one(`SELECT metadata->>'from_item_id' AS from_line FROM budget_period_transactions WHERE id = $1`, [sides.in.id]))
        .toEqual({ from_line: String(targetLine.id) });
      expect(sourceLine.id).not.toBe(targetLine.id);
      expect(await figures(outside.id, m0.id)).toEqual(outsideBefore);
      expect(await figures(source.id, m0.id)).toMatchObject({ budget: '60.00' });
      const read = await reportOf(source.uuid);
      expect(read.items[0]?.blockers.moves).toEqual([]);
      expect(read.can_delete).toBe(true);
    });

    it('moves a side of a move recorded the older way (two budget changes, one pointing at the other); a planned amount alone is no move (404)', async () => {
      const source = await item('Hobbies');
      const outside = await item('Crafts');
      const target = await item('Pastimes');
      const plain = await event(source.id, m0.id, 30);
      const mine = await event(source.id, m0.id, -12);
      const theirs = await event(outside.id, m0.id, 12);
      await tenant.pool.query('UPDATE budget_period_transactions SET related_transaction_id = $1 WHERE id = $2', [mine.id, theirs.id]);
      const outsideBefore = await figures(outside.id, m0.id);
      expect((await reportOf(source.uuid)).items[0]?.blockers.moves.map((m) => m.event_uuid)).toEqual([mine.uuid]);

      const alone = await fix(source, 'move-transfers', { into_uuid: target.uuid, event_uuids: [mine.uuid, plain.uuid] });
      expect([alone.status, alone.body.code]).toEqual([404, 'BUDGET_MOVE_NOT_FOUND']);
      expect(await one('SELECT budget_item_id FROM budget_period_transactions WHERE id = $1', [mine.id])).toEqual({ budget_item_id: source.id });

      const res = await fix(source, 'move-transfers', { into_uuid: target.uuid, event_uuids: [mine.uuid] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ preview: false, moved: 1 });
      expect(await one('SELECT budget_item_id FROM budget_period_transactions WHERE id = $1', [mine.id])).toEqual({ budget_item_id: target.id });
      expect(await one('SELECT related_transaction_id FROM budget_period_transactions WHERE id = $1', [theirs.id])).toEqual({ related_transaction_id: mine.id });
      expect(await figures(outside.id, m0.id)).toEqual(outsideBefore);
      expect((await reportOf(source.uuid)).items[0]?.blockers.moves).toEqual([]);
    });

    it('refuses the item on the other side (400), another kind (409), a closed month (409), and a move that isn’t the item’s (404)', async () => {
      const source = await item('Phone');
      const outside = await item('Internet');
      const income = await item('Refunds', { expense_type: 'Income' });
      const target = await item('Gadgets');
      await event(source.id, m0.id, 40);
      const open = await move(source.id, outside.id, m0.id, 5);
      await line(source.id, m2.id);
      await line(outside.id, m2.id);
      await event(source.id, m2.id, 40);
      const closed = await move(source.id, outside.id, m2.id, 5);
      const toOther = await fix(source, 'move-transfers', { into_uuid: outside.uuid, event_uuids: [open.out.uuid] });
      expect([toOther.status, toOther.body.code]).toEqual([400, 'BUDGET_MOVE_TO_OTHER_SIDE']);
      const kind = await fix(source, 'move-transfers', { into_uuid: income.uuid, event_uuids: [open.out.uuid] });
      expect([kind.status, kind.body.code]).toEqual([409, 'BUDGET_ITEM_KIND_MISMATCH']);
      const shut = await fix(source, 'move-transfers', { into_uuid: target.uuid, event_uuids: [closed.out.uuid] });
      expect([shut.status, shut.body.code]).toEqual([409, 'BUDGET_PERIOD_CLOSED']);
      const notMine = await fix(source, 'move-transfers', { into_uuid: target.uuid, event_uuids: [open.in.uuid] });
      expect([notMine.status, notMine.body.code]).toEqual([404, 'BUDGET_MOVE_NOT_FOUND']);
      expect(await one('SELECT count(*)::int AS n FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2', [target.id, m2.id])).toEqual({ n: 0 });
      expect(await all('SELECT budget_item_id FROM budget_period_transactions WHERE id IN ($1, $2) ORDER BY id', [open.out.id, closed.out.id]))
        .toEqual([{ budget_item_id: source.id }, { budget_item_id: source.id }]);
    });
  });

  it('fixes an item fully, then the report says it can be deleted', async () => {
    const source = await item('Everything', { type: 'Envelope', rollover: true });
    const target = await item('Elsewhere', { type: 'Envelope', rollover: true });
    const outside = await item('Outside', { type: 'Envelope', rollover: true });
    await event(source.id, m0.id, 90);
    await spend(source.id, m0.id, -10);
    const sides = await move(source.id, outside.id, m0.id, 5);
    await one(`WITH a AS (
                 INSERT INTO attachments (name, original_filename, safe_filename, file_extension, file_name)
                 VALUES ('Doc', 'doc.pdf', $2, 'pdf', 'doc.pdf') RETURNING id, uuid
               ), l AS (INSERT INTO attachment_links (attachment_id, budget_item_id) SELECT id, $1 FROM a)
               SELECT uuid FROM a`, [source.id, `fix-all-${seq}.pdf`]);
    const before = await reportOf(source.uuid);
    expect(before.can_delete).toBe(false);
    const entry = before.items[0];
    expect((await fix(source, 'reassign-transactions', { into_uuid: target.uuid })).status).toBe(200);
    expect((await fix(source, 'move-transfers', { into_uuid: target.uuid, event_uuids: entry?.blockers.moves.map((m) => m.event_uuid) })).status).toBe(200);
    expect((await fix(source, 'move-attachments', { into_uuid: target.uuid, attachment_uuids: entry?.blockers.attachments.map((a) => a.uuid) })).status).toBe(200);
    expect((await fix(source, 'move-balance', { into_uuid: target.uuid })).status).toBe(200);
    const after = await reportOf(source.uuid);
    expect(after).toMatchObject({ can_delete: true, may_delete: false });
    expect(sides.out.id).toBeGreaterThan(0);
  });

  it('reaches no other ledger’s item: each fix is a 404 for it, nothing changed', async () => {
    const theirs = (await other.pool.query(`INSERT INTO budget_items (name, expense_type, type, rollover) VALUES ('Theirs', 'Expense', 'Envelope', true) RETURNING id, uuid, name`)).rows[0] as Ref;
    const mine = await item('Mine', { type: 'Envelope', rollover: true });
    for (const [name, body] of [
      ['reassign-transactions', { into_uuid: mine.uuid }],
      ['unfile-transactions', {}],
      ['move-balance', { into_uuid: mine.uuid }],
      ['move-attachments', { into_uuid: mine.uuid, attachment_uuids: [mine.uuid] }],
      ['delete-attachments', { attachment_uuids: [mine.uuid] }],
      ['move-transfers', { into_uuid: mine.uuid, event_uuids: [mine.uuid] }],
    ] as const) {
      const res = await fix(theirs, name, body);
      expect([name, res.status]).toEqual([name, 404]);
      // And theirs as the target.
      if ('into_uuid' in body) {
        const into = await fix(mine, name, { ...body, into_uuid: theirs.uuid });
        expect([name, into.status]).toEqual([name, 404]);
      }
    }
    expect((await other.pool.query('SELECT count(*)::int AS n FROM budget_items WHERE id = $1', [theirs.id])).rows[0]).toEqual({ n: 1 });
  });
});
