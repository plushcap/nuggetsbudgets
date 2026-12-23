import { useQuery, useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import {
  getPaginatedTransactionsWithFilters, getTransactionsWithFilters, getTransaction, getTransactionNeighbours, getTagTransactionNeighbours,
  createTransaction, updateTransaction, deleteTransaction, bulkUpdateTransactions,
  applyTagToTransaction, applyTagsToTransactions, removeTagFromTransaction, splitTransaction, unsplitTransaction, getTransactionTags,
  createTransfer, setTransactionCategory,
} from '../../services/api';
import { chatKeys, documentKeys, paycheckKeys, transactionKeys } from './keys';
import { invalidateTransactionData, useKeepPreviousLedgerData } from './invalidation';

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };

export function useTransactionsWithFiltersQuery(filters: Record<string, string> = {}, options?: QueryOverrides) {
  return useQuery({ queryKey: transactionKeys.list(filters), queryFn: () => getTransactionsWithFilters(filters), ...options });
}
/**
 * Whose transactions a paged list holds: a merchant's or a budget item's (the detail pages'
 * filters). Another one's rows never stand in for them while they load. The other
 * filters (search, dates, status) refine one list, so its rows stay up while they change.
 */
const listOwner = (queryKey: QueryKey): string => {
  const filters = (queryKey[2] ?? {}) as Record<string, unknown>;
  return JSON.stringify([filters.merchant_uuid ?? null, filters.budget_item_uuid ?? null]);
};

/**
 * Paginated, filtered transactions. Keeps the previous page up while paging, within one
 * ledger and one merchant's or budget item's list.
 */
export function usePaginatedTransactionsQuery(
  page: number,
  limit: number,
  filters?: Parameters<typeof getPaginatedTransactionsWithFilters>[2],
  options?: QueryOverrides,
) {
  const queryKey = transactionKeys.list({ page, limit, ...(filters ?? {}) });
  const keepPreviousPage = useKeepPreviousLedgerData<Awaited<ReturnType<typeof getPaginatedTransactionsWithFilters>>>(
    queryKey,
    listOwner,
  );
  return useQuery({
    queryKey,
    queryFn: () => getPaginatedTransactionsWithFilters(page, limit, filters),
    placeholderData: keepPreviousPage,
    ...options,
  });
}
export function useTransactionQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: transactionKeys.detail(uuid ?? ''), queryFn: () => getTransaction(uuid as string), enabled: !!uuid, ...options });
}
export function useTransactionTagsQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: [...transactionKeys.detail(uuid ?? ''), 'tags'], queryFn: () => getTransactionTags(uuid as string), enabled: !!uuid, ...options });
}
/**
 * The transactions before and after one in the list it was opened from: `list.params` are that
 * list's filters, as /paginated takes them, or, with `list.tagUuid`, the tag list's range. Under
 * the transaction's key, so a write to any transaction asks again: one deleted or moved is no
 * neighbour any more. No list (null) asks nothing.
 */
export function useTransactionNeighboursQuery(
  uuid: string | undefined,
  list: { params: Record<string, string>; tagUuid: string | null } | null,
  options?: QueryOverrides,
) {
  return useQuery({
    queryKey: [...transactionKeys.detail(uuid ?? ''), 'neighbours', list?.tagUuid ?? null, list?.params ?? {}],
    queryFn: () =>
      list?.tagUuid
        ? getTagTransactionNeighbours(list.tagUuid, uuid as string, list.params)
        : getTransactionNeighbours(uuid as string, list?.params ?? {}),
    enabled: !!uuid && list !== null,
    ...options,
  });
}

// Transaction writes change balances, budget spend and every total derived from them.
function useInvalidateTransactions() {
  const qc = useQueryClient();
  return () => invalidateTransactionData(qc);
}

export function useCreateTransactionMutation() {
  const invalidate = useInvalidateTransactions();
  return useMutation({ mutationFn: (data: Parameters<typeof createTransaction>[0]) => createTransaction(data), onSuccess: invalidate });
}
export function useUpdateTransactionMutation() {
  const invalidate = useInvalidateTransactions();
  return useMutation({ mutationFn: ({ uuid, data }: { uuid: string; data: Parameters<typeof updateTransaction>[1] }) => updateTransaction(uuid, data), onSuccess: invalidate });
}
export function useDeleteTransactionMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (uuid: string) => deleteTransaction(uuid),
    onSuccess: () => {
      invalidateTransactionData(qc);
      // A conversation's link to it is only its name now.
      void qc.invalidateQueries({ queryKey: chatKeys.all });
    },
  });
}
export function useBulkUpdateTransactionsMutation() {
  const invalidate = useInvalidateTransactions();
  return useMutation({ mutationFn: (args: Parameters<typeof bulkUpdateTransactions>) => bulkUpdateTransactions(...args), onSuccess: invalidate });
}
/** A transfer moves money between accounts → refresh balances, transactions, and budget spend. */
export function useCreateTransferMutation() {
  const invalidate = useInvalidateTransactions();
  return useMutation({ mutationFn: (data: Parameters<typeof createTransfer>[0]) => createTransfer(data), onSuccess: invalidate });
}
export function useApplyTagToTransactionMutation() {
  const invalidate = useInvalidateTransactions();
  return useMutation({ mutationFn: (args: Parameters<typeof applyTagToTransaction>) => applyTagToTransaction(...args), onSuccess: invalidate });
}
/**
 * Tags applied to many transactions at once, in one request that tags them all or (refused)
 * none. The lists are refreshed once, after a refusal too: one says a transaction or a tag
 * shown here is gone.
 */
export function useApplyTagsToTransactionsMutation() {
  const invalidate = useInvalidateTransactions();
  return useMutation({
    mutationFn: (args: Parameters<typeof applyTagsToTransactions>) => applyTagsToTransactions(...args),
    onSettled: invalidate,
  });
}
export function useRemoveTagFromTransactionMutation() {
  const invalidate = useInvalidateTransactions();
  return useMutation({ mutationFn: (args: Parameters<typeof removeTagFromTransaction>) => removeTagFromTransaction(...args), onSuccess: invalidate });
}
/**
 * Refreshes what a split or an unsplit of a transaction changes: its attachments, its notes and the
 * paychecks' deposits too, which a split that goes leaves to it. No other transaction write moves
 * any, and a deleted transaction's would be asked for again, a 404, so they aren't in
 * invalidateTransactionData's list.
 */
function useInvalidateSplit() {
  const qc = useQueryClient();
  return (uuid: string) => {
    invalidateTransactionData(qc);
    void qc.invalidateQueries({ queryKey: documentKeys.record('transaction', uuid) });
    void qc.invalidateQueries({ queryKey: chatKeys.all });
    void qc.invalidateQueries({ queryKey: paycheckKeys.all });
  };
}

export function useSplitTransactionMutation() {
  const invalidate = useInvalidateSplit();
  return useMutation({ mutationFn: (args: Parameters<typeof splitTransaction>) => splitTransaction(...args), onSuccess: (_answer, [uuid]) => invalidate(uuid) });
}
export function useUnsplitTransactionMutation() {
  const invalidate = useInvalidateSplit();
  return useMutation({ mutationFn: (args: Parameters<typeof unsplitTransaction>) => unsplitTransaction(...args), onSuccess: (_answer, [uuid]) => invalidate(uuid) });
}

/**
 * A person's category for a transaction (a category's uuid), or null to go back to automatic:
 * the category rules, else its budget item's. The transaction's page shows the answer at once;
 * the lists and the money flow are fetched again.
 */
export function useSetTransactionCategoryMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uuid, categoryUuid }: { uuid: string; categoryUuid: string | null }) => setTransactionCategory(uuid, categoryUuid),
    meta: { errorMessage: 'Could not change the category' },
    onSuccess: (answer, { uuid }) => {
      qc.setQueryData(transactionKeys.detail(uuid), (current: unknown) => (current && typeof current === 'object' ? { ...current, ...answer } : current));
      invalidateTransactionData(qc);
    },
  });
}
