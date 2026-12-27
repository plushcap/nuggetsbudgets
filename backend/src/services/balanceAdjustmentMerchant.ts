import { currentTenant, getDb } from '../db/withTenant.js';

/** The merchant the ledger's settings give its balance adjustments, or null: read from the control-plane row of the active tenant. */
export async function balanceAdjustmentMerchantId(): Promise<number | null> {
  const row = await getDb().selectFrom('tenants').select('balance_adjustment_merchant_id').where('id', '=', currentTenant).executeTakeFirst();
  return row?.balance_adjustment_merchant_id ?? null;
}
