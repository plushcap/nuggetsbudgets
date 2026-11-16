import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { sql } from 'kysely';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { getDb, withTenant } from '../db/withTenant.js';
import { BudgetItemMatcher } from '../services/BudgetItemMatcher.js';
import { BudgetItemRuleMatchCounts } from '../services/budgetItems/BudgetItemRuleMatchCounts.js';
import { findRuleConflicts } from '../services/budgetItems/BudgetItemRuleConflicts.js';
import { matchUserPatterns, regexRulesWithinCap, resetUserRegex } from '../utils/userRegex.js';

/**
 * The import's matcher, the Rules page's match counts and the rule conflicts file a
 * transaction by one evaluator (services/budgetItems/ruleEvaluation.ts). Here all three are run
 * over generated rules and transactions and compared with a reference: the matcher's rule step
 * as it was written before the evaluator, its own two queries (amount bounds and order in SQL)
 * and its own loop, kept here as the source of truth.
 */

const assignableItems = sql<number>`(SELECT id FROM budget_items WHERE COALESCE(status, 'active') <> 'archived')`;

interface RefRule {
  id: number;
  budget_item_id: number | null;
  method: string;
  matching_text: string | null;
}

/** Every rule of `rules` (one list, in its order) whose text takes `description`, as the matcher's loop read each. */
async function referenceMatches(rules: readonly RefRule[], description: string): Promise<RefRule[]> {
  const subject = description.toLowerCase();
  const runnable = new Set(regexRulesWithinCap(rules.filter((r) => r.method === 'regex'), 'budget-item').map((r) => r.id));
  const regex = rules.filter((r) => r.method === 'regex' && runnable.has(r.id));
  const outcomes = await matchUserPatterns(regex.map((r) => r.matching_text ?? ''), description);
  const regexOutcome = new Map(regex.map((r, k) => [r.id, outcomes[k]]));
  return rules.filter((rule) => {
    const text = (rule.matching_text ?? '').toLowerCase();
    switch (rule.method) {
      case 'merchant_exact':
        return true;
      case 'exact':
        return subject === text;
      case 'contains':
        return subject.includes(text);
      case 'starts_with':
        return subject.startsWith(text);
      case 'ends_with':
        return subject.endsWith(text);
      case 'regex':
        return runnable.has(rule.id) && regexOutcome.get(rule.id) === true;
      default:
        return false;
    }
  });
}

/** The rules that take the transaction, in the order the matcher tried them: its merchant's, then the general ones. */
async function referenceRuleStep(merchantId: number | null, description: string, amount: number): Promise<RefRule[]> {
  const list = (merchant: number | null) =>
    getDb()
      .selectFrom('budget_item_matching_rules')
      .select(['id', 'budget_item_id', 'method', 'matching_text'])
      .where('is_active', '=', true)
      .$if(merchant === null, (q) => q.where('merchant_id', 'is', null))
      .$if(merchant !== null, (q) => q.where('merchant_id', '=', merchant as number))
      .where('budget_item_id', 'in', assignableItems)
      .where(sql<boolean>`(amount_min IS NULL OR amount_min <= ${amount})`)
      .where(sql<boolean>`(amount_max IS NULL OR amount_max >= ${amount})`)
      .orderBy('priority', 'asc')
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .execute();
  const merchantRules = merchantId ? await referenceMatches(await list(merchantId), description) : [];
  const general = await referenceMatches((await list(null)).filter((r) => r.method !== 'merchant_exact'), description);
  return [...merchantRules, ...general];
}

/** A small seeded generator (mulberry32), so a failing case can be run again. */
function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  return { next, pick };
}

const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'kiosk', 'shop'];
const recase = (text: string, rnd: ReturnType<typeof random>) =>
  rnd.pick([text, text.toUpperCase(), text.replace(/^./, (c) => c.toUpperCase())]);
const PATTERNS = ['^alpha', 'gamma$', '\\bbeta\\b', 'del+ta', '(unclosed', 'a.*b', 'SHOP'];
const BOUNDS = [null, null, null, '5.00', '10.00', '10.01', '20.00'];
const AMOUNTS = ['4.99', '5.00', '10.00', '10.01', '15.00', '25.00'];

describe('Budget rules: one evaluator for the import, the counts and the conflicts', () => {
  const tenants: TestTenant[] = [];
  const matcher = new BudgetItemMatcher();

  beforeAll(async () => {
    await resetUserRegex({ matchTimeBudgetMs: 10_000 });
  });

  afterAll(async () => {
    await resetUserRegex();
    await Promise.all(tenants.map((t) => t.cleanup()));
  });

  /** A ledger of generated rules and transactions; what the reference makes of each transaction. */
  async function seedTenant(seed: number) {
    const rnd = random(seed);
    const t = await createTestTenant(`Budget rule evaluation ${seed}`);
    tenants.push(t);
    const one = async <T = { id: number }>(text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;
    const items: number[] = [];
    for (const name of ['One', 'Two', 'Three', 'Four', 'Archived']) {
      items.push((await one(`INSERT INTO budget_items (name, expense_type) VALUES ($1, 'Expense') RETURNING id`, [`${name} ${seed}`])).id);
    }
    await t.pool.query(`UPDATE budget_items SET status = 'archived' WHERE id = $1`, [items[4]]);
    const merchants: number[] = [];
    for (const name of ['Kiosk', 'Shop', 'Elsewhere']) merchants.push((await one(`INSERT INTO merchants (name) VALUES ($1) RETURNING id`, [`${name} ${seed}`])).id);
    const account = (await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Card', 'checking', 'cash', 'Asset') RETURNING id`)).id;

    for (let i = 0; i < 45; i++) {
      const method = rnd.pick(['exact', 'contains', 'contains', 'starts_with', 'ends_with', 'merchant_exact', 'regex', 'regex', 'Contains']);
      const words = [rnd.pick(WORDS), ...(rnd.next() < 0.3 ? [rnd.pick(WORDS)] : [])].join(' ');
      const text = method === 'regex' ? rnd.pick(PATTERNS) : method === 'merchant_exact' && rnd.next() < 0.5 ? null : recase(words, rnd);
      let min = rnd.pick(BOUNDS);
      let max = rnd.pick(BOUNDS);
      if (min !== null && max !== null && Number(min) > Number(max)) [min, max] = [max, min];
      await t.pool.query(
        `INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, merchant_id, priority, amount_min, amount_max, is_active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [rnd.pick(items), method, text, rnd.next() < 0.4 ? rnd.pick(merchants) : null, rnd.pick([null, 1, 5, 5, 10, 100]), min, max, rnd.next() < 0.85]
      );
    }

    const cases: Array<{ merchant: number | null; subject: string; size: number }> = [];
    for (let i = 0; i < 120; i++) {
      const description = Array.from({ length: 1 + Math.floor(rnd.next() * 3) }, () => recase(rnd.pick(WORDS), rnd)).join(' ');
      const imported = rnd.next() < 0.3 ? `POS ${description.toUpperCase()}` : null;
      const amount = rnd.pick(AMOUNTS);
      const importAmount = rnd.next() < 0.2 ? rnd.pick(AMOUNTS) : null;
      const merchant = rnd.next() < 0.5 ? rnd.pick(merchants) : null;
      const sign = rnd.next() < 0.8 ? '-' : '';
      await t.pool.query(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, import_description, import_amount, merchant_id)
         VALUES ($1, $2, app_today() - $3::int, $4, $5, $6, $7, $8)`,
        [account, `${sign}${amount}`, 1 + Math.floor(rnd.next() * 60), sign ? 'expense' : 'income', description, imported, importAmount && `${sign}${importAmount}`, merchant]
      );
      cases.push({ merchant, subject: imported ?? description, size: Number(importAmount ?? amount) });
    }
    return { t, cases };
  }

  for (const seed of [11, 29, 47]) {
    it(`files every generated transaction alike in all three (seed ${seed})`, async () => {
      const { t, cases } = await seedTenant(seed);

      // The import: the matcher's rule step gives the reference's first rule.
      const expectedWins = new Map<number, number>();
      const expectedPairs = new Map<string, number>();
      let expectedMatched = 0;
      await withTenant(t.tenantId, async () => {
        for (const c of cases) {
          const taken = await referenceRuleStep(c.merchant, c.subject, c.size);
          const winner = taken[0];
          const match = await matcher.findBudgetItemMatch(c.merchant, c.subject, c.size);
          expect([c, match.method === 'merchant-rule' || match.method === 'description-rule' ? match.ruleId : undefined]).toEqual([c, winner?.id]);
          if (!winner) continue;
          expect(match.budgetItemId).toBe(winner.budget_item_id);
          expectedMatched++;
          expectedWins.set(winner.id, (expectedWins.get(winner.id) ?? 0) + 1);
          for (const loser of taken.slice(1)) {
            if (loser.budget_item_id === winner.budget_item_id) continue;
            const key = `${winner.id}:${loser.id}`;
            expectedPairs.set(key, (expectedPairs.get(key) ?? 0) + 1);
          }
        }
      });

      const ids = new Map((await t.pool.query<{ id: number; uuid: string }>('SELECT id, uuid FROM budget_item_matching_rules')).rows.map((r) => [r.uuid, r.id]));

      // The counts: each rule's wins, and how many transactions a rule files.
      const counts = await new BudgetItemRuleMatchCounts().counts(t.tenantId, {}, { regexBudgetMs: 20_000, cpuBudgetMs: 20_000 });
      expect(counts.transactions).toBe(cases.length);
      expect(counts.matched).toBe(expectedMatched);
      for (const row of counts.rules) {
        if (row.wins === null) continue;
        expect([row.uuid, row.wins]).toEqual([row.uuid, expectedWins.get(ids.get(row.uuid) as number) ?? 0]);
      }
      // Every rule that filed one is counted (only the invalid pattern's rules aren't).
      for (const [id] of expectedWins) {
        expect(counts.rules.find((row) => ids.get(row.uuid) === id)?.wins).not.toBeNull();
      }

      // The conflicts: each pair the transactions make, with how many.
      const conflicts = await withTenant(t.tenantId, () => findRuleConflicts({ regexBudgetMs: 20_000 }));
      expect(conflicts.unchecked).toBe(0);
      expect(conflicts.conflicts_limited).toBe(false);
      const found = new Map(
        conflicts.conflicts
          .filter((pair) => pair.transaction_count > 0)
          .map((pair) => [`${ids.get(pair.winner_uuid)}:${ids.get(pair.loser_uuid)}`, pair.transaction_count])
      );
      expect(found).toEqual(expectedPairs);
    }, 60_000);
  }

  it('runs only the first regex rules of a list up to the cap, in all three', async () => {
    const t = await createTestTenant('Budget rule evaluation, past the regex cap');
    tenants.push(t);
    const one = async <T = { id: number }>(text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;
    const [first, past, text] = [
      (await one(`INSERT INTO budget_items (name, expense_type) VALUES ('First', 'Expense') RETURNING id`)).id,
      (await one(`INSERT INTO budget_items (name, expense_type) VALUES ('Past the cap', 'Expense') RETURNING id`)).id,
      (await one(`INSERT INTO budget_items (name, expense_type) VALUES ('Text', 'Expense') RETURNING id`)).id,
    ];
    const account = (await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Card', 'checking', 'cash', 'Asset') RETURNING id`)).id;
    // A ledger with more than the cap, saved before it: 100 that match nothing, then one that would.
    await t.pool.query(
      `INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, priority)
       SELECT $1, 'regex', 'nothing' || g, 1 FROM generate_series(1, 100) g`,
      [first]
    );
    const pastRule = await one(`INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, priority) VALUES ($1, 'regex', 'capword', 1) RETURNING id`, [past]);
    const textRule = await one(`INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, priority) VALUES ($1, 'contains', 'capword', 50) RETURNING id`, [text]);
    await t.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -3.00, app_today() - 1, 'expense', 'CAPWORD 1')`,
      [account]
    );

    const reference = await withTenant(t.tenantId, () => referenceRuleStep(null, 'CAPWORD 1', 3));
    expect(reference.map((r) => r.id)).toEqual([textRule.id]);
    const match = await withTenant(t.tenantId, () => matcher.findBudgetItemMatch(null, 'CAPWORD 1', 3));
    expect(match.ruleId).toBe(textRule.id);
    const counts = await new BudgetItemRuleMatchCounts().counts(t.tenantId, {}, { regexBudgetMs: 20_000, cpuBudgetMs: 20_000 });
    expect(counts.matched).toBe(1);
    const conflicts = await withTenant(t.tenantId, () => findRuleConflicts({ regexBudgetMs: 20_000 }));
    expect(conflicts.conflicts.filter((pair) => pair.transaction_count > 0)).toEqual([]);
    expect(pastRule.id).toBeGreaterThan(0);
  }, 60_000);

  it('counts the regex rule a list runs past the first 100 of the ledger, where the amount leaves the others out', async () => {
    const t = await createTestTenant('Budget rule evaluation, the cap after the amount');
    tenants.push(t);
    const one = async <T = { id: number; uuid: string }>(text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;
    const [small, cap, text] = [
      (await one(`INSERT INTO budget_items (name, expense_type) VALUES ('Small', 'Expense') RETURNING id, uuid`)).id,
      (await one(`INSERT INTO budget_items (name, expense_type) VALUES ('Cap', 'Expense') RETURNING id, uuid`)).id,
      (await one(`INSERT INTO budget_items (name, expense_type) VALUES ('Text', 'Expense') RETURNING id, uuid`)).id,
    ];
    const account = (await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Card', 'checking', 'cash', 'Asset') RETURNING id`)).id;
    // 100 regex rules first in the order, for amounts up to 1.00 only: a 3.00 transaction's list
    // runs the 101st, as the import does.
    await t.pool.query(
      `INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, priority, amount_max)
       SELECT $1, 'regex', 'nothing' || g, 1, 1.00 FROM generate_series(1, 100) g`,
      [small]
    );
    const capRule = await one(`INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, priority) VALUES ($1, 'regex', 'capword', 50) RETURNING id, uuid`, [cap]);
    const textRule = await one(`INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, priority) VALUES ($1, 'contains', 'capword', 60) RETURNING id, uuid`, [text]);
    await t.pool.query(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -3.00, app_today() - 1, 'expense', 'CAPWORD 1')`,
      [account]
    );

    const reference = await withTenant(t.tenantId, () => referenceRuleStep(null, 'CAPWORD 1', 3));
    expect(reference.map((r) => r.id)).toEqual([capRule.id, textRule.id]);
    expect((await withTenant(t.tenantId, () => matcher.findBudgetItemMatch(null, 'CAPWORD 1', 3))).ruleId).toBe(capRule.id);
    const counts = await new BudgetItemRuleMatchCounts().counts(t.tenantId, {}, { regexBudgetMs: 20_000, cpuBudgetMs: 20_000 });
    const byUuid = new Map(counts.rules.map((row) => [row.uuid, row]));
    expect(counts.matched).toBe(1);
    expect(byUuid.get(capRule.uuid)).toMatchObject({ matches: 1, wins: 1, skipped: null });
    expect(byUuid.get(textRule.uuid)).toMatchObject({ matches: 1, wins: 0 });
    const conflicts = await withTenant(t.tenantId, () => findRuleConflicts({ regexBudgetMs: 20_000 }));
    expect(conflicts.conflicts.filter((pair) => pair.transaction_count > 0)).toEqual([
      expect.objectContaining({ winner_uuid: capRule.uuid, loser_uuid: textRule.uuid, transaction_count: 1 }),
    ]);
  }, 60_000);
});
