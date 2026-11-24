import { answerProblem, sankeyResponseSchema } from '@nuggets/shared';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { startRouteHarness, type RouteHarness } from './routeHarness.js';

/**
 * What a Money flow (Sankey) report counts. A budget period's report counts the transactions
 * filed under the period (a split under its own period), as the Budget page does, so a closed
 * period's report can't change: closing locks what is filed under it, not what is dated in it.
 * A range of days counts the transactions dated in it, wherever they are filed.
 *
 * Namespace "Flow": Earn ← Salary; Spend → Food. Misc is untagged. October and November 2026.
 * Food: 100.00 dated and filed in October, 30.00 dated in October and filed under November,
 * 7.00 dated in October and filed under none, 20.00 of a split filed under October (the
 * split's other 30.00, Misc's, filed under November), and a 25.00 transfer filed under October.
 */
const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

type Ref = { id: number; uuid: string };
interface Report {
  period: { basis: string; budget_period_name: string | null; budget_period_uuid: string | null; start_date: string | null; end_date: string | null };
  totals: { balance_check: { income_total: number; outflow_total: number } };
  _drilldown: Record<string, Array<{ budget_item_uuid: string; budget_item_name: string; contribution: number }>>;
}

describeDb('Sankey report: by the period transactions are filed under, or by date', () => {
  let h: RouteHarness;
  let t: TestTenant;
  let session: string;
  let root: Ref;
  let october: Ref;
  let november: Ref;
  let items: Record<'salary' | 'food' | 'misc', Ref>;
  let checking: number;
  let savings: number;

  const one = async <T>(text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;
  const tx = (itemId: number | null, amount: number, day: string, periodId: number | null, type = amount > 0 ? 'income' : 'expense') =>
    t.pool.query(
      `INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, budget_period_id) VALUES ($1, $2, $3, $4, $5, $6)`,
      [checking, itemId, amount.toFixed(2), day, type, periodId]
    );
  const report = async (query: string): Promise<Report> => {
    const res = await h.call(session, 'get', `/api/reports/sankey/${root.uuid}?${query}`);
    expect(res.status, res.text).toBe(200);
    expect(answerProblem(sankeyResponseSchema, res.body)).toBeNull();
    return res.body as Report;
  };
  /** Each budget item's contribution in the report, by name. */
  const byItem = (r: Report) =>
    Object.fromEntries(Object.values(r._drilldown).flat().map((item) => [item.budget_item_name, item.contribution]));
  const byPeriod = (period: Ref, extra = '') => report(`budget_period_uuid=${period.uuid}&flow_measure_override=actual${extra}`);

  beforeAll(async () => {
    h = await startRouteHarness('Sankey basis');
    t = await createTestTenant('Sankey basis');
    session = await h.signIn(t.userId, t.tenantId);

    const tag = (name: string, parent: number | null, isRoot = false) =>
      one<Ref>('INSERT INTO tags (name, parent_id, is_report_root) VALUES ($1, $2, $3) RETURNING id, uuid', [name, parent, isRoot]);
    root = await tag('Flow', null, true);
    const earn = await tag('Earn', root.id);
    const spend = await tag('Spend', root.id);
    const item = (name: string, expenseType: string) =>
      one<Ref>('INSERT INTO budget_items (name, expense_type) VALUES ($1, $2) RETURNING id, uuid', [name, expenseType]);
    items = { salary: await item('Salary', 'Income'), food: await item('Food', 'Expense'), misc: await item('Misc', 'Expense') };
    for (const [tagId, itemId] of [[earn.id, items.salary.id], [spend.id, items.food.id]]) {
      await t.pool.query(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'budget_item', $2)`, [tagId, itemId]);
    }

    const period = (name: string, month: number) =>
      one<Ref>(
        `INSERT INTO budget_period (name, month, year, month_number, start_date, end_date)
         VALUES ($1, $2, 2026, $3, make_date(2026, $3, 1), (make_date(2026, $3, 1) + interval '1 month - 1 day')::date) RETURNING id, uuid`,
        [name, name.split(' ')[0], month]
      );
    october = await period('October 2026', 10);
    november = await period('November 2026', 11);
    // Every item has its row in each period, as the app gives them.
    await t.pool.query('INSERT INTO budget_period_items (budget_period_id, budget_item_id) SELECT p.id, bi.id FROM budget_period p, budget_items bi');

    checking = (await one<{ id: number }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`)).id;
    savings = (await one<{ id: number }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Savings', 'savings', 'cash', 'Asset') RETURNING id`)).id;

    await tx(items.salary.id, 1000, '2026-10-01', october.id);
    await tx(items.food.id, -100, '2026-10-05', october.id);
    await tx(items.food.id, -30, '2026-10-20', november.id); // dated in October, filed under November
    await tx(items.food.id, -7, '2026-10-25', null); // dated in October, filed under none
    await tx(items.misc.id, -12, '2026-10-10', october.id);
    await tx(items.food.id, -9, '2026-11-03', november.id);
    // A split dated in October: each split counts under its own period.
    await t.pool.query(
      `WITH parent AS (
         INSERT INTO transactions (account_id, amount, transaction_date, type, is_split_parent, budget_period_id)
         VALUES ($1, -50, '2026-10-28', 'expense', true, $4) RETURNING id
       )
       INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, parent_transaction_id, budget_period_id)
       SELECT $1, v.item, v.amount, '2026-10-28', 'expense', parent.id, v.period
         FROM parent, (VALUES ($2::int, -20::numeric, $4::int), ($3::int, -30::numeric, $5::int)) AS v(item, amount, period)`,
      [checking, items.food.id, items.misc.id, october.id, november.id]
    );
    // A transfer out of Checking, Food's, filed under October (both sides at once: the database checks them at COMMIT).
    const client = await t.pool.connect();
    try {
      await client.query('BEGIN');
      const out = (await client.query<{ id: number }>(
        `INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, budget_period_id, transfer_source_account_id)
         VALUES ($1, $2, -25, '2026-10-15', 'transfer', $3, $1) RETURNING id`, [checking, items.food.id, october.id])).rows[0]!;
      const into = (await client.query<{ id: number }>(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, budget_period_id, transfer_source_account_id, transfer_transaction_id)
         VALUES ($1, 25, '2026-10-15', 'transfer', $2, $3, $4) RETURNING id`, [savings, october.id, checking, out.id])).rows[0]!;
      await client.query('UPDATE transactions SET transfer_transaction_id = $1 WHERE id = $2', [into.id, out.id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }, 60_000);

  afterAll(async () => {
    const settled = await Promise.allSettled([h?.close(), t?.cleanup()]);
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }, 60_000);

  it('counts what is filed under the period: one dated in it but filed under another counts there, one filed under none nowhere', async () => {
    const r = await byPeriod(october);
    expect(r.period).toEqual({ basis: 'budget_period', budget_period_name: 'October 2026', budget_period_uuid: october.uuid, start_date: '2026-10-01', end_date: '2026-10-31' });
    // Food: 100.00 + the split's 20.00; not November's 30.00 or the unfiled 7.00.
    expect(byItem(r)).toEqual({ Salary: 1000, Food: -120, Misc: -12 });
    // November has the 30.00 dated in October, its own 9.00, and the split's other part.
    expect(byItem(await byPeriod(november))).toEqual({ Food: -39, Misc: -30 });
  });

  it('counts the transfers filed under the period with include_transfers, as a range counts the ones dated in it', async () => {
    expect(byItem(await byPeriod(october, '&include_transfers=true'))).toEqual({ Salary: 1000, Food: -145, Misc: -12 });
    expect(byItem(await report('start_date=2026-10-01&end_date=2026-10-31&flow_measure_override=actual&include_transfers=true')))
      .toEqual({ Salary: 1000, Food: -182, Misc: -42 });
  });

  it('counts a range of days by date, wherever the transactions are filed, as before', async () => {
    const r = await report('start_date=2026-10-01&end_date=2026-10-31&flow_measure_override=actual');
    expect(r.period).toEqual({ basis: 'dates', budget_period_name: null, budget_period_uuid: null, start_date: '2026-10-01', end_date: '2026-10-31' });
    // Food: 100 + 30 + 7 + 20 (every one dated in October); Misc: 12 + 30.
    expect(byItem(r)).toEqual({ Salary: 1000, Food: -157, Misc: -42 });
  });

  it("gives each item the Budget page's actual for the period", async () => {
    for (const period of [october, november]) {
      const page = await h.call(session, 'get', `/api/budgets/periods/${period.uuid}/items`);
      expect(page.status, page.text).toBe(200);
      const actuals = Object.fromEntries(
        (page.body.data as Array<{ budget_item_name: string; calculated_actual: string }>)
          .filter((row) => Number(row.calculated_actual) !== 0)
          .map((row) => [row.budget_item_name, Number(row.calculated_actual)])
      );
      expect(byItem(await byPeriod(period))).toEqual(actuals);
    }
  });

  it("doesn't change for a closed period when what the app still allows is written: a row dated in it filed elsewhere or under none, a new item", async () => {
    await t.pool.query('UPDATE budget_period SET closed_at = now() WHERE id = $1', [october.id]);
    try {
      const before = await byPeriod(october, '&include_transfers=true');
      await tx(items.food.id, -44, '2026-10-30', november.id);
      await tx(items.misc.id, -55, '2026-10-31', null);
      await tx(items.salary.id, 66, '2026-10-02', null);
      const made = await h.call(session, 'post', '/api/budgets/items', { name: 'Newcomer', expense_type: 'Expense', type: 'Monthly', default_budget_amount: 10 });
      expect(made.status, made.text).toBe(201);
      await t.pool.query(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) SELECT id, 'budget_item', $1 FROM tags WHERE name = 'Spend'`, [made.body.id]);
      // An item paused since keeps its figures there too: the report counts every item, whatever its status.
      await t.pool.query(`UPDATE budget_items SET status = 'paused' WHERE id = $1`, [items.misc.id]);
      expect(await byPeriod(october, '&include_transfers=true')).toEqual(before);
      // The range over the same days moves, as it counts by date.
      expect(byItem(await report('start_date=2026-10-01&end_date=2026-10-31&flow_measure_override=actual'))).toMatchObject({ Food: -201, Salary: 1066 });
    } finally {
      await t.pool.query(`UPDATE budget_items SET status = 'active' WHERE id = $1`, [items.misc.id]);
      await t.pool.query('UPDATE budget_period SET closed_at = NULL WHERE id = $1', [october.id]);
    }
  });
});
