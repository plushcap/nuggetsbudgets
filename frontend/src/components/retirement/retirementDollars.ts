import type { ProjectionYear, RetirementModel } from '@nuggets/shared';

/**
 * Today's or future dollars. The engine works in today's dollars (real, after inflation); the
 * future-dollars view says each year's figures as the amounts of that year (nominal), at the
 * plan's inflation from its start: year y's figure × (1 + inflation)^(y − the start year).
 *
 * Whole calendar years, even when the plan starts late in its first year (a November start's next
 * year counts a whole year's inflation, not two months'), because that is how the engine places
 * a year's real figures: it steps by calendar year with `elapsed = year − startYear`, and turns
 * the nominal into the real at (1 + inflation)^elapsed (a fixed nominal amount, inflation class
 * `none`, shrinks by 1 / (1 + i) a year, from the start year's figure; real raises and the extra
 * inflation of healthcare and education compound by the same count). Inflating by the same count
 * gives each year's nominal back exactly: a fixed $1,000 a month is $12,000 in every full year in
 * future dollars. Counting months to the year's middle or end instead would show it drift.
 */
export type DollarBasis = 'today' | 'future';

export const DOLLAR_BASES: readonly DollarBasis[] = ['today', 'future'];

/** How many of a year's dollars buy what one of the start year's does: 1 in the start year (and before it). */
export function inflationFactor(startYear: number, year: number, inflationPercent: number): number {
  return (1 + inflationPercent / 100) ** Math.max(0, year - startYear);
}

/** The keys whose every value is cents (a figure by tax treatment). */
const BY_TREATMENT = new Set(['balances', 'withdrawals']);

/**
 * A value with every money figure in it scaled, in whole cents: each `…_cents` number and each
 * treatment's figure (`balances`, `withdrawals`), in nested objects and arrays. Anything else
 * (a year, an age, a rate, a count) is as it was.
 */
export function scaleMoney<T>(value: T, factor: number, allMoney = false): T {
  if (Array.isArray(value)) return value.map((item) => scaleMoney(item, factor)) as T;
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === 'number') out[key] = allMoney || key.endsWith('_cents') ? Math.round(item * factor) : item;
    else out[key] = scaleMoney(item, factor, BY_TREATMENT.has(key));
  }
  return out as T;
}

/** The plan's first year, which future dollars count from. */
export const planStartYear = (model: RetirementModel): number => Number(model.start_date.slice(0, 4));

/** A year's figure in the basis: as it is in today's dollars, inflated to its year's in future ones. */
export function centsInDollars(model: RetirementModel, basis: DollarBasis, year: number, cents: number): number {
  if (basis === 'today') return cents;
  return Math.round(cents * inflationFactor(planStartYear(model), year, model.settings.inflation_percent));
}

/** The years in the basis: the same array in today's dollars; each year's money inflated to its own in future dollars. */
export function yearsInDollars(years: readonly ProjectionYear[], model: RetirementModel, basis: DollarBasis): readonly ProjectionYear[] {
  if (basis === 'today') return years;
  const start = planStartYear(model);
  return years.map((y) => scaleMoney(y, inflationFactor(start, y.year, model.settings.inflation_percent)));
}

/** Anything by year (a band of the simulation) in the basis. */
export function byYearInDollars<T extends { year: number }>(rows: readonly T[], model: RetirementModel, basis: DollarBasis): readonly T[] {
  if (basis === 'today') return rows;
  const start = planStartYear(model);
  return rows.map((row) => scaleMoney(row, inflationFactor(start, row.year, model.settings.inflation_percent)));
}

/** The basis in words: "today’s dollars", "future dollars". */
export const dollarsText = (basis: DollarBasis): string => (basis === 'today' ? 'today’s dollars' : 'future dollars');

/** The basis in a file name. */
export const dollarsFileTag = (basis: DollarBasis): string => (basis === 'today' ? 'todays-dollars' : 'future-dollars');

/** A chart's or table's note: "In today’s dollars", or what future dollars are. */
export const dollarsNote = (basis: DollarBasis, inflationPercent: number): string =>
  basis === 'today' ? 'In today’s dollars' : `In future dollars (each year’s own, at ${inflationPercent}% inflation a year)`;
