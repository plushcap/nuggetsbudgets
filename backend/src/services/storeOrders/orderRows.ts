import { sql, type RawBuilder } from 'kysely';
import {
  storeOrderLink,
  type OrderTransaction,
  type StoreChargeLinkMethod,
  type StoreOrder,
  type StoreOrderCharge,
  type StoreOrderItem,
  type StoreOrderStatus,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { centsToNumber, numericToCents } from '../../utils/money.js';
import { paidElsewhere } from './chargeSql.js';

/** Reading orders whole: each with its store, its items and its charges with their transactions. */

const money = (value: string): number => centsToNumber(numericToCents(value));
const nullableMoney = (value: string | null): number | null => (value === null ? null : money(value));
const named = (uuid: string | null, name: string | null) => (uuid === null || name === null ? null : { uuid, name });

/** A transaction's columns as an order names it, from `t` with {@link transactionJoins}. */
export const transactionColumns = sql`
  t.uuid AS transaction_uuid, t.transaction_date, t.amount AS transaction_amount, t.description, t.is_split_parent,
  a.name AS account_name, m.name AS merchant_name, bi.uuid AS budget_item_uuid, bi.name AS budget_item_name`;
export const transactionJoins = sql`
  LEFT JOIN accounts a ON a.id = t.account_id
  LEFT JOIN merchants m ON m.id = t.merchant_id
  LEFT JOIN budget_items bi ON bi.id = t.budget_item_id`;

export interface TransactionColumns {
  transaction_uuid: string;
  transaction_date: string;
  transaction_amount: string;
  description: string | null;
  is_split_parent: boolean;
  account_name: string;
  merchant_name: string | null;
  budget_item_uuid: string | null;
  budget_item_name: string | null;
}

export const transactionAnswer = (row: TransactionColumns): OrderTransaction => ({
  uuid: row.transaction_uuid,
  transaction_date: row.transaction_date,
  amount: money(row.transaction_amount),
  description: row.description,
  account_name: row.account_name,
  merchant_name: row.merchant_name,
  budget_item: named(row.budget_item_uuid, row.budget_item_name),
  is_split_parent: row.is_split_parent,
});

interface ChargeRow extends Omit<TransactionColumns, 'transaction_uuid'> {
  order_id: number;
  uuid: string;
  charge_date: string;
  amount: string;
  pending: boolean;
  payment_method: string | null;
  card_ending: string | null;
  elsewhere: boolean;
  link_method: StoreChargeLinkMethod | null;
  transaction_uuid: string | null;
}

/** Rows by the order they are of, in the order they came. */
function byOrder<T extends { order_id: number }, A>(rows: readonly T[], answer: (row: T) => A): Map<number, A[]> {
  const map = new Map<number, A[]>();
  for (const row of rows) {
    const there = map.get(row.order_id);
    if (there) there.push(answer(row));
    else map.set(row.order_id, [answer(row)]);
  }
  return map;
}

export async function chargesOf(orderIds: readonly number[]): Promise<Map<number, StoreOrderCharge[]>> {
  const { rows } = await sql<ChargeRow>`
    SELECT c.order_id, c.uuid, c.charge_date, c.amount, c.pending, c.payment_method, c.card_ending, ${paidElsewhere} AS elsewhere, c.link_method, ${transactionColumns}
      FROM store_order_charges c
      LEFT JOIN transactions t ON t.id = c.transaction_id
      ${transactionJoins}
     WHERE c.order_id = ANY (${[...orderIds]}::int[])
     ORDER BY c.charge_date, c.id
  `.execute(getDb());
  return byOrder(rows, (row): StoreOrderCharge => ({
    uuid: row.uuid,
    charge_date: row.charge_date,
    amount: money(row.amount),
    pending: row.pending,
    payment_method: row.payment_method,
    card_ending: row.card_ending,
    paid_elsewhere: row.transaction_uuid === null && row.elsewhere,
    link_method: row.transaction_uuid === null ? null : row.link_method,
    transaction: row.transaction_uuid === null ? null : transactionAnswer({ ...row, transaction_uuid: row.transaction_uuid }),
  }));
}

interface ItemRow {
  order_id: number;
  uuid: string;
  name: string;
  quantity: string;
  unit_price: string | null;
  line_total: string | null;
  budget_uuid: string | null;
  budget_name: string | null;
  suggested_uuid: string | null;
  suggested_name: string | null;
}

/**
 * Each order's items. One with no budget item is offered where the same product (its name, ignoring
 * case) went last: the budget item it has in another order of the store, or the one its transaction
 * was filed under when it was all that order had. Never an archived one. `filed` is worked out once
 * (MATERIALIZED): just after a large import the planner would do it again for each item.
 */
async function itemsOf(orderIds: readonly number[]): Promise<Map<number, StoreOrderItem[]>> {
  const { rows } = await sql<ItemRow>`
    WITH wanted AS (
      SELECT i.*, o.store_id, lower(i.name) AS product FROM store_order_items i JOIN store_orders o ON o.id = i.order_id WHERE i.order_id = ANY (${[...orderIds]}::int[])
    ), filed AS MATERIALIZED (
      SELECT DISTINCT ON (o.store_id, lower(i.name)) o.store_id, lower(i.name) AS product, b.uuid, b.name
        FROM store_order_items i
        JOIN store_orders o ON o.id = i.order_id
        LEFT JOIN LATERAL (
          SELECT t.budget_item_id FROM store_order_charges c JOIN transactions t ON t.id = c.transaction_id
           WHERE i.budget_item_id IS NULL AND c.order_id = i.order_id AND t.budget_item_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM store_order_items more WHERE more.order_id = i.order_id AND more.id <> i.id)
           ORDER BY c.charge_date, c.id LIMIT 1) alone ON true
        JOIN budget_items b ON b.id = COALESCE(i.budget_item_id, alone.budget_item_id) AND b.status IS DISTINCT FROM 'archived'
       WHERE (o.store_id, lower(i.name)) IN (SELECT w.store_id, w.product FROM wanted w WHERE w.budget_item_id IS NULL)
       ORDER BY o.store_id, lower(i.name), o.order_date DESC NULLS LAST, i.id DESC
    )
    SELECT w.order_id, w.uuid, w.name, w.quantity, w.unit_price, w.line_total, b.uuid AS budget_uuid, b.name AS budget_name, f.uuid AS suggested_uuid, f.name AS suggested_name
      FROM wanted w
      LEFT JOIN budget_items b ON b.id = w.budget_item_id
      LEFT JOIN filed f ON w.budget_item_id IS NULL AND f.store_id = w.store_id AND f.product = w.product
     ORDER BY w.order_id, w.position, w.id
  `.execute(getDb());
  return byOrder(rows, (row): StoreOrderItem => ({
    uuid: row.uuid,
    name: row.name,
    quantity: Number(row.quantity),
    unit_price: nullableMoney(row.unit_price),
    line_total: nullableMoney(row.line_total),
    budget_item: named(row.budget_uuid, row.budget_name),
    suggested_budget_item: named(row.suggested_uuid, row.suggested_name),
  }));
}

/** An order's day in a list: when it was placed, or its first charge when that isn't known. On `store_orders o`. */
export const orderDay = sql`COALESCE(o.order_date, (SELECT min(c.charge_date) FROM store_order_charges c WHERE c.order_id = o.id))`;

interface OrderRow {
  id: number;
  uuid: string;
  store_uuid: string;
  store_name: string;
  store_link: string | null;
  order_number: string;
  link: string | null;
  order_date: string | null;
  person_uuid: string | null;
  person_name: string | null;
  status: StoreOrderStatus;
  status_text: string | null;
  total: string | null;
  current_total: string | null;
  ship_to: string | null;
  updated_at: Date;
}

/** The orders `where` picks (on `store_orders o`), whole, the latest first. */
export async function readOrders(where: RawBuilder<unknown>, page: { limit: number; offset: number } = { limit: 1, offset: 0 }): Promise<StoreOrder[]> {
  const { rows } = await sql<OrderRow>`
    WITH page AS (SELECT o.*, ${orderDay} AS day FROM store_orders o WHERE ${where} ORDER BY day DESC NULLS LAST, o.id DESC LIMIT ${page.limit} OFFSET ${page.offset})
    SELECT p.id, p.uuid, s.uuid AS store_uuid, s.name AS store_name, s.order_link AS store_link, p.order_number, p.link, p.order_date, hp.uuid AS person_uuid, hp.name AS person_name,
           p.status, p.status_text, p.total, p.current_total, p.ship_to, p.updated_at
      FROM page p
      JOIN stores s ON s.id = p.store_id
      LEFT JOIN household_people hp ON hp.id = p.person_id
     ORDER BY p.day DESC NULLS LAST, p.id DESC
  `.execute(getDb());
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const items = await itemsOf(ids);
  const charges = await chargesOf(ids);
  return rows.map((row) => ({
    uuid: row.uuid,
    store: { uuid: row.store_uuid, name: row.store_name },
    order_number: row.order_number,
    link: row.link ?? storeOrderLink(row.store_link, row.order_number),
    order_date: row.order_date,
    person: named(row.person_uuid, row.person_name),
    status: row.status,
    status_text: row.status_text,
    total: nullableMoney(row.total),
    current_total: nullableMoney(row.current_total),
    ship_to: row.ship_to,
    items: items.get(row.id) ?? [],
    charges: charges.get(row.id) ?? [],
    updated_at: row.updated_at.toISOString(),
  }));
}
