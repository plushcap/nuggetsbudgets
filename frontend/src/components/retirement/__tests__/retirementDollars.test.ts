import { describe, expect, it } from 'vitest';
import { DEFAULT_RETIREMENT_SETTINGS, projectRetirement, type RetirementModel } from '@nuggets/shared';
import { byYearInDollars, dollarsFileTag, dollarsText, inflationFactor, scaleMoney } from '../retirementDollars';

const model: RetirementModel = {
  start_date: '2027-01-01',
  people: [
    {
      uuid: 'a',
      name: 'Morgan',
      birth_date: '1970-03-15',
      relationship: 'self',
      in_plan: true,
      retirement_age_months: 62 * 12,
      annual_salary_cents: 9_000_000,
      salary_growth_percent: 0,
      ss_benefit_at_fra_cents: 250_000,
      ss_claim_age_months: null,
      planning_age_years: 90,
      death_age_years: null,
    },
  ],
  accounts: [],
  spending: [],
  cash_flows: [],
  settings: { ...DEFAULT_RETIREMENT_SETTINGS, inflation_percent: 3 },
};

describe('inflationFactor', () => {
  it('is 1 in the plan’s first year and compounds the inflation for each year after it', () => {
    expect(inflationFactor(2027, 2027, 3)).toBe(1);
    expect(inflationFactor(2027, 2028, 3)).toBeCloseTo(1.03, 10);
    expect(inflationFactor(2027, 2037, 3)).toBeCloseTo(1.03 ** 10, 10);
    // A year before the start (never in a projection) isn't deflated.
    expect(inflationFactor(2027, 2026, 3)).toBe(1);
    expect(inflationFactor(2027, 2040, 0)).toBe(1);
  });
});

describe('scaleMoney', () => {
  it('scales every cents figure and each treatment’s, in whole cents, and nothing else', () => {
    const scaled = scaleMoney(
      { year: 2030, months: 12, total_cents: 100_01, tax: { marginal_rate_percent: 22, returns: 1, rmd_cents: 333 }, balances: { cash: 1000, roth: 10 }, ages: [{ person_uuid: 'a', age_years: 60 }] },
      1.5,
    );
    expect(scaled).toEqual({ year: 2030, months: 12, total_cents: 150_02, tax: { marginal_rate_percent: 22, returns: 1, rmd_cents: 500 }, balances: { cash: 1500, roth: 15 }, ages: [{ person_uuid: 'a', age_years: 60 }] });
  });
});

describe('byYearInDollars', () => {
  const { years } = projectRetirement(model);

  it('gives the years as they are in today’s dollars', () => {
    expect(byYearInDollars(years, model, 'today')).toBe(years);
  });

  it('turns each year’s figures into future dollars at the plan’s inflation, from its start', () => {
    const future = byYearInDollars(years, model, 'future');
    const at = (list: readonly (typeof years)[number][], year: number) => list.find((y) => y.year === year);
    const first = at(future, 2027);
    expect(first?.total_balance_cents).toBe(at(years, 2027)?.total_balance_cents);
    const later = at(years, 2047);
    const laterFuture = at(future, 2047);
    expect(laterFuture?.income.total_cents).toBe(Math.round((later?.income.total_cents ?? 0) * 1.03 ** 20));
    expect(laterFuture?.balances.traditional).toBe(Math.round((later?.balances.traditional ?? 0) * 1.03 ** 20));
    expect(laterFuture?.social_security_by_person[0]?.own_cents).toBe(Math.round((later?.social_security_by_person[0]?.own_cents ?? 0) * 1.03 ** 20));
    // Not money: as it was.
    expect(laterFuture?.ages).toEqual(later?.ages);
    expect(laterFuture?.tax.marginal_rate_percent).toBe(later?.tax.marginal_rate_percent);
    expect(laterFuture?.year).toBe(2047);
  });

  it('counts inflation by year as the engine does, so a fixed nominal amount is the same in future dollars every year, a part first year too', () => {
    // From November: 2027 is a year after the start in the engine (its real figures shrink a fixed
    // amount by a whole year's inflation), and so a whole year's in future dollars.
    const fixed: RetirementModel = {
      ...model,
      start_date: '2026-11-01',
      spending: [{ budget_item_uuid: 'rent', name: 'Rent', monthly_cents: 100_000, essential: true, fate: 'continues', change_percent: null, milestone: null, inflation_class: 'none', follows_curve: false }],
    };
    const real = projectRetirement(fixed).years;
    const future = byYearInDollars(real, fixed, 'future');
    expect(real[0]?.year).toBe(2026);
    expect(future[0]?.spending.total_cents).toBe(2 * 100_000);
    for (const y of future.slice(1, 30)) expect(Math.abs(y.spending.total_cents - 12 * 100_000), String(y.year)).toBeLessThanOrEqual(1);
    // In today's dollars it shrinks: 2027 by a whole year's inflation.
    expect(real[1]?.spending.total_cents).toBe(Math.round((12 * 100_000) / 1.03));
  });

  it('names the basis in words and in a file name', () => {
    expect(dollarsText('today')).toBe('today’s dollars');
    expect(dollarsText('future')).toBe('future dollars');
    expect(dollarsFileTag('today')).toBe('todays-dollars');
    expect(dollarsFileTag('future')).toBe('future-dollars');
  });
});
