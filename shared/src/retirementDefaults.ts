import type { InflationClass, SpendingAmountBasis, SpendingFate, TaxTreatment } from './retirementModel.js';

/** What a retirement plan assumes where the member hasn't said: an account's tax treatment, its inclusion, a budget item's fate. */

const LIABILITY_ACCOUNT_TYPES = new Set(['credit_card', 'loan', 'mortgage', 'line_of_credit']);

/** By `subtype`, as the account form offers them (compared without case). */
const BY_SUBTYPE: Readonly<Record<string, TaxTreatment>> = {
  '401k': 'traditional',
  ira: 'traditional',
  'roth ira': 'roth',
  stocks: 'taxable',
  cash: 'cash',
};

const BY_ACCOUNT_TYPE: Readonly<Record<string, TaxTreatment>> = {
  checking: 'cash',
  savings: 'cash',
  cash: 'cash',
  investment: 'taxable',
};

export interface TaxTreatmentAccount {
  type?: string | null | undefined;
  account_type?: string | null | undefined;
  subtype?: string | null | undefined;
}

/**
 * The tax treatment an account most likely has, for the pages to offer until the member sets one.
 * A liability is `none`; so is any account the rules don't recognise (a business account, say),
 * which leaves it out of a plan until the member says otherwise.
 */
export function suggestedTaxTreatment(account: TaxTreatmentAccount): TaxTreatment {
  const accountType = (account.account_type ?? '').toLowerCase();
  if (account.type === 'Liability' || LIABILITY_ACCOUNT_TYPES.has(accountType)) return 'none';
  const subtype = (account.subtype ?? '').trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(BY_SUBTYPE, subtype)) return BY_SUBTYPE[subtype] ?? 'none';
  if (Object.prototype.hasOwnProperty.call(BY_ACCOUNT_TYPE, accountType)) return BY_ACCOUNT_TYPE[accountType] ?? 'none';
  return 'none';
}

export interface InclusionAccount extends TaxTreatmentAccount {
  tax_treatment?: TaxTreatment | null | undefined;
  close_account?: boolean | null | undefined;
  hide_account?: boolean | null | undefined;
}

/** Whether a plan includes an account it has no settings row for: open, not hidden, and a treatment (or its suggestion) other than `none`. */
export function defaultAccountIncluded(account: InclusionAccount): boolean {
  if (account.close_account || account.hide_account) return false;
  return (account.tax_treatment ?? suggestedTaxTreatment(account)) !== 'none';
}

export interface DefaultSpendingFate {
  fate: SpendingFate;
  amount_basis: SpendingAmountBasis;
  inflation_class: InflationClass;
  follows_curve: boolean;
  change_percent: null;
  milestone: null;
}

// "Insurance" alone isn't enough: car and home insurance follow general inflation.
const HEALTHCARE_WORDS = /health|medical|dental|vision|pharmacy|prescription/i;

/** The fate of a budget item a plan has no row for: it continues at its actual figure, healthcare's inflation by its category's name. */
export function defaultSpendingFate(item: { category_name?: string | null | undefined }): DefaultSpendingFate {
  return {
    fate: 'continues',
    amount_basis: 'actual',
    inflation_class: HEALTHCARE_WORDS.test(item.category_name ?? '') ? 'healthcare' : 'general',
    follows_curve: false,
    change_percent: null,
    milestone: null,
  };
}
