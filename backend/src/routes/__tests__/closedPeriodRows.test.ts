import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { type Express, type RequestHandler } from 'express';
import { createBudgetRoutes } from '../budgets.js';
import { createBudgetPeriodRoutes } from '../budget-periods.js';
import { createGoalRoutes } from '../goals.js';
import { requestScope } from '../../middleware/requestScope.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A closed month's Budget page lists the items it had when it was closed, with the figures it
 * had. So nothing gives an item a row (budget_period_items) in a closed period: a budget item
 * made after the close, or an archived item restored after it, gets a row in each open
 * period only; reopening the period gives it its row there. A goal isn't in the budget: it gets
 * no row anywhere. An archived envelope still shows in
 * a closed month where it carried a balance, though it had no events of its own there.
 *
 * Four months of 2019: December 2018 and January closed (oldest first), February and March open.
 */
describe('Budget period rows around closed periods', () => {
  type Key = 'dec' | 'jan' | 'feb' | 'mar';
  let tenant: TestTenant;
  let app: Express;
  const periods = {} as Record<Key, { id: number; uuid: string; name: string }>;
  let seq = 0;

  const one = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows[0] as T;
  /** The periods the item has a row in, oldest first. */
  const rowsOf = async (itemId: number) => {
    const { rows } = await tenant.pool.query<{ name: string }>(
      `SELECT bp.name FROM budget_period_items bpi JOIN budget_period bp ON bp.id = bpi.budget_period_id
        WHERE bpi.budget_item_id = $1 ORDER BY bp.start_date`, [itemId]);
    return rows.map((row) => row.name);
  };
  /** A month's Budget page list: each item with its figures, as GET .../items answers them. */
  const budgetPage = async (key: Key) => {
    const res = await request(app).get(`/api/budgets/periods/${periods[key].uuid}/items`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.data as Record<string, unknown>[]).map((row) => ({
      name: row.budget_item_name,
      budget: row.calculated_budget,
      actual: row.calculated_actual,
      remaining: row.calculated_remaining,
    }));
  };
  /** The month's item count, as the budget-period settings page shows it. */
  const itemCount = async (key: Key) =>
    Number((await one<{ n: string }>('SELECT count(*) AS n FROM budget_period_items WHERE budget_period_id = $1', [periods[key].id])).n);
  const closeThrough = (key: Key) => tenant.pool.query(
    `UPDATE budget_period SET closed_at = now() WHERE start_date <= (SELECT start_date FROM budget_period WHERE id = $1) AND closed_at IS NULL`,
    [periods[key].id]);
  const createItem = async (body: Record<string, unknown>) => {
    const res = await request(app).post('/api/budgets/items').send({ name: `Item ${++seq}`, expense_type: 'Expense', type: 'Monthly', ...body });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { id: number; uuid: string; name: string };
  };
  const period = async (year: number, month: number) => {
    const res = await request(app).post('/api/budget-periods').send({ year, month, associate_transactions: false });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return one<{ id: number; uuid: string; name: string }>('SELECT id, uuid, name FROM budget_period WHERE id = $1', [res.body.period_id]);
  };

  beforeAll(async () => {
    tenant = await createTestTenant('Closed period rows');
    app = express();
    app.use(express.json());
    app.use(requestScope);
    const asAdmin: RequestHandler = (req, _res, next) => {
      (req as unknown as { tenant: { id: number; isAdmin: boolean } }).tenant = { id: tenant.tenantId, isAdmin: true };
      next();
    };
    app.use(asAdmin);
    app.use(tenant.context());
    app.use('/api/budgets', createBudgetRoutes());
    app.use('/api/budget-periods', createBudgetPeriodRoutes());
    app.use('/api/goals', createGoalRoutes());
  });

  beforeEach(async () => {
    // Each case starts over: no periods, no items.
    await tenant.pool.query('DELETE FROM budget_period_transactions');
    await tenant.pool.query('DELETE FROM budget_period_items');
    await tenant.pool.query('DELETE FROM budget_items');
    await tenant.pool.query('DELETE FROM budget_period');
    periods.dec = await period(2018, 12);
    periods.jan = await period(2019, 1);
    periods.feb = await period(2019, 2);
    periods.mar = await period(2019, 3);
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('gives a budget item made after a close a row in each open period only, and leaves the closed month as it was', async () => {
    const kept = await createItem({ name: 'Groceries', default_budget_amount: 100 });
    await closeThrough('jan');
    const before = { page: await budgetPage('jan'), count: await itemCount('jan') };
    expect(before.page.map((row) => row.name)).toEqual(['Groceries']);

    const late = await createItem({ name: 'Late', default_budget_amount: 40 });
    expect(await rowsOf(late.id)).toEqual(['February 2019', 'March 2019']);
    expect(await rowsOf(kept.id)).toEqual(['December 2018', 'January 2019', 'February 2019', 'March 2019']);
    expect({ page: await budgetPage('jan'), count: await itemCount('jan') }).toEqual(before);
    // A period made later is open, and gives it its row there, as ever.
    const april = await period(2019, 4);
    expect(await rowsOf(late.id)).toEqual(['February 2019', 'March 2019', april.name]);
  });

  it('gives a goal made after a close no row in any period: a goal is not in the budget', async () => {
    await closeThrough('jan');
    const before = { page: await budgetPage('jan'), count: await itemCount('jan'), feb: await itemCount('feb') };
    const res = await request(app).post('/api/goals').send({ name: 'Boat', target_amount: 5000, target_date: '2020-06-30' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const goal = await one<{ id: number }>(`SELECT id FROM goals WHERE name = 'Boat'`);
    expect(await rowsOf(goal.id)).toEqual([]);
    expect({ page: await budgetPage('jan'), count: await itemCount('jan'), feb: await itemCount('feb') }).toEqual(before);
  });

  it('gives an item restored after a close a row in the open periods made while it was archived, none in a closed one', async () => {
    const item = await createItem({ name: 'Hobby' });
    expect((await request(app).post(`/api/budgets/items/${item.uuid}/archive`)).status).toBe(200);
    // Made while it was archived: no row for it in either.
    const april = await period(2019, 4);
    const may = await period(2019, 5);
    // Every month through April closed; May open.
    await tenant.pool.query('UPDATE budget_period SET closed_at = now() WHERE start_date <= $1', ['2019-04-01']);
    const aprilBefore = await one<{ n: string }>('SELECT count(*) AS n FROM budget_period_items WHERE budget_period_id = $1', [april.id]);

    expect((await request(app).post(`/api/budgets/items/${item.uuid}/restore`)).status).toBe(200);
    expect(await rowsOf(item.id)).toEqual(['December 2018', 'January 2019', 'February 2019', 'March 2019', may.name]);
    expect(await one('SELECT count(*) AS n FROM budget_period_items WHERE budget_period_id = $1', [april.id])).toEqual(aprilBefore);
  });

  it('gives an item made while a period was closed its row there once the period is reopened, with its figures right', async () => {
    await closeThrough('jan');
    // An envelope dated in closed January: its starting balance is filed as a correction in the open months.
    const envelope = await createItem({
      name: 'Gifts', type: 'Envelope', rollover: true, rollover_starting_balance: 80, rollover_starting_balance_date: '2019-01-10',
    });
    const monthly = await createItem({ name: 'Snacks', default_budget_amount: 25 });
    expect(await rowsOf(envelope.id)).toEqual(['February 2019', 'March 2019']);
    const remaining = async (itemId: number) => {
      const { rows } = await tenant.pool.query<{ name: string; left: string }>(
        `SELECT bp.name, calculate_remaining_for_period_item(bpi.id)::text AS left
           FROM budget_period_items bpi JOIN budget_period bp ON bp.id = bpi.budget_period_id
          WHERE bpi.budget_item_id = $1 ORDER BY bp.start_date`, [itemId]);
      return Object.fromEntries(rows.map((row) => [row.name, row.left]));
    };
    // Filed in March, the latest open month that has started (today is years later).
    const before = await remaining(envelope.id);
    expect(before).toEqual({ 'February 2019': '0.00', 'March 2019': '80.00' });

    const reopened = await request(app).post(`/api/budget-periods/${periods.jan.uuid}/reopen`);
    expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
    expect(await rowsOf(envelope.id)).toEqual(['January 2019', 'February 2019', 'March 2019']);
    expect(await rowsOf(monthly.id)).toEqual(['January 2019', 'February 2019', 'March 2019']);
    // A row is a place on the page, not money: January holds nothing of the envelope (its
    // starting balance went to the open months), and no budget was planned for either there.
    expect(await remaining(envelope.id)).toEqual({ 'January 2019': '0.00', ...before });
    const january = await budgetPage('jan');
    expect(january.find((row) => row.name === 'Snacks')).toEqual({ name: 'Snacks', budget: '0.00', actual: '0.00', remaining: '0.00' });
    // December stays closed, without them.
    expect(await itemCount('dec')).toBe(0);
  });

  // The reopen used to lock the period, then wait for the item (its new row's foreign key), while
  // an edit of the item held it and asked for the period (a starting balance dated there): a
  // deadlock, which Postgres broke by failing one. Now the reopen takes the items first.
  it('reopens after an item edit under way, rather than deadlock with it', async () => {
    await closeThrough('jan');
    const late = await createItem({ name: 'Late' });
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL lock_timeout = '5s'`);
      // As updateBudgetItem: the item FOR UPDATE, then (below) the period it files in FOR SHARE.
      await client.query('SELECT id FROM budget_items WHERE id = $1 FOR UPDATE', [late.id]);
      const reopening = request(app).post(`/api/budget-periods/${periods.jan.uuid}/reopen`).then((res) => res);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await client.query('SELECT id FROM budget_period WHERE id = $1 FOR SHARE', [periods.jan.id]);
      await client.query('COMMIT');
      const reopened = await reopening;
      expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
      expect(await rowsOf(late.id)).toEqual(['January 2019', 'February 2019', 'March 2019']);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });

  it('keeps an archived envelope in a closed month it carried a balance through, and its figures in the totals', async () => {
    const envelope = await createItem({
      name: 'Vacation', type: 'Envelope', rollover: true, rollover_starting_balance: 100, rollover_starting_balance_date: '2018-12-10',
    });
    const other = await createItem({ name: 'Savings', type: 'Envelope', rollover: true });
    const quiet = await createItem({ name: 'Quiet' });
    // Its money leaves it in February; January, between, has no event of its own.
    const rowId = async (itemId: number, key: Key) =>
      (await one<{ id: number }>('SELECT id FROM budget_period_items WHERE budget_item_id = $1 AND budget_period_id = $2', [itemId, periods[key].id])).id;
    const moved = await request(app).post(`/api/budget-periods/${periods.feb.uuid}/transfer`).send({
      fromBudgetPeriodItemId: await rowId(envelope.id, 'feb'), toBudgetPeriodItemId: await rowId(other.id, 'feb'), amount: 100,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    await closeThrough('jan');
    const before = await budgetPage('jan');
    expect(before.find((row) => row.name === 'Vacation')).toMatchObject({ remaining: '100.00' });

    expect((await request(app).post(`/api/budgets/items/${envelope.uuid}/archive`)).status).toBe(200);
    expect((await request(app).post(`/api/budgets/items/${quiet.uuid}/archive`)).status).toBe(200);
    const after = await budgetPage('jan');
    // The envelope stays, with its 100.00; the archived monthly item, with nothing there, doesn't.
    expect(after).toEqual(before.filter((row) => row.name !== 'Quiet'));
    expect(after.find((row) => row.name === 'Vacation')).toMatchObject({ remaining: '100.00' });
  });
});
