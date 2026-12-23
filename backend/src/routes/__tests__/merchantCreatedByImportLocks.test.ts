import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * The mark on a merchant the import created (merchants.created_by_import) is cleared by a
 * trigger as anything a person points at it is written (merchants_referenced_clear_created_by_import):
 * the trigger updates the merchant's row, and holds it until the write commits (FOR NO KEY
 * UPDATE, where a reference's own lock, FOR KEY SHARE, waits for no other). It does so only
 * while the mark is set: once it is clear, the merchant's row is never written again, so the
 * tables' ordinary writes cost no row write and wait for nobody.
 */
describe('the import-created mark’s triggers and locks', () => {
  let tenant: TestTenant;

  beforeAll(async () => {
    tenant = await createTestTenant('Import-created mark locks');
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
