import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
import { getDirname } from '../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { rollBackMigrationsAfter } from '../test/newerMigrations.js';

/**
 * The tag rules migration, inside one transaction that is rolled back (a migration's test, so it
 * runs alone). From the schema before it (DOWN): a merchant's auto tag, a budget item's, and
 * budget items' report tags become rules, in that order of precedence inside a report root (the
 * report tags first), and the tags they give are written as the engine would: a transaction now
 * has both its merchant's and its item's auto tag outside a root, a budget item its report tag
 * from a rule; a transaction with two hand tags of a root keeps the newest. DOWN gives the old
 * columns and tags back from the rules.
 */

const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = ownerUrl ? describe : describe.skip;

const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261126040656_tag_rules.sql');

describeDb('the tag rules migration', () => {
  let tenant: TestTenant;
  let owner: Pool;
  const [up, down] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    tenant = await createTestTenant('tag rules migration');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });

  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
  });

  it('turns the auto tags and report tags into rules, and DOWN turns them back', async () => {
    const client: PoolClient = await owner.connect();
    const q = async <T extends object = Record<string, unknown>>(text: string, params: unknown[] = []) => (await client.query<T>(text, params)).rows;
    const id = async (text: string, params: unknown[] = []) => (await q<{ id: number }>(text, params))[0]!.id;
    const asTenant = () => client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
    /** A thing's tags as `name:type`, by name. */
    const tagsOf = async (type: 'transaction' | 'budget_item', thing: number) =>
      (
        await q<{ tag: string }>(
          `SELECT t.name || ':' || g.type AS tag FROM taggings g JOIN tags t ON t.id = g.tag_id
            WHERE g.taggable_type = $1 AND g.taggable_id = $2 ORDER BY t.name`,
          [type, thing],
        )
      ).map((row) => row.tag);
    try {
      await client.query('BEGIN');
      await rollBackMigrationsAfter(client, '20261126040656');
      await client.query(down);
      await asTenant();
      const root = await id(`INSERT INTO tags (name, is_report_root, report_flow_measure) VALUES ('Flow', true, 'effective') RETURNING id`);
      const tagA = await id(`INSERT INTO tags (name, parent_id) VALUES ('A', $1) RETURNING id`, [root]);
      const tagB = await id(`INSERT INTO tags (name, parent_id) VALUES ('B', $1) RETURNING id`, [root]);
      const tagX = await id(`INSERT INTO tags (name) VALUES ('X') RETURNING id`);
      const tagY = await id(`INSERT INTO tags (name) VALUES ('Y') RETURNING id`);
      const merchant = await id(`INSERT INTO merchants (name, transaction_auto_tag_id) VALUES ('Shop', $1) RETURNING id`, [tagX]);
      const item1 = await id(`INSERT INTO budget_items (name, expense_type, type, transaction_auto_tag_id) VALUES ('One', 'Expense', 'Monthly', $1) RETURNING id`, [tagY]);
      const item2 = await id(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Two', 'Expense', 'Monthly') RETURNING id`);
      const item3 = await id(`INSERT INTO budget_items (name, expense_type, type) VALUES ('Three', 'Expense', 'Monthly') RETURNING id`);
      await q(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'budget_item', $2), ($3, 'budget_item', $4)`, [tagA, item1, tagB, item2]);
      const account = await id(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`);
      const tx = (merchantId: number | null, itemId: number | null) =>
        id(`INSERT INTO transactions (account_id, amount, transaction_date, type, merchant_id, budget_item_id) VALUES ($1, -5, '2026-11-01', 'expense', $2, $3) RETURNING id`, [account, merchantId, itemId]);
      const t1 = await tx(merchant, item1);
      const t2 = await tx(null, item2);
      const t3 = await tx(merchant, item3);
      const t4 = await tx(null, null);
      await q(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'transaction', $2)`, [tagB, t3]);
      await q(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'transaction', $2)`, [tagA, t4]);
      await q(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'transaction', $2)`, [tagB, t4]);
      // Before: the merchant's auto tag won.
      expect(await tagsOf('transaction', t1)).toEqual(['X:auto']);

      await client.query(up);
      await asTenant();
      const rules = await q<{ name: string; tag_id: number; applies_to: string; sort_order: number; conditions: unknown }>(
        `SELECT name, tag_id, applies_to, sort_order, conditions FROM tag_rules WHERE tenant_id = $1 ORDER BY sort_order`,
        [tenant.tenantId],
      );
      expect(rules).toEqual([
        { name: 'A', tag_id: tagA, applies_to: 'budget_items', sort_order: 1, conditions: { match: 'all', conditions: [{ field: 'budget_item', ids: [item1] }] } },
        { name: 'B', tag_id: tagB, applies_to: 'budget_items', sort_order: 2, conditions: { match: 'all', conditions: [{ field: 'budget_item', ids: [item2] }] } },
        { name: 'Shop', tag_id: tagX, applies_to: 'transactions', sort_order: 3, conditions: { match: 'all', conditions: [{ field: 'merchant', ids: [merchant] }] } },
        { name: 'One', tag_id: tagY, applies_to: 'budget_items', sort_order: 4, conditions: { match: 'all', conditions: [{ field: 'budget_item', ids: [item1] }] } },
      ]);
      expect(await q(`SELECT count(*)::int AS n FROM tag_rule_references WHERE tenant_id = $1`, [tenant.tenantId])).toEqual([{ n: 4 }]);

      // Both auto tags outside the root, and the report tag of its item inside it.
      expect(await tagsOf('transaction', t1)).toEqual(['A:auto', 'X:auto', 'Y:auto']);
      expect(await tagsOf('transaction', t2)).toEqual(['B:auto']);
      // A hand tag of the root stays, and keeps the rules' out of it.
      expect(await tagsOf('transaction', t3)).toEqual(['B:manual', 'X:auto']);
      // Two hand tags of one root: the newest stays.
      expect(await tagsOf('transaction', t4)).toEqual(['B:manual']);
      expect(await tagsOf('budget_item', item1)).toEqual(['A:auto', 'Y:auto']);
      expect(await tagsOf('budget_item', item2)).toEqual(['B:auto']);
      expect(await q(`SELECT count(*)::int AS n FROM taggings WHERE type = 'auto' AND tag_rule_id IS NULL AND tenant_id = $1`, [tenant.tenantId])).toEqual([{ n: 0 }]);
      expect(await q(`SELECT report_flow_measure FROM tags WHERE id = $1`, [root])).toEqual([{ report_flow_measure: 'actual' }]);
      expect(await q(`SELECT column_name FROM information_schema.columns WHERE column_name = 'transaction_auto_tag_id'`)).toEqual([]);

      // A write in a ledger with a rule on is noted for the rules.
      const t5 = await tx(merchant, null);
      expect(await q(`SELECT taggable_type, taggable_id FROM tag_rule_queue WHERE taggable_id = $1`, [t5])).toEqual([{ taggable_type: 'transaction', taggable_id: t5 }]);
      await q(`DELETE FROM tag_rule_queue`);

      await client.query(down);
      await asTenant();
      expect(await q(`SELECT transaction_auto_tag_id AS tag FROM merchants WHERE id = $1`, [merchant])).toEqual([{ tag: tagX }]);
      expect(await q(`SELECT transaction_auto_tag_id AS tag FROM budget_items WHERE id = ANY($1::int[]) ORDER BY id`, [[item1, item2]])).toEqual([{ tag: tagY }, { tag: null }]);
      expect(await tagsOf('budget_item', item1)).toEqual(['A:manual']);
      expect(await tagsOf('budget_item', item2)).toEqual(['B:manual']);
      expect(await tagsOf('transaction', t1)).toEqual(['X:auto']);
      expect(await tagsOf('transaction', t3)).toEqual(['B:manual', 'X:auto']);
      expect(await q(`SELECT to_regclass('public.tag_rules') AS t`)).toEqual([{ t: null }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
