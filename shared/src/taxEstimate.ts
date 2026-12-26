import type { RetirementFilingStatus } from './retirementModel.js';
import { FEDERAL_FIXED_AMOUNTS, additionalMedicareTax, bracketTax, marginalRate, seniorDeduction, taxYearParams, taxableIncomeTax } from './retirementTax.js';
import type { TaxEstimate } from './taxFilings.js';

/**
 * The income tax estimate for one year's return, federal and state: what Tax filings shows until
 * the return is filed. Pure, in the year's own whole cents. It shares the retirement plan's tables
 * and brackets (retirementTax.ts) and adds what a return this year or next needs and a plan decades
 * out doesn't: itemizing, credits, withholding, and the check for the underpayment penalty.
 *
 * A planning estimate, not a return. Not modelled ({@link TAX_ESTIMATE_NOT_MODELLED}).
 */

export const TAX_ESTIMATE_NOT_MODELLED =
  'Not estimated: head of household and married filing separately, the alternative minimum tax, self-employment tax, the refundable part of the child credit, ' +
  'the 0% to 20% rates’ exceptions for collectibles and real estate, losses carried over from earlier years, and returns in more than one state or for part of a year.';

/** The first year the app has both the brackets and the rules below for. */
export const TAX_ESTIMATE_FIRST_YEAR = 2026;

/** What changes each year here; retirementTax.ts has the brackets, standard deduction and gains breakpoints. */
interface FederalYearRules {
  year: number;
  /** 26 USC 24: a child under 17. */
  child_credit: number;
  /** 26 USC 164(b)(6): the most state and local tax itemized, and the income it is cut from. */
  salt_cap: number;
  salt_threshold: number;
}

const FEDERAL_YEAR_RULES: readonly FederalYearRules[] = [
  { year: 2026, child_credit: 2_200, salt_cap: 40_400, salt_threshold: 505_000 },
  { year: 2027, child_credit: 2_300, salt_cap: 40_804, salt_threshold: 510_050 },
];

const RULES = {
  salt: { reduction: 0.3, floor: 10_000 },
  child_credit_phase_out: { married: 400_000, single: 200_000, step: 1_000, per_step: 50 },
  /** 26 USC 170: from 2026, gifts under this share of AGI aren't itemized; without itemizing, cash gifts to this much are deducted. */
  charity: { floor: 0.005, non_itemizer: { married: 2_000, single: 1_000 } },
  /** 26 USC 1211(b): the most net loss taken off other income. */
  capital_loss_limit: 3_000,
  /** 26 USC 68: itemized deductions are worth at most 35% in the 37% bracket. */
  top_bracket_cut: 2 / 37,
  /** 26 USC 6654: no penalty when this share was paid in, or under this much is owed. */
  penalty: { this_year: 0.9, last_year: 1, last_year_high: 1.1, high_agi: 150_000, small: 1_000 },
} as const;

/** Flat federal withholding on supplemental pay (a vest, a bonus): 37% on a person's over $1 million a year. */
export const SUPPLEMENTAL_WITHHOLDING = { rate: 0.22, high_rate: 0.37, high_over_cents: 100_000_000 } as const;

/** What an employer holds back from `cents` of supplemental pay, after `before` of it in the year. */
export function supplementalWithholding(cents: number, before = 0): number {
  const high = Math.max(0, before + cents - Math.max(before, SUPPLEMENTAL_WITHHOLDING.high_over_cents));
  return Math.round((cents - high) * SUPPLEMENTAL_WITHHOLDING.rate + high * SUPPLEMENTAL_WITHHOLDING.high_rate);
}

// ---------------------------------------------------------------------------
// States
// ---------------------------------------------------------------------------

/** The states with no tax on wages: nothing to estimate. */
export const STATES_WITHOUT_INCOME_TAX = ['AK', 'FL', 'NV', 'NH', 'SD', 'TN', 'TX', 'WA', 'WY'] as const;

export interface StateRulesInput {
  status: RetirementFilingStatus;
  /** Federal adjusted gross income, less what the state doesn't tax. */
  income: number;
  /** Net long-term gains in it. */
  long_term_gains: number;
}

export interface StateRules {
  /** The rate its employers withhold from a vest or a bonus. */
  supplemental_rate: number;
  /** The last year the figures are published for; a later one uses its. */
  last_year: number;
  notes: string;
  tax(input: StateRulesInput): { deduction: number; taxable: number; tax: number };
}

const dollars = (amount: number): number => amount * 100;

/**
 * South Carolina from tax year 2026 (Act 110, H.4216): 1.99% under $30,000 and 5.21% above, on
 * federal adjusted gross income less its own deduction, which falls to nothing as income grows. Its
 * standard and itemized deductions are no longer the federal ones. It leaves 44% of net long-term
 * gains out (S.C. Code 12-6-1150). SC Department of Revenue, Information Letter 26-20:
 * https://dor.sc.gov/sites/dor/files/policies/IL26-20.pdf
 */
const SOUTH_CAROLINA: StateRules = {
  supplemental_rate: 0.0521,
  last_year: 2026,
  notes:
    'South Carolina starts from federal adjusted gross income, before the federal deduction, and doesn’t allow itemizing. Its dependent exemptions and credits aren’t counted: enter them as state subtractions or credits.',
  tax({ status, income, long_term_gains }) {
    const [full, from, over] = status === 'married' ? [30_000, 80_000, 110_000] : [15_000, 40_000, 55_000];
    const share = Math.min(1, Math.max(0, income - dollars(from)) / dollars(over));
    // A reduction that isn't a multiple of $10 is rounded down to one.
    const reduction = Math.floor((full * share) / 10) * 10;
    const deduction = dollars(full - reduction);
    const taxable = Math.max(0, income - Math.max(0, long_term_gains) * 0.44 - deduction);
    return { deduction, taxable, tax: bracketTax(taxable, [{ from: 0, rate: 0.0199 }, { from: dollars(30_000), rate: 0.0521 }]) };
  },
};

export const STATE_TAX_RULES: Readonly<Record<string, StateRules>> = { SC: SOUTH_CAROLINA };

/** How a state's tax is worked out: by its own rules, none to work out, by a rate the household types, or not at all. */
export const STATE_METHODS = ['rules', 'no_tax', 'rate', 'none'] as const;
export type StateMethod = (typeof STATE_METHODS)[number];

// ---------------------------------------------------------------------------
// The estimate
// ---------------------------------------------------------------------------

/** One job's year on the return, in cents. */
export interface TaxEstimateJob {
  /** Box 1: pay less what is taken before tax. */
  wages: number;
  /** Box 5: what Medicare tax is on. */
  medicare_wages: number;
}

/** Everything the estimate reads, in cents; gains may be below 0. */
export interface TaxEstimateInput {
  year: number;
  status: RetirementFilingStatus;
  filers_65: number;
  children: number;
  state: string | null;
  /** The rate on federal taxable income for a state without rules here, in percent. */
  state_rate_percent: number | null;
  jobs: readonly TaxEstimateJob[];
  other_wages: number;
  interest: number;
  /** All dividends, the qualified ones included. */
  dividends: number;
  qualified_dividends: number;
  short_term_gains: number;
  long_term_gains: number;
  other_income: number;
  adjustments: number;
  mortgage_interest: number;
  property_taxes: number;
  charitable_gifts: number;
  other_itemized: number;
  federal_credits: number;
  state_subtractions: number;
  state_credits: number;
  federal_withheld: number;
  state_withheld: number;
  /** Paid in during the year on top of withholding. */
  federal_payments: number;
  /** Paid by the April deadline, with an extension: toward the tax, but too late for the penalty check. */
  federal_late_payments: number;
  /** Toward this year's state tax, whenever sent. */
  state_payments: number;
  /** Sent to the state during the year, toward any year's tax: what may be deducted. */
  state_paid_in_year: number;
  /** Last year's total tax and adjusted gross income; null when unknown. */
  prior_year_tax: number | null;
  prior_year_agi: number | null;
}

const rulesFor = (year: number): FederalYearRules => {
  const last = FEDERAL_YEAR_RULES[FEDERAL_YEAR_RULES.length - 1] as FederalYearRules;
  return FEDERAL_YEAR_RULES.find((rules) => rules.year === year) ?? (year < last.year ? (FEDERAL_YEAR_RULES[0] as FederalYearRules) : last);
};

/** The last year whose federal figures are published here; a later one is estimated with its. */
export const TAX_ESTIMATE_LAST_PUBLISHED_YEAR = (FEDERAL_YEAR_RULES[FEDERAL_YEAR_RULES.length - 1] as FederalYearRules).year;

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
const percent = (part: number, whole: number): number => (whole <= 0 ? 0 : Math.round((part / whole) * 1000) / 10);

export function stateMethod(state: string | null, ratePercent: number | null): StateMethod {
  if (state === null) return 'none';
  if ((STATES_WITHOUT_INCOME_TAX as readonly string[]).includes(state)) return 'no_tax';
  if (Object.hasOwn(STATE_TAX_RULES, state)) return 'rules';
  return ratePercent === null ? 'none' : 'rate';
}

export function estimateTax(input: TaxEstimateInput): TaxEstimate {
  const { year, status } = input;
  const params = taxYearParams(year, year, 0, status);
  const rules = rulesFor(year);

  // Income. Long-term gains net against short-term ones; a net loss counts to its limit.
  const wages = sum(input.jobs.map((job) => job.wages)) + input.other_wages;
  const allGains = input.short_term_gains + input.long_term_gains;
  const netGains = Math.max(allGains, -dollars(RULES.capital_loss_limit));
  const longTerm = Math.max(0, Math.min(input.long_term_gains, allGains));
  const qualified = Math.min(input.qualified_dividends, input.dividends);
  const totalIncome = wages + input.interest + input.dividends + netGains + input.other_income;
  const agi = Math.max(0, totalIncome - input.adjustments);

  // Deductions: the larger of the two, itemized counted after its own limits.
  const senior = seniorDeduction(agi, input.filers_65, params);
  const cashGifts = Math.min(input.charitable_gifts, dollars(RULES.charity.non_itemizer[status]));
  const standard = params.standard_deduction + params.additional_65 * input.filers_65 + cashGifts;
  const paidToState = input.state_withheld + input.state_paid_in_year + input.property_taxes;
  const cap = Math.max(dollars(RULES.salt.floor), dollars(rules.salt_cap) - RULES.salt.reduction * Math.max(0, agi - dollars(rules.salt_threshold)));
  const stateAndLocal = Math.min(paidToState, cap);
  const itemizedGifts = Math.max(0, input.charitable_gifts - RULES.charity.floor * agi);
  const beforeCut = stateAndLocal + input.mortgage_interest + itemizedGifts + input.other_itemized;
  const topBracket = params.brackets[params.brackets.length - 1]?.from ?? Number.POSITIVE_INFINITY;
  const itemized = beforeCut - RULES.top_bracket_cut * Math.min(beforeCut, Math.max(0, agi - senior - topBracket));
  const kind = itemized > standard ? ('itemized' as const) : ('standard' as const);
  const deduction = Math.max(itemized, standard) + senior;
  const taxable = Math.max(0, agi - deduction);

  // Tax, credits, and the taxes credits don't reduce.
  const preferred = longTerm + qualified;
  const { ordinaryTaxable, ordinaryTax, gainsTax } = taxableIncomeTax(taxable, preferred, params);
  const phaseOut = RULES.child_credit_phase_out;
  const over = Math.max(0, agi - dollars(phaseOut[status]));
  const childCredit = Math.max(0, dollars(rules.child_credit) * input.children - Math.ceil(over / dollars(phaseOut.step)) * dollars(phaseOut.per_step));
  const beforeCredits = Math.round(ordinaryTax) + Math.round(gainsTax);
  const child = Math.min(childCredit, beforeCredits);
  const other = Math.min(input.federal_credits, beforeCredits - child);
  const investmentIncome = Math.max(0, input.interest + input.dividends + netGains);
  const investmentTax = Math.round((FEDERAL_FIXED_AMOUNTS.niit.rate_percent / 100) * Math.min(investmentIncome, Math.max(0, agi - params.niit_threshold)));
  const medicare = additionalMedicareTax(sum(input.jobs.map((job) => job.medicare_wages)) + input.other_wages, params);
  const total = beforeCredits - child - other + investmentTax + medicare;

  // An employer holds the additional Medicare tax back over $200,000 of its own pay, whoever files how.
  const medicareWithheld = sum(input.jobs.map((job) => additionalMedicareTax(job.medicare_wages, { additional_medicare_threshold: dollars(200_000) })));
  const paid = input.federal_withheld + medicareWithheld + input.federal_payments + input.federal_late_payments;

  return {
    wages,
    net_gains: netGains,
    total_income: totalIncome,
    agi: Math.round(agi),
    deduction: {
      kind,
      standard: Math.round(standard + senior),
      itemized: Math.round(itemized + senior),
      state_and_local: Math.round(stateAndLocal),
      state_and_local_paid: paidToState,
      charity: Math.round(kind === 'itemized' ? itemizedGifts : cashGifts),
      amount: Math.round(deduction),
    },
    taxable_income: Math.round(taxable),
    income_tax: Math.round(ordinaryTax),
    gains_tax: Math.round(gainsTax),
    child_credit: child,
    other_credits: other,
    investment_tax: investmentTax,
    additional_medicare_tax: medicare,
    total_tax: total,
    paid,
    refund: paid - total,
    marginal_rate_percent: taxable > 0 ? Math.round(marginalRate(ordinaryTaxable, params.brackets) * 1000) / 10 : 0,
    effective_rate_percent: percent(total, totalIncome),
    underpayment: underpaymentOf(total, input.federal_withheld + medicareWithheld, input),
    state: stateEstimate(input, agi, longTerm, taxable),
  };
}

/**
 * Whether what was paid in during the year avoids the underpayment penalty: 90% of this year's tax, all
 * of last year's (110% over $150,000), or under $1,000 left after what was `withheld` alone (26 U.S.C. 6654).
 */
function underpaymentOf(total: number, withheld: number, input: TaxEstimateInput): TaxEstimate['underpayment'] {
  const p = RULES.penalty;
  const paid = withheld + input.federal_payments;
  const thisYear = Math.round(total * p.this_year);
  if (total - withheld < dollars(p.small)) return { status: 'safe', needed: null, paid };
  if (input.prior_year_tax === null) return { status: paid >= thisYear ? 'safe' : 'unknown', needed: thisYear, paid };
  // With last year's income unknown, the higher bar.
  const high = input.prior_year_agi === null || input.prior_year_agi > dollars(p.high_agi);
  const needed = Math.min(thisYear, Math.round(input.prior_year_tax * (high ? p.last_year_high : p.last_year)));
  return { status: paid >= needed ? 'safe' : 'short', needed, paid };
}

function stateEstimate(input: TaxEstimateInput, agi: number, longTerm: number, federalTaxable: number): TaxEstimate['state'] {
  const method = stateMethod(input.state, input.state_rate_percent);
  const paid = input.state_withheld + input.state_payments;
  let deduction = 0;
  let taxable = 0;
  let tax = 0;
  if (method === 'rules' && input.state !== null) {
    const rules = STATE_TAX_RULES[input.state] as StateRules;
    ({ deduction, taxable, tax } = rules.tax({ status: input.status, income: Math.max(0, agi - input.state_subtractions), long_term_gains: longTerm }));
  } else if (method === 'rate') {
    taxable = Math.max(0, federalTaxable - input.state_subtractions);
    tax = (taxable * (input.state_rate_percent ?? 0)) / 100;
  }
  const total = Math.max(0, Math.round(tax) - input.state_credits);
  return { code: input.state, method, deduction: Math.round(deduction), taxable_income: Math.round(taxable), total_tax: total, paid, refund: method === 'none' ? 0 : paid - total };
}
