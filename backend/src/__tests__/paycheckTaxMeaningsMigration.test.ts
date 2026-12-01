import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
import { getDirname } from '../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * The migration that gives taxes and FSA contributions their kinds moves a ledger's default
 * categories to them, and nothing else: inside one transaction that is rolled back (a migration's
 * test, so it runs alone), the DOWN part first (the ledger as the release before had it, every
 * category on the broad values), then a person's own changes, then the UP part. A default still on
 * the broad value it was seeded with takes its kind; one a person pointed elsewhere or cleared keeps
 * theirs; a category a person made keeps the broad value. And DOWN takes every kind back to its
 * broad value, the defaults and a person's own, and the list refuses the kinds again.
 */

const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = ownerUrl ? describe : describe.skip;

const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261130192004_paycheck_tax_meanings.sql');

describeDb('the paycheck tax meanings migration', () => {
  let tenant: TestTenant;
  let owner: Pool;
  const [up, down] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    tenant = await createTestTenant('paycheck tax meanings migration');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });

  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
  });

  it('moves the defaults still on their broad value to their kind, keeps a person’s own, and DOWN takes them back', async () => {
    const client: PoolClient = await owner.connect();
    const q = async <T extends object = Record<string, unknown>>(text: string, params: unknown[] = []) => (await client.query<T>(text, params)).rows;
    const countsAsOf = async (where: string, params: unknown[] = []) =>
      Object.fromEntries(
        (await q<{ key: string; counts_as: string | null }>(
          `SELECT coalesce(default_key, name) AS key, counts_as FROM paycheck_categories WHERE tenant_id = $1 AND parent_id IS NOT NULL AND ${where}`,
          [tenant.tenantId, ...params],
        )).map((row) => [row.key, row.counts_as]),
      );
    try {
      await client.query('BEGIN');
      await client.query(down);

      // The release before: every default on its broad value.
      expect(
        await countsAsOf(`default_key IN ('federal_income_tax', 'state_income_tax', 'local_income_tax', 'social_security', 'medicare', 'state_disability_paid_leave', 'health_fsa', 'dependent_care_fsa')`),
      ).toEqual({
        federal_income_tax: 'income_tax',
        state_income_tax: 'income_tax',
        local_income_tax: 'income_tax',
        social_security: 'payroll_tax',
        medicare: 'payroll_tax',
        state_disability_paid_leave: 'payroll_tax',
        health_fsa: 'fsa_contribution',
        dependent_care_fsa: 'fsa_contribution',
      });

      // A person's own changes: a default pointed elsewhere, one cleared, one moved to another group
      // (of the same effect), and a category of their own.
      await q(`UPDATE paycheck_categories SET counts_as = 'payroll_tax' WHERE tenant_id = $1 AND default_key = 'state_income_tax'`, [tenant.tenantId]);
      await q(`UPDATE paycheck_categories SET counts_as = NULL WHERE tenant_id = $1 AND default_key = 'local_income_tax'`, [tenant.tenantId]);
      await q(
        `UPDATE paycheck_categories SET parent_id = (SELECT id FROM paycheck_categories WHERE tenant_id = $1 AND default_key = 'other_deductions')
          WHERE tenant_id = $1 AND default_key = 'medicare'`,
        [tenant.tenantId],
      );
      await q(
        `INSERT INTO paycheck_categories (tenant_id, parent_id, name, counts_as)
         SELECT tenant_id, id, 'City wage tax', 'income_tax' FROM paycheck_categories WHERE tenant_id = $1 AND default_key = 'taxes'`,
        [tenant.tenantId],
      );
      // When the defaults were last changed: the moves keep it (the seeding was an earlier transaction).
      const stampOf = async (key: string) =>
        (await q<{ updated_at: Date }>(`SELECT updated_at FROM paycheck_categories WHERE tenant_id = $1 AND default_key = $2`, [tenant.tenantId, key]))[0]?.updated_at.toISOString();
      const federalStamp = await stampOf('federal_income_tax');
      const fsaStamp = await stampOf('health_fsa');

      await client.query(up);
      expect(await stampOf('federal_income_tax')).toBe(federalStamp);
      expect(await stampOf('health_fsa')).toBe(fsaStamp);

      expect(
        await countsAsOf(
          `(default_key IN ('federal_income_tax', 'state_income_tax', 'local_income_tax', 'social_security', 'medicare', 'state_disability_paid_leave', 'health_fsa', 'dependent_care_fsa') OR name = 'City wage tax')`,
        ),
      ).toEqual({
        federal_income_tax: 'federal_income_tax',
        state_income_tax: 'payroll_tax',
        local_income_tax: null,
        social_security: 'social_security_tax',
        medicare: 'medicare_tax',
        state_disability_paid_leave: 'state_disability_tax',
        health_fsa: 'health_fsa_contribution',
        dependent_care_fsa: 'dependent_care_fsa_contribution',
        'City wage tax': 'income_tax',
      });
      // Nothing else moved: the other defaults are as seeded.
      expect(await countsAsOf(`default_key IN ('regular_pay', 'pretax_retirement_deferral', 'hsa', 'medical', 'employer_hsa')`)).toEqual({
        regular_pay: 'regular_pay',
        pretax_retirement_deferral: 'pretax_retirement_deferral',
        hsa: 'hsa_contribution',
        medical: 'health_premium',
        employer_hsa: 'employer_hsa_contribution',
      });

      // The kinds fit what the database checks: a tax has no treatment, an FSA contribution is pre-tax.
      await q(
        `INSERT INTO paycheck_categories (tenant_id, parent_id, name, counts_as)
         SELECT tenant_id, id, 'Own Medicare', 'medicare_tax' FROM paycheck_categories WHERE tenant_id = $1 AND default_key = 'taxes'`,
        [tenant.tenantId],
      );
      await client.query('SAVEPOINT refused');
      await expect(
        q(
          `INSERT INTO paycheck_categories (tenant_id, parent_id, name, counts_as, tax_treatment)
           SELECT tenant_id, id, 'Taxed FSA', 'health_fsa_contribution', 'after_tax' FROM paycheck_categories WHERE tenant_id = $1 AND default_key = 'health_benefits'`,
          [tenant.tenantId],
        ),
      ).rejects.toMatchObject({ constraint: 'paycheck_categories_treatment_fixed_check' });
      await client.query('ROLLBACK TO SAVEPOINT refused');
      await expect(
        q(
          `INSERT INTO paycheck_categories (tenant_id, parent_id, name, counts_as)
           SELECT tenant_id, id, 'Misplaced tax', 'federal_income_tax' FROM paycheck_categories WHERE tenant_id = $1 AND default_key = 'earnings'`,
          [tenant.tenantId],
        ),
      ).rejects.toThrow();
      await client.query('ROLLBACK TO SAVEPOINT refused');

      await client.query(down);

      // Every kind back to its broad value, a person's own included; the rest as they were.
      expect(
        await countsAsOf(
          `(default_key IN ('federal_income_tax', 'state_income_tax', 'local_income_tax', 'social_security', 'medicare', 'state_disability_paid_leave', 'health_fsa', 'dependent_care_fsa') OR name IN ('City wage tax', 'Own Medicare'))`,
        ),
      ).toEqual({
        federal_income_tax: 'income_tax',
        state_income_tax: 'payroll_tax',
        local_income_tax: null,
        social_security: 'payroll_tax',
        medicare: 'payroll_tax',
        state_disability_paid_leave: 'payroll_tax',
        health_fsa: 'fsa_contribution',
        dependent_care_fsa: 'fsa_contribution',
        'City wage tax': 'income_tax',
        'Own Medicare': 'payroll_tax',
      });
      await expect(
        q(
          `INSERT INTO paycheck_categories (tenant_id, parent_id, name, counts_as)
           SELECT tenant_id, id, 'Too late', 'medicare_tax' FROM paycheck_categories WHERE tenant_id = $1 AND default_key = 'taxes'`,
          [tenant.tenantId],
        ),
      ).rejects.toMatchObject({ constraint: 'paycheck_categories_counts_as_check' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  // A database whose default isolation is stricter: the category tree trigger refuses a change
  // outside READ COMMITTED, so the migration's updates run with the triggers off.
  it('runs, and rolls back, in a REPEATABLE READ transaction', async () => {
    const client: PoolClient = await owner.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await client.query(down);
      await client.query(up);
      const rows = await client.query<{ counts_as: string }>(
        `SELECT counts_as FROM paycheck_categories WHERE tenant_id = $1 AND default_key = 'social_security'`,
        [tenant.tenantId],
      );
      expect(rows.rows).toEqual([{ counts_as: 'social_security_tax' }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
