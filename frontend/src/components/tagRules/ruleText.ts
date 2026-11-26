import {
  TAG_RULE_AMOUNT_DIRECTION_LABELS,
  TAG_RULE_FIELD_LABELS,
  type TagRuleAppliesTo,
  type TagRuleConditionResponse,
  type TagRuleGroupResponse,
  type TagRuleMatch,
  type TagRuleMode,
  type TagRuleTextMethod,
} from '@nuggets/shared';
import { ledgerMoney } from '../LedgerMoneyFormat';

/** What a rule tags, as its pages name it. */
export const APPLIES_TO_LABELS: Record<TagRuleAppliesTo, string> = {
  transactions: 'Transactions',
  budget_items: 'Budget items',
};

/** What each kind of rule tags, in a line. */
export const APPLIES_TO_HINTS: Record<TagRuleAppliesTo, string> = {
  transactions: 'Tags the transactions that match.',
  budget_items:
    'Tags the budget items that match (their planned amounts count in Money flow’s Planned view) and every transaction filed under them. It compares budget items and categories only.',
};

export const MODE_LABELS: Record<TagRuleMode, string> = {
  two_way: 'Two-way',
  one_way: 'One-way',
};

/** What each mode does with the tag. */
export const MODE_HINTS: Record<TagRuleMode, string> = {
  two_way: 'The tag follows the rule: it comes off whatever stops matching.',
  one_way: 'The rule only adds the tag; after that it stays, as if put on by hand, until someone takes it off.',
};

/** What each mode does with a category rule's category. */
export const CATEGORY_MODE_HINTS: Record<TagRuleMode, string> = {
  two_way: 'The category follows the rule: a transaction that stops matching goes back to the next matching rule’s category, or its budget item’s.',
  one_way: 'The rule gives the category once; after that it stays, as if a person chose it, until someone changes it.',
};

/** How category rules are tried: in their order, the first that matches. */
export const CATEGORY_ORDER_NOTE =
  'Order always matters: a transaction gets the category of the first rule here that matches it, so put the narrower rules above the broader ones.';

/** Who wins over a category rule, and what stands without one. */
export const CATEGORY_PERSON_WINS = 'A category a person chooses on a transaction wins over every rule.';
export const CATEGORY_FALLBACK = 'With no rule matching, a transaction is in its budget item’s category (if the budget item has one).';

/** What a Category condition compares on a transaction: its budget item's category, not the category a rule or a person gave it. */
export const CATEGORY_CONDITION_NOTE = 'A Category condition compares the transaction’s budget item’s category, not the category a person or another rule gave it.';

/** How the rules' order counts, said once on the list and beside a tag inside a report root. */
export const ORDER_NOTE =
  'Order matters only for tags inside a report root: there a transaction or budget item gets at most one of the root’s tags, the first matching rule’s, and a tag put on by hand wins. Elsewhere every matching rule adds its tag.';

/** A group's match, with its "not", as one choice. */
export type GroupChoice = 'all' | 'any' | 'not_all' | 'none';
export const GROUP_CHOICES: readonly GroupChoice[] = ['all', 'any', 'none', 'not_all'];
export const GROUP_CHOICE_LABELS: Record<GroupChoice, string> = {
  all: 'All of these',
  any: 'Any of these',
  none: 'None of these',
  not_all: 'Not all of these',
};
export const groupChoice = (group: { match: TagRuleMatch; not: boolean }): GroupChoice =>
  group.not ? (group.match === 'all' ? 'not_all' : 'none') : group.match;
export const groupOfChoice = (choice: GroupChoice): { match: TagRuleMatch; not: boolean } => ({
  match: choice === 'all' || choice === 'not_all' ? 'all' : 'any',
  not: choice === 'not_all' || choice === 'none',
});

/** A description condition's verb, and with "not". */
const TEXT_VERBS: Record<TagRuleTextMethod, [string, string]> = {
  exact: ['is', 'is not'],
  contains: ['contains', 'does not contain'],
  starts_with: ['starts with', 'does not start with'],
  ends_with: ['ends with', 'does not end with'],
  regex: ['matches the pattern', 'does not match the pattern'],
};

const joinNames = (names: string[], word: 'or' | 'and'): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} ${word} ${names[names.length - 1]}`;

/** One condition in words: "Merchant is Costco or Sam's Club", "Amount is money out of at least $50.00". */
export function describeCondition(condition: TagRuleConditionResponse): string {
  if (condition.field === 'group') return `(${describeGroup(condition)})`;
  const label = TAG_RULE_FIELD_LABELS[condition.field];
  if (condition.field === 'description') {
    const [verb, notVerb] = TEXT_VERBS[condition.method];
    return `${label} ${condition.not ? notVerb : verb} “${condition.text}”`;
  }
  const is = condition.not ? 'is not' : 'is';
  if (condition.field === 'amount') {
    const direction = condition.direction === 'either' ? '' : ` ${TAG_RULE_AMOUNT_DIRECTION_LABELS[condition.direction].toLowerCase()}`;
    const range =
      condition.min !== null && condition.max !== null
        ? ` between ${ledgerMoney(condition.min)} and ${ledgerMoney(condition.max)}`
        : condition.min !== null
          ? ` of at least ${ledgerMoney(condition.min)}`
          : condition.max !== null
            ? ` of at most ${ledgerMoney(condition.max)}`
            : '';
    return `${label} ${is}${direction}${range}`;
  }
  const names = condition.references.map((reference) => reference.name ?? `a deleted ${condition.field === 'category' ? 'category' : label.toLowerCase()}`);
  const sub = condition.field === 'category' && !condition.subcategories ? ' (not its subcategories)' : '';
  return `${label} ${is} ${joinNames(names, 'or')}${sub}`;
}

/** A group in words: its conditions joined by "and" or "or", "None of: …" for a "not". */
export function describeGroup(group: TagRuleGroupResponse): string {
  const parts = group.conditions.map(describeCondition);
  const joined = parts.join(group.match === 'all' ? ' and ' : ' or ');
  if (!group.not) return joined;
  return `${group.match === 'all' ? 'Not all of' : 'None of'}: ${parts.join('; ')}`;
}
