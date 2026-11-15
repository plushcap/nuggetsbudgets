import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { type Express } from 'express';
import { createBudgetRoutes } from '../budgets.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A merge whose merged item S has rows only in a period after the target T's current one.
 * The merge keeps an envelope T's balance this month at what it had plus what S had
 * left this month (mergeShortfallCents). S's "this month" was its own current row, which, with
 * no row in a period that has started, is its latest: a future one. So money S had there was
 * booked into T this month as well as moved with S's row into next month. (That showed with
 * a monthly S merged into an envelope, which is refused now: an item merges only into one of
 * its own kind, 409 BUDGET_ITEM_KIND_MISMATCH. An envelope S is empty when merged.)
 *
 * The API gives every active item a row in every period (a new item, a new period, a restore),
 * so these rows are written here in SQL: data from before restores filled the periods an item
 * missed while archived can have them.
 */
describe('A budget item merge whose merged item has a row only in a future period', () => {
  let app: Express;
  let tenant: TestTenant;
  const periods: Record<number, { id: number }> = {};
  let seq = 0;

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;
  const left = async (itemId: number, offset: number) =>
    (await one<{ r: string }>(
      `SELECT calculate_remaining_for_period_item(id) AS r FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2`,
      [itemId, periods[offset]!.id]
    )).r;

  beforeAll(async () => {
    tenant = await createTestTenant('Merge future row');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/budgets', createBudgetRoutes());
    for (const offset of [0, 1]) {
      periods[offset] = await one(
        `INSERT INTO budget_period (name, month, month_number, year, start_date, end_date)
         SELECT to_char(d, 'FMMonth YYYY'), to_char(d, 'FMMonth'), extract(month FROM d)::int, extract(year FROM d)::int,
                d, (d + interval '1 month - 1 day')::date
           FROM (SELECT (date_trunc('month', app_today()) + make_interval(months => $1))::date AS d) m
         RETURNING id`,
        [offset]
      );
    }
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  /** An item with a row in each of `budgets`' periods (by offset), and those budget changes in it (a negative one taken out). */
  async function item(kind: 'envelope' | 'monthly', budgets: Record<number, number | number[]>) {
    const created = await one<{ id: number; uuid: string }>(
      `INSERT INTO budget_items (name, expense_type, rollover, type) VALUES ($1, 'Expense', $2, $3) RETURNING id, uuid`,
      [`${kind} ${++seq}`, kind === 'envelope', kind === 'envelope' ? 'Envelope' : 'Monthly']
    );
    for (const [offset, amounts] of Object.entries(budgets)) {
      const row = await one<{ id: number }>(
        'INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id', [periods[Number(offset)]!.id, created.id]
      );
      for (const amount of [amounts].flat()) {
        if (amount === 0) continue;
        await one(
          `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, transaction_type, type, amount)
           VALUES ($1, $2, $3, 'budget_update', $4) RETURNING id`,
          [row.id, created.id, amount > 0 ? 'add' : 'remove', Math.abs(amount)]
        );
      }
    }
    return created;
  }

  const merge = (s: { uuid: string }, t: { uuid: string }) =>
    request(app).post(`/api/budgets/items/${s.uuid}/merge`).send({ into_uuid: t.uuid }).then((r) => r);

  it("a monthly item's 30.00 next month counts in a monthly target next month only", async () => {
    const t = await item('monthly', { 0: 50, 1: 0 });
    const s = await item('monthly', { 1: 30 });
    const res = await merge(s, t);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await left(t.id, 0)).toBe('50.00');
    expect(await left(t.id, 1)).toBe('30.00');
  });

  // An envelope is empty when merged: 30.00 put in and taken out next month, its only row.
  it("an empty envelope's row next month leaves the target envelope's balance as it was, this month and next", async () => {
    const t = await item('envelope', { 0: 50, 1: 0 });
    const s = await item('envelope', { 1: [30, -30] });
    const res = await merge(s, t);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await left(t.id, 0)).toBe('50.00');
    expect(await left(t.id, 1)).toBe('50.00');
  });

  it('refuses a monthly item into an envelope, so its 30.00 next month is never booked this month', async () => {
    const t = await item('envelope', { 0: 50, 1: 0 });
    const s = await item('monthly', { 1: 30 });
    const res = await merge(s, t);
    expect([res.status, res.body.code]).toEqual([409, 'BUDGET_ITEM_KIND_MISMATCH']);
    expect(await left(t.id, 0)).toBe('50.00');
    expect(await left(t.id, 1)).toBe('50.00');
    expect(await left(s.id, 1)).toBe('30.00');
  });
});
