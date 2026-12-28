import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PaymentCardBody, StoreOrderChargeUpdateBody, StoreOrderSplitBody } from '@nuggets/shared';
import {
  createStore,
  deleteStore,
  deleteStoreOrder,
  deleteStoreOrderCharge,
  getChargeCandidates,
  getPaymentCards,
  getStoreOrder,
  getStoreOrders,
  getStores,
  getTransactionOrder,
  getTransactionsWithoutOrder,
  importStoreOrders,
  savePaymentCard,
  splitStoreOrderCharge,
  updateStore,
  updateStoreOrderCharge,
  type StoreFields,
  type StoreOrderFilters,
} from '../../services/api';
import { invalidateKeys, invalidateTransactionData, useKeepPreviousLedgerData } from './invalidation';
import { storeOrderKeys } from './keys';

export function useStoresQuery() {
  return useQuery({ queryKey: storeOrderKeys.stores(), queryFn: getStores });
}

/** A page of orders; the page before stays up while the next loads. */
export function useStoreOrdersQuery(filters: StoreOrderFilters) {
  const placeholderData = useKeepPreviousLedgerData<Awaited<ReturnType<typeof getStoreOrders>>>();
  return useQuery({ queryKey: storeOrderKeys.list(filters), queryFn: () => getStoreOrders(filters), placeholderData });
}

export function useTransactionsWithoutOrderQuery(filters: { store?: string | undefined; page: number; limit: number }) {
  const placeholderData = useKeepPreviousLedgerData<Awaited<ReturnType<typeof getTransactionsWithoutOrder>>>();
  return useQuery({ queryKey: storeOrderKeys.missing(filters), queryFn: () => getTransactionsWithoutOrder(filters), placeholderData });
}

export function useStoreOrderQuery(uuid: string | undefined) {
  return useQuery({ queryKey: storeOrderKeys.detail(uuid ?? ''), queryFn: () => getStoreOrder(uuid as string), enabled: !!uuid });
}

/** The order a transaction paid for. Quiet when it fails: it is one card of the transaction's page. */
export function useTransactionOrderQuery(transactionUuid: string) {
  return useQuery({ queryKey: storeOrderKeys.ofTransaction(transactionUuid), queryFn: () => getTransactionOrder(transactionUuid), meta: { suppressErrorToast: true } });
}

export function useChargeCandidatesQuery(chargeUuid: string) {
  return useQuery({ queryKey: storeOrderKeys.candidates(chargeUuid), queryFn: () => getChargeCandidates(chargeUuid) });
}

export function usePaymentCardsQuery() {
  return useQuery({ queryKey: storeOrderKeys.cards(), queryFn: getPaymentCards });
}

/** A write that changes orders alone: links, stores, cards. No figure reads them. `removes` names what a delete took. */
function useOrderMutation<Args, Answer>(mutationFn: (args: Args) => Promise<Answer>, removes?: (args: Args) => string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn, onSuccess: (_answer, args) => invalidateKeys(qc, [storeOrderKeys.all], removes?.(args)) });
}

export const useSaveStoreMutation = () =>
  useOrderMutation(({ uuid, fields }: { uuid: string | null; fields: StoreFields }) => (uuid === null ? createStore(fields) : updateStore(uuid, fields)));
export const useDeleteStoreMutation = () => useOrderMutation((uuid: string) => deleteStore(uuid));
export const useDeleteStoreOrderMutation = () => useOrderMutation((uuid: string) => deleteStoreOrder(uuid), (uuid) => uuid);
export const useUpdateChargeMutation = () => useOrderMutation(({ uuid, change }: { uuid: string; change: StoreOrderChargeUpdateBody }) => updateStoreOrderCharge(uuid, change));
export const useDeleteChargeMutation = () => useOrderMutation((uuid: string) => deleteStoreOrderCharge(uuid));
export const useSavePaymentCardMutation = () => useOrderMutation((card: PaymentCardBody) => savePaymentCard(card));
export const useImportStoreOrdersMutation = () =>
  useOrderMutation(({ storeUuid, orders }: { storeUuid: string; orders: readonly unknown[] }) => importStoreOrders(storeUuid, orders));

/** Splitting changes the transaction and its budget items, so everything read from those refreshes. */
export function useSplitByItemsMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ chargeUuid, body }: { chargeUuid: string; body: StoreOrderSplitBody }) => splitStoreOrderCharge(chargeUuid, body),
    onSuccess: () => invalidateTransactionData(qc),
  });
}
