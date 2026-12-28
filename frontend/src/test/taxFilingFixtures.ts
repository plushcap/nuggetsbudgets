import {
  TAX_LINES,
  estimateTax,
  type TaxEstimateAnswer,
  type TaxEstimateInput,
  type TaxEstimateLine,
  type TaxFilingDetail,
  type TaxFilingList,
  type TaxFilingSummary,
  type TaxFormAnswer,
  type TaxPaymentAnswer,
  type TaxReturnAnswer,
} from '@nuggets/shared';
import { uuidFor } from './fixtures';

/** Tax filings with made-up figures, the estimate worked out by the app's own math. */

export const alex = { uuid: uuidFor(130, 1), name: 'Alex' };
export const initech = { uuid: uuidFor(130, 2), name: 'Initech' };
export const FILING_2026 = uuidFor(130, 26);

const base: TaxEstimateInput = {
  year: 2026,
  status: 'married',
  filers_65: 0,
  children: 1,
  state: 'SC',
  state_rate_percent: null,
  jobs: [{ wages: 15_000_000, medicare_wages: 15_000_000 }],
  other_wages: 0,
  interest: 50_000,
  dividends: 0,
  qualified_dividends: 0,
  short_term_gains: 0,
  long_term_gains: 0,
  other_income: 0,
  adjustments: 0,
  mortgage_interest: 0,
  property_taxes: 0,
  charitable_gifts: 0,
  other_itemized: 0,
  federal_credits: 0,
  state_subtractions: 0,
  state_credits: 0,
  federal_withheld: 1_800_000,
  state_withheld: 600_000,
  federal_payments: 0,
  federal_late_payments: 0,
  state_payments: 0,
  state_paid_in_year: 0,
  prior_year_tax: null,
  prior_year_agi: null,
};

export const estimateInput = (over: Partial<TaxEstimateInput> = {}): TaxEstimateInput => ({ ...base, ...over });

const lines = (typed: Partial<Record<TaxEstimateLine['line'], Partial<TaxEstimateLine>>>): TaxEstimateLine[] => TAX_LINES.map((line) => ({ line, amount: 0, source: 'none', instead_of: null, ...typed[line] }));

/** An estimate, with a vest still to come unless `vests` is null. */
export const estimate = (over: Partial<TaxEstimateAnswer> = {}): TaxEstimateAnswer => ({
  without_vests: estimateTax(estimateInput()),
  with_vests: estimateTax(estimateInput({ jobs: [{ wages: 20_000_000, medicare_wages: 20_000_000 }], federal_withheld: 2_900_000 })),
  vests: { count: 2, unpriced: 0, value: 50_000, federal_withheld: 11_000, state_withheld: 0, federal_tax: 11_900, federal_gap: 900 },
  jobs: [{ person: alex, employer: initech, source: 'paychecks', wages: 150_000, federal_withheld: 18_000, state_withheld: 6_000, paychecks_to_come: 2 }],
  lines: lines({ interest: { amount: 500, source: 'entered', instead_of: 420 }, mortgage_interest: { amount: 3_000, source: 'records' } }),
  federal_rules_year: 2026,
  state_rules_year: 2026,
  state_notes: null,
  ...over,
});

export const filedReturn = (over: Partial<TaxReturnAnswer> = {}): TaxReturnAnswer => ({
  jurisdiction: 'federal',
  status: 'filed',
  filed_on: '2027-03-02',
  adjusted_gross_income: 150_600,
  taxable_income: 118_400,
  total_tax: 13_950,
  total_payments: 18_000,
  refund: 4_050,
  effective_tax_rate_percent: 9.12,
  ...over,
});

export const taxForms: TaxFormAnswer[] = [
  { uuid: null, form: 'W-2', issuer: 'Initech', person: alex, account_uuid: null, w2_uuid: null, status: 'expected', from_records: true },
  { uuid: null, form: '1099-INT', issuer: 'Rainy Day', person: null, account_uuid: uuidFor(130, 10), w2_uuid: null, status: 'expected', from_records: true },
  { uuid: uuidFor(130, 11), form: '1098', issuer: 'Hometown Bank', person: null, account_uuid: null, w2_uuid: null, status: 'received', from_records: false },
];

export const taxPayment = (over: Partial<TaxPaymentAnswer> = {}): TaxPaymentAnswer => ({
  uuid: uuidFor(130, 20),
  jurisdiction: 'federal',
  kind: 'estimated',
  paid_on: '2026-09-15',
  amount: 750,
  transaction: null,
  ...over,
});

export const filingDetail = ({ filing, ...over }: Partial<Omit<TaxFilingDetail, 'filing'>> & { filing?: Partial<TaxFilingDetail['filing']> } = {}): TaxFilingDetail => ({
  today: '2026-11-17',
  filing: {
    uuid: FILING_2026,
    tax_year: 2026,
    filing_status: 'married',
    state: 'SC',
    person: null,
    state_rate_percent: null,
    filers_65: 0,
    children: 1,
    notes: null,
    amounts: { interest: 500 },
    created_at: '2026-11-01T12:00:00.000Z',
    updated_at: '2026-11-01T12:00:00.000Z',
    ...filing,
  },
  returns: [],
  payments: [],
  forms: taxForms,
  estimate: estimate(),
  attachments: [],
  suggested_documents: [],
  ...over,
});

export const filingSummary = (over: Partial<TaxFilingSummary> = {}): TaxFilingSummary => ({
  uuid: FILING_2026,
  tax_year: 2026,
  filing_status: 'married',
  state: 'SC',
  returns: [],
  forms_missing: 2,
  estimate: { federal: 512_300, state: -10_000 },
  ...over,
});

export const filingList = (filings: TaxFilingSummary[], over: Partial<TaxFilingList> = {}): TaxFilingList => ({
  today: '2026-11-17',
  estimate_years: [2026, 2027],
  filings,
  defaults: { filing_status: 'single', person_uuid: alex.uuid, state: 'GA', state_rate_percent: 5.19, filers_65: 0, children: 2 },
  ...over,
});
