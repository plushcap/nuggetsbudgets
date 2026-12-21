import { CompiledQuery, sql, type Kysely, type Transaction } from 'kysely';
import type { DB } from '../db/schema.generated.js';
import { PAYCHECK_DEFAULTS_SEED_SQL, paycheckDefaultsSeedParameter } from './paychecks/defaults.js';
import { DOCUMENT_FOLDERS_SEED_SQL, documentFolderSeedParameter } from './attachments/library.js';

/**
 * What a new ledger starts with: each statement runs with its parameter while the ledger is set
 * (its rows' tenant_id defaults to it). Its default paycheck categories, then its default
 * document folders. Both ways a ledger is made, and a test ledger, run them all.
 */
export const TENANT_DEFAULT_SEEDS: ReadonlyArray<readonly [statement: string, parameter: () => string]> = [
  [PAYCHECK_DEFAULTS_SEED_SQL, paycheckDefaultsSeedParameter],
  [DOCUMENT_FOLDERS_SEED_SQL, documentFolderSeedParameter],
];

/**
 * Seeds ledger `tenantId`'s defaults in `trx`, a control-plane transaction making the ledger: the
 * ledger set for the transaction while the rows go in, then whatever was set before.
 */
export async function seedTenantDefaults(trx: Transaction<DB> | Kysely<DB>, tenantId: number): Promise<void> {
  const before = await sql<{ setting: string | null }>`SELECT current_setting('app.current_tenant_id', true) AS setting`.execute(trx);
  await sql`SELECT set_config('app.current_tenant_id', ${String(tenantId)}, true)`.execute(trx);
  for (const [statement, parameter] of TENANT_DEFAULT_SEEDS) await trx.executeQuery(CompiledQuery.raw(statement, [parameter()]));
  await sql`SELECT set_config('app.current_tenant_id', ${before.rows[0]?.setting ?? ''}, true)`.execute(trx);
}
