import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { assertTransactionsOpen } from '../budgetPeriods/closedPeriods.js';
import { lockTransactions } from '../transactions/locks.js';

/**
 * The balance adjustment an import adds beside each of its new rows, where the account's balance
 * has their money already (investment_activity_details.offset_transaction_id). It follows its row:
 * it moves, changes and goes with it, so the balance stays as it is on every day.
 */

/** The adjustments beside the transactions `ids`, but for those among them, locked and in no closed period. */
async function offsetsBeside(ids: readonly number[], forDelete: boolean): Promise<number[]> {
  if (ids.length === 0) return [];
  const rows = await getDb()
    .selectFrom('investment_activity_details')
    .select('offset_transaction_id as id')
    .where('transaction_id', 'in', ids)
    .where('offset_transaction_id', 'is not', null)
    .execute();
  const offsets = rows.flatMap(({ id }) => (id === null || ids.includes(id) ? [] : [id]));
  if (offsets.length === 0) return [];
  await lockTransactions((eb) => eb('id', 'in', offsets), { forDelete });
  await assertTransactionsOpen(offsets);
  return offsets;
}

/** Before the transactions `ids` are deleted: deletes the adjustments beside them. */
export async function releaseOffsets(ids: readonly number[]): Promise<void> {
  const offsets = await offsetsBeside(ids, true);
  if (offsets.length > 0) await getDb().deleteFrom('transactions').where('id', 'in', offsets).execute();
}

/** After the amount or the day of the transactions `ids` changed: gives the adjustments beside them theirs. */
export async function followOffsets(ids: readonly number[]): Promise<void> {
  const offsets = await offsetsBeside(ids, false);
  if (offsets.length === 0) return;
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
