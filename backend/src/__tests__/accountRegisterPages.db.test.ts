import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import { sql } from 'kysely';
import { getDb, withTenant } from '../db/withTenant.js';
import { accountRegister, type AccountRegisterFilters } from '../services/accounts/AccountQueries.js';
import { withClosedPeriodNames } from '../services/budgetPeriods/closedPeriods.js';
import { withCategories } from '../services/transactions/categories.js';
import { containsPattern } from '../utils/likePattern.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * An account's register chooses its page from the account's transactions alone and joins the
 * names to that page only; the search reads a merchant's name through the transaction's
 * merchant. It answers what the query joining every row answered: the same rows, in the same
 * order (ties of date and creation time by id), with the same running balances and the same
 * total, for every filter and page, a search by description or by merchant (its %, _ and \
 * matching themselves) included, with split parts, another account and rows without a merchant
 * or a budget item about.
 */

const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

/** accountRegister as it was: the count and the page joined to the merchants for every row. */
async function joinedRegister(accountId: number, filters: AccountRegisterFilters, limit: number, offset: number) {
  const f = filters as Record<string, string | undefined>;
  const conditions = [sql`t.account_id = ${accountId}`, sql`t.parent_transaction_id IS NULL`];
  if (f.search) {
    const like = containsPattern(String(f.search));
    conditions.push(sql`(t.description ILIKE ${like} OR m.name ILIKE ${like})`);
  }
  if (f.status) conditions.push(sql`t.status = ${f.status}`);
  if (f.type) conditions.push(sql`t.type = ${f.type}`);
  if (f.review_status) conditions.push(sql`t.review_status = ${f.review_status}`);
  if (f.date_from) conditions.push(sql`t.transaction_date >= ${f.date_from}::date`);
  if (f.date_to) conditions.push(sql`t.transaction_date <= ${f.date_to}::date`);
  if (f.budget_period_id) conditions.push(sql`t.budget_period_id = ${parseInt(f.budget_period_id)}`);
  if (f.budget_item_id) conditions.push(sql`t.budget_item_id = ${parseInt(f.budget_item_id)}`);
  if (f.amount_min) conditions.push(sql`ABS(t.amount) >= ${parseFloat(f.amount_min)}`);
  if (f.amount_max) conditions.push(sql`ABS(t.amount) <= ${parseFloat(f.amount_max)}`);
  const whereClause = sql.join(conditions, sql` AND `);

  const count = await sql<{ total: string }>`
    SELECT COUNT(*) as total FROM transactions t LEFT JOIN merchants m ON t.merchant_id = m.id WHERE ${whereClause}
  `.execute(getDb());
  const { rows } = await sql<{ id: number; amount: string | null; running_account_balance: string | null }>`
    WITH account_running AS (
      SELECT t.id,
             SUM(t.amount) OVER () - COALESCE(
               SUM(t.amount) OVER (
                 ORDER BY t.transaction_date DESC, t.created_at DESC, t.id DESC
                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
               ), 0
             ) AS running_account_balance
        FROM transactions t
       WHERE t.account_id = ${accountId} AND t.parent_transaction_id IS NULL
    )
    SELECT t.id, t.uuid, t.description, t.amount, t.type, t.status, t.review_status,
           t.transaction_date::TEXT as transaction_date, t.budget_item_id, t.budget_period_id,
           t.budget_period_item_id, t.merchant_id, t.is_split_parent, t.parent_transaction_id,
           t.created_at, t.updated_at, a.name as account_name, a.type as account_class,
           bi.name as budget_item_name, bp.name as budget_period_name,
           bi_from_bpi.name as budget_period_item_name, m.name as merchant_name,
           ar.running_account_balance
      FROM transactions t
      LEFT JOIN accounts a ON t.account_id = a.id
      LEFT JOIN budget_items bi ON t.budget_item_id = bi.id
      LEFT JOIN budget_period bp ON t.budget_period_id = bp.id
      LEFT JOIN budget_period_items bpi ON t.budget_period_item_id = bpi.id
      LEFT JOIN budget_items bi_from_bpi ON bpi.budget_item_id = bi_from_bpi.id
      LEFT JOIN merchants m ON t.merchant_id = m.id
      LEFT JOIN account_running ar ON ar.id = t.id
     WHERE ${whereClause}
     ORDER BY t.transaction_date DESC, t.created_at DESC, t.id DESC
     LIMIT ${limit} OFFSET ${offset}
  `.execute(getDb());
  const transactions = (await withCategories(await withClosedPeriodNames(rows))).map((transaction) => ({
    ...transaction,
    amount: parseFloat(transaction.amount ?? '') || 0,
    running_account_balance: parseFloat(transaction.running_account_balance ?? '') || 0,
  }));
  return { transactions, total: parseInt(count.rows[0]!.total) };
}

describeDb("an account's register pages", () => {
  let t: TestTenant;
  let accountId = 0;
  let accountUuid = '';
  let periodId = 0;
  let itemId = 0;
  const q = async <T>(text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows as T[];

  beforeAll(async () => {
    t = await createTestTenant('Register pages');
    const [account] = await q<{ id: number; uuid: string }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`
    );
    accountId = account!.id;
    accountUuid = account!.uuid;
    const [other] = await q<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Savings', 'savings', 'cash', 'Asset') RETURNING id`
    );
    const periods = await q<{ id: number }>(
      `INSERT INTO budget_period (name, month, year, month_number, start_date, end_date)
       VALUES ('September 2026', 'September', 2026, 9, '2026-09-01', '2026-09-30'),
              ('October 2026', 'October', 2026, 10, '2026-10-01', '2026-10-31')
       RETURNING id`
    );
    periodId = periods[1]!.id;
    await q(`UPDATE budget_period SET closed_at = now() WHERE id = $1`, [periods[0]!.id]);
    const items = await q<{ id: number }>(
      `INSERT INTO budget_items (name, expense_type, rollover, type)
       VALUES ('Groceries', 'Expense', false, 'Monthly'), ('Wages', 'Income', false, 'Monthly') RETURNING id`
    );
    itemId = items[0]!.id;
    await q(`INSERT INTO budget_period_items (budget_period_id, budget_item_id) SELECT bp.id, bi.id FROM budget_period bp CROSS JOIN budget_items bi`);
    const merchants = await q<{ id: number }>(
      `INSERT INTO merchants (name) VALUES ('Corner Coffee'), ('100% Juice'), ('Under_score Deli'), ('Back\\slash Books'), ('Plain Mart')
       RETURNING id`
    );
    const merchantIds = merchants.map((m) => m.id);

    // Forty rows over six days, three creation times: many ties, which the id decides.
    await q(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, status, review_status, description,
                                 merchant_id, budget_item_id, budget_period_id, created_at)
       SELECT $1,
              CASE WHEN n % 5 = 0 THEN (n * 7.25)::numeric(12,2) ELSE -(n * 3.1)::numeric(12,2) END,
              ('2026-09-27'::date + (n % 6)),
              CASE WHEN n % 5 = 0 THEN 'income' ELSE 'expense' END,
              (ARRAY['pending', 'cleared', 'reconciled'])[(n % 3) + 1],
              (ARRAY['needs review', 'reviewed', 'flagged'])[(n % 4 % 3) + 1],
              CASE n % 8 WHEN 0 THEN 'Coffee beans ' || n WHEN 1 THEN '50% off ' || n WHEN 2 THEN 'a_b ' || n
                         WHEN 3 THEN 'back\\slash ' || n ELSE 'Row ' || n END,
              CASE WHEN n % 7 = 6 THEN NULL ELSE ($2::int[])[(n % 5) + 1] END,
              CASE WHEN n % 4 = 0 THEN NULL WHEN n % 5 = 0 THEN $3::int ELSE $4::int END,
              CASE WHEN n % 3 = 0 THEN NULL WHEN ('2026-09-27'::date + (n % 6)) < '2026-10-01' THEN $5::int ELSE $6::int END,
              '2026-10-02T12:00:00Z'::timestamptz + make_interval(secs => n % 3)
         FROM generate_series(1, 40) n`,
      [accountId, merchantIds, items[1]!.id, itemId, periods[0]!.id, periodId]
    );
    // A split: its parent is listed, its parts aren't.
    await q(
      `WITH parent AS (
         INSERT INTO transactions (account_id, amount, transaction_date, type, is_split_parent, description, merchant_id, created_at)
         VALUES ($1, -101, '2026-09-30', 'expense', true, 'Split coffee', $2, '2026-10-02T12:00:01Z') RETURNING id
       )
       INSERT INTO transactions (account_id, amount, transaction_date, type, parent_transaction_id, description, merchant_id)
       SELECT $1, v.amount, '2026-09-30', 'expense', parent.id, 'Part coffee', $2
         FROM parent, (VALUES (-60::numeric), (-41::numeric)) AS v(amount)`,
      [accountId, merchantIds[0]]
    );
    // Another account's coffee, which no page of this one lists.
    await q(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, merchant_id)
       VALUES ($1, -9, '2026-10-01', 'expense', 'Coffee elsewhere', $2)`,
      [other!.id, merchantIds[0]]
    );
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  /** Every page of `filters`, seven rows a page, and one past the end. */
  const everyPage = async (filters: AccountRegisterFilters) =>
    withTenant(t.tenantId, async () => {
      const pages: Array<{ joined: unknown; paged: unknown }> = [];
      let total = 0;
      for (let offset = 0; offset <= total; offset += 7) {
        const paged = await accountRegister(accountUuid, filters, { page: offset / 7 + 1, limit: 7, offset });
        const joined = await joinedRegister(accountId, filters, 7, offset);
        total = joined.total;
        pages.push({ joined, paged });
      }
      return { pages, total };
    });

  it('answers each page as the joined query did, for every filter', async () => {
    const cases: AccountRegisterFilters[] = [
      {},
      { search: 'coffee' },
      { search: 'COFFEE', status: 'cleared' },
      { search: 'Juice' },
      { search: '%' },
      { search: '_' },
      { search: '\\' },
      { search: 'nothing at all' },
      { status: 'reconciled' },
      { type: 'income' },
      { review_status: 'flagged' },
      { date_from: '2026-09-29', date_to: '2026-10-01' },
      { budget_period_id: String(periodId) },
      { budget_item_id: String(itemId), search: 'row' },
      { amount_min: '20', amount_max: '80' },
    ];
    const totals: Record<string, number> = {};
    for (const filters of cases) {
      const { pages, total } = await everyPage(filters);
      for (const { joined, paged } of pages) expect(paged).toEqual(joined);
      totals[JSON.stringify(filters)] = total;
    }

    // What the cases cover: all 41 listed rows (the split's parent, not its parts), a search
    // matching merchants only, and the search's own characters matching only themselves.
    expect(totals['{}']).toBe(41);
    expect(totals['{"search":"coffee"}']).toBeGreaterThan(
      (await q(`SELECT 1 FROM transactions WHERE account_id = $1 AND parent_transaction_id IS NULL AND description ILIKE '%coffee%'`, [accountId])).length
    );
    expect(totals['{"search":"Juice"}']).toBeGreaterThan(0);
    expect(totals['{"search":"%"}']).toBeLessThan(41);
    expect(totals['{"search":"_"}']).toBeLessThan(41);
    expect(totals['{"search":"\\\\"}']).toBeLessThan(41);
    expect(totals['{"search":"nothing at all"}']).toBe(0);
  });

  it('orders ties of date and creation time by id, newest first, with each running balance', async () => {
    const { transactions } = await withTenant(t.tenantId, () => accountRegister(accountUuid, {}, { page: 1, limit: 100, offset: 0 }));
    const ties = transactions.filter((row, i) => {
      const next = transactions[i + 1];
      return next && next.transaction_date === row.transaction_date && next.created_at?.getTime() === row.created_at?.getTime();
    });
    expect(ties.length).toBeGreaterThan(5);
    for (let i = 0; i + 1 < transactions.length; i++) {
      const [row, next] = [transactions[i]!, transactions[i + 1]!];
      // The balance before a row is the balance after the older one below it.
      expect(Math.round((row.running_account_balance - row.amount) * 100)).toBe(Math.round(next.running_account_balance * 100));
      if (next.transaction_date === row.transaction_date && next.created_at?.getTime() === row.created_at?.getTime()) {
        expect(next.id).toBeLessThan(row.id);
      }
    }
  });
});
