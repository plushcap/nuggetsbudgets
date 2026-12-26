import type { RetirementFilingStatus } from './retirementModel.js';

/**
 * The federal income tax the retirement engine charges in `federal` tax mode (the default; `flat`
 * keeps the flat effective rates). Pure, and in today's dollars like the engine: a year's figures
 * are its brackets and thresholds made real at the plan's inflation, then the tax is worked out on
 * the year's income.
 *
 * **What is taxed, a return a year** (a married couple's joint return while both live, else single;
 * an unmarried couple is two single returns, the household's income split evenly between them):
 * - Ordinary income: wages less the pre-tax (traditional and HSA) contributions, taxable pensions and
 *   annuities and other taxable income flows, traditional (and pension-account) withdrawals, required
 *   minimum distributions included.
 * - Social Security: the taxable part by 26 USC 86, from provisional income (the other income plus
 *   half the benefits) over the base and adjusted base amounts: up to 50%, then up to 85%.
 * - Long-term gains: the gains share of a taxable account's withdrawals (the account's own unrealized
 *   gain from its lots when it has them, else the plan's `taxable_gains_share_percent`), stacked on
 *   top of ordinary income at 0, 15 and 20%.
 * - Deductions: the standard deduction, the additional amount for each filer 65 or older by the
 *   year's end, and, in tax years 2025 to 2028, the senior deduction ($6,000 for each filer 65 or
 *   older, less 6% of modified AGI over $75,000, $150,000 joint, for each).
 * - The net investment income tax: 3.8% of the lesser of the gains and modified AGI over $200,000
 *   ($250,000 joint).
 * - Payroll tax on wages: Social Security 6.2% to the wage base a person, Medicare 1.45%, and the
 *   additional 0.9% over $200,000 ($250,000 joint).
 * - State: the plan's `state_tax_percent`, flat, on federal taxable income.
 * Roth, HSA and 529 withdrawals and cash are untaxed (qualified withdrawals); the interest on cash and
 * a taxable account's dividends aren't taxed as they are earned, only the gains when withdrawn.
 *
 * **Indexed and fixed:** the brackets, the standard deduction, the additional amount, the gains
 * breakpoints and the wage base are indexed for inflation, so they hold constant in real terms after
 * the last published year. The Social Security thresholds, the net investment income tax's and the
 * additional Medicare tax's thresholds and the senior deduction are fixed in nominal dollars, so they
 * shrink in real terms by the plan's inflation each year.
 *
 * Not modelled: Medicare's IRMAA surcharges, ACA premium credits, the AMT, itemized deductions, state
 * specifics (a state's own brackets, its exemption of Social Security or pensions), qualified
 * charitable distributions, Roth conversions, credits, the early-withdrawal penalty.
 */

export const RETIREMENT_TAX_MODES = ['federal', 'flat'] as const;
export type RetirementTaxMode = (typeof RETIREMENT_TAX_MODES)[number];

/** One tax year's published, inflation-indexed figures, in nominal dollars. */
export interface FederalTaxTable {
  year: number;
  /** Each bracket's lower bound in dollars and its rate in percent, lowest first. */
  brackets: Record<RetirementFilingStatus, readonly (readonly [number, number])[]>;
  standard_deduction: Record<RetirementFilingStatus, number>;
  /** For each filer 65 or older: the married amount for a joint return, the unmarried for a single one. */
  additional_65: Record<RetirementFilingStatus, number>;
  /** The top of the 0% and of the 15% long-term gains rates, in taxable income. */
  capital_gains: Record<RetirementFilingStatus, { zero_max: number; fifteen_max: number }>;
  source: { label: string; url: string };
}

export const FEDERAL_TAX_TABLES: readonly FederalTaxTable[] = [
  {
    year: 2026,
    brackets: {
      married: [[0, 10], [24_800, 12], [100_800, 22], [211_400, 24], [403_550, 32], [512_450, 35], [768_700, 37]],
      single: [[0, 10], [12_400, 12], [50_400, 22], [105_700, 24], [201_775, 32], [256_225, 35], [640_600, 37]],
    },
    standard_deduction: { married: 32_200, single: 16_100 },
    additional_65: { married: 1_650, single: 2_050 },
    capital_gains: { married: { zero_max: 98_900, fifteen_max: 613_700 }, single: { zero_max: 49_450, fifteen_max: 545_500 } },
    source: { label: 'IRS Rev. Proc. 2025-32 (tax year 2026)', url: 'https://www.irs.gov/pub/irs-drop/rp-25-32.pdf' },
  },
  {
    year: 2027,
    brackets: {
      married: [[0, 10], [25_600, 12], [104_050, 22], [218_250, 24], [416_650, 32], [529_100, 35], [793_650, 37]],
      single: [[0, 10], [12_800, 12], [52_025, 22], [109_125, 24], [208_325, 32], [264_550, 35], [661_375, 37]],
    },
    standard_deduction: { married: 33_200, single: 16_600 },
    additional_65: { married: 1_700, single: 2_100 },
    capital_gains: { married: { zero_max: 102_100, fifteen_max: 633_600 }, single: { zero_max: 51_050, fifteen_max: 563_200 } },
    source: { label: 'IRS Rev. Proc. 2026-35 (tax year 2027)', url: 'https://www.irs.gov/pub/irs-drop/rp-26-35.pdf' },
  },
];

/** The figures fixed in nominal dollars by statute, which inflation erodes. */
export const FEDERAL_FIXED_AMOUNTS = {
  /** 26 USC 86: the base and adjusted base amounts of provisional income. */
  social_security: { married: [32_000, 44_000], single: [25_000, 34_000] } as Record<RetirementFilingStatus, readonly [number, number]>,
  /** 26 USC 1411. */
  niit: { rate_percent: 3.8, threshold: { married: 250_000, single: 200_000 } as Record<RetirementFilingStatus, number> },
  /** 26 USC 151(d)(5)(C), P.L. 119-21: tax years 2025 to 2028. */
  senior_deduction: { amount: 6_000, first_year: 2025, last_year: 2028, phase_out_percent: 6, threshold: { married: 150_000, single: 75_000 } as Record<RetirementFilingStatus, number> },
  /** 26 USC 3101(b)(2). */
  additional_medicare: { rate_percent: 0.9, threshold: { married: 250_000, single: 200_000 } as Record<RetirementFilingStatus, number> },
};

/**
 * Payroll tax: the employee's share. The wage base (the contribution and benefit base) by year: 2026's
 * $184,500 and 2027's $192,300 (SSA, Federal Register 2026-21796); indexed to wages, a year after the
 * last is held to prices here (the latest's, in real terms), a year before the first has the first's.
 */
export const PAYROLL_TAX = { social_security_percent: 6.2, medicare_percent: 1.45, wage_base: 192_300, wage_base_year: 2027, wage_bases: { 2026: 184_500, 2027: 192_300 } as Readonly<Record<number, number>> };
const FIRST_WAGE_BASE_YEAR = 2026;

export const RETIREMENT_TAX_AS_OF = '2026-10-31';

export const RETIREMENT_TAX_SOURCES: readonly { label: string; url: string; note: string }[] = [
  { label: 'IRS Rev. Proc. 2025-32', url: 'https://www.irs.gov/pub/irs-drop/rp-25-32.pdf', note: 'Tax year 2026: brackets, standard deduction, the additional amount for 65 and older, the capital gains breakpoints.' },
  { label: 'IRS Rev. Proc. 2026-35', url: 'https://www.irs.gov/pub/irs-drop/rp-26-35.pdf', note: 'Tax year 2027: the same figures. Later years hold the 2027 figures in real terms.' },
  { label: 'IRS Publication 915', url: 'https://www.irs.gov/publications/p915', note: 'Social Security benefits: the taxable part from provisional income (26 USC 86), with thresholds fixed in law.' },
  { label: 'IRS: One, Big, Beautiful Bill provisions', url: 'https://www.irs.gov/newsroom/one-big-beautiful-bill-provisions', note: 'The senior deduction of $6,000 for 2025 to 2028, phased out at 6% over $75,000 ($150,000 joint).' },
  { label: 'IRS Publication 590-B, Appendix B, Table III', url: 'https://www.irs.gov/publications/p590b', note: 'The Uniform Lifetime Table for required minimum distributions; the start at 73 or 75 (SECURE 2.0).' },
  { label: 'SSA: contribution and benefit base', url: 'https://www.ssa.gov/OACT/cola/cbb.html', note: 'The taxable maximum for payroll tax: $184,500 in 2026, $192,300 in 2027 (Federal Register 2026-21796).' },
];

/** What the tax engine leaves out, as the Assumptions tab and the route say it. */
export const RETIREMENT_TAX_NOT_MODELLED =
  'Not modelled: Medicare’s IRMAA surcharges, ACA premium credits, the alternative minimum tax, itemized deductions, a state’s own rules (its brackets, its exemptions of Social Security or pensions), ' +
  'qualified charitable distributions, Roth conversions and bracket filling, tax credits, and the tax on cash interest and on a taxable account’s dividends as they are earned. ' +
  'The early-withdrawal tax is modelled (10% on traditional money before 59½, with the rule of 55 for a workplace plan and a 457(b) exempt; 20% on an HSA’s non-medical money before 65), but not 72(t) equal payments, ' +
  'Roth conversion ladders, the 10% on an annuity’s or a mixed plan’s after-tax earnings, or Roth earnings: a Roth withdrawal is taken as its contributions first, free of tax and the 10%, with no limit kept on them.';

// ---------------------------------------------------------------------------
// Required minimum distributions

/** IRS Pub 590-B, Appendix B, Table III (Uniform Lifetime): the distribution period at each age from 72; 120 and over is 2.0. */
export const UNIFORM_LIFETIME_TABLE: readonly number[] = [
  27.4, 26.5, 25.5, 24.6, 23.7, 22.9, 22.0, 21.1, 20.2, 19.4, // 72–81
  18.5, 17.7, 16.8, 16.0, 15.2, 14.4, 13.7, 12.9, 12.2, 11.5, // 82–91
  10.8, 10.1, 9.5, 8.9, 8.4, 7.8, 7.3, 6.8, 6.4, 6.0, // 92–101
  5.6, 5.2, 4.9, 4.6, 4.3, 4.1, 3.9, 3.7, 3.5, 3.4, // 102–111
  3.3, 3.1, 3.0, 2.9, 2.8, 2.7, 2.5, 2.3, 2.0, // 112–120
];
export const UNIFORM_LIFETIME_FIRST_AGE = 72;

/** The age required distributions start at (26 USC 401(a)(9)(C), SECURE 2.0): 73 for a birth in 1951–1959, 75 from 1960, 72 before. */
export function rmdStartAge(birthYear: number): number {
  if (birthYear >= 1960) return 75;
  if (birthYear >= 1951) return 73;
  return 72;
}

/** The Uniform Lifetime distribution period at an age (the age reached in the year), or null below the table. */
export function uniformLifetimeDivisor(age: number): number | null {
  if (age < UNIFORM_LIFETIME_FIRST_AGE) return null;
  return UNIFORM_LIFETIME_TABLE[Math.min(age - UNIFORM_LIFETIME_FIRST_AGE, UNIFORM_LIFETIME_TABLE.length - 1)] ?? 2;
}

/** A year's required distribution in cents: the prior year-end balance ÷ the divisor at the owner's age, from the start age; else 0. */
export function requiredDistributionCents(priorBalanceCents: number, age: number, birthYear: number): number {
  if (priorBalanceCents <= 0 || age < rmdStartAge(birthYear)) return 0;
  const divisor = uniformLifetimeDivisor(age);
  return divisor === null ? 0 : Math.round(priorBalanceCents / divisor);
}

// ---------------------------------------------------------------------------
// A year's figures in today's dollars

/** One return's figures for a year, in today's cents. */
export interface TaxYearParams {
  status: RetirementFilingStatus;
  /** Lower bounds in cents and rates as fractions. */
  brackets: { from: number; rate: number }[];
  standard_deduction: number;
  additional_65: number;
  zero_max: number;
  fifteen_max: number;
  ss_base: number;
  ss_adjusted_base: number;
  niit_threshold: number;
  /** Null outside 2025–2028. */
  senior: { amount: number; threshold: number } | null;
  additional_medicare_threshold: number;
  wage_base: number;
  /** The table used, by year. */
  table_year: number;
}

const FIRST_TABLE = FEDERAL_TAX_TABLES[0] as FederalTaxTable;
const LAST_TABLE = FEDERAL_TAX_TABLES[FEDERAL_TAX_TABLES.length - 1] as FederalTaxTable;

/** The published table a year uses: its own, else the nearest (the last after it, held in real terms). */
export function federalTaxTableFor(year: number): FederalTaxTable {
  return FEDERAL_TAX_TABLES.find((t) => t.year === year) ?? (year < FIRST_TABLE.year ? FIRST_TABLE : LAST_TABLE);
}

/**
 * A year's figures in the start year's dollars: an indexed figure from its table year, a fixed one
 * from the year itself, each brought to the start year at `inflationPercent`.
 */
export function taxYearParams(year: number, startYear: number, inflationPercent: number, status: RetirementFilingStatus): TaxYearParams {
  const g = 1 + inflationPercent / 100;
  const table = federalTaxTableFor(year);
  const indexed = g ** (startYear - table.year) * 100;
  const fixed = g ** (startYear - year) * 100;
  const wageBaseYear = Math.min(PAYROLL_TAX.wage_base_year, Math.max(FIRST_WAGE_BASE_YEAR, year));
  const wages = g ** (startYear - wageBaseYear) * 100;
  const f = FEDERAL_FIXED_AMOUNTS;
  const [ssBase, ssAdjusted] = f.social_security[status];
  const senior = year >= f.senior_deduction.first_year && year <= f.senior_deduction.last_year;
  return {
    status,
    brackets: table.brackets[status].map(([from, rate]) => ({ from: from * indexed, rate: rate / 100 })),
    standard_deduction: table.standard_deduction[status] * indexed,
    additional_65: table.additional_65[status] * indexed,
    zero_max: table.capital_gains[status].zero_max * indexed,
    fifteen_max: table.capital_gains[status].fifteen_max * indexed,
    ss_base: ssBase * fixed,
    ss_adjusted_base: ssAdjusted * fixed,
    niit_threshold: f.niit.threshold[status] * fixed,
    senior: senior ? { amount: f.senior_deduction.amount * fixed, threshold: f.senior_deduction.threshold[status] * fixed } : null,
    additional_medicare_threshold: f.additional_medicare.threshold[status] * fixed,
    wage_base: (PAYROLL_TAX.wage_bases[wageBaseYear] ?? PAYROLL_TAX.wage_base) * wages,
    table_year: table.year,
  };
}

// ---------------------------------------------------------------------------
// One return's tax

/** The deduction of 2025 to 2028 for the return's filers 65 or older, each one's less its phase-out; 0 in other years. */
export const seniorDeduction = (agi: number, filers65: number, params: Pick<TaxYearParams, 'senior'>): number =>
  params.senior ? filers65 * Math.max(0, params.senior.amount - (FEDERAL_FIXED_AMOUNTS.senior_deduction.phase_out_percent / 100) * Math.max(0, agi - params.senior.threshold)) : 0;

/** One return's income for a year, in cents. */
export interface ReturnIncome {
  /** Ordinary income: wages less pre-tax contributions, taxable pensions and other income, traditional withdrawals. */
  ordinary: number;
  /** Social Security benefits, the whole of them. */
  social_security: number;
  /** Long-term capital gains. */
  gains: number;
  /** Filers on the return who are 65 or older by the year's end. */
  filers_65: number;
}

export interface ReturnTax {
  federal_ordinary: number;
  capital_gains: number;
  niit: number;
  state: number;
  taxable_social_security: number;
  agi: number;
  deduction: number;
  taxable_income: number;
  /** The rate on the next dollar of ordinary income, in percent (0 under the deduction). */
  marginal_rate_percent: number;
  /** Federal and state: everything above but payroll. */
  total: number;
}

/** The tax on ordinary taxable income by the brackets. */
export function bracketTax(taxable: number, brackets: readonly { from: number; rate: number }[]): number {
  let tax = 0;
  for (let i = 0; i < brackets.length; i += 1) {
    const bracket = brackets[i] as { from: number; rate: number };
    if (taxable <= bracket.from) break;
    const top = brackets[i + 1]?.from ?? Number.POSITIVE_INFINITY;
    tax += (Math.min(taxable, top) - bracket.from) * bracket.rate;
  }
  return tax;
}

/** The rate of the bracket the next dollar of `taxable` falls in. */
export function marginalRate(taxable: number, brackets: readonly { from: number; rate: number }[]): number {
  let rate = 0;
  for (const bracket of brackets) if (taxable >= bracket.from) rate = bracket.rate;
  return rate;
}

/**
 * The tax on a return's taxable income, of which `gains` are long-term gains (and qualified
 * dividends) stacked on top of ordinary income: 0% to the zero breakpoint, 15% to the next, 20% beyond.
 */
export function taxableIncomeTax(taxable: number, gains: number, params: Pick<TaxYearParams, 'brackets' | 'zero_max' | 'fifteen_max'>): { ordinaryTaxable: number; ordinaryTax: number; gainsTax: number } {
  const ordinaryTaxable = Math.max(0, taxable - gains);
  const gainsTaxable = taxable - ordinaryTaxable;
  const atZero = Math.max(0, Math.min(taxable, params.zero_max) - ordinaryTaxable);
  const atFifteen = Math.max(0, Math.min(taxable, params.fifteen_max) - Math.max(ordinaryTaxable, params.zero_max));
  const atTwenty = Math.max(0, gainsTaxable - atZero - atFifteen);
  return { ordinaryTaxable, ordinaryTax: bracketTax(ordinaryTaxable, params.brackets), gainsTax: atFifteen * 0.15 + atTwenty * 0.2 };
}

/** 26 USC 86: the taxable part of the benefits, from the other income (AGI before the benefits). */
export function taxableSocialSecurity(benefits: number, otherIncome: number, base: number, adjustedBase: number): number {
  if (benefits <= 0) return 0;
  const provisional = otherIncome + benefits / 2;
  if (provisional <= base) return 0;
  if (provisional <= adjustedBase) return Math.min(benefits / 2, (provisional - base) / 2);
  return Math.min(0.85 * benefits, 0.85 * (provisional - adjustedBase) + Math.min(benefits / 2, (adjustedBase - base) / 2));
}

/** One return's federal (and flat state) income tax for a year, in cents, rounded. */
export function returnTax(income: ReturnIncome, params: TaxYearParams, statePercent: number): ReturnTax {
  const ordinary = Math.max(0, income.ordinary);
  const gains = Math.max(0, income.gains);
  const taxableSs = taxableSocialSecurity(income.social_security, ordinary + gains, params.ss_base, params.ss_adjusted_base);
  const agi = ordinary + gains + taxableSs;
  const deduction = params.standard_deduction + params.additional_65 * income.filers_65 + seniorDeduction(agi, income.filers_65, params);
  const taxable = Math.max(0, agi - deduction);
  const { ordinaryTaxable, ordinaryTax, gainsTax } = taxableIncomeTax(taxable, gains, params);
  const niit = (FEDERAL_FIXED_AMOUNTS.niit.rate_percent / 100) * Math.min(gains, Math.max(0, agi - params.niit_threshold));
  const state = (Math.max(0, statePercent) / 100) * taxable;
  const out = {
    federal_ordinary: Math.round(ordinaryTax),
    capital_gains: Math.round(gainsTax),
    niit: Math.round(niit),
    state: Math.round(state),
    taxable_social_security: Math.round(taxableSs),
    agi: Math.round(agi),
    deduction: Math.round(deduction),
    taxable_income: Math.round(taxable),
    marginal_rate_percent: taxable > 0 ? Math.round(marginalRate(ordinaryTaxable, params.brackets) * 1000) / 10 : 0,
    total: 0,
  };
  out.total = out.federal_ordinary + out.capital_gains + out.niit + out.state;
  return out;
}

/** A person's payroll tax on their wages: Social Security to the wage base, Medicare on all of it. */
export function payrollTax(wages: number, params: Pick<TaxYearParams, 'wage_base'>): number {
  if (wages <= 0) return 0;
  return Math.round(Math.min(wages, params.wage_base) * (PAYROLL_TAX.social_security_percent / 100) + wages * (PAYROLL_TAX.medicare_percent / 100));
}

/** The additional Medicare tax on a return's wages over its threshold. */
export function additionalMedicareTax(wages: number, params: Pick<TaxYearParams, 'additional_medicare_threshold'>): number {
  return Math.round(Math.max(0, wages - params.additional_medicare_threshold) * (FEDERAL_FIXED_AMOUNTS.additional_medicare.rate_percent / 100));
}
