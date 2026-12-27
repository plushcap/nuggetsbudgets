import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { taxDocumentFolder } from '@nuggets/shared';
import { getDirname } from '../utils/esm-compat.js';
import { rollBackMigrationsAfter } from '../test/newerMigrations.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/** A row of whatever the query picked. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;

/**
 * The migration that files tax documents by year: run down and up again over an earlier release's
 * folders, inside one transaction that is rolled back (a migration's test, so it runs alone).
 */
const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = ownerUrl ? describe : describe.skip;
const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261227190000_tax_folders_by_year.sql');

describeDb('the tax folders by year migration', () => {
  let tenant: TestTenant;
  let owner: Pool;
  const [up, down] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    tenant = await createTestTenant('Tax folders by year');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });
  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
  });

  /** Runs `work` over the folders as they were before the migration, then rolls it all back. */
  const before = async (work: (db: { rows: (text: string, params?: unknown[]) => Promise<Row[]>; paths: () => Promise<Record<string, string[]>>; up: () => Promise<unknown>; down: () => Promise<unknown> }) => Promise<void>) => {
    const client = await owner.connect();
    const rows = async (text: string, params: unknown[] = []) => (await client.query(text, params)).rows;
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
      await rollBackMigrationsAfter(client, '20261227190000');
      await client.query(down);
      await work({
        rows,
        up: async () => {
          await client.query(up);
        },
        down: () => client.query(down),
        /** Every folder under Taxes by its path, with its documents. */
        paths: async () => {
          const found = await rows(
            `WITH RECURSIVE t(id, path) AS (
                 SELECT id, name::text FROM document_folders WHERE tenant_id = $1 AND default_key = 'taxes'
               UNION ALL SELECT f.id, t.path || '/' || f.name FROM document_folders f JOIN t ON f.parent_id = t.id)
             SELECT t.path, ARRAY(SELECT a.name::text FROM attachments a WHERE a.folder_id = t.id ORDER BY a.name) AS documents FROM t ORDER BY t.path`,
            [tenant.tenantId]
          );
          return Object.fromEntries(found.map((row) => [row.path, row.documents]));
        },
      });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  };

  const NAMES = ['W-2 2024.pdf', '2024 1099-INT.pdf', 'IRA 5498.pdf', 'W2.pdf', 'FormW2.pdf', '2024W2.pdf', 'W2s 2024.pdf', 'draw2.pdf', 'review 2.pdf', 'JaneW2.pdf', 'W2Form.pdf', 'W_2.pdf', 'W 2 2024.pdf', 'W‑2.pdf', '20241099.pdf', '2024 return with 1099s.pdf', 'Form 1040.pdf', 'notice.pdf', 'account 110991.pdf'];

  it('moves what a W-2 or a tax year dates, removes the emptied defaults, and leaves the rest', async () => {
    await before(async ({ rows, paths, up: migrate, down: undo }) => {
      expect(Object.keys(await paths())).toEqual(['Taxes', 'Taxes/1099s', 'Taxes/Tax Returns', 'Taxes/W2s']);
      const [person] = await rows(`INSERT INTO household_people (name, birth_date, relationship) VALUES ('Robin', '1984-02-02', 'self') RETURNING id`);
      const [employer] = await rows(`INSERT INTO employers (name) VALUES ('Made-up Co') RETURNING id`);
      const w2 = async (year: number) => (await rows(`INSERT INTO w2s (person_id, employer_id, tax_year) VALUES ($1, $2, $3) RETURNING id`, [person.id, employer.id, year]))[0].id;
      const [filing] = await rows(`INSERT INTO tax_filings (tax_year, filing_status) VALUES (2024, 'married') RETURNING id`);
      const add = async (name: string, key: string, links: Record<string, number>[]) => {
        const [row] = await rows(
          `INSERT INTO attachments (name, original_filename, safe_filename, file_extension, file_name, folder_id)
           VALUES ($1::varchar, $1::varchar, '', '', '', (SELECT id FROM document_folders WHERE tenant_id = $3 AND default_key = $2)) RETURNING id`,
          [name, key, tenant.tenantId]
        );
        for (const link of links) for (const [column, id] of Object.entries(link)) await rows(`INSERT INTO attachment_links (attachment_id, ${column}) VALUES ($1, $2)`, [row.id, id]);
      };
      const [w2024, w2023] = [await w2(2024), await w2(2023)];
      await add('first.pdf', 'w2s', [{ w2_id: w2024 }, { tax_filing_id: filing.id }]);
      await add('second.pdf', 'w2s', [{ w2_id: w2023 }]);
      for (const name of NAMES) await add(name, 'tax_returns', [{ tax_filing_id: filing.id }]);
      // On two years, on none, and one a person filed elsewhere.
      await add('both years.pdf', '1099s', [{ w2_id: w2023 }, { tax_filing_id: filing.id }]);
      await add('2022 1099.pdf', '1099s', []);
      await add('elsewhere.pdf', 'receipts', [{ w2_id: w2024 }]);
      // A folder of the year there already is used.
      await rows(`INSERT INTO document_folders (name, parent_id) SELECT '2024', id FROM document_folders WHERE tenant_id = $1 AND default_key = 'taxes'`, [tenant.tenantId]);

      await migrate();

      // The same folder the app would choose for each.
      const inTaxYear = (folder: string) => NAMES.filter((name) => taxDocumentFolder(name) === folder);
      const expected = {
        Taxes: [],
        'Taxes/1099s': ['2022 1099.pdf', 'both years.pdf'],
        'Taxes/2023': [],
        'Taxes/2023/W2s': ['second.pdf'],
        'Taxes/2024': [],
        'Taxes/2024/1099s': inTaxYear('1099s'),
        'Taxes/2024/5498s': inTaxYear('5498s'),
        'Taxes/2024/Tax Returns': inTaxYear('Tax Returns').sort(),
        'Taxes/2024/W2s': [...inTaxYear('W2s'), 'first.pdf'].sort(),
      };
      const sorted = (byPath: Record<string, string[]>) => Object.fromEntries(Object.entries(byPath).map(([key, names]) => [key, [...names].sort()]));
      expect(sorted(await paths())).toEqual(sorted(expected));
      expect(await rows(`SELECT 1 FROM document_folders WHERE tenant_id = $1 AND default_key IN ('w2s', '1099s', 'tax_returns')`, [tenant.tenantId])).toEqual([]);
      expect(await rows(`SELECT f.default_key FROM attachments a JOIN document_folders f ON f.id = a.folder_id WHERE a.tenant_id = $1 AND a.name = 'elsewhere.pdf'`, [tenant.tenantId])).toEqual([{ default_key: 'receipts' }]);

      // Undone, an earlier release has its default folders, and nothing filed is lost.
      await undo();
      expect((await rows(`SELECT default_key FROM document_folders WHERE tenant_id = $1 AND default_key IN ('w2s', '1099s', 'tax_returns') ORDER BY 1`, [tenant.tenantId])).map((row) => row.default_key).sort()).toEqual(['1099s', 'tax_returns', 'w2s']);
      expect((await paths())['Taxes/1099s']).toHaveLength(2);
    });
  });

  it('moves nothing with Taxes too deep for a year’s folders, or gone', async () => {
    for (const change of [
      `WITH a AS (INSERT INTO document_folders (name) VALUES ('a') RETURNING id), b AS (INSERT INTO document_folders (name, parent_id) SELECT 'b', id FROM a RETURNING id),
            c AS (INSERT INTO document_folders (name, parent_id) SELECT 'c', id FROM b RETURNING id)
       UPDATE document_folders SET parent_id = (SELECT id FROM c) WHERE tenant_id = current_tenant_id() AND default_key = 'taxes'`,
      `WITH moved AS (UPDATE document_folders SET parent_id = NULL WHERE tenant_id = current_tenant_id() AND default_key IN ('w2s', '1099s', 'tax_returns'))
       UPDATE document_folders SET default_key = NULL WHERE tenant_id = current_tenant_id() AND default_key = 'taxes'`,
    ]) {
      await before(async ({ rows, up: migrate }) => {
        await rows(change);
        const [filing] = await rows(`INSERT INTO tax_filings (tax_year, filing_status) VALUES (2024, 'married') RETURNING id`);
        await rows(
          `WITH d AS (INSERT INTO attachments (name, original_filename, safe_filename, file_extension, file_name, folder_id)
                      VALUES ('r.pdf', 'r.pdf', '', '', '', (SELECT id FROM document_folders WHERE tenant_id = current_tenant_id() AND default_key = 'tax_returns')) RETURNING id)
           INSERT INTO attachment_links (attachment_id, tax_filing_id) SELECT id, $1 FROM d`,
          [filing.id]
        );
        await migrate();
        const left = await rows(`SELECT f.name, f.default_key FROM attachments a JOIN document_folders f ON f.id = a.folder_id WHERE a.tenant_id = $1`, [tenant.tenantId]);
        expect(left).toEqual([{ name: 'Tax Returns', default_key: null }]);
        expect(await rows(`SELECT 1 FROM document_folders WHERE tenant_id = $1 AND name IN ('W2s', '1099s', '2024')`, [tenant.tenantId])).toEqual([]);
      });
    }
  });
});
