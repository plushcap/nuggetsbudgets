import { CompiledQuery, sql, type Kysely, type Transaction } from 'kysely';
import { PAYCHECK_CATEGORY_DEFAULTS } from '@nuggets/shared';
import type { DB } from '../../db/schema.generated.js';

/**
 * A new tenant's paycheck categories: the default set (PAYCHECK_CATEGORY_DEFAULTS in
 * @nuggets/shared), seeded in the transaction that creates the tenant, so a tenant is never
 * without them. Both ways a tenant is made call it (TenantAdminService.createTenant and the
 * first-run setup in DeploymentAdminService), and so does a test tenant (test/testTenant.ts).
 * "Restore defaults" adds back the missing ones (categories.ts).
 *
 * One statement: the groups, then their categories under them, each with its default_key and its
 * place in the list. The rows' tenant_id is the column's default, current_tenant_id(), so the
 * caller's transaction has the new tenant set (app.current_tenant_id) while it runs.
 */
export const PAYCHECK_DEFAULTS_SEED_SQL = `
WITH defaults AS (
    SELECT (g.ordinality - 1)::int AS position, g.value AS grp
      FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS g(value, ordinality)
), groups AS (
    INSERT INTO paycheck_categories (name, effect, default_key, position)
    SELECT grp->>'name', grp->>'effect', grp->>'default_key', position FROM defaults
    RETURNING id, default_key
)
INSERT INTO paycheck_categories (parent_id, name, tax_treatment, counts_as, default_key, position)
SELECT groups.id, c.value->>'name', c.value->>'tax_treatment', c.value->>'counts_as', c.value->>'default_key', (c.ordinality - 1)::int
  FROM defaults d
  JOIN groups ON groups.default_key = d.grp->>'default_key'
 CROSS JOIN LATERAL jsonb_array_elements(d.grp->'categories') WITH ORDINALITY AS c(value, ordinality)`;

/** The parameter PAYCHECK_DEFAULTS_SEED_SQL takes: the default set as JSON. */
export const paycheckDefaultsSeedParameter = (): string => JSON.stringify(PAYCHECK_CATEGORY_DEFAULTS);

/**
 * Seeds `tenantId`'s default paycheck categories in `trx` (a control-plane transaction creating
 * the tenant): the tenant set for this transaction while the rows go in, then whatever was set
 * before.
 */
export async function seedPaycheckCategoryDefaults(trx: Transaction<DB> | Kysely<DB>, tenantId: number): Promise<void> {
  const before = await sql<{ setting: string | null }>`SELECT current_setting('app.current_tenant_id', true) AS setting`.execute(trx);
  await sql`SELECT set_config('app.current_tenant_id', ${String(tenantId)}, true)`.execute(trx);
  await trx.executeQuery(CompiledQuery.raw(PAYCHECK_DEFAULTS_SEED_SQL, [paycheckDefaultsSeedParameter()]));
  await sql`SELECT set_config('app.current_tenant_id', ${before.rows[0]?.setting ?? ''}, true)`.execute(trx);
}
