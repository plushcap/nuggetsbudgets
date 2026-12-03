import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { closeBudgetPeriod, closeEarlierBudgetPeriods, getClosedPeriodReviewCount, getCloseOutStatus, getZeroBalanceAccounts, reopenBudgetPeriod } from '../../services/api';
import { budgetKeys } from './keys';
import { invalidateTransactionData } from './invalidation';

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };

/** Zero-balance / adjustment audit for a budget period's close-out. */
export function useZeroBalanceAccountsQuery(periodUuid: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: [...budgetKeys.all, 'zeroBalance', periodUuid ?? ''],
    queryFn: () => getZeroBalanceAccounts(periodUuid as string),
    enabled: !!periodUuid,
    ...options,
  });
}

/**
 * A period's close-out checks as the server works them out (the same rule closing enforces),
 * and whether it is closed, by whom, and whether this person may reopen it. Under budgetKeys:
 * a budget or transaction write refreshes it.
 */
export function useCloseOutStatusQuery(periodUuid: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: [...budgetKeys.all, 'closeOutStatus', periodUuid ?? ''],
    queryFn: () => getCloseOutStatus(periodUuid as string),
    enabled: !!periodUuid,
    ...options,
  });
}

/** How many transactions needing review came into a closed month after it was closed. Under budgetKeys, as the statuses are. */
export function useClosedPeriodReviewCountQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: [...budgetKeys.all, 'closedPeriodReviewCount'], queryFn: getClosedPeriodReviewCount, ...options });
}

// Closing or reopening a period changes what every page may edit: the periods, their
// statuses and the transaction lists all refresh.
export function useCloseBudgetPeriodMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (uuid: string) => closeBudgetPeriod(uuid),
    meta: { errorMessage: 'Failed to close the budget period' },
    onSuccess: () => invalidateTransactionData(qc),
  });
}
export function useReopenBudgetPeriodMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (uuid: string) => reopenBudgetPeriod(uuid),
    meta: { errorMessage: 'Failed to reopen the budget period' },
    onSuccess: () => invalidateTransactionData(qc),
  });
}
export function useCloseEarlierBudgetPeriodsMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (uuid: string) => closeEarlierBudgetPeriods(uuid),
    meta: { errorMessage: 'Failed to close the earlier months' },
    onSuccess: () => invalidateTransactionData(qc),
  });
}
