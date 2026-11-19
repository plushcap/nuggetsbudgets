import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { categoryListResponseSchema, categoryResponseSchema } from '@nuggets/shared';
import { createCategoriesRoutes } from '../categories.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * Categories two levels deep (/api/categories): a subcategory goes under a top-level category,
 * never under another subcategory; a category with subcategories can't become one or be deleted;
 * a category can't go under itself or its own subcategory; and a name is unique among its
 * siblings only. Each refusal is a coded answer that writes nothing. The list answers the tree in
 * display order with each category's parent and budget item count.
 */
describe('categories: subcategories through the API', () => {
  let a: TestTenant;
  let b: TestTenant;
  let appA: Express;
  let appB: Express;

  const appFor = (tenant: TestTenant): Express => {
    const app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/categories', createCategoriesRoutes());
    return app;
  };

  beforeAll(async () => {
    a = await createTestTenant('Category tree A');
    b = await createTestTenant('Category tree B');
    appA = appFor(a);
    appB = appFor(b);
  });

  afterAll(async () => {
    await Promise.all([a?.cleanup(), b?.cleanup()]);
  });

  let seq = 0;
  const unique = (label: string) => `${label} ${++seq}`;
  const create = async (app: Express, body: Record<string, unknown>) => request(app).post('/api/categories').send({ icon: 'Tag', ...body });
  /** A category made through the API, which must succeed. */
  const made = async (app: Express, name: string, parentUuid?: string) => {
    const res = await create(app, { name, ...(parentUuid ? { parent_uuid: parentUuid } : {}) });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return categoryResponseSchema.parse(res.body);
  };
  const put = (app: Express, uuid: string, body: Record<string, unknown>) => request(app).put(`/api/categories/${uuid}`).send({ icon: 'Tag', ...body });
  const parentOf = async (tenant: TestTenant, uuid: string) =>
    (await tenant.pool.query<{ parent_uuid: string | null }>(
      'SELECT p.uuid AS parent_uuid FROM categories c LEFT JOIN categories p ON p.id = c.parent_id WHERE c.uuid = $1',
      [uuid]
    )).rows[0]?.parent_uuid;
  const tree = async (tenant: TestTenant) => (await tenant.pool.query('SELECT id, name, parent_id FROM categories ORDER BY id')).rows;

  it('creates a subcategory under a top-level category, and answers its parent', async () => {
    const home = await made(appA, unique('Home'));
    expect(home.parent_uuid).toBeNull();
    const utilities = await made(appA, 'Utilities', home.uuid);
    expect(utilities.parent_uuid).toBe(home.uuid);
    expect(utilities.budget_item_count).toBe(0);
    expect(await parentOf(a, utilities.uuid)).toBe(home.uuid);
  });

  it('refuses a subcategory under a subcategory (two levels only), writing nothing', async () => {
    const top = await made(appA, unique('Top'));
    const sub = await made(appA, 'Sub', top.uuid);
    const before = await tree(a);
    const res = await create(appA, { name: 'Too deep', parent_uuid: sub.uuid });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CATEGORY_PARENT_IS_SUBCATEGORY');
    expect(await tree(a)).toEqual(before);
  });

  it("refuses a parent that is another ledger's, or none, as INVALID_REFERENCE on parent_uuid", async () => {
    const theirs = await made(appB, unique('Theirs'));
    for (const parent of [theirs.uuid, '019a3b2c-1d2e-7f00-8a00-00000000ffff']) {
      const res = await create(appA, { name: unique('Mine'), parent_uuid: parent });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'parent_uuid' });
    }
    const bad = await create(appA, { name: unique('Mine'), parent_uuid: 'not-a-uuid' });
    expect(bad.status).toBe(400);
  });

  describe('names are unique among siblings', () => {
    it('lets "Other" be under two parents, and beside a top-level "Other"', async () => {
      const food = await made(appA, unique('Food'));
      const fun = await made(appA, unique('Fun'));
      const name = unique('Other');
      await made(appA, name, food.uuid);
      await made(appA, name, fun.uuid);
      await made(appA, name);
    });

    it('refuses the same name twice under one parent, ignoring case and spaces', async () => {
      const car = await made(appA, unique('Car'));
      const name = unique('Fuel');
      await made(appA, name, car.uuid);
      const res = await create(appA, { name: `  ${name.toUpperCase()} `, parent_uuid: car.uuid });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('Category exists');
    });

    it('refuses the same top-level name twice', async () => {
      const name = unique('Twice');
      await made(appA, name);
      const res = await create(appA, { name: name.toLowerCase() });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('Category exists');
    });

    it('refuses a move to where a sibling has its name, writing nothing', async () => {
      const name = unique('Clash');
      await made(appA, name);
      const parent = await made(appA, unique('Parent'));
      const child = await made(appA, name, parent.uuid);
      const res = await put(appA, child.uuid, { name, parent_uuid: null });
      expect(res.status).toBe(409);
      expect(await parentOf(a, child.uuid)).toBe(parent.uuid);
    });

    it("lets a category change its own name's case where it is", async () => {
      const parent = await made(appA, unique('Case parent'));
      const child = await made(appA, 'lower', parent.uuid);
      const res = await put(appA, child.uuid, { name: 'LOWER' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ name: 'LOWER', parent_uuid: parent.uuid });
    });
  });

  describe('moving', () => {
    it('moves a subcategory to another top-level category, and to the top level', async () => {
      const from = await made(appA, unique('From'));
      const to = await made(appA, unique('To'));
      const sub = await made(appA, unique('Moving'), from.uuid);
      const moved = await put(appA, sub.uuid, { name: sub.name, parent_uuid: to.uuid });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      expect(moved.body.parent_uuid).toBe(to.uuid);
      const top = await put(appA, sub.uuid, { name: sub.name, parent_uuid: null });
      expect(top.status).toBe(200);
      expect(top.body.parent_uuid).toBeNull();
      expect(await parentOf(a, sub.uuid)).toBeNull();
    });

    it('makes a top-level category without subcategories a subcategory', async () => {
      const parent = await made(appA, unique('New parent'));
      const loner = await made(appA, unique('Loner'));
      const res = await put(appA, loner.uuid, { name: loner.name, parent_uuid: parent.uuid });
      expect(res.status).toBe(200);
      expect(await parentOf(a, loner.uuid)).toBe(parent.uuid);
    });

    it('keeps the parent when a PUT leaves parent_uuid out', async () => {
      const parent = await made(appA, unique('Kept'));
      const sub = await made(appA, unique('Stays'), parent.uuid);
      const res = await put(appA, sub.uuid, { name: `${sub.name} renamed`, notes: 'n' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ parent_uuid: parent.uuid, notes: 'n' });
    });

    it("refuses moving a category with subcategories under another, writing nothing", async () => {
      const parent = await made(appA, unique('Has subs'));
      await made(appA, 'A sub', parent.uuid);
      const other = await made(appA, unique('Other top'));
      const before = await tree(a);
      const res = await put(appA, parent.uuid, { name: parent.name, parent_uuid: other.uuid });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('CATEGORY_HAS_SUBCATEGORIES');
      expect(await tree(a)).toEqual(before);
    });

    it('refuses a category under itself, in any case of its uuid', async () => {
      const self = await made(appA, unique('Self'));
      for (const parent of [self.uuid, self.uuid.toUpperCase()]) {
        const res = await put(appA, self.uuid, { name: self.name, parent_uuid: parent });
        expect(res.status, JSON.stringify(res.body)).toBe(400);
        expect(res.body.code).toBe('CATEGORY_OWN_PARENT');
      }
      expect(await parentOf(a, self.uuid)).toBeNull();
    });

    it('refuses a category under its own subcategory (a cycle)', async () => {
      const parent = await made(appA, unique('Cycle top'));
      const child = await made(appA, 'Cycle child', parent.uuid);
      const before = await tree(a);
      const res = await put(appA, parent.uuid, { name: parent.name, parent_uuid: child.uuid });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('CATEGORY_CYCLE');
      expect(await tree(a)).toEqual(before);
    });

    it('refuses a move under a subcategory', async () => {
      const top = await made(appA, unique('Deep top'));
      const sub = await made(appA, 'Deep sub', top.uuid);
      const loner = await made(appA, unique('Deep loner'));
      const res = await put(appA, loner.uuid, { name: loner.name, parent_uuid: sub.uuid });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('CATEGORY_PARENT_IS_SUBCATEGORY');
    });

    it("refuses a move under another ledger's category, and can't reach another ledger's category", async () => {
      const theirs = await made(appB, unique('Their top'));
      const mine = await made(appA, unique('My loner'));
      const res = await put(appA, mine.uuid, { name: mine.name, parent_uuid: theirs.uuid });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ code: 'INVALID_REFERENCE', field: 'parent_uuid' });
      const reach = await put(appA, theirs.uuid, { name: 'Hijacked' });
      expect(reach.status).toBe(404);
    });
  });

  describe('deleting', () => {
    it('refuses a category with subcategories, and deletes it once they are moved out', async () => {
      const parent = await made(appA, unique('Delete parent'));
      const sub = await made(appA, 'Delete sub', parent.uuid);
      const refused = await request(appA).delete(`/api/categories/${parent.uuid}`).query({ move_to: 'none' });
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('CATEGORY_HAS_SUBCATEGORIES');
      expect(await parentOf(a, sub.uuid)).toBe(parent.uuid);

      expect((await put(appA, sub.uuid, { name: sub.name, parent_uuid: null })).status).toBe(200);
      expect((await request(appA).delete(`/api/categories/${parent.uuid}`)).status).toBe(204);
    });

    it('deletes a subcategory, moving its budget items to its parent', async () => {
      const parent = await made(appA, unique('Item parent'));
      const sub = await made(appA, 'Item sub', parent.uuid);
      const { rows } = await a.pool.query<{ id: number }>(
        "INSERT INTO budget_items (name, expense_type, rollover, category_id) VALUES ($1, 'Expense', false, $2) RETURNING id",
        [unique('Item'), sub.id]
      );
      const res = await request(appA).delete(`/api/categories/${sub.uuid}`).query({ move_to: parent.uuid });
      expect(res.status).toBe(204);
      const after = await a.pool.query('SELECT category_id FROM budget_items WHERE id = $1', [rows[0]!.id]);
      expect(after.rows[0].category_id).toBe(parent.id);
    });
  });

  it('lists the tree in display order, with parents and budget item counts', async () => {
    const tenant = await createTestTenant('Category tree list');
    try {
      const app = appFor(tenant);
      await made(app, 'Zoo');
      const home = await made(app, 'Home');
      await made(app, 'Yard', home.uuid);
      const bills = await made(app, 'Bills', home.uuid);
      await made(app, 'Art');
      for (const categoryId of [bills.id, bills.id, home.id]) {
        await tenant.pool.query("INSERT INTO budget_items (name, expense_type, rollover, category_id) VALUES ($1, 'Expense', false, $2)", [
          unique('Counted'),
          categoryId,
        ]);
      }
      const res = await request(app).get('/api/categories');
      expect(res.status).toBe(200);
      const list = categoryListResponseSchema.parse(res.body);
      expect(list.map((c) => [c.name, c.parent_uuid, c.budget_item_count])).toEqual([
        ['Art', null, 0],
        ['Home', null, 1],
        ['Bills', home.uuid, 2],
        ['Yard', home.uuid, 0],
        ['Zoo', null, 0],
      ]);
      expect(list.some((c) => 'priority' in c)).toBe(false);
    } finally {
      await tenant.cleanup();
    }
  });

  it("doesn't list another ledger's categories", async () => {
    const theirs = await made(appB, unique('Only theirs'));
    const res = await request(appA).get('/api/categories');
    expect(res.body.map((c: { uuid: string }) => c.uuid)).not.toContain(theirs.uuid);
  });
});
