import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DividendStatementInput, DividendYear, TransactionTaxTypeSetInput } from '@nuggets/shared';
import { deleteDividendStatement, getDividendYear, setDividendStatement, setTransactionTaxType } from '../../services/api';
import { invalidateTransactionData } from './invalidation';
import { investmentKeys, transactionKeys } from './keys';

/** The dividends of a tax year. `undefined` disables it. */
export function useDividendYearQuery(year: number | undefined) {
  return useQuery({ queryKey: investmentKeys.dividendYear(year ?? 0), queryFn: () => getDividendYear(year ?? 0), enabled: year !== undefined });
}

/** A 1099-DIV recorded or taken off: the answer is the year. */
function useStatementWrite<A extends { year: number }>(write: (args: A) => Promise<DividendYear>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: (answer, { year }) => queryClient.setQueryData(investmentKeys.dividendYear(year), answer),
  });
}
export const useSetDividendStatementMutation = () =>
  useStatementWrite(({ year, accountUuid, body }: { year: number; accountUuid: string; body: DividendStatementInput }) => setDividendStatement(year, accountUuid, body));
export const useDeleteDividendStatementMutation = () =>
  useStatementWrite(({ year, accountUuid }: { year: number; accountUuid: string }) => deleteDividendStatement(year, accountUuid));

/** A person's tax type for a transaction. It may settle others of the same fund, so every list is asked for again. */
export function useSetTransactionTaxTypeMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ uuid, body }: { uuid: string; body: TransactionTaxTypeSetInput }) => setTransactionTaxType(uuid, body),
    meta: { errorMessage: 'Could not change the tax type' },
    onSuccess: (answer, { uuid }) => {
      queryClient.setQueryData(transactionKeys.detail(uuid), (current: unknown) => (current && typeof current === 'object' ? { ...current, ...answer } : current));
      invalidateTransactionData(queryClient);
    },
  });
}
