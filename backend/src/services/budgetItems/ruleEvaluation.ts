import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { numericToCents } from '../../utils/money.js';
import { regexRulesWithinCap } from '../../utils/userRegex.js';

/**
 * How the budget item matching rules file a transaction: the one evaluator the import's
 * matcher (BudgetItemMatcher), the Rules page's match counts (BudgetItemRuleMatchCounts) and
 * the rule conflicts (BudgetItemRuleConflicts) all use, so what the pages say is what an import
 * does.
 *
 * - Only a rule that runs is tried: active, and its budget item not archived (a rule with no
 *   item never runs).
 * - The transaction's merchant's rules first (a "merchant is" rule there matches any
 *   description), then the rules without a merchant (where a "merchant is" rule never matches:
 *   it needs a merchant). A transaction without a merchant tries only the latter.
 * - Within each, by priority (null last), then the oldest (created_at), then the lowest id:
 *   the order {@link readBudgetRules} reads them in.
 * - A rule's amount bounds are compared in cents with the amount without its sign.
 * - Text is compared ignoring case (JavaScript's toLowerCase on both sides). A regex rule runs
 *   in the regex worker (matchUserPatterns: case-insensitive, a time limit per pattern, never
 *   this thread); one that is invalid, or doesn't finish, matches nothing. Only the first
 *   MAX_REGEX_RULES_PER_TENANT regex rules of each list (among those the amount takes) run.
 * - An unknown method matches nothing.
 * - The transaction is read as the import read it: the bank's description and amount where
 *   there are any (`import_description`, `import_amount`), else its own.
 */

/** A budget item matching rule as the evaluator reads it. */
export interface EvaluatedRule {
  id: number;
  uuid: string;
  budgetItemId: number | null;
  merchantId: number | null;
  method: string;
  priority: number | null;
  /** The text, lower case, for the text methods. */
  text: string;
  /** The text as written, for a regex (the worker matches it ignoring case). */
  pattern: string;
  minCents: number | null;
  maxCents: number | null;
  /** Active, and its budget item there and not archived: whether an import tries it. */
  runs: boolean;
}

/**
 * Which rules to read: those an import with merchant `merchantId` (null: none) tries, every
 * rule that runs, or every rule (paused ones and an archived item's included, `runs` false).
 */
export type RuleScope = { merchantId: number | null } | 'runnable' | 'all';

/**
 * The ledger's budget matching rules in the order an import tries them (getDb(): the
 * request's or job's tenant transaction, RLS).
 */
export async function readBudgetRules(scope: RuleScope): Promise<EvaluatedRule[]> {
  const only = scope === 'all' ? sql`TRUE` : sql`r.is_active AND bi.id IS NOT NULL AND COALESCE(bi.status, 'active') <> 'archived'`;
  const merchant =
    typeof scope === 'object'
      ? scope.merchantId === null
        ? sql`r.merchant_id IS NULL`
        : sql`(r.merchant_id IS NULL OR r.merchant_id = ${scope.merchantId})`
      : sql`TRUE`;
  const { rows } = await sql<{
    id: number;
    uuid: string;
    budget_item_id: number | null;
    merchant_id: number | null;
    method: string;
    priority: number | null;
    matching_text: string | null;
    amount_min: string | null;
    amount_max: string | null;
    runs: boolean;
  }>`
    SELECT r.id, r.uuid, r.budget_item_id, r.merchant_id, r.method, r.priority, r.matching_text,
           r.amount_min, r.amount_max,
           (r.is_active AND bi.id IS NOT NULL AND COALESCE(bi.status, 'active') <> 'archived') AS runs
      FROM budget_item_matching_rules r
      LEFT JOIN budget_items bi ON bi.id = r.budget_item_id
     WHERE ${only} AND ${merchant}
     ORDER BY r.priority ASC NULLS LAST, r.created_at ASC, r.id ASC
  `.execute(getDb());
  return rows.map((row) => ({
    id: row.id,
    uuid: row.uuid,
    budgetItemId: row.budget_item_id,
    merchantId: row.merchant_id,
    method: row.method,
    priority: row.priority,
    text: (row.matching_text ?? '').toLowerCase(),
    pattern: row.matching_text ?? '',
    minCents: row.amount_min === null ? null : numericToCents(row.amount_min),
    maxCents: row.amount_max === null ? null : numericToCents(row.amount_max),
    runs: row.runs,
  }));
}

/** An amount as the rules compare it: cents, without its sign. */
export const ruleSizeCents = (amount: string | number): number => Math.abs(numericToCents(amount));

/** Whether the rule's amount bounds take `sizeCents` (the amount without its sign, in cents). */
export const amountInRange = (rule: Pick<EvaluatedRule, 'minCents' | 'maxCents'>, sizeCents: number): boolean =>
  (rule.minCents === null || rule.minCents <= sizeCents) && (rule.maxCents === null || rule.maxCents >= sizeCents);

/** The methods the matcher knows; any other matches nothing. */
export const KNOWN_METHODS: ReadonlySet<string> = new Set(['merchant_exact', 'exact', 'contains', 'starts_with', 'ends_with', 'regex']);

/**
 * Whether a rule's text takes `lowerSubject` (the description, lower case): true or false, or
 * 'regex' for a regex rule, which only the worker may run.
 */
export function textVerdict(rule: Pick<EvaluatedRule, 'method' | 'text'>, lowerSubject: string): boolean | 'regex' {
  switch (rule.method) {
    case 'merchant_exact':
      return true;
    case 'exact':
      return lowerSubject === rule.text;
    case 'contains':
      return lowerSubject.includes(rule.text);
    case 'starts_with':
      return lowerSubject.startsWith(rule.text);
    case 'ends_with':
      return lowerSubject.endsWith(rule.text);
    case 'regex':
      return 'regex';
    default:
      return false;
  }
}

/**
 * Whether `rule` alone would take a transaction of merchant `merchantId` and size `sizeCents`
 * by where it applies (its merchant's transactions, or any for a rule without one, but never
 * "merchant is" without a merchant) and its amount: what its text then decides.
 */
export function ruleApplies(rule: EvaluatedRule, merchantId: number | null, sizeCents: number): boolean {
  if (!amountInRange(rule, sizeCents)) return false;
  return rule.merchantId !== null ? merchantId === rule.merchantId : rule.method !== 'merchant_exact';
}

/** The lists an import tries a transaction's rules in, for each merchant: built once for many transactions. */
export class RuleStages<R extends EvaluatedRule = EvaluatedRule> {
  private readonly general: readonly R[];
  private readonly byMerchant = new Map<number, R[]>();

  /** `rules` in the order {@link readBudgetRules} reads them; those that don't run are left out. */
  constructor(rules: readonly R[]) {
    const running = rules.filter((rule) => rule.runs);
    // merchant_exact needs a merchant, so it never matches among the general rules.
    this.general = running.filter((rule) => rule.merchantId === null && rule.method !== 'merchant_exact');
    for (const rule of running) {
      if (rule.merchantId === null) continue;
      const list = this.byMerchant.get(rule.merchantId) ?? [];
      list.push(rule);
      this.byMerchant.set(rule.merchantId, list);
    }
  }

  /**
   * The lists tried, in order, for a transaction of merchant `merchantId` (null: none) and
   * size `sizeCents`: the rules whose amount takes it, past each list's regex cap left out.
   */
  for(merchantId: number | null, sizeCents: number): ReadonlyArray<readonly R[]> {
    const lists = merchantId !== null ? [this.byMerchant.get(merchantId) ?? [], this.general] : [this.general];
    return lists.map((list) => {
      const sized = list.filter((rule) => amountInRange(rule, sizeCents));
      const regex = sized.filter((rule) => rule.method === 'regex');
      if (regex.length === 0) return sized;
      const runnable = new Set(regexRulesWithinCap(regex, 'budget-item'));
      return sized.filter((rule) => rule.method !== 'regex' || runnable.has(rule));
    });
  }

  /** Every list's rules (a merchant's, then the general ones), for checks by condition. */
  lists(): ReadonlyArray<readonly R[]> {
    return [this.general, ...this.byMerchant.values()];
  }
}

/**
 * What a regex rule makes of the transaction: true, false, or null when that isn't known (it
 * didn't finish, or wasn't run); `rest()` is its list's regex rules from it on, for a caller
 * that runs them together.
 */
export type RegexVerdict<R extends EvaluatedRule = EvaluatedRule> = (rule: R, rest: () => readonly R[]) => boolean | null | Promise<boolean | null>;

/**
 * The rule an import files the transaction by: the first, list by list, whose text takes
 * `subject` (a regex rule: whose verdict is true; not known counts as no match, as in an
 * import). Null when none does.
 */
export async function firstMatchingRule<R extends EvaluatedRule>(
  stages: ReadonlyArray<readonly R[]>,
  subject: string,
  regex: RegexVerdict<R>,
): Promise<R | null> {
  const lower = subject.toLowerCase();
  for (const stage of stages) {
    for (const [i, rule] of stage.entries()) {
      const verdict = textVerdict(rule, lower);
      const isMatch =
        verdict === 'regex'
          ? (await regex(rule, () => stage.slice(i).filter((r) => r.method === 'regex'))) === true
          : verdict;
      if (isMatch) return rule;
    }
  }
  return null;
}
