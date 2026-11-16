import { z } from 'zod';
import { dayText, responseAmount } from './responses.js';

/**
 * GET /api/budgets/item-matching-rules/conflicts: where two budget matching rules for
 * different budget items both match the same transaction, so the one tried first files it
 * and the other never gets it.
 *
 * What counts. An import tries the active rules whose budget item isn't archived: the rules of
 * the transaction's merchant first, then the rules without a merchant, each by priority, then
 * the oldest first; the first whose amount range takes the transaction's size and whose text
 * matches its bank description files it. A conflict is a pair of rules, the winner (the first
 * that matches) and a loser (another that matches too) whose budget items differ:
 * - on the ledger's own transactions: tried on the newest of those dated in the last
 *   {@link BUDGET_RULE_CONFLICT_WINDOW_DAYS} days (at most a limit of them), as they are now
 *   (their merchant, size and bank description), `transaction_count` of them, the newest the
 *   `example`;
 * - or by their conditions alone (`same_condition`): the same merchant (or none), method and
 *   text (ignoring case; a regex's pattern exactly), with amount ranges that overlap, so any
 *   transaction one takes in the overlap the other takes too, whether or not the window has
 *   one (not for a rule that matches nothing: an unknown method, a pattern that doesn't
 *   compile).
 * What doesn't: rules for the same budget item (it gets the transaction either way), a paused
 * rule, a rule whose budget item is archived, split parts. Where a regex rule didn't finish in
 * time on a transaction, only what is known is reported: no pair at all when it comes before
 * the winner, no pair with it when it comes after; the transaction is counted in `unchecked`.
 */

/** How far back the transactions the rules are tried on go, from the household's today. */
export const BUDGET_RULE_CONFLICT_WINDOW_DAYS = 365;

/**
 * Why the winner is tried first: the merchant's own rules come before the general ones;
 * else its priority is lower; else, at the same priority, it is older.
 */
export const budgetRuleConflictReason = z.enum(['merchant_first', 'priority', 'older']);
export type BudgetRuleConflictReason = z.infer<typeof budgetRuleConflictReason>;

/** One pair: `winner_uuid` files what both match, so `loser_uuid` doesn't. */
export const budgetRuleConflictResponseSchema = z.object({
  winner_uuid: z.uuid(),
  loser_uuid: z.uuid(),
  reason: budgetRuleConflictReason,
  /** Their conditions are the same, with amount ranges that overlap. */
  same_condition: z.boolean(),
  /** The transactions of the window both match. */
  transaction_count: z.number().int().nonnegative(),
  /** The newest of them (its own description, which a bank may have written: shown as text); null for none. */
  example: z
    .object({
      uuid: z.uuid(),
      transaction_date: dayText,
      description: z.string().nullable(),
      /** Pre-signed. */
      amount: responseAmount,
    })
    .nullable(),
});
export type BudgetRuleConflict = z.infer<typeof budgetRuleConflictResponseSchema>;

export const budgetRuleConflictsResponseSchema = z.object({
  window: z.object({ start_date: dayText, end_date: dayText, days: z.number().int() }),
  /** The transactions tried: the newest of the window, at most `limit` (`truncated` when it had more). */
  transactions: z.number().int().nonnegative(),
  limit: z.number().int().nonnegative(),
  truncated: z.boolean(),
  /** Transactions not fully judged: a regex rule that could make a pair on them didn't finish in time. */
  unchecked: z.number().int().nonnegative(),
  /** The regex rules that could take one of them and didn't finish in time (or weren't run, the check's time spent). */
  unchecked_rule_uuids: z.array(z.uuid()),
  /** The pairs, those on the most transactions first. */
  conflicts: z.array(budgetRuleConflictResponseSchema),
  /** More pairs than the answer lists were found, or the conditions' comparison stopped at its bound. */
  conflicts_limited: z.boolean(),
});
export type BudgetRuleConflicts = z.infer<typeof budgetRuleConflictsResponseSchema>;
