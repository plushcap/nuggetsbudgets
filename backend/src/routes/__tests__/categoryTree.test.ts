import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { categoryListResponseSchema, categoryResponseSchema } from '@nuggets/shared';
import { createCategoriesRoutes } from '../categories.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * Categories four levels deep (/api/categories): a category goes under any category above the
 * fourth level, and moves with every category below it, but none goes past the fourth level (its
 * own subtree counted); a category can't go under itself or a category below it; one with
 * subcategories can't be deleted; and a name is unique among its siblings only. Each refusal is a
 * coded answer that writes nothing. The list answers the tree in display order with each
 * category's parent, level, side and budget item count.
 */
describe('categories: the four-level tree through the API', () => {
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
  /** `depth` categories made through the API, each under the one before it: levels 1 to `depth`. */
  const chain = async (app: Express, label: string, depth: number) => {
    const out = [await made(app, unique(label))];
    for (let level = 2; level <= depth; level += 1) out.push(await made(app, `${label} ${level}`, out[level - 2]!.uuid));
    return out;
  };
  const put = (app: Express, uuid: string, body: Record<string, unknown>) => request(app).put(`/api/categories/${uuid}`).send({ icon: 'Tag', ...body });
  const parentOf = async (tenant: TestTenant, uuid: string) =>
    (await tenant.pool.query<{ parent_uuid: string | null }>(
      'SELECT p.uuid AS parent_uuid FROM categories c LEFT JOIN categories p ON p.id = c.parent_id WHERE c.uuid = $1',
      [uuid]
    )).rows[0]?.parent_uuid;
  const tree = async (tenant: TestTenant) => (await tenant.pool.query('SELECT id, name, parent_id FROM categories ORDER BY id')).rows;
  /** The level the list answers for each of `uuids`. */
  const levelsOf = async (app: Express, uuids: string[]) => {
    const list = categoryListResponseSchema.parse((await request(app).get('/api/categories')).body);
    return uuids.map((uuid) => list.find((c) => c.uuid === uuid)?.level);
  };

  it('creates a subcategory under a top-level category, and answers its parent, level and side', async () => {
    const home = await made(appA, unique('Home'));
    expect(home).toMatchObject({ parent_uuid: null, level: 1, designation: 'expense', side: 'expense' });
    const utilities = await made(appA, 'Utilities', home.uuid);
    expect(utilities).toMatchObject({ parent_uuid: home.uuid, level: 2, designation: null, side: 'expense' });
    expect(utilities.budget_item_count).toBe(0);
    expect(await parentOf(a, utilities.uuid)).toBe(home.uuid);
  });

  it('creates categories down to the fourth level, and refuses a fifth, writing nothing', async () => {
    const levels = await chain(appA, 'Level', 4);
    expect(levels.map((c) => c.level)).toEqual([1, 2, 3, 4]);
    expect(await parentOf(a, levels[3]!.uuid)).toBe(levels[2]!.uuid);
    const before = await tree(a);
    const res = await create(appA, { name: 'Too deep', parent_uuid: levels[3]!.uuid });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'CATEGORY_TOO_DEEP', field: 'parent_uuid' });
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
      expect(top.body).toMatchObject({ parent_uuid: null, level: 1 });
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

    it('moves a category under a subcategory, down to the fourth level', async () => {
      const [top, sub] = await chain(appA, 'Deep', 2);
      const loner = await made(appA, unique('Deep loner'));
      const third = await put(appA, loner.uuid, { name: loner.name, parent_uuid: sub!.uuid });
      expect(third.status, JSON.stringify(third.body)).toBe(200);
      expect(third.body).toMatchObject({ parent_uuid: sub!.uuid, level: 3, side: 'expense' });
      const other = await made(appA, unique('Deep other'));
      const fourth = await put(appA, other.uuid, { name: other.name, parent_uuid: loner.uuid });
      expect(fourth.status, JSON.stringify(fourth.body)).toBe(200);
      expect(fourth.body).toMatchObject({ parent_uuid: loner.uuid, level: 4 });
      expect(await levelsOf(appA, [top!.uuid, sub!.uuid, loner.uuid, other.uuid])).toEqual([1, 2, 3, 4]);
    });

    it('moves a category with every category below it, and refuses a move that would put any of them past the fourth level, writing nothing', async () => {
      // A branch three levels high: it fits under a top-level category, not under a subcategory.
      const branch = await chain(appA, 'Branch', 3);
      const top = await made(appA, unique('Branch top'));
      const moved = await put(appA, branch[0]!.uuid, { name: branch[0]!.name, parent_uuid: top.uuid });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      expect(moved.body).toMatchObject({ parent_uuid: top.uuid, level: 2, designation: null });
      expect(await parentOf(a, branch[1]!.uuid)).toBe(branch[0]!.uuid);
      expect(await levelsOf(appA, branch.map((c) => c.uuid))).toEqual([2, 3, 4]);

      const [, deepSub] = await chain(appA, 'Too deep for the branch', 2);
      const before = await tree(a);
      const res = await put(appA, branch[0]!.uuid, { name: branch[0]!.name, parent_uuid: deepSub!.uuid });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'CATEGORY_TOO_DEEP', field: 'parent_uuid' });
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

    it('refuses a category under a category below it (a cycle): its subcategory, or one further down', async () => {
      const [top, child, grandchild] = await chain(appA, 'Cycle', 3);
      const before = await tree(a);
      for (const under of [child!, grandchild!]) {
        const res = await put(appA, top!.uuid, { name: top!.name, parent_uuid: under.uuid });
        expect(res.status, JSON.stringify(res.body)).toBe(409);
        expect(res.body).toMatchObject({ code: 'CATEGORY_CYCLE', field: 'parent_uuid' });
      }
      expect(await tree(a)).toEqual(before);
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

  it('lists the tree in display order, with parents, levels, sides and budget item counts', async () => {
    const tenant = await createTestTenant('Category tree list');
    try {
      const app = appFor(tenant);
      await made(app, 'Zoo');
      const home = await made(app, 'Home');
      await made(app, 'Yard', home.uuid);
      const bills = await made(app, 'Bills', home.uuid);
      const water = await made(app, 'Water', bills.uuid);
      await made(app, 'Meter', water.uuid);
      const art = await create(app, { name: 'Art', designation: 'income' });
      expect(art.status, JSON.stringify(art.body)).toBe(201);
      for (const categoryId of [bills.id, bills.id, home.id]) {
        await tenant.pool.query("INSERT INTO budget_items (name, expense_type, rollover, category_id) VALUES ($1, 'Expense', false, $2)", [
          unique('Counted'),
          categoryId,
        ]);
      }
      const res = await request(app).get('/api/categories');
      expect(res.status).toBe(200);
      const list = categoryListResponseSchema.parse(res.body);
      expect(list.map((c) => [c.name, c.parent_uuid, c.level, c.side, c.budget_item_count])).toEqual([
        ['Art', null, 1, 'income', 0],
        ['Home', null, 1, 'expense', 1],
        ['Bills', home.uuid, 2, 'expense', 2],
        ['Water', bills.uuid, 3, 'expense', 0],
        ['Meter', water.uuid, 4, 'expense', 0],
        ['Yard', home.uuid, 2, 'expense', 0],
        ['Zoo', null, 1, 'expense', 0],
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
