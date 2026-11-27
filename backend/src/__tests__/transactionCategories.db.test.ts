import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'kysely';
import { tagRuleWriteSchema, categoryWriteSchema, type CategoryWriteInput } from '@nuggets/shared';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { getDb, withTenant } from '../db/withTenant.js';
import { TagRuleService } from '../services/tagRules/TagRuleService.js';
import { CategoryService } from '../services/categories/CategoryService.js';
import { setTransactionCategory, categoriesOfTransactions } from '../services/transactions/categories.js';
import { MoneyFlowService } from '../services/reports/MoneyFlowService.js';
import { splitTransaction } from '../services/transactions/splits.js';

/**
 * Categories on transactions, under RLS: the tree four levels deep with a designation on each
 * top-level category, a transaction's category (a person's, else the first category rule's,
 * else its budget item's), and the money flow that counts each transaction once under it,
 * "goes to" on both sides.
 */
describe('transaction categories and the money flow', () => {
  let tenant: TestTenant;
  const categories = new CategoryService();
  const rules = new TagRuleService();
  let accountId: number;

  const inTenant = <T>(fn: () => Promise<T>) => withTenant(tenant.tenantId, fn);
  const q = (text: string, params: unknown[] = []) => tenant.pool.query(text, params);
  const category = (input: Record<string, unknown>) =>
    inTenant(() => categories.create(categoryWriteSchema.parse({ icon: 'Tag', ...input }) as CategoryWriteInput));
  const item = async (name: string, categoryId: number | null, expenseType = 'Expense') =>
    (await q(`INSERT INTO budget_items (name, expense_type, type, category_id) VALUES ($1, $2, 'Monthly', $3) RETURNING id, uuid`, [name, expenseType, categoryId])).rows[0] as { id: number; uuid: string };
  const transaction = (fields: { item?: number | null; amount: number; description?: string; date?: string }) =>
    inTenant(async () => {
      const row = await sql<{ id: number; uuid: string }>`
        INSERT INTO transactions (account_id, type, amount, transaction_date, description, budget_item_id)
        VALUES (${accountId}, ${fields.amount > 0 ? 'income' : 'expense'}, ${fields.amount}, ${fields.date ?? '2026-10-10'},
                ${fields.description ?? 'Something'}, ${fields.item ?? null})
        RETURNING id, uuid`.execute(getDb());
      return row.rows[0] as { id: number; uuid: string };
    });
  const categoryOf = async (id: number) => (await inTenant(() => categoriesOfTransactions([id]))).get(id);

  beforeAll(async () => {
    tenant = await createTestTenant('Transaction categories');
    accountId = (await q(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`)).rows[0].id;
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  it('goes four levels deep, refuses a fifth and a move under itself, and moves a whole branch', async () => {
    const expense = await category({ name: 'Expense', designation: 'expense' });
    const budget = await category({ name: 'Budget', parent_uuid: expense.uuid });
    const home = await category({ name: 'Home', parent_uuid: budget.uuid });
    const utilities = await category({ name: 'Utilities', parent_uuid: home.uuid });
    expect([expense.level, budget.level, home.level, utilities.level]).toEqual([1, 2, 3, 4]);
    expect(utilities).toMatchObject({ designation: null, side: 'expense' });
    await expect(category({ name: 'Too deep', parent_uuid: utilities.uuid })).rejects.toMatchObject({ code: 'CATEGORY_TOO_DEEP' });
    await expect(inTenant(() => categories.update(budget.uuid, { name: 'Budget', icon: 'Tag', parent_uuid: utilities.uuid }))).rejects.toMatchObject({ code: 'CATEGORY_CYCLE' });

    // Home moves to the top with Utilities under it: it takes its old side as its designation.
    const moved = await inTenant(() => categories.update(home.uuid, { name: 'Home', icon: 'Tag', parent_uuid: null }));
    expect(moved).toMatchObject({ level: 1, designation: 'expense', side: 'expense' });
    const list = await inTenant(() => categories.list());
    expect(list.find((c) => c.uuid === utilities.uuid)).toMatchObject({ level: 2, parent_uuid: home.uuid });
    // And back under Budget: three plus its one below is four, allowed.
    await inTenant(() => categories.update(home.uuid, { name: 'Home', icon: 'Tag', parent_uuid: budget.uuid }));
    await expect(inTenant(() => categories.update(home.uuid, { name: 'Home', icon: 'Tag', parent_uuid: utilities.uuid }))).rejects.toMatchObject({ code: 'CATEGORY_CYCLE' });
  });

  it('allows "goes to" only from the income side to the expense side, and clears one a move leaves wrong', async () => {
    const income = await category({ name: 'Income', designation: 'income' });
    const interest = await category({ name: 'Interest', parent_uuid: income.uuid });
    const savings = await category({ name: 'Savings', designation: 'expense' });
    const goal = await category({ name: 'Emergency fund', parent_uuid: savings.uuid });
    const set = await inTenant(() => categories.update(interest.uuid, { name: 'Interest', icon: 'Tag', goes_to_uuid: goal.uuid }));
    expect(set.goes_to_uuid).toBe(goal.uuid);
    await expect(inTenant(() => categories.update(goal.uuid, { name: 'Emergency fund', icon: 'Tag', goes_to_uuid: interest.uuid }))).rejects.toMatchObject({ code: 'CATEGORY_GOES_TO_INVALID' });
    // Savings made income: the "goes to" now names the income side, so it is cleared.
    await inTenant(() => categories.update(savings.uuid, { name: 'Savings', icon: 'Tag', designation: 'income' }));
    expect((await inTenant(() => categories.list())).find((c) => c.uuid === interest.uuid)?.goes_to_uuid).toBeNull();
    await inTenant(() => categories.update(savings.uuid, { name: 'Savings', icon: 'Tag', designation: 'expense' }));
    await inTenant(() => categories.update(interest.uuid, { name: 'Interest', icon: 'Tag', goes_to_uuid: goal.uuid }));
  });

  it("puts a transaction in a person's category, else the first category rule's, else its budget item's", async () => {
    const spend = await category({ name: 'Spending', designation: 'expense' });
    const food = await category({ name: 'Food', parent_uuid: spend.uuid });
    const fun = await category({ name: 'Fun', parent_uuid: spend.uuid });
    const groceries = await item('Groceries', food.id);
    const t = await transaction({ item: groceries.id, amount: -40, description: 'CINEMA TICKETS' });
    expect(await categoryOf(t.id)).toMatchObject({ category_uuid: food.uuid, category_name: 'Spending › Food', category_source: 'budget_item' });

    await inTenant(() =>
      rules.create(
        tagRuleWriteSchema.parse({ name: 'Cinema is fun', category_uuid: fun.uuid, conditions: { field: 'group', conditions: [{ field: 'description', method: 'contains', text: 'cinema' }] } }),
        tenant.userId
      )
    );
    expect(await categoryOf(t.id)).toMatchObject({ category_uuid: fun.uuid, category_source: 'rule', category_rule_name: 'Cinema is fun' });

    await inTenant(() => setTransactionCategory(t.uuid, food.uuid, tenant.userId));
    await inTenant(() => sql`UPDATE transactions SET description = 'CINEMA AGAIN' WHERE id = ${t.id}`.execute(getDb()));
    expect(await categoryOf(t.id)).toMatchObject({ category_uuid: food.uuid, category_source: 'manual' });

    // Taken off: the rule gives it again.
    const back = await inTenant(() => setTransactionCategory(t.uuid, null, tenant.userId));
    expect(back).toMatchObject({ category_uuid: fun.uuid, category_source: 'rule' });
    // The rule stops matching: the budget item's stands.
    await inTenant(() => sql`UPDATE transactions SET description = 'SUPERMARKET' WHERE id = ${t.id}`.execute(getDb()));
    expect(await categoryOf(t.id)).toMatchObject({ category_uuid: food.uuid, category_source: 'budget_item' });
  });

  it('refuses a "goes to" into the category\'s own branch, which would share its side', async () => {
    const top = await category({ name: 'Side gig', designation: 'expense' });
    const below = await category({ name: 'Supplies', parent_uuid: top.uuid });
    await expect(
      inTenant(() => categories.update(top.uuid, { name: 'Side gig', icon: 'Tag', designation: 'income', goes_to_uuid: below.uuid }))
    ).rejects.toMatchObject({ code: 'CATEGORY_GOES_TO_INVALID' });
    expect((await inTenant(() => categories.list())).find((c) => c.uuid === top.uuid)).toMatchObject({ designation: 'expense', goes_to_uuid: null });
  });

  it('takes a new "goes to" only on a category with none under it, and keeps one it had', async () => {
    const income = await category({ name: 'Parent income', designation: 'income' });
    const saving = await category({ name: 'Parent saving', designation: 'expense' });
    const set = await inTenant(() => categories.update(income.uuid, { name: 'Parent income', icon: 'Tag', goes_to_uuid: saving.uuid }));
    expect(set.goes_to_uuid).toBe(saving.uuid);
    // A category put under it: the one it has stays (its own money still goes there), sent back or not.
    await category({ name: 'Child income', parent_uuid: income.uuid });
    await inTenant(() => categories.update(income.uuid, { name: 'Parent income', icon: 'Tag', goes_to_uuid: saving.uuid }));
    expect((await inTenant(() => categories.update(income.uuid, { name: 'Parent income', icon: 'Tag' }))).goes_to_uuid).toBe(saving.uuid);
    // A new one is refused; clearing is fine.
    const other = await category({ name: 'Other saving', designation: 'expense' });
    await expect(inTenant(() => categories.update(income.uuid, { name: 'Parent income', icon: 'Tag', goes_to_uuid: other.uuid }))).rejects.toMatchObject({
      status: 400,
      code: 'CATEGORY_GOES_TO_INVALID',
      message: expect.stringMatching(/no categories under it/),
    });
    expect((await inTenant(() => categories.update(income.uuid, { name: 'Parent income', icon: 'Tag', goes_to_uuid: null }))).goes_to_uuid).toBeNull();
    await expect(inTenant(() => categories.update(income.uuid, { name: 'Parent income', icon: 'Tag', goes_to_uuid: saving.uuid }))).rejects.toMatchObject({ code: 'CATEGORY_GOES_TO_INVALID' });
  });

  it('looks again at every transaction below a category that moves, its whole branch', async () => {
    const a = await category({ name: 'Branch A', designation: 'expense' });
    const b = await category({ name: 'Branch B', designation: 'expense' });
    const x = await category({ name: 'Branch X', parent_uuid: a.uuid });
    const y = await category({ name: 'Branch Y', parent_uuid: x.uuid });
    const given = await category({ name: 'Under B', designation: 'expense' });
    const inX = await transaction({ item: (await item('Item in X', x.id)).id, amount: -10 });
    const inY = await transaction({ item: (await item('Item in Y', y.id)).id, amount: -11 });
    await inTenant(() =>
      rules.create(
        tagRuleWriteSchema.parse({ name: 'Anything under B', category_uuid: given.uuid, conditions: { field: 'group', conditions: [{ field: 'category', uuids: [b.uuid] }] } }),
        tenant.userId
      )
    );
    expect((await categoryOf(inY.id))?.category_uuid).toBe(y.uuid);
    await inTenant(() => categories.update(x.uuid, { name: 'Branch X', icon: 'Tag', parent_uuid: b.uuid }));
    expect((await categoryOf(inX.id))?.category_uuid).toBe(given.uuid);
    expect(await categoryOf(inY.id)).toMatchObject({ category_uuid: given.uuid, category_source: 'rule' });
  });

  it("gives a transaction the next rule's category when the category a rule gave it is deleted", async () => {
    const first = await category({ name: 'Takeaway first', designation: 'expense' });
    const second = await category({ name: 'Takeaway second', designation: 'expense' });
    const pizza = { field: 'group', conditions: [{ field: 'description', method: 'contains', text: 'p4 pizza' }] };
    await inTenant(() => rules.create(tagRuleWriteSchema.parse({ name: 'Pizza first', category_uuid: first.uuid, conditions: pizza }), tenant.userId));
    await inTenant(() => rules.create(tagRuleWriteSchema.parse({ name: 'Pizza second', category_uuid: second.uuid, conditions: pizza }), tenant.userId));
    const t = await transaction({ amount: -18, description: 'P4 PIZZA PLACE' });
    expect((await categoryOf(t.id))?.category_uuid).toBe(first.uuid);
    await inTenant(() => categories.remove(first.uuid));
    expect(await categoryOf(t.id)).toMatchObject({ category_uuid: second.uuid, category_source: 'rule', category_rule_name: 'Pizza second' });
  });

  it("takes off what a category rule gave when a delete turns it off, even when it was the only rule on", async () => {
    // A ledger of its own, so that rule is the only one on.
    const alone = await createTestTenant('Category rule turned off');
    try {
      const inAlone = <T>(fn: () => Promise<T>) => withTenant(alone.tenantId, fn);
      const make = (input: Record<string, unknown>) => inAlone(() => categories.create(categoryWriteSchema.parse({ icon: 'Tag', ...input }) as CategoryWriteInput));
      const unused = await make({ name: 'Never used', designation: 'expense' });
      const given = await make({ name: 'Given', designation: 'expense' });
      const acct = (await alone.pool.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`)).rows[0].id as number;
      const t = (await alone.pool.query(`INSERT INTO transactions (account_id, type, amount, transaction_date, description) VALUES ($1, 'expense', -3, '2026-10-10', 'P5 THING') RETURNING id`, [acct])).rows[0].id as number;
      await inAlone(() =>
        rules.create(
          tagRuleWriteSchema.parse({
            name: 'Things',
            category_uuid: given.uuid,
            conditions: { field: 'group', conditions: [{ field: 'category', uuids: [unused.uuid], not: true }, { field: 'description', method: 'contains', text: 'p5 thing' }] },
          }),
          alone.userId
        )
      );
      expect((await inAlone(() => categoriesOfTransactions([t]))).get(t)).toMatchObject({ category_uuid: given.uuid, category_source: 'rule' });
      await inAlone(() => categories.remove(unused.uuid));
      expect((await alone.pool.query(`SELECT is_active, problem FROM tag_rules`)).rows).toEqual([{ is_active: false, problem: 'category_deleted' }]);
      expect((await inAlone(() => categoriesOfTransactions([t]))).get(t)).toMatchObject({ category_uuid: null, category_source: null });
    } finally {
      await alone.cleanup();
    }
  });

  it("gives each split its own category, keeps one a person chose through a re-split, and takes none on the parent", async () => {
    const spend = await category({ name: 'Split spending', designation: 'expense' });
    const house = await category({ name: 'Household', parent_uuid: spend.uuid });
    const snacks = await category({ name: 'Snacks', parent_uuid: spend.uuid });
    const groceries = await item('Split groceries', house.id);
    await inTenant(() =>
      rules.create(
        tagRuleWriteSchema.parse({ name: 'Snack splits', category_uuid: snacks.uuid, conditions: { field: 'group', conditions: [{ field: 'description', method: 'contains', text: 'split snack' }] } }),
        tenant.userId
      )
    );
    const parent = await transaction({ amount: -60, description: 'WAREHOUSE CLUB' });
    const chosen = { amount: -25, budget_item_uuid: groceries.uuid, category_uuid: snacks.uuid };
    const detail = await inTenant(() =>
      splitTransaction(parent.uuid, [chosen, { amount: -20, budget_item_uuid: groceries.uuid }, { amount: -15, description: 'SPLIT SNACK BAR' }], [-2500, -2000, -1500], tenant.userId)
    );
    const [first, second, third] = detail.split_children;
    expect(first).toMatchObject({ category_uuid: snacks.uuid, category_source: 'manual', category_name: 'Split spending › Snacks' });
    expect(second).toMatchObject({ category_uuid: house.uuid, category_source: 'budget_item' });
    // The rule's, in the answer already.
    expect(third).toMatchObject({ category_uuid: snacks.uuid, category_source: 'rule', category_rule_name: 'Snack splits' });

    // Re-split, sending back the one a person chose: it stays.
    const again = await inTenant(() =>
      splitTransaction(parent.uuid, [chosen, { amount: -35, budget_item_uuid: groceries.uuid }], [-2500, -3500], tenant.userId)
    );
    expect(again.split_children.map((c) => [c.category_uuid, c.category_source])).toEqual([
      [snacks.uuid, 'manual'],
      [house.uuid, 'budget_item'],
    ]);

    // The parent takes none of its own; clearing is fine.
    await expect(inTenant(() => setTransactionCategory(parent.uuid, house.uuid, tenant.userId))).rejects.toMatchObject({ status: 409, code: 'SPLIT_PARENT_CATEGORY' });
    await expect(inTenant(() => setTransactionCategory(parent.uuid, null, tenant.userId))).resolves.toBeDefined();
    // Another ledger's category is no reference.
    const elsewhere = await createTestTenant('Split categories elsewhere');
    try {
      const theirs = (await elsewhere.pool.query(`INSERT INTO categories (name, icon) VALUES ('Theirs', 'Tag') RETURNING uuid`)).rows[0].uuid as string;
      await expect(
        inTenant(() => splitTransaction(parent.uuid, [{ amount: -30, category_uuid: theirs }, { amount: -30 }], [-3000, -3000], tenant.userId))
      ).rejects.toMatchObject({ status: 400, code: 'INVALID_REFERENCE' });
    } finally {
      await elsewhere.cleanup();
    }
  });

  it("reorders one kind of rule in the places it holds, leaving the other kind's where they are", async () => {
    const tagged = (await q(`INSERT INTO tags (name) VALUES ('Order tag') RETURNING uuid`)).rows[0].uuid as string;
    const anyDescription = { field: 'group', conditions: [{ field: 'description', method: 'contains', text: 'zz never order' }] };
    const target = await category({ name: 'Order target', designation: 'expense' });
    await inTenant(() => rules.create(tagRuleWriteSchema.parse({ name: 'Order tag rule', tag_uuid: tagged, conditions: anyDescription }), tenant.userId));
    await inTenant(() => rules.create(tagRuleWriteSchema.parse({ name: 'Order category rule', category_uuid: target.uuid, conditions: anyDescription }), tenant.userId));
    const before = await inTenant(() => rules.list());
    const kindOf = (rule: { category: unknown }) => (rule.category ? 'category' : 'tag');
    const categoryRules = before.filter((rule) => kindOf(rule) === 'category').map((rule) => rule.uuid);
    expect(categoryRules.length).toBeGreaterThan(1);

    const answer = await inTenant(() => rules.reorder([...categoryRules].reverse(), 'category'));
    expect(answer.map((rule) => rule.uuid)).toEqual([...categoryRules].reverse());
    const after = await inTenant(() => rules.list());
    // Every rule holds a place of its kind's, as before; the category rules' places are reversed among them.
    expect(after.map(kindOf)).toEqual(before.map(kindOf));
    expect(after.filter((rule) => kindOf(rule) === 'tag').map((rule) => rule.uuid)).toEqual(before.filter((rule) => kindOf(rule) === 'tag').map((rule) => rule.uuid));
    expect(after.filter((rule) => kindOf(rule) === 'category').map((rule) => rule.uuid)).toEqual([...categoryRules].reverse());

    // Every rule of the kind, once: one left out, or a tag rule among them, is refused.
    await expect(inTenant(() => rules.reorder(categoryRules.slice(1), 'category'))).rejects.toMatchObject({ code: 'TAG_RULE_ORDER_MISMATCH' });
    const aTagRule = before.find((rule) => kindOf(rule) === 'tag')?.uuid ?? '';
    await expect(inTenant(() => rules.reorder([...categoryRules.slice(1), aTagRule], 'category'))).rejects.toMatchObject({ code: 'TAG_RULE_ORDER_MISMATCH' });
  });

  it('counts each transaction once on its category side, "goes to" on both sides, and balances', async () => {
    // A ledger of its own for the figures.
    const other = await createTestTenant('Money flow');
    try {
      const pool = other.pool;
      const ins = async (text: string, params: unknown[] = []) => (await pool.query(text, params)).rows[0] as { id: number; uuid: string };
      const top = (name: string, designation: string) => ins(`INSERT INTO categories (name, icon, designation) VALUES ($1, 'Tag', $2) RETURNING id, uuid`, [name, designation]);
      const sub = (name: string, parent: number) => ins(`INSERT INTO categories (name, icon, parent_id) VALUES ($1, 'Tag', $2) RETURNING id, uuid`, [name, parent]);
      const income = await top('Income', 'income');
      const salary = await sub('Salary', income.id);
      const interest = await sub('Interest', income.id);
      const expense = await top('Expense', 'expense');
      const food = await sub('Food', expense.id);
      const savings = await sub('Savings', expense.id);
      const transfers = await top('Transfers', 'other');
      await pool.query(`UPDATE categories SET goes_to_category_id = $1 WHERE id = $2`, [savings.id, interest.id]);
      const acct = await ins(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id, uuid`);
      const itemIn = await ins(`INSERT INTO budget_items (name, expense_type, type, category_id) VALUES ('Pay', 'Income', 'Monthly', $1) RETURNING id, uuid`, [salary.id]);
      const itemFood = await ins(`INSERT INTO budget_items (name, expense_type, type, category_id) VALUES ('Groceries', 'Expense', 'Monthly', $1) RETURNING id, uuid`, [food.id]);
      const itemOther = await ins(`INSERT INTO budget_items (name, expense_type, type, category_id) VALUES ('Moving money', 'Expense', 'Monthly', $1) RETURNING id, uuid`, [transfers.id]);
      const tx = (amount: number, itemId: number | null) =>
        ins(`INSERT INTO transactions (account_id, type, amount, transaction_date, budget_item_id) VALUES ($1, $2, $3, '2026-10-05', $4) RETURNING id, uuid`, [acct.id, amount > 0 ? 'income' : 'expense', amount, itemId]);
      await tx(3000, itemIn.id);
      await tx(-400, itemFood.id);
      await tx(20, itemFood.id); // a refund
      await tx(-250, itemOther.id); // other: left out
      const earned = await tx(5, null);
      await pool.query(`INSERT INTO transaction_categories (transaction_id, category_id) VALUES ($1, $2)`, [earned.id, interest.id]);
      await tx(-7, null); // uncategorized

      const r = await withTenant(other.tenantId, () =>
        new MoneyFlowService().getReport({ startDate: '2026-10-01', endDate: '2026-10-31', flowMeasure: 'actual', includeUncategorized: true, includeTransfers: false })
      );
      const link = (source: string, target: string) => r.links.find((l) => l.source === source && l.target === target)?.value;
      expect(link(`in:${salary.uuid}`, `in:${income.uuid}`)).toBe(3000);
      expect(link(`in:${interest.uuid}`, `in:${income.uuid}`)).toBe(5);
      expect(link(`in:${income.uuid}`, 'root')).toBe(3005);
      expect(link(`out:${expense.uuid}`, `out:${food.uuid}`)).toBe(380);
      // The interest goes to Savings: on the expense side too.
      expect(link(`out:${expense.uuid}`, `out:${savings.uuid}`)).toBe(5);
      expect(link('root', `out:${expense.uuid}`)).toBe(385);
      expect(link('root', 'out:uncategorized')).toBe(7);
      expect(r.nodes.some((n) => n.id === `out:${transfers.uuid}`)).toBe(false);
      expect(link('root', 'saved')).toBe(2613);
      const into = r.links.filter((l) => l.target === 'root').reduce((s, l) => s + Math.round(l.value * 100), 0);
      const from = r.links.filter((l) => l.source === 'root').reduce((s, l) => s + Math.round(l.value * 100), 0);
      expect(into).toBe(from);
    } finally {
      await other.cleanup();
    }
  });
});
