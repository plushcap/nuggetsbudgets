import { LATEST_SSA_FIGURES, SSA_AVERAGE_WAGE_INDEX, SSA_COLA_TENTHS, type SsaFigures } from './socialSecurityEarnings.js';

/**
 * Social Security's rules for a family and for work while claiming: the family maximum, children's
 * benefits and the retirement earnings test, with the figures they read. The plan's per-person
 * benefits (retirementSocialSecurity.ts) apply them.
 *
 * Sources:
 * - The family maximum (42 USC 403(a); 20 CFR 404.403): 150% of the PIA up to the first bend point,
 *   272% to the second, 134% to the third and 175% above it, rounded down to a dime; the bend points
 *   of the year the worker turns 62 (or dies before 62) are 230, 332 and 433 dollars times
 *   AWI(that year − 2) ÷ AWI(1977), each rounded to a dollar ($1,712 / $2,471 / $3,223 for 2027).
 *   "Cost-of-Living Increase and Other Determinations for 2027", Federal Register document
 *   2026-21796, section "Maximum Benefits Payable to a Family"; SSA's "Formula for Family Maximum
 *   Benefit", https://www.ssa.gov/oact/cola/familymax.html.
 * - Children's benefits (42 USC 402(d); SSA Publication 05-10085, "Benefits for Children"): an
 *   unmarried child under 18, or 18 while a full-time elementary or secondary school student (to 19),
 *   gets 50% of the parent's PIA while the parent receives retirement benefits, 75% after the
 *   parent's death, within the family maximum; no age reduction.
 * - The retirement earnings test (42 USC 403(b), (f); SSA, "How Work Affects Your Benefits",
 *   Publication 05-10069, https://www.ssa.gov/pubs/EN-05-10069.pdf): before the year of full
 *   retirement age, $1 withheld for every $2 earned over the lower annual exempt amount; in that
 *   year, $1 for every $3 over the higher amount, counting only earnings in the months before full
 *   retirement age. The 2026 and 2027 amounts are from the 2027 notice above, section "Retirement
 *   Earnings Test Exempt Amounts": $24,480 and $65,160 for 2026 (12 × $2,040 and 12 × $5,430), and
 *   $25,560 and $67,920 for 2027 (12 × $2,130 and 12 × $5,660). At full retirement age the benefit is
 *   recomputed for the months withheld (the adjustment of the reduction factor, 42 USC 402(q)(7)).
 */

/** The family maximum's 1979 bend points, in dollars (42 USC 403(a)(1)). */
const FAMILY_MAXIMUM_1979_BEND_POINTS = [230, 332, 433] as const;

/** The family maximum's bend points for a worker who turns 62 (or dies before 62) in `year`, in dollars. */
export function familyMaximumBendPoints(year: number, figures: SsaFigures = LATEST_SSA_FIGURES): [number, number, number] {
  const awi1977 = SSA_AVERAGE_WAGE_INDEX[1977] ?? 1;
  const base = SSA_AVERAGE_WAGE_INDEX[Math.min(year, figures.bend_point_year) - 2] ?? awi1977;
  const [a, b, c] = FAMILY_MAXIMUM_1979_BEND_POINTS.map((point) => Math.round((point * base) / awi1977));
  return [a ?? 0, b ?? 0, c ?? 0];
}

/** Cents rounded down to a dime. */
const toDimeDown = (cents: number): number => Math.floor(cents / 10) * 10;

/**
 * The family maximum a month, in cents, for a worker whose PIA (with the COLAs to `figures.cola_year`)
 * is `piaCents` and who turns 62 (or died before 62) in `eligibilityYear`. The formula is applied to
 * the PIA of the eligibility year, the COLAs since taken back out, and the COLAs then applied to the
 * maximum as to the PIA, each rounded down to a dime (the statute computes it in the eligibility year
 * and raises it with each COLA). Exact for a PIA computed so; within a few dimes of a figure typed.
 */
export function familyMaximumCents(piaCents: number, eligibilityYear: number, figures: SsaFigures = LATEST_SSA_FIGURES): number {
  const pia = Math.max(0, piaCents);
  if (pia === 0) return 0;
  let factor = 1;
  const colaYears: number[] = [];
  for (let year = eligibilityYear; year <= figures.cola_year; year += 1) {
    colaYears.push(year);
    factor *= (1000 + (SSA_COLA_TENTHS[year] ?? 0)) / 1000;
  }
  const atEligibility = pia / factor;
  const [b1, b2, b3] = familyMaximumBendPoints(eligibilityYear, figures).map((d) => d * 100) as [number, number, number];
  const portion = (from: number, to: number): number => Math.max(0, Math.min(atEligibility, to) - from);
  let max = toDimeDown(1.5 * portion(0, b1) + 2.72 * portion(b1, b2) + 1.34 * portion(b2, b3) + 1.75 * portion(b3, Number.POSITIVE_INFINITY));
  for (const year of colaYears) max = toDimeDown((max * (1000 + (SSA_COLA_TENTHS[year] ?? 0))) / 1000);
  // Never below the PIA itself (the worker's own benefit is never cut by it).
  return Math.max(max, toDimeDown(pia));
}

/** A child's share of a parent's PIA: 50% while the parent receives retirement benefits, 75% after the parent's death. */
export const CHILD_BENEFIT_SHARE = { worker: 0.5, survivor: 0.75 } as const;

/** The age a child's benefit ends at, in years: 18, or 19 while still in high school (a full-time elementary or secondary student). */
export const CHILD_BENEFIT_END_AGE = { default: 18, in_high_school: 19 } as const;

/** The earnings test's annual exempt amounts by year, in cents: `lower` before the year of full retirement age, `higher` in it. */
export const SS_EARNINGS_TEST_EXEMPT: Readonly<Record<number, { lower_cents: number; higher_cents: number }>> = {
  2026: { lower_cents: 2_448_000, higher_cents: 6_516_000 },
  2027: { lower_cents: 2_556_000, higher_cents: 6_792_000 },
};

/** The first and last years {@link SS_EARNINGS_TEST_EXEMPT} has. */
const EARNINGS_TEST_FIRST_YEAR = 2026;
const EARNINGS_TEST_LAST_YEAR = 2027;

/**
 * A year's exempt amounts, in cents. The plan is in today's dollars, so a year past the table has
 * the latest year's amounts held flat (the law raises them with the average wage, a little faster
 * than prices: holding them flat withholds a little more than SSA would), and a year before it the
 * first year's.
 */
export function earningsTestExempt(year: number): { lower_cents: number; higher_cents: number } {
  const at = Math.min(EARNINGS_TEST_LAST_YEAR, Math.max(EARNINGS_TEST_FIRST_YEAR, year));
  return SS_EARNINGS_TEST_EXEMPT[at] ?? { lower_cents: 2_556_000, higher_cents: 6_792_000 };
}

/** The date of the notice the earnings test's latest amounts are from. */
export const SS_EARNINGS_TEST_AS_OF = '2026-10-26';

/**
 * What the earnings test withholds from a year's benefits, in cents, before the cap at what the year
 * pays: half the earnings over the lower amount before the year of full retirement age, a third of
 * the earnings in the months before it over the higher amount in that year (`fraYear` true; the
 * caller counts only those months' earnings).
 */
export function earningsTestWithholding(earningsCents: number, year: number, fraYear: boolean): number {
  const exempt = earningsTestExempt(year);
  const over = Math.max(0, earningsCents - (fraYear ? exempt.higher_cents : exempt.lower_cents));
  return Math.floor(over / (fraYear ? 3 : 2));
}
