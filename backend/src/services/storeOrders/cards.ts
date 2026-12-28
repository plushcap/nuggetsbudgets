import { sql } from 'kysely';
import type { PaymentCard, PaymentCardBody, PaymentCardList } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { invalidReference } from './StoreOrderError.js';
import { cardAccounts } from './chargeSql.js';
import { lockStoreOrders } from './locks.js';
import { linkChargesByRule } from './matching.js';

/** GET /api/store-orders/cards: every card ending a person has said, or a charge shows. */
export async function listPaymentCards(): Promise<PaymentCardList> {
  const { rows } = await sql<{ ending: string; said: boolean | null; account_uuid: string | null; account_name: string | null; charge_count: number }>`
    WITH endings AS (
      SELECT ending::text AS ending FROM payment_cards
      UNION
      SELECT card_ending::text FROM store_order_charges WHERE card_ending IS NOT NULL
    )
    SELECT e.ending, ca.said, a.uuid AS account_uuid, a.name AS account_name,
           (SELECT count(*)::int FROM store_order_charges c WHERE c.card_ending = e.ending) AS charge_count
      FROM endings e
      LEFT JOIN ${cardAccounts} ca ON ca.ending = e.ending
      LEFT JOIN accounts a ON a.id = ca.account_id
     ORDER BY e.ending
  `.execute(getDb());
  return {
    cards: rows.map((row): PaymentCard => ({
      ending: row.ending,
      kept: row.said === null ? 'unknown' : row.account_uuid === null ? 'elsewhere' : 'account',
      account: row.account_uuid === null || row.account_name === null ? null : { uuid: row.account_uuid, name: row.account_name },
      from_account_number: row.said === false,
      charge_count: row.charge_count,
    })),
  };
}

/** PUT /api/store-orders/cards: whose card an ending is; the charges paid with it are matched again. */
export async function savePaymentCard(body: PaymentCardBody): Promise<PaymentCardList> {
  await lockStoreOrders();
  if (body.kept === 'unknown') {
    await getDb().deleteFrom('payment_cards').where('ending', '=', body.ending).execute();
  } else {
    let accountId: number | null = null;
    if (body.account_uuid !== undefined) {
      const account = await getDb().selectFrom('accounts').select('id').where('uuid', '=', body.account_uuid).forKeyShare().executeTakeFirst();
      if (!account) throw invalidReference('account_uuid', 'an account');
      accountId = account.id;
    }
    await getDb()
      .insertInto('payment_cards')
      .values({ ending: body.ending, account_id: accountId })
      .onConflict((conflict) => conflict.columns(['tenant_id', 'ending']).doUpdateSet({ account_id: accountId }))
      .execute();
  }
  await linkChargesByRule();
  return listPaymentCards();
}
