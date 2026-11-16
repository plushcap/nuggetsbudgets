import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { Express } from 'express';
import { createBudgetRoutes } from '../budgets.js';
import { rejectMalformedIds } from '../../middleware/routeParams.js';
import { requestScope } from '../../middleware/requestScope.js';
import { withTenant } from '../../db/withTenant.js';
import { BudgetItemMatcher } from '../../services/BudgetItemMatcher.js';
import { ruleOrderPriorities as prioritiesFor } from '@nuggets/shared';
import { BudgetItemRuleMatchCounts, MATCH_WINDOW_DAYS } from '../../services/budgetItems/BudgetItemRuleMatchCounts.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A budget item's rules put in a new order (PUT /api/budgets/items/:uuid/matching-rule-order),
 * and how many recent transactions the rules match (GET /api/budgets/item-matching-rules/match-counts).
 */
describe('Budget item rules: order and match counts', () => {
  let a: TestTenant;
  let b: TestTenant;
  let c: TestTenant;
  let app: Express;
  let countsApp: Express;
  type Ref = { id: number; uuid: string };

  const one = async <T = Ref>(t: TestTenant, text: string, params: unknown[] = []) => (await t.pool.query(text, params)).rows[0] as T;
  const item = (t: TestTenant, name: string) => one(t, `INSERT INTO budget_items (name, expense_type, type) VALUES ($1, 'Expense', 'Monthly') RETURNING id, uuid`, [name]);
  /** A rule written as stored (a hostile regex included, as one saved before the checks would be). */
  const rule = (t: TestTenant, fields: { item: number; method: string; text?: string | null; merchant?: number | null; priority?: number | null; min?: string | null; max?: string | null; active?: boolean }) =>
    one(
      t,
      `INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text, merchant_id, priority, amount_min, amount_max, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, uuid`,
      [fields.item, fields.method, fields.text ?? null, fields.merchant ?? null, fields.priority === undefined ? 100 : fields.priority, fields.min ?? null, fields.max ?? null, fields.active ?? true],
    );
  const rulesOf = async (t: TestTenant, itemId: number) =>
    (await t.pool.query<{ uuid: string; priority: number | null; updated_at: Date }>(
      `SELECT uuid, priority, updated_at FROM budget_item_matching_rules WHERE budget_item_id = $1 ORDER BY priority ASC NULLS LAST, created_at, id`,
      [itemId],
    )).rows;
  const reorder = (itemUuid: string, ruleUuids: unknown) => request(app).put(`/api/budgets/items/${itemUuid}/matching-rule-order`).send({ rule_uuids: ruleUuids });

  beforeAll(async () => {
    a = await createTestTenant('Rule order and counts');
    b = await createTestTenant('Rule order and counts, the other ledger');
    app = express();
    app.use(express.json());
    app.use(requestScope);
    app.use(a.context());
    app.use('/api/budgets', rejectMalformedIds(createBudgetRoutes()));
  });

  afterAll(async () => {
    await Promise.all([a?.cleanup(), b?.cleanup(), c?.cleanup()]);
  });

  describe('ruleOrderPriorities', () => {
    it('hands out the priorities held, rising strictly', () => {
      expect(prioritiesFor([10, 50, 100])).toEqual([10, 50, 100]);
      expect(prioritiesFor([100, 100, 100])).toEqual([100, 101, 102]);
      expect(prioritiesFor([5, 5, 6, 20])).toEqual([5, 6, 7, 20]);
      expect(prioritiesFor([100, null, null])).toEqual([100, 101, 102]);
      expect(prioritiesFor([null, null])).toEqual([100, 101]);
    });

    it('skips a 0 a bump would make, and keeps within the integer column at both ends', () => {
      expect(prioritiesFor([-1, -1, 5])).toEqual([-1, 1, 5]);
      expect(prioritiesFor([0, 0])).toEqual([0, 1]);
      expect(prioritiesFor([2_147_483_647, 2_147_483_647])).toEqual([2_147_483_646, 2_147_483_647]);
      expect(prioritiesFor([-2_147_483_648, -2_147_483_648, 2_147_483_647, 2_147_483_647])).toEqual([
        -2_147_483_648, -2_147_483_647, 2_147_483_646, 2_147_483_647,
      ]);
    });

    it('moves a tied rule within the room between the other items’ priorities, not past one', () => {
      // Another item's rule at 101: the item's three at 100 stay ahead of it.
      expect(prioritiesFor([100, 100, 100], [101])).toEqual([98, 99, 100]);
      // Room on both sides: as near the held numbers as fits.
      expect(prioritiesFor([100, 100, 100], [90, 200])).toEqual([100, 101, 102]);
      expect(prioritiesFor([10, 10, 50], [11, 40])).toEqual([9, 10, 50]);
      // A rule without a priority comes after every other item's numbered rule.
      expect(prioritiesFor([100, null], [500])).toEqual([100, 501]);
      // No room at all: it crosses, rather than fail.
      expect(prioritiesFor([100, 100], [99, 101])).toEqual([100, 101]);
      // Only the run with no room crosses; the run with room keeps within it.
      expect(prioritiesFor([100, 100, 200, 200, 200], [99, 101, 201, 202])).toEqual([100, 101, 198, 199, 200]);
      // Never a 0 a move made: down past it instead.
      expect(prioritiesFor([-1, -1], [1])).toEqual([-2, -1]);
    });
  });

  describe('reorder', () => {
    let home: Ref;
    let garden: Ref;
    let theirs: Ref;
    let r1: Ref, r2: Ref, r3: Ref, gardenRule: Ref, theirRule: Ref;

    beforeAll(async () => {
      home = await item(a, 'Home');
      garden = await item(a, 'Garden');
      theirs = await item(b, 'Theirs');
      r1 = await rule(a, { item: home.id, method: 'contains', text: 'hardware' });
      r2 = await rule(a, { item: home.id, method: 'contains', text: 'lumber' });
      r3 = await rule(a, { item: home.id, method: 'contains', text: 'paint', active: false });
      gardenRule = await rule(a, { item: garden.id, method: 'contains', text: 'hardware', priority: 100 });
      theirRule = await rule(b, { item: theirs.id, method: 'contains', text: 'hardware' });
    });

    it('gives the rules the order sent, paused ones included, and touches no other rule', async () => {
      const gardenBefore = await rulesOf(a, garden.id);
      const theirsBefore = await rulesOf(b, theirs.id);
      const res = await reorder(home.uuid, [r3.uuid, r1.uuid, r2.uuid]).expect(200);
      expect(res.body.map((r: { uuid: string }) => r.uuid).sort()).toEqual([r1.uuid, r2.uuid, r3.uuid].sort());
      expect((await rulesOf(a, home.id)).map((r) => [r.uuid, r.priority])).toEqual([
        [r3.uuid, 100],
        [r1.uuid, 101],
        [r2.uuid, 102],
      ]);
      expect(await rulesOf(a, garden.id)).toEqual(gardenBefore);
      expect(await rulesOf(b, theirs.id)).toEqual(theirsBefore);
    });

    it('keeps the priorities the item holds among the other items’ rules', async () => {
      const kitchen = await item(a, 'Kitchen');
      const k1 = await rule(a, { item: kitchen.id, method: 'contains', text: 'a', priority: 10 });
      const k2 = await rule(a, { item: kitchen.id, method: 'contains', text: 'b', priority: 50 });
      const k3 = await rule(a, { item: kitchen.id, method: 'contains', text: 'c', priority: 200 });
      await reorder(kitchen.uuid, [k3.uuid, k1.uuid, k2.uuid]).expect(200);
      expect((await rulesOf(a, kitchen.id)).map((r) => [r.uuid, r.priority])).toEqual([
        [k3.uuid, 10],
        [k1.uuid, 50],
        [k2.uuid, 200],
      ]);
    });

    it('writes nothing for the order the rules already have', async () => {
      const before = await rulesOf(a, home.id);
      await reorder(home.uuid, before.map((r) => r.uuid)).expect(200);
      expect(await rulesOf(a, home.id)).toEqual(before);
    });

    it('refuses a list that is not exactly the item’s rules, and writes nothing', async () => {
      const before = await rulesOf(a, home.id);
      const partial = await reorder(home.uuid, [r1.uuid, r2.uuid]).expect(409);
      expect(partial.body).toMatchObject({ code: 'RULE_ORDER_STALE', missing: 1, unknown: 0 });
      const another = await reorder(home.uuid, [r1.uuid, r2.uuid, r3.uuid, gardenRule.uuid]).expect(409);
      expect(another.body).toMatchObject({ code: 'RULE_ORDER_STALE', unknown: 1 });
      const swapped = await reorder(home.uuid, [r1.uuid, r2.uuid, gardenRule.uuid]).expect(409);
      expect(swapped.body).toMatchObject({ code: 'RULE_ORDER_STALE', missing: 1, unknown: 1 });
      // Another ledger's rule is no rule at all here.
      await reorder(home.uuid, [r1.uuid, r2.uuid, theirRule.uuid]).expect(409);
      const twice = await reorder(home.uuid, [r1.uuid, r1.uuid, r2.uuid, r3.uuid]).expect(400);
      expect(twice.body).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Each rule may appear only once' });
      await reorder(home.uuid, []).expect(400);
      await reorder(home.uuid, ['not-a-uuid']).expect(400);
      expect(await rulesOf(a, home.id)).toEqual(before);
    });

    it('answers 404 for another ledger’s budget item, and leaves its rules as they were', async () => {
      const before = await rulesOf(b, theirs.id);
      const res = await reorder(theirs.uuid, [theirRule.uuid]).expect(404);
      expect(res.body).toMatchObject({ code: 'NOT_FOUND' });
      expect(await rulesOf(b, theirs.id)).toEqual(before);
    });

    it('keeps the item’s rules ahead of another item’s rule they were ahead of, so its matches stay its own', async () => {
      const desk = await item(a, 'Desk');
      const other = await item(a, 'Other desk');
      const d1 = await rule(a, { item: desk.id, method: 'contains', text: 'stapler' });
      const d2 = await rule(a, { item: desk.id, method: 'contains', text: 'binder' });
      const d3 = await rule(a, { item: desk.id, method: 'contains', text: 'gizmo' });
      await rule(a, { item: other.id, method: 'contains', text: 'gizmo', priority: 101 });
      const matcher = new BudgetItemMatcher();
      const itemFor = () => withTenant(a.tenantId, async () => (await matcher.findBudgetItemMatch(null, 'GIZMO DEPOT', 5)).budgetItemId);
      expect(await itemFor()).toBe(desk.id);
      await reorder(desk.uuid, [d2.uuid, d1.uuid, d3.uuid]).expect(200);
      expect((await rulesOf(a, desk.id)).map((r) => [r.uuid, r.priority])).toEqual([
        [d2.uuid, 98],
        [d1.uuid, 99],
        [d3.uuid, 100],
      ]);
      expect(await itemFor()).toBe(desk.id);
    });

    it('doesn’t wait for a bank sync holding the rules it matched', async () => {
      const sync = await a.pool.connect();
      try {
        await sync.query('BEGIN');
        // What the importer takes on the rules it matched, for the whole sync.
        await sync.query('SELECT id FROM budget_item_matching_rules WHERE budget_item_id = $1 FOR KEY SHARE', [home.id]);
        const started = Date.now();
        await reorder(home.uuid, [r2.uuid, r1.uuid, r3.uuid]).expect(200);
        expect(Date.now() - started).toBeLessThan(5000);
      } finally {
        await sync.query('ROLLBACK');
        sync.release();
      }
    });

    it('makes the matcher try the rules in the new order', async () => {
      const shop = await item(a, 'Shop');
      const shopRule = await rule(a, { item: shop.id, method: 'contains', text: 'ironmonger' });
      const shopRule2 = await rule(a, { item: shop.id, method: 'starts_with', text: 'ironmonger' });
      const matcher = new BudgetItemMatcher();
      const ruleFor = () => withTenant(a.tenantId, async () => (await matcher.findBudgetItemMatch(null, 'IRONMONGER NORTH', 12)).ruleId);
      expect(await ruleFor()).toBe(shopRule.id);
      await reorder(shop.uuid, [shopRule2.uuid, shopRule.uuid]).expect(200);
      expect(await ruleFor()).toBe(shopRule2.id);
      await reorder(shop.uuid, [shopRule.uuid, shopRule2.uuid]).expect(200);
      expect(await ruleFor()).toBe(shopRule.id);
    });
  });

  describe('match counts', () => {
    let tea: Ref;
    let bakery: Ref;
    let archived: Ref;
    let kiosk: Ref;
    let other: Ref;
    const r: Record<string, Ref> = {};
    /** The seeded transactions in the window, as the import read them: merchant, description, amount. */
    const inWindow: Array<{ merchant: number | null; subject: string; amount: number }> = [];

    const tx = async (
      t: TestTenant,
      account: number,
      fields: { daysAgo: number; amount: string; description: string | null; importDescription?: string | null; importAmount?: string | null; merchant?: number | null },
    ) =>
      one<{ id: number }>(
        t,
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description, import_description, import_amount, merchant_id)
         VALUES ($1, $2, app_today() - $3::int, 'expense', $4, $5, $6, $7) RETURNING id`,
        [account, fields.amount, fields.daysAgo, fields.description, fields.importDescription ?? null, fields.importAmount ?? null, fields.merchant ?? null],
      );

    beforeAll(async () => {
      // A ledger of its own: the reorder tests' rules would match these transactions too.
      c = await createTestTenant('Rule match counts');
      countsApp = express();
      countsApp.use(express.json());
      countsApp.use(requestScope);
      countsApp.use(c.context());
      countsApp.use('/api/budgets', rejectMalformedIds(createBudgetRoutes()));
      tea = await item(c, 'Tea');
      bakery = await item(c, 'Bakery');
      archived = await item(c, 'Old');
      await c.pool.query(`UPDATE budget_items SET status = 'archived' WHERE id = $1`, [archived.id]);
      kiosk = await one(c, `INSERT INTO merchants (name) VALUES ('Kiosk') RETURNING id, uuid`);
      other = await one(c, `INSERT INTO merchants (name) VALUES ('Elsewhere') RETURNING id, uuid`);
      const account = (await one<{ id: number }>(c, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Card', 'checking', 'cash', 'Asset') RETURNING id`)).id;

      // Tea: a contains rule, a word-boundary regex (Postgres reads \b otherwise), a merchant rule with a range.
      r.teaContains = await rule(c, { item: tea.id, method: 'contains', text: 'leaf', priority: 20 });
      r.teaRegex = await rule(c, { item: tea.id, method: 'regex', text: '\\boolong\\b', priority: 30 });
      r.teaKiosk = await rule(c, { item: tea.id, method: 'merchant_exact', merchant: kiosk.id, priority: 90, min: '1.00', max: '20.00' });
      r.teaPaused = await rule(c, { item: tea.id, method: 'contains', text: 'cup', active: false });
      // Bakery wins some of Tea's: an earlier priority, small amounts only.
      r.bakeryLeaf = await rule(c, { item: bakery.id, method: 'contains', text: 'leaf', priority: 10, max: '5.00' });
      // The Kiosk's rules, tried in their own order: this one before Tea's.
      r.bakeryKioskBun = await rule(c, { item: bakery.id, method: 'contains', text: 'bun', merchant: kiosk.id, priority: 5 });
      // An archived item's rule doesn't run.
      r.archivedOolong = await rule(c, { item: archived.id, method: 'contains', text: 'oolong', priority: 1 });
      // A pattern that backtracks for minutes in JavaScript, saved before the checks, and one that isn't a pattern.
      r.slow = await rule(c, { item: bakery.id, method: 'regex', text: '^(a+)+$', priority: 40 });
      r.invalid = await rule(c, { item: bakery.id, method: 'regex', text: '(unclosed', priority: 41 });
      // Paused regex rules: the named item's own is counted; another item's isn't run.
      r.bakeryPausedRegex = await rule(c, { item: bakery.id, method: 'regex', text: 'leaf', active: false });
      r.teaPausedRegex = await rule(c, { item: tea.id, method: 'regex', text: 'oolong', active: false });

      const seed = async (fields: Parameters<typeof tx>[2]) => {
        await tx(c, account, fields);
        if (fields.daysAgo >= 0 && fields.daysAgo < MATCH_WINDOW_DAYS) {
          inWindow.push({ merchant: fields.merchant ?? null, subject: fields.importDescription ?? fields.description ?? '', amount: Math.abs(Number(fields.importAmount ?? fields.amount)) });
        }
      };
      await seed({ daysAgo: 1, amount: '-3.00', description: 'Leaf shop', importDescription: 'LEAF SHOP 12' }); // bakery (≤ 5)
      await seed({ daysAgo: 2, amount: '-12.00', description: 'Leaf shop', importDescription: 'LEAF SHOP 12' }); // tea contains
      await seed({ daysAgo: 3, amount: '-8.00', description: 'Oolong house', importDescription: 'THE OOLONG HOUSE' }); // tea regex
      await seed({ daysAgo: 4, amount: '-8.00', description: 'oolongs', importDescription: 'OOLONGS' }); // \b: no match
      await seed({ daysAgo: 5, amount: '-6.00', description: 'Kiosk', merchant: kiosk.id }); // tea kiosk (1–20)
      await seed({ daysAgo: 6, amount: '-60.00', description: 'Kiosk', merchant: kiosk.id }); // out of range: none
      await seed({ daysAgo: 7, amount: '-2.00', description: 'Kiosk bun', merchant: kiosk.id }); // bakery's Kiosk rule, before tea's
      await seed({ daysAgo: 7, amount: '-3.00', description: 'Kiosk leaf', merchant: kiosk.id }); // a merchant's rule before bakery leaf
      await seed({ daysAgo: 8, amount: '-4.00', description: 'leaf', merchant: other.id }); // bakery leaf (general)
      await seed({ daysAgo: 9, amount: '-9.00', description: 'Manual leaf note' }); // tea contains, read from description
      await seed({ daysAgo: 10, amount: '-1.00', description: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!' }); // stalls the slow pattern
      await seed({ daysAgo: 11, amount: '-1.00', description: 'cup of tea' }); // only the paused rule
      // Matched on the amount the bank sent (a member since changed it): bakery (≤ 5).
      await seed({ daysAgo: 11, amount: '-30.00', importAmount: '-3.00', description: 'leaf, amount edited' });
      await seed({ daysAgo: MATCH_WINDOW_DAYS - 1, amount: '-11.00', description: 'leaf, the window’s first day' });
      // A split: its parent is counted, its part isn't (both written at once, so they add up at COMMIT).
      inWindow.push({ merchant: null, subject: 'Split leaf', amount: 20 });
      await c.pool.query(
        `WITH parent AS (
           INSERT INTO transactions (account_id, amount, transaction_date, type, description, is_split_parent)
           VALUES ($1, -20.00, app_today() - 12, 'expense', 'Split leaf', true) RETURNING id
         )
         INSERT INTO transactions (account_id, amount, transaction_date, type, description, parent_transaction_id)
         SELECT $1, -20.00, app_today() - 12, 'expense', 'leaf part', id FROM parent`,
        [account],
      );
      // Not counted: a day before the window, a future day, another ledger's.
      await seed({ daysAgo: MATCH_WINDOW_DAYS, amount: '-11.00', description: 'leaf, before the window' });
      await seed({ daysAgo: -3, amount: '-11.00', description: 'leaf, in three days' });
      const theirAccount = (await one<{ id: number }>(b, `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Theirs', 'checking', 'cash', 'Asset') RETURNING id`)).id;
      await tx(b, theirAccount, { daysAgo: 1, amount: '-12.00', description: 'leaf' });
    });

    const counts = async (itemUuid?: string) => {
      const res = await request(countsApp)
        .get('/api/budgets/item-matching-rules/match-counts')
        .query(itemUuid ? { budget_item_uuid: itemUuid } : {})
        .expect(200);
      return res.body as {
        transactions: number;
        matched: number;
        item_matched: number | null;
        incomplete: boolean;
        truncated: boolean;
        window: { start_date: string; end_date: string; days: number };
        rules: Array<{ uuid: string; matches: number | null; wins: number | null; skipped: string | null }>;
      };
    };
    const byUuid = (body: Awaited<ReturnType<typeof counts>>) => new Map(body.rules.map((x) => [x.uuid, x]));

    it('counts each rule, and the rules together as the matcher files each transaction', async () => {
      const body = await counts(tea.uuid);
      const rules = byUuid(body);
      expect(body.transactions).toBe(15);
      expect(body.truncated).toBe(false);
      expect(body.window.days).toBe(MATCH_WINDOW_DAYS);
      // Every rule, in the order an import tries them.
      expect(body.rules.map((x) => x.uuid)).toEqual(
        [r.archivedOolong, r.bakeryKioskBun, r.bakeryLeaf, r.teaContains, r.teaRegex, r.slow, r.invalid, r.teaKiosk, r.teaPaused, r.bakeryPausedRegex, r.teaPausedRegex].map(
          (x) => x.uuid,
        ),
      );
      // On its own, "leaf" matches every description with it in the window, both shops'.
      expect(rules.get(r.teaContains.uuid)).toEqual({ uuid: r.teaContains.uuid, matches: 8, wins: 4, skipped: null });
      expect(rules.get(r.teaRegex.uuid)).toEqual({ uuid: r.teaRegex.uuid, matches: 1, wins: 1, skipped: null });
      expect(rules.get(r.teaKiosk.uuid)).toEqual({ uuid: r.teaKiosk.uuid, matches: 3, wins: 2, skipped: null });
      expect(rules.get(r.teaPaused.uuid)).toEqual({ uuid: r.teaPaused.uuid, matches: 1, wins: null, skipped: null });
      expect(body.item_matched).toBe(7);
      expect(body.matched).toBe(11);
      expect(rules.get(r.teaPausedRegex.uuid)).toEqual({ uuid: r.teaPausedRegex.uuid, matches: 2, wins: null, skipped: null });
      expect(rules.get(r.bakeryPausedRegex.uuid)).toEqual({ uuid: r.bakeryPausedRegex.uuid, matches: null, wins: null, skipped: 'not_counted' });
    });

    it('doesn’t put a pattern too slow to count on the skip list an import reads', async () => {
      await counts(tea.uuid);
      const matcher = new BudgetItemMatcher();
      // The slow pattern timed out on one old description, but still runs on what an import brings.
      const match = await withTenant(c.tenantId, () => matcher.findBudgetItemMatch(null, 'aaa', 1));
      expect(match.ruleId).toBe(r.slow.id);
    });

    it('agrees with the matcher on every transaction of the window', async () => {
      const service = await counts();
      const matcher = new BudgetItemMatcher();
      const wins = new Map<number, number>();
      let matched = 0;
      await withTenant(c.tenantId, async () => {
        for (const row of inWindow) {
          const match = await matcher.findBudgetItemMatch(row.merchant, row.subject, row.amount);
          if (match.ruleId === undefined) continue;
          matched++;
          wins.set(match.ruleId, (wins.get(match.ruleId) ?? 0) + 1);
        }
      });
      expect(service.matched).toBe(matched);
      const ids = new Map(Object.values(r).map((x) => [x.uuid, x.id]));
      for (const row of service.rules) {
        if (row.wins === null) continue;
        expect([row.uuid, row.wins]).toEqual([row.uuid, wins.get(ids.get(row.uuid) as number) ?? 0]);
      }
    });

    it('says which regex rules it could not count, rather than fail', async () => {
      const body = await counts();
      const rules = byUuid(body);
      expect(rules.get(r.slow.uuid)).toMatchObject({ matches: null, wins: null, skipped: 'too_slow' });
      expect(rules.get(r.invalid.uuid)).toMatchObject({ matches: null, wins: null, skipped: 'invalid_pattern' });
      expect(body.incomplete).toBe(true);
      // The archived item's rule is counted on its own, and files nothing.
      expect(rules.get(r.archivedOolong.uuid)).toMatchObject({ matches: 2, wins: null });
      // The other rules are counted all the same.
      expect(rules.get(r.bakeryLeaf.uuid)).toMatchObject({ matches: 4, wins: 3, skipped: null });
      expect(rules.get(r.bakeryKioskBun.uuid)).toMatchObject({ matches: 1, wins: 1, skipped: null });
    });

    it('counts no regex rule past a spent time budget, and answers', async () => {
      const service = new BudgetItemRuleMatchCounts();
      const body = await service.counts(c.tenantId, { budgetItemUuid: tea.uuid }, { regexBudgetMs: 0 });
      const regexRow = body.rules.find((x) => x.uuid === r.teaRegex.uuid);
      expect(regexRow).toMatchObject({ matches: null, wins: null, skipped: 'too_slow' });
      expect(body.incomplete).toBe(true);
    });

    it('stops counting at its time budget and says so, rather than hold the thread', async () => {
      const service = new BudgetItemRuleMatchCounts();
      const body = await service.counts(c.tenantId, { budgetItemUuid: tea.uuid }, { cpuBudgetMs: 0, regexBudgetMs: 0 });
      expect(body.transactions).toBe(0);
      expect(body.truncated).toBe(true);
      expect(body.incomplete).toBe(true);
      expect(body.rules.every((x) => x.skipped === 'not_counted')).toBe(true);
    });

    it('answers 404 for an unknown or another ledger’s budget item, and 400 for a malformed one', async () => {
      const theirs = await item(b, 'Their tea');
      await request(countsApp).get('/api/budgets/item-matching-rules/match-counts').query({ budget_item_uuid: theirs.uuid }).expect(404);
      await request(countsApp).get('/api/budgets/item-matching-rules/match-counts').query({ budget_item_uuid: 'tea' }).expect(400);
    });
  });
});
