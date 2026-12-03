import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { PayYearSummary } from '@nuggets/shared';
import { closePayYear, getPayYear, getPayYears, reopenPayYear, type PayYearListParams } from '../../services/api';
import { errorCode } from '../../utils/errors';
import { isPayYear } from '../../utils/payYears';
import { paycheckKeys, payYearKeys, w2Keys } from './keys';

type QueryOverrides = { meta?: Record<string, unknown>; enabled?: boolean };

/** Every person's pay years, or one person's (`person`), newest year first. */
export function usePayYearsQuery(params: PayYearListParams, options?: QueryOverrides) {
  return useQuery({
    queryKey: payYearKeys.list({ ...params }),
    queryFn: () => getPayYears(params),
    ...options,
  });
}

/**
 * A person's year: its summary, and whether it is closed. Disabled without a person or with a
 * year no pay year can be (1970 to 2100: the server refuses another), so a paycheck dated
 * outside them asks nothing. The paycheck and W-2 pages read it for their locks.
 */
export function usePayYearQuery(personUuid: string | undefined, year: number | undefined, options?: QueryOverrides) {
  const askable = !!personUuid && year !== undefined && isPayYear(year);
  return useQuery({
    queryKey: payYearKeys.detail(personUuid ?? '', year ?? 0),
    queryFn: () => getPayYear(personUuid ?? '', year ?? 0),
    ...options,
    enabled: askable && (options?.enabled ?? true),
  });
}

/**
 * After a close or a reopen: the year's own answer is shown at once, and every pay year (the list
 * and the locks read them) and the paycheck and W-2 lists are fetched again.
 */
function settled(queryClient: QueryClient, summary: PayYearSummary) {
  queryClient.setQueryData(payYearKeys.detail(summary.person.uuid, summary.tax_year), summary);
  void queryClient.invalidateQueries({ queryKey: payYearKeys.all });
  void queryClient.invalidateQueries({ queryKey: paycheckKeys.lists() });
  void queryClient.invalidateQueries({ queryKey: w2Keys.lists() });
}

/** Closes an ended year: its summary is saved, its paychecks and W-2s become read-only. */
export function useClosePayYearMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ personUuid, year }: { personUuid: string; year: number }) => closePayYear(personUuid, year),
    meta: { errorMessage: 'Failed to close the pay year' },
    onSuccess: (summary) => settled(queryClient, summary),
  });
}

/** Reopens a closed year (ledger admins): its paychecks and W-2s can change again. */
export function useReopenPayYearMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ personUuid, year }: { personUuid: string; year: number }) => reopenPayYear(personUuid, year),
    meta: { errorMessage: 'Failed to reopen the pay year' },
    onSuccess: (summary) => settled(queryClient, summary),
  });
}

/**
 * For the paycheck and W-2 writes: a write moves a year's figures, so every pay year is fetched
 * again after it; a write refused because its year was closed meanwhile (409 PAY_YEAR_CLOSED)
 * fetches them again too, so the pages show the lock.
 */
export function invalidatePayYears(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: payYearKeys.all });
}

/** `onError` for a paycheck or W-2 write: a PAY_YEAR_CLOSED refusal means a year was closed meanwhile. */
export function invalidatePayYearsOnClosed(queryClient: QueryClient, error: unknown): void {
  if (errorCode(error) === 'PAY_YEAR_CLOSED') invalidatePayYears(queryClient);
}
