import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { centsToAmount, numericToCents } from '../../utils/money.js';
import { assertTransactionsOpen } from '../budgetPeriods/closedPeriods.js';
import { lockTransactions } from '../transactions/locks.js';

/**
 * The balance adjustments an import adds beside its new rows, one a day, where the account's
 * balance has their money already (investment_activity_details.offset_transaction_id).
 */

/** Before the transactions `ids` are deleted: takes their part out of the adjustments beside them, so the balance stays as it is. */
export async function releaseOffsets(ids: readonly number[]): Promise<void> {
  if (ids.length === 0) return;
  const { rows } = await sql<{ id: number; amount: string }>`
    SELECT d.offset_transaction_id AS id, SUM(t.amount) AS amount
      FROM investment_activity_details d
      JOIN transactions t ON t.id = d.transaction_id
     WHERE d.transaction_id = ANY (${[...ids]}::int[]) AND d.offset_transaction_id IS NOT NULL AND d.offset_transaction_id <> ALL (${[...ids]}::int[])
     GROUP BY d.offset_transaction_id
     ORDER BY d.offset_transaction_id
  `.execute(getDb());
  if (rows.length === 0) return;
  const offsetIds = rows.map((row) => row.id);
  await lockTransactions((eb) => eb('id', 'in', offsetIds), { forDelete: true });
  await assertTransactionsOpen(offsetIds);
  const offsets = await getDb().selectFrom('transactions').select(['id', 'amount']).where('id', 'in', offsetIds).execute();
  for (const offset of offsets) {
    const cents = numericToCents(offset.amount) + numericToCents(rows.find((row) => row.id === offset.id)?.amount ?? '0');
    if (cents === 0) await getDb().deleteFrom('transactions').where('id', '=', offset.id).execute();
    else await getDb().updateTable('transactions').set({ amount: centsToAmount(cents) }).where('id', '=', offset.id).execute();
  }
}
