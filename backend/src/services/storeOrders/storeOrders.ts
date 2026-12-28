import { sql, type RawBuilder } from 'kysely';
import {
  CHARGE_CANDIDATE_DAYS,
  CHARGE_MATCH_DAYS,
  FIRST_LOOK_DAYS,
  itemPriceCents,
  planOrderSplit,
  uniqueUuids,
  type ChargeCandidates,
  type MissingOrderList,
  type StoreOrder,
  type StoreOrderChargeUpdateBody,
  type StoreOrderItemBudgetsBody,
  type StoreOrderList,
  type StoreOrderListQuery,
  type StoreOrderMissingQuery,
  type StoreOrderSplitBody,
  type TransactionOrder,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { addDays } from '../../utils/calendarDate.js';
import { containsPattern } from '../../utils/likePattern.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { oneRow, present } from '../../utils/present.js';
import { lockTransactionsForReference } from '../transactions/locks.js';
import { notFound } from '../transactions/refusal.js';
import { splitTransaction } from '../transactions/splits.js';
import { updateTransaction } from '../transactions/update.js';
import { cardAccounts, freeTransaction, orderMatches, paidElsewhere } from './chargeSql.js';
import { lockStoreOrders } from './locks.js';
import { orderDay, readOrders, transactionAnswer, transactionColumns, transactionJoins, type TransactionColumns } from './orderRows.js';
import {
  alreadySplit,
  cannotSplit,
  chargeNotFound,
  chargeNotLinked,
  invalidReference,
  oneBudgetItemOfSplit,
  orderNotFound,
  transactionHasOrder,
  transactionIsSplit,
  transactionWithoutPeriod,
} from './StoreOrderError.js';

/**
 * A tenant's store orders (/api/store-orders): what was bought, and the transactions that paid for
 * it. Shared data, on the request's tenant transaction (getDb(), RLS). An order changes no money: a
 * link or a budget item put on a product here moves no figure. Only a split does
 * ({@link splitByItems}), and it is the transactions' own split.
 */

const and = (conditions: RawBuilder<unknown>[]) => sql.join(conditions, sql` AND `);

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** GET /api/store-orders: a page of orders, the latest first. */
export async function listOrders(query: StoreOrderListQuery): Promise<StoreOrderList> {
  const { page, limit } = query;
  const where: RawBuilder<unknown>[] = [sql`true`];
  if (query.store) where.push(sql`o.store_id = (SELECT id FROM stores WHERE uuid = ${query.store})`);
  if (query.person) where.push(sql`o.person_id = (SELECT id FROM household_people WHERE uuid = ${query.person})`);
  if (query.status) where.push(sql`o.status = ${query.status}`);
  if (query.date_from) where.push(sql`${orderDay} >= ${query.date_from}::date`);
  if (query.date_to) where.push(sql`${orderDay} <= ${query.date_to}::date`);
  if (query.search?.trim()) {
    where.push(orderMatches(containsPattern(query.search.trim())));
  }
  if (query.view === 'needs_transaction') where.push(sql`o.id IN (SELECT c.order_id FROM store_order_charges c WHERE c.transaction_id IS NULL AND NOT ${paidElsewhere})`);
  if (query.view === 'no_items') where.push(sql`NOT EXISTS (SELECT 1 FROM store_order_items i WHERE i.order_id = o.id)`);
  const { rows } = await sql<{ total: number }>`SELECT count(*)::int AS total FROM store_orders o WHERE ${and(where)}`.execute(getDb());
  return { orders: await readOrders(and(where), { limit, offset: (page - 1) * limit }), total: oneRow(rows, 'count(*)').total, page, limit };
}

/** GET /api/store-orders/:uuid */
export async function getOrder(uuid: string): Promise<StoreOrder> {
  const [order] = await readOrders(sql`o.uuid = ${uuid}`);
  if (!order) throw orderNotFound();
  return order;
}

/** GET /api/store-orders/transaction/:transactionUuid: the order it paid for; a split's is its transaction's. */
export async function orderOfTransaction(uuid: string): Promise<TransactionOrder> {
  const transaction = await getDb().selectFrom('transactions').select(['id', 'parent_transaction_id']).where('uuid', '=', uuid).executeTakeFirst();
  if (!transaction) throw notFound('Transaction not found');
  const charge = await getDb()
    .selectFrom('store_order_charges')
    .select(['uuid', 'order_id'])
    .where('transaction_id', '=', transaction.parent_transaction_id ?? transaction.id)
    .executeTakeFirst();
  if (!charge) return { order: null, charge_uuid: null };
  return { order: present((await readOrders(sql`o.id = ${charge.order_id}`))[0], "the charge's order"), charge_uuid: charge.uuid };
}

/**
 * GET /api/store-orders/missing: transactions under a store's merchants that no order has, the
 * latest first. Only from the store's first order on: before it, none was kept. A store with no
 * order yet has its last FIRST_LOOK_DAYS days: where to start.
 */
export async function transactionsWithoutOrder({ page, limit, store }: StoreOrderMissingQuery): Promise<MissingOrderList> {
  const missing = sql`
      FROM (SELECT s.id, s.uuid, s.name, COALESCE(min(${orderDay}), app_today() - ${FIRST_LOOK_DAYS}::int) AS since FROM stores s LEFT JOIN store_orders o ON o.store_id = s.id
             WHERE ${store ?? null}::uuid IS NULL OR s.uuid = ${store ?? null}::uuid GROUP BY s.id) st
      JOIN merchants sm ON sm.store_id = st.id
      JOIN transactions t ON t.merchant_id = sm.id AND t.transaction_date >= st.since
     WHERE ${freeTransaction}`;
  const { rows: counted } = await sql<{ total: number }>`SELECT count(*)::int AS total ${missing}`.execute(getDb());
  const { rows } = await sql<TransactionColumns & { store_uuid: string; store_name: string }>`
    WITH page AS (SELECT t.*, st.uuid AS store_uuid, st.name AS store_name ${missing} ORDER BY t.transaction_date DESC, t.id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit})
    SELECT t.store_uuid, t.store_name, ${transactionColumns} FROM page t ${transactionJoins} ORDER BY t.transaction_date DESC, t.id DESC
  `.execute(getDb());
  return {
    transactions: rows.map((row) => ({ ...transactionAnswer(row), store: { uuid: row.store_uuid, name: row.store_name } })),
    total: oneRow(counted, 'count(*)').total,
    page,
    limit,
  };
}

/** The most transactions offered for a charge. */
const CANDIDATES_MAX = 25;

/** GET /api/store-orders/charges/:uuid/candidates: the transactions it may be, for a person to pick from. */
export async function chargeCandidates(uuid: string): Promise<ChargeCandidates> {
  const charge = await getDb().selectFrom('store_order_charges').select(['id', 'amount', 'charge_date']).where('uuid', '=', uuid).executeTakeFirst();
  if (!charge) throw chargeNotFound();
  // The days as values: a day worked out from a column can't use the date index under RLS.
  const from = addDays(charge.charge_date, -CHARGE_CANDIDATE_DAYS);
  const to = addDays(charge.charge_date, CHARGE_CANDIDATE_DAYS);
  const { rows } = await sql<TransactionColumns & { days_apart: number; same_card: boolean; store_merchant: boolean }>`
    WITH found AS (
      SELECT t.*, abs(t.transaction_date - c.charge_date) AS days_apart,
             EXISTS (SELECT 1 FROM ${cardAccounts} ca WHERE ca.ending = c.card_ending AND ca.account_id = t.account_id) AS same_card,
             EXISTS (SELECT 1 FROM merchants sm WHERE sm.id = t.merchant_id AND sm.store_id = o.store_id) AS store_merchant
        FROM store_order_charges c
        JOIN store_orders o ON o.id = c.order_id
        JOIN transactions t ON t.amount = ${charge.amount}::numeric AND t.transaction_date BETWEEN ${from}::date AND ${to}::date
       WHERE c.id = ${charge.id} AND ${freeTransaction}
    )
    SELECT t.days_apart, t.same_card, t.store_merchant, ${transactionColumns} FROM found t ${transactionJoins}
     ORDER BY t.same_card::int + t.store_merchant::int + (t.days_apart <= ${CHARGE_MATCH_DAYS}::int)::int DESC, t.days_apart, t.id
     LIMIT ${CANDIDATES_MAX}
  `.execute(getDb());
  return { candidates: rows.map((row) => ({ ...transactionAnswer(row), days_apart: row.days_apart, same_card: row.same_card, store_merchant: row.store_merchant })) };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** A charge, once the orders' lock is held. */
async function chargeByUuid(uuid: string) {
  const charge = await getDb()
    .selectFrom('store_order_charges as c')
    .innerJoin('store_orders as o', 'o.id', 'c.order_id')
    .select(['c.id', 'c.transaction_id', 'c.order_id', 'o.uuid as order_uuid'])
    .where('c.uuid', '=', uuid)
    .executeTakeFirst();
  if (!charge) throw chargeNotFound();
  return charge;
}

/**
 * PATCH /api/store-orders/charges/:uuid: its transaction, chosen by a person, whatever its amount or
 * day; none, and the rule leaves it alone from then on; or that it was paid elsewhere.
 */
export async function updateCharge(uuid: string, body: StoreOrderChargeUpdateBody): Promise<StoreOrder> {
  await lockStoreOrders();
  const charge = await chargeByUuid(uuid);
  const set = (values: { transaction_id: number | null; link_method: string | null; auto_link_off?: boolean; paid_elsewhere: boolean }) =>
    getDb().updateTable('store_order_charges').set(values).where('id', '=', charge.id).execute();
  if (body.transaction_uuid) {
    const transaction = await getDb().selectFrom('transactions').select(['id', 'parent_transaction_id']).where('uuid', '=', body.transaction_uuid).executeTakeFirst();
    // Locked as the key check would: one being deleted is waited for, and then isn't there.
    if (!transaction || (await lockTransactionsForReference((eb) => eb('id', '=', transaction.id))).length === 0) throw invalidReference('transaction_uuid', 'a transaction');
    if (transaction.parent_transaction_id !== null) throw transactionIsSplit();
    const taken = await getDb()
      .selectFrom('store_order_charges as c')
      .innerJoin('store_orders as o', 'o.id', 'c.order_id')
      .select(['o.uuid', 'o.order_number'])
      .where('c.transaction_id', '=', transaction.id)
      .where('c.id', '<>', charge.id)
      .executeTakeFirst();
    if (taken) throw transactionHasOrder(taken);
    await set({ transaction_id: transaction.id, link_method: 'person', auto_link_off: false, paid_elsewhere: false });
  } else if (body.transaction_uuid === null) {
    await set({ transaction_id: null, link_method: null, auto_link_off: true, paid_elsewhere: false });
  } else {
    // Paid elsewhere: it has no transaction. Taken back, the rule may look for it again,
    // unless a person had unlinked it before.
    if (body.paid_elsewhere) await set({ transaction_id: null, link_method: null, paid_elsewhere: true });
    else await getDb().updateTable('store_order_charges').set({ paid_elsewhere: false }).where('id', '=', charge.id).execute();
  }
  return getOrder(charge.order_uuid);
}

/** DELETE /api/store-orders/charges/:uuid: a charge the store never made (one left pending); its transaction stays. */
export async function deleteCharge(uuid: string): Promise<StoreOrder> {
  await lockStoreOrders();
  const charge = await chargeByUuid(uuid);
  await getDb().deleteFrom('store_order_charges').where('id', '=', charge.id).execute();
  return getOrder(charge.order_uuid);
}

/** DELETE /api/store-orders/:uuid: the order with its items and charges; the transactions stay as they are. */
export async function deleteOrder(uuid: string): Promise<void> {
  await lockStoreOrders();
  const gone = await getDb().deleteFrom('store_orders').where('uuid', '=', uuid).returning('id').executeTakeFirst();
  if (!gone) throw orderNotFound();
}

/** Put each product of `order` under its budget item. Answers the items by uuid; one that isn't the order's is refused. */
async function saveItemBudgets(orderId: number, items: readonly { item_uuid: string; budget_item_uuid: string | null }[]) {
  const rows = await getDb().selectFrom('store_order_items').select(['id', 'uuid', 'name', 'quantity', 'unit_price', 'line_total']).where('order_id', '=', orderId).execute();
  const byUuid = new Map(rows.map((row) => [row.uuid, row]));
  const wanted = uniqueUuids(items.flatMap((item) => (item.budget_item_uuid === null ? [] : [item.budget_item_uuid])));
  // Locked as the key check would, in id order: one being deleted is waited for, and then isn't there.
  const budgets = wanted.length === 0 ? [] : await getDb().selectFrom('budget_items').select(['id', 'uuid']).where('uuid', 'in', wanted).orderBy('id').forKeyShare().execute();
  const budgetIds = new Map(budgets.map((budget) => [budget.uuid, budget.id]));
  const chosen = items.map((item) => {
    const row = byUuid.get(item.item_uuid.toLowerCase());
    if (!row) throw invalidReference('item_uuid', 'an item of another order, or one');
    const budgetId = item.budget_item_uuid === null ? null : budgetIds.get(item.budget_item_uuid.toLowerCase());
    if (budgetId === undefined) throw invalidReference('budget_item_uuid', 'a budget item');
    return { ...row, budgetId };
  });
  for (const { id, budgetId } of chosen) await getDb().updateTable('store_order_items').set({ budget_item_id: budgetId }).where('id', '=', id).execute();
  return new Map(chosen.map((item) => [item.uuid, item]));
}

/** PUT /api/store-orders/:uuid/item-budgets: where its products go; no transaction changes. */
export async function setItemBudgets(uuid: string, body: StoreOrderItemBudgetsBody): Promise<StoreOrder> {
  await lockStoreOrders();
  const order = await getDb().selectFrom('store_orders').select('id').where('uuid', '=', uuid).executeTakeFirst();
  if (!order) throw orderNotFound();
  await saveItemBudgets(order.id, body.items);
  return getOrder(uuid);
}

/** A split's description, from the products under its budget item, as the column holds. */
function splitDescription(names: readonly string[]): string {
  const text = names.join(', ');
  return text.length <= 255 ? text : `${text.slice(0, 254).trimEnd()}…`;
}

/**
 * POST /api/store-orders/charges/:uuid/split: split its transaction by the items it paid for, one
 * split a budget item, each its products' share of what was charged (planOrderSplit: tax, shipping
 * and discounts spread by price, to the cent). Every item under one budget item files the whole
 * transaction there instead. The products keep their budget items, for the next order of them.
 */
export async function splitByItems(uuid: string, body: StoreOrderSplitBody, userId: number): Promise<StoreOrder> {
  await lockStoreOrders();
  const charge = await chargeByUuid(uuid);
  if (charge.transaction_id === null) throw chargeNotLinked();
  const transaction = await getDb()
    .selectFrom('transactions as t')
    .leftJoin('budget_period as p', 'p.id', 't.budget_period_id')
    .select(['t.uuid', 't.amount', 't.is_split_parent', 'p.uuid as period_uuid'])
    .where('t.id', '=', charge.transaction_id)
    .executeTakeFirstOrThrow();
  // Filed under no period, no budget would count it.
  if (transaction.period_uuid === null) throw transactionWithoutPeriod();
  const items = await saveItemBudgets(charge.order_id, body.items);
  const plan = planOrderSplit(
    numericToCents(transaction.amount),
    body.items.map((sent) => {
      const item = present(items.get(sent.item_uuid.toLowerCase()), 'the item just saved');
      const price = itemPriceCents({ quantity: Number(item.quantity), unit_price: item.unit_price === null ? null : Number(item.unit_price), line_total: item.line_total === null ? null : Number(item.line_total) });
      return { name: item.name, price_cents: price, budget_item_uuid: sent.budget_item_uuid };
    }),
  );
  if (plan.problem !== null) throw cannotSplit(plan.problem);
  const [only, ...others] = plan.parts;
  if (only && others.length === 0) {
    if (transaction.is_split_parent) throw oneBudgetItemOfSplit();
    const { budgetId } = present([...items.values()][0], 'an item of the only part');
    await updateTransaction(transaction.uuid, { budget_item_id: budgetId });
  } else {
    if (transaction.is_split_parent && !body.replace) throw alreadySplit();
    await splitTransaction(
      transaction.uuid,
      plan.parts.map((part) => ({
        amount: centsToNumber(part.cents),
        description: splitDescription(part.names),
        budget_item_uuid: part.budget_item_uuid,
        budget_period_uuid: transaction.period_uuid,
      })),
      plan.parts.map((part) => part.cents),
      userId,
    );
  }
  return getOrder(charge.order_uuid);
}
