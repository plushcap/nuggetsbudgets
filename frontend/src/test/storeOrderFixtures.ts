import {
  chargeCandidatesSchema,
  missingOrderListSchema,
  paymentCardListSchema,
  storeOrderImportAnswerSchema,
  storeOrderListSchema,
  storeOrderSchema,
  storeSchema,
  type ChargeCandidate,
  type MissingOrder,
  type OrderTransaction,
  type PaymentCard,
  type Store,
  type StoreOrder,
  type StoreOrderCharge,
  type StoreOrderImportAnswer,
  type StoreOrderItem,
} from '@nuggets/shared';
import { uuidFor } from './fixtures';

const SHOP = { uuid: uuidFor(80, 1), name: 'Made-up Shop' };

export const store = (overrides: Partial<Store> = {}): Store =>
  storeSchema.parse({ ...SHOP, order_link: 'https://shop.example/orders/{order_number}', order_count: 2, merchants: [{ uuid: uuidFor(81, 1), name: 'SHOP.EXAMPLE' }], ...overrides });

export const orderTransaction = (overrides: Partial<OrderTransaction> = {}): OrderTransaction => ({
  uuid: uuidFor(82, 1),
  transaction_date: '2026-03-04',
  amount: -33,
  description: 'SHOP PAYMENT',
  account_name: 'Everyday card',
  merchant_name: 'SHOP.EXAMPLE',
  budget_item: null,
  is_split_parent: false,
  ...overrides,
});

export const orderCharge = (overrides: Partial<StoreOrderCharge> = {}): StoreOrderCharge => ({
  uuid: uuidFor(83, 1),
  charge_date: '2026-03-03',
  amount: -33,
  pending: false,
  payment_method: 'Visa ****4321',
  card_ending: '4321',
  paid_elsewhere: false,
  link_method: null,
  transaction: null,
  ...overrides,
});

export const orderItem = (n: number, overrides: Partial<StoreOrderItem> = {}): StoreOrderItem => ({
  uuid: uuidFor(84, n),
  name: `Product ${n}`,
  quantity: 1,
  unit_price: 10,
  line_total: null,
  budget_item: null,
  suggested_budget_item: null,
  ...overrides,
});

/** A made-up order of two products at $10 and $20, charged $33 with tax. */
export const storeOrder = (overrides: Partial<StoreOrder> = {}): StoreOrder =>
  storeOrderSchema.parse({
    uuid: uuidFor(85, 1),
    store: SHOP,
    order_number: 'A-100',
    link: 'https://shop.example/orders/A-100',
    order_date: '2026-03-02',
    person: { uuid: uuidFor(86, 1), name: 'Alex Example' },
    status: 'delivered',
    status_text: 'Delivered March 5',
    total: 33,
    current_total: null,
    ship_to: null,
    items: [orderItem(1), orderItem(2, { unit_price: 20 })],
    charges: [orderCharge()],
    updated_at: '2026-03-06T12:00:00.000Z',
    ...overrides,
  });

export const storeOrders = (orders: StoreOrder[], total = orders.length) => storeOrderListSchema.parse({ orders, total, page: 1, limit: 50 });
export const withoutOrder = (transactions: Partial<MissingOrder>[]) =>
  missingOrderListSchema.parse({ transactions: transactions.map((one) => ({ ...orderTransaction(), store: SHOP, ...one })), total: transactions.length, page: 1, limit: 50 });
export const candidates = (list: Partial<ChargeCandidate>[]) =>
  chargeCandidatesSchema.parse({ candidates: list.map((one) => ({ ...orderTransaction(), days_apart: 1, same_card: true, store_merchant: true, ...one })) });
export const paymentCards = (cards: Partial<PaymentCard>[]) =>
  paymentCardListSchema.parse({ cards: cards.map((one) => ({ ending: '4321', kept: 'unknown', account: null, from_account_number: false, charge_count: 3, ...one })) });
export const importAnswer = (overrides: Partial<StoreOrderImportAnswer> = {}) => storeOrderImportAnswerSchema.parse({ created: 0, updated: 0, linked: 0, orders: [], ...overrides });
