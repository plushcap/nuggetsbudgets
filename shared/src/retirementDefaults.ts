import type { InflationClass, SpendingAmountBasis, SpendingFate, TaxTreatment } from './retirementModel.js';

/** What a retirement plan assumes where the member hasn't said: an account's tax treatment, its inclusion, a budget item's fate. */

const LIABILITY_ACCOUNT_TYPES = new Set(['credit_card', 'loan', 'mortgage', 'line_of_credit']);

/**
 * The account kinds the account form offers as its subtype (accounts.subtype, free text: a ledger
 * may hold others, which suggest nothing), each with the tax treatment a plan suggests for it. The
 * first five values are the ones the form always offered, kept as they are stored. A workplace plan
 * holding Roth money too is one the member marks `mixed` with its split; the suggestion for it is
 * traditional. The suggestion only pre-fills `tax_treatment`, which stays the account's explicit field.
 */
export const ACCOUNT_SUBTYPES = [
  { value: '401k', label: '401(k)', tax_treatment: 'traditional' },
  { value: 'Roth 401k', label: 'Roth 401(k)', tax_treatment: 'roth' },
  { value: '403b', label: '403(b)', tax_treatment: 'traditional' },
  { value: '457b', label: '457(b)', tax_treatment: 'traditional' },
  { value: 'IRA', label: 'Traditional IRA', tax_treatment: 'traditional' },
  { value: 'Roth IRA', label: 'Roth IRA', tax_treatment: 'roth' },
  { value: 'SEP IRA', label: 'SEP IRA', tax_treatment: 'traditional' },
  { value: 'SIMPLE IRA', label: 'SIMPLE IRA', tax_treatment: 'traditional' },
  { value: 'HSA', label: 'HSA', tax_treatment: 'hsa' },
  { value: '529', label: '529', tax_treatment: '529' },
  { value: 'Stocks', label: 'Brokerage', tax_treatment: 'taxable' },
  { value: 'Pension', label: 'Pension', tax_treatment: 'pension' },
  // Withdrawals taxed as ordinary income, as a pension's are.
  { value: 'Annuity', label: 'Annuity', tax_treatment: 'pension' },
  { value: 'Cash', label: 'Cash', tax_treatment: 'cash' },
] as const satisfies readonly { value: string; label: string; tax_treatment: TaxTreatment }[];

/** By `subtype` (compared without case): the list's values. */
const BY_SUBTYPE: ReadonlyMap<string, TaxTreatment> = new Map(ACCOUNT_SUBTYPES.map((s) => [s.value.toLowerCase(), s.tax_treatment]));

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
 * The tax treatment an account most likely has, for the pages to offer until the member sets one:
 * by its subtype (an exact match of {@link ACCOUNT_SUBTYPES}), else its type; never by its name. A
 * liability is `none`; so is any account the rules don't recognise (a business account, say),
 * which leaves it out of a plan until the member says otherwise. Never `mixed`: an account is
 * mixed only when the member says so, with its split.
 */
export function suggestedTaxTreatment(account: TaxTreatmentAccount): TaxTreatment {
  const accountType = (account.account_type ?? '').toLowerCase();
  if (account.type === 'Liability' || LIABILITY_ACCOUNT_TYPES.has(accountType)) return 'none';
  const subtype = (account.subtype ?? '').trim().toLowerCase();
  const bySubtype = BY_SUBTYPE.get(subtype);
  if (bySubtype !== undefined) return bySubtype;
  if (Object.prototype.hasOwnProperty.call(BY_ACCOUNT_TYPE, accountType)) return BY_ACCOUNT_TYPE[accountType] ?? 'none';
  return 'none';
}

/** An account as the tax rules read it: its kind, and the treatment the member set (null when unset). */
export interface StoredTaxTreatmentAccount extends TaxTreatmentAccount {
  /** A stored value outside {@link TaxTreatment} (none today: a CHECK refuses one) reads as not tax-advantaged. */
  tax_treatment?: string | null | undefined;
}

/**
 * The treatments whose money grows without a capital-gains tax: a sale inside the account realizes
 * no gain or loss for the household's taxes. `mixed` isn't one (it may hold after-tax money, whose
 * gains are taxed), nor `taxable`, `cash` or `none`.
 */
export const TAX_ADVANTAGED_TREATMENTS = ['traditional', 'roth', 'hsa', '529', 'pension'] as const satisfies readonly TaxTreatment[];

const TAX_ADVANTAGED: ReadonlySet<string> = new Set(TAX_ADVANTAGED_TREATMENTS);

/**
 * Whether an account is tax-advantaged: its treatment, or the suggestion for it while none is set
 * ({@link suggestedTaxTreatment}), is one of {@link TAX_ADVANTAGED_TREATMENTS}. Harvesting a loss
 * there saves no tax, and a sale there owes no capital-gains tax.
 */
export function isTaxAdvantaged(account: StoredTaxTreatmentAccount): boolean {
  return TAX_ADVANTAGED.has(account.tax_treatment ?? suggestedTaxTreatment(account));
}

const WITH_SOURCES: ReadonlySet<string> = new Set(['traditional', 'roth', 'mixed', 'pension'] satisfies TaxTreatment[]);

/** Whether the account's money has a source (pre-tax, Roth, employer match: ACTIVITY_SOURCES), as a retirement account's does. */
export const hasActivitySources = (account: StoredTaxTreatmentAccount): boolean => WITH_SOURCES.has(account.tax_treatment ?? suggestedTaxTreatment(account));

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

/**
 * The fate of a budget item a plan has no row for: it continues at its actual figure, healthcare's
 * inflation by its category's name, or the name of the top-level category its subcategory is under
 * ("Health › Premiums", "Medical › Other").
 */
export function defaultSpendingFate(item: { category_name?: string | null | undefined; parent_category_name?: string | null | undefined }): DefaultSpendingFate {
  return {
    fate: 'continues',
    amount_basis: 'actual',
    inflation_class: HEALTHCARE_WORDS.test(item.category_name ?? '') || HEALTHCARE_WORDS.test(item.parent_category_name ?? '') ? 'healthcare' : 'general',
    follows_curve: false,
    change_percent: null,
    milestone: null,
  };
}
