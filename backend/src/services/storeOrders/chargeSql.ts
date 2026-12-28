import { sql, type RawBuilder } from 'kysely';

/** The SQL the reads and the matching rule share: whose card an ending is, and which charges and transactions are free. */

/**
 * Card endings and their accounts: `ending`, `account_id` (null: a card not kept here), `said`. What
 * a person said (payment_cards) comes first; else the one account whose own number ends so. An ending
 * that two accounts' numbers share has no row until a person says whose it is.
 */
export const cardAccounts = sql`(
  SELECT pc.ending::text AS ending, pc.account_id, true AS said FROM payment_cards pc
  UNION ALL
  SELECT own.ending, min(own.id), false
    FROM (SELECT a.id, right(regexp_replace(a.account_number, '\\D', '', 'g'), 4) AS ending FROM accounts a WHERE a.account_number IS NOT NULL) own
   WHERE length(own.ending) = 4 AND NOT EXISTS (SELECT 1 FROM payment_cards pc WHERE pc.ending = own.ending)
   GROUP BY own.ending HAVING count(*) = 1
)`;

/** Whether the charge `c` was paid with something not kept here: marked so, or its card is. */
export const paidElsewhere = sql<boolean>`(c.paid_elsewhere OR EXISTS (SELECT 1 FROM payment_cards pc WHERE pc.ending = c.card_ending AND pc.account_id IS NULL))`;

/**
 * A transaction an order's charge may be: a row of an account, not one split of one, not a side of a
 * transfer, and no other charge's. On `transactions t`.
 */
export const freeTransaction = sql<boolean>`(
  t.parent_transaction_id IS NULL AND t.transfer_transaction_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM store_order_charges taken WHERE taken.transaction_id = t.id)
)`;

/** Whether the order `o` has `pattern` (a LIKE pattern) in its number or in one of its items' names. */
export const orderMatches = (pattern: string | RawBuilder<unknown>) =>
  sql<boolean>`(o.order_number ILIKE ${pattern} OR o.id IN (SELECT i.order_id FROM store_order_items i WHERE i.name ILIKE ${pattern}))`;
