import {
  PAYCHECK_DEDUCTION_GROUPS,
  PAYCHECK_LINE_GROUPS,
  PAYCHECK_LINE_GROUP_NAMES,
  amountCents,
  centsAmount,
  currencySymbol,
  formatMoneyDefaults,
  supportedMoneyLocale,
  type PaycheckCategoryNode,
  type PaycheckLineGroup,
  type PaycheckTaxTreatment,
} from '@nuggets/shared';

/**
 * What the paycheck pages share: how a category is named in a form, which way a group's amounts
 * point, and the words for treatments, hours and rates.
 *
 * Amounts are pre-signed in the API (earnings and employer-paid positive, taxes and deductions
 * negative), but a paystub prints every line as a positive figure under its heading. The pages
 * show and take them as printed: `asPrinted` turns a stored amount into the stub's figure, and
 * `presigned` a typed one back, by the line's group.
 */

/**
 * A category as a form or a picker holds it: `type:<key>` for a built-in type, `category:<uuid>`
 * for the ledger's own type or detail. Unique across the tree.
 */
export type PaycheckCategoryChoice = string;

/** The choice for a node of the tree, a line's category or a rule's (they name it by key or uuid); null when it names neither. */
export const categoryChoice = (category: { key: string | null; uuid: string | null }): PaycheckCategoryChoice | null =>
  category.uuid ? `category:${category.uuid}` : category.key ? `type:${category.key}` : null;

/** A choice as a request names its category: `type_key` for a built-in type, `category_uuid` for the ledger's. */
export function categoryRefBody(choice: PaycheckCategoryChoice): { type_key: string } | { category_uuid: string } {
  if (choice.startsWith('type:')) return { type_key: choice.slice('type:'.length) };
  return { category_uuid: choice.slice('category:'.length) };
}

/** The node a choice names, if the tree has it. */
export const nodeOfChoice = (nodes: readonly PaycheckCategoryNode[], choice: PaycheckCategoryChoice | null | undefined): PaycheckCategoryNode | undefined =>
  choice ? nodes.find((node) => categoryChoice(node) === choice) : undefined;

/** Which way a group's amounts point: +1 for what is paid (earnings, employer-paid), -1 for what comes off. */
export const groupSign = (group: PaycheckLineGroup): 1 | -1 => ((PAYCHECK_DEDUCTION_GROUPS as readonly string[]).includes(group) ? -1 : 1);

/** A stored (pre-signed) amount as the stub prints it: a deduction of -12.50 is 12.50. */
export const asPrinted = (group: PaycheckLineGroup, amount: number): number => centsAmount(groupSign(group) * amountCents(amount));

/** An amount as the stub prints it, pre-signed for the API by its group. */
export const presigned = (group: PaycheckLineGroup, printed: number): number => centsAmount(groupSign(group) * amountCents(printed));

/** Whether a group's lines come off gross pay. */
export const isDeductionGroup = (group: PaycheckLineGroup): boolean => groupSign(group) === -1;

export const TREATMENT_LABELS: Readonly<Record<PaycheckTaxTreatment, string>> = { pre_tax: 'Pre-tax', after_tax: 'After-tax' };

/** A treatment in words; '—' for none. */
export const treatmentLabel = (treatment: PaycheckTaxTreatment | null): string => (treatment ? TREATMENT_LABELS[treatment] : '—');

/** The groups in the order the pages show them, with their names. */
export const PAYCHECK_GROUPS: readonly { group: PaycheckLineGroup; name: string }[] = PAYCHECK_LINE_GROUPS.map((group) => ({
  group,
  name: PAYCHECK_LINE_GROUP_NAMES[group],
}));

/** What came off gross pay besides taxes, pre-signed (negative): retirement, health and benefits, other deductions. */
export const otherDeductions = (totals: Readonly<Record<PaycheckLineGroup, number>>): number =>
  centsAmount(amountCents(totals.retirement) + amountCents(totals.health_benefits) + amountCents(totals.other_deductions));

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
