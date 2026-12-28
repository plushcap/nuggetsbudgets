/**
 * API Store Orders Module: what was bought at the household's stores, and the transactions that
 * paid for it. Named by uuid, answers read with their `@nuggets/shared` schemas.
 */
import {
  chargeCandidatesSchema,
  missingOrderListSchema,
  paymentCardListSchema,
  queryString,
  storeListSchema,
  storeOrderImportAnswerSchema,
  storeOrderListQuery,
  storeOrderListSchema,
  storeOrderMissingQuery,
  storeOrderSchema,
  storeSchema,
  transactionOrderSchema,
  type ChargeCandidate,
  type MissingOrderList,
  type PaymentCard,
  type PaymentCardBody,
  type Store,
  type StoreOrder,
  type StoreOrderChargeUpdateBody,
  type StoreOrderImportAnswer,
  type StoreOrderList,
  type StoreOrderListQuery,
  type StoreOrderSplitBody,
  type TransactionOrder,
} from '@nuggets/shared';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

export type StoreOrderFilters = Partial<Omit<StoreOrderListQuery, 'offset'>>;
/** A store as its form sends it. */
export interface StoreFields {
  name: string;
  order_link: string;
  merchant_uuids: string[];
}

const readOrder = (answer: unknown): StoreOrder => parseAnswer(storeOrderSchema, answer, 'store order');
const readStore = (answer: unknown): Store => parseAnswer(storeSchema, answer, 'store');
const readCards = (answer: unknown): PaymentCard[] => parseAnswer(paymentCardListSchema, answer, 'payment cards').cards;

export const getStores = async (): Promise<Store[]> => parseAnswer(storeListSchema, await apiGet<unknown>('/stores'), 'stores').stores;
export const createStore = async (fields: StoreFields): Promise<Store> => readStore(await apiPost<unknown>('/stores', fields));
export const updateStore = async (uuid: string, fields: StoreFields): Promise<Store> => readStore(await apiPut<unknown>(`/stores/${uuid}`, fields));
/** Delete a store that has no orders. */
export const deleteStore = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/stores/${uuid}`);
};

export const getStoreOrders = async (filters: StoreOrderFilters): Promise<StoreOrderList> =>
  parseAnswer(storeOrderListSchema, await apiGet<unknown>(`/store-orders${queryString(storeOrderListQuery, filters)}`), 'store orders');
export const getStoreOrder = async (uuid: string): Promise<StoreOrder> => readOrder(await apiGet<unknown>(`/store-orders/${uuid}`));
/** Delete an order with its items and charges; the transactions stay as they are. */
export const deleteStoreOrder = async (uuid: string): Promise<void> => {
  await apiDelete<unknown>(`/store-orders/${uuid}`);
};

/** The stores' transactions no order explains. */
export const getTransactionsWithoutOrder = async (filters: { store?: string | undefined; page: number; limit: number }): Promise<MissingOrderList> =>
  parseAnswer(missingOrderListSchema, await apiGet<unknown>(`/store-orders/missing${queryString(storeOrderMissingQuery, filters)}`), 'transactions without an order');

/** The order a transaction paid for, or none. */
export const getTransactionOrder = async (transactionUuid: string): Promise<TransactionOrder> =>
  parseAnswer(transactionOrderSchema, await apiGet<unknown>(`/store-orders/transaction/${transactionUuid}`), 'transaction order');

export const getChargeCandidates = async (chargeUuid: string): Promise<ChargeCandidate[]> =>
  parseAnswer(chargeCandidatesSchema, await apiGet<unknown>(`/store-orders/charges/${chargeUuid}/candidates`), 'charge candidates').candidates;
export const updateStoreOrderCharge = async (uuid: string, change: StoreOrderChargeUpdateBody): Promise<StoreOrder> =>
  readOrder(await apiPatch<unknown>(`/store-orders/charges/${uuid}`, change));
export const deleteStoreOrderCharge = async (uuid: string): Promise<StoreOrder> => readOrder(await apiDelete<unknown>(`/store-orders/charges/${uuid}`));
/** Split a charge's transaction by the items it paid for. */
export const splitStoreOrderCharge = async (uuid: string, body: StoreOrderSplitBody): Promise<StoreOrder> =>
  readOrder(await apiPost<unknown>(`/store-orders/charges/${uuid}/split`, body));

export const getPaymentCards = async (): Promise<PaymentCard[]> => readCards(await apiGet<unknown>('/store-orders/cards'));
/** Say whose card an ending is; the charges it paid are looked at again. */
export const savePaymentCard = async (card: PaymentCardBody): Promise<PaymentCard[]> => readCards(await apiPut<unknown>('/store-orders/cards', card));

/** Save a batch of a store's orders, each once by its number. `orders` as the file has them, already checked. */
export const importStoreOrders = async (storeUuid: string, orders: readonly unknown[]): Promise<StoreOrderImportAnswer> =>
  parseAnswer(storeOrderImportAnswerSchema, await apiPost<unknown>('/store-orders/import', { store_uuid: storeUuid, orders }), 'store order import');
