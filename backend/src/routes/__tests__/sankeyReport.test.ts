import { answerProblem, sankeyResponseSchema, type SankeyResponse } from '@nuggets/shared';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { startRouteHarness, type RouteHarness } from './routeHarness.js';

/**
 * GET /api/reports/sankey/:rootTagUuid through the real app, from the tags the tag rules saved:
 * every transaction of the window counts by its sign under its tag of the root, each tag's own
 * money netted and on the side its net is on, a parent on each side its children are, untagged
 * money by side, and the balance (Saved or From savings) making both sides equal. Planned counts
 * the budget items' planned amounts by the items' tags. Nothing from another ledger.
 *
 * Ledger A's namespace "Cash Flow": Income ← Salary; Living ← Rent, Vacation; Living › Food ←
 * Groceries, Dining; Living › Refunds ← Returns (money in, so Living stands on both sides). Misc
 * and two transactions filed under no item are untagged. The rules are budget_items rules.
 */

const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

type Ref = { id: number; uuid: string };

describeDb('Sankey report', () => {
  let h: RouteHarness;
  let a: TestTenant;
  let b: TestTenant;
  let session: string;
  const tags = {} as Record<'root' | 'income' | 'living' | 'food' | 'refunds', Ref>;
  const items = {} as Record<'salary' | 'groceries' | 'dining' | 'rent' | 'vacation' | 'misc' | 'returns', Ref>;
  let period: Ref;
  let rootB: Ref;
  let miscTransaction: string;

  const one = async <T>(t: TestTenant, text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;

  async function seed(t: TestTenant, scale: number) {
    const tag = (name: string, parent: number | null, root = false) =>
      one<Ref>(t, 'INSERT INTO tags (name, parent_id, is_report_root) VALUES ($1, $2, $3) RETURNING id, uuid', [name, parent, root]);
    const root = await tag('Cash Flow', null, true);
    const income = await tag('Income', root.id);
    const living = await tag('Living', root.id);
    const food = await tag('Food', living.id);
    const refunds = await tag('Refunds', living.id);

    const item = (name: string, expenseType: string, rollover = false) =>
      one<Ref>(t, 'INSERT INTO budget_items (name, expense_type, rollover) VALUES ($1, $2, $3) RETURNING id, uuid', [name, expenseType, rollover]);
    const seededItems = {
      salary: await item('Salary', 'Income'),
      groceries: await item('Groceries', 'Expense'),
      dining: await item('Dining', 'Expense'),
      rent: await item('Rent', 'Expense'),
      vacation: await item('Vacation', 'Expense', true),
      misc: await item('Misc', 'Expense'),
      returns: await item('Returns', 'Income'),
    };

    const account = await one<{ id: number }>(
      t,
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`
    );
    const spend = (itemId: number | null, amount: number, day: string, type = amount > 0 ? 'income' : 'expense') =>
      one<{ uuid: string }>(
        t,
        `INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type) VALUES ($1, $2, $3, $4, $5) RETURNING uuid`,
        [account.id, itemId, (amount * scale).toFixed(2), day, type]
      );
    const s = seededItems;
    await spend(s.salary.id, 3000.0, '2026-10-01');
    await spend(s.salary.id, 0.1, '2026-10-15');
    await spend(s.groceries.id, -100.1, '2026-10-03');
    await spend(s.groceries.id, -45.25, '2026-10-20');
    await spend(s.groceries.id, 5.0, '2026-10-21', 'expense'); // a refund lowers what Food spent
    await spend(s.dining.id, -200.2, '2026-10-05');
    await spend(s.rent.id, -1500.0, '2026-10-01');
    await spend(s.vacation.id, -999.99, '2026-10-10');
    const misc = await spend(s.misc.id, -12.34, '2026-10-12');
    await spend(s.returns.id, 50.0, '2026-10-18');
    await spend(null, 20.0, '2026-10-14'); // filed under no item: untagged, each by its sign
    await spend(null, -7.0, '2026-10-16');
    // Outside the window (the September one is filed under October below).
    await spend(s.groceries.id, -77.77, '2026-09-30');
    await spend(s.rent.id, -1500.0, '2026-11-01');
    // A split: its splits count, each under its own item, never its parent.
    await t.pool.query(
      `WITH parent AS (
         INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, is_split_parent)
         VALUES ($1, $2, $4, '2026-10-25', 'expense', true) RETURNING id
       )
       INSERT INTO transactions (account_id, budget_item_id, amount, transaction_date, type, parent_transaction_id)
       SELECT $1, v.item, v.amount, '2026-10-25', 'expense', parent.id
         FROM parent, (VALUES ($2::int, $5::numeric), ($3::int, $6::numeric)) AS v(item, amount)`,
      [account.id, s.groceries.id, s.dining.id, (-60 * scale).toFixed(2), (-40 * scale).toFixed(2), (-20 * scale).toFixed(2)]
    );
    return { root, income, living, food, refunds, items: seededItems, miscTransaction: misc.uuid };
  }

  /** The budget_items rules: each tag for its items. */
  async function rules(sess: string, seeded: Awaited<ReturnType<typeof seed>>) {
    const add = async (name: string, tag: Ref, itemRefs: Ref[]) => {
      const res = await h.call(sess, 'post', '/api/tag-rules', {
        name,
        tag_uuid: tag.uuid,
        applies_to: 'budget_items',
        conditions: { field: 'group', conditions: [{ field: 'budget_item', uuids: itemRefs.map((i) => i.uuid) }] },
      });
      expect(res.status, res.text).toBe(201);
    };
    const s = seeded.items;
    await add('Income', seeded.income, [s.salary]);
    await add('Food', seeded.food, [s.groceries, s.dining]);
    await add('Living', seeded.living, [s.rent, s.vacation]);
    await add('Refunds', seeded.refunds, [s.returns]);
  }

  beforeAll(async () => {
    h = await startRouteHarness('Sankey');
    a = await createTestTenant('Sankey A');
    b = await createTestTenant('Sankey B');
    session = await h.signIn(a.userId, a.tenantId);

    const seeded = await seed(a, 1);
    Object.assign(tags, { root: seeded.root, income: seeded.income, living: seeded.living, food: seeded.food, refunds: seeded.refunds });
    Object.assign(items, seeded.items);
    miscTransaction = seeded.miscTransaction;
    await rules(session, seeded);
    const seededB = await seed(b, 7);
    rootB = seededB.root;
    await rules(await h.signIn(b.userId, b.tenantId), seededB);

    // October's period: every item has its row, October's transactions (and the September
    // groceries) are filed under it, and each item has a plan.
    period = await one<Ref>(
      a,
      `INSERT INTO budget_period (name, month, year, month_number, start_date, end_date)
       VALUES ('October 2026', 'October', 2026, 10, '2026-10-01', '2026-10-31') RETURNING id, uuid`
    );
    await a.pool.query(`INSERT INTO budget_period_items (budget_period_id, budget_item_id) SELECT $1, id FROM budget_items`, [period.id]);
    await a.pool.query(
      `UPDATE transactions SET budget_period_id = $1 WHERE transaction_date BETWEEN '2026-10-01' AND '2026-10-31' OR transaction_date = '2026-09-30'`,
      [period.id]
    );
    const plan = async (item: Ref, amount: number) => {
      const row = await one<{ uuid: string }>(a, `SELECT uuid FROM budget_period_items WHERE budget_period_id = $1 AND budget_item_id = $2`, [period.id, item.id]);
      const res = await h.call(session, 'put', `/api/budgets/period-items/${row.uuid}/budget`, { amount });
      expect(res.status, res.text).toBe(200);
    };
    await plan(items.salary, 3100);
    await plan(items.groceries, 400);
    await plan(items.dining, 150);
    await plan(items.rent, 1500);
    await plan(items.vacation, 250.5);
    await plan(items.misc, 50);
  }, 60_000);

  afterAll(async () => {
    const settled = await Promise.allSettled([h?.close(), a?.cleanup(), b?.cleanup()]);
    const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }, 60_000);

  const report = async (query: string, root = tags.root.uuid) => {
    const res = await h.call(session, 'get', `/api/reports/sankey/${root}?${query}`);
    expect(res.status, res.text).toBe(200);
    expect(answerProblem(sankeyResponseSchema, res.body)).toBeNull();
    return res.body as SankeyResponse;
  };
  const link = (r: SankeyResponse, source: string, target: string) => r.links.find((l) => l.source === source && l.target === target)?.value;
  const rootNode = () => `tag:${tags.root.uuid}`;
  const inOf = (ref: Ref) => `in:${ref.uuid}`;
  const outOf = (ref: Ref) => `out:${ref.uuid}`;
  /** Each side adds up to the same. */
  const balanced = (r: SankeyResponse) => {
    const into = r.links.filter((l) => l.target === rootNode()).reduce((sum, l) => sum + Math.round(l.value * 100), 0);
    const from = r.links.filter((l) => l.source === rootNode()).reduce((sum, l) => sum + Math.round(l.value * 100), 0);
    expect(into).toBe(from);
  };

  it('counts every transaction of a range by its sign under its saved tag, nets each tag, and balances the sides', async () => {
    const r = await report('start_date=2026-10-01&end_date=2026-10-31');
    expect(link(r, inOf(tags.income), rootNode())).toBe(3000.1);
    // Food: groceries 100.10 + 45.25 - 5.00 refund + split 40, dining 200.20 + split 20.
    expect(link(r, outOf(tags.living), outOf(tags.food))).toBe(400.55);
    // Living spends its own 2,499.99 (rent and the envelope's spending) and Food's.
    expect(link(r, rootNode(), outOf(tags.living))).toBe(2900.54);
    // Returns brought money in: Living stands on the in side too, with Refunds under it.
    expect(link(r, inOf(tags.refunds), inOf(tags.living))).toBe(50);
    expect(link(r, inOf(tags.living), rootNode())).toBe(50);
    // Untagged by side: the unfiled 20.00 in; Misc 12.34 and the unfiled 7.00 out.
    expect(link(r, 'in:untagged', rootNode())).toBe(20);
    expect(link(r, rootNode(), 'out:untagged')).toBe(19.34);
    expect(link(r, rootNode(), 'saved')).toBe(150.22);
    expect(r.totals).toEqual({ money_in: 3070.1, money_out: 2919.88, saved: 150.22, untagged_in: 20, untagged_out: 19.34 });
    balanced(r);

    expect(r._drilldown[outOf(tags.food)]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Groceries', amount: -180.35, count: 4 }),
        expect.objectContaining({ label: 'Dining', amount: -220.2, count: 2 }),
      ])
    );
    expect(r._drilldown['out:untagged'].map((d) => d.label).sort()).toEqual(['Misc', 'Not filed under a budget item']);
    expect(r.period).toMatchObject({ basis: 'dates', planned_periods: null });
  });

  it("counts what is filed under a budget period, not what is dated in it", async () => {
    const r = await report(`budget_period_uuid=${period.uuid}`);
    // The September groceries are filed under October; November's rent isn't.
    expect(link(r, outOf(tags.living), outOf(tags.food))).toBe(478.32);
    expect(link(r, rootNode(), outOf(tags.living))).toBe(2978.31);
    expect(link(r, rootNode(), 'saved')).toBe(72.45);
    expect(r.period).toMatchObject({ start_date: '2026-10-01', end_date: '2026-10-31', budget_period_uuid: period.uuid, budget_period_name: 'October 2026', basis: 'budget_period' });
    balanced(r);
  });

  it('draws From savings when more went out than came in', async () => {
    const r = await report('start_date=2026-10-02&end_date=2026-10-31');
    expect(link(r, 'from_savings', rootNode())).toBe(1349.78);
    expect(r.nodes.find((n) => n.id === 'saved')).toBeUndefined();
    expect(r.totals.saved).toBe(-1349.78);
    balanced(r);
  });

  it('leaves the untagged money out when asked, and balances what is shown', async () => {
    const r = await report('start_date=2026-10-01&end_date=2026-10-31&include_untagged=false');
    expect(r.nodes.some((n) => n.kind === 'untagged')).toBe(false);
    expect(link(r, rootNode(), 'saved')).toBe(149.56); // 3,050.10 in, 2,900.54 out
    balanced(r);
  });

  it("counts the budget items' planned amounts by the items' tags (Planned)", async () => {
    const r = await report(`budget_period_uuid=${period.uuid}&flow_measure_override=allocated`);
    expect(r.namespace.flow_measure).toBe('allocated');
    expect(link(r, inOf(tags.income), rootNode())).toBe(3100);
    expect(link(r, outOf(tags.living), outOf(tags.food))).toBe(550);
    expect(link(r, rootNode(), outOf(tags.living))).toBe(2300.5);
    expect(link(r, rootNode(), 'out:untagged')).toBe(50);
    const balance = r.nodes.find((n) => n.kind === 'balance');
    expect(balance).toMatchObject({ id: 'saved', label: 'Left unplanned', value: 749.5 });
    balanced(r);

    // Over a range: the periods wholly inside it.
    const whole = await report('start_date=2026-10-01&end_date=2026-10-31&flow_measure_override=allocated');
    expect(whole.period.planned_periods).toBe(1);
    expect(link(whole, rootNode(), outOf(tags.living))).toBe(2300.5);
    const part = await report('start_date=2026-10-02&end_date=2026-10-31&flow_measure_override=allocated');
    expect(part.period.planned_periods).toBe(0);
    expect(part.links).toHaveLength(0);
  });

  it("puts a transaction tagged by hand under the person's tag, not the rule's", async () => {
    const tagged = await h.call(session, 'post', `/api/tags/transaction/${miscTransaction}`, { tag_id: tags.food.id });
    expect(tagged.status, tagged.text).toBe(201);
    const r = await report('start_date=2026-10-01&end_date=2026-10-31');
    expect(link(r, outOf(tags.living), outOf(tags.food))).toBe(412.89);
    expect(link(r, rootNode(), 'out:untagged')).toBe(7);
    balanced(r);
  });

  it("answers 404 for another ledger's report root", async () => {
    const res = await h.call(session, 'get', `/api/reports/sankey/${rootB.uuid}?start_date=2026-10-01&end_date=2026-10-31`);
    expect(res.status).toBe(404);
  });
});
