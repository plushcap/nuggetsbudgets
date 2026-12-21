import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { type Express, type RequestHandler } from 'express';
import { Pool } from 'pg';
import {
  answerProblem,
  budgetItemDeletedResponseSchema,
  budgetItemDeletionReportResponseSchema,
  type BudgetItemDeletionReport,
} from '@nuggets/shared';
import { createBudgetRoutes } from '../budgets.js';
import { createBudgetPeriodRoutes } from '../budget-periods.js';
import { createTransactionsRoutes } from '../transactions.js';
import { createTagRulesRoutes } from '../tagRules.js';
import { withTenant } from '../../db/withTenant.js';
import { BudgetItemDeletionService } from '../../services/budgetItems/BudgetItemDeletionService.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * Deleting budget items that have history (POST /api/budgets/item-deletion, a ledger admin's),
 * and the report a member reads first (GET /api/budgets/item-deletion/report).
 *
 * The ledger has four months: two closed (M3, M2, closed as they were, which saved their
 * statements) and two open (M1, M0, this month), and three items of its own with history in
 * every month, whose figures no delete may move. Each test makes the items it deletes.
 */
describe('Deleting budget items with history', () => {
  let tenant: TestTenant;
  let other: TestTenant;
  let owner: Pool;
  let app: Express;
  let admin = true;
  type Ref = { id: number; uuid: string; name: string };
  type Period = { id: number; uuid: string; name: string; start_date: string };
  let account: { id: number; uuid: string };
  let groceries: Ref;
  let rainyDay: Ref;
  let pay: Ref;
  let m3: Period;
  let m2: Period;
  let m1: Period;
  let m0: Period;
  let seq = 0;

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = [], pool: Pool = tenant.pool) =>
    (await pool.query(text, params)).rows[0] as T;
  const all = async <T = Record<string, unknown>>(text: string, params: unknown[] = [], pool: Pool = tenant.pool) =>
    (await pool.query(text, params)).rows as T[];

  /** An item, made through the route (a line in each open month), of the kind given. */
  async function item(name: string, kind: { expense_type?: string; type?: string; rollover?: boolean } = {}): Promise<Ref> {
    const res = await request(app).post('/api/budgets/items').send({
      name: `${name} ${++seq}`,
      expense_type: kind.expense_type ?? 'Expense',
      type: kind.type ?? 'Monthly',
      rollover: kind.rollover ?? false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { id: res.body.id, uuid: res.body.uuid, name: res.body.name };
  }
  /** The item's line in the period, made when it has none (a closed month's too: a fixture). */
  async function line(itemId: number, periodId: number): Promise<{ id: number; uuid: string }> {
    const found = await one<{ id: number; uuid: string } | undefined>(
      'SELECT id, uuid FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2', [itemId, periodId]);
    return found ?? one('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id, uuid', [periodId, itemId]);
  }
  /** A budget event on the item's line (a fixture: closed months too). */
  async function event(itemId: number, periodId: number, amount: number, type = 'budget_update') {
    const { id } = await line(itemId, periodId);
    return one<{ id: number; uuid: string }>(
      `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, uuid`,
      [id, itemId, amount >= 0 ? 'add' : 'remove', type, Math.abs(amount)],
    );
  }
  /** A budget move between two items' lines in a period, as record_transfer_event records one. */
  async function move(fromId: number, toId: number, periodId: number, amount: number) {
    const from = await line(fromId, periodId);
    const to = await line(toId, periodId);
    await one('SELECT record_transfer_event($1, $2, $3, $4, NULL) AS uuid', [from.id, to.id, amount, 'Moved']);
    return all<{ id: number; uuid: string; budget_item_id: number }>(
      `SELECT id, uuid, budget_item_id FROM budget_period_transactions
        WHERE type = 'transfer' AND budget_period_item_id IN ($1, $2) ORDER BY id DESC LIMIT 2`,
      [from.id, to.id],
    );
  }
  /** A transaction filed under the item in the period, dated its first day (a fixture: closed months too). */
  async function spend(itemId: number | null, periodId: number, amount: number) {
    return one<{ id: number; uuid: string }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, budget_period_id)
       SELECT $1, $2, start_date, $3, 'Spent', $4, id FROM budget_period WHERE id = $5 RETURNING id, uuid`,
      [account.id, amount, amount < 0 ? 'expense' : 'income', itemId, periodId],
    );
  }
  const report = (...uuids: string[]) => request(app).get(`/api/budgets/item-deletion/report?items=${uuids.join(',')}`);
  const remove = (...uuids: string[]) => request(app).post('/api/budgets/item-deletion').send({ items: uuids });
  const reportOf = async (...uuids: string[]): Promise<BudgetItemDeletionReport> => {
    const res = await report(...uuids);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(answerProblem(budgetItemDeletionReportResponseSchema, res.body)).toBeNull();
    return res.body as BudgetItemDeletionReport;
  };

  /** Every figure of the closed months but the items' own, the saved statements, and the account's balance. */
  const untouched = async (except: number[]) => ({
    lines: await all(
      `SELECT bpi.budget_period_id, bpi.budget_item_id,
              calculate_budget_for_period_item(bpi.id)::text AS budget, calculate_actual_for_period_item(bpi.id)::text AS actual,
              calculate_transfers_for_period_item(bpi.id)::text AS transfers, calculate_remaining_for_period_item(bpi.id)::text AS remaining
         FROM budget_period_items bpi JOIN budget_period bp ON bp.id = bpi.budget_period_id
        WHERE bp.closed_at IS NOT NULL AND NOT (bpi.budget_item_id = ANY($1::int[]))
        ORDER BY bpi.id`,
      [except],
    ),
    statements: await all('SELECT budget_period_id, closed_at, statement FROM budget_period_close_statements ORDER BY budget_period_id'),
    balance: await one('SELECT calculate_account_balance($1)::text AS balance', [account.id]),
    others: await all(
      `SELECT bpi.id, calculate_budget_for_period_item(bpi.id)::text AS budget, calculate_remaining_for_period_item(bpi.id)::text AS remaining
         FROM budget_period_items bpi WHERE bpi.budget_item_id = ANY($1::int[]) ORDER BY bpi.id`,
      [[groceries.id, rainyDay.id, pay.id]],
    ),
  });

  /**
   * Everywhere the database could still name the item: its id in every key into budget_items and
   * its lines' ids in every key into budget_period_items, the keyless references (tags, notes,
   * the goals archive, a budget move's record of a line), and its uuid and its lines' uuids in
   * every text, uuid, array or JSON column of every table. Read as the owner, across ledgers.
   */
  async function namesOf(ref: Ref, lines: { id: number; uuid: string }[]): Promise<string[]> {
    const found: string[] = [];
    const lineIds = lines.map((l) => l.id);
    const keys = await all<{ tbl: string; col: string; ref: string }>(
      `SELECT c.conrelid::regclass::text AS tbl, a.attname AS col, c.confrelid::regclass::text AS ref
         FROM pg_constraint c
         JOIN LATERAL unnest(c.conkey) AS k(attnum) ON true
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
        WHERE c.contype = 'f' AND c.confrelid IN ('budget_items'::regclass, 'budget_period_items'::regclass) AND a.attname <> 'tenant_id'`,
      [], owner,
    );
    expect(keys.length).toBeGreaterThanOrEqual(13);
    for (const key of keys) {
      const ids = key.ref === 'budget_items' ? [ref.id] : lineIds;
      const { n } = await one<{ n: number }>(`SELECT count(*)::int AS n FROM ${key.tbl} WHERE "${key.col}" = ANY($1::int[])`, [ids], owner);
      if (n > 0) found.push(`${key.tbl}.${key.col}`);
    }
    const keyless: Array<[string, string, unknown[]]> = [
      ['taggings', "taggable_type = 'budget_item' AND taggable_id = $1", [ref.id]],
      ['annotations', "(subject_type = 'budget_item' AND subject_id = $1) OR (subject_type = 'budget_period_item' AND subject_id = ANY($2::int[]))", [ref.id, lineIds]],
      ['goal_history_archive', "goal_id = $1 OR (kind IN ('item_kind', 'item_goal_fields') AND source_id = $1) OR row_data->>'budget_item_id' = $1::text", [ref.id]],
      ['budget_period_transactions', "metadata->>'to_item_id' = ANY($1::text[]) OR metadata->>'from_item_id' = ANY($1::text[])", [lineIds.map(String)]],
      ['goal_history_archive', "row_data->'metadata'->>'to_item_id' = ANY($1::text[]) OR row_data->'metadata'->>'from_item_id' = ANY($1::text[])", [lineIds.map(String)]],
    ];
    for (const [table, where, params] of keyless) {
      const { n } = await one<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params, owner);
      if (n > 0) found.push(`${table} (no key)`);
    }
    const columns = await all<{ table_name: string; column_name: string }>(
      `SELECT c.table_name, c.column_name
         FROM information_schema.columns c
         JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
          AND c.data_type IN ('uuid', 'text', 'character varying', 'jsonb', 'json', 'ARRAY')`,
      [], owner,
    );
    const patterns = [ref.uuid, ...lines.map((l) => l.uuid)].map((uuid) => `%${uuid}%`);
    for (const column of columns) {
      const { n } = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM public."${column.table_name}" WHERE "${column.column_name}"::text ILIKE ANY($1::text[])`, [patterns], owner);
      if (n > 0) found.push(`${column.table_name}.${column.column_name} (uuid)`);
    }
    return found;
  }

  beforeAll(async () => {
    tenant = await createTestTenant('Budget item delete');
    other = await createTestTenant('Budget item delete, another ledger');
    owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL || process.env.DATABASE_URL, max: 2 });
    app = express();
    app.use(express.json());
    const asMember: RequestHandler = (req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: admin };
      next();
    };
    app.use(asMember);
    app.use(tenant.context());
    app.use('/api/budgets', createBudgetRoutes());
    app.use('/api/budget-periods', createBudgetPeriodRoutes());
    app.use('/api/transactions', createTransactionsRoutes());
    app.use('/api/tag-rules', createTagRulesRoutes());

    account = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
    groceries = await one(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Groceries', 'Expense', 'Monthly') RETURNING id, uuid, name`);
    rainyDay = await one(`INSERT INTO budget_items (name, expense_type, type, rollover) VALUES ('Rainy day', 'Expense', 'Envelope', true) RETURNING id, uuid, name`);
    pay = await one(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Pay', 'Income', 'Monthly') RETURNING id, uuid, name`);

    const months = await all<{ year: number; month: number }>(
      `SELECT extract(year FROM d)::int AS year, extract(month FROM d)::int AS month
         FROM generate_series(date_trunc('month', app_today()) - interval '3 months', date_trunc('month', app_today()), interval '1 month') AS d
        ORDER BY d`,
    );
    const periods: Period[] = [];
    for (const { year, month } of months) {
      const res = await request(app).post('/api/budget-periods').send({ year, month, associate_transactions: false });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      periods.push(await one('SELECT id, uuid, name, start_date::text AS start_date FROM budget_period WHERE id = $1', [res.body.period_id]));
    }
    [m3, m2, m1, m0] = periods as [Period, Period, Period, Period];
    for (const period of periods) {
      await event(groceries.id, period.id, 300);
      await spend(groceries.id, period.id, -120);
      await event(rainyDay.id, period.id, 50);
      await event(pay.id, period.id, 2000);
      await spend(pay.id, period.id, 2000);
    }
    // M3 and M2 closed as they are, which saves their statements.
    const closed = await request(app).post(`/api/budget-periods/${m1.uuid}/close-earlier`);
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM budget_period_close_statements')).n).toBe(2);
  }, 60_000);

  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
    await other?.cleanup();
  });

  it('reports an item whose history is all in open months as safe, with what goes with it, and a ledger admin deletes it: nothing names it after', async () => {
    const doomed = await item('Dining');
    // Its planned amounts this month and last, an empty line in a closed month, and what hangs off it.
    await event(doomed.id, m0.id, 80);
    await event(doomed.id, m1.id, 60);
    const closedLine = await line(doomed.id, m2.id);
    const m0Line = await line(doomed.id, m0.id);
    await one(`INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text) VALUES ($1, 'contains', 'DINER') RETURNING id`, [doomed.id]);
    const tag = await one<{ id: number }>(`INSERT INTO tags (name) VALUES ($1) RETURNING id`, [`Eating out ${seq}`]);
    await one(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'budget_item', $2) RETURNING id`, [tag.id, doomed.id]);
    // A tag rule naming it (for what is filed under it: nothing, so it tags nothing).
    const tagUuid = (await one<{ uuid: string }>('SELECT uuid FROM tags WHERE id = $1', [tag.id])).uuid;
    const rule = await request(app).post('/api/tag-rules').send({
      name: 'Dining out',
      tag_uuid: tagUuid,
      conditions: { field: 'group', conditions: [{ field: 'budget_item', uuids: [doomed.uuid] }] },
    });
    expect(rule.status, JSON.stringify(rule.body)).toBe(201);
    await one(`INSERT INTO annotations (subject_type, subject_id, kind, body) VALUES ('budget_item', $1, 'note', 'A note') RETURNING id`, [doomed.id]);
    await one(`INSERT INTO annotations (subject_type, subject_id, kind, body) VALUES ('budget_period_item', $1, 'note', 'On its line') RETURNING id`, [m0Line.id]);
    const elsewhere = await one<{ id: number }>(
      `INSERT INTO annotations (subject_type, subject_id, kind, body, applied_ref) VALUES ('budget_item', $1, 'note', 'Changed it', $2) RETURNING id`,
      [groceries.id, JSON.stringify({ type: 'budget_item', uuid: doomed.uuid, field: 'instructions' })],
    );
    const agentNote = await one<{ id: number }>(
      `INSERT INTO annotations (subject_type, subject_id, kind, body, meta) VALUES ('budget_item', $1, 'observation', 'Candidates', $2) RETURNING id`,
      [groceries.id, JSON.stringify({ candidates: [doomed.uuid, groceries.uuid], confidence: 0.8, picked: { uuid: doomed.uuid } })],
    );
    // A goal's budget move with it, as the goals migration archived it: the row is the goal's, its record of the line is this item's.
    const goalMove = await one<{ id: number }>(
      `INSERT INTO goal_history_archive (kind, goal_id, source_id, row_data) VALUES ('event', 999999999, 1, $1) RETURNING id`,
      [JSON.stringify({ id: 1, type: 'transfer', metadata: { transfer_uuid: '01a20000-0000-7000-8000-000000000000', from_item_id: m0Line.id } })],
    );
    await one(`INSERT INTO bill_occurrences (budget_item_id, due_date, expected_amount) VALUES ($1, app_today() + 3, -40) RETURNING uuid`, [doomed.id]);
    await one(`INSERT INTO budget_item_usage_history (budget_item_id, transaction_description) VALUES ($1, 'DINER') RETURNING id`, [doomed.id]);
    const alert = await one<{ id: number }>(
      `INSERT INTO budget_alert_tracking (user_id, budget_period_item_id, budget_item_id, budget_period_id, over_amount, budget_amount, spent_amount)
       VALUES ($1, $2, $3, $4, 5, 80, 85) RETURNING id`, [tenant.userId, m0Line.id, doomed.id, m0.id]);
    await one(
      `INSERT INTO notifications (user_id, recipient_email, notification_type, subject, template_data, status)
       VALUES ($1, 'x@test.local', 'budget_item', 'Over budget', $2, 'sent') RETURNING id`,
      [tenant.userId, JSON.stringify({ rule: 'over', periodItem: m0Line.uuid })]);
    await one(
      `INSERT INTO notifications (user_id, recipient_email, notification_type, subject, template_data, status, related_alert_tracking_id)
       VALUES ($1, 'x@test.local', 'budget_overspending', 'Over budget', '{}', 'sent', $2) RETURNING id`, [tenant.userId, alert.id]);
    await one(`INSERT INTO notification_deliveries (rule_key, user_id, subject_key) VALUES ('over', $1, $2) RETURNING id`, [tenant.userId, `budget_item:${m0Line.uuid}`]);
    await one(`INSERT INTO goal_history_archive (kind, source_id, row_data) VALUES ('item_kind', $1, '{"expense_type":"Savings"}') RETURNING id`, [doomed.id]);
    await one(`INSERT INTO goal_history_archive (kind, source_id, row_data) VALUES ('account_link', 1, $1) RETURNING id`, [JSON.stringify({ budget_item_id: doomed.id })]);
    const plan = await one<{ id: number; uuid: string }>(`INSERT INTO retirement_plans (name) VALUES ('Retire at 60') RETURNING id, uuid`);
    await one(`INSERT INTO retirement_spending_items (plan_id, budget_item_id, fate) VALUES ($1, $2, 'continues') RETURNING id`, [plan.id, doomed.id]);
    const lines = await all<{ id: number; uuid: string }>('SELECT id, uuid FROM budget_period_items WHERE budget_item_id = $1 ORDER BY id', [doomed.id]);
    expect(lines).toHaveLength(3);

    const before = await untouched([doomed.id]);
    const read = await reportOf(doomed.uuid);
    expect(read).toMatchObject({ can_delete: true, may_delete: true, reopen: [] });
    const [entry] = read.items;
    expect(entry).toMatchObject({
      uuid: doomed.uuid,
      safe: true,
      blockers: { transactions: null, closed_months: [], envelope: null, attachments: [], moves: [] },
      warnings: {
        lines: { count: 3, in_closed_months: 1 },
        plans_in_open_months: 2,
        matching_rules: 1,
        tags: 1,
        notes: 2,
        alerts: 1,
        merchant_suggestions: 1,
        notifications: 2,
        archive_rows: 3,
        applied_refs: 2,
        retirement_spending: { rows: 1, plans: [{ uuid: plan.uuid, name: 'Retire at 60' }] },
        tag_rules: [{ uuid: rule.body.uuid, name: 'Dining out' }],
      },
    });
    expect(entry?.warnings.bills.occurrences).toBe(1);
    expect(entry?.warnings.bills.upcoming_due_dates).toHaveLength(1);
    // This month's and last month's plans: the month's planned expenses fall by them, and "Left" (no envelope plan) doesn't move.
    expect(read.planned_months.map((month) => month.period.uuid)).toEqual([m1.uuid, m0.uuid]);
    const thisMonth = read.planned_months[1];
    expect(thisMonth?.items).toEqual([{ uuid: doomed.uuid, planned: 80, starting_balance: 0 }]);
    expect((thisMonth?.planned_expenses.before ?? 0) - (thisMonth?.planned_expenses.after ?? 0)).toBe(80);
    expect(thisMonth?.left.before).toBe(thisMonth?.left.after);

    // A member reads the report; only a ledger admin deletes.
    admin = false;
    const asMember = await reportOf(doomed.uuid);
    expect(asMember).toMatchObject({ can_delete: true, may_delete: false });
    admin = true;

    // The sweep sees it everywhere before the delete.
    const named = await namesOf(doomed, lines);
    expect(named).toEqual(expect.arrayContaining([
      'budget_items.uuid (uuid)', 'budget_period_items.budget_item_id', 'budget_period_transactions.budget_item_id', 'taggings (no key)',
      'annotations (no key)', 'goal_history_archive (no key)', 'notifications.template_data (uuid)', 'annotations.applied_ref (uuid)',
      'notification_deliveries.subject_key (uuid)', 'retirement_spending_items.budget_item_id', 'bill_occurrences.budget_item_id',
      'tag_rule_references.budget_item_id',
    ]));

    const res = await remove(doomed.uuid);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(answerProblem(budgetItemDeletedResponseSchema, res.body)).toBeNull();
    expect(res.body).toEqual({
      deleted: [{ uuid: doomed.uuid, name: doomed.name }],
      counts: {
        events: 2, lines: 3, lines_in_closed_months: 1, matching_rules: 1, bill_occurrences: 1, alerts: 1, merchant_suggestions: 1,
        retirement_spending: 1, notifications: 2, archive_rows: 2, applied_refs: 2, tags: 1, notes: 2,
      },
    });
    expect(await namesOf(doomed, lines)).toEqual([]);
    // The rule that named it is turned off, never loosened to match without it.
    const ruleAfter = await request(app).get(`/api/tag-rules/${rule.body.uuid}`);
    expect(ruleAfter.body).toMatchObject({ is_active: false, problem: 'budget_item_deleted' });
    expect(await one('SELECT applied_ref FROM annotations WHERE id = $1', [elsewhere.id])).toEqual({ applied_ref: null });
    // Only what names it leaves the agent's meta; the goal's archived move keeps its row, not the line.
    expect(await one('SELECT meta FROM annotations WHERE id = $1', [agentNote.id])).toEqual({ meta: { candidates: [groceries.uuid], confidence: 0.8, picked: {} } });
    expect(await one(`SELECT row_data->'metadata' AS metadata FROM goal_history_archive WHERE id = $1`, [goalMove.id]))
      .toEqual({ metadata: { transfer_uuid: '01a20000-0000-7000-8000-000000000000' } });
    // The closed months (the empty line went), the statements, the account and the other items as they were.
    expect(await untouched([doomed.id])).toEqual(before);
    expect(closedLine.id).toBeGreaterThan(0);
  });

  it('lets no member run the delete, and leaves the item as it was', async () => {
    const kept = await item('Hobbies');
    await event(kept.id, m0.id, 25);
    admin = false;
    try {
      // The router alone: requireTenantAdmin answers before the handler.
      const res = await remove(kept.uuid);
      expect([res.status, res.body.code]).toEqual([403, 'TENANT_ADMIN_REQUIRED']);
    } finally {
      admin = true;
    }
    expect(await one('SELECT count(*)::int AS n FROM budget_items WHERE id = $1', [kept.id])).toEqual({ n: 1 });
    expect((await reportOf(kept.uuid)).can_delete).toBe(true);
  });

  it('reports every blocker with what its fix needs, and refuses the delete (409, the fresh report), deleting nothing', async () => {
    const busy = await item('Travel', { type: 'Envelope', rollover: true });
    const outside = await item('Gifts', { type: 'Envelope', rollover: true });
    await event(busy.id, m0.id, 200);
    await spend(busy.id, m0.id, -45.5);
    await spend(busy.id, m1.id, -10);
    await spend(busy.id, m2.id, -7);
    await event(busy.id, m3.id, 15, 'starting_balance');
    await move(busy.id, outside.id, m0.id, 20);
    await one(
      `WITH a AS (
         INSERT INTO attachments (name, original_filename, safe_filename, file_extension, file_name, file_size, mime_type)
         VALUES ('Receipt', 'receipt.pdf', $2, 'pdf', 'receipt.pdf', 1234, 'application/pdf') RETURNING id, uuid
       ), l AS (INSERT INTO attachment_links (attachment_id, budget_item_id) SELECT id, $1 FROM a)
       SELECT uuid FROM a`,
      [busy.id, `deletion-test-${seq}.pdf`]);
    const read = await reportOf(busy.uuid);
    expect(read.can_delete).toBe(false);
    const [entry] = read.items;
    expect(entry?.safe).toBe(false);
    expect(entry?.blockers.transactions).toMatchObject({ count: 3, movable: 2, locked: 1 });
    expect(entry?.blockers.transactions?.months.map((month) => [month.period?.uuid, month.period?.closed, month.count, month.amount, month.locked])).toEqual([
      [m2.uuid, true, 1, -7, 1],
      [m1.uuid, false, 1, -10, 0],
      [m0.uuid, false, 1, -45.5, 0],
    ]);
    expect(entry?.blockers.closed_months.map((month) => [month.period.uuid, month.events, month.transactions])).toEqual([
      [m3.uuid, 1, 0],
      [m2.uuid, 0, 1],
    ]);
    // Newest first, down to the earliest month holding its history.
    expect(read.reopen.map((month) => [month.uuid, month.holds_history])).toEqual([[m2.uuid, true], [m3.uuid, true]]);
    // Its money left this month: 15 + 200 - 7 - 10 - 45.50 - 20.
    expect(entry?.blockers.envelope).toEqual({ balance: 132.5, period: { uuid: m0.uuid, name: m0.name, year: expect.any(Number), month_number: expect.any(Number) } });
    expect(entry?.blockers.attachments).toHaveLength(1);
    expect(entry?.blockers.attachments[0]).toMatchObject({ name: 'Receipt', file_size: 1234, also_linked: false });
    expect(entry?.blockers.attachments[0]?.download_url).toMatch(/^\/api\/attachments\/file\/[0-9a-f-]{36}$/);
    expect(entry?.blockers.moves).toHaveLength(1);
    expect(entry?.blockers.moves[0]).toMatchObject({ amount: 20, direction: 'out', other_item: { uuid: outside.uuid, name: outside.name }, period: { uuid: m0.uuid, closed: false } });

    const before = await all('SELECT id FROM budget_period_transactions WHERE budget_item_id IN ($1, $2) ORDER BY id', [busy.id, outside.id]);
    const res = await remove(busy.uuid);
    expect([res.status, res.body.code]).toEqual([409, 'BUDGET_ITEM_DELETE_BLOCKED']);
    expect(answerProblem(budgetItemDeletionReportResponseSchema, res.body.report)).toBeNull();
    expect(res.body.report.items[0].blockers.moves).toHaveLength(1);
    expect(res.body.error).toBe(`${busy.name} can’t be deleted yet`);
    expect(await all('SELECT id FROM budget_period_transactions WHERE budget_item_id IN ($1, $2) ORDER BY id', [busy.id, outside.id])).toEqual(before);
    expect(await one('SELECT count(*)::int AS n FROM budget_items WHERE id = $1', [busy.id])).toEqual({ n: 1 });
  });

  it('deletes several items at once: a budget move between two of them goes with them; one with an item left outside blocks', async () => {
    const a = await item('Pets');
    const b = await item('Vet');
    const c = await item('Toys');
    await event(a.id, m0.id, 100);
    await event(b.id, m1.id, 10);
    await move(a.id, b.id, m0.id, 30);
    await move(b.id, c.id, m1.id, 5);

    const pair = await reportOf(a.uuid, b.uuid);
    expect(pair.can_delete).toBe(false);
    const vet = pair.items.find((entry) => entry.uuid === b.uuid);
    expect(vet?.blockers.moves.map((m) => m.other_item.uuid)).toEqual([c.uuid]);
    expect(pair.items.find((entry) => entry.uuid === a.uuid)).toMatchObject({ safe: true, warnings: { plans_in_open_months: 1 } });
    // The move between the two counts once, and as no planned amount of either.
    expect(pair.moves_between_deleted).toBe(1);
    expect(vet?.warnings.plans_in_open_months).toBe(1);
    const refused = await remove(a.uuid, b.uuid);
    expect([refused.status, refused.body.code]).toEqual([409, 'BUDGET_ITEM_DELETE_BLOCKED']);

    const lines = await all<{ id: number; uuid: string; budget_item_id: number }>(
      'SELECT id, uuid, budget_item_id FROM budget_period_items WHERE budget_item_id IN ($1, $2, $3) ORDER BY id', [a.id, b.id, c.id]);
    const before = await untouched([a.id, b.id, c.id]);
    const three = await reportOf(a.uuid, b.uuid, c.uuid);
    expect(three.can_delete).toBe(true);
    expect(three.moves_between_deleted).toBe(2);
    expect(three.items.map((entry) => entry.warnings.plans_in_open_months)).toEqual([1, 1, 0]);
    expect(three.items.map((entry) => entry.uuid)).toEqual([a.uuid, b.uuid, c.uuid]);
    const res = await remove(c.uuid, a.uuid, b.uuid);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.deleted.map((d: { uuid: string }) => d.uuid).sort()).toEqual([a.uuid, b.uuid, c.uuid].sort());
    expect(res.body.counts.events).toBe(6);
    for (const ref of [a, b, c]) expect(await namesOf(ref, lines.filter((l) => l.budget_item_id === ref.id))).toEqual([]);
    expect(await untouched([a.id, b.id, c.id])).toEqual(before);
  });

  it('counts a move recorded the older way (two planned amounts pointing at each other) once, as a move and no planned amount', async () => {
    const a = await item('Hobby');
    const b = await item('Crafts');
    await event(a.id, m0.id, 50);
    const out = await event(a.id, m0.id, -7);
    const into = await event(b.id, m0.id, 7);
    await tenant.pool.query('UPDATE budget_period_transactions SET related_transaction_id = $1 WHERE id = $2', [into.id, out.id]);
    await tenant.pool.query('UPDATE budget_period_transactions SET related_transaction_id = $1 WHERE id = $2', [out.id, into.id]);
    await move(a.id, b.id, m0.id, 5);
    const read = await reportOf(a.uuid, b.uuid);
    expect(read.can_delete).toBe(true);
    expect(read.moves_between_deleted).toBe(2);
    expect(read.items.map((entry) => entry.warnings.plans_in_open_months)).toEqual([1, 0]);
    const res = await remove(a.uuid, b.uuid);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // One planned amount and two moves of two sides each.
    expect(res.body.counts.events).toBe(1 + 2 * 2);
  });

  it('reads every blocker again under its locks: a transaction filed after the report, or a month closed, makes the delete refuse', async () => {
    const late = await item('Garden');
    await event(late.id, m0.id, 40);
    expect((await reportOf(late.uuid)).can_delete).toBe(true);
    // Filed after the report was read, through the app.
    const filed = await request(app).post('/api/transactions').send({
      account_uuid: account.uuid, amount: -12, transaction_date: m0.start_date, type: 'expense',
      budget_item_uuid: late.uuid, budget_period_uuid: m0.uuid, description: 'Seeds',
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    const res = await remove(late.uuid);
    expect([res.status, res.body.code]).toEqual([409, 'BUDGET_ITEM_DELETE_BLOCKED']);
    expect(res.body.report.items[0].blockers.transactions).toMatchObject({ count: 1, movable: 1 });
    expect(await one('SELECT count(*)::int AS n FROM budget_items WHERE id = $1', [late.id])).toEqual({ n: 1 });
  });

  it('waits for a transaction being filed under it, then refuses: the delete reads the blockers under its locks', async () => {
    const raced = await item('Coffee');
    await event(raced.id, m0.id, 15);
    expect((await reportOf(raced.uuid)).can_delete).toBe(true);
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, budget_period_id)
         VALUES ($1, -4.5, $2, 'expense', 'Latte', $3, $4)`, [account.id, m0.start_date, raced.id, m0.id]);
      const pending = remove(raced.uuid).then((r) => r);
      await new Promise((resolve) => setTimeout(resolve, 400));
      await client.query('COMMIT');
      const res = await pending;
      expect([res.status, res.body.code]).toEqual([409, 'BUDGET_ITEM_DELETE_BLOCKED']);
      expect(res.body.report.items[0].blockers.transactions).toMatchObject({ count: 1 });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    expect(await one('SELECT count(*)::int AS n FROM transactions WHERE budget_item_id = $1', [raced.id])).toEqual({ n: 1 });
  });

  it('refuses when a month holding its history was closed after the report', async () => {
    const own = await createTestTenant('Budget item delete, a month closed meanwhile');
    try {
      const ownApp = express();
      ownApp.use(express.json());
      ownApp.use(((req, _res, next) => {
        (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: own.tenantId, isAdmin: true };
        next();
      }) as RequestHandler);
      ownApp.use(own.context());
      ownApp.use('/api/budgets', createBudgetRoutes());
      const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await own.pool.query(text, params)).rows[0] as T;
      const period = await q<{ id: number }>(
        `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
         SELECT to_char(d, 'FMMonth YYYY'), to_char(d, 'FMMonth'), extract(month FROM d)::int, extract(year FROM d)::int, d, (d + interval '1 month - 1 day')::date
           FROM (SELECT (date_trunc('month', app_today()) - interval '1 month')::date AS d) m RETURNING id`);
      const doomed = await q<Ref>(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Lunches', 'Expense', 'Monthly') RETURNING id, uuid, name`);
      const row = await q<{ id: number }>('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id', [period.id, doomed.id]);
      await q(`INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount) VALUES ($1, $2, 'add', 'budget_update', 30) RETURNING id`, [row.id, doomed.id]);
      const first = await request(ownApp).get(`/api/budgets/item-deletion/report?items=${doomed.uuid}`);
      expect(first.body.can_delete).toBe(true);
      await own.pool.query('UPDATE budget_period SET closed_at = CURRENT_TIMESTAMP WHERE id = $1', [period.id]);
      const res = await request(ownApp).post('/api/budgets/item-deletion').send({ items: [doomed.uuid] });
      expect([res.status, res.body.code]).toEqual([409, 'BUDGET_ITEM_DELETE_BLOCKED']);
      expect(res.body.report.items[0].blockers.closed_months).toHaveLength(1);
      expect(res.body.report.reopen).toHaveLength(1);
      expect(await q('SELECT count(*)::int AS n FROM budget_period_transactions WHERE budget_item_id = $1', [doomed.id])).toEqual({ n: 1 });
    } finally {
      await own.cleanup();
    }
  });

  it('guards the closed months: should a blocker be missed, a closed figure that would move refuses the delete (409) and nothing is deleted', async () => {
    const leaky = new (class extends BudgetItemDeletionService {
      protected override blocked(): boolean {
        return false;
      }
    })();
    const missed = await item('Books');
    // A line in the closed month, as an item there when it was closed has: its spending counts in the month's figures.
    await line(missed.id, m2.id);
    await spend(missed.id, m2.id, -33);
    const before = await untouched([]);
    await expect(withTenant(tenant.tenantId, () => leaky.delete([missed.uuid], tenant.userId))).rejects.toMatchObject({
      status: 409,
      code: 'BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH',
      details: { budget_period_uuid: m2.uuid, budget_period_name: m2.name },
    });
    expect(await one('SELECT count(*)::int AS n FROM budget_items WHERE id = $1', [missed.id])).toEqual({ n: 1 });
    expect(await one('SELECT count(*)::int AS n FROM transactions WHERE budget_item_id = $1', [missed.id])).toEqual({ n: 1 });
    expect(await untouched([])).toEqual(before);
  });

  it('guards what is filed under a closed month too: a missed transaction there, on an item with no line in it, refuses the delete', async () => {
    const leaky = new (class extends BudgetItemDeletionService {
      protected override blocked(): boolean {
        return false;
      }
    })();
    const missed = await item('Magazines');
    // No line in the closed month (made after it was closed), so no line's figures count it.
    await spend(missed.id, m2.id, -8);
    await expect(withTenant(tenant.tenantId, () => leaky.delete([missed.uuid], tenant.userId))).rejects.toMatchObject({
      status: 409,
      code: 'BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH',
      details: { budget_period_uuid: m2.uuid },
    });
    expect(await one('SELECT budget_item_id FROM transactions WHERE budget_item_id = $1', [missed.id])).toEqual({ budget_item_id: missed.id });
  });

  it('deletes an item merged into another: the other side of a move it made records the target’s line, and nothing names the item', async () => {
    const merged = await item('Old phone');
    const kept = await item('Phone plan');
    const target = await item('Phone');
    await event(merged.id, m0.id, 100);
    await event(kept.id, m0.id, 50);
    const sides = await move(merged.id, kept.id, m0.id, 20);
    const res = await request(app).post(`/api/budgets/items/${merged.uuid}/merge`).send({ into_uuid: target.uuid, move_rules: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const lines = await all<{ id: number; uuid: string }>('SELECT id, uuid FROM budget_period_items WHERE budget_item_id = $1 ORDER BY id', [merged.id]);
    const read = await reportOf(merged.uuid);
    expect(read.can_delete).toBe(true);
    const keptBefore = await one('SELECT calculate_budget_for_period_item(id)::text AS budget FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2', [kept.id, m0.id]);
    const deleted = await remove(merged.uuid);
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(await namesOf(merged, lines)).toEqual([]);
    const keptSide = sides.find((side) => side.budget_item_id === kept.id);
    const targetLine = await line(target.id, m0.id);
    expect(await one(`SELECT metadata->>'from_item_id' AS from_line FROM budget_period_transactions WHERE id = $1`, [keptSide?.id]))
      .toEqual({ from_line: String(targetLine.id) });
    expect(await one('SELECT calculate_budget_for_period_item(id)::text AS budget FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2', [kept.id, m0.id]))
      .toEqual(keptBefore);
  });

  it('never fails with a server error when an attachment fix and the delete race', async () => {
    for (let round = 0; round < 4; round += 1) {
      const doomed = await item('Scans');
      const into = await item('Archive box');
      const { uuid } = await one<{ uuid: string }>(
        `WITH a AS (
           INSERT INTO attachments (name, original_filename, safe_filename, file_extension, file_name)
           VALUES ('Scan', 'scan.pdf', $2, 'pdf', 'scan.pdf') RETURNING id, uuid
         ), l AS (INSERT INTO attachment_links (attachment_id, budget_item_id) SELECT id, $1 FROM a)
         SELECT uuid FROM a`, [doomed.id, `race-${seq}.pdf`]);
      const [moved, removed] = await Promise.all([
        request(app).post(`/api/budgets/items/${doomed.uuid}/deletion-fixes/move-attachments`).send({ into_uuid: into.uuid, attachment_uuids: [uuid] }),
        remove(doomed.uuid),
      ]);
      expect([moved.status, removed.status].every((status) => status < 500), `${moved.status} ${JSON.stringify(moved.body)} ${removed.status}`).toBe(true);
      expect([200, 404]).toContain(moved.status);
      expect([200, 409]).toContain(removed.status);
    }
  });

  it('clears what notes elsewhere say of it: its lines’ uuids too, in any case, an array entry that holds it whole', async () => {
    const doomed = await item('Parking');
    await event(doomed.id, m0.id, 12);
    const m0Line = await line(doomed.id, m0.id);
    const lines = await all<{ id: number; uuid: string }>('SELECT id, uuid FROM budget_period_items WHERE budget_item_id = $1 ORDER BY id', [doomed.id]);
    const note = (meta: unknown, appliedRef: unknown = null) => one<{ id: number }>(
      `INSERT INTO annotations (subject_type, subject_id, kind, body, meta, applied_ref) VALUES ('budget_item', $1, 'observation', 'Seen', $2, $3) RETURNING id`,
      [groceries.id, meta === null ? null : JSON.stringify(meta), appliedRef === null ? null : JSON.stringify(appliedRef)]);
    const byLine = await note({ period_item: m0Line.uuid, keep: 1 });
    const refToLine = await note(null, { type: 'budget_period_item', uuid: m0Line.uuid });
    const upper = await note({ picked: doomed.uuid.toUpperCase(), keep: true }, { type: 'budget_item', uuid: doomed.uuid.toUpperCase() });
    const candidates = await note({ candidates: [{ uuid: doomed.uuid, score: 0.8 }, { uuid: groceries.uuid, score: 0.2 }], why: 'two matched' });
    const unrelated = await note({ candidates: [{ uuid: groceries.uuid, score: 0.9 }] });

    const read = await reportOf(doomed.uuid);
    expect(read.items[0]?.warnings.applied_refs).toBe(4);
    const res = await remove(doomed.uuid);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.counts.applied_refs).toBe(4);
    const after = async (id: number) => one('SELECT meta, applied_ref FROM annotations WHERE id = $1', [id]);
    expect(await after(byLine.id)).toEqual({ meta: { keep: 1 }, applied_ref: null });
    expect(await after(refToLine.id)).toEqual({ meta: null, applied_ref: null });
    expect(await after(upper.id)).toEqual({ meta: { keep: true }, applied_ref: null });
    expect(await after(candidates.id)).toEqual({ meta: { candidates: [{ uuid: groceries.uuid, score: 0.2 }], why: 'two matched' }, applied_ref: null });
    expect(await after(unrelated.id)).toEqual({ meta: { candidates: [{ uuid: groceries.uuid, score: 0.9 }] }, applied_ref: null });
    expect(await namesOf(doomed, lines)).toEqual([]);
  });

  it('counts the transactions its rules matched, filed elsewhere: their rule link is cleared, and no figure moves', async () => {
    const doomed = await item('Tolls');
    const rule = await one<{ id: number }>(`INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text) VALUES ($1, 'contains', 'TOLL') RETURNING id`, [doomed.id]);
    const matched = await spend(groceries.id, m2.id, -2.5);
    await tenant.pool.query(`UPDATE transactions SET budget_matching_rule_id = $1, budget_matching_method = 'description-rule' WHERE id = $2`, [rule.id, matched.id]);
    const read = await reportOf(doomed.uuid);
    expect(read.items[0]?.warnings).toMatchObject({ matching_rules: 1, rule_links: 1 });
    const before = await untouched([doomed.id]);
    const res = await remove(doomed.uuid);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await one('SELECT budget_matching_rule_id, budget_item_id FROM transactions WHERE id = $1', [matched.id]))
      .toEqual({ budget_matching_rule_id: null, budget_item_id: groceries.id });
    expect(await untouched([doomed.id])).toEqual(before);
  });

  it('repoints another item’s record of a move in a closed month (no figure reads it) once the item merged away is deleted', async () => {
    const merged = await item('Old gym');
    const kept = await item('Gym bag');
    const target = await item('Gym');
    // Lines in the closed month, as items there when it was closed have, and a move between them there.
    for (const ref of [merged, kept, target]) await line(ref.id, m2.id);
    await event(merged.id, m2.id, 40);
    const sides = await move(merged.id, kept.id, m2.id, 10);
    const merge = await request(app).post(`/api/budgets/items/${merged.uuid}/merge`).send({ into_uuid: target.uuid, move_rules: true });
    expect(merge.status, JSON.stringify(merge.body)).toBe(200);
    const lines = await all<{ id: number; uuid: string }>('SELECT id, uuid FROM budget_period_items WHERE budget_item_id = $1 ORDER BY id', [merged.id]);
    expect((await reportOf(merged.uuid)).can_delete).toBe(true);
    const before = await untouched([merged.id]);
    const res = await remove(merged.uuid);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const keptSide = sides.find((side) => side.budget_item_id === kept.id);
    const targetLine = await line(target.id, m2.id);
    expect(await one(`SELECT metadata->>'from_item_id' AS from_line FROM budget_period_transactions WHERE id = $1`, [keptSide?.id]))
      .toEqual({ from_line: String(targetLine.id) });
    expect(await namesOf(merged, lines)).toEqual([]);
    expect(await untouched([merged.id])).toEqual(before);
  });

  it('answers 404 for an item of another ledger, and 400 for a list that names none', async () => {
    const theirs = (await other.pool.query(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Theirs', 'Expense', 'Monthly') RETURNING uuid`)).rows[0] as { uuid: string };
    const mine = await item('Mine');
    const read = await report(mine.uuid, theirs.uuid);
    expect([read.status, read.body.code]).toEqual([404, 'NOT_FOUND']);
    const del = await remove(theirs.uuid);
    expect([del.status, del.body.code]).toEqual([404, 'NOT_FOUND']);
    expect((await other.pool.query('SELECT count(*)::int AS n FROM budget_items WHERE uuid = $1', [theirs.uuid])).rows[0]).toEqual({ n: 1 });
    expect((await request(app).get('/api/budgets/item-deletion/report?items=')).status).toBe(400);
    expect((await request(app).get('/api/budgets/item-deletion/report?items=nope')).status).toBe(400);
    expect((await remove()).status).toBe(400);
  });
});
