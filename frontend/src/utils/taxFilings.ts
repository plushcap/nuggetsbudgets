import {
  TAX_LINES,
  stateMethod,
  type TaxEstimate,
  type TaxEstimateAnswer,
  type TaxFilingCreateInput,
  type TaxFilingDetail,
  type TaxFilingList,
  type TaxFilingSummary,
  type TaxFilingUpdateInput,
  type TaxForm,
  type TaxFormAnswer,
  type TaxFormInput,
  type TaxFormStatus,
  type TaxJurisdiction,
  type TaxLine,
  type TaxLineSource,
  type TaxPaymentAnswer,
  type TaxPaymentInput,
  type TaxPaymentKind,
  type TaxReturnAnswer,
  type TaxReturnInput,
} from '@nuggets/shared';
import {
  createDefaultTaxFilingForm,
  createDefaultTaxPaymentForm,
  createDefaultTaxReturnForm,
  type TaxFilingFormData,
  type TaxFormFormData,
  type TaxPaymentFormData,
  type TaxReturnFormData,
} from '../types/forms';
import { ledgerMoney } from '../components/LedgerMoneyFormat';
import { centsToAmount, sumCents } from './currency';

export const FILING_STATUS_NAMES = { married: 'Married filing jointly', single: 'Single' } as const;
export const JURISDICTION_NAMES: Readonly<Record<TaxJurisdiction, string>> = { federal: 'Federal', state: 'State' };
export const PAYMENT_KIND_NAMES: Readonly<Record<TaxPaymentKind, string>> = {
  estimated: 'Estimated payment',
  extension: 'Paid with an extension',
  balance: 'Balance due',
  refund: 'Refund received',
};
export const FORM_STATUS_NAMES: Readonly<Record<TaxFormStatus, string>> = { expected: 'Missing', received: 'Received', not_needed: 'Not needed' };
/** A form's name in a list or a picker: "1099-INT", "Other form". */
export const formKindName = (form: TaxForm): string => (form === 'other' ? 'Other form' : form);
export const LINE_SOURCE_NAMES: Readonly<Record<TaxLineSource, string>> = {
  entered: 'You entered it',
  records: 'From your records',
  last_year: 'From the year before',
  none: 'Nothing entered',
};

/** "2026 taxes". */
export const filingName = (filing: { tax_year: number }): string => `${filing.tax_year} taxes`;
export const filingPath = (uuid: string): string => `/paychecks/tax-filings/${uuid}`;

/** "Refund", or "Owed" for one below zero. */
export const refundWord = (amount: number): string => (amount < 0 ? 'Owed' : 'Refund');

/** Whether a state's tax needs a rate typed: its rules aren't among the app's, and it has an income tax. */
export const stateNeedsRate = (state: string): boolean => {
  const code = state.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) && stateMethod(code, null) === 'none';
};

/** "Refund $1,234.00", or "Owed $1,234.00" for an amount below 0. */
export const refundInWords = (amount: number): string => `${refundWord(amount)} ${ledgerMoney(Math.abs(amount))}`;
/** The same inside a sentence: "refund $1,234.00". Only the word is lowercased, never a currency ("CHF 5.00"). */
export const refundInSentence = (amount: number): string => `${refundWord(amount).toLowerCase()} ${ledgerMoney(Math.abs(amount))}`;

/** The federal or the state return, when one is recorded. */
export const returnOf = (returns: readonly TaxReturnAnswer[], jurisdiction: TaxJurisdiction): TaxReturnAnswer | undefined => returns.find((r) => r.jurisdiction === jurisdiction);

/** Whether a state's return is part of the net: not with no state, or one with no income tax. */
export const stateCounts = (state: string | null): boolean => state !== null && stateMethod(state, null) !== 'no_tax';

/**
 * The federal and the state refund added, below 0 owed; null while either isn't known. A year with
 * no state, or a state with no income tax, is the federal one alone.
 */
export function netRefund(state: string | null, federal: number | null, stateRefund: number | null): number | null {
  if (federal === null || (stateRefund === null && stateCounts(state))) return null;
  return centsToAmount(sumCents([federal, stateRefund]));
}

/** A return once filed: an extension's figures, if it was given any, aren't a return's. */
export const filedReturn = (returns: readonly TaxReturnAnswer[], jurisdiction: TaxJurisdiction): TaxReturnAnswer | undefined => {
  const recorded = returnOf(returns, jurisdiction);
  return recorded?.status === 'filed' ? recorded : undefined;
};

/** A filed year's net refund, by its returns; null until both are filed. */
export const filedNet = ({ state, returns }: Pick<TaxFilingSummary, 'state' | 'returns'>): number | null =>
  netRefund(state, filedReturn(returns, 'federal')?.refund ?? null, filedReturn(returns, 'state')?.refund ?? null);

/** The effective tax rate the filed federal return prints. Never worked out here: tax software counts it its own way. */
export const federalRate = ({ returns }: Pick<TaxFilingSummary, 'returns'>): number | null => filedReturn(returns, 'federal')?.effective_tax_rate_percent ?? null;

/** "19.65%", or a dash for none. */
export const ratePercent = (rate: number | null): string => (rate === null ? '—' : `${rate}%`);

/** Form 1040 has had the line numbers below since this year. */
export const FORM_1040_LINES_SINCE = 2020;
/** A return's figures beside its refund and rate, in its summary's order: each one's name, and where a federal return prints it. */
export const RETURN_FIGURES = [
  ['adjusted_gross_income', 'Adjusted gross income', 'Form 1040 line 11'],
  ['taxable_income', 'Taxable income', 'Form 1040 line 15'],
  ['total_tax', 'Total tax', 'Form 1040 line 24'],
  ['total_payments', 'Total payments and credits', 'Form 1040 line 33'],
] as const;

export type EstimateFigure = number | null;
/** A line of the estimate's table: the figure without the vests to come, with them, and the filed return's; dollars, null for none. */
export interface EstimateRow {
  key: string;
  label: string;
  without: EstimateFigure;
  with: EstimateFigure;
  filed: EstimateFigure;
  total?: boolean;
}

const dollars = (cents: number): number => cents / 100;

/** One jurisdiction's lines, top to bottom as its return reads; a line that is 0 everywhere, and no total, is left out. */
export function estimateRows(answer: TaxEstimateAnswer, jurisdiction: TaxJurisdiction, filed?: TaxReturnAnswer): EstimateRow[] {
  const { without_vests: base, with_vests: vests } = answer;
  const row = (key: string, label: string, read: (estimate: TaxEstimate) => number, extra: Partial<Pick<EstimateRow, 'filed' | 'total'>> = {}): EstimateRow => ({
    key,
    label,
    without: dollars(read(base)),
    with: vests ? dollars(read(vests)) : null,
    filed: null,
    ...extra,
  });
  const kept = (rows: EstimateRow[]) => rows.filter((r) => r.total || r.filed !== null || r.without !== 0 || (r.with ?? 0) !== 0);
  if (jurisdiction === 'state') {
    return kept([
      row('deduction', 'Deductions', (e) => -e.state.deduction),
      row('taxable', 'Taxable income', (e) => e.state.taxable_income, { filed: filed?.taxable_income ?? null }),
      row('tax', 'Total tax', (e) => e.state.total_tax, { filed: filed?.total_tax ?? null, total: true }),
      row('paid', 'Withheld and paid', (e) => e.state.paid, { filed: filed?.total_payments ?? null }),
      row('refund', 'Refund, or owed', (e) => e.state.refund, { filed: filed?.refund ?? null, total: true }),
    ]);
  }
  const kind = (e: TaxEstimate) => (e.deduction.kind === 'standard' ? 'Standard deduction' : 'Itemized deductions');
  const changes = vests !== null && vests.deduction.kind !== base.deduction.kind;
  return kept([
    row('wages', 'Wages', (e) => e.wages),
    row('other', 'Other income', (e) => e.total_income - e.wages),
    row('adjustments', 'Adjustments', (e) => e.agi - e.total_income),
    row('agi', 'Adjusted gross income', (e) => e.agi, { filed: filed?.adjusted_gross_income ?? null, total: true }),
    row('deduction', changes ? 'Deductions' : kind(base), (e) => -e.deduction.amount),
    row('taxable', 'Taxable income', (e) => e.taxable_income, { filed: filed?.taxable_income ?? null, total: true }),
    row('income-tax', 'Tax on income', (e) => e.income_tax),
    row('gains-tax', 'Tax on long-term gains and qualified dividends', (e) => e.gains_tax),
    row('child', 'Child tax credit', (e) => -e.child_credit),
    row('credits', 'Other credits', (e) => -e.other_credits),
    row('investment', 'Net investment income tax', (e) => e.investment_tax),
    row('medicare', 'Additional Medicare tax', (e) => e.additional_medicare_tax),
    row('tax', 'Total tax', (e) => e.total_tax, { filed: filed?.total_tax ?? null, total: true }),
    row('paid', 'Withheld and paid', (e) => e.paid, { filed: filed?.total_payments ?? null }),
    row('refund', 'Refund, or owed', (e) => e.refund, { filed: filed?.refund ?? null, total: true }),
  ]);
}

// --- forms <-> requests ----------------------------------------------------------

/** The person picker's value for a return that counts everyone's pay. */
export const EVERYONE = 'everyone';

/** How the household files, as the form's boxes. */
const settingsBoxes = (settings: Omit<TaxFilingList['defaults'], 'person_uuid'>, personUuid: string | null): Omit<TaxFilingFormData, 'notes' | 'amounts'> => ({
  filing_status: settings.filing_status,
  person: personUuid ?? EVERYONE,
  state: settings.state ?? '',
  state_rate_percent: settings.state_rate_percent === null ? '' : String(settings.state_rate_percent),
  filers_65: String(settings.filers_65),
  children: String(settings.children),
});

/** The form of a year not begun: the household's settings, no figures typed. */
export const newFilingForm = (defaults: TaxFilingList['defaults']): TaxFilingFormData => ({ ...createDefaultTaxFilingForm(), ...settingsBoxes(defaults, defaults.person_uuid) });

export const filingFormFrom = ({ filing }: TaxFilingDetail): TaxFilingFormData => ({
  ...settingsBoxes(filing, filing.person?.uuid ?? null),
  notes: filing.notes ?? '',
  amounts: { ...createDefaultTaxFilingForm().amounts, ...filing.amounts },
});

/** The request a form makes: a box left empty isn't sent, so the records' figure counts. */
export function filingBody(form: TaxFilingFormData): TaxFilingUpdateInput {
  const amounts: Partial<Record<TaxLine, number>> = {};
  for (const line of TAX_LINES) {
    const amount = form.amounts[line];
    if (amount !== null) amounts[line] = amount;
  }
  return {
    filing_status: form.filing_status,
    person_uuid: form.filing_status === 'single' && form.person !== EVERYONE ? form.person : null,
    state: form.state.trim() || null,
    state_rate_percent: stateNeedsRate(form.state) && form.state_rate_percent.trim() !== '' ? Number(form.state_rate_percent) : null,
    filers_65: Math.min(Number(form.filers_65), form.filing_status === 'single' ? 1 : 2),
    children: Number(form.children),
    notes: form.notes,
    amounts,
  };
}
export const newFilingBody = (year: number, form: TaxFilingFormData): TaxFilingCreateInput => ({ tax_year: year, ...filingBody(form) });

export const returnFormFrom = (filed: TaxReturnAnswer | undefined): TaxReturnFormData =>
  filed
    ? {
        status: filed.status,
        filed_on: filed.filed_on ?? '',
        adjusted_gross_income: filed.adjusted_gross_income,
        taxable_income: filed.taxable_income,
        total_tax: filed.total_tax,
        total_payments: filed.total_payments,
        outcome: (filed.refund ?? 0) < 0 ? 'owed' : 'refund',
        refund: filed.refund === null ? null : Math.abs(filed.refund),
        effective_tax_rate_percent: filed.effective_tax_rate_percent === null ? '' : String(filed.effective_tax_rate_percent),
      }
    : createDefaultTaxReturnForm();

/** An extension has no figures: they are the filed return's. */
export const returnBody = (form: TaxReturnFormData): TaxReturnInput =>
  form.status === 'extension'
    ? { status: 'extension', filed_on: null }
    : {
        status: 'filed',
        filed_on: form.filed_on || null,
        adjusted_gross_income: form.adjusted_gross_income,
        taxable_income: form.taxable_income,
        total_tax: form.total_tax,
        total_payments: form.total_payments,
        refund: form.refund === null || form.outcome === 'refund' ? form.refund : -form.refund,
        effective_tax_rate_percent: form.effective_tax_rate_percent.trim() || null,
      };

/** A form's request: one of an account stays the account's until another sender is typed. */
export const taxFormBody = (existing: TaxFormAnswer | null, { form, issuer, status }: TaxFormFormData): TaxFormInput => ({
  ...(existing?.uuid ? { uuid: existing.uuid } : {}),
  form,
  status,
  ...(existing?.account_uuid && issuer.trim() === existing.issuer.trim() ? { account_uuid: existing.account_uuid } : { issuer }),
});

export const NO_TRANSACTION = 'none';
export const paymentFormFrom = (payment: TaxPaymentAnswer | null, today: string): TaxPaymentFormData =>
  payment
    ? { jurisdiction: payment.jurisdiction, kind: payment.kind, paid_on: payment.paid_on, amount: payment.amount, transaction: payment.transaction?.uuid ?? NO_TRANSACTION }
    : createDefaultTaxPaymentForm(today);

export const paymentBody = (form: TaxPaymentFormData): TaxPaymentInput => ({
  jurisdiction: form.jurisdiction,
  kind: form.kind,
  paid_on: form.paid_on,
  amount: form.amount ?? 0,
  transaction_uuid: form.transaction === NO_TRANSACTION ? null : form.transaction,
});
