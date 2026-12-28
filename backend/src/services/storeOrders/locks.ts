import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { refuseIfBusy } from '../../utils/apiError.js';
import { orderBusy } from './StoreOrderError.js';

/** pg_advisory_xact_lock's class for a tenant's store orders ('STOR'). */
const STORE_ORDERS_LOCK_CLASS = 0x53544f52;

/**
 * Every write of a tenant's stores, orders and card endings takes this first, so two imports of
 * the same orders take turns, and the matching rule never pairs charges and transactions another
 * write is pairing. A wait past the lock timeout is a 409 to try again.
 */
export async function lockStoreOrders(): Promise<void> {
  await refuseIfBusy(() => sql`SELECT pg_advisory_xact_lock(${STORE_ORDERS_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb()), orderBusy());
}
