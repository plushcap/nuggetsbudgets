import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getBudgetRuleConflicts, setBudgetRulesActive } from '../../services/api';
import { budgetKeys } from './keys';

type QueryOverrides = { meta?: Record<string, unknown>; enabled?: boolean };

/**
 * The rules' conflicts. Under the rules' own key ([...budgetKeys.all, 'matchingRules']), so
 * anything that refreshes the rules (a save, a delete, a pause) refreshes them too.
 */
export function useBudgetRuleConflictsQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: [...budgetKeys.all, 'matchingRules', 'conflicts'], queryFn: getBudgetRuleConflicts, ...options });
}

/**
 * Pause or resume several rules in one request. A paused rule files nothing new and changes
 * no transaction, so only the budget queries (the rules, their conflicts) refresh: one
 * invalidation.
 */
export function useSetBudgetRulesActiveMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ([ruleUuids, isActive]: [readonly string[], boolean]) => setBudgetRulesActive(ruleUuids, isActive),
    onSuccess: () => void qc.invalidateQueries({ queryKey: budgetKeys.all }),
  });
}
