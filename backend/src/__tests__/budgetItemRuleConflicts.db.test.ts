import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { answerProblem, budgetRuleConflictsResponseSchema, type BudgetRuleConflicts } from '@nuggets/shared';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { withTenant } from '../db/withTenant.js';
import { BudgetItemMatcher } from '../services/BudgetItemMatcher.js';
import { findRuleConflicts, type ConflictOptions } from '../services/budgetItems/BudgetItemRuleConflicts.js';
import { resetUserRegex } from '../utils/userRegex.js';

/**
 * Rule conflicts: two active rules for different budget items that both match one of the
 * ledger's recent transactions (the first an import tries files it), or that share a
 * condition with overlapping amounts. Each case uses its own words, so the cases don't meet.
 */
describe('Budget rule conflicts', () => {
  let a: TestTenant;
  let b: TestTenant;
  let accountId: number;
  const items: Record<string, number> = {};
  const matcher = new BudgetItemMatcher();

  type Ref = { id: number; uuid: string };
  const one = async <T = Ref>(t: TestTenant, text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;

  const rule = (
    t: TestTenant,
    itemId: number,
    method: string,
    text: string | null,
    extra: { merchantId?: number | null; priority?: number; min?: string | null; max?: string | null; active?: boolean } = {}
  ) =>
    one(
      t,
      `INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, merchant_id, priority, amount_min, amount_max, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, uuid`,
      [itemId, method, text, extra.merchantId ?? null, extra.priority ?? 100, extra.min ?? null, extra.max ?? null, extra.active ?? true]
    );

  /** A transaction `daysAgo` days before the household's today. */
  const tx = (
    t: TestTenant,
    account: number,
    description: string,
    amount: string,
    extra: { daysAgo?: number; merchantId?: number | null; importDescription?: string | null } = {}
  ) =>
    one(
      t,
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description, import_description, merchant_id)
       VALUES ($1, $2, app_today() - $3::int, 'expense', $4, $5, $6) RETURNING id, uuid`,
      [account, amount, extra.daysAgo ?? 1, description, extra.importDescription ?? null, extra.merchantId ?? null]
    );

  const check = async (options: ConflictOptions = {}): Promise<BudgetRuleConflicts> => {
    const answer = await withTenant(a.tenantId, () => findRuleConflicts(options));
    expect(answerProblem(budgetRuleConflictsResponseSchema, answer)).toBeNull();
    return answer;
  };
  const pairsOf = (answer: BudgetRuleConflicts, uuids: string[]) =>
    answer.conflicts.filter((c) => uuids.includes(c.winner_uuid) || uuids.includes(c.loser_uuid));

  beforeAll(async () => {
    a = await createTestTenant('Budget rule conflicts');
    b = await createTestTenant('Budget rule conflicts, the other ledger');
    for (const name of ['Groceries', 'Dining', 'Fuel', 'Shopping', 'Old']) {
      items[name] = (await one(a, `INSERT INTO budget_items (name, expense_type) VALUES ($1, 'Expense') RETURNING id, uuid`, [name])).id;
    }
    accountId = (await one(a, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`)).id;
  });

  afterAll(async () => {
    await resetUserRegex();
    await Promise.all([a?.cleanup(), b?.cleanup()]);
  });

  it('reports two rules for different items that match one transaction: the first tried wins, as the import picks it', async () => {
    const first = await rule(a, items.Groceries, 'contains', 'quillmart', { priority: 10 });
    const second = await rule(a, items.Dining, 'starts_with', 'QUILLMART', { priority: 20 });
    const older = await tx(a, accountId, 'QUILLMART 1', '-12.50', { daysAgo: 20 });
    const newer = await tx(a, accountId, 'QUILLMART 2', '-30.00', { daysAgo: 2 });
    // Only the first rule takes this one: no conflict from it.
    await tx(a, accountId, 'Corner Quillmart', '-5.00', { daysAgo: 3 });

    const [pair, ...rest] = pairsOf(await check(), [first.uuid, second.uuid]);
    expect(rest).toEqual([]);
    expect(pair).toMatchObject({
      winner_uuid: first.uuid,
      loser_uuid: second.uuid,
      reason: 'priority',
      same_condition: false,
      transaction_count: 2,
      example: { uuid: newer.uuid, description: 'QUILLMART 2', amount: -30 },
    });
    expect(older.uuid).not.toBe(pair?.example?.uuid);
    // The import files it by the winner.
    const matched = await withTenant(a.tenantId, () => matcher.findBudgetItemMatch(null, 'QUILLMART 2', 30));
    expect(matched.ruleId).toBe(first.id);
  });

  it('leaves out rules for the same budget item, paused rules and rules of archived items', async () => {
    const same1 = await rule(a, items.Fuel, 'contains', 'brindle fuel', { priority: 1 });
    const same2 = await rule(a, items.Fuel, 'contains', 'brindle');
    const paused = await rule(a, items.Shopping, 'contains', 'brindle', { active: false });
    await one(a, `UPDATE budget_items SET status = 'archived' WHERE id = $1 RETURNING id, uuid`, [items.Old]);
    const archived = await rule(a, items.Old, 'contains', 'brindle', { priority: 0 });
    await tx(a, accountId, 'BRINDLE FUEL 7', '-40.00');

    expect(pairsOf(await check(), [same1.uuid, same2.uuid, paused.uuid, archived.uuid])).toEqual([]);
  });

  it("tries the merchant's own rules first, and only on that merchant's transactions", async () => {
    const merchant = await one(a, `INSERT INTO merchants (name) VALUES ('Wrenfield') RETURNING id, uuid`);
    const general = await rule(a, items.Shopping, 'contains', 'wrenfield', { priority: 1 });
    const own = await rule(a, items.Groceries, 'merchant_exact', null, { merchantId: merchant.id, priority: 500 });
    await tx(a, accountId, 'WRENFIELD STORE', '-9.99', { merchantId: merchant.id });
    // No merchant: the merchant's rule doesn't run, so nothing conflicts on this one.
    await tx(a, accountId, 'WRENFIELD STORE', '-8.00');

    const pairs = pairsOf(await check(), [general.uuid, own.uuid]);
    expect(pairs).toEqual([expect.objectContaining({ winner_uuid: own.uuid, loser_uuid: general.uuid, reason: 'merchant_first', transaction_count: 1 })]);
    const matched = await withTenant(a.tenantId, () => matcher.findBudgetItemMatch(merchant.id, 'WRENFIELD STORE', 9.99));
    expect(matched.ruleId).toBe(own.id);
  });

  it('compares amount ranges in cents on the size, and says "older" at the same priority', async () => {
    const small = await rule(a, items.Dining, 'contains', 'harrow', { max: '50.00' });
    const large = await rule(a, items.Shopping, 'contains', 'harrow', { min: '50.01' });
    const any = await rule(a, items.Groceries, 'ends_with', 'harrow');
    await tx(a, accountId, 'Shop Harrow', '-50.00');

    const pairs = pairsOf(await check(), [small.uuid, large.uuid, any.uuid]);
    // 50.00 is in the small one's range only; the third (same priority, newer) loses to it.
    expect(pairs.filter((p) => p.transaction_count > 0)).toEqual([
      expect.objectContaining({ winner_uuid: small.uuid, loser_uuid: any.uuid, reason: 'older', transaction_count: 1 }),
    ]);
    // small and large share a condition but not a size: never both.
    expect(pairs.some((p) => p.winner_uuid === small.uuid && p.loser_uuid === large.uuid)).toBe(false);
  });

  it('reports rules with the same condition and overlapping amounts, with no transaction yet', async () => {
    const one1 = await rule(a, items.Dining, 'exact', 'Osprey Stream', { priority: 5, min: '5.00', max: '20.00' });
    const one2 = await rule(a, items.Shopping, 'exact', 'OSPREY STREAM', { priority: 6, min: '15.00' });
    const apart = await rule(a, items.Groceries, 'exact', 'osprey stream', { max: '4.99' });
    const pairs = pairsOf(await check(), [one1.uuid, one2.uuid, apart.uuid]);
    expect(pairs).toEqual([
      expect.objectContaining({ winner_uuid: one1.uuid, loser_uuid: one2.uuid, same_condition: true, transaction_count: 0, example: null }),
    ]);
  });

  it('runs regex rules as the import does (JavaScript, ignoring case), not as Postgres reads them', async () => {
    // \b is a word boundary in JavaScript, a backspace in Postgres.
    const regex = await rule(a, items.Dining, 'regex', '\\bkestrel\\b', { priority: 1 });
    const text = await rule(a, items.Groceries, 'contains', 'kestrel');
    await tx(a, accountId, 'The Kestrel Room', '-22.00');
    // Not a word on its own: the regex doesn't take it, so no conflict from it.
    await tx(a, accountId, 'KESTRELWOOD', '-10.00');

    const pairs = pairsOf(await check(), [regex.uuid, text.uuid]);
    expect(pairs).toEqual([expect.objectContaining({ winner_uuid: regex.uuid, loser_uuid: text.uuid, transaction_count: 1 })]);
  });

  it("reads an import's bank description, and leaves out split parts and transactions outside the window", async () => {
    const r1 = await rule(a, items.Dining, 'contains', 'plover', { priority: 1 });
    const r2 = await rule(a, items.Groceries, 'contains', 'plover');
    // Renamed by the family: the bank's text is what the import matched.
    await tx(a, accountId, 'Lunch', '-14.00', { importDescription: 'PLOVER CAFE 22' });
    await tx(a, accountId, 'PLOVER old', '-14.00', { daysAgo: 400 });
    await a.pool.query(
      `WITH parent AS (
         INSERT INTO transactions (account_id, amount, transaction_date, type, description, is_split_parent)
         VALUES ($1, -30, app_today() - 1, 'expense', 'Mixed', true) RETURNING id
       )
       INSERT INTO transactions (account_id, amount, transaction_date, type, description, parent_transaction_id)
       SELECT $1, -30, app_today() - 1, 'expense', 'PLOVER part', parent.id FROM parent`,
      [accountId]
    );
    const pairs = pairsOf(await check(), [r1.uuid, r2.uuid]);
    expect(pairs).toEqual([expect.objectContaining({ transaction_count: 1, example: expect.objectContaining({ description: 'Lunch' }) })]);
  });

  it("never reads another ledger's rules or transactions", async () => {
    const theirItems = [
      (await one(b, `INSERT INTO budget_items (name, expense_type) VALUES ('Theirs 1', 'Expense') RETURNING id, uuid`)).id,
      (await one(b, `INSERT INTO budget_items (name, expense_type) VALUES ('Theirs 2', 'Expense') RETURNING id, uuid`)).id,
    ];
    const theirAccount = (await one(b, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Theirs', 'checking', 'cash', 'Asset') RETURNING id`)).id;
    // B's rules would conflict on A's transactions, and A's rules on B's.
    const t1 = await rule(b, theirItems[0] as number, 'contains', 'quillmart', { priority: 1 });
    const t2 = await rule(b, theirItems[1] as number, 'contains', 'quillmart');
    const before = await check();
    for (let i = 0; i < 3; i++) await tx(b, theirAccount, 'QUILLMART elsewhere', '-1.00');

    const after = await check();
    const theirs = new Set([t1.uuid, t2.uuid]);
    expect(after.conflicts.some((c) => theirs.has(c.winner_uuid) || theirs.has(c.loser_uuid))).toBe(false);
    expect(after.transactions).toBe(before.transactions);
    expect(after.conflicts).toEqual(before.conflicts);
  });

  it('counts a transaction a hostile regex can take as unchecked, and answers in time', async () => {
    await resetUserRegex();
    // Saved before the pattern check existed (the routes refuse it now).
    const hostile = await rule(a, items.Dining, 'regex', '^(a+)+$', { priority: 1 });
    const other = await rule(a, items.Groceries, 'contains', 'aaaa');
    await tx(a, accountId, `${'a'.repeat(40)}!`, '-3.00');
    await tx(a, accountId, `${'a'.repeat(41)}!`, '-3.00');

    const started = Date.now();
    const answer = await check();
    expect(Date.now() - started).toBeLessThan(5000);
    expect(answer.unchecked).toBeGreaterThanOrEqual(2);
    expect(answer.unchecked_rule_uuids).toContain(hostile.uuid);
    expect(pairsOf(answer, [hostile.uuid, other.uuid])).toEqual([]);
    // Paused, it no longer runs, and the transactions are judged again.
    await a.pool.query('UPDATE budget_item_matching_rules SET is_active = false WHERE id = $1', [hostile.id]);
    expect((await check()).unchecked_rule_uuids).not.toContain(hostile.uuid);
  });

  it('still reports what is known when a hostile regex comes after the winner', async () => {
    await resetUserRegex();
    const winner = await rule(a, items.Dining, 'contains', 'bbbb', { priority: 10 });
    const loser = await rule(a, items.Groceries, 'contains', 'bbb', { priority: 20 });
    const hostile = await rule(a, items.Shopping, 'regex', '^(b+)+$', { priority: 900 });
    await tx(a, accountId, `${'b'.repeat(40)}!`, '-3.00');

    const answer = await check();
    expect(answer.unchecked_rule_uuids).toContain(hostile.uuid);
    expect(answer.unchecked).toBeGreaterThanOrEqual(1);
    expect(pairsOf(answer, [winner.uuid, loser.uuid, hostile.uuid])).toEqual([
      expect.objectContaining({ winner_uuid: winner.uuid, loser_uuid: loser.uuid, transaction_count: 1 }),
    ]);
    await a.pool.query('UPDATE budget_item_matching_rules SET is_active = false WHERE id = $1', [hostile.id]);
  });

  it('leaves the transactions a regex rule needs unchecked once its time budget is spent', async () => {
    await resetUserRegex();
    const regex = await rule(a, items.Dining, 'regex', 'godwit', { priority: 1 });
    const text = await rule(a, items.Groceries, 'contains', 'godwit');
    await tx(a, accountId, 'GODWIT 1', '-1.00');
    const spent = await check({ regexBudgetMs: 0 });
    expect(spent.unchecked).toBeGreaterThanOrEqual(1);
    expect(pairsOf(spent, [regex.uuid, text.uuid])).toEqual([]);
    const full = await check();
    expect(pairsOf(full, [regex.uuid, text.uuid])).toEqual([expect.objectContaining({ winner_uuid: regex.uuid, transaction_count: 1 })]);
  });

  it("doesn't pair by condition rules that match nothing: an unknown method, a pattern that doesn't compile", async () => {
    const bad1 = await rule(a, items.Dining, 'regex', '(petrel', { priority: 3 });
    const bad2 = await rule(a, items.Groceries, 'regex', '(petrel', { priority: 4 });
    const odd1 = await rule(a, items.Dining, 'Contains', 'petrel', { priority: 3 });
    const odd2 = await rule(a, items.Groceries, 'Contains', 'petrel', { priority: 4 });
    await tx(a, accountId, '(petrel', '-2.00');
    expect(pairsOf(await check(), [bad1.uuid, bad2.uuid, odd1.uuid, odd2.uuid])).toEqual([]);
    await a.pool.query('UPDATE budget_item_matching_rules SET is_active = false WHERE id = ANY($1)', [[bad1.id, bad2.id, odd1.id, odd2.id]]);
  });

  it('names every regex rule left unrun when the time budget is spent', async () => {
    await resetUserRegex();
    const r1 = await rule(a, items.Dining, 'regex', 'shearwater', { priority: 1 });
    const r2 = await rule(a, items.Shopping, 'regex', 'water$', { priority: 2 });
    await rule(a, items.Groceries, 'contains', 'shearwater');
    await tx(a, accountId, 'SHEARWATER', '-1.00');
    const spent = await check({ regexBudgetMs: 0 });
    expect(spent.unchecked_rule_uuids).toEqual(expect.arrayContaining([r1.uuid, r2.uuid]));
  });

  it('bounds the work thousands of rules with one condition make, and lets the event loop go', async () => {
    const c = await createTestTenant('Budget rule conflicts, many rules');
    try {
      await c.pool.query(
        `WITH items AS (
           INSERT INTO budget_items (name, expense_type) SELECT 'Many ' || g, 'Expense' FROM generate_series(1, 3000) g RETURNING id
         )
         INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text) SELECT id, 'contains', 'x' FROM items`
      );
      let worstLag = 0;
      let last = Date.now();
      const timer = setInterval(() => {
        const now = Date.now();
        worstLag = Math.max(worstLag, now - last - 5);
        last = now;
      }, 5);
      const started = Date.now();
      const answer = await withTenant(c.tenantId, () => findRuleConflicts());
      clearInterval(timer);
      expect(Date.now() - started).toBeLessThan(5000);
      expect(worstLag).toBeLessThan(1000);
      expect(answer.conflicts).toHaveLength(200);
      expect(answer.conflicts_limited).toBe(true);
      expect(answer.conflicts.every((conflict) => conflict.same_condition)).toBe(true);
    } finally {
      await c.cleanup();
    }
  }, 60_000);

  it('tries the newest transactions up to the limit, and says so', async () => {
    const answer = await check({ transactionLimit: 2 });
    expect(answer).toMatchObject({ transactions: 2, limit: 2, truncated: true });
    expect(answer.window.days).toBe(365);
  });
});
