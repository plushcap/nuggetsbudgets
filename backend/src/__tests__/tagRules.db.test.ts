import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'kysely';
import { tagRuleWriteSchema, type TagRuleWriteInput } from '@nuggets/shared';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { getDb, withTenant } from '../db/withTenant.js';
import { TagRuleService } from '../services/tagRules/TagRuleService.js';
import { TaggingService } from '../services/tags/TaggingService.js';
import { MerchantService } from '../services/merchants/MerchantService.js';
import { addTagsToTransactions, addTransactionTag, removeTransactionTag } from '../services/transactions/tags.js';

/**
 * Tag rules end to end, under RLS: what the rules give and take as transactions and budget
 * items are written (settled before COMMIT, whatever wrote them), report roots, hand tags,
 * exclusions, one-way rules, and what a deleted or merged row does to the rules naming it.
 */
describe('tag rules', () => {
  let tenant: TestTenant;
  const rules = new TagRuleService();
  const taggings = new TaggingService();
  let accountId: number;
  let otherAccountId: number;

  const inTenant = <T>(fn: () => Promise<T>) => withTenant(tenant.tenantId, fn);
  const q = (text: string, params: unknown[] = []) => tenant.pool.query(text, params);
  const one = async (text: string, params: unknown[] = []) => (await q(text, params)).rows[0] as { id: number; uuid: string };
  const tag = (name: string, parent: number | null = null) => one(`INSERT INTO tags (name, parent_id) VALUES ($1, $2) RETURNING id, uuid`, [name, parent]);
  const merchant = (name: string) => one(`INSERT INTO merchants (name) VALUES ($1) RETURNING id, uuid`, [name]);
  const category = (name: string, parent: number | null = null) => one(`INSERT INTO categories (name, parent_id) VALUES ($1, $2) RETURNING id, uuid`, [name, parent]);
  const item = (name: string, categoryId: number | null = null) =>
    one(`INSERT INTO budget_items (name, expense_type, type, category_id) VALUES ($1, 'Expense', 'Monthly', $2) RETURNING id, uuid`, [name, categoryId]);

  /** A transaction written inside the ledger's transaction, as the app writes one. */
  const transaction = (fields: { merchant?: number | null; item?: number | null; amount?: number; description?: string; account?: number }) =>
    inTenant(async () => {
      const row = await sql<{ id: number; uuid: string }>`
        INSERT INTO transactions (account_id, type, amount, transaction_date, description, merchant_id, budget_item_id)
        VALUES (${fields.account ?? accountId}, ${(fields.amount ?? -10) > 0 ? 'income' : 'expense'}, ${fields.amount ?? -10}, app_today(),
                ${fields.description ?? 'A purchase'}, ${fields.merchant ?? null}, ${fields.item ?? null})
        RETURNING id, uuid`.execute(getDb());
      return row.rows[0] as { id: number; uuid: string };
    });

  const update = (id: number, set: string, params: unknown[] = []) =>
    inTenant(() => sql.raw(`UPDATE transactions SET ${set.replace(/\$(\d)/g, (_, n) => `'${String(params[Number(n) - 1])}'`)} WHERE id = ${id}`).execute(getDb()));

  /** A thing's tags as `name:type`, by name. */
  const tagsOf = async (id: number, type: 'transaction' | 'budget_item' = 'transaction') =>
    (
      await q(
        `SELECT t.name || ':' || g.type AS tag FROM taggings g JOIN tags t ON t.id = g.tag_id
          WHERE g.taggable_type = $1 AND g.taggable_id = $2 ORDER BY t.name`,
        [type, id]
      )
    ).rows.map((row) => row.tag as string);

  const rule = (input: Record<string, unknown>): TagRuleWriteInput => tagRuleWriteSchema.parse(input);
  const create = (input: Record<string, unknown>) => inTenant(() => rules.create(rule(input), tenant.userId));

  beforeAll(async () => {
    tenant = await createTestTenant('Tag rules');
    accountId = (await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`)).id;
    otherAccountId = (await one(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Card', 'checking', 'cash', 'Asset') RETURNING id, uuid`)).id;
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('notes nothing for the rules in a ledger with no rule on', async () => {
    await transaction({});
    const queued = await q(`SELECT count(*)::int AS n FROM tag_rule_queue`);
    expect(queued.rows[0].n).toBe(0);
  });

  it('a two-way rule tags what matches as it is written, and takes the tag off when it stops matching', async () => {
    const coffee = await tag('Coffee');
    const cafe = await merchant('Corner cafe');
    const elsewhere = await merchant('Elsewhere');
    const before = await transaction({ merchant: cafe.id });
    const created = await create({
      name: 'Cafe',
      tag_uuid: coffee.uuid,
      conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [cafe.uuid] }] },
    });
    expect(created.tagged.transactions).toBe(1);
    expect(await tagsOf(before.id)).toEqual(['Coffee:auto']);

    const after = await transaction({ merchant: cafe.id });
    expect(await tagsOf(after.id)).toEqual(['Coffee:auto']);
    await update(after.id, 'merchant_id = $1', [elsewhere.id]);
    expect(await tagsOf(after.id)).toEqual([]);
    expect((await q(`SELECT count(*)::int AS n FROM tag_rule_queue`)).rows[0].n).toBe(0);
  });

  it('a one-way rule only adds: its tag stays once the transaction stops matching', async () => {
    const big = await tag('Big purchase');
    await create({
      name: 'Over 500',
      tag_uuid: big.uuid,
      mode: 'one_way',
      conditions: { field: 'group', conditions: [{ field: 'amount', direction: 'spending', min: '500' }] },
    });
    const t = await transaction({ amount: -750 });
    expect(await tagsOf(t.id)).toEqual(['Big purchase:manual']);
    await update(t.id, 'amount = $1', [-20]);
    expect(await tagsOf(t.id)).toEqual(['Big purchase:manual']);
  });

  it('combines conditions with all, any and not, and compares descriptions ignoring case', async () => {
    const travel = await tag('Travel');
    const airline = await merchant('Air Example');
    await create({
      name: 'Travel',
      tag_uuid: travel.uuid,
      conditions: {
        field: 'group',
        match: 'all',
        conditions: [
          {
            field: 'group',
            match: 'any',
            conditions: [
              { field: 'merchant', uuids: [airline.uuid] },
              { field: 'description', method: 'contains', text: 'hotel' },
            ],
          },
          { field: 'account', uuids: [(await q(`SELECT uuid FROM accounts WHERE id = $1`, [otherAccountId])).rows[0].uuid], not: true },
        ],
      },
    });
    const flight = await transaction({ merchant: airline.id });
    const hotel = await transaction({ description: 'GRAND HOTEL 100%' });
    const onCard = await transaction({ description: 'Hotel', account: otherAccountId });
    const neither = await transaction({ description: 'Groceries' });
    expect(await tagsOf(flight.id)).toEqual(['Travel:auto']);
    expect(await tagsOf(hotel.id)).toEqual(['Travel:auto']);
    expect(await tagsOf(onCard.id)).toEqual([]);
    expect(await tagsOf(neither.id)).toEqual([]);
  });

  it('runs a regex condition in the worker', async () => {
    const subs = await tag('Subscriptions');
    await create({
      name: 'Subscriptions',
      tag_uuid: subs.uuid,
      conditions: { field: 'group', conditions: [{ field: 'description', method: 'regex', text: '^(netflix|spotify)\\b' }] },
    });
    const hit = await transaction({ description: 'Spotify P1234' });
    const miss = await transaction({ description: 'My spotify' });
    expect(await tagsOf(hit.id)).toEqual(['Subscriptions:auto']);
    expect(await tagsOf(miss.id)).toEqual([]);
  });

  it('inside a report root gives one tag, the first rule\'s, and a hand tag of the root wins', async () => {
    const root = await tag('Flow');
    await q(`UPDATE tags SET is_report_root = true WHERE id = $1`, [root.id]);
    const food = await tag('Food', root.id);
    const fun = await tag('Fun', root.id);
    const shop = await merchant('Diner');
    await create({ name: 'Diner is food', tag_uuid: food.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [shop.uuid] }] } });
    await create({ name: 'Diner is fun', tag_uuid: fun.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [shop.uuid] }] } });
    const t = await transaction({ merchant: shop.id });
    expect(await tagsOf(t.id)).toEqual(['Food:auto']);

    // By hand, Fun replaces the rule's Food: one tag of the root, the person's.
    await inTenant(() => taggings.tagTransaction(t.uuid, fun.id, tenant.userId));
    expect(await tagsOf(t.id)).toEqual(['Fun:manual']);
    await update(t.id, 'description = $1', ['Edited']);
    expect(await tagsOf(t.id)).toEqual(['Fun:manual']);

    // Taken off by hand: the rules give the root's tag again, but not Fun.
    await inTenant(() => taggings.untagTransaction(t.uuid, fun.id, tenant.userId));
    expect(await tagsOf(t.id)).toEqual(['Food:auto']);

    // The order decides: Fun first now.
    const all = await inTenant(() => rules.list());
    const order = all.map((r) => r.uuid);
    const funRule = all.find((r) => r.name === 'Diner is fun')!.uuid;
    await inTenant(() => rules.reorder([funRule, ...order.filter((u) => u !== funRule)]));
    // Fun was taken off by hand, so Food stays.
    expect(await tagsOf(t.id)).toEqual(['Food:auto']);
    const t2 = await transaction({ merchant: shop.id });
    expect(await tagsOf(t2.id)).toEqual(['Fun:auto']);
  });

  it('a tag taken off by hand stays off, until put back by hand', async () => {
    const pets = await tag('Pets');
    const vet = await merchant('Vet');
    await create({ name: 'Vet', tag_uuid: pets.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [vet.uuid] }] } });
    const t = await transaction({ merchant: vet.id });
    expect(await tagsOf(t.id)).toEqual(['Pets:auto']);
    await inTenant(() => taggings.untagTransaction(t.uuid, pets.id, tenant.userId));
    await update(t.id, 'amount = $1', [-11]);
    expect(await tagsOf(t.id)).toEqual([]);
    await inTenant(() => taggings.tagTransaction(t.uuid, pets.id, tenant.userId));
    expect(await tagsOf(t.id)).toEqual(['Pets:manual']);
    expect((await q(`SELECT count(*)::int AS n FROM tag_exclusions WHERE taggable_id = $1`, [t.id])).rows[0].n).toBe(0);
  });

  it('a budget_items rule tags the budget items and what is filed under them, and follows a category change', async () => {
    const home = await tag('Home');
    const house = await category('House');
    const repairs = await category('Repairs', house.id);
    const other = await category('Other');
    const fixIt = await item('Fix it', repairs.id);
    await create({
      name: 'Home spending',
      tag_uuid: home.uuid,
      applies_to: 'budget_items',
      conditions: { field: 'group', conditions: [{ field: 'category', uuids: [house.uuid] }] },
    });
    expect(await tagsOf(fixIt.id, 'budget_item')).toEqual(['Home:auto']);
    const t = await transaction({ item: fixIt.id });
    expect(await tagsOf(t.id)).toEqual(['Home:auto']);

    // The item moves out of the House tree: it and its transactions lose the tag.
    await inTenant(() => sql`UPDATE budget_items SET category_id = ${other.id} WHERE id = ${fixIt.id}`.execute(getDb()));
    expect(await tagsOf(fixIt.id, 'budget_item')).toEqual([]);
    expect(await tagsOf(t.id)).toEqual([]);

    // A category moved under House brings its items in.
    await inTenant(() => sql`UPDATE categories SET parent_id = ${house.id} WHERE id = ${other.id}`.execute(getDb()));
    expect(await tagsOf(fixIt.id, 'budget_item')).toEqual(['Home:auto']);
    expect(await tagsOf(t.id)).toEqual(['Home:auto']);
  });

  it('refuses a budget_items rule that compares a transaction field', () => {
    expect(() =>
      rule({
        name: 'x',
        tag_uuid: '00000000-0000-7000-8000-000000000000',
        applies_to: 'budget_items',
        conditions: { field: 'group', conditions: [{ field: 'amount', direction: 'spending' }] },
      })
    ).toThrow(/budget items and categories/);
  });

  it('turns off a rule whose merchant is deleted, taking its tags off; a merge points it at the merchant kept', async () => {
    const gifts = await tag('Gifts');
    const a = await merchant('Gift shop A');
    const b = await merchant('Gift shop B');
    const c = await merchant('Gift shop C');
    const ruleA = await create({ name: 'A', tag_uuid: gifts.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [a.uuid] }] } });
    const ruleC = await create({ name: 'C', tag_uuid: gifts.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [c.uuid] }] } });
    const tb = await transaction({ merchant: b.id });
    const tc = await transaction({ merchant: c.id });
    expect(await tagsOf(tc.id)).toEqual(['Gifts:auto']);

    // A merged into B: the rule names B, and B's transaction gets the tag.
    await inTenant(() => new MerchantService().merge(a.uuid, b.uuid));
    const merged = await inTenant(() => rules.get(ruleA.uuid));
    expect(merged.is_active).toBe(true);
    expect(merged.conditions.conditions[0]).toMatchObject({ field: 'merchant', uuids: [b.uuid] });
    expect(await tagsOf(tb.id)).toEqual(['Gifts:auto']);

    // C deleted (its transaction moved off it first): its rule is turned off, never loosened.
    await inTenant(async () => {
      await sql`UPDATE transactions SET merchant_id = NULL WHERE id = ${tc.id}`.execute(getDb());
      await sql`DELETE FROM merchants WHERE id = ${c.id}`.execute(getDb());
    });
    const off = await inTenant(() => rules.get(ruleC.uuid));
    expect(off).toMatchObject({ is_active: false, problem: 'merchant_deleted' });
    expect(off.conditions.conditions[0]).toMatchObject({ uuids: [], references: [{ uuid: null, name: null }] });
    expect(await tagsOf(tc.id)).toEqual([]);
  });

  it("tags by hand the same way through the transaction routes: a root's tag replaces, a removal sticks, two of one root are refused", async () => {
    const root = await tag('Who for');
    await q(`UPDATE tags SET is_report_root = true WHERE id = $1`, [root.id]);
    const kids = await tag('Kids', root.id);
    const adults = await tag('Adults', root.id);
    const toyShop = await merchant('Toy shop');
    await create({ name: 'Toys are for kids', tag_uuid: kids.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [toyShop.uuid] }] } });
    const t = await transaction({ merchant: toyShop.id });
    expect(await tagsOf(t.id)).toEqual(['Kids:auto']);

    await inTenant(() => addTransactionTag(t.uuid, adults.uuid, tenant.userId));
    expect(await tagsOf(t.id)).toEqual(['Adults:manual']);
    await inTenant(() => removeTransactionTag(t.uuid, adults.uuid, tenant.userId));
    expect(await tagsOf(t.id)).toEqual(['Kids:auto']);
    await inTenant(() => removeTransactionTag(t.uuid, kids.uuid, tenant.userId));
    await update(t.id, 'amount = $1', [-12]);
    expect(await tagsOf(t.id)).toEqual([]);

    // The bulk route: one of the root replaces, and two of it at once are refused.
    const other = await transaction({ merchant: toyShop.id });
    expect(await tagsOf(other.id)).toEqual(['Kids:auto']);
    await expect(inTenant(() => addTagsToTransactions([other.uuid], [kids.uuid, adults.uuid], tenant.userId))).rejects.toMatchObject({ status: 400, code: 'NAMESPACE_CONFLICT' });
    expect(await inTenant(() => addTagsToTransactions([other.uuid, t.uuid], [adults.uuid], tenant.userId))).toEqual({ added: 2 });
    expect(await tagsOf(other.id)).toEqual(['Adults:manual']);
    expect(await tagsOf(t.id)).toEqual(['Adults:manual']);
  });

  it('honours a "not" over the whole rule, and a budget_items rule tags only what is filed under an item', async () => {
    const notGroceries = await tag('Not groceries');
    const groceries = await item('Groceries for not');
    await create({
      name: 'Anything but groceries (items)',
      tag_uuid: notGroceries.uuid,
      applies_to: 'budget_items',
      conditions: { field: 'group', not: true, conditions: [{ field: 'budget_item', uuids: [groceries.uuid] }] },
    });
    const filed = await item('Dining for not');
    const onDining = await transaction({ item: filed.id });
    const onGroceries = await transaction({ item: groceries.id });
    const unfiled = await transaction({});
    expect(await tagsOf(onDining.id)).toEqual(['Not groceries:auto']);
    expect(await tagsOf(onGroceries.id)).toEqual([]);
    expect(await tagsOf(unfiled.id)).toEqual([]);
  });

  it('refuses a rule whose tag is a report root itself', async () => {
    const report = await tag('A report');
    await q(`UPDATE tags SET is_report_root = true WHERE id = $1`, [report.id]);
    const shop = await merchant('Report shop');
    await expect(
      create({ name: 'Root', tag_uuid: report.uuid, conditions: { field: 'group', conditions: [{ field: 'merchant', uuids: [shop.uuid] }] } })
    ).rejects.toMatchObject({ status: 400, code: 'TAG_RULE_ROOT_TAG' });
  });

  it('answers what a draft rule matches now', async () => {
    const shop = await merchant('Preview shop');
    await transaction({ merchant: shop.id, description: 'first' });
    await transaction({ merchant: shop.id, description: 'second' });
    const answer = await inTenant(() =>
      rules.test({ applies_to: 'transactions', conditions: { field: 'group', not: false, match: 'all', conditions: [{ field: 'merchant', not: false, uuids: [shop.uuid], subcategories: true }] } })
    );
    expect(answer.matches.transactions).toBe(2);
    expect(answer.sample.map((s) => s.description).sort()).toEqual(['first', 'second']);
  });
});
