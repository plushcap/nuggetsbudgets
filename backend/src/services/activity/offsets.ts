import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { assertTransactionsOpen } from '../budgetPeriods/closedPeriods.js';
import { lockTransactions } from '../transactions/locks.js';

/**
 * The balance adjustment an import adds beside each of its new rows, where the account's balance
 * has their money already (investment_activity_details.offset_transaction_id). It follows its row:
 * it moves, changes and goes with it, so the balance stays as it is on every day.
 */

/** The adjustments beside the transactions `ids`, but for those among them. */
const beside = (ids: readonly number[]) =>
  getDb()
    .selectFrom('investment_activity_details as d')
    .innerJoin('transactions as t', 't.id', 'd.transaction_id')
    .innerJoin('transactions as o', 'o.id', 'd.offset_transaction_id')
    .select('o.id')
    .where('t.id', 'in', ids)
    .where('o.id', 'not in', ids);

/** Before the transactions `ids` are deleted: deletes the adjustments beside them. */
export async function releaseOffsets(ids: readonly number[]): Promise<void> {
  if (ids.length === 0) return;
  const offsets = (await beside(ids).execute()).map((row) => row.id);
  if (offsets.length === 0) return;
  await lockTransactions((eb) => eb('id', 'in', offsets), { forDelete: true });
  await assertTransactionsOpen(offsets);
  await getDb().deleteFrom('transactions').where('id', 'in', offsets).execute();
}

/** After an edit of the transactions `ids`: gives the adjustments beside them their day and opposite amount, where those changed. */
export async function followOffsets(ids: readonly number[]): Promise<void> {
  const offsets = (await beside(ids).where(sql<boolean>`(o.amount, o.transaction_date) IS DISTINCT FROM (-t.amount, t.transaction_date)`).execute()).map((row) => row.id);
  if (offsets.length === 0) return;
  await lockTransactions((eb) => eb('id', 'in', offsets));
  await assertTransactionsOpen(offsets);
  await sql`
    UPDATE transactions o
       SET amount = -t.amount, transaction_date = t.transaction_date
      FROM investment_activity_details d
      JOIN transactions t ON t.id = d.transaction_id
     WHERE d.offset_transaction_id = o.id AND o.id = ANY (${offsets}::int[])
  `.execute(getDb());
}

/** Whether the transaction `id` is an adjustment beside an imported one. */
export async function isOffset(id: number): Promise<boolean> {
  return (await getDb().selectFrom('investment_activity_details').select('id').where('offset_transaction_id', '=', id).limit(1).executeTakeFirst()) !== undefined;
}
