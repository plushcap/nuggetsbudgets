import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { type Express } from 'express';
import { createTransactionsRoutes } from '../transactions.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * The transaction lists' Edit (PUT /api/transactions/bulk with a budget period, a budget item or
 * both): each transaction is filed under the period's line for its item, the one the budget's
 * figures count it in, as an edit of one transaction files it.
 */
describe('Editing the budget period and budget item of several transactions', () => {
  let tenant: TestTenant;
  let app: Express;
  let account: { id: number };
  let thisMonth: { id: number; start_date: string };
  let nextMonth: { id: number };
  let groceries: { id: number };
  let dining: { id: number };

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;

  const period = (offset: number) =>
    one<{ id: number; start_date: string }>(
      `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
       SELECT to_char(d, 'FMMonth YYYY'), to_char(d, 'FMMonth'), extract(month FROM d)::int, extract(year FROM d)::int, d, (d + interval '1 month - 1 day')::date
         FROM (SELECT (date_trunc('month', app_today()) + make_interval(months => $1))::date AS d) m
       RETURNING id, start_date::text AS start_date`,
      [offset],
    );

  const item = async (name: string) => {
    const created = await one<{ id: number }>(`INSERT INTO budget_items (name, expense_type, type) VALUES ($1, 'Expense', 'Monthly') RETURNING id`, [name]);
    for (const p of [thisMonth, nextMonth]) {
      await one('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id', [p.id, created.id]);
    }
    return created;
  };

  const transaction = (amount: number, budgetItemId: number | null, budgetPeriodId: number | null) =>
    one<{ id: number; uuid: string }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, budget_item_id, budget_period_id)
       VALUES ($1, $2, $3, 'expense', 'Bulk edit', $4, $5) RETURNING id, uuid`,
      [account.id, amount, thisMonth.start_date, budgetItemId, budgetPeriodId],
    );

  /** Where each transaction is filed: its item, its period, and the period's line it is under. */
  const filing = async (ids: number[]) =>
    (
      await tenant.pool.query(
        `SELECT t.budget_item_id AS item, t.budget_period_id AS period, bpi.budget_item_id AS line_item, bpi.budget_period_id AS line_period
           FROM transactions t LEFT JOIN budget_period_items bpi ON bpi.id = t.budget_period_item_id
          WHERE t.id = ANY($1::int[]) ORDER BY t.id`,
        [ids],
      )
    ).rows;

  /** The item's actual in the period, as the budget works it out. */
  const actual = async (itemId: number, periodId: number) =>
    (
      await one<{ actual: string }>(
        `SELECT calculate_actual_for_period_item(id)::text AS actual FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2`,
        [itemId, periodId],
      )
    ).actual;

  const edit = (uuids: string[], updates: Record<string, unknown>) =>
    request(app).put('/api/transactions/bulk').send({ transactionUuids: uuids, updates });

  beforeAll(async () => {
    tenant = await createTestTenant('Bulk period edit');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/transactions', createTransactionsRoutes());
    account = await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`);
    thisMonth = await period(0);
    nextMonth = await period(1);
    groceries = await item('Groceries');
    dining = await item('Dining');
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('moves them to another period, under the same item, and the budget counts them there', async () => {
    const a = await transaction(-10, groceries.id, thisMonth.id);
    const b = await transaction(-20, groceries.id, thisMonth.id);
    const stays = await transaction(-5, groceries.id, thisMonth.id);

    const res = await edit([a.uuid, b.uuid], { budget_period_id: nextMonth.id });
    expect([res.status, res.body.updated], JSON.stringify(res.body)).toEqual([200, 2]);

    expect(await filing([a.id, b.id, stays.id])).toEqual([
      { item: groceries.id, period: nextMonth.id, line_item: groceries.id, line_period: nextMonth.id },
      { item: groceries.id, period: nextMonth.id, line_item: groceries.id, line_period: nextMonth.id },
      { item: groceries.id, period: thisMonth.id, line_item: groceries.id, line_period: thisMonth.id },
    ]);
    expect(await actual(groceries.id, nextMonth.id)).toBe('-30.00');
    expect(await actual(groceries.id, thisMonth.id)).toBe('-5.00');
  });

  it('files unfiled transactions under an item in a period, both in one request', async () => {
    const a = await transaction(-7, null, null);
    const b = await transaction(-8, null, null);

    const res = await edit([a.uuid, b.uuid], { budget_period_id: thisMonth.id, budget_item_id: dining.id });
    expect([res.status, res.body.updated], JSON.stringify(res.body)).toEqual([200, 2]);

    expect(await filing([a.id, b.id])).toEqual([
      { item: dining.id, period: thisMonth.id, line_item: dining.id, line_period: thisMonth.id },
      { item: dining.id, period: thisMonth.id, line_item: dining.id, line_period: thisMonth.id },
    ]);
    expect(await actual(dining.id, thisMonth.id)).toBe('-15.00');
  });

  it('takes them out of their period, keeping their item, and out of the budget’s figures with it', async () => {
    const a = await transaction(-3, dining.id, nextMonth.id);
    expect(await actual(dining.id, nextMonth.id)).toBe('-3.00');

    const res = await edit([a.uuid], { budget_period_id: null });
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    expect(await filing([a.id])).toEqual([{ item: dining.id, period: null, line_item: null, line_period: null }]);
    expect(await actual(dining.id, nextMonth.id)).toBe('0.00');
  });
});
