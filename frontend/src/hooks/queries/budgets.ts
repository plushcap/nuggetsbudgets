import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getBudgetItems, createBudgetItem, updateBudgetItem, deleteBudgetItem,
  getBudgetItemUsage, archiveBudgetItem, restoreBudgetItem, mergeBudgetItem,
  getBudgetPeriods, createBudgetPeriod, deleteBudgetPeriod,
  getBudgetPeriodItems, updateBudgetAmount, getBudgetEventHistory,
  getBudgetItemMatchingRules, getBudgetItemMatchingRulesByBudgetItem,
  createBudgetItemMatchingRule, updateBudgetItemMatchingRule, deleteBudgetItemMatchingRule,
  getBudgetItemActivity, getBudgetItemTransactions,
  getBudgetPeriodsManagement, createManagedBudgetPeriod, getEnvelopeTransfers, getEnvelopeBalance, archiveBudgetPeriod, restoreBudgetPeriod,
} from '../../services/api';
import { billKeys } from './bills';
import { budgetKeys, categoryKeys, documentKeys, loanKeys } from './keys';
import { invalidateKeys, invalidateRetirementModels, invalidateTransactionData } from './invalidation';

type QueryOverrides = { meta?: Record<string, unknown>; staleTime?: number; enabled?: boolean };

// ---- queries ----------------------------------------------------------------

export function useBudgetItemsQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: [...budgetKeys.all, 'items'], queryFn: getBudgetItems, ...options });
}
export function useBudgetPeriodsQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: budgetKeys.periods(), queryFn: getBudgetPeriods, ...options });
}
export function useBudgetPeriodsManagementQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: [...budgetKeys.all, 'periodsManagement'], queryFn: getBudgetPeriodsManagement, ...options });
}
export function useEnvelopeTransfersQuery(periodUuid: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: [...budgetKeys.all, 'envelopeTransfers', periodUuid ?? ''],
    queryFn: () => getEnvelopeTransfers(periodUuid as string),
    enabled: !!periodUuid,
    ...options,
  });
}
/** Each envelope account's money through a period, as its envelopes count it. Under budgetKeys: a transaction write refreshes it. */
export function useEnvelopeBalanceQuery(periodUuid: string | undefined, options?: QueryOverrides) {
  return useQuery({
    queryKey: [...budgetKeys.all, 'envelopeBalance', periodUuid ?? ''],
    queryFn: () => getEnvelopeBalance(periodUuid as string),
    enabled: !!periodUuid,
    ...options,
  });
}
export function useBudgetPeriodItemsQuery(periodUuid: string | undefined, budgetItemUuid?: string, options?: QueryOverrides) {
  return useQuery({
    queryKey: [...budgetKeys.periodItems(periodUuid ?? ''), { budgetItemUuid }],
    queryFn: () => getBudgetPeriodItems(periodUuid as string, budgetItemUuid),
    enabled: !!periodUuid,
    ...options,
  });
}
export function useBudgetEventHistoryQuery(...args: Parameters<typeof getBudgetEventHistory>) {
  const [uuid] = args;
  return useQuery({ queryKey: [...budgetKeys.all, 'eventHistory', args], queryFn: () => getBudgetEventHistory(...args), enabled: !!uuid });
}
export function useBudgetItemMatchingRulesQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: [...budgetKeys.all, 'matchingRules'], queryFn: getBudgetItemMatchingRules, ...options });
}
export function useBudgetItemMatchingRulesByItemQuery(budgetItemUuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: [...budgetKeys.item(budgetItemUuid ?? ''), 'matchingRules'], queryFn: () => getBudgetItemMatchingRulesByBudgetItem(budgetItemUuid as string), enabled: !!budgetItemUuid, ...options });
}
/** A budget period item's budget events, by the period item's uuid (uuids in URLs). */
export function useBudgetItemActivityQuery(budgetPeriodItemUuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: [...budgetKeys.all, 'activity', budgetPeriodItemUuid ?? ''], queryFn: () => getBudgetItemActivity(budgetPeriodItemUuid as string), enabled: !!budgetPeriodItemUuid, ...options });
}
/** A budget period item's transactions, by the period item's uuid. */
export function useBudgetItemTransactionsQuery(budgetPeriodItemUuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: [...budgetKeys.all, 'itemTransactions', budgetPeriodItemUuid ?? ''], queryFn: () => getBudgetItemTransactions(budgetPeriodItemUuid as string), enabled: !!budgetPeriodItemUuid, ...options });
}

// ---- mutations --------------------------------------------------------------

function useInvalidateBudgets() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: budgetKeys.all });
    // Each category's answer counts its budget items.
    void qc.invalidateQueries({ queryKey: categoryKeys.all });
    // A loan is paid by a bill, and the Bills page shows it.
    void qc.invalidateQueries({ queryKey: loanKeys.all });
    void qc.invalidateQueries({ queryKey: billKeys.all });
    // A retirement plan's spending lines are the budget items.
    invalidateRetirementModels(qc);
  };
}
// Merges move transactions, and matching rules re-assign them: everything derived
// from transactions refreshes (budgets included), and the categories' counts of budget items.
function useInvalidateBudgetsAndTransactions() {
  const qc = useQueryClient();
  return () => {
    invalidateTransactionData(qc);
    void qc.invalidateQueries({ queryKey: categoryKeys.all });
  };
}

export function useCreateBudgetItemMutation() {
  const invalidate = useInvalidateBudgets();
  return useMutation({ mutationFn: (data: Parameters<typeof createBudgetItem>[0]) => createBudgetItem(data), onSuccess: invalidate });
}
export function useUpdateBudgetItemMutation() {
  const invalidate = useInvalidateBudgets();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uuid, data }: { uuid: string; data: Parameters<typeof updateBudgetItem>[1] }) => updateBudgetItem(uuid, data),
    onSuccess: () => {
      invalidate();
      // The documents library names it, and its next upload's folder is named after it.
      void qc.invalidateQueries({ queryKey: documentKeys.all });
    },
  });
}
// The deleted item's own queries aren't refetched: its edit page is still on screen, and they'd answer 404.
export function useDeleteBudgetItemMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (uuid: string) => deleteBudgetItem(uuid),
    onSuccess: (_answer, uuid) => {
      invalidateKeys(qc, [budgetKeys.all, categoryKeys.all], uuid);
      invalidateRetirementModels(qc);
    },
  });
}

/** What archiving, deleting or merging an item touches (its transactions, rules, balance). */
export function useBudgetItemUsageQuery(uuid: string | null) {
  return useQuery({
    queryKey: [...budgetKeys.item(uuid ?? ''), 'usage'],
    queryFn: () => getBudgetItemUsage(uuid as string),
    enabled: !!uuid,
    // Fresh every time the dialog opens: a balance or count from before a transfer would mislead.
    staleTime: 0,
  });
}
export function useArchiveBudgetItemMutation() {
  const invalidate = useInvalidateBudgets();
  return useMutation({ mutationFn: (uuid: string) => archiveBudgetItem(uuid), onSuccess: invalidate });
}
export function useRestoreBudgetItemMutation() {
  const invalidate = useInvalidateBudgets();
  return useMutation({ mutationFn: (uuid: string) => restoreBudgetItem(uuid), onSuccess: invalidate });
}
// Moving transactions changes transaction lists too.
export function useMergeBudgetItemMutation() {
  const invalidate = useInvalidateBudgetsAndTransactions();
  return useMutation({
    mutationFn: ({ uuid, intoUuid, moveRules }: { uuid: string; intoUuid: string; moveRules: boolean }) =>
      mergeBudgetItem(uuid, { into_uuid: intoUuid, move_rules: moveRules }),
    onSuccess: invalidate,
  });
}
// Creating a period (either way) assigns it the transactions in its dates that have no
// period.
export function useCreateBudgetPeriodMutation() {
  const invalidate = useInvalidateBudgetsAndTransactions();
  return useMutation({ mutationFn: (args: Parameters<typeof createBudgetPeriod>) => createBudgetPeriod(...args), onSuccess: invalidate });
}
export function useCreateManagedBudgetPeriodMutation() {
  const invalidate = useInvalidateBudgetsAndTransactions();
  return useMutation({
    mutationFn: (args: Parameters<typeof createManagedBudgetPeriod>) => createManagedBudgetPeriod(...args),
    meta: { errorMessage: 'Failed to create budget period' },
    onSuccess: invalidate,
  });
}
// Only a period without transactions is deleted; the transaction lists still refresh, as
// their period filters list the periods.
export function useDeleteBudgetPeriodMutation() {
  const invalidate = useInvalidateBudgetsAndTransactions();
  return useMutation({ mutationFn: (uuid: string) => deleteBudgetPeriod(uuid), meta: { errorMessage: 'Failed to delete budget period' }, onSuccess: invalidate });
}
// Archiving or restoring a period changes only which periods the pickers offer.
export function useArchiveBudgetPeriodMutation() {
  const invalidate = useInvalidateBudgets();
  return useMutation({ mutationFn: (uuid: string) => archiveBudgetPeriod(uuid), meta: { errorMessage: 'Failed to archive budget period' }, onSuccess: invalidate });
}
export function useRestoreBudgetPeriodMutation() {
  const invalidate = useInvalidateBudgets();
  return useMutation({ mutationFn: (uuid: string) => restoreBudgetPeriod(uuid), meta: { errorMessage: 'Failed to restore budget period' }, onSuccess: invalidate });
}
export function useUpdateBudgetAmountMutation() {
  const invalidate = useInvalidateBudgets();
  return useMutation({
    mutationFn: (args: Parameters<typeof updateBudgetAmount>) => updateBudgetAmount(...args),
    meta: { errorMessage: "Couldn't save the budget amount" },
    onSuccess: invalidate,
  });
}
export function useCreateBudgetItemMatchingRuleMutation() {
  const invalidate = useInvalidateBudgetsAndTransactions();
  return useMutation({ mutationFn: (args: Parameters<typeof createBudgetItemMatchingRule>) => createBudgetItemMatchingRule(...args), onSuccess: invalidate });
}
export function useUpdateBudgetItemMatchingRuleMutation() {
  const invalidate = useInvalidateBudgetsAndTransactions();
  return useMutation({ mutationFn: (args: Parameters<typeof updateBudgetItemMatchingRule>) => updateBudgetItemMatchingRule(...args), onSuccess: invalidate });
}
export function useDeleteBudgetItemMatchingRuleMutation() {
  const invalidate = useInvalidateBudgetsAndTransactions();
  return useMutation({ mutationFn: (ruleUuid: string) => deleteBudgetItemMatchingRule(ruleUuid), onSuccess: invalidate });
}
