import { z } from 'zod';
import {
  calendarDay,
  centsInput,
  decimalInput,
  isNonNegativeDecimal,
  isPositiveDecimal,
  isUuid,
  optionalText,
  queryCalendarDay,
  queryEnum,
  queryPage,
  queryTextFilter,
  queryUuid,
  uuid,
} from './primitives.js';
import { dayText, instant, nullableDayText, nullableResponseAmount, responseAmount, responseDecimal } from './responses.js';
import { amountCents } from './budgetTotals.js';
import { websiteUrlProblem } from './urls.js';

/**
 * Store orders (/api/stores, /api/store-orders): what was bought behind a transaction. An order is
 * a store's own, known by its number there; its charges and refunds are linked to the bank's
 * transactions. For any online store: nothing here names one. No balance, budget or report reads
 * an order.
 */

/** Where an order stands. The store's own words are kept beside it (`status_text`). */
export const STORE_ORDER_STATUSES = ['placed', 'delivered', 'cancelled', 'refunded'] as const;
export const storeOrderStatus = z.enum(STORE_ORDER_STATUSES);
export type StoreOrderStatus = z.infer<typeof storeOrderStatus>;
export const STORE_ORDER_STATUS_LABELS: Record<StoreOrderStatus, string> = { placed: 'Placed', delivered: 'Delivered', cancelled: 'Cancelled', refunded: 'Refunded' };

/** Who linked a charge to its transaction: the matching rule, or a person (or an agent they told to). */
export const STORE_CHARGE_LINK_METHODS = ['rule', 'person'] as const;
export const storeChargeLinkMethod = z.enum(STORE_CHARGE_LINK_METHODS);
export type StoreChargeLinkMethod = z.infer<typeof storeChargeLinkMethod>;

export const STORE_ORDER_VOCABULARIES = {
  'store_orders.status': STORE_ORDER_STATUSES,
  'store_order_charges.link_method': STORE_CHARGE_LINK_METHODS,
} as const;

/** Where an order's number goes in a store's link to it. */
export const ORDER_NUMBER_PLACEHOLDER = '{order_number}';
/** The rule links a charge to a transaction at most this many days from it. */
export const CHARGE_MATCH_DAYS = 5;
/** A store with no order yet lists its transactions of this many days as the ones to look up. */
export const FIRST_LOOK_DAYS = 60;
/** A person is offered transactions of the same amount up to this many days from the charge. */
export const CHARGE_CANDIDATE_DAYS = 21;
/** The most orders one import takes. */
export const STORE_ORDERS_IMPORT_MAX = 100;
/** The most items, and the most charges, an order has. */
export const STORE_ORDER_LINES_MAX = 200;

/** Whether `text` says one of `words` happened: not "Not yet delivered", "may be returned until June" or "Eligible for refund". */
const says = (text: string, words: string) => new RegExp(`(?<!(?:\\b(?:not|never|be|for)|n['’]t)\\s(?:yet\\s)?(?:been\\s)?)\\b(?:${words})\\b`, 'i').test(text);

/** The status an order's own wording says, for an import that sends only the wording. */
export function storeOrderStatusOf(text: string | null | undefined): StoreOrderStatus {
  const words = text ?? '';
  const partly = /partial/i.test(words);
  if (says(words, 'cancell?ed|cancell?ation (?:confirmed|complete)') && !partly) return 'cancelled';
  // Part of the money back, and the rest of the order kept.
  if (says(words, 'refunds?|refunded|returned|return complete')) return partly ? 'delivered' : 'refunded';
  if (says(words, 'delivered|purchased|picked up|completed?') && !partly) return 'delivered';
  return 'placed';
}

/** The link to an order from its store's pattern, the number encoded; null without one. */
export const storeOrderLink = (pattern: string | null, orderNumber: string): string | null =>
  pattern === null ? null : pattern.replaceAll(ORDER_NUMBER_PLACEHOLDER, () => encodeURIComponent(orderNumber));

/** A card's last four digits, from how a store names it ("Visa ****1234"); null when it ends with none (a year, as in "exp 12/2030", isn't one). */
export const cardEndingOf = (method: string | null | undefined): string | null => /(?<!\d|\d\/|\bexp\w*\.?\s*)(\d{4})\)?\s*$/i.exec(method ?? '')?.[1] ?? null;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const required = (max: number, what: string) =>
  z.string({ error: `${what} is required` }).trim().min(1, `${what} is required`).max(max, `${what} can be up to ${max} characters`);

const orderLink = z
  .string()
  .trim()
  .max(500, 'The order link can be up to 500 characters')
  .refine(
    (text) => text === '' || (/^https?:\/\//i.test(text) && text.includes(ORDER_NUMBER_PLACEHOLDER) && websiteUrlProblem(text.replaceAll(ORDER_NUMBER_PLACEHOLDER, '1')).url !== null),
    `The order link is a web address (https://…) with ${ORDER_NUMBER_PLACEHOLDER} where the order’s number goes`,
  )
  .transform((text) => (text === '' ? null : text));

const webLink = z
  .string()
  .trim()
  .max(2048, 'The link can be up to 2048 characters')
  .refine((text) => text === '' || (/^https?:\/\//i.test(text) && websiteUrlProblem(text).url !== null), 'The link is a web address (https://…)')
  // As the URL parser writes it, spaces encoded.
  .transform((text) => (text === '' ? null : websiteUrlProblem(text).url));

const merchantUuids = z.array(uuid, { error: 'merchant_uuids must be a list of merchants' }).max(200, 'A store has at most 200 merchants');

/** POST /api/stores body. `merchant_uuids`: the merchants its charges come in under. */
export const storeCreateSchema = z.object({ name: required(100, 'The store’s name'), order_link: orderLink.nullish(), merchant_uuids: merchantUuids.optional() });
export type StoreCreateBody = z.output<typeof storeCreateSchema>;
/** PUT /api/stores/:uuid body: the fields sent. `merchant_uuids` replaces its merchants. */
export const storeUpdateSchema = storeCreateSchema.partial();
export type StoreUpdateBody = z.output<typeof storeUpdateSchema>;

const price = (what: string) => centsInput(`${what} must be an amount with at most 2 decimal places`);
const priceOrNone = (what: string) => price(what).refine(isNonNegativeDecimal, `${what} can’t be below 0`).nullish();

export const storeOrderItemInput = z.object({
  name: required(500, 'An item’s name'),
  quantity: decimalInput(3, 'quantity must be a number', { precision: 12 }).refine(isPositiveDecimal, 'quantity must be above 0').optional(),
  unit_price: priceOrNone('unit_price'),
  line_total: priceOrNone('line_total'),
});

const cardEnding = z.string().trim().regex(/^\d{4}$/, 'card_ending must be the card’s last four digits');

export const storeOrderChargeInput = z.object({
  charge_date: calendarDay,
  /** Signed as a transaction is: a charge below 0, a refund above. */
  amount: price('amount').refine((value) => Number(value) !== 0, 'amount can’t be 0'),
  pending: z.boolean().optional(),
  payment_method: optionalText(200, 'payment_method can be up to 200 characters').nullish(),
  card_ending: cardEnding.nullish(),
  /** Paid with something no account here has (a gift card): no transaction is looked for. Read when the charge is first saved. */
  paid_elsewhere: z.boolean().optional(),
});

/**
 * One order of an import. A field left out stays as it is on an order there already; `items`, when it
 * lists any, is all of them and replaces those there; `charges` adds the ones that aren't there.
 */
export const storeOrderInput = z.object({
  order_number: required(100, 'The order number'),
  order_date: calendarDay.nullish(),
  /** Who placed it: a household person, by uuid, name or first name. */
  person: optionalText(200, 'person can be up to 200 characters').nullish(),
  status: storeOrderStatus.optional(),
  status_text: optionalText(200, 'status_text can be up to 200 characters').nullish(),
  total: priceOrNone('total'),
  current_total: priceOrNone('current_total'),
  ship_to: optionalText(200, 'ship_to can be up to 200 characters').nullish(),
  link: webLink.nullish(),
  items: z.array(storeOrderItemInput).max(STORE_ORDER_LINES_MAX, `An order has at most ${STORE_ORDER_LINES_MAX} items`).optional(),
  charges: z.array(storeOrderChargeInput).max(STORE_ORDER_LINES_MAX, `An order has at most ${STORE_ORDER_LINES_MAX} charges`).optional(),
});
export type StoreOrderInput = z.output<typeof storeOrderInput>;

/** POST /api/store-orders/import body: orders of one store, each saved once by its number however often it is sent. */
export const storeOrderImportSchema = z.object({
  store_uuid: uuid,
  orders: z
    .array(storeOrderInput)
    .min(1, 'Send at least one order')
    .max(STORE_ORDERS_IMPORT_MAX, `Send at most ${STORE_ORDERS_IMPORT_MAX} orders at once`)
    .refine((orders) => new Set(orders.map((order) => order.order_number)).size === orders.length, 'Each order number is sent once'),
});
export type StoreOrderImportBody = z.output<typeof storeOrderImportSchema>;

/** The orders list's views: every order, those with a charge that still needs its transaction, those with no items. */
export const STORE_ORDER_VIEWS = ['all', 'needs_transaction', 'no_items'] as const;
export type StoreOrderView = (typeof STORE_ORDER_VIEWS)[number];

/** GET /api/store-orders query. */
export const storeOrderListQuery = z.object({
  ...queryPage({ defaultLimit: 50, maxLimit: 100 }),
  store: queryUuid(),
  person: queryUuid(),
  status: queryEnum(STORE_ORDER_STATUSES),
  date_from: queryCalendarDay(),
  date_to: queryCalendarDay(),
  /** In the order's number or an item's name. */
  search: queryTextFilter('search must be text of up to 200 characters, sent once', (text) => text.length <= 200),
  view: queryEnum(STORE_ORDER_VIEWS, { default: 'all' }),
});
export type StoreOrderListQuery = z.output<typeof storeOrderListQuery>;

/** GET /api/store-orders/missing query: the stores' transactions no order explains. */
export const storeOrderMissingQuery = z.object({ ...queryPage({ defaultLimit: 50, maxLimit: 100 }), store: queryUuid() });
export type StoreOrderMissingQuery = z.output<typeof storeOrderMissingQuery>;

/** PATCH /api/store-orders/charges/:uuid body: its transaction (null unlinks it), or that it was paid elsewhere. */
export const storeOrderChargeUpdateSchema = z
  .object({ transaction_uuid: uuid.nullable(), paid_elsewhere: z.boolean() })
  .partial()
  .refine((body) => (body.transaction_uuid === undefined) !== (body.paid_elsewhere === undefined), 'Send transaction_uuid or paid_elsewhere, one of them');
export type StoreOrderChargeUpdateBody = z.output<typeof storeOrderChargeUpdateSchema>;

const itemBudget = z.object({ item_uuid: uuid, budget_item_uuid: uuid.nullable() });
const eachItemOnce = (items: readonly { item_uuid: string }[]) => new Set(items.map((item) => item.item_uuid.toLowerCase())).size === items.length;

/** PUT /api/store-orders/:uuid/item-budgets body: the budget item each of these products goes under. */
export const storeOrderItemBudgetsSchema = z.object({
  items: z.array(itemBudget).min(1, 'Send at least one item').max(STORE_ORDER_LINES_MAX).refine(eachItemOnce, 'Each item is sent once'),
});
export type StoreOrderItemBudgetsBody = z.output<typeof storeOrderItemBudgetsSchema>;

/** POST /api/store-orders/charges/:uuid/split body: the items the charge paid for, and the budget item each goes under. */
export const storeOrderSplitSchema = z.object({
  items: z
    .array(z.object({ item_uuid: uuid, budget_item_uuid: uuid }))
    .min(1, 'Choose at least one item')
    .max(STORE_ORDER_LINES_MAX)
    .refine(eachItemOnce, 'Each item is sent once'),
  /** The transaction is split already: replace its splits. */
  replace: z.boolean().optional(),
});
export type StoreOrderSplitBody = z.output<typeof storeOrderSplitSchema>;

/** What a card's ending is to the household: a card of an account here, one not kept here, or not said yet. */
export const PAYMENT_CARD_KEPT = ['account', 'elsewhere', 'unknown'] as const;
export type PaymentCardKept = (typeof PAYMENT_CARD_KEPT)[number];
/** PUT /api/store-orders/cards body: whose card an ending is. `unknown` forgets what was said. */
export const paymentCardSchema = z
  .object({ ending: cardEnding, kept: z.enum(PAYMENT_CARD_KEPT), account_uuid: uuid.optional() })
  .refine((body) => (body.kept === 'account') === (body.account_uuid !== undefined), { path: ['account_uuid'], message: 'account_uuid goes with kept: account, and only with it' });
export type PaymentCardBody = z.output<typeof paymentCardSchema>;

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

const named = z.object({ uuid, name: z.string() });

export const storeSchema = named.extend({ order_link: z.string().nullable(), order_count: z.number().int(), merchants: z.array(named) });
export type Store = z.infer<typeof storeSchema>;
export const storeListSchema = z.object({ stores: z.array(storeSchema) });

/** A bank transaction as an order names it. */
export const orderTransactionSchema = z.object({
  uuid,
  transaction_date: dayText,
  amount: responseAmount,
  description: z.string().nullable(),
  account_name: z.string(),
  merchant_name: z.string().nullable(),
  budget_item: named.nullable(),
  is_split_parent: z.boolean(),
});
export type OrderTransaction = z.infer<typeof orderTransactionSchema>;

export const storeOrderChargeSchema = z.object({
  uuid,
  charge_date: dayText,
  amount: responseAmount,
  pending: z.boolean(),
  payment_method: z.string().nullable(),
  card_ending: z.string().nullable(),
  /** Marked so, or paid with a card not kept here. */
  paid_elsewhere: z.boolean(),
  link_method: storeChargeLinkMethod.nullable(),
  transaction: orderTransactionSchema.nullable(),
});
export type StoreOrderCharge = z.infer<typeof storeOrderChargeSchema>;

export const storeOrderItemSchema = z.object({
  uuid,
  name: z.string(),
  quantity: responseDecimal,
  unit_price: nullableResponseAmount,
  line_total: nullableResponseAmount,
  budget_item: named.nullable(),
  /** Where the same product went last time, when this one has no budget item yet. */
  suggested_budget_item: named.nullable(),
});
export type StoreOrderItem = z.infer<typeof storeOrderItemSchema>;

export const storeOrderSchema = z.object({
  uuid,
  store: named,
  order_number: z.string(),
  link: z.string().nullable(),
  order_date: nullableDayText,
  person: named.nullable(),
  status: storeOrderStatus,
  status_text: z.string().nullable(),
  total: nullableResponseAmount,
  current_total: nullableResponseAmount,
  ship_to: z.string().nullable(),
  items: z.array(storeOrderItemSchema),
  charges: z.array(storeOrderChargeSchema),
  updated_at: instant,
});
export type StoreOrder = z.infer<typeof storeOrderSchema>;

const pageOf = { total: z.number().int(), page: z.number().int(), limit: z.number().int() };
export const storeOrderListSchema = z.object({ orders: z.array(storeOrderSchema), ...pageOf });
export type StoreOrderList = z.infer<typeof storeOrderListSchema>;

/** GET /api/store-orders/transaction/:uuid: the order a transaction paid for (a split's is its parent's), or null. */
export const transactionOrderSchema = z.object({ order: storeOrderSchema.nullable(), charge_uuid: uuid.nullable() });
export type TransactionOrder = z.infer<typeof transactionOrderSchema>;

/** A transaction with no order, from a merchant of `store`. */
export const missingOrderSchema = orderTransactionSchema.extend({ store: named });
export type MissingOrder = z.infer<typeof missingOrderSchema>;
export const missingOrderListSchema = z.object({ transactions: z.array(missingOrderSchema), ...pageOf });
export type MissingOrderList = z.infer<typeof missingOrderListSchema>;

/** GET /api/store-orders/charges/:uuid/candidates: transactions of the charge's amount near its day that no order has, the likeliest first. */
export const chargeCandidatesSchema = z.object({
  candidates: z.array(orderTransactionSchema.extend({ days_apart: z.number().int(), same_card: z.boolean(), store_merchant: z.boolean() })),
});
export type ChargeCandidates = z.infer<typeof chargeCandidatesSchema>;
export type ChargeCandidate = ChargeCandidates['candidates'][number];

export const paymentCardListSchema = z.object({
  cards: z.array(
    z.object({
      ending: z.string(),
      kept: z.enum(PAYMENT_CARD_KEPT),
      account: named.nullable(),
      /** Read from the account's own number: nobody had to say it. */
      from_account_number: z.boolean(),
      charge_count: z.number().int(),
    }),
  ),
});
export type PaymentCardList = z.infer<typeof paymentCardListSchema>;
export type PaymentCard = PaymentCardList['cards'][number];

export const storeOrderImportAnswerSchema = z.object({
  created: z.number().int(),
  updated: z.number().int(),
  /** Charges the rule linked to a transaction now, of these orders or of earlier ones. */
  linked: z.number().int(),
  /** The orders sent, each with its charges, so the ones still without a transaction can be looked at. */
  orders: z.array(z.object({ uuid, order_number: z.string(), result: z.enum(['created', 'updated']), charges: z.array(storeOrderChargeSchema) })),
});
export type StoreOrderImportAnswer = z.infer<typeof storeOrderImportAnswerSchema>;

/** Whether a charge still needs its transaction. */
export const needsTransaction = (charge: Pick<StoreOrderCharge, 'transaction' | 'paid_elsewhere'>): boolean => charge.transaction === null && !charge.paid_elsewhere;

// ---------------------------------------------------------------------------
// Splitting a charge by its order's items
// ---------------------------------------------------------------------------

/** What an item cost before tax and shipping, in cents: its line's total, else its price times how many; null when neither is known. */
export function itemPriceCents(item: { quantity: number; unit_price: number | null; line_total: number | null }): number | null {
  if (item.line_total !== null) return amountCents(item.line_total);
  return item.unit_price === null ? null : Math.round(amountCents(item.unit_price) * item.quantity);
}

/**
 * `cents` shared out in proportion to `weights`, to the cent: each part rounded down, and the cents
 * left given to the parts cut the most. The parts add up to `cents`. Weights are whole and not all 0.
 */
export function shareCents(cents: number, weights: readonly number[]): number[] {
  const whole = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
  const size = BigInt(Math.abs(cents));
  const sign = cents < 0 ? -1 : 1;
  const parts = weights.map((weight, index) => {
    const product = size * BigInt(weight);
    return { index, cents: Number(product / whole), rest: product % whole };
  });
  let left = Math.abs(cents) - parts.reduce((sum, part) => sum + part.cents, 0);
  for (const part of [...parts].sort((a, b) => (a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1))) {
    if (left === 0) break;
    part.cents += 1;
    left -= 1;
  }
  return parts.map((part) => (part.cents === 0 ? 0 : sign * part.cents));
}

/** One split of a plan: a budget item, the products under it and their share of the charge. */
export interface OrderSplitPart {
  budget_item_uuid: string;
  names: string[];
  cents: number;
}

/**
 * A charge split by the products it paid for: a part for each budget item, in proportion to the
 * products' prices, so tax, shipping and discounts are spread the same way. `problem` says why it
 * can't be: a product with no price known, or a part that comes to nothing.
 */
export function planOrderSplit(
  cents: number,
  items: readonly { name: string; price_cents: number | null; budget_item_uuid: string }[],
): { parts: OrderSplitPart[]; problem: null } | { parts: []; problem: 'unpriced' | 'nothing' } {
  if (items.length === 0) return { parts: [], problem: 'nothing' };
  const groups = new Map<string, { part: OrderSplitPart; weight: number }>();
  let unpriced = false;
  for (const item of items) {
    if (item.price_cents === null) unpriced = true;
    const key = item.budget_item_uuid.toLowerCase();
    const group = groups.get(key) ?? { part: { budget_item_uuid: key, names: [], cents: 0 }, weight: 0 };
    group.part.names.push(item.name);
    group.weight += item.price_cents ?? 0;
    groups.set(key, group);
  }
  const all = [...groups.values()];
  // All under one budget item: the whole charge, whatever each product cost.
  if (all.length === 1) return { parts: all.map(({ part }) => ({ ...part, cents })), problem: null };
  if (unpriced) return { parts: [], problem: 'unpriced' };
  if (all.every(({ weight }) => weight === 0)) return { parts: [], problem: 'nothing' };
  const shares = shareCents(cents, all.map(({ weight }) => weight));
  const parts = all.map(({ part }, index) => ({ ...part, cents: shares[index] ?? 0 }));
  return parts.some((part) => part.cents === 0) ? { parts: [], problem: 'nothing' } : { parts, problem: null };
}

/** The items a charge paid for, as far as its amount says: the one priced exactly so, else every one. */
export function itemsOfCharge<T extends { quantity: number; unit_price: number | null; line_total: number | null }>(charge: { amount: number }, items: readonly T[], charges: number): T[] {
  if (charges > 1) {
    const cents = Math.abs(amountCents(charge.amount));
    const exact = items.filter((item) => itemPriceCents(item) === cents);
    if (exact.length === 1) return exact;
  }
  return [...items];
}

/** Whether `text` names a household person: their uuid, their name, or their first name. */
export function namesPerson(text: string, person: { uuid: string; name: string }): 'exact' | 'first' | null {
  const wanted = text.trim().toLowerCase();
  if (isUuid(wanted)) return person.uuid.toLowerCase() === wanted ? 'exact' : null;
  const name = person.name.trim().toLowerCase();
  if (name === wanted) return 'exact';
  return name.split(/\s+/)[0] === wanted ? 'first' : null;
}
