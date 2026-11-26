import { useQuery } from '@tanstack/react-query';
import {
  getEnvelopeBalances,
  getMoneyFlowReport,
  getMonthlyStatement,
  getReimbursable,
  getSankeyReport,
  getSpendingByMerchant,
  type MoneyFlowParams,
  type ReimbursableParams,
  type SpendingByMerchantParams,
} from '../../services/api';
import { reportKeys } from './keys';

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };

/** The money flow by category, once its window is known (`params` null until then). */
export function useMoneyFlowReportQuery(params: MoneyFlowParams | null, options?: QueryOverrides) {
  return useQuery({
    queryKey: reportKeys.moneyFlow(params as Record<string, unknown> | null),
    queryFn: () => getMoneyFlowReport(params as MoneyFlowParams),
    enabled: params !== null && (options?.enabled ?? true),
    ...(options?.meta ? { meta: options.meta } : {}),
    ...(options?.staleTime !== undefined ? { staleTime: options.staleTime } : {}),
  });
}

export function useSankeyReportQuery(
  rootTagUuid: string | undefined,
  params: Parameters<typeof getSankeyReport>[1],
  options?: QueryOverrides,
) {
  return useQuery({
    queryKey: reportKeys.sankey(rootTagUuid, (params ?? {}) as Record<string, unknown>),
    queryFn: () => getSankeyReport(rootTagUuid as string, params),
    enabled: !!rootTagUuid,
    ...options,
  });
}

/** One budget period's statement; waits for the period. */
export function useMonthlyStatementQuery(periodUuid: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: reportKeys.monthlyStatement(periodUuid),
    queryFn: () => getMonthlyStatement(periodUuid as string),
    enabled: !!periodUuid,
    ...options,
  });
}

/** A page of the merchant ranking; waits for both ends of the range. */
export function useSpendingByMerchantQuery(params: Partial<SpendingByMerchantParams>, options?: QueryOverrides) {
  const { start_date, end_date } = params;
  return useQuery({
    queryKey: reportKeys.spendingByMerchant(params as Record<string, unknown>),
    queryFn: () => getSpendingByMerchant({ ...params, start_date: start_date as string, end_date: end_date as string }),
    enabled: !!start_date && !!end_date,
    ...options,
  });
}

/** The envelopes' balances over `periods` periods up to `periodUuid`; waits for the period. */
export function useEnvelopeBalancesQuery(periodUuid: string | undefined, periods: number, options?: QueryOverrides) {
  return useQuery({
    queryKey: reportKeys.envelopeBalances(periodUuid, periods),
    queryFn: () => getEnvelopeBalances(periodUuid as string, periods),
    enabled: !!periodUuid,
    ...options,
  });
}

/** The reimbursable report for a tag (or the one named Reimbursable). */
export function useReimbursableQuery(params: ReimbursableParams, options?: QueryOverrides) {
  return useQuery({
    queryKey: reportKeys.reimbursable(params as Record<string, unknown>),
    queryFn: () => getReimbursable(params),
    ...options,
  });
}
