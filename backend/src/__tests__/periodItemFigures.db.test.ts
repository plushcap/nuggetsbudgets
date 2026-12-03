import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import type { PoolClient } from 'pg';
import { getDirname } from '../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * calculate_figures_for_period_items answers each period item's budget, actual and remaining as
 * calculate_budget_for_period_item, calculate_actual_for_period_item and
 * calculate_remaining_for_period_item answer them, and the remaining is what the remaining
 * functions answered before period_item_remaining combined the budget and the actual for them
 * (the definitions the migration's DOWN part puts back, run here as temporary functions).
 * Checked over random tenants, under RLS (the tenant's own connection), for every period item:
 *
 * - items of every expense type (and none), every type, envelopes and monthly, some archived;
 * - closed and open periods, created out of date order, some months skipped, items with no
 *   period item in some of them;
 * - budget events of every type and direction, some filed under another item's period item and
 *   some under no item;
 * - spending of every kind: expenses and incomes, savings moves and transfers (pairs, one side
 *   filed), a split's children, starting balances and balance adjustments, rows with no period
 *   and rows dated before the first period.
 */

const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

const MIGRATION = path.join(getDirname(import.meta.url), '../../migrations/20261203063441_period_item_figures_together.sql');

/**
 * The remaining functions as they were before the migration, from its DOWN part, as temporary
 * functions: pg_temp.remaining_before (one period item) and pg_temp.remaining_set_before (many),
 * which hands a monthly item to the first, as the set function did to its per-item function.
 */
const definitionsBefore = () => {
  const text = readFileSync(MIGRATION, 'utf8');
  const down = text.slice(text.indexOf('-- === DOWN ==='));
  const block = (name: string) => {
    const start = down.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    expect(start, name).toBeGreaterThan(0);
    return down.slice(start, down.indexOf('$$;', start) + 3);
  };
  const one = block('calculate_remaining_for_period_item').replace('public.calculate_remaining_for_period_item(', 'pg_temp.remaining_before(');
  const many = block('calculate_remaining_for_period_items')
    .replace('public.calculate_remaining_for_period_items(', 'pg_temp.remaining_set_before(')
    .replace('public.calculate_remaining_for_period_item(t.id)', 'pg_temp.remaining_before(t.id)');
  expect(one).toContain('pg_temp.remaining_before(p_budget_period_item_id integer)');
  expect(many).toContain('pg_temp.remaining_set_before(p_budget_period_item_ids integer[])');
  expect(many).toContain('pg_temp.remaining_before(t.id)');
  expect(`${one}\n${many}`).not.toContain('period_item_remaining');
  return [one, many];
};

/** A seeded random number generator, so a failure can be run again. */
const randomFrom = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
};

const EXPENSE_TYPES = ['Expense', 'Income', 'Transfer', 'Transfer: Payment', null] as const;
const TYPES = ['Envelope', 'Monthly', 'Fixed'] as const;

interface Row {
  id: number;
  closed: boolean;
  expense_type: string | null;
  rollover: boolean;
  budget: string;
  actual: string;
  remaining: string;
  remaining_before: string;
  set_remaining: string | null;
  set_remaining_before: string | null;
  figures_budget: string | null;
  figures_actual: string | null;
  figures_remaining: string | null;
}

describeDb('calculate_figures_for_period_items', () => {
  let a: TestTenant;
  let b: TestTenant;

  beforeAll(async () => {
    a = await createTestTenant('Period item figures A');
    b = await createTestTenant('Period item figures B');
  }, 60_000);

  afterAll(async () => {
    await a?.cleanup();
    await b?.cleanup();
  }, 60_000);

  /**
   * A random tenant's periods (from `startYear`: a tenant has one period per month, so two seeds
   * in one tenant start years apart, the earliest seed's first), items, events and spending in `t`.
   * The first three periods are closed.
   */
  const seedTenant = async (t: TestTenant, seed: number, startYear: number) => {
    const random = randomFrom(seed);
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
    /** From 0.01 to `max`, in cents. */
    const cents = (max: number) => ((Math.floor(random() * max * 100) + 1) / 100).toFixed(2);
    const q = async <T>(text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows as T[];
    const tag = `Figures ${seed}`;

    // 10 monthly periods, some months skipped, created in shuffled order; the first three closed.
    const months: Array<{ year: number; month: number }> = [];
    for (let m = 0; months.length < 10; m += random() < 0.2 ? 2 : 1) {
      months.push({ year: startYear + Math.floor(m / 12), month: (m % 12) + 1 });
    }
    months.sort(() => random() - 0.5);
    const periods: Array<{ id: number; start: string }> = [];
    for (const { year, month } of months) {
      const [row] = await q<{ id: number; start: string }>(
        `INSERT INTO budget_period (name, month, year, month_number, start_date, end_date)
         SELECT $1, to_char(d, 'FMMonth'), $2, $3, d::date, (d + interval '1 month - 1 day')::date
           FROM make_date($2, $3, 1) AS d
         RETURNING id, start_date::text AS start`,
        [`${tag} ${year}-${month}`, year, month]
      );
      periods.push(row);
    }
    const byDate = [...periods].sort((x, y) => (x.start < y.start ? -1 : 1));
    await t.pool.query('UPDATE budget_period SET closed_at = now() WHERE id = ANY($1::int[])', [byDate.slice(0, 3).map((p) => p.id)]);

    // An item of every expense type, type and rollover; every fourth archived.
    const items: Array<{ id: number; expense_type: string | null }> = [];
    for (const expenseType of EXPENSE_TYPES) {
      for (const type of TYPES) {
        for (const rollover of [true, false]) {
          const [row] = await q<{ id: number }>(
            `INSERT INTO budget_items (name, expense_type, type, rollover, status) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [`${tag} ${expenseType ?? 'none'} ${type} ${rollover}`, expenseType, type, rollover, items.length % 4 === 3 ? 'archived' : 'active']
          );
          items.push({ id: row.id, expense_type: expenseType });
        }
      }
    }
    // Each item has a period item in most periods, not all.
    const periodItems: Array<{ id: number; itemId: number }> = [];
    for (const item of items) {
      for (const period of periods) {
        if (random() < 0.15) continue;
        const [row] = await q<{ id: number }>('INSERT INTO budget_period_items (budget_period_id, budget_item_id) VALUES ($1, $2) RETURNING id', [
          period.id,
          item.id,
        ]);
        periodItems.push({ id: row.id, itemId: item.id });
      }
    }

    // Budget events: mostly under the item's own period item, some under another item's, some for no item.
    const events: unknown[][] = [];
    for (let i = 0; i < 600; i++) {
      const item = pick(items);
      const own = periodItems.filter((p) => p.itemId === item.id);
      const filedUnder = random() < 0.15 || own.length === 0 ? pick(periodItems) : pick(own);
      events.push([
        filedUnder.id,
        random() < 0.05 ? null : item.id,
        pick(['budget_update', 'budget_update', 'starting_balance', 'transfer']),
        pick(['add', 'add', 'remove', 'move_in', 'move_out']),
        cents(400),
      ]);
    }
    await t.pool.query(
      `INSERT INTO budget_period_transactions (budget_period_item_id, budget_item_id, type, transaction_type, amount)
       SELECT * FROM unnest($1::int[], $2::int[], $3::text[], $4::text[], $5::numeric[])`,
      [0, 1, 2, 3, 4].map((col) => events.map((e) => e[col]))
    );

    const account = async (name: string) =>
      (
        await q<{ id: number }>(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ($1, 'checking', 'cash', 'Asset') RETURNING id`, [
          `${tag} ${name}`,
        ])
      )[0].id;
    const checking = await account('checking');
    const savings = await account('savings');
    const first = byDate[0];
    const dateIn = (period: { start: string }) =>
      random() < 0.05 ? `${Number(first.start.slice(0, 4)) - 1}-06-15` : `${period.start.slice(0, 8)}${String(1 + Math.floor(random() * 27)).padStart(2, '0')}`;

    // Spending on its own: expenses and incomes, and kinds that don't count, some with no period.
    const spending: unknown[][] = [];
    for (let i = 0; i < 600; i++) {
      const type = pick(['expense', 'expense', 'expense', 'income', 'income', 'starting balance', 'balance adjustment']);
      const amount = type === 'income' || (type !== 'expense' && random() < 0.5) ? cents(900) : `-${cents(300)}`;
      const period = pick(periods);
      spending.push([checking, amount, dateIn(period), type, pick(items).id, random() < 0.05 ? null : period.id]);
    }
    await t.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, budget_item_id, budget_period_id, description)
       SELECT a, m, d, ty, i, p, 'Random spending' FROM unnest($1::int[], $2::numeric[], $3::date[], $4::text[], $5::int[], $6::int[]) AS u(a, m, d, ty, i, p)`,
      [0, 1, 2, 3, 4, 5].map((col) => spending.map((s) => s[col]))
    );

    // Pairs between the two accounts, one side filed under an item: savings moves (which count,
    // under any but a transfer line) and transfers (which don't). One statement, so each side
    // names the other at COMMIT.
    const notTransfer = items.filter((i) => !i.expense_type?.startsWith('Transfer'));
    const pairCount = 60;
    const ids = (await q<{ id: number }>('SELECT nextval(\'transactions_id_seq\')::int AS id FROM generate_series(1, $1::int)', [pairCount * 2])).map((r) => r.id);
    const sides: unknown[][] = [];
    for (let k = 0; k < pairCount; k++) {
      const savingsMove = k % 3 !== 0;
      const filed = savingsMove ? pick(notTransfer) : pick(items);
      const period = pick(periods);
      const date = dateIn(period);
      const amount = cents(500);
      const intoSavings = random() < 0.7;
      const [from, to] = [ids[2 * k], ids[2 * k + 1]];
      // The checking side is filed: money out when it goes into savings, in when it comes back.
      sides.push([from, checking, intoSavings ? `-${amount}` : amount, date, savingsMove ? 'savings move' : 'transfer', filed.id, random() < 0.05 ? null : period.id, to]);
      sides.push([to, savings, intoSavings ? amount : `-${amount}`, date, savingsMove ? 'savings move' : 'transfer', null, period.id, from]);
    }
    await t.pool.query(
      `INSERT INTO transactions (id, account_id, amount, transaction_date, type, budget_item_id, budget_period_id, transfer_transaction_id, description)
       SELECT id, a, m, d, ty, i, p, other, 'Random pair'
         FROM unnest($1::int[], $2::int[], $3::numeric[], $4::date[], $5::text[], $6::int[], $7::int[], $8::int[]) AS u(id, a, m, d, ty, i, p, other)`,
      [0, 1, 2, 3, 4, 5, 6, 7].map((col) => sides.map((s) => s[col]))
    );

    // Splits: the parent has no item, its children count. One statement each.
    for (const period of byDate.slice(2, 6)) {
      await t.pool.query(
        `WITH parent AS (
           INSERT INTO transactions (account_id, amount, transaction_date, type, is_split_parent, budget_period_id, description)
           VALUES ($1, -90, $2, 'expense', true, $3, 'Split') RETURNING id
         )
         INSERT INTO transactions (account_id, amount, transaction_date, type, parent_transaction_id, budget_item_id, budget_period_id, description)
         SELECT $1, v.amount, $2, 'expense', parent.id, v.item, $3, 'Split child'
           FROM parent, (VALUES (-60::numeric, $4::int), (-30::numeric, $5::int)) AS v(amount, item)`,
        [checking, period.start, period.id, pick(items).id, pick(items).id]
      );
    }
    return { periodItems };
  };

  /**
   * Every period item's figures each way, as text, on `client` (which has the temporary functions).
   * The definitions from before are asked on their own: joined to the rows, with statistics taken
   * before the seeding, the set one ran again for every row (242 rows took 12 seconds).
   */
  const everyWay = async (client: PoolClient, ids: number[]): Promise<Row[]> => {
    const rows = (
      await client.query<Omit<Row, 'remaining_before' | 'set_remaining_before'>>(
        `SELECT u.id, bp.closed_at IS NOT NULL AS closed, bi.expense_type, bi.rollover,
                calculate_budget_for_period_item(u.id)::text AS budget,
                calculate_actual_for_period_item(u.id)::text AS actual,
                calculate_remaining_for_period_item(u.id)::text AS remaining,
                s.remaining::text AS set_remaining,
                f.budget::text AS figures_budget,
                f.actual::text AS figures_actual,
                f.remaining::text AS figures_remaining
           FROM unnest($1::int[]) AS u(id)
           JOIN budget_period_items bpi ON bpi.id = u.id
           JOIN budget_items bi ON bi.id = bpi.budget_item_id
           JOIN budget_period bp ON bp.id = bpi.budget_period_id
           LEFT JOIN calculate_figures_for_period_items($1::int[]) f ON f.budget_period_item_id = u.id
           LEFT JOIN calculate_remaining_for_period_items($1::int[]) s ON s.budget_period_item_id = u.id
          ORDER BY u.id`,
        [ids]
      )
    ).rows;
    const byId = async (text: string) => {
      const answer = (await client.query<{ id: number; remaining: string }>(text, [ids])).rows;
      expect(answer, text).toHaveLength(ids.length);
      return new Map(answer.map((row) => [row.id, row.remaining]));
    };
    const before = await byId('SELECT id, pg_temp.remaining_before(id)::text AS remaining FROM unnest($1::int[]) AS u(id)');
    const setBefore = await byId('SELECT budget_period_item_id AS id, remaining::text FROM pg_temp.remaining_set_before($1::int[])');
    return rows.map((row) => ({ ...row, remaining_before: before.get(row.id) ?? '', set_remaining_before: setBefore.get(row.id) ?? null }));
  };

  const expectSame = (rows: Row[], label: string) => {
    for (const row of rows) {
      const where = `${label}, period item ${row.id}`;
      expect(row.figures_budget, where).toBe(row.budget);
      expect(row.figures_actual, where).toBe(row.actual);
      expect(row.remaining, where).toBe(row.remaining_before);
      expect(row.figures_remaining, where).toBe(row.remaining_before);
      expect(row.set_remaining, where).toBe(row.remaining_before);
      expect(row.set_remaining_before, where).toBe(row.remaining_before);
    }
  };

  /** `t`'s connection with the definitions from before the migration as temporary functions. */
  const withBefore = async <T>(t: TestTenant, fn: (client: PoolClient) => Promise<T>) => {
    const client = await t.pool.connect();
    try {
      for (const definition of definitionsBefore()) await client.query(definition);
      return await fn(client);
    } finally {
      await client.query('DISCARD TEMP');
      client.release();
    }
  };

  it('answers each period item\'s budget, actual and remaining as the per-item functions do, and as they did before, over random tenants', async () => {
    for (const [seed, startYear] of [[3307, 2001], [71, 2004], [2026, 2007]]) {
      const { periodItems } = await seedTenant(a, seed, startYear);
      const rows = await withBefore(a, (client) =>
        everyWay(
          client,
          periodItems.map((p) => p.id)
        )
      );
      expect(rows).toHaveLength(periodItems.length);
      expectSame(rows, `seed ${seed}`);
      // Every kind of item has money in each figure, in closed and open periods.
      for (const expenseType of EXPENSE_TYPES) {
        for (const rollover of [true, false]) {
          const kind = rows.filter((row) => row.expense_type === expenseType && row.rollover === rollover);
          const label = `seed ${seed}, ${expenseType ?? 'none'} ${rollover ? 'envelope' : 'monthly'}`;
          for (const figure of ['budget', 'actual', 'remaining'] as const) {
            expect(kind.some((row) => Number(row[figure]) !== 0), `${label}: ${figure}`).toBe(true);
          }
          expect(kind.some((row) => row.closed) && kind.some((row) => !row.closed), label).toBe(true);
        }
      }
    }
    // Everything at once too, across the three seeds' periods ...
    const all = (await a.pool.query<{ id: number }>('SELECT id FROM budget_period_items')).rows.map((r) => r.id);
    const one = await withBefore(a, (client) => everyWay(client, all));
    expect(one).toHaveLength(all.length);
    expectSame(one, 'all');
    // ... and whatever plan the planner picks: the same answer with each kind of join or scan
    // turned off.
    const expected = one.map((row) => ({ id: row.id, budget: row.budget, actual: row.actual, remaining: row.remaining_before }));
    const client = await a.pool.connect();
    try {
      for (const off of [['hashjoin', 'mergejoin'], ['nestloop'], ['indexscan', 'indexonlyscan', 'bitmapscan'], ['seqscan'], ['hashagg', 'sort']]) {
        await client.query('BEGIN');
        for (const setting of off) await client.query(`SET LOCAL enable_${setting} = off`);
        const figures = (
          await client.query<{ id: number; budget: string; actual: string; remaining: string }>(
            `SELECT budget_period_item_id AS id, budget::text, actual::text, remaining::text
               FROM calculate_figures_for_period_items($1::int[]) ORDER BY 1`,
            [all]
          )
        ).rows;
        await client.query('ROLLBACK');
        expect(figures, off.join(', ')).toEqual(expected);
      }
    } finally {
      client.release();
    }
  }, 180_000);

  it('answers once per period item, nothing for an unknown one or another tenant\'s', async () => {
    const { periodItems } = await seedTenant(b, 5, 2001);
    const theirs = periodItems.map((p) => p.id);
    const mine = (await a.pool.query<{ id: number }>('SELECT id FROM budget_period_items ORDER BY id LIMIT 3')).rows.map((r) => r.id);
    const answer = async (ids: Array<number | null> | null) =>
      (
        await a.pool.query<{ budget_period_item_id: number }>(
          'SELECT budget_period_item_id FROM calculate_figures_for_period_items($1::int[]) ORDER BY 1',
          [ids]
        )
      ).rows.map((r) => r.budget_period_item_id);
    expect(await answer([mine[0], mine[0], mine[1], null, -1, 2147483647, ...theirs])).toEqual([mine[0], mine[1]]);
    expect(await answer([])).toEqual([]);
    expect(await answer(null)).toEqual([]);
    // B's own figures don't see A's rows either.
    expectSame(await withBefore(b, (client) => everyWay(client, theirs)), 'tenant B');
  }, 120_000);
});
