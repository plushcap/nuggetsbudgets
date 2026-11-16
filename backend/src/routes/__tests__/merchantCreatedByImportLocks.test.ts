import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { type Express } from 'express';
import { createAnnotationsRoutes } from '../annotations.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * The mark on a merchant the import created (merchants.created_by_import) is cleared by a
 * trigger as anything a person points at it is written (merchants_referenced_clear_created_by_import):
 * the trigger updates the merchant's row, and holds it until the write commits (FOR NO KEY
 * UPDATE, where a reference's own lock, FOR KEY SHARE, waits for no other). It does so only
 * while the mark is set: once it is clear, the merchant's row is never written again, so the
 * tables' ordinary writes cost no row write and wait for nobody, and no write that points at
 * several merchants at once (a manual resolve of their notes) meets such a lock.
 */
describe('the import-created mark’s triggers and locks', () => {
  let app: Express;
  let tenant: TestTenant;

  beforeAll(async () => {
    tenant = await createTestTenant('Import-created mark locks');
    app = express();
    app.use(express.json());
    app.use(tenant.context());
    app.use('/api/annotations', createAnnotationsRoutes());
  });

  afterAll(async () => {
    await tenant?.cleanup();
  });

  const query = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await tenant.pool.query(text, params)).rows as T[];
  const importMade = async (name: string) =>
    (await query<{ id: number }>(`INSERT INTO merchants (name, notes, created_by_import) VALUES ($1, 'Auto-created from import', true) RETURNING id`, [name]))[0]!.id;
  const thread = async (merchantId: number, body: string) =>
    (await query<{ id: number; uuid: string }>(`INSERT INTO annotations (subject_type, subject_id, kind, body) VALUES ('merchant', $1, 'question', $2) RETURNING id, uuid`, [merchantId, body]))[0]!;
  const flagOf = async (merchantId: number) => (await query<{ f: boolean }>('SELECT created_by_import AS f FROM merchants WHERE id = $1', [merchantId]))[0]!.f;

  it('a note thread on an import-created merchant clears its mark as it is written, so resolving notes never writes a merchant', async () => {
    // Pointing at two such merchants from two transactions in opposite orders would deadlock
    // (each holds the row it cleared). A manual resolve answers notes on several merchants at
    // once, but each of them was cleared already, by the thread the answer goes on: the answers
    // find nothing to clear and take no lock on it but the key share every note takes on its subject.
    const lower = await importMade('RESOLVE LOWER');
    const higher = await importMade('RESOLVE HIGHER');
    const threads = [await thread(higher, 'Higher?'), await thread(lower, 'Lower?')];
    expect(await flagOf(lower)).toBe(false);
    expect(await flagOf(higher)).toBe(false);
    const versions = async () => query<{ v: string }>('SELECT xmin::text || ctid::text AS v FROM merchants WHERE id = ANY($1::int[]) ORDER BY id', [[lower, higher]]);
    const before = await versions();

    const res = await request(app).post('/api/annotations/manual-resolve').send({ uuids: threads.map((t) => t.uuid) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.resolved).toBe(2);
    expect(await versions()).toEqual(before);
  });

  it('clears the mark once, and never writes the row of a merchant whose mark is clear', async () => {
    const merchant = await importMade('ROW WRITES ONCE');
    const version = async () => (await query<{ v: string }>('SELECT xmin::text || ctid::text AS v FROM merchants WHERE id = $1', [merchant]))[0]!.v;

    const untouched = await version();
    await query(`INSERT INTO budget_items (name, merchant_id) VALUES ('Writes once', $1)`, [merchant]);
    expect(await flagOf(merchant)).toBe(false);
    const cleared = await version();
    expect(cleared).not.toBe(untouched);

    // Every later reference, by each table's trigger: no new row version.
    await query(`INSERT INTO budget_items (name, merchant_id) VALUES ('Writes once, again', $1)`, [merchant]);
    await query(`UPDATE budget_items SET merchant_id = $1 WHERE name LIKE 'Writes once%'`, [merchant]);
    await query(`INSERT INTO merchant_matching_rules (merchant_id, method, matching_text) VALUES ($1, 'exact', 'ROW WRITES ONCE')`, [merchant]);
    await query(`INSERT INTO recurring (merchant_id, amount, recurring_frequency, recurring_status, starting_date) VALUES ($1, -5, 'monthly', 'active', '2026-01-01')`, [merchant]);
    await thread(merchant, 'Written once?');
    expect(await version()).toBe(cleared);
    expect(await flagOf(merchant)).toBe(false);
  });
});
