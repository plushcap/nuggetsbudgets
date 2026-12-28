import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';

/** What the store orders keep of a row that another takes the place of (a merge, a delete with a replacement). */

/** The products filed under budget item `fromId` are under `toId`: the next order of one is offered it. The caller holds the orders' lock. */
export async function moveOrderItemsToBudgetItem(fromId: number, toId: number): Promise<void> {
  await getDb().updateTable('store_order_items').set({ budget_item_id: toId }).where('budget_item_id', '=', fromId).execute();
}

/** The store whose charges come in under merchant `fromId` is `toId`'s, unless it has one of its own. */
export async function moveMerchantStore(fromId: number, toId: number): Promise<void> {
  await sql`
    UPDATE merchants t SET store_id = s.store_id FROM merchants s
     WHERE t.id = ${toId} AND s.id = ${fromId} AND t.store_id IS NULL AND s.store_id IS NOT NULL
  `.execute(getDb());
}
