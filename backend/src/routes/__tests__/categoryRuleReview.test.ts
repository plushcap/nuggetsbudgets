import { tagRuleAssignCategoryResponseSchema, tagRuleCategoryReviewSchema, TAG_RULE_REVIEW_LIMIT } from '@nuggets/shared';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { startRouteHarness, type RouteHarness } from './routeHarness.js';

/**
 * A category rule's matches in other categories, through the real app: GET
 * /api/tag-rules/:uuid/category-review lists the ones the rule leaves where they are (a person's
 * choice, a one-way rule's, an earlier rule's), and POST /api/tag-rules/:uuid/assign-category puts
 * the ones named in its category as the person's choice, each only while the rule still matches it.
 *
 * Ledger A: Spending › Groceries, Fun and Household. The rules, in order: "Bulk is household"
 * (two-way, BULK), "Once is fun" (one-way, ONCE), "Groceries" (two-way, GROCER).
 */

const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

type Ref = { id: number; uuid: string };
const contains = (text: string) => ({ field: 'group', conditions: [{ field: 'description', method: 'contains', text }] });

describeDb('category rule review and assign', () => {
  let h: RouteHarness;
  let a: TestTenant;
  let b: TestTenant;
  let session: string;
  let sessionB: string;
  const cats = {} as Record<'spending' | 'groceries' | 'fun' | 'household', { uuid: string; id: number }>;
  const tx = {} as Record<'byRule' | 'byHand' | 'earlier' | 'oneWay' | 'kept' | 'other' | 'split', Ref>;
  let groceriesRule: string;

  const one = async <T>(t: TestTenant, text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;
  const review = (uuid: string, sess = session) => h.call(sess, 'get', `/api/tag-rules/${uuid}/category-review`);
  const assign = (uuid: string, uuids: string[], sess = session) => h.call(sess, 'post', `/api/tag-rules/${uuid}/assign-category`, { uuids });
  const categoryRow = (transactionId: number) =>
    one<{ category_id: number; type: string; tag_rule_id: number | null; user_id: number | null } | undefined>(
      a,
      'SELECT category_id, type, tag_rule_id, user_id FROM transaction_categories WHERE transaction_id = $1',
      [transactionId]
    );

  async function addCategory(name: string, parent?: string) {
    const res = await h.call(session, 'post', '/api/categories', { name, icon: 'Tag', ...(parent ? { parent_uuid: parent } : { designation: 'expense' }) });
    expect(res.status, res.text).toBe(201);
    return { uuid: res.body.uuid as string, id: res.body.id as number };
  }

  async function addRule(name: string, fields: Record<string, unknown>) {
    const res = await h.call(session, 'post', '/api/tag-rules', { name, ...fields });
    expect(res.status, res.text).toBe(201);
    return res.body.uuid as string;
  }

  beforeAll(async () => {
    h = await startRouteHarness('Category rule review');
    a = await createTestTenant('Category rule review A');
    b = await createTestTenant('Category rule review B');
    session = await h.signIn(a.userId, a.tenantId);
    sessionB = await h.signIn(b.userId, b.tenantId);

    cats.spending = await addCategory('Spending');
    cats.groceries = await addCategory('Groceries', cats.spending.uuid);
    cats.fun = await addCategory('Fun', cats.spending.uuid);
    cats.household = await addCategory('Household', cats.spending.uuid);

    // The transactions first, while no rule is on (nothing is queued for a settle).
    const account = await one<{ id: number }>(a, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`);
    const spend = (description: string, amount: number, day: string) =>
      one<Ref>(a, `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, $2, $3, 'expense', $4) RETURNING id, uuid`, [
        account.id,
        amount,
        day,
        description,
      ]);
    tx.byRule = await spend('GROCER ONE', -10, '2026-10-01');
    tx.byHand = await spend('GROCER TWO', -20, '2026-10-02');
    tx.earlier = await spend('GROCER BULK', -30, '2026-10-03');
    tx.oneWay = await spend('GROCER ONCE', -40, '2026-10-04');
    tx.kept = await spend('GROCER KEPT', -50, '2026-10-05');
    tx.other = await spend('HARDWARE', -60, '2026-10-06');
    // A split transaction: never a match (its splits are counted, and have no description here).
    tx.split = await one<Ref>(
      a,
      `WITH parent AS (
         INSERT INTO transactions (account_id, amount, transaction_date, type, description, is_split_parent)
         VALUES ($1, -70, '2026-10-07', 'expense', 'GROCER SPLIT', true) RETURNING id, uuid
       ), splits AS (
         INSERT INTO transactions (account_id, amount, transaction_date, type, parent_transaction_id)
         SELECT $1, v.amount, '2026-10-07', 'expense', parent.id FROM parent, (VALUES (-30::numeric), (-40::numeric)) AS v(amount)
       )
       SELECT id, uuid FROM parent`,
      [account.id]
    );

    await addRule('Bulk is household', { category_uuid: cats.household.uuid, conditions: contains('bulk') });
    await addRule('Once is fun', { category_uuid: cats.fun.uuid, mode: 'one_way', conditions: contains('once') });
    groceriesRule = await addRule('Groceries', { category_uuid: cats.groceries.uuid, conditions: contains('grocer') });
    for (const [t, category] of [
      [tx.byHand, cats.fun],
      [tx.kept, cats.groceries],
    ] as const) {
      const res = await h.call(session, 'put', `/api/transactions/${t.uuid}/category`, { category_uuid: category.uuid });
      expect(res.status, res.text).toBe(200);
    }
  });

  afterAll(async () => {
    await a?.cleanup();
    await b?.cleanup();
    await h?.close();
  });

  it('counts the matches in its category, and lists the others, latest first, with where their category comes from', async () => {
    const res = await review(groceriesRule);
    expect(res.status, res.text).toBe(200);
    const answer = tagRuleCategoryReviewSchema.parse(res.body);
    // The split transaction isn't a match; HARDWARE isn't either.
    expect(answer).toMatchObject({ category: { uuid: cats.groceries.uuid, path: 'Spending › Groceries' }, matches: 5, in_category: 2, elsewhere: 3 });
    expect(answer.transactions.map((t) => [t.uuid, t.category_uuid, t.category_source, t.category_rule_name])).toEqual([
      [tx.oneWay.uuid, cats.fun.uuid, 'manual', 'Once is fun'],
      [tx.earlier.uuid, cats.household.uuid, 'rule', 'Bulk is household'],
      [tx.byHand.uuid, cats.fun.uuid, 'manual', null],
    ]);
    expect(answer.transactions[0]).toMatchObject({ transaction_date: '2026-10-04', description: 'GROCER ONCE', amount: '-40.00', account_name: 'Checking', category_name: 'Spending › Fun' });
  });

  it('refuses a rule of another ledger, a tag rule, and a body it can’t take', async () => {
    expect((await review(groceriesRule, sessionB)).status).toBe(404);
    expect((await assign(groceriesRule, [tx.byHand.uuid], sessionB)).status).toBe(404);
    expect(await categoryRow(tx.byHand.id)).toMatchObject({ category_id: cats.fun.id });

    const tag = await one<Ref>(a, `INSERT INTO tags (name) VALUES ('Groceries tag') RETURNING id, uuid`);
    const tagRule = await addRule('A tag rule', { tag_uuid: tag.uuid, conditions: contains('grocer') });
    for (const res of [await review(tagRule), await assign(tagRule, [tx.byHand.uuid])]) {
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('TAG_RULE_NOT_CATEGORY_RULE');
    }
    expect((await h.call(session, 'delete', `/api/tag-rules/${tagRule}`)).status).toBe(200);

    expect((await assign(groceriesRule, [])).status).toBe(400);
    expect((await assign(groceriesRule, [tx.byHand.uuid, tx.byHand.uuid.toUpperCase()])).status).toBe(400);
    const tooMany = Array.from({ length: TAG_RULE_REVIEW_LIMIT + 1 }, (_, i) => `00000000-0000-7000-8000-${String(i).padStart(12, '0')}`);
    expect((await assign(groceriesRule, tooMany)).status).toBe(400);
    expect((await review('00000000-0000-7000-8000-000000000000')).status).toBe(404);
  });

  it('puts the matches named in its category as the person’s choice, and leaves the rest', async () => {
    const res = await assign(groceriesRule, [tx.byHand.uuid, tx.earlier.uuid, tx.oneWay.uuid, tx.byRule.uuid, tx.other.uuid, tx.split.uuid]);
    expect(res.status, res.text).toBe(200);
    // In it already (by the rule), not a match, a split transaction: left.
    expect(tagRuleAssignCategoryResponseSchema.parse(res.body)).toEqual({ assigned: 3, skipped: 3 });
    for (const t of [tx.byHand, tx.earlier, tx.oneWay]) {
      expect(await categoryRow(t.id)).toEqual({ category_id: cats.groceries.id, type: 'manual', tag_rule_id: null, user_id: a.userId });
    }
    expect(await categoryRow(tx.byRule.id)).toMatchObject({ category_id: cats.groceries.id, type: 'auto' });
    expect(await categoryRow(tx.other.id)).toBeUndefined();
    expect(await categoryRow(tx.split.id)).toBeUndefined();

    const after = tagRuleCategoryReviewSchema.parse((await review(groceriesRule)).body);
    expect(after).toMatchObject({ matches: 5, in_category: 5, elsewhere: 0, transactions: [] });

    // Chosen by hand, they stay when the rule stops matching them; the rule's own goes.
    const put = await h.call(session, 'put', `/api/tag-rules/${groceriesRule}`, {
      name: 'Groceries',
      category_uuid: cats.groceries.uuid,
      conditions: contains('grocer one'),
    });
    expect(put.status, put.text).toBe(200);
    expect(await categoryRow(tx.byHand.id)).toMatchObject({ category_id: cats.groceries.id, type: 'manual' });
    expect(await categoryRow(tx.byRule.id)).toMatchObject({ type: 'auto' });
    expect((await assign(groceriesRule, [tx.kept.uuid])).body).toEqual({ assigned: 0, skipped: 1 });
  });

  it('reviews a rule that is off, but not one that names something deleted', async () => {
    const off = await addRule('Hardware, off', { category_uuid: cats.household.uuid, is_active: false, conditions: contains('hardware') });
    const answer = tagRuleCategoryReviewSchema.parse((await review(off)).body);
    expect(answer).toMatchObject({ matches: 1, in_category: 0, elsewhere: 1 });
    expect(answer.transactions[0]).toMatchObject({ uuid: tx.other.uuid, category_uuid: null, category_source: null });
    expect((await assign(off, [tx.other.uuid])).body).toEqual({ assigned: 1, skipped: 0 });
    expect(await categoryRow(tx.other.id)).toMatchObject({ category_id: cats.household.id, type: 'manual' });

    await a.pool.query(`UPDATE tag_rules SET problem = 'merchant_deleted' WHERE uuid = $1`, [off]);
    for (const res of [await review(off), await assign(off, [tx.other.uuid])]) {
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('TAG_RULE_HAS_PROBLEM');
    }
  });
});
