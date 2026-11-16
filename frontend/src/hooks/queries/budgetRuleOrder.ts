import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ruleOrderPriorities } from '@nuggets/shared';
import type { BudgetItemMatchingRule } from '../../services/api';
import { getBudgetItemMatchingRuleCounts, reorderBudgetItemMatchingRules } from '../../services/api/budgetRuleOrder';
import { budgetKeys } from './keys';

/** The ledger's rules, as useBudgetItemMatchingRulesQuery keeps them. */
const RULES_KEY = [...budgetKeys.all, 'matchingRules'] as const;

/**
 * The order the import tries rules in (BudgetItemMatcher): by priority, none last, then the
 * oldest, then the lowest id. The Rules page lists a budget item's rules in it.
 */
export function byMatchOrder(a: BudgetItemMatchingRule, b: BudgetItemMatchingRule): number {
  if (a.priority !== b.priority) {
    if (a.priority === null) return 1;
    if (b.priority === null) return -1;
    return a.priority - b.priority;
  }
  return Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id;
}

/**
 * The rules with the budget item's rules given the priorities `order` would give them (the
 * server hands out the item's own priorities in the new order: ruleOrderPriorities).
 */
export function rulesInOrder(rules: readonly BudgetItemMatchingRule[], budgetItemId: number, order: readonly string[]): BudgetItemMatchingRule[] {
  const slots = rules
    .filter((rule) => rule.budget_item_id === budgetItemId)
    .sort(byMatchOrder)
    .map((rule) => rule.priority);
  const others = rules.filter((rule) => rule.budget_item_id !== budgetItemId).map((rule) => rule.priority);
  let priorities: number[];
  try {
    priorities = ruleOrderPriorities(slots, others);
  } catch {
    // No room to order them: the server refuses it too; the list stays as it is until it answers.
    return [...rules];
  }
  const priorityOf = new Map(order.map((uuid, i) => [uuid, priorities[i] ?? null]));
  return rules.map((rule) => (rule.budget_item_id === budgetItemId && priorityOf.has(rule.uuid) ? { ...rule, priority: priorityOf.get(rule.uuid) ?? null } : rule));
}

/**
 * Put a budget item's rules in a new order. The list shows it at once (the cached rules take
 * the priorities the server will give them); a refusal puts the cached rules back and rejects.
 */
export function useReorderBudgetItemMatchingRulesMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ budgetItemUuid, ruleUuids }: { budgetItemUuid: string; budgetItemId: number; ruleUuids: string[] }) =>
      reorderBudgetItemMatchingRules(budgetItemUuid, ruleUuids),
    onMutate: async ({ budgetItemId, ruleUuids }) => {
      await qc.cancelQueries({ queryKey: RULES_KEY, exact: true });
      const previous = qc.getQueryData<BudgetItemMatchingRule[]>(RULES_KEY);
      if (previous) qc.setQueryData<BudgetItemMatchingRule[]>(RULES_KEY, rulesInOrder(previous, budgetItemId, ruleUuids));
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) qc.setQueryData(RULES_KEY, context.previous);
    },
    // The rules, and what reads them (the test panel's counts), from the server.
    onSettled: () => qc.invalidateQueries({ queryKey: budgetKeys.all }),
  });
}

/** How many recent transactions the rules match (one budget item's, or every rule), once `enabled`. */
export function useBudgetItemMatchingRuleCountsQuery(budgetItemUuid: string | undefined, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: [...RULES_KEY, 'counts', budgetItemUuid ?? 'all'],
    queryFn: () => getBudgetItemMatchingRuleCounts(budgetItemUuid),
    enabled: options.enabled ?? true,
  });
}
