import { z } from 'zod';

/** The most budget matching rules one PUT /api/budgets/item-matching-rules/bulk/active may name. */
export const BUDGET_RULE_BULK_MAX = 200;

const RULE_UUIDS = `rule_uuids must be the uuids of 1 to ${BUDGET_RULE_BULK_MAX} matching rules`;

/**
 * PUT /api/budgets/item-matching-rules/bulk/active body: pause (`is_active: false`) or resume
 * (`true`) the rules named, by uuid, all or none. Every uuid must name a rule of the ledger
 * (400 INVALID_REFERENCE otherwise, nothing changed); a uuid sent twice counts once, and a
 * rule already as asked stays as it is, so the same request sent again changes nothing.
 */
export const budgetRuleBulkActiveSchema = z.object({
  rule_uuids: z
    .array(z.uuid({ error: RULE_UUIDS }), { error: RULE_UUIDS })
    .min(1, RULE_UUIDS)
    .max(BUDGET_RULE_BULK_MAX, RULE_UUIDS),
  is_active: z.boolean({ error: 'is_active must be true or false' }),
});
export type BudgetRuleBulkActiveInput = z.infer<typeof budgetRuleBulkActiveSchema>;

/** Its answer: how many rules it switched, and how many were already as asked. */
export const budgetRuleBulkActiveResponseSchema = z.object({
  changed: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
});
export type BudgetRuleBulkActiveResult = z.infer<typeof budgetRuleBulkActiveResponseSchema>;
