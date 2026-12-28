import {
  cardEndingOf,
  namesPerson,
  STORE_ORDER_LINES_MAX,
  storeOrderStatusOf,
  type StoreOrderImportAnswer,
  type StoreOrderImportBody,
  type StoreOrderInput,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { daysBetween } from '../../utils/calendarDate.js';
import { createLogger } from '../../utils/logger.js';
import { centsToAmount, numericToCents, toCents } from '../../utils/money.js';
import { present } from '../../utils/present.js';
import { storeNotFound, tooManyLines, unknownPerson } from './StoreOrderError.js';
import { lockStoreOrders } from './locks.js';
import { linkChargesByRule } from './matching.js';
import { chargesOf } from './orderRows.js';
import { storeByUuid } from './stores.js';

const logger = createLogger({ service: 'StoreOrderImport' });

/** Money the schema has checked, as text for its column; undefined stays out of the statement. */
function amountOf(value: number | string | null | undefined): string | null | undefined {
  if (value === null || value === undefined) return value;
  return centsToAmount(present(toCents(value) ?? undefined, 'an amount the schema checked'));
}

type People = { id: number; uuid: string; name: string }[];

/** The person an order says placed it: by uuid or whole name, else by a first name one of them alone has. */
function personOf(people: People, order: StoreOrderInput): number | null | undefined {
  const { person } = order;
  if (person === null || person === undefined) return person;
  const whole = people.filter((candidate) => namesPerson(person, candidate) === 'exact');
  const matches = whole.length > 0 ? whole : people.filter((candidate) => namesPerson(person, candidate) === 'first');
  const [match] = matches;
  if (!match || matches.length > 1) throw unknownPerson(person, order.order_number);
  return match.id;
}

/**
 * The items sent are the order's: one of the same name (and price, where two share a name) keeps its
 * row, so its budget item stays; the others go. One sent by name alone keeps its quantity and prices;
 * with any of them sent, they are what it has now.
 */
async function saveItems(orderId: number, items: NonNullable<StoreOrderInput['items']>): Promise<void> {
  const there = await getDb().selectFrom('store_order_items').select(['id', 'name', 'unit_price', 'line_total']).where('order_id', '=', orderId).orderBy('position').orderBy('id').execute();
  const sent = items.map((item) => ({ name: item.name, quantity: item.quantity, unit_price: amountOf(item.unit_price), line_total: amountOf(item.line_total) }));
  const priced = (item: (typeof sent)[number]) => item.unit_price !== undefined || item.line_total !== undefined;
  const take = (matches: (row: (typeof there)[number]) => boolean) => {
    const at = there.findIndex(matches);
    return at === -1 ? undefined : there.splice(at, 1)[0];
  };
  const sameName = (row: { name: string }, item: { name: string }) => row.name.toLowerCase() === item.name.toLowerCase();
  // The ones there at their price first, so two of one name don't swap their budget items.
  const exact = sent.map((item) => (priced(item) ? take((row) => sameName(row, item) && (['unit_price', 'line_total'] as const).every((price) => item[price] === undefined || item[price] === row[price])) : undefined));
  for (const [position, { name, ...figures }] of sent.entries()) {
    const item = { name, ...(Object.values(figures).some((figure) => figure !== undefined) ? { quantity: figures.quantity ?? 1, unit_price: figures.unit_price ?? null, line_total: figures.line_total ?? null } : {}) };
    const kept = exact[position] ?? take((row) => sameName(row, item));
    if (kept) await getDb().updateTable('store_order_items').set({ ...item, position }).where('id', '=', kept.id).execute();
    else await getDb().insertInto('store_order_items').values({ ...item, position, order_id: orderId }).execute();
  }
  if (there.length > 0) await getDb().deleteFrom('store_order_items').where('id', 'in', there.map((row) => row.id)).execute();
}

/**
 * The charges sent that the order hasn't yet are added. One is there already when it has the same
 * day and amount, or was pending with the same amount and is posted now (its day moves; the days it
 * was pending on are kept). One sent as pending that has posted here since, an older copy of the
 * order sent again, changes nothing: a posted charge is never pending again. Two alike in one
 * request are two charges. None is removed: a request may send only the new ones. Whether one was
 * paid elsewhere is read when it is first saved; from then on a person says.
 */
async function saveCharges(orderId: number, order: StoreOrderInput, charges: NonNullable<StoreOrderInput['charges']>): Promise<void> {
  const there = await getDb()
    .selectFrom('store_order_charges')
    .select(['id', 'charge_date', 'amount', 'pending', 'pending_from', 'pending_to', 'payment_method'])
    .where('order_id', '=', orderId)
    .orderBy('charge_date')
    .orderBy('id')
    .execute();
  // One pending on fewer days first, so none of several alike takes a row that only another fits.
  const pendingDays = (row: (typeof there)[number]) => (row.pending_from === null || row.pending_to === null ? -1 : daysBetween(row.pending_from, row.pending_to));
  there.sort((a, b) => pendingDays(a) - pendingDays(b));
  const count = there.length;
  const take = (matches: (row: (typeof there)[number]) => boolean) => {
    const at = there.findIndex(matches);
    return at === -1 ? undefined : there.splice(at, 1)[0];
  };
  const sent = charges.map((charge) => ({ charge, cents: numericToCents(amountOf(charge.amount)), day: charge.charge_date, pending: charge.pending ?? false })).sort((a, b) => a.day.localeCompare(b.day));
  // The surest first, for every charge sent: as it is there, then its day, then a day it was pending
  // on, then one still pending. So none takes another's row.
  const kept = new Map<number, (typeof there)[number]>();
  const passes: ((row: (typeof there)[number], one: (typeof sent)[number]) => boolean)[] = [
    (row, one) => row.charge_date === one.day && row.pending === one.pending,
    (row, one) => row.charge_date === one.day,
    (row, one) => one.pending && row.pending_from !== null && row.pending_to !== null && row.pending_from <= one.day && one.day <= row.pending_to,
    (row) => row.pending,
  ];
  for (const fits of passes) {
    for (const [index, one] of sent.entries()) {
      const row = kept.has(index) ? undefined : take((candidate) => numericToCents(candidate.amount) === one.cents && fits(candidate, one));
      if (row) kept.set(index, row);
    }
  }
  let added = 0;
  for (const [index, { charge, cents, day, pending }] of sent.entries()) {
    const row = kept.get(index);
    // An older copy of one that has posted since.
    if (row && !row.pending && pending) continue;
    const method = charge.payment_method;
    const values = {
      charge_date: day,
      pending,
      payment_method: method,
      // The method's digits when it wasn't sent. With the method as it was, the one there stays.
      card_ending: charge.card_ending ?? cardEndingOf(method) ?? (method === undefined || method === row?.payment_method ? charge.card_ending : null),
    };
    const from = row?.pending_from ?? day;
    const to = row?.pending_to ?? day;
    // Every day it was pending on; left as they are once it posts.
    const days = pending ? { pending_from: from < day ? from : day, pending_to: to > day ? to : day } : {};
    if (row) {
      await getDb().updateTable('store_order_charges').set({ ...values, ...days }).where('id', '=', row.id).execute();
    } else {
      added += 1;
      if (count + added > STORE_ORDER_LINES_MAX) throw tooManyLines(order.order_number);
      await getDb()
        .insertInto('store_order_charges')
        .values({ ...values, order_id: orderId, amount: centsToAmount(cents), ...days, paid_elsewhere: charge.paid_elsewhere ?? false })
        .execute();
    }
  }
}

/**
 * POST /api/store-orders/import: save orders of a store. An order is its store's number for it, so
 * one sent again is updated with what the request says of it, never saved twice; what it leaves out
 * stays. Then the rule links the charges it can.
 */
export async function importOrders(body: StoreOrderImportBody, userId: number): Promise<StoreOrderImportAnswer> {
  await lockStoreOrders();
  const store = await storeByUuid(body.store_uuid);
  if (!store) throw storeNotFound();
  const people = await getDb().selectFrom('household_people').select(['id', 'uuid', 'name']).execute();
  const existing = await getDb()
    .selectFrom('store_orders')
    .select(['id', 'uuid', 'order_number'])
    .where('store_id', '=', store.id)
    .where('order_number', 'in', body.orders.map((order) => order.order_number))
    .execute();
  const byNumber = new Map(existing.map((order) => [order.order_number, order]));

  const saved: { id: number; uuid: string; order_number: string; result: 'created' | 'updated' }[] = [];
  for (const order of body.orders) {
    const values = {
      order_date: order.order_date,
      person_id: personOf(people, order),
      // Wording alone says the status; with neither, it stays (or is placed, on a new one).
      status: order.status ?? (order.status_text ? storeOrderStatusOf(order.status_text) : undefined),
      status_text: order.status_text,
      total: amountOf(order.total),
      current_total: amountOf(order.current_total),
      ship_to: order.ship_to,
      link: order.link,
      updated_by_user_id: userId,
    };
    const there = byNumber.get(order.order_number);
    const row = there
      ? await getDb().updateTable('store_orders').set(values).where('id', '=', there.id).returning(['id', 'uuid']).executeTakeFirstOrThrow()
      : await getDb()
          .insertInto('store_orders')
          .values({ ...values, store_id: store.id, order_number: order.order_number, created_by_user_id: userId })
          .returning(['id', 'uuid'])
          .executeTakeFirstOrThrow();
    // An empty list says the items weren't read, not that the order has none.
    if (order.items && order.items.length > 0) await saveItems(row.id, order.items);
    if (order.charges && order.charges.length > 0) await saveCharges(row.id, order, order.charges);
    saved.push({ ...row, order_number: order.order_number, result: there ? 'updated' : 'created' });
  }

  const linked = await linkChargesByRule();
  const charges = await chargesOf(saved.map((order) => order.id));
  const created = saved.filter((order) => order.result === 'created').length;
  logger.info({ created, updated: saved.length - created, linked }, 'Store orders imported');
  return {
    created,
    updated: saved.length - created,
    linked,
    orders: saved.map(({ id, ...order }) => ({ ...order, charges: charges.get(id) ?? [] })),
  };
}
