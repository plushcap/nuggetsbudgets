import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { getDirname } from '../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { rollBackMigration } from '../test/newerMigrations.js';

/**
 * The migration that marks the merchants the bank import created (created_by_import): run
 * down and up again inside one transaction that is rolled back (a migration's test, so it runs
 * alone), over merchants as an earlier release left them. Only those that still look exactly as
 * the import made them are marked; a merchant a person made, named, or gave anything is not.
 */

const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = ownerUrl ? describe : describe.skip;

const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261115233100_merchants_created_by_import.sql');

describeDb('the created_by_import migration', () => {
  let tenant: TestTenant;
  let owner: Pool;
  const [up, down] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    tenant = await createTestTenant('created_by_import migration');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });

  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
  });

  it('marks only the merchants still as the import left them, without touching updated_at, and its trigger clears the mark', async () => {
    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      // Agents' runs hang off Agent Chat's tables, and its links name documents, as the tax filings and stock grants migrations' do; the documents library moved its attachments trigger to the links, and the tag rules
      // migration took the auto-tag column this one's DOWN reads: put them back.
      await rollBackMigration(client, '20261227183000');
      await rollBackMigration(client, '20261226210000');
      await rollBackMigration(client, '20261226200000');
      await rollBackMigration(client, '20261226183000');
      await rollBackMigration(client, '20261223151500');
      await rollBackMigration(client, '20261221155000');
      await rollBackMigration(client, '20261126135041');
      await rollBackMigration(client, '20261126040656');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
      await client.query(down);

      const account = (
        await client.query(`INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Checking', 'checking', 'cash', 'Asset') RETURNING id`)
      ).rows[0].id as number;
      const NOTE = 'Auto-created from import';
      /** A merchant as an earlier release left it: inserted at a fixed instant, and never updated unless `updatedAt` says so. */
      const merchant = async (name: string, values: Record<string, unknown> = {}, updatedAt = '2026-01-02T03:04:05Z') => {
        const columns = ['name', ...Object.keys(values)];
        const params = [name, ...Object.values(values)];
        const row = (
          await client.query(
            `INSERT INTO merchants (${columns.join(', ')}, created_at, updated_at)
             VALUES (${params.map((_, i) => `$${i + 1}`).join(', ')}, '2026-01-02T03:04:05Z', $${params.length + 1}) RETURNING id`,
            [...params, updatedAt]
          )
        ).rows[0];
        return row.id as number;
      };
      const imported = (merchantId: number, payee: string | null, description = 'BANK TEXT') =>
        client.query(
          `INSERT INTO transactions (account_id, type, amount, transaction_date, description, import_payee, merchant_id, is_import)
           VALUES ($1, 'expense', -1, '2026-10-01', $2, $3, $4, true)`,
          [account, description, payee, merchantId]
        );

      const asImported = await merchant('HOME DEPOT 4821', { notes: NOTE });
      await imported(asImported, '  HOME DEPOT 4821 ');
      const byDescription = await merchant('SQ *BLUE KETTLE', { notes: NOTE });
      await imported(byDescription, null, 'SQ *BLUE KETTLE\t');
      const renamed = await merchant('Home Depot', { notes: NOTE });
      await imported(renamed, 'HOME DEPOT 0193');
      const withWebsite = await merchant('CORNER MARKET', { notes: NOTE, merchant_website: 'https://corner.example' });
      await imported(withWebsite, 'CORNER MARKET');
      const withRule = await merchant('SAMPLE CAFE', { notes: NOTE });
      await imported(withRule, 'SAMPLE CAFE');
      await client.query(`INSERT INTO merchant_matching_rules (merchant_id, method, matching_text) VALUES ($1, 'exact', 'SAMPLE CAFE')`, [withRule]);
      const handMade = await merchant('SAMPLE HARDWARE');
      await imported(handMade, 'SAMPLE HARDWARE');
      const otherNote = await merchant('SAMPLE BAKERY', { notes: 'The good one' });
      await imported(otherNote, 'SAMPLE BAKERY');
      const noTransactions = await merchant('SAMPLE DELI', { notes: NOTE });
      // Pointed at by a person before the migration: a budget item, a note.
      const budgeted = await merchant('SAMPLE FUEL', { notes: NOTE });
      await imported(budgeted, 'SAMPLE FUEL');
      await client.query(`INSERT INTO budget_items (name, merchant_id) VALUES ('Fuel', $1)`, [budgeted]);
      const annotated = await merchant('SAMPLE PHARMACY', { notes: NOTE });
      await imported(annotated, 'SAMPLE PHARMACY');
      await client.query(`INSERT INTO annotations (subject_type, subject_id, kind, body) VALUES ('merchant', $1, 'note', 'Ours')`, [annotated]);
      // Saved by a person since (even unchanged), or merged into: updated after it was inserted.
      const saved = await merchant('SAMPLE GROCER', { notes: NOTE }, '2026-03-04T05:06:07Z');
      await imported(saved, 'SAMPLE GROCER');

      await client.query(up);

      const rows = (
        await client.query<{ id: number; created_by_import: boolean; updated_at: Date }>(
          'SELECT id, created_by_import, updated_at FROM merchants WHERE tenant_id = $1',
          [tenant.tenantId]
        )
      ).rows;
      const marked = rows.filter((row) => row.created_by_import).map((row) => row.id).sort();
      expect(marked).toEqual([asImported, byDescription].sort());
      const updatedAt = Object.fromEntries(rows.map((row) => [row.id, row.updated_at.toISOString()]));
      expect(updatedAt).toEqual(Object.fromEntries(rows.map((row) => [row.id, row.id === saved ? '2026-03-04T05:06:07.000Z' : '2026-01-02T03:04:05.000Z'])));
      expect(rows.some((row) => [renamed, withWebsite, withRule, handMade, otherNote, noTransactions, saved, budgeted, annotated].includes(row.id) && row.created_by_import)).toBe(false);

      // Writing a field a person sets clears it; writing anything else doesn't.
      await client.query('UPDATE merchants SET updated_at = now() WHERE id = $1', [asImported]);
      expect((await client.query('SELECT created_by_import FROM merchants WHERE id = $1', [asImported])).rows[0].created_by_import).toBe(true);
      await client.query('UPDATE merchants SET notes = notes WHERE id = $1', [asImported]);
      expect((await client.query('SELECT created_by_import FROM merchants WHERE id = $1', [asImported])).rows[0].created_by_import).toBe(false);
      // A row of another table a person points at it with clears it too.
      await client.query(`INSERT INTO budget_items (name, merchant_id) VALUES ('Coffee', $1)`, [byDescription]);
      expect((await client.query('SELECT created_by_import FROM merchants WHERE id = $1', [byDescription])).rows[0].created_by_import).toBe(false);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
