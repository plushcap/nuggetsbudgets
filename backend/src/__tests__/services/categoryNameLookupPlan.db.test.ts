import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import pg from 'pg';
import { CategoryService } from '../../services/categories/CategoryService.js';
import { withTenant } from '../../db/withTenant.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * The check a category write makes of its name, under RLS. It filtered on
 * lower(btrim(name)), which isn't leakproof, so Postgres ran it only above the tenant policy:
 * the unique index on that expression served no lookup, and the check read every category of
 * the ledger. It is an = on the stored name_key and on parent_id (or parent_id IS NULL at the
 * top level) now, which the unique (tenant_id, parent_id, name_key) index serves. The service's
 * own statements are caught as they are sent and explained as the app role, in the ledger, with
 * sequential scans off (a small table is read whole anyway), over a ledger with a few hundred
 * categories, analyzed: on an empty, unanalyzed table every index costs the same, and the plan
 * says nothing.
 */
describe("CategoryService's name check under RLS", () => {
  let tenant: TestTenant;

  let parentUuid: string;

  beforeAll(async () => {
    tenant = await createTestTenant('Category name lookup plan');
    const { rows } = await tenant.pool.query<{ id: number; uuid: string }>(`INSERT INTO categories (name, icon) VALUES ('Plan parent', 'Tag') RETURNING id, uuid`);
    parentUuid = rows[0]!.uuid;
    await tenant.pool.query(`INSERT INTO categories (name, icon) SELECT 'Top ' || g, 'Tag' FROM generate_series(1, 200) g`);
    await tenant.pool.query(`INSERT INTO categories (name, icon, parent_id) SELECT 'Sub ' || g, 'Tag', $1 FROM generate_series(1, 200) g`, [rows[0]!.id]);
    const owner = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL || process.env.DATABASE_URL });
    await owner.connect();
    try {
      await owner.query('ANALYZE categories');
    } finally {
      await owner.end();
    }
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await tenant?.cleanup();
  });

  /** The name checks `write` sends: the statements on categories that select id by name_key. */
  async function nameChecks(write: () => Promise<unknown>) {
    const sent: Array<{ text: string; values: unknown[] }> = [];
    const query = pg.Client.prototype.query as (this: pg.Client, ...args: unknown[]) => unknown;
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: pg.Client, ...args: unknown[]) {
      const [text, values] = args;
      if (typeof text === 'string' && /from "categories"/i.test(text) && /select "id"/i.test(text) && /name_key/.test(text)) {
        sent.push({ text, values: (values as unknown[]) ?? [] });
      }
      return query.apply(this, args);
    } as typeof pg.Client.prototype.query);
    try {
      await withTenant(tenant.tenantId, write);
    } finally {
      vi.restoreAllMocks();
    }
    return sent;
  }

  async function planOf(check: { text: string; values: unknown[] }) {
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_seqscan = off');
      const { rows } = await client.query<{ 'QUERY PLAN': string }>(`EXPLAIN ${check.text}`, check.values);
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it('looks a top-level name up through the unique index, not by reading the ledger', async () => {
    const [check] = await nameChecks(() => new CategoryService().create({ name: ' Plan Check ', icon: 'FolderOpen' }));
    expect(check, 'the name check').toBeDefined();
    const plan = await planOf(check!);
    expect(plan).toMatch(/Index Cond: .*parent_id IS NULL.*name_key/);
    expect(plan).not.toMatch(/Filter: .*name/);
  });

  it("looks a subcategory's name up among its siblings through the same index", async () => {
    const [check] = await nameChecks(() => new CategoryService().create({ name: 'Plan Sub', icon: 'FolderOpen', parent_uuid: parentUuid }));
    expect(check, 'the name check').toBeDefined();
    const plan = await planOf(check!);
    expect(plan).toMatch(/Index Cond: .*parent_id = .*name_key/);
    expect(plan).not.toMatch(/Filter: .*name/);
  });
});
