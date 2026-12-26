import {
  amountCents,
  centsAmount,
  currencySymbol,
  formatMoneyDefaults,
  supportedMoneyLocale,
  type PaycheckCategoryNode,
  type PaycheckCategoryTree,
  type PaycheckCountsAs,
  type PaycheckEffect,
  type PaycheckGroupNode,
  type PaycheckTaxTreatment,
  paycheckEffect,
} from '@nuggets/shared';
import { EMPTY_LIST } from './emptyList';

/**
 * What the paycheck pages share: the ledger's category tree as the pages read it, which way a
 * group's amounts point, and the words for effects, treatments, counts-as, hours and rates.
 *
 * The tree is the ledger's own (GET /paycheck-categories): groups, each with an effect on pay,
 * and their categories. Nothing here names a group or a category; the fixed lists are only the
 * behaviours (effects, treatments, counts-as).
 *
 * Amounts are pre-signed in the API (pay and what the employer pays positive, what comes off pay
 * negative), but a paystub prints every line item as a positive figure under its heading. The
 * pages show and take them as printed: `asPrinted` turns a stored amount into the stub's figure,
 * and `presigned` a typed one back, by the effect of the line item's group.
 */

/** Every category of the tree, group by group, in the tree's order. */
export const treeCategories = (tree: PaycheckCategoryTree | undefined): readonly PaycheckCategoryNode[] =>
  tree ? tree.groups.flatMap((group) => group.categories) : EMPTY_LIST;

/** The category with `uuid`, if the list has it. */
export const categoryByUuid = (categories: readonly PaycheckCategoryNode[], uuid: string | null | undefined): PaycheckCategoryNode | undefined =>
  uuid ? categories.find((category) => category.uuid === uuid) : undefined;

/** The group of the tree with `uuid`. */
export const groupByUuid = (tree: PaycheckCategoryTree | undefined, uuid: string | null | undefined): PaycheckGroupNode | undefined =>
  uuid ? tree?.groups.find((group) => group.uuid === uuid) : undefined;

/** Each group's place in the tree, by uuid, to order totals and rows the tree's way. */
export const groupOrder = (tree: PaycheckCategoryTree | undefined): ReadonlyMap<string, number> =>
  new Map((tree?.groups ?? []).map((group, at) => [group.uuid, at]));

/** Each category's place in the tree, by uuid. */
export const categoryOrder = (tree: PaycheckCategoryTree | undefined): ReadonlyMap<string, number> =>
  new Map(treeCategories(tree).map((category, at) => [category.uuid, at]));

/**
 * The items named (groups, people), each once by uuid, in `order`'s order (the tree's, the
 * household's); those it doesn't have (one merged or deleted since) after them, in the order they came.
 */
export function inOrder<T extends { uuid: string }>(items: readonly T[], order: ReadonlyMap<string, number>): T[] {
  const seen = new Map<string, { item: T; at: number }>();
  items.forEach((item, at) => {
    if (!seen.has(item.uuid)) seen.set(item.uuid, { item, at });
  });
  const rank = (entry: { item: T }) => order.get(entry.item.uuid) ?? Number.MAX_SAFE_INTEGER;
  return [...seen.values()].sort((a, b) => rank(a) - rank(b) || a.at - b.at).map((entry) => entry.item);
}

/** Which way a group's amounts point: -1 for what comes off pay, +1 for pay and what the employer pays. */
export const effectSign = (effect: PaycheckEffect): 1 | -1 => (effect === paycheckEffect.enum.comes_off_net ? -1 : 1);

/** A stored (pre-signed) amount as the stub prints it: a deduction of -12.50 is 12.50. */
export const asPrinted = (effect: PaycheckEffect, amount: number): number => centsAmount(effectSign(effect) * amountCents(amount));

/** An amount as the stub prints it, pre-signed for the API by its group's effect. */
export const presigned = (effect: PaycheckEffect, printed: number): number => centsAmount(effectSign(effect) * amountCents(printed));

/** Only a line item whose group adds to gross pay takes hours and a rate (the server refuses them elsewhere). */
export const takesHours = (effect: PaycheckEffect | undefined): boolean => effect === paycheckEffect.enum.adds_to_gross;

/** An effect on pay in a few words, as a group's card and its select say it. */
export const EFFECT_LABELS: Readonly<Record<PaycheckEffect, string>> = {
  adds_to_gross: 'Adds to gross pay',
  comes_off_net: 'Comes off pay',
  no_effect: 'Not in gross or net pay',
};

/** What each effect means, after its name in the group's select. */
export const EFFECT_MEANING: Readonly<Record<PaycheckEffect, string>> = {
  adds_to_gross: 'its line items make up gross pay',
  comes_off_net: 'its line items are taken from gross pay to make net pay',
  no_effect: 'what the employer pays on top, counted in neither',
};

export const TREATMENT_LABELS: Readonly<Record<PaycheckTaxTreatment, string>> = { pre_tax: 'Pre-tax', after_tax: 'After-tax' };

/** What each treatment means, after its name in the category's select. */
export const TREATMENT_MEANING: Readonly<Record<PaycheckTaxTreatment, string>> = {
  pre_tax: 'taken out before income tax',
  after_tax: 'taken out after income tax',
};

/** A treatment in words; 'None' for none. */
export const treatmentLabel = (treatment: PaycheckTaxTreatment | null): string => (treatment ? TREATMENT_LABELS[treatment] : 'None');

/** What a category counts as, in words. */
export const COUNTS_AS_LABELS: Readonly<Record<PaycheckCountsAs, string>> = {
  regular_pay: 'Regular pay',
  irregular_pay: 'Bonus or other irregular pay',
  commission_pay: 'Commission',
  stock_vest_pay: 'Stock vest (RSUs)',
  federal_income_tax: 'Federal income tax',
  state_income_tax: 'State income tax',
  local_income_tax: 'Local income tax',
  income_tax: 'Income tax (any kind)',
  social_security_tax: 'Social Security tax',
  medicare_tax: 'Medicare tax',
  state_disability_tax: 'State disability or paid leave',
  payroll_tax: 'Payroll tax (any kind)',
  pretax_retirement_deferral: 'Pre-tax retirement deferral',
  roth_retirement_deferral: 'Roth retirement deferral',
  after_tax_retirement_deferral: 'After-tax retirement deferral',
  retirement_loan_repayment: 'Retirement loan repayment',
  employer_retirement_match: 'Employer retirement match',
  hsa_contribution: 'HSA contribution',
  employer_hsa_contribution: 'Employer HSA contribution',
  health_fsa_contribution: 'Health FSA contribution',
  dependent_care_fsa_contribution: 'Dependent care FSA contribution',
  fsa_contribution: 'FSA contribution (any kind)',
  health_premium: 'Health premium',
};

/** What a category counts as in words; 'Nothing in particular' for none. */
export const countsAsLabel = (countsAs: PaycheckCountsAs | null): string => (countsAs ? COUNTS_AS_LABELS[countsAs] : 'Nothing in particular');

/** The headings the counts-as choices are listed under, in order. */
export const COUNTS_AS_KINDS = ['Pay', 'Income taxes', 'Payroll taxes', 'Retirement', 'Health & benefits', 'Paid by the employer'] as const;
export type CountsAsKind = (typeof COUNTS_AS_KINDS)[number];

/** The heading each counts-as is listed under. */
export const COUNTS_AS_KIND: Readonly<Record<PaycheckCountsAs, CountsAsKind>> = {
  regular_pay: 'Pay',
  irregular_pay: 'Pay',
  commission_pay: 'Pay',
  stock_vest_pay: 'Pay',
  federal_income_tax: 'Income taxes',
  state_income_tax: 'Income taxes',
  local_income_tax: 'Income taxes',
  income_tax: 'Income taxes',
  social_security_tax: 'Payroll taxes',
  medicare_tax: 'Payroll taxes',
  state_disability_tax: 'Payroll taxes',
  payroll_tax: 'Payroll taxes',
  pretax_retirement_deferral: 'Retirement',
  roth_retirement_deferral: 'Retirement',
  after_tax_retirement_deferral: 'Retirement',
  retirement_loan_repayment: 'Retirement',
  employer_retirement_match: 'Paid by the employer',
  hsa_contribution: 'Health & benefits',
  employer_hsa_contribution: 'Paid by the employer',
  health_fsa_contribution: 'Health & benefits',
  dependent_care_fsa_contribution: 'Health & benefits',
  fsa_contribution: 'Health & benefits',
  health_premium: 'Health & benefits',
};

/** `choices` under their headings, in COUNTS_AS_KINDS order; a heading with none is left out. */
export const countsAsByKind = (choices: readonly PaycheckCountsAs[]): { kind: CountsAsKind; choices: PaycheckCountsAs[] }[] =>
  COUNTS_AS_KINDS.map((kind) => ({ kind, choices: choices.filter((value) => COUNTS_AS_KIND[value] === kind) })).filter((group) => group.choices.length > 0);

/** A count of line items in words: "1 line item", "12 line items". */
export const lineItemsWords = (count: number): string => `${count} ${count === 1 ? 'line item' : 'line items'}`;

/** A count of categories in words. */
export const categoriesWords = (count: number): string => `${count} ${count === 1 ? 'category' : 'categories'}`;

/** A count of category rules in words. */
export const rulesWords = (count: number): string => `${count} ${count === 1 ? 'category rule' : 'category rules'}`;

/**
 * The categories a new paycheck's first line items start under: the first that counts as regular
 * pay, and an income tax (most stubs start with both): the first that counts as federal income
 * tax, else income tax of any kind, else state, else local. Either is left out where the ledger has
 * no such category.
 */
export function startingCategories(tree: PaycheckCategoryTree | undefined): string[] {
  const categories = treeCategories(tree);
  const slots: readonly (readonly PaycheckCountsAs[])[] = [['regular_pay'], ['federal_income_tax', 'income_tax', 'state_income_tax', 'local_income_tax']];
  return slots.flatMap((wanted) => {
    for (const countsAs of wanted) {
      const found = categories.find((category) => category.counts_as === countsAs);
      if (found) return [found.uuid];
    }
    return [];
  });
}

/** Hours as a stub lists them: "40", "7.5", with the unit. */
export const hoursText = (hours: number): string => `${hours.toLocaleString('en-US', { maximumFractionDigits: 2 })} h`;

/**
 * A rate of pay, which keeps up to four decimals (it is a price, not an amount): the ledger's
 * currency sign, then the figure with two to four decimals.
 */
export function rateText(rate: number): string {
  const locale = supportedMoneyLocale(formatMoneyDefaults().locale);
  return `${currencySymbol()}${rate.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}
