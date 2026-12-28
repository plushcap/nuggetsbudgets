import { sql } from 'kysely';
import { uniqueUuids, type Store, type StoreCreateBody, type StoreUpdateBody } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { violates } from '../../utils/errors.js';
import { present } from '../../utils/present.js';
import { invalidReference, storeHasOrders, storeNameTaken, storeNotFound } from './StoreOrderError.js';
import { lockStoreOrders } from './locks.js';
import { linkChargesByRule } from './matching.js';

/** The tenant's stores (/api/stores): shared data, on the request's tenant transaction (getDb(), RLS). */

async function storeRows(uuid: string | null): Promise<Store[]> {
  const { rows } = await sql<Store>`
    SELECT s.uuid, s.name, s.order_link,
           (SELECT count(*)::int FROM store_orders o WHERE o.store_id = s.id) AS order_count,
           COALESCE((SELECT jsonb_agg(jsonb_build_object('uuid', m.uuid, 'name', m.name) ORDER BY lower(m.name), m.id) FROM merchants m WHERE m.store_id = s.id), '[]'::jsonb) AS merchants
      FROM stores s
     WHERE ${uuid}::uuid IS NULL OR s.uuid = ${uuid}::uuid
     ORDER BY lower(s.name), s.id
  `.execute(getDb());
  return rows;
}

export const listStores = async (): Promise<{ stores: Store[] }> => ({ stores: await storeRows(null) });

/** The id of the store `uuid` names, once the orders' lock is held; undefined when there is none. */
export const storeByUuid = (uuid: string) => getDb().selectFrom('stores').select(['id', 'uuid', 'order_link']).where('uuid', '=', uuid).executeTakeFirst();

/**
 * The store's charges come in under exactly these merchants. One of another store moves here: a
 * merchant is one store's. They are a person's choice now, not the import's to merge away.
 */
async function setMerchants(storeId: number, uuids: readonly string[]): Promise<void> {
  const wanted = uniqueUuids(uuids);
  const found = wanted.length === 0 ? [] : await getDb().selectFrom('merchants').select('id').where('uuid', 'in', wanted).orderBy('id').forNoKeyUpdate().execute();
  if (found.length !== wanted.length) throw invalidReference('merchant_uuids', 'a merchant');
  const ids = found.map((merchant) => merchant.id);
  await sql`UPDATE merchants SET store_id = NULL WHERE store_id = ${storeId} AND id <> ALL (${ids}::int[])`.execute(getDb());
  if (ids.length > 0) await getDb().updateTable('merchants').set({ store_id: storeId, created_by_import: false }).where('id', 'in', ids).execute();
}

async function answer(uuid: string): Promise<Store> {
  return present((await storeRows(uuid))[0], 'the store just saved');
}

export async function createStore(body: StoreCreateBody): Promise<Store> {
  await lockStoreOrders();
  try {
    const store = await getDb()
      .insertInto('stores')
      .values({ name: body.name, order_link: body.order_link ?? null })
      .returning(['id', 'uuid'])
      .executeTakeFirstOrThrow();
    if (body.merchant_uuids) await setMerchants(store.id, body.merchant_uuids);
    return await answer(store.uuid);
  } catch (err) {
    if (violates(err, 'unique', 'stores_name_key')) throw storeNameTaken();
    throw err;
  }
}

/** The fields sent; new merchants match the store's charges again. */
export async function updateStore(uuid: string, body: StoreUpdateBody): Promise<Store> {
  await lockStoreOrders();
  const store = await storeByUuid(uuid);
  if (!store) throw storeNotFound();
  if (body.name !== undefined || body.order_link !== undefined) {
    try {
      await getDb().updateTable('stores').set({ name: body.name, order_link: body.order_link }).where('id', '=', store.id).execute();
    } catch (err) {
      if (violates(err, 'unique', 'stores_name_key')) throw storeNameTaken();
      throw err;
    }
  }
  if (body.merchant_uuids) {
    await setMerchants(store.id, body.merchant_uuids);
    await linkChargesByRule();
  }
  return answer(store.uuid);
}

/** Only one with no orders; its merchants stay, of no store. */
export async function deleteStore(uuid: string): Promise<void> {
  await lockStoreOrders();
  const store = (await storeRows(uuid))[0];
  if (!store) throw storeNotFound();
  if (store.order_count > 0) throw storeHasOrders(store.order_count);
  await getDb().deleteFrom('stores').where('uuid', '=', uuid).execute();
}
