/**
 * A budget item's matching rules: their order (the Rules page's drag and Move up / Move down)
 * and how many recent transactions they match (its test panel). Each answer is read with its
 * `@nuggets/shared` response schema.
 */
import {
  budgetItemMatchingRuleCountsQuery,
  budgetItemMatchingRuleCountsResponseSchema,
  budgetItemMatchingRuleListResponseSchema,
  queryString,
  type BudgetItemMatchingRule,
  type BudgetItemMatchingRuleCounts,
} from '@nuggets/shared';
import { apiGet, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

/** Put the budget item's rules in the order `ruleUuids` names (every one of them, first tried first); answers the item's rules. */
export const reorderBudgetItemMatchingRules = async (budgetItemUuid: string, ruleUuids: readonly string[]): Promise<BudgetItemMatchingRule[]> =>
  parseAnswer(
    budgetItemMatchingRuleListResponseSchema,
    await apiPut<unknown>(`/budgets/items/${encodeURIComponent(budgetItemUuid)}/matching-rule-order`, { rule_uuids: ruleUuids }),
    'budget item matching rule order',
  );

/** How many of the ledger's recent transactions the rules match: one budget item's rules, or every rule. */
export const getBudgetItemMatchingRuleCounts = async (budgetItemUuid?: string): Promise<BudgetItemMatchingRuleCounts> =>
  parseAnswer(
    budgetItemMatchingRuleCountsResponseSchema,
    await apiGet<unknown>(`/budgets/item-matching-rules/match-counts${queryString(budgetItemMatchingRuleCountsQuery, { budget_item_uuid: budgetItemUuid })}`),
    'budget item matching rule counts',
  );
