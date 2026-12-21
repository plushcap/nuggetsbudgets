import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { PAYCHECK_CATEGORY_DEFAULTS, PAYCHECK_COUNTS_AS, PAYCHECK_COUNTS_AS_EFFECT, PAYCHECK_TAX_TREATMENTS, fixedTreatment } from '@nuggets/shared';
import { createTestTenant, type TestTenant } from '../test/testTenant.js';
import { createTenant } from '../services/TenantAdminService.js';

/**
 * What the database holds of the paycheck categories' behaviour lists, and what it seeds:
 *  - paycheck_counts_as_effect and paycheck_treatment_fits_counts_as (the categories migration's,
 *    which a category's CHECK and trg_paycheck_categories_tree call) are PAYCHECK_COUNTS_AS_EFFECT
 *    and PAYCHECK_COUNTS_AS_TREATMENT in @nuggets/shared: a value added to one and not the other
 *    fails here (the lists themselves are vocabulary.db.test.ts's);
 *  - a new ledger has the default set (PAYCHECK_CATEGORY_DEFAULTS), in order, seeded in the
 *    transaction that made it: a test ledger, and one TenantAdminService.createTenant makes.
 */

const connectionString = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const describeDb = connectionString ? describe : describe.skip;

/** A ledger's tree as rows compare: [group key, name, effect, [category key, name, treatment, counts-as]…], in order. */
async function treeOf(owner: Pool, tenantId: number) {
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(tenantId)]);
    const { rows } = await client.query<{ id: number; parent_id: number | null; default_key: string | null; name: string; effect: string | null; tax_treatment: string | null; counts_as: string | null }>(
      `SELECT id, parent_id, default_key, name, effect, tax_treatment, counts_as FROM paycheck_categories WHERE tenant_id = $1 ORDER BY position, name, id`,
      [tenantId],
    );
    await client.query('COMMIT');
    return rows
      .filter((row) => row.parent_id === null)
      .map((group) => [group.default_key, group.name, group.effect, rows.filter((row) => row.parent_id === group.id).map((c) => [c.default_key, c.name, c.tax_treatment, c.counts_as])]);
  } finally {
    client.release();
  }
}

const DEFAULT_TREE = PAYCHECK_CATEGORY_DEFAULTS.map((group) => [
  group.default_key,
  group.name,
  group.effect,
  group.categories.map((c) => [c.default_key, c.name, c.tax_treatment, c.counts_as]),
]);

describeDb('the paycheck categories in the database', () => {
  let owner: Pool;
  let tenant: TestTenant;

  beforeAll(async () => {
    owner = new Pool({ connectionString, max: 2 });
    tenant = await createTestTenant('paycheck category schema');
  });

  afterAll(async () => {
    await tenant?.cleanup();
    await owner?.end();
  });

  it('give every counts-as the effect shared gives it, and none to another value', async () => {
    const { rows } = await owner.query<{ value: string; effect: string | null }>(
      `SELECT v AS value, paycheck_counts_as_effect(v) AS effect FROM unnest($1::text[]) AS v`,
      [[...PAYCHECK_COUNTS_AS, 'salary']],
    );
    expect(rows.map((r) => [r.value, r.effect])).toEqual([...PAYCHECK_COUNTS_AS.map((value) => [value, PAYCHECK_COUNTS_AS_EFFECT[value]]), ['salary', null]]);
  });

  it('fit a treatment to a counts-as as shared does', async () => {
    const cases = [...PAYCHECK_COUNTS_AS, null].flatMap((countsAs) => [null, ...PAYCHECK_TAX_TREATMENTS].map((treatment) => ({ countsAs, treatment })));
    const { rows } = await owner.query<{ fits: boolean }>(
      `SELECT paycheck_treatment_fits_counts_as(c->>'countsAs', c->>'treatment') AS fits FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS t(c, n) ORDER BY n`,
      [JSON.stringify(cases)],
    );
    expect(rows.map((r) => r.fits)).toEqual(cases.map(({ countsAs, treatment }) => {
      const fixed = fixedTreatment(countsAs);
      return fixed === undefined || fixed === treatment;
    }));
  });

  it('seed a new ledger with the defaults, in order', async () => {
    expect(await treeOf(owner, tenant.tenantId)).toEqual(DEFAULT_TREE);
  });

  it('seed a ledger an organization makes in the transaction that makes it', async () => {
    const created = await createTenant(tenant.organizationId, `Paycheck defaults ${Date.now()}`, tenant.userId);
    const { rows } = await owner.query<{ id: number }>('SELECT id FROM tenants WHERE uuid = $1', [created.uuid]);
    const id = rows[0]?.id ?? 0;
    try {
      expect(await treeOf(owner, id)).toEqual(DEFAULT_TREE);
    } finally {
      const client = await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [String(id)]);
        await client.query('DELETE FROM paycheck_categories WHERE tenant_id = $1', [id]);
        await client.query('DELETE FROM document_folders WHERE tenant_id = $1', [id]);
        await client.query('DELETE FROM tenant_users WHERE tenant_id = $1', [id]);
        await client.query('DELETE FROM tenants WHERE id = $1', [id]);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    }
  });
});
