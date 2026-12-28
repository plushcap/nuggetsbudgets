import { z } from 'zod';
import { CHARGE_CANDIDATE_DAYS, CHARGE_MATCH_DAYS, FIRST_LOOK_DAYS, PAYMENT_CARD_KEPT, STORE_ORDERS_IMPORT_MAX, STORE_ORDER_LINES_MAX, STORE_ORDER_STATUSES, STORE_ORDER_VIEWS, calendarDay as day } from '@nuggets/shared';
import { apiPath } from '../client.js';
import { decimalArg } from '../schemas.js';
import { defineTools } from './helpers.js';

/**
 * Store orders: what was bought behind a bank transaction, for any online store. An agent that
 * reads a store's order history sends it here with import_orders, whatever it sent before; the
 * server saves each order once and links its charges to their transactions where there is no doubt.
 */

const uuid = z.string().uuid();
const pages = { page: z.coerce.number().int().min(1).optional(), limit: z.coerce.number().int().min(1).max(100).optional() };

/** The names a store or its sellers wrote; every `name` is wrapped, the store's and the people's included. */
const STORE_ORDER_UNTRUSTED_FIELDS = ['name', 'order_number', 'status_text', 'payment_method', 'ship_to', 'merchant_name', 'description'] as const;

const CHARGE_ANSWER =
  'A charge: uuid, charge_date, amount (signed as a transaction: a charge below 0, a refund above), pending, payment_method, card_ending, paid_elsewhere (no transaction is looked for), link_method (rule or person) and transaction, or null while it needs one.';

const ORDER_ANSWER =
  'An order: uuid, store, order_number, link, order_date, person, status, status_text (the store’s words), total and current_total, ship_to, items (uuid, name, quantity, unit_price, line_total, budget_item, and suggested_budget_item: where the same product went last time) and charges. ' + CHARGE_ANSWER;

const order = z.object({
  order_number: z.string().min(1).max(100).describe('The store’s own number for it, as printed: what an order is known by.'),
  order_date: day.nullable().optional(),
  person: z.string().max(200).nullable().optional().describe('Who placed it: a household person’s uuid, name, or first name when only one has it.'),
  status: z.enum(STORE_ORDER_STATUSES).optional().describe('Left out, it is worked out from status_text.'),
  status_text: z.string().max(200).nullable().optional().describe('The store’s words, such as “Delivered June 25”.'),
  total: decimalArg().nullable().optional().describe('What it came to when placed.'),
  current_total: decimalArg().nullable().optional().describe('What it comes to now, when a refund or a change moved it.'),
  ship_to: z.string().max(200).nullable().optional().describe('The recipient’s name, never an address.'),
  link: z.string().max(2048).nullable().optional().describe('Only when the store’s order_link doesn’t make it.'),
  items: z
    .array(
      z.object({
        name: z.string().min(1).max(500),
        quantity: decimalArg().optional().describe('1 when left out.'),
        unit_price: decimalArg().nullable().optional(),
        line_total: decimalArg().nullable().optional().describe('Before tax and shipping.'),
      }),
    )
    .max(STORE_ORDER_LINES_MAX)
    .optional()
    .describe('All of them, replacing those saved; left out or empty when they couldn’t be read, which changes nothing.'),
  charges: z
    .array(
      z.object({
        charge_date: day,
        amount: decimalArg().describe('Signed as a transaction: a charge below 0, a refund above.'),
        pending: z.boolean().optional().describe('true while the store says so. Left out, the charge is final.'),
        payment_method: z.string().max(200).nullable().optional().describe('As the store shows it, with the card’s last four digits: “Visa ****1234”.'),
        card_ending: z.string().nullable().optional().describe('The last four digits, when payment_method doesn’t end with them.'),
        paid_elsewhere: z.boolean().optional().describe('true for a gift card or points: no bank transaction will come. Read when the charge is first saved; link_order_charge changes it later.'),
      }),
    )
    .max(STORE_ORDER_LINES_MAX)
    .optional()
    .describe('One per charge the store made, not the order’s total. One sent before isn’t added twice.'),
});

export const STORE_ORDER_TOOLS = defineTools({ untrustedFields: STORE_ORDER_UNTRUSTED_FIELDS }, (tool) => {
  tool({
    name: 'list_stores',
    title: 'List stores',
    description: 'The stores the household keeps orders of, each with its order_link pattern, its order_count, and the merchants its charges come in under at the bank.',
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/stores'],
    handler: async (_args, { client }) => client.get('/api/stores'),
  });

  const storeArg = {
    order_link: z.string().max(500).nullable().optional().describe('The web address of one order, with {order_number} where its number goes.'),
    merchant_uuids: z.array(uuid).max(200).optional().describe('The merchants its charges come in under (search_merchants): the rule links a charge only to their transactions.'),
  };

  tool({
    name: 'create_store',
    title: 'Create a store',
    description: 'Add a store to keep orders of. List the stores first: it may be there (409 STORE_NAME_TAKEN). A merchant belongs to one store, so naming it here takes it from another.',
    inputSchema: { name: z.string().min(1).max(100), ...storeArg },
    destructive: false,
    level: 2,
    routes: ['POST /api/stores'],
    handler: async (args, { client }) => client.post('/api/stores', args),
  });

  tool({
    name: 'update_store',
    title: 'Update a store',
    description: 'Change a store’s name, order link or merchants: only what you send. merchant_uuids replaces them all, so start from list_stores. New merchants run the matching rule again.',
    inputSchema: { uuid, name: z.string().min(1).max(100).optional(), ...storeArg },
    destructive: true,
    level: 2,
    routes: ['PUT /api/stores/:uuid'],
    handler: async ({ uuid: id, ...body }, { client }) => client.put(apiPath`/api/stores/${id}`, body),
  });

  tool({
    name: 'import_orders',
    title: 'Import store orders',
    description:
      `Save orders of one store, at most ${STORE_ORDERS_IMPORT_MAX} a call. Safe to send again: an order is its number, so one saved before is updated with what you send, and a field you leave out stays. ` +
      `Then the rule links each charge to its bank transaction when exactly one fits: the same amount, on the card’s account (any account when the store shows no card), under a merchant of the store, at most ${CHARGE_MATCH_DAYS} days apart. It never changes a link a person made or took off. ` +
      'Copy what the store shows: never make up a price, a day or a number. ' +
      'Answers created, updated, linked, and each order with its charges; one with transaction null and paid_elsewhere false still needs its transaction (list_order_charge_candidates). ' +
      'Refused whole: 400 UNKNOWN_PERSON (list_household_people), 404 STORE_NOT_FOUND. ' +
      CHARGE_ANSWER,
    inputSchema: { store_uuid: uuid, orders: z.array(order).min(1).max(STORE_ORDERS_IMPORT_MAX) },
    destructive: true,
    level: 2,
    routes: ['POST /api/store-orders/import'],
    handler: async (args, { client }) => client.post('/api/store-orders/import', args),
  });

  tool({
    name: 'list_orders',
    title: 'List store orders',
    description:
      'Store orders, the latest first, a page at a time. search looks in order numbers and product names. view: needs_transaction for those with a charge not linked yet, no_items for those whose products weren’t read. ' + ORDER_ANSWER,
    inputSchema: {
      ...pages,
      store: uuid.optional(),
      person: uuid.optional().describe('A household person.'),
      status: z.enum(STORE_ORDER_STATUSES).optional(),
      date_from: day.optional(),
      date_to: day.optional(),
      search: z.string().max(200).optional(),
      view: z.enum(STORE_ORDER_VIEWS).optional(),
    },
    readOnly: true,
    routes: ['GET /api/store-orders'],
    handler: async (args, { client }) => client.get('/api/store-orders', args),
  });

  tool({
    name: 'get_order',
    title: 'Get a store order',
    description: 'One store order by its uuid. ' + ORDER_ANSWER,
    inputSchema: { uuid },
    readOnly: true,
    routes: ['GET /api/store-orders/:uuid'],
    handler: async ({ uuid: id }, { client }) => client.get(apiPath`/api/store-orders/${id}`),
  });

  tool({
    name: 'get_transaction_order',
    title: 'Get a transaction’s order',
    description: 'The store order a transaction paid for, and which charge of it (charge_uuid); order null when none is linked. A split’s is its whole transaction’s. ' + ORDER_ANSWER,
    inputSchema: { transaction_uuid: uuid },
    readOnly: true,
    routes: ['GET /api/store-orders/transaction/:transactionUuid'],
    handler: async ({ transaction_uuid: id }, { client }) => client.get(apiPath`/api/store-orders/transaction/${id}`),
  });

  tool({
    name: 'list_transactions_without_order',
    title: 'List transactions without an order',
    description: `Transactions under the stores’ merchants that no order is linked to, the latest first, since each store’s first order (the last ${FIRST_LOOK_DAYS} days while it has none): the ones to look up at the store.`,
    inputSchema: { ...pages, store: uuid.optional() },
    readOnly: true,
    routes: ['GET /api/store-orders/missing'],
    handler: async (args, { client }) => client.get('/api/store-orders/missing', args),
  });

  tool({
    name: 'list_order_charge_candidates',
    title: 'List a charge’s possible transactions',
    description: `The transactions an order’s charge may be: of the same amount, at most ${CHARGE_CANDIDATE_DAYS} days apart, with no order yet, the likeliest first. days_apart, same_card and store_merchant say how well each fits. None may mean the bank hasn’t posted it, or that it isn’t in Nuggets.`,
    inputSchema: { charge_uuid: uuid },
    readOnly: true,
    routes: ['GET /api/store-orders/charges/:uuid/candidates'],
    handler: async ({ charge_uuid: id }, { client }) => client.get(apiPath`/api/store-orders/charges/${id}/candidates`),
  });

  tool({
    name: 'link_order_charge',
    title: 'Link an order charge',
    description:
      'Say which transaction an order’s charge is: transaction_uuid, or null to unlink it, and the rule then leaves it alone. Or paid_elsewhere: true when no transaction will come (a gift card). Send one of the two. Link only when the order shows which it is: two alike are a question for a person. It changes no amount and no budget. ' +
      '409 TRANSACTION_HAS_ORDER names the order that has it. Answers the order. ' +
      ORDER_ANSWER,
    inputSchema: { charge_uuid: uuid, transaction_uuid: uuid.nullable().optional(), paid_elsewhere: z.boolean().optional() },
    destructive: true,
    level: 2,
    routes: ['PATCH /api/store-orders/charges/:uuid'],
    handler: async ({ charge_uuid: id, ...body }, { client }) => client.patch(apiPath`/api/store-orders/charges/${id}`, body),
  });

  tool({
    name: 'set_order_item_budget_items',
    title: 'Set the budget items of an order’s products',
    description: 'Say which budget item each product goes under (null takes it off). It is what the next order of the same product suggests; it files no transaction: split_transaction_by_order does. Products not sent stay. Answers the order.',
    inputSchema: { uuid, items: z.array(z.object({ item_uuid: uuid, budget_item_uuid: uuid.nullable() })).min(1).max(STORE_ORDER_LINES_MAX) },
    destructive: true,
    level: 2,
    routes: ['PUT /api/store-orders/:uuid/item-budgets'],
    handler: async ({ uuid: id, items }, { client }) => client.put(apiPath`/api/store-orders/${id}/item-budgets`, { items }),
  });

  tool({
    name: 'split_transaction_by_order',
    title: 'Split a transaction by its order’s items',
    description:
      'File a charge’s transaction by the products it paid for: one split a budget item, each its products’ share of the amount charged, to the cent, with tax, shipping and discounts spread by price. All under one budget item files the whole transaction there, unsplit. ' +
      'Send only the products this charge paid for, when the order has several charges. The review status isn’t changed. ' +
      'Refused: 409 CHARGE_NOT_LINKED, 409 TRANSACTION_ALREADY_SPLIT (replace: true splits it again, and its splits’ own notes and tags are lost), 409 BUDGET_PERIOD_CLOSED, 409 TRANSACTION_WITHOUT_PERIOD (give it its budget period first), 400 ORDER_CANNOT_SPLIT (a product has no price, or a share comes to nothing), 409 SPLIT_PAYS_BILL (a person decides). Answers the order.',
    inputSchema: { charge_uuid: uuid, items: z.array(z.object({ item_uuid: uuid, budget_item_uuid: uuid })).min(1).max(STORE_ORDER_LINES_MAX), replace: z.boolean().optional() },
    destructive: true,
    level: 2,
    routes: ['POST /api/store-orders/charges/:uuid/split'],
    handler: async ({ charge_uuid: id, ...body }, { client }) => client.post(apiPath`/api/store-orders/charges/${id}/split`, body),
  });

  tool({
    name: 'list_payment_cards',
    title: 'List payment card endings',
    description: 'The last four digits the orders’ charges show, and whose card each is: kept “account” (that account’s card), “elsewhere” (not kept in Nuggets, so no transaction is looked for) or “unknown”: ask a person which account it is, since the rule links none of its charges until then.',
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/store-orders/cards'],
    handler: async (_args, { client }) => client.get('/api/store-orders/cards'),
  });

  tool({
    name: 'set_payment_card',
    title: 'Say whose card an ending is',
    description: 'Say which account a card’s last four digits belong to, as a person told you: never guess it. account_uuid goes with kept “account” only. The charges paid with it are matched again. Answers every card ending.',
    inputSchema: { ending: z.string().regex(/^\d{4}$/), kept: z.enum(PAYMENT_CARD_KEPT), account_uuid: uuid.optional() },
    destructive: true,
    level: 2,
    routes: ['PUT /api/store-orders/cards'],
    handler: async (args, { client }) => client.put('/api/store-orders/cards', args),
  });
});
