import { sql, type RawBuilder } from 'kysely';
import { CHARGE_MATCH_DAYS } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { lockTransactionsForReference } from '../transactions/locks.js';
import { cardAccounts, freeTransaction, paidElsewhere } from './chargeSql.js';
import { lockStoreOrders } from './locks.js';

const logger = createLogger({ service: 'StoreOrderMatching' });

/** Charges still without a transaction, which the rule may link: `c`. */
const isOpen = sql<boolean>`(c.transaction_id IS NULL AND NOT c.auto_link_off AND NOT ${paidElsewhere})`;

/**
 * The pairs of the first pass: a transaction that carries the order's number (its external id) and
 * the charge's amount. A number is the store's own, so not a transaction under another store's
 * merchant.
 */
const byOrderNumber = sql`
  SELECT c.id AS charge_id, t.id AS transaction_id, true AS sure
    FROM store_order_charges c
    JOIN store_orders o ON o.id = c.order_id
    JOIN transactions t ON t.external_transaction_id = o.order_number AND t.amount = c.amount
    LEFT JOIN merchants m ON m.id = t.merchant_id
   WHERE ${isOpen} AND ${freeTransaction} AND (m.store_id IS NULL OR m.store_id = o.store_id)`;

/**
 * The pairs of the second: the charge's amount, under a merchant of its store, at most
 * CHARGE_MATCH_DAYS days from it, on the account of its card (any account when the store shows no
 * card). One whose card nobody has said yet could be on any account too: it is no `sure` pair, but
 * the transaction may be its, so it isn't another charge's without doubt either. Not a transaction
 * that carries the number of another order of the store. Each side is
 * picked first (MATERIALIZED), or the planner may compare every open charge with every
 * transaction of the store.
 */
const byAmountAndDay = sql`
  WITH open AS MATERIALIZED (
    SELECT c.id, c.amount, c.charge_date, c.card_ending, c.order_id, o.store_id
      FROM store_order_charges c JOIN store_orders o ON o.id = c.order_id WHERE ${isOpen}
  ), free AS MATERIALIZED (
    SELECT t.id, t.amount, t.transaction_date, t.account_id, t.external_transaction_id, m.store_id
      FROM transactions t JOIN merchants m ON m.id = t.merchant_id
     WHERE m.store_id IS NOT NULL AND ${freeTransaction}
  ), cards AS MATERIALIZED (SELECT ca.ending, ca.account_id FROM ${cardAccounts} ca)
  SELECT c.id AS charge_id, t.id AS transaction_id, c.card_ending IS NULL OR ca.ending IS NOT NULL AS sure
    FROM open c
    LEFT JOIN cards ca ON ca.ending = c.card_ending
    JOIN free t ON t.store_id = c.store_id AND t.amount = c.amount
         AND t.transaction_date BETWEEN c.charge_date - ${CHARGE_MATCH_DAYS}::int AND c.charge_date + ${CHARGE_MATCH_DAYS}::int
   WHERE (ca.ending IS NULL OR ca.account_id = t.account_id)
     AND NOT EXISTS (SELECT 1 FROM store_orders other
                      WHERE other.store_id = c.store_id AND other.order_number = t.external_transaction_id AND other.id <> c.order_id)`;

/** Link the `sure` pairs where the charge fits that one transaction alone, and the transaction that one charge. */
async function linkOnlyPairs(pairs: RawBuilder<unknown>): Promise<number> {
  const { rows } = await sql<{ charge_id: number; transaction_id: number }>`
    SELECT charge_id, transaction_id
      FROM (SELECT p.*, count(*) OVER (PARTITION BY charge_id) AS transactions, count(*) OVER (PARTITION BY transaction_id) AS charges
              FROM (${pairs}) p) counted
     WHERE sure AND transactions = 1 AND charges = 1
  `.execute(getDb());
  if (rows.length === 0) return 0;
  // Locked as a foreign key check would: one being deleted is waited for, and then left out.
  const there = new Set(await lockTransactionsForReference((eb) => eb('id', 'in', rows.map((row) => row.transaction_id))));
  const kept = rows.filter((row) => there.has(row.transaction_id));
  if (kept.length === 0) return 0;
  await sql`
    UPDATE store_order_charges c SET transaction_id = p.transaction_id, link_method = 'rule'
      FROM unnest(${kept.map((row) => row.charge_id)}::int[], ${kept.map((row) => row.transaction_id)}::int[]) AS p(charge_id, transaction_id)
     WHERE c.id = p.charge_id
  `.execute(getDb());
  return kept.length;
}

/**
 * Link each charge without a transaction to the one it is, when there is no doubt which: the one
 * place that links on its own. Two of the same price a few days apart are left for a person. It
 * never changes a link there is, nor links a charge a person unlinked, and a link changes no
 * figure, so a closed period's transaction is linked too. Runs after a bank sync and an import, and
 * when a store's merchants or a card's account change. Answers how many it linked.
 */
export async function linkChargesByRule(): Promise<number> {
  // Nothing to find (no orders kept, or all linked): the sync needn't take the lock.
  const { rows } = await sql`SELECT 1 FROM store_order_charges c WHERE ${isOpen} LIMIT 1`.execute(getDb());
  if (rows.length === 0) return 0;
  await lockStoreOrders();
  const linked = (await linkOnlyPairs(byOrderNumber)) + (await linkOnlyPairs(byAmountAndDay));
  if (linked > 0) logger.info({ linked }, 'Order charges linked to their transactions');
  return linked;
}
