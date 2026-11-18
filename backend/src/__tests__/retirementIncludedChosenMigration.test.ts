import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { ACCOUNT_SUBTYPES, accountType, defaultAccountIncluded, type TaxTreatment } from '@nuggets/shared';
import { getDirname } from '../utils/esm-compat.js';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';

/**
 * The migration that adds retirement_account_settings.included_chosen backfills it: a base plan's
 * row is a choice exactly where its `included` differs from the account's default inclusion, the
 * default worked out in SQL as defaultAccountIncluded / suggestedTaxTreatment work it out (a row
 * that only repeats the default, with no treatment set, is no choice). Run inside one transaction
 * that is rolled back (a migration's test, so it runs alone): the DOWN part first, rows as the
 * release before it wrote them, then the UP part.
 */

const ownerUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = ownerUrl ? describe : describe.skip;

const FILE = path.join(getDirname(import.meta.url), '../../migrations/20261117210000_retirement_in_plan_and_included_chosen.sql');

interface Facts {
  type: string;
  account_type: string;
  subtype: string | null;
  tax_treatment: TaxTreatment | null;
  close_account: boolean;
  hide_account: boolean;
}

describeDb('the retirement included_chosen migration', () => {
  let tenant: TestTenant;
  let owner: Pool;
  const [up, down] = readFileSync(FILE, 'utf8').split('-- === DOWN ===') as [string, string];

  beforeAll(async () => {
    tenant = await createTestTenant('retirement included_chosen migration');
    owner = new Pool({ connectionString: ownerUrl, max: 1 });
  });

  afterAll(async () => {
    await owner?.end();
    await tenant?.cleanup();
  });

  it('marks a base row chosen exactly where its included differs from the default, the suggested treatment included', async () => {
    // Every subtype the form offers (as stored, in other case and with spaces), one it doesn't, none;
    // across every account type, asset and liability, with and without a treatment set, shown,
    // hidden and closed.
    const subtypes = [null, 'Business', ...ACCOUNT_SUBTYPES.flatMap((s) => [s.value, ` ${s.value.toUpperCase()} `])];
    const cases: Facts[] = [];
    for (const account_type of accountType.options) {
      for (const subtype of subtypes) cases.push({ type: 'Asset', account_type, subtype, tax_treatment: null, close_account: false, hide_account: false });
      cases.push({ type: 'Liability', account_type, subtype: 'Roth IRA', tax_treatment: null, close_account: false, hide_account: false });
      cases.push({ type: 'Asset', account_type, subtype: null, tax_treatment: 'taxable', close_account: false, hide_account: false });
      cases.push({ type: 'Asset', account_type, subtype: null, tax_treatment: 'none', close_account: false, hide_account: false });
      cases.push({ type: 'Asset', account_type, subtype: '401k', tax_treatment: null, close_account: false, hide_account: true });
      cases.push({ type: 'Asset', account_type, subtype: '401k', tax_treatment: null, close_account: true, hide_account: false });
    }

    const client = await owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(down);
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenant.tenantId)]);
      const id = async (text: string, params: unknown[] = []) => (await client.query(text, params)).rows[0].id as number;
      const base = await id(`INSERT INTO retirement_plans (tenant_id, name) VALUES ($1, 'Base') RETURNING id`, [tenant.tenantId]);
      const scenario = await id(`INSERT INTO retirement_plans (tenant_id, name, parent_plan_id) VALUES ($1, 'Scenario', $2) RETURNING id`, [tenant.tenantId, base]);
      const expected: { row: number; chosen: boolean }[] = [];
      const account = (name: string, facts: Facts) =>
        id(
          `INSERT INTO accounts (tenant_id, name, type, account_type, account_group, subtype, tax_treatment, close_account, hide_account)
           VALUES ($1, $2, $3, $4, 'investments', $5, $6, $7, $8) RETURNING id`,
          [tenant.tenantId, name, facts.type, facts.account_type, facts.subtype, facts.tax_treatment, facts.close_account, facts.hide_account],
        );
      const row = (plan: number, accountId: number, included: boolean, overridden: string[] = []) =>
        id(`INSERT INTO retirement_account_settings (tenant_id, plan_id, account_id, included, overridden_fields) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [tenant.tenantId, plan, accountId, included, overridden]);
      for (const [i, facts] of cases.entries()) {
        const byDefault = defaultAccountIncluded(facts);
        // A base row that repeats the default: no choice. A scenario's row, whatever it says: never
        // (its choice is in overridden_fields).
        const repeating = await account(`Repeats ${i}`, facts);
        expected.push({ row: await row(base, repeating, byDefault), chosen: false });
        expected.push({ row: await row(scenario, repeating, !byDefault, ['included']), chosen: false });
        // A base row unlike the default: a choice.
        const differing = await account(`Differs ${i}`, facts);
        expected.push({ row: await row(base, differing, !byDefault), chosen: true });
      }

      await client.query(up);

      const stored = new Map(
        (await client.query<{ id: number; included_chosen: boolean }>('SELECT id, included_chosen FROM retirement_account_settings WHERE id = ANY($1)', [expected.map((e) => e.row)])).rows.map((r) => [r.id, r.included_chosen]),
      );
      const wrong = expected.filter((e) => stored.get(e.row) !== e.chosen);
      expect(wrong).toEqual([]);
      // Every person row is in the plan.
      expect((await client.query(`SELECT count(*)::int AS n FROM retirement_plan_people WHERE NOT in_plan`)).rows[0].n).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
