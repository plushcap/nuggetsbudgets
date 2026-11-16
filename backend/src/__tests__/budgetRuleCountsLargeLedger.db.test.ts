import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import { answerProblem, budgetRuleConflictsResponseSchema } from '@nuggets/shared';
import { withTenant } from '../db/withTenant.js';
import { BudgetItemRuleMatchCounts, MATCH_COUNT_LIMIT } from '../services/budgetItems/BudgetItemRuleMatchCounts.js';
import { findRuleConflicts, TRANSACTION_LIMIT } from '../services/budgetItems/BudgetItemRuleConflicts.js';
import { resetUserRegex } from '../utils/userRegex.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * The budget-item rules' match counts and conflict check on a ledger with thousands of recent
 * transactions and a dozen rules: every transaction is judged (the work yields to the event loop
 * as it goes, rather than hold it), the counts give up at their time budget, and a regex rule in a
 * window without transactions is counted as matching none. Made-up descriptions.
 */
describe('budget rule counts and conflicts on a ledger of thousands of transactions', () => {
  let t: TestTenant;
  let accountId: number;
  const items: Record<string, number> = {};
  const service = new BudgetItemRuleMatchCounts();

  type Ref = { id: number; uuid: string };
  const one = async <T = Ref>(text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;
  const rule = (itemId: number, method: string, text: string, priority: number) =>
    one(
      `INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, priority, is_active) VALUES ($1, $2, $3, $4, true) RETURNING id, uuid`,
      [itemId, method, text, priority]
    );

  beforeAll(async () => {
    t = await createTestTenant('Rule counts on a large ledger');
    for (const name of ['Coffee', 'Books']) {
      items[name] = (await one(`INSERT INTO budget_items (name, expense_type) VALUES ($1, 'Expense') RETURNING id, uuid`, [name])).id;
    }
    accountId = (await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`)).id;
  });

  afterAll(async () => {
    await resetUserRegex();
    await t?.cleanup();
  });

  it('counts a regex rule as matching none when the window has no transactions', async () => {
    const regex = await rule(items.Coffee!, 'regex', 'bean.*roast', 10);
    const body = await service.counts(t.tenantId);
    expect(body).toMatchObject({ transactions: 0, matched: 0, truncated: false, incomplete: false });
    expect(body.rules).toEqual([{ uuid: regex.uuid, matches: 0, wins: 0, skipped: null }]);
    await t.pool.query('DELETE FROM budget_item_matching_rules WHERE id = $1', [regex.id]);
  });

  it('judges every one of thousands of transactions against a dozen rules, and gives up at its time budget', async () => {
    // Ten rules for Coffee, one per shop, tried before Books' rule, which matches every shop.
    const shops = [];
    for (let i = 0; i < 10; i++) shops.push(await rule(items.Coffee!, 'contains', `shop ${i}`, 10 + i));
    const books = await rule(items.Books!, 'contains', 'shop', 100);
    await t.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description)
       SELECT $1, -4.50, app_today() - (n % 60), 'expense', 'SHOP ' || (n % 10) FROM generate_series(1, $2::int) n`,
      [accountId, MATCH_COUNT_LIMIT]
    );

    const body = await service.counts(t.tenantId);
    expect(body).toMatchObject({ transactions: MATCH_COUNT_LIMIT, matched: MATCH_COUNT_LIMIT, truncated: false, incomplete: false });
    const rows = new Map(body.rules.map((row) => [row.uuid, row]));
    for (const shop of shops) expect(rows.get(shop.uuid)).toEqual({ uuid: shop.uuid, matches: MATCH_COUNT_LIMIT / 10, wins: MATCH_COUNT_LIMIT / 10, skipped: null });
    expect(rows.get(books.uuid)).toEqual({ uuid: books.uuid, matches: MATCH_COUNT_LIMIT, wins: 0, skipped: null });

    // No time at all: nothing is counted, and the answer says so (no regex rule to blame).
    const spent = await service.counts(t.tenantId, {}, { regexBudgetMs: 0, cpuBudgetMs: 0 });
    expect(spent).toMatchObject({ transactions: 0, truncated: true, incomplete: true });
    expect(spent.rules.every((row) => row.skipped === 'not_counted')).toBe(true);
  }, 60_000);

  it('checks the newest transactions of the window for conflicts: each shop’s rule takes what Books’ would', async () => {
    const answer = await withTenant(t.tenantId, () => findRuleConflicts());
    expect(answerProblem(budgetRuleConflictsResponseSchema, answer)).toBeNull();
    expect(answer).toMatchObject({ transactions: TRANSACTION_LIMIT, truncated: true, unchecked: 0, conflicts_limited: false });
    expect(answer.conflicts).toHaveLength(10);
    const books = (await one<{ uuid: string }>(`SELECT uuid FROM budget_item_matching_rules WHERE budget_item_id = $1`, [items.Books])).uuid;
    expect(answer.conflicts.every((pair) => pair.loser_uuid === books && pair.reason === 'priority' && !pair.same_condition)).toBe(true);
    expect(answer.conflicts.reduce((sum, pair) => sum + pair.transaction_count, 0)).toBe(TRANSACTION_LIMIT);
  }, 60_000);
});
