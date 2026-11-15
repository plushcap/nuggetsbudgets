import type { BudgetItemMatchingRuleMethod } from '@nuggets/shared';
import { NO_REGEX_VERDICTS, type RegexVerdict } from '../../utils/userRegex';
import type { BudgetItemMatchingRule } from '../../services/api';

/**
 * Trying a sample transaction against the ledger's budget matching rules, as an import would:
 * the rules pages' "Test" panel. It reads the rules the page already has and changes nothing.
 *
 * It follows the import's rule step (the server's BudgetItemMatcher): only active rules whose
 * budget item isn't archived and whose amount bounds take the amount (a sample without an
 * amount can't say for a rule with bounds, which is reported apart); the rules of the
 * transaction's merchant first, then the rules without a merchant (a "merchant is" rule needs
 * a merchant, so it never matches there); within each, by priority, then the oldest first.
 * Text is compared ignoring case. When no rule matches, an import may still pick an item from
 * the merchant's history or a similar name: that isn't tried here.
 *
 * A regex rule isn't run here: the caller runs the patterns off the page's thread
 * (utils/userRegex.ts) and passes each rule's verdict.
 */

/** What a rule's method reads, in words ("Description contains"). */
export const RULE_METHOD_LABELS: Readonly<Record<BudgetItemMatchingRuleMethod, string>> = {
  exact: 'Description is',
  contains: 'Description contains',
  starts_with: 'Description starts with',
  ends_with: 'Description ends with',
  regex: 'Description matches regex',
  merchant_exact: 'Merchant is',
};

/** A rule in a few words: `Description contains “BISTRO”`, `Merchant is Corner Market`. */
export function describeRule(rule: Pick<BudgetItemMatchingRule, 'method' | 'matching_text' | 'merchant_name'>): string {
  const label = RULE_METHOD_LABELS[rule.method];
  if (rule.method === 'merchant_exact') return rule.merchant_name ? `${label} ${rule.merchant_name}` : label;
  return rule.matching_text ? `${label} “${rule.matching_text}”` : label;
}

export interface RuleSample {
  description: string;
  /** The transaction's size (an import matches on the amount without its sign); null for none given. */
  amount: number | null;
  /** The transaction's merchant, when the sample has one. */
  merchantId: number | null;
}

export interface RuleTestResult {
  /** The rule an import would use, or null when none matches. */
  winner: BudgetItemMatchingRule | null;
  /** The other rules that match too, in the order they would be tried. */
  others: BudgetItemMatchingRule[];
  /** Regex rules that weren't tried (a pattern the rule form would refuse today, or one that took too long). */
  untested: BudgetItemMatchingRule[];
  /** With no amount given: the rules with an amount range whose text matches (they need an amount to say). */
  needAmount: BudgetItemMatchingRule[];
}

const bound = (value: string | number | null | undefined): number | null => (value == null || value === '' ? null : Number(value));

/** Whether the rule has an amount range. */
const hasBounds = (rule: BudgetItemMatchingRule): boolean => bound(rule.amount_min) !== null || bound(rule.amount_max) !== null;

/** Whether the rule's amount bounds take `amount`. */
function amountWithin(rule: BudgetItemMatchingRule, amount: number): boolean {
  const min = bound(rule.amount_min);
  const max = bound(rule.amount_max);
  return (min === null || min <= amount) && (max === null || max >= amount);
}

/** Whether the rule's text matches the description; null for a regex that wasn't tried. */
function textMatches(rule: BudgetItemMatchingRule, description: string, regexVerdicts: ReadonlyMap<number, RegexVerdict>): boolean | null {
  const subject = description.toLowerCase();
  const text = (rule.matching_text ?? '').toLowerCase();
  switch (rule.method) {
    case 'merchant_exact':
      return true;
    case 'exact':
      return subject === text;
    case 'contains':
      return subject.includes(text);
    case 'starts_with':
      return subject.startsWith(text);
    case 'ends_with':
      return subject.endsWith(text);
    case 'regex':
      return regexVerdicts.get(rule.id) ?? null;
  }
}

const byOrder = (a: BudgetItemMatchingRule, b: BudgetItemMatchingRule): number =>
  (a.priority ?? 0) - (b.priority ?? 0) || Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id;

/**
 * The rule an import would file `sample` under, the others that match it, and the regex rules
 * that couldn't be tried. `archivedItemIds`: the budget items nothing new is filed under.
 * `regexVerdicts`: what each regex rule's pattern made of the description, by rule id
 * (`regexRuleVerdicts`).
 */
export function testMatchingRules(
  rules: readonly BudgetItemMatchingRule[],
  sample: RuleSample,
  archivedItemIds: ReadonlySet<number> = new Set(),
  regexVerdicts: ReadonlyMap<number, RegexVerdict> = NO_REGEX_VERDICTS,
): RuleTestResult {
  const { amount } = sample;
  const runnable = rules.filter((rule) => rule.is_active && rule.budget_item_id !== null && !archivedItemIds.has(rule.budget_item_id));
  const ofMerchant = sample.merchantId === null ? [] : runnable.filter((rule) => rule.merchant_id === sample.merchantId).sort(byOrder);
  const general = runnable.filter((rule) => rule.merchant_id === null && rule.method !== 'merchant_exact').sort(byOrder);

  const matching: BudgetItemMatchingRule[] = [];
  const untested: BudgetItemMatchingRule[] = [];
  const needAmount: BudgetItemMatchingRule[] = [];
  for (const rule of [...ofMerchant, ...general]) {
    if (amount !== null && !amountWithin(rule, amount)) continue;
    const matches = textMatches(rule, sample.description, regexVerdicts);
    if (matches === null) untested.push(rule);
    else if (matches && amount === null && hasBounds(rule)) needAmount.push(rule);
    else if (matches) matching.push(rule);
  }
  const [winner = null, ...others] = matching;
  return { winner, others, untested, needAmount };
}
