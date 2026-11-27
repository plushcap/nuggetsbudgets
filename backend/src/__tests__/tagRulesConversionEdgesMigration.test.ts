import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
import { getDirname } from '../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { rollBackMigrationsAfter } from '../test/newerMigrations.js';

const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261126040656_tag_rules.sql');

/*
 * Review probes (fail until fixed), the tag rules migration's conversion:
 *  - a budget item tagged by hand with a report root itself (kept as a hand tag) whose own
 *    transaction_auto_tag_id is a tag under that root: the budget items' INSERT has no NOT EXISTS
 *    for the root (the transactions' has), so it violates idx_taggings_one_tag_per_report_namespace
 *    (23505) and the whole migration fails;
 *  - a merchant's (or a budget item's) auto tag that is a report root becomes a rule whose tag is a
 *    report root, which create/update refuse (TAG_RULE_ROOT_TAG): such a rule can't be saved again.
 */
const describeDb = ownerUrl ? describe : describe.skip;
describeDb('the tag rules migration, at the edges of the old tags', () => {
  let tenant: TestTenant;
  let owner: Pool;
  const [up, down] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    tenant = await createTestTenant('review3 conversion');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });
  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
  });

  async function inRolledBack(fn: (q: <T extends object = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>, client: PoolClient) => Promise<void>) {
    const client: PoolClient = await owner.connect();
    const q = async <T extends object = Record<string, unknown>>(text: string, params: unknown[] = []) => (await client.query<T>(text, params)).rows;
    try {
      await client.query('BEGIN');
      await rollBackMigrationsAfter(client, '20261126040656');
      await client.query(down);
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
      await fn(q, client);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it('converts a budget item tagged with a report root itself, whose own auto tag is under that root, keeping its tag of the root', async () => {
    await inRolledBack(async (q, client) => {
      const id = async (text: string, params: unknown[] = []) => ((await q<{ id: number }>(text, params))[0] as { id: number }).id;
      const root = await id(`INSERT INTO tags (name, is_report_root) VALUES ('R', true) RETURNING id`);
      const child = await id(`INSERT INTO tags (name, parent_id) VALUES ('C', $1) RETURNING id`, [root]);
      const item = await id(`INSERT INTO budget_items (name, expense_type, type, transaction_auto_tag_id) VALUES ('I', 'Expense', 'Monthly', $1) RETURNING id`, [child]);
      await q(`INSERT INTO taggings (tag_id, taggable_type, taggable_id) VALUES ($1, 'budget_item', $2)`, [root, item]);
      let error: unknown = null;
      try {
        await client.query(up);
      } catch (err) {
        error = err;
      }
      expect({ code: (error as { code?: string } | null)?.code, constraint: (error as { constraint?: string } | null)?.constraint, msg: (error as Error | null)?.message }).toEqual({ code: undefined, constraint: undefined, msg: undefined });
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
      const tags = await q<{ tag_id: number; type: string }>(`SELECT tag_id, type FROM taggings WHERE taggable_type = 'budget_item' AND taggable_id = $1`, [item]);
      expect(tags).toEqual([{ tag_id: root, type: 'manual' }]);
    });
  });

  it("makes no rule of a merchant's auto tag that is a report root, and keeps the tags it gave by hand", async () => {
    await inRolledBack(async (q, client) => {
      const id = async (text: string, params: unknown[] = []) => ((await q<{ id: number }>(text, params))[0] as { id: number }).id;
      const root = await id(`INSERT INTO tags (name, is_report_root) VALUES ('R2', true) RETURNING id`);
      const shop = await id(`INSERT INTO merchants (name, transaction_auto_tag_id) VALUES ('Shop', $1) RETURNING id`, [root]);
      const account = await id(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`);
      const spent = await id(`INSERT INTO transactions (account_id, amount, transaction_date, type, merchant_id) VALUES ($1, -5, '2026-11-01', 'expense', $2) RETURNING id`, [account, shop]);
      await client.query(up);
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
      const rows = await q(`SELECT r.name, t.is_report_root FROM tag_rules r JOIN tags t ON t.id = r.tag_id WHERE r.tenant_id = $1`, [tenant.tenantId]);
      expect(rows).toEqual([]);
      expect(await q(`SELECT tag_id, type FROM taggings WHERE taggable_type = 'transaction' AND taggable_id = $1`, [spent])).toEqual([{ tag_id: root, type: 'manual' }]);
    });
  });
});
