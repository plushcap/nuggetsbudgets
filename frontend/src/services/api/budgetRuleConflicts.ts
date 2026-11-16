/**
 * The Budget matching page's checks across the rules: where two rules for different budget
 * items match the same transactions (the conflicts), and pausing or resuming several rules in
 * one request. Each answer is read with its `@nuggets/shared` response schema.
 */
import {
  budgetRuleBulkActiveResponseSchema,
  budgetRuleConflictsResponseSchema,
  type BudgetRuleBulkActiveResult,
  type BudgetRuleConflicts,
} from '@nuggets/shared';
import { apiGet, apiPut } from './base';
import { parseAnswer } from './parseAnswer';

/** The pairs of rules that both match a transaction of the ledger's last year, or share a condition. */
export const getBudgetRuleConflicts = async (): Promise<BudgetRuleConflicts> =>
  parseAnswer(budgetRuleConflictsResponseSchema, await apiGet<unknown>('/budgets/item-matching-rules/conflicts'), 'budget rule conflicts');

/** Pause (`isActive` false) or resume the rules `ruleUuids` names, all or none: how many changed. */
export const setBudgetRulesActive = async (ruleUuids: readonly string[], isActive: boolean): Promise<BudgetRuleBulkActiveResult> =>
  parseAnswer(
    budgetRuleBulkActiveResponseSchema,
    await apiPut<unknown>('/budgets/item-matching-rules/bulk/active', { rule_uuids: ruleUuids, is_active: isActive }),
    'budget rules paused or resumed',
  );
