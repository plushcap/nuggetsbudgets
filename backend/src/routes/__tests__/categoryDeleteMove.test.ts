import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { createCategoriesRoutes } from '../categories.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * Deleting a category budget items are in (DELETE /api/categories/:uuid?move_to=…): its items
 * move, in the same transaction as the delete, to another category of the ledger or (`none`)
 * to no category; exactly that category's items, nothing else. Without move_to it is refused
 * as before. A move_to that is the category itself, or another ledger's category, or none at
 * all, is a 400 INVALID_REFERENCE with nothing written.
 */
describe('deleting a category, moving its budget items', () => {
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
    a = await createTestTenant('Category move A');
    b = await createTestTenant('Category move B');
    appA = appFor(a);
    appB = appFor(b);
  });

  afterAll(async () => {
    await Promise.all([a?.cleanup(), b?.cleanup()]);
  });

  let seq = 0;
  const category = async (tenant: TestTenant, label: string) =>
    (await tenant.pool.query<{ id: number; uuid: string }>('INSERT INTO categories (name, icon) VALUES ($1, $2) RETURNING id, uuid', [
      `${label} ${Date.now()} ${++seq}`,
      'Tag',
    ])).rows[0];
  const item = async (tenant: TestTenant, categoryId: number | null) =>
    (await tenant.pool.query<{ id: number }>(
      "INSERT INTO budget_items (name, expense_type, rollover, category_id) VALUES ($1, 'Expense', false, $2) RETURNING id",
      [`Item ${Date.now()} ${++seq}`, categoryId]
    )).rows[0].id;
  /** Every budget item of the ledger and its category, and every category: what a refused delete must leave as it was. */
  const snapshot = async (tenant: TestTenant) => ({
    items: (await tenant.pool.query('SELECT id, category_id, updated_at FROM budget_items ORDER BY id')).rows,
    categories: (await tenant.pool.query('SELECT id, uuid FROM categories ORDER BY id')).rows,
  });
  const categoryOf = async (tenant: TestTenant, itemId: number) =>
    (await tenant.pool.query<{ category_id: number | null }>('SELECT category_id FROM budget_items WHERE id = $1', [itemId])).rows[0].category_id;
  const exists = async (tenant: TestTenant, uuid: string) =>
    (await tenant.pool.query('SELECT 1 FROM categories WHERE uuid = $1', [uuid])).rowCount === 1;

  it('still refuses to delete a category in use when move_to is not given', async () => {
    const food = await category(a, 'Food');
    await item(a, food.id);
    const before = await snapshot(a);
    const res = await request(appA).delete(`/api/categories/${food.uuid}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Category in use');
    expect(await snapshot(a)).toEqual(before);
  });

  it("moves exactly that category's items to the one named, then deletes it", async () => {
    const from = await category(a, 'From');
    const to = await category(a, 'To');
    const other = await category(a, 'Other');
    const moving = [await item(a, from.id), await item(a, from.id), await item(a, from.id)];
    const staying = await item(a, other.id);
    const alreadyIn = await item(a, to.id);
    const uncategorized = await item(a, null);

    const res = await request(appA).delete(`/api/categories/${from.uuid}`).query({ move_to: to.uuid });
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    for (const id of moving) expect(await categoryOf(a, id)).toBe(to.id);
    expect(await categoryOf(a, staying)).toBe(other.id);
    expect(await categoryOf(a, alreadyIn)).toBe(to.id);
    expect(await categoryOf(a, uncategorized)).toBeNull();
    expect(await exists(a, from.uuid)).toBe(false);
    expect(await exists(a, to.uuid)).toBe(true);
  });

  it('with move_to=none leaves its items without a category, then deletes it', async () => {
    const from = await category(a, 'To none');
    const other = await category(a, 'Untouched');
    const moving = [await item(a, from.id), await item(a, from.id)];
    const staying = await item(a, other.id);

    const res = await request(appA).delete(`/api/categories/${from.uuid}?move_to=none`);
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    for (const id of moving) expect(await categoryOf(a, id)).toBeNull();
    expect(await categoryOf(a, staying)).toBe(other.id);
    expect(await exists(a, from.uuid)).toBe(false);
  });

  it('deletes an unused category with or without move_to', async () => {
    const unused = await category(a, 'Unused');
    const target = await category(a, 'Target of nothing');
    expect((await request(appA).delete(`/api/categories/${unused.uuid}`).query({ move_to: target.uuid })).status).toBe(204);
    expect(await exists(a, unused.uuid)).toBe(false);
    const plain = await category(a, 'Plain');
    expect((await request(appA).delete(`/api/categories/${plain.uuid}`)).status).toBe(204);
    expect(await exists(a, plain.uuid)).toBe(false);
  });

  it('refuses moving the items to the category itself, in any case of its uuid, writing nothing', async () => {
    const self = await category(a, 'Self');
    await item(a, self.id);
    const before = await snapshot(a);
    for (const moveTo of [self.uuid, self.uuid.toUpperCase()]) {
      const res = await request(appA).delete(`/api/categories/${self.uuid}`).query({ move_to: moveTo });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(res.body.code).toBe('INVALID_REFERENCE');
      expect(res.body.field).toBe('move_to');
    }
    expect(await snapshot(a)).toEqual(before);
  });

  it("refuses another ledger's category, or one that isn't there, as INVALID_REFERENCE, writing nothing in either ledger", async () => {
    const mine = await category(a, 'Mine');
    await item(a, mine.id);
    const theirs = await category(b, 'Theirs');
    await item(b, theirs.id);
    const [beforeA, beforeB] = [await snapshot(a), await snapshot(b)];

    const toTheirs = await request(appA).delete(`/api/categories/${mine.uuid}`).query({ move_to: theirs.uuid });
    expect(toTheirs.status, JSON.stringify(toTheirs.body)).toBe(400);
    expect(toTheirs.body.code).toBe('INVALID_REFERENCE');
    const toNothing = await request(appA).delete(`/api/categories/${mine.uuid}`).query({ move_to: '00000000-0000-4000-8000-000000000000' });
    expect(toNothing.status).toBe(400);
    expect(toNothing.body.code).toBe('INVALID_REFERENCE');
    // The same answer for both: nothing says another ledger's category is there.
    expect(toTheirs.body.error).toBe(toNothing.body.error);
    expect(toTheirs.body.message).toBe(toNothing.body.message);

    // B can't delete A's category either, moving its items to its own.
    const fromB = await request(appB).delete(`/api/categories/${mine.uuid}`).query({ move_to: theirs.uuid });
    expect(fromB.status).toBe(404);

    expect(await snapshot(a)).toEqual(beforeA);
    expect(await snapshot(b)).toEqual(beforeB);
  });

  it('refuses a move_to that is neither a uuid nor none', async () => {
    const odd = await category(a, 'Odd');
    await item(a, odd.id);
    const before = await snapshot(a);
    for (const moveTo of ['nothing', '12', "' OR 1=1 --"]) {
      const res = await request(appA).delete(`/api/categories/${odd.uuid}`).query({ move_to: moveTo });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    }
    // Sent twice, it is a list: refused too.
    const twice = await request(appA).delete(`/api/categories/${odd.uuid}?move_to=none&move_to=none`);
    expect(twice.status).toBe(400);
    expect(await snapshot(a)).toEqual(before);
  });
});
