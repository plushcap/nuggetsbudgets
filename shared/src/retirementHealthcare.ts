/**
 * Healthcare from retirement on: the cover a plan buys each adult once work ends, as spending
 * lines of its own (retirementEngine.ts adds them; the Spending tab shows them, per person, with
 * the amounts and a way to leave a person out).
 *
 * - **Before 65**, from the month the person's employer cover ends (their own retirement; a
 *   person who doesn't work, the household's; already retired, the plan's start) to the month
 *   they turn 65: a Marketplace (ACA) premium. The default is the national average benchmark
 *   (second-lowest-cost silver) premium for a 40-year-old in 2026, $625 a month (KFF), scaled to
 *   the person's age by the federal default age curve (CMS: 1.278 at 40, 3.000 at 64 and over, a
 *   factor a year of age). It is the full premium: no premium tax credit is modelled (the enhanced
 *   credits ended with 2025; the plan doesn't work out income for the regular ones).
 * - **From 65**, for life: Medicare. The default is Part B's standard premium for 2026, $202.90
 *   (CMS), Part D's base beneficiary premium for 2026, $38.99 (CMS), and the average Medigap Plan G
 *   premium, $194 (KFF, 2025): $435.89 a month. IRMAA surcharges aren't modelled.
 *
 * - **A child or dependent in the plan**, from the month the household's employer cover ends (the
 *   last working adult's retirement; the plan's start when no adult works) to the month before
 *   their cover-until age (26 unless set: the age the ACA lets a child stay on a parent's plan to):
 *   a Marketplace premium at their age, by the same curve (its child factors under 21). While an
 *   adult still works, the family is on the employer's plan and the child costs the plan nothing.
 *   A child never gets Medicare from the plan.
 *
 * All follow the plan's healthcare inflation. Either amount can be set per person in its place,
 * and a person left out (covered by a retiree plan, say, already in the budget) has neither.
 */

/** The 2026 national average benchmark silver premium for a 40-year-old, a month, in cents (KFF). */
export const ACA_BENCHMARK_AGE_40_CENTS = 62_500;

/**
 * The federal default standard age curve (CMS, from plan year 2018): a premium at an age is the
 * age-40 premium × (its factor ÷ 1.278). Under 21 the child factors: 0.765 for 0 to 14, then
 * 0.833 at 15 rising to 0.970 at 20; from 21 a factor a year of age; 64 and over is 3.000.
 */
const CHILD_CURVE: readonly number[] = [0.833, 0.859, 0.885, 0.913, 0.941, 0.97]; // 15–20
const CHILD_FACTOR_TO_14 = 0.765;

const AGE_CURVE: readonly number[] = [
  1.0, 1.0, 1.0, 1.0, 1.004, 1.024, 1.048, 1.087, 1.119, 1.135, // 21–30
  1.159, 1.183, 1.198, 1.214, 1.222, 1.23, 1.238, 1.246, 1.262, 1.278, // 31–40
  1.302, 1.325, 1.357, 1.397, 1.444, 1.5, 1.563, 1.635, 1.706, 1.786, // 41–50
  1.865, 1.952, 2.04, 2.135, 2.23, 2.333, 2.437, 2.548, 2.603, 2.714, // 51–60
  2.81, 2.873, 2.952, 3.0, // 61–64
];

/** The age curve's factor at an age in years: the child factors under 21. */
export function acaAgeFactor(ageYears: number): number {
  const age = Math.floor(ageYears);
  if (age < 15) return CHILD_FACTOR_TO_14;
  if (age < 21) return CHILD_CURVE[age - 15] ?? 1;
  return AGE_CURVE[Math.min(64, age) - 21] ?? 3;
}

/** The default Marketplace premium a month at an age, in cents (today's dollars). */
export function defaultPre65MonthlyCents(ageYears: number): number {
  return Math.round((ACA_BENCHMARK_AGE_40_CENTS * acaAgeFactor(ageYears)) / 1.278);
}

/** Medicare's parts a month in 2026, in cents: Part B's standard premium, Part D's base premium, and the average Medigap Plan G premium. */
export const MEDICARE_PART_B_2026_CENTS = 20_290;
export const MEDICARE_PART_D_BASE_2026_CENTS = 3_899;
export const MEDIGAP_PLAN_G_AVERAGE_CENTS = 19_400;

/** The default Medicare cost a month from 65, in cents: the three together. */
export const DEFAULT_MEDICARE_MONTHLY_CENTS = MEDICARE_PART_B_2026_CENTS + MEDICARE_PART_D_BASE_2026_CENTS + MEDIGAP_PLAN_G_AVERAGE_CENTS;

/**
 * The share of the default Medicare figure an HSA may pay tax-free: Parts B and D's premiums are a
 * qualified medical expense from 65, a Medigap plan's isn't, nor a Marketplace premium before 65
 * (IRS Publication 969). Applied to a person's own Medicare figure too, as the plan can't split it.
 */
export const HSA_QUALIFIED_MEDICARE_SHARE = (MEDICARE_PART_B_2026_CENTS + MEDICARE_PART_D_BASE_2026_CENTS) / DEFAULT_MEDICARE_MONTHLY_CENTS;

/** Medicare starts at 65: the month a person turns 65 (in months of age). */
export const MEDICARE_AGE_MONTHS = 65 * 12;

/** The relationships whose cover the plan buys as a child's: to their cover-until age, while no adult works. */
export const CHILD_HEALTHCARE_RELATIONSHIPS: ReadonlySet<string> = new Set(['child', 'dependent']);

/** The age a child's cover runs to when the plan sets none: 26, the age the ACA lets a child stay on a parent's plan to. */
export const DEFAULT_CHILD_COVER_UNTIL_AGE = 26;

/** The most and least a plan may set it to, in years. */
export const CHILD_COVER_UNTIL_AGE_MIN = 0;
export const CHILD_COVER_UNTIL_AGE_MAX = 30;

/** The figures' date and their sources, as the page and the projection route cite them. */
export const RETIREMENT_HEALTHCARE_AS_OF = '2026-11-17';
export const RETIREMENT_HEALTHCARE_SOURCES = [
  {
    label: 'KFF, Peterson-KFF Health System Tracker: average benchmark premium, 2026',
    url: 'https://www.healthsystemtracker.org/brief/higher-premium-payments-or-higher-deductibles-the-tradeoffs-aca-enrollees-face/',
    note: 'The average monthly premium of a benchmark silver plan for a 40-year-old: $625 in 2026, before any premium tax credit.',
  },
  {
    label: 'CMS, the federal default standard age curve',
    url: 'https://www.cms.gov/cciio/programs-and-initiatives/health-insurance-market-reforms/downloads/statespecagecrv053117.pdf',
    note: 'Premium factors by age: 1.000 at 21, 1.278 at 40, 3.000 at 64 and over. A few states use their own curve.',
  },
  {
    label: 'CMS, 2026 Medicare Parts A & B premiums and deductibles',
    url: 'https://www.cms.gov/newsroom/fact-sheets/2026-medicare-parts-b-premiums-deductibles',
    note: 'The standard Part B premium: $202.90 a month in 2026. Higher incomes pay more (IRMAA), not modelled.',
  },
  {
    label: 'CMS, 2026 Medicare Part D bid information',
    url: 'https://www.cms.gov/newsroom/fact-sheets/2026-medicare-part-d-bid-information-and-part-d-premium-stabilization-demonstration-parameters',
    note: 'The Part D base beneficiary premium: $38.99 a month in 2026. Plans’ own premiums vary around it.',
  },
  {
    label: 'KFF, Key facts about Medigap enrollment and premiums',
    url: 'https://www.kff.org/medicare/key-facts-about-medigap-enrollment-and-premiums-for-medicare-beneficiaries/',
    note: 'The average Plan G premium among current policyholders: $194 a month in 2025. It varies by state, age and insurer.',
  },
] as const;
