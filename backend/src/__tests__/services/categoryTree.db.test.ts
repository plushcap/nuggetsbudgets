import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'kysely';
import { CategoryService } from '../../services/categories/CategoryService.js';
import { getDb, withTenant } from '../../db/withTenant.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import globalPool from '../../db.js';

/**
 * Categories go two levels deep, and the database holds it too, not only CategoryService: the
 * trigger trg_categories_two_levels refuses a parent that is a subcategory and a category with
 * subcategories getting a parent, chk_categories_not_own_parent a category under itself, the key
 * a parent of another ledger and the delete of a category with subcategories, and the unique index
 * a name twice among siblings (the top level being one set). Two moves at once that together
 * would make three levels are taken one after the other (the trigger's advisory lock), so the
 * second sees the first and is refused.
 */
describe('categories: the two-level tree in the database', () => {
  let tenant: TestTenant;
  let other: TestTenant;
  const service = new CategoryService();

  beforeAll(async () => {
    tenant = await createTestTenant('Category tree db');
    other = await createTestTenant('Category tree db (other ledger)');
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await other?.cleanup();
  });

  let seq = 0;
  const category = async (t: TestTenant, name: string, parentId: number | null = null) =>
    (await t.pool.query<{ id: number; uuid: string }>('INSERT INTO categories (name, icon, parent_id) VALUES ($1, $2, $3) RETURNING id, uuid', [
      `${name} ${++seq}`,
      'Tag',
      parentId,
    ])).rows[0]!;
  const fails = async (text: string, values: unknown[] = []) => {
    try {
      await tenant.pool.query(text, values);
    } catch (err) {
      return err as { code?: string; constraint?: string };
    }
    throw new Error(`expected the statement to fail: ${text}`);
  };

  it('refuses a third level, and a category with subcategories getting a parent', async () => {
    const top = await category(tenant, 'Top');
    const sub = await category(tenant, 'Sub', top.id);
    expect(await fails('INSERT INTO categories (name, icon, parent_id) VALUES ($1, $2, $3)', ['Third', 'Tag', sub.id])).toMatchObject({
      code: '23514',
      constraint: 'categories_two_levels',
    });
    const loner = await category(tenant, 'Loner');
    expect(await fails('UPDATE categories SET parent_id = $1 WHERE id = $2', [loner.id, top.id])).toMatchObject({
      code: '23514',
      constraint: 'categories_two_levels',
    });
  });

  it('refuses a category under itself, and two categories under each other in one statement', async () => {
    const self = await category(tenant, 'Self');
    expect(await fails('UPDATE categories SET parent_id = id WHERE id = $1', [self.id])).toMatchObject({ code: '23514' });
    const x = await category(tenant, 'X');
    const y = await category(tenant, 'Y');
    expect(
      await fails('UPDATE categories SET parent_id = CASE id WHEN $1::int THEN $2::int ELSE $1::int END WHERE id IN ($1, $2)', [x.id, y.id])
    ).toMatchObject({ code: '23514', constraint: 'categories_two_levels' });
  });

  it("refuses a parent of another ledger's", async () => {
    const theirs = await category(other, 'Theirs');
    expect(await fails('INSERT INTO categories (name, icon, parent_id) VALUES ($1, $2, $3)', ['Mine', 'Tag', theirs.id])).toMatchObject({
      code: '23503',
    });
  });

  it('refuses deleting a category with subcategories', async () => {
    const top = await category(tenant, 'Kept top');
    await category(tenant, 'Kept sub', top.id);
    expect(await fails('DELETE FROM categories WHERE id = $1', [top.id])).toMatchObject({ code: '23503', constraint: 'categories_parent_id_fkey' });
  });

  it('keeps names unique among siblings: the top level, and each parent', async () => {
    const top = await category(tenant, 'Names');
    await tenant.pool.query('INSERT INTO categories (name, icon) VALUES ($1, $2)', ['Same top', 'Tag']);
    expect(await fails('INSERT INTO categories (name, icon) VALUES ($1, $2)', [' same TOP', 'Tag'])).toMatchObject({
      code: '23505',
      constraint: 'uq_categories_tenant_parent_name_key',
    });
    await tenant.pool.query('INSERT INTO categories (name, icon, parent_id) VALUES ($1, $2, $3)', ['Same top', 'Tag', top.id]);
    expect(await fails('INSERT INTO categories (name, icon, parent_id) VALUES ($1, $2, $3)', ['same top', 'Tag', top.id])).toMatchObject({
      code: '23505',
    });
  });

  const waitUntilBlockedBy = async (pid: number) => {
    for (let i = 0; i < 400; i += 1) {
      const { rows } = await globalPool.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))`, [pid]);
      if ((rows[0]?.n ?? 0) > 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return false;
  };

  /** `first` runs and holds its transaction open; `second` runs meanwhile, and once it waits on `first`, `first` commits. */
  async function race(first: () => Promise<unknown>, second: () => Promise<unknown>) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let firstPid!: (pid: number) => void;
    const firstPidKnown = new Promise<number>((resolve) => (firstPid = resolve));
    const held = withTenant(tenant.tenantId, async () => {
      await first();
      const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(getDb());
      firstPid(rows[0]!.pid);
      await released;
    });
    const pid = await firstPidKnown;
    const outcome = withTenant(tenant.tenantId, second)
      .then(() => ({ err: undefined }))
      .catch((err: { status?: number; code?: string }) => ({ err }));
    const blocked = await Promise.race([waitUntilBlockedBy(pid), outcome.then(() => false)]);
    release();
    await held;
    return { blocked, ...(await outcome) };
  }

  it('takes two moves that together make three levels one after the other, and refuses the second (the service)', async () => {
    const a = await category(tenant, 'Race A');
    const b = await category(tenant, 'Race B');
    const c = await category(tenant, 'Race C');
    const named = async (id: number) => (await tenant.pool.query<{ name: string; uuid: string }>('SELECT name, uuid FROM categories WHERE id = $1', [id])).rows[0]!;
    const [an, bn, cn] = [await named(a.id), await named(b.id), await named(c.id)];
    // A under B, while B goes under C.
    const { blocked, err } = await race(
      () => service.update(an.uuid, { name: an.name, icon: 'Tag', parent_uuid: bn.uuid }),
      () => service.update(bn.uuid, { name: bn.name, icon: 'Tag', parent_uuid: cn.uuid })
    );
    expect(blocked).toBe(true);
    expect(err).toMatchObject({ status: 409, code: 'CATEGORY_HAS_SUBCATEGORIES' });
    const { rows } = await tenant.pool.query('SELECT id, parent_id FROM categories WHERE id = ANY($1) ORDER BY id', [[a.id, b.id, c.id]]);
    expect(rows).toEqual([
      { id: a.id, parent_id: b.id },
      { id: b.id, parent_id: null },
      { id: c.id, parent_id: null },
    ]);
  });

  it('refuses the second of two moves at once in the database alone, without the service', async () => {
    const a = await category(tenant, 'Raw A');
    const b = await category(tenant, 'Raw B');
    const c = await category(tenant, 'Raw C');
    const { blocked, err } = await race(
      () => sql`UPDATE categories SET parent_id = ${b.id} WHERE id = ${a.id}`.execute(getDb()),
      () => sql`UPDATE categories SET parent_id = ${c.id} WHERE id = ${b.id}`.execute(getDb())
    );
    expect(blocked).toBe(true);
    expect(err).toMatchObject({ code: '23514' });
    const { rows } = await tenant.pool.query('SELECT parent_id FROM categories WHERE id = $1', [b.id]);
    expect(rows[0].parent_id).toBeNull();
  });

  it('refuses a parent set in a REPEATABLE READ transaction, whose snapshot the lock can’t refresh', async () => {
    const top = await category(tenant, 'Snapshot top');
    const loner = await category(tenant, 'Snapshot loner');
    const client = await tenant.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await expect(client.query('UPDATE categories SET parent_id = $1 WHERE id = $2', [top.id, loner.id])).rejects.toMatchObject({
        code: '23514',
        constraint: 'categories_two_levels',
      });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    // In READ COMMITTED, the same move is taken.
    await tenant.pool.query('UPDATE categories SET parent_id = $1 WHERE id = $2', [top.id, loner.id]);
  });
});
