import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.hoisted(() => {
  process.env.LOG_LEVEL ??= 'silent';
});

import request from 'supertest';
import express, { Express } from 'express';
import { createBudgetRoutes } from '../budgets.js';
import { rejectMalformedIds } from '../../middleware/routeParams.js';
import { requestScope } from '../../middleware/requestScope.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * A reorder of a budget item's rules (PUT …/items/:uuid/matching-rule-order) and a pause or
 * resume of several rules (PUT …/item-matching-rules/bulk/active) lock the rules they write in
 * the same order (id) and mode (FOR NO KEY UPDATE): run together on rules they share, one waits
 * for the other, never a deadlock, and neither waits for a bank sync holding the rules it
 * matched (FOR KEY SHARE).
 */
describe('Budget rules: a reorder and a bulk pause at once', () => {
  let a: TestTenant;
  let app: Express;
  let item: { id: number; uuid: string };
  let other: { id: number; uuid: string };
  const rules: Array<{ id: number; uuid: string }> = [];
  let otherRule: { id: number; uuid: string };

  const one = async <T = { id: number; uuid: string }>(text: string, params: unknown[] = []) => (await a.pool.query(text, params)).rows[0] as T;
  const reorder = (uuids: string[]) => request(app).put(`/api/budgets/items/${item.uuid}/matching-rule-order`).send({ rule_uuids: uuids });
  const bulk = (uuids: string[], isActive: boolean) => request(app).put('/api/budgets/item-matching-rules/bulk/active').send({ rule_uuids: uuids, is_active: isActive });

  beforeAll(async () => {
    a = await createTestTenant('Rule reorder and bulk pause at once');
    app = express();
    app.use(express.json());
    app.use(requestScope);
    app.use(a.context());
    app.use('/api/budgets', rejectMalformedIds(createBudgetRoutes()));
    item = await one(`INSERT INTO budget_items (name, expense_type) VALUES ('Groceries', 'Expense') RETURNING id, uuid`);
    other = await one(`INSERT INTO budget_items (name, expense_type) VALUES ('Dining', 'Expense') RETURNING id, uuid`);
    for (const text of ['one', 'two', 'three', 'four', 'five', 'six']) {
      rules.push(await one(`INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text) VALUES ($1, 'contains', $2) RETURNING id, uuid`, [item.id, text]));
    }
    otherRule = await one(`INSERT INTO budget_item_matching_rules (budget_item_id, method, matching_text) VALUES ($1, 'contains', 'seven') RETURNING id, uuid`, [other.id]);
  });

  afterAll(async () => {
    await a?.cleanup();
  });

  it('never deadlocks on the rules they share, and leaves them as one or the other wrote them', async () => {
    const uuids = rules.map((r) => r.uuid);
    const orders = [uuids, [...uuids].reverse(), [uuids[3], uuids[0], uuids[5], uuids[1], uuids[4], uuids[2]] as string[]];
    // Each bulk names rules of the item (in another order than their ids) and another item's.
    const sets = [[uuids[5], uuids[1], otherRule.uuid, uuids[3]], [uuids[4], uuids[0], uuids[2]], [otherRule.uuid, ...uuids]] as string[][];
    const statuses: number[] = [];
    const bodies: unknown[] = [];
    for (let round = 0; round < 40; round++) {
      const answers = await Promise.all([
        reorder(orders[round % orders.length] as string[]),
        bulk(sets[round % sets.length] as string[], round % 2 === 0 ? false : true),
        reorder(orders[(round + 1) % orders.length] as string[]),
        bulk(sets[(round + 1) % sets.length] as string[], round % 2 === 0),
      ]);
      for (const res of answers) {
        statuses.push(res.status);
        if (res.status !== 200) bodies.push(res.body);
      }
    }
    expect(bodies).toEqual([]);
    expect(new Set(statuses)).toEqual(new Set([200]));

    // The item's rules are all there, each with its own priority, in one of the orders sent.
    const { rows } = await a.pool.query<{ uuid: string; priority: number }>(
      'SELECT uuid, priority FROM budget_item_matching_rules WHERE budget_item_id = $1 ORDER BY priority ASC NULLS LAST, created_at, id',
      [item.id]
    );
    expect(new Set(rows.map((r) => r.priority)).size).toBe(uuids.length);
    expect(orders.map((o) => o.join())).toContain(rows.map((r) => r.uuid).join());
    // And a last pause reaches every rule it names, all or none.
    await bulk([otherRule.uuid, ...uuids], false).expect(200);
    const paused = await a.pool.query<{ is_active: boolean }>('SELECT is_active FROM budget_item_matching_rules WHERE budget_item_id IN ($1, $2)', [item.id, other.id]);
    expect(paused.rows.every((r) => r.is_active === false)).toBe(true);
  }, 120_000);

  it('neither waits for a bank sync holding the rules it matched', async () => {
    const sync = await a.pool.connect();
    try {
      await sync.query('BEGIN');
      // What the importer takes on the rules it matched, for the whole sync.
      await sync.query('SELECT id FROM budget_item_matching_rules WHERE budget_item_id IN ($1, $2) ORDER BY id FOR KEY SHARE', [item.id, other.id]);
      const started = Date.now();
      await reorder([...rules.map((r) => r.uuid)].reverse()).expect(200);
      await bulk([otherRule.uuid, ...rules.map((r) => r.uuid)], true).expect(200);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await sync.query('ROLLBACK');
      sync.release();
    }
  });
});
