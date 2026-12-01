import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
import { PAYCHECK_CATEGORY_DEFAULTS } from '@nuggets/shared';
import { getDirname } from '../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * The migration that makes the paycheck categories rows keeps a ledger's data: inside one
 * transaction that is rolled back (a migration's test, so it runs alone), the DOWN part first,
 * then a ledger's paychecks as the release before wrote them (line items and rules under
 * built-in types' keys, under the ledger's own types, and under details of either), then the UP
 * part. Every ledger gets the defaults (paycheckCategoryDefaults.ts, as they were when it was written); a
 * built-in key's line items and rules go to its default category; a type becomes a category of
 * its old group's default group, a detail one named "Type – Detail" with its treatment (else its
 * type's) and its built-in type's counts-as (the ledger's own earnings regular pay), cut to 100
 * characters; a name taken twice gets " (2)";
 * each paycheck still
 * adds up, and the rows moved keep their timestamps. And DOWN takes them back: the defaults'
 * line items under the built-in keys again, the ledger's own as types.
 */

const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = ownerUrl ? describe : describe.skip;

const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261123001209_paycheck_categories_as_rows.sql');
const STAMP = '2026-01-01T00:00:00.000Z';
/** How many default groups and categories the migration seeds every ledger with. */
const MIGRATION_DEFAULT_GROUPS = 6;
const MIGRATION_DEFAULT_CATEGORIES = 31;
/**
 * The broad counts-as this migration seeds a default with, where shared's list now has its kind
 * (20261130192004_paycheck_tax_meanings.sql moves the defaults to their kinds).
 */
const AS_SEEDED: Readonly<Record<string, string>> = {
  federal_income_tax: 'income_tax',
  state_income_tax: 'income_tax',
  local_income_tax: 'income_tax',
  social_security_tax: 'payroll_tax',
  medicare_tax: 'payroll_tax',
  state_disability_tax: 'payroll_tax',
  health_fsa_contribution: 'fsa_contribution',
  dependent_care_fsa_contribution: 'fsa_contribution',
};

describeDb('the paycheck categories as rows migration', () => {
  let tenant: TestTenant;
  let owner: Pool;
  const [up, down] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    tenant = await createTestTenant('paycheck categories as rows migration');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });

  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
  });

  it('seeds the defaults and moves every line item and rule onto the rows, and DOWN moves them back', async () => {
    const client: PoolClient = await owner.connect();
    const q = async <T extends object = Record<string, unknown>>(text: string, params: unknown[] = []) => (await client.query<T>(text, params)).rows;
    try {
      await client.query('BEGIN');
      await client.query(down);
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
      expect(await q(`SELECT 1 FROM paycheck_categories WHERE tenant_id = $1`, [tenant.tenantId])).toEqual([]);

      // The ledger as the release before had it.
      const [personRow] = await q<{ id: number }>(`INSERT INTO household_people (name, birth_date, relationship) VALUES ('Migrated', '1980-01-01', 'self') RETURNING id`);
      const [employerRow] = await q<{ id: number }>(`INSERT INTO employers (name) VALUES ('Migrated employer') RETURNING id`);
      const type = async (group: string, name: string, treatment: string | null = null) =>
        (await q<{ id: number; uuid: string }>(`INSERT INTO paycheck_categories (line_group, name, tax_treatment, updated_at) VALUES ($1, $2, $3, $4) RETURNING id, uuid`, [group, name, treatment, STAMP]))[0]!;
      const detail = async (group: string, name: string, parent: { id?: number; builtIn?: string }, treatment: string | null = null) =>
        (await q<{ id: number; uuid: string }>(
          `INSERT INTO paycheck_categories (line_group, name, parent_id, builtin_parent, tax_treatment, updated_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, uuid`,
          [group, name, parent.id ?? null, parent.builtIn ?? null, treatment, STAMP],
        ))[0]!;
      const pension = await type('retirement', 'Pension', 'pre_tax');
      const tier = await detail('retirement', 'Tier 2', { id: pension.id });
      const tips = await type('earnings', 'Tips');
      const medicalType = await type('health_benefits', 'Medical', 'after_tax');
      const anthem = await detail('health_benefits', 'Anthem PPO', { builtIn: 'medical' });
      const planR = await detail('retirement', 'Plan R', { builtIn: 'roth_401k' });
      const delta = await detail('health_benefits', 'Delta', { builtIn: 'dental' }, 'after_tax');
      const longType = await type('other_deductions', 'L'.repeat(100), 'after_tax');
      const longDetail = await detail('other_deductions', 'D'.repeat(100), { id: longType.id });
      const [paycheck] = await q<{ id: number }>(
        `INSERT INTO paychecks (person_id, employer_id, pay_date, gross_pay, net_pay) VALUES ($1, $2, '2026-01-15', 1100.00, 725.00) RETURNING id`,
        [personRow!.id, employerRow!.id],
      );
      const lines: Array<[group: string, builtin: string | null, category: number | null, amount: string, hours: string | null]> = [
        ['earnings', 'regular_pay', null, '1000.00', '80.00'],
        ['earnings', null, tips.id, '100.00', null],
        ['taxes', 'federal_income_tax', null, '-100.00', null],
        ['retirement', 'traditional_401k', null, '-50.00', null],
        ['retirement', null, tier.id, '-20.00', null],
        ['retirement', null, planR.id, '-30.00', null],
        ['health_benefits', null, anthem.id, '-40.00', null],
        ['health_benefits', null, delta.id, '-10.00', null],
        ['health_benefits', null, medicalType.id, '-120.00', null],
        ['other_deductions', null, longDetail.id, '-5.00', null],
        ['employer_paid', 'employer_401k_match', null, '25.00', null],
      ];
      for (const [i, [group, builtin, category, amount, hours]] of lines.entries()) {
        await q(`INSERT INTO paycheck_lines (paycheck_id, line_group, builtin_type, category_id, amount, hours, position, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [
          paycheck!.id, group, builtin, category, amount, hours, i, STAMP,
        ]);
      }
      await q(`INSERT INTO paycheck_category_rules (employer_id, match_text, builtin_type) VALUES ($1, 'fed wh', 'federal_income_tax')`, [employerRow!.id]);
      await q(`INSERT INTO paycheck_category_rules (employer_id, match_text, category_id) VALUES ($1, 'tier two', $2)`, [employerRow!.id, tier.id]);
      // The totals hold now, and are checked before the migration drops the triggers that queued them.
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('SET CONSTRAINTS ALL DEFERRED');

      await client.query(up);

      // The defaults, in order, then the ledger's own rows after each group's defaults.
      const rows = await q<{ id: number; uuid: string; parent_id: number | null; default_key: string | null; name: string; effect: string | null; tax_treatment: string | null; counts_as: string | null; updated_at: Date }>(
        `SELECT id, uuid, parent_id, default_key, name, effect, tax_treatment, counts_as, updated_at FROM paycheck_categories WHERE tenant_id = $1 ORDER BY position, id`,
        [tenant.tenantId],
      );
      // The defaults as this migration knows them: today's list (shared's), which only grows. A
      // default added to shared later is Restore defaults' to add, not this migration's, so the
      // check is the migration's 6 groups and 31 categories, each as shared has it, in its order.
      const groups = rows.filter((r) => r.parent_id === null);
      const defaultGroups = groups.filter((g) => g.default_key !== null);
      expect(defaultGroups).toHaveLength(MIGRATION_DEFAULT_GROUPS);
      const shared = PAYCHECK_CATEGORY_DEFAULTS.filter((g) => defaultGroups.some((d) => d.default_key === g.default_key));
      expect(defaultGroups.map((g) => [g.default_key, g.name, g.effect])).toEqual(shared.map((g) => [g.default_key, g.name, g.effect]));
      const under = (key: string) => rows.filter((r) => r.parent_id === groups.find((g) => g.default_key === key)?.id);
      let defaultCategories = 0;
      for (const group of shared) {
        const seeded = under(group.default_key).filter((c) => c.default_key !== null);
        defaultCategories += seeded.length;
        const known = group.categories.filter((c) => seeded.some((d) => d.default_key === c.default_key));
        expect(seeded.map((c) => [c.default_key, c.name, c.tax_treatment, c.counts_as])).toEqual(
          known.map((c) => [c.default_key, c.name, c.tax_treatment, c.counts_as === null ? null : (AS_SEEDED[c.counts_as] ?? c.counts_as)]),
        );
      }
      expect(defaultCategories).toBe(MIGRATION_DEFAULT_CATEGORIES);
      const own = (key: string) => under(key).filter((c) => c.default_key === null).map((c) => [c.uuid, c.name, c.tax_treatment, c.counts_as]);
      // The ledger's own earnings were regular pay to the hints: they count as it.
      expect(own('earnings')).toEqual([[tips.uuid, 'Tips', null, 'regular_pay']]);
      expect(own('retirement')).toEqual([
        [planR.uuid, 'Roth 401(k)/403(b) – Plan R', 'after_tax', 'roth_retirement_deferral'],
        [pension.uuid, 'Pension', 'pre_tax', null],
        [tier.uuid, 'Pension – Tier 2', 'pre_tax', null],
      ]);
      expect(own('health_benefits')).toEqual([
        [anthem.uuid, 'Medical – Anthem PPO', 'pre_tax', 'health_premium'],
        [delta.uuid, 'Dental – Delta', 'after_tax', 'health_premium'],
        [medicalType.uuid, 'Medical (2)', 'after_tax', null],
      ]);
      expect(own('other_deductions')).toEqual([
        [longType.uuid, 'L'.repeat(100), 'after_tax', null],
        // "Type – Detail" cut to 100 characters is its type's name: the second gets " (2)".
        [longDetail.uuid, `${'L'.repeat(96)} (2)`, 'after_tax', null],
      ]);
      // The rows moved keep their timestamps.
      expect(rows.filter((r) => r.uuid === tier.uuid).map((r) => r.updated_at.toISOString())).toEqual([STAMP]);

      // Each line item under its category now, amounts and hours as they were; the rules too.
      const keyed = (key: string) => rows.find((r) => r.default_key === key)?.uuid;
      const items = await q<{ uuid: string; amount: string; hours: string | null; updated_at: Date }>(
        `SELECT c.uuid, l.amount, l.hours, l.updated_at FROM paycheck_line_items l JOIN paycheck_categories c ON c.id = l.category_id WHERE l.paycheck_id = $1 ORDER BY l.position`,
        [paycheck!.id],
      );
      expect(items.map((l) => [l.uuid, l.amount, l.hours])).toEqual([
        [keyed('regular_pay'), '1000.00', '80.00'],
        [tips.uuid, '100.00', null],
        [keyed('federal_income_tax'), '-100.00', null],
        [keyed('pretax_retirement_deferral'), '-50.00', null],
        [tier.uuid, '-20.00', null],
        [planR.uuid, '-30.00', null],
        [anthem.uuid, '-40.00', null],
        [delta.uuid, '-10.00', null],
        [medicalType.uuid, '-120.00', null],
        [longDetail.uuid, '-5.00', null],
        [keyed('employer_retirement_match'), '25.00', null],
      ]);
      expect(items.every((l) => l.updated_at.toISOString() === STAMP)).toBe(true);
      const rules = await q<{ match_text: string; uuid: string }>(
        `SELECT r.match_text, c.uuid FROM paycheck_category_rules r JOIN paycheck_categories c ON c.id = r.category_id WHERE r.employer_id = $1 ORDER BY r.match_text`,
        [employerRow!.id],
      );
      expect(rules).toEqual([{ match_text: 'fed wh', uuid: keyed('federal_income_tax') }, { match_text: 'tier two', uuid: tier.uuid }]);
      // It still adds up, by its line items' effects, and every ledger has the defaults.
      await client.query(`UPDATE paychecks SET notes = 'checked' WHERE id = $1`, [paycheck!.id]);
      await client.query(`UPDATE paycheck_line_items SET amount = amount WHERE paycheck_id = $1`, [paycheck!.id]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('SET CONSTRAINTS ALL DEFERRED');
      const missing = await q(
        `SELECT t.id FROM tenants t WHERE (SELECT count(*) FROM paycheck_categories c WHERE c.tenant_id = t.id AND c.default_key IS NOT NULL) <> $1`,
        [MIGRATION_DEFAULT_GROUPS + MIGRATION_DEFAULT_CATEGORIES],
      );
      expect(missing).toEqual([]);

      // And back: the defaults' line items and rules under their built-in keys, the ledger's own as types.
      await client.query(down);
      const back = await q<{ line_group: string; builtin_type: string | null; uuid: string | null; name: string | null; amount: string }>(
        `SELECT l.line_group, l.builtin_type, c.uuid, c.name, l.amount FROM paycheck_lines l LEFT JOIN paycheck_categories c ON c.id = l.category_id WHERE l.paycheck_id = $1 ORDER BY l.position`,
        [paycheck!.id],
      );
      expect(back.map((l) => [l.line_group, l.builtin_type ?? l.name])).toEqual([
        ['earnings', 'regular_pay'],
        ['earnings', 'Tips'],
        ['taxes', 'federal_income_tax'],
        ['retirement', 'traditional_401k'],
        ['retirement', 'Pension – Tier 2'],
        ['retirement', 'Roth 401(k)/403(b) – Plan R'],
        ['health_benefits', 'Medical – Anthem PPO'],
        ['health_benefits', 'Dental – Delta'],
        ['health_benefits', 'Medical (2)'],
        ['other_deductions', `${'L'.repeat(96)} (2)`],
        ['employer_paid', 'employer_401k_match'],
      ]);
      expect(await q(`SELECT match_text, builtin_type FROM paycheck_category_rules WHERE employer_id = $1 AND builtin_type IS NOT NULL`, [employerRow!.id])).toEqual([
        { match_text: 'fed wh', builtin_type: 'federal_income_tax' },
      ]);
      expect(await q(`SELECT 1 FROM paycheck_categories WHERE tenant_id = $1 AND (parent_id IS NOT NULL OR builtin_parent IS NOT NULL)`, [tenant.tenantId])).toEqual([]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('gives a name taken twice the first " (n)" no sibling has, both ways', async () => {
    const client: PoolClient = await owner.connect();
    const q = async <T extends object = Record<string, unknown>>(text: string, params: unknown[] = []) => (await client.query<T>(text, params)).rows;
    const names = async (where: string, params: unknown[]) => (await q<{ name: string }>(`SELECT name FROM paycheck_categories WHERE ${where} ORDER BY name`, params)).map((r) => r.name);
    try {
      await client.query('BEGIN');
      await client.query(down);
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
      // A ledger's own "Medical – Federal" and "Medical – Federal (2)", and a detail "Federal" of the built-in Medical.
      const [taken] = await q<{ uuid: string }>(
        `INSERT INTO paycheck_categories (line_group, name, tax_treatment) VALUES ('health_benefits', 'Medical – Federal', 'pre_tax'), ('health_benefits', 'Medical – Federal (2)', 'pre_tax') RETURNING uuid`,
      ).then((rows) => rows.slice(1));
      await q(`INSERT INTO paycheck_categories (line_group, builtin_parent, name) VALUES ('health_benefits', 'medical', 'Federal')`);
      await client.query(up);
      const health = `tenant_id = $1 AND parent_id = (SELECT id FROM paycheck_categories WHERE tenant_id = $1 AND default_key = 'health_benefits') AND name LIKE 'Medical – Federal%'`;
      expect(await names(health, [tenant.tenantId])).toEqual(['Medical – Federal', 'Medical – Federal (2)', 'Medical – Federal (3)']);
      expect((await q<{ name: string }>(`SELECT name FROM paycheck_categories WHERE uuid = $1`, [taken!.uuid]))[0]!.name).toBe('Medical – Federal (2)');

      // Back down: "Tips" of a group of the ledger's own, and "Tips" and "Tips (2)" of Earnings, all earnings types again.
      const [side] = await q<{ id: number }>(`INSERT INTO paycheck_categories (name, effect) VALUES ('Side work', 'adds_to_gross') RETURNING id`);
      const [earnings] = await q<{ id: number }>(`SELECT id FROM paycheck_categories WHERE tenant_id = $1 AND default_key = 'earnings'`, [tenant.tenantId]);
      await q(`INSERT INTO paycheck_categories (parent_id, name) VALUES ($1, 'Tips'), ($2, 'Tips'), ($2, 'Tips (2)')`, [side!.id, earnings!.id]);
      await client.query(down);
      expect(await names(`tenant_id = $1 AND line_group = 'earnings' AND name LIKE 'Tips%'`, [tenant.tenantId])).toEqual(['Tips', 'Tips (2)', 'Tips (3)']);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
