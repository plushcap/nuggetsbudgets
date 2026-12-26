import { describe, expect, it } from 'vitest';
import {
  RETIREMENT_RETURN_RISK,
  cholesky,
  createNormal,
  createRandom,
  lognormalSigma,
  percentileOf,
  projectRetirement,
  retirementPlanSettingsPatchSchema,
  retirementPlanSettingsSchema,
  simulateRetirement,
  simulateReturns,
  type RetirementModel,
} from '@nuggets/shared';
import { account, model, person, spendingItem } from './retirementFixtures.js';

/** A household that holds in most markets but not all: savings in stock and bonds, spending that draws them down. */
const household = (over: Parameters<typeof model>[0] = {}): RetirementModel =>
  model({
    people: [person({ birth_date: '1962-03-15', planning_age_years: 92 })],
    accounts: [
      account({ uuid: 'brokerage', tax_treatment: 'taxable', balance_cents: 80_000_000, expected_return_percent: null, allocation: { stock: 0.6, bond: 0.35, cash: 0.05 }, fee_percent: 0.1 }),
      account({ uuid: 'roth', tax_treatment: 'roth', balance_cents: 20_000_000, expected_return_percent: null, allocation: { stock: 0.9, bond: 0.1, cash: 0 } }),
    ],
    spending: [spendingItem({ monthly_cents: 250_000 }), spendingItem({ budget_item_uuid: 'travel', name: 'Travel', essential: false, monthly_cents: 150_000 })],
    ...over,
  });

const ZERO_RISK = { volatility_percent: { stock: 0, bond: 0, cash: 0 }, correlation: { stock_bond: 0, stock_cash: 0, bond_cash: 0 } };

const mean = (xs: ArrayLike<number>) => Array.from(xs).reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs: ArrayLike<number>) => {
  const m = mean(xs);
  return Math.sqrt(Array.from(xs).reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};
const corr = (xs: ArrayLike<number>, ys: ArrayLike<number>) => {
  const mx = mean(xs);
  const my = mean(ys);
  let sxy = 0;
  for (let i = 0; i < xs.length; i += 1) sxy += ((xs[i] ?? 0) - mx) * ((ys[i] ?? 0) - my);
  return sxy / (xs.length - 1) / (sd(xs) * sd(ys));
};

describe('the generator', () => {
  it('gives the same sequence for the same seed, and another for another seed', () => {
    const a = createRandom(42);
    const b = createRandom(42);
    const c = createRandom(43);
    const first = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(first);
    expect(Array.from({ length: 5 }, () => c())).not.toEqual(first);
    for (const u of first) expect(u > 0 && u < 1).toBe(true);
  });

  it('draws uniforms and normals with the right moments', () => {
    const uniform = createRandom(7);
    const us = Float64Array.from({ length: 200_000 }, () => uniform());
    expect(mean(us)).toBeCloseTo(0.5, 2);
    const normal = createNormal(createRandom(8));
    const zs = Float64Array.from({ length: 200_000 }, () => normal());
    expect(Math.abs(mean(zs))).toBeLessThan(0.01);
    expect(sd(zs)).toBeCloseTo(1, 2);
  });

  it('factors a correlation matrix, and refuses one that isn’t positive definite', () => {
    const L = cholesky([
      [1, 0.5],
      [0.5, 1],
    ]);
    expect(L[0]).toEqual([1, 0]);
    expect(L[1]?.[0]).toBeCloseTo(0.5, 12);
    expect(L[1]?.[1]).toBeCloseTo(Math.sqrt(0.75), 12);
    expect(() =>
      cholesky([
        [1, 1.2],
        [1.2, 1],
      ]),
    ).toThrow(/positive definite/);
  });
});

describe('simulated returns', () => {
  const means = { stock: 0.035, bond: 0.019, cash: 0.006 };
  const draws = simulateReturns(means, RETIREMENT_RETURN_RISK, { paths: 4_000, years: 10, seed: 99 });

  it('have the volatility, the correlations and the geometric mean asked for', () => {
    // 40,000 draws a class: sampling error about 0.5% of σ for the volatility, 0.005 for a correlation.
    expect(sd(draws.stock)).toBeCloseTo(0.151, 2);
    expect(sd(draws.bond)).toBeCloseTo(0.062, 2);
    expect(sd(draws.cash)).toBeCloseTo(0.011, 3);
    const log = (xs: Float64Array) => xs.map((x) => Math.log(1 + x));
    expect(corr(log(draws.stock), log(draws.bond))).toBeCloseTo(0.1, 1);
    expect(Math.abs(corr(log(draws.stock), log(draws.cash)))).toBeLessThan(0.03);
    expect(corr(log(draws.bond), log(draws.cash))).toBeCloseTo(0.2, 1);
    // The median (geometric) return is the set's; the arithmetic mean is above it by about σ²/2.
    expect(Math.exp(mean(log(draws.stock))) - 1).toBeCloseTo(means.stock, 2);
    const sigma = lognormalSigma(means.stock, 0.151);
    expect(mean(draws.stock)).toBeCloseTo((1 + means.stock) * Math.exp((sigma * sigma) / 2) - 1, 2);
  });

  it('are the same for the same seed', () => {
    const again = simulateReturns(means, RETIREMENT_RETURN_RISK, { paths: 4_000, years: 10, seed: 99 });
    expect(again.stock).toEqual(draws.stock);
    expect(again.cash).toEqual(draws.cash);
  });

  it('give each path the same years whatever the horizon and however many paths', () => {
    const forty = simulateReturns(means, RETIREMENT_RETURN_RISK, { paths: 50, years: 40, seed: 42 });
    const fortyOne = simulateReturns(means, RETIREMENT_RETURN_RISK, { paths: 50, years: 41, seed: 42 });
    const fewer = simulateReturns(means, RETIREMENT_RETURN_RISK, { paths: 7, years: 40, seed: 42 });
    for (let p = 0; p < 50; p += 1) {
      for (const k of ['stock', 'bond', 'cash'] as const) {
        expect(fortyOne[k].subarray(p * 41, p * 41 + 40)).toEqual(forty[k].subarray(p * 40, (p + 1) * 40));
        if (p < 7) expect(fewer[k].subarray(p * 40, (p + 1) * 40)).toEqual(forty[k].subarray(p * 40, (p + 1) * 40));
      }
    }
    // And the paths differ from one another.
    expect(forty.stock[0]).not.toBe(forty.stock[40]);
  });

  it('draw a part first year for its months, as an annual rate', () => {
    const part = simulateReturns(means, RETIREMENT_RETURN_RISK, { paths: 20_000, years: 1, seed: 5, firstYearMonths: 3 });
    // The quarter's own return, (1 + r)^(1/4) − 1, has a quarter of the variance.
    const quarter = part.stock.map((r) => (1 + r) ** 0.25 - 1);
    expect(sd(quarter)).toBeCloseTo(0.151 / 2, 2);
  });
});

describe('simulateRetirement', () => {
  it('with no volatility, is the deterministic projection on every path', () => {
    const plan = household();
    const deterministic = projectRetirement(plan);
    const run = simulateRetirement(plan, { risk: ZERO_RISK, paths: 100, solve_spending: false });
    expect(run.bands).toHaveLength(deterministic.years.length);
    run.bands.forEach((band, y) => {
      const expected = deterministic.years[y]?.total_balance_cents ?? NaN;
      // The path's rates are the constant ones to rounding: within a few cents.
      expect(Math.abs(band.p10_cents - expected)).toBeLessThanOrEqual(5);
      expect(band.p90_cents).toBe(band.p10_cents);
    });
    expect(run.success_rate).toBe(deterministic.summary.success ? 1 : 0);
    expect(run.shortfall_chance).toBe(deterministic.summary.depletion_year === null ? 0 : 1);
  });

  it('gives the same answer for the same seed, another for another seed', () => {
    const plan = household();
    const a = simulateRetirement(plan, { paths: 200 });
    const b = simulateRetirement(plan, { paths: 200 });
    expect(b).toEqual(a);
    const c = simulateRetirement(plan, { paths: 200, seed: 12345 });
    expect(c.bands).not.toEqual(a.bands);
    expect(a.seed).toBe(plan.settings.simulation.seed);
  });

  it('orders the percentiles, every year and at the end', () => {
    const run = simulateRetirement(household(), { paths: 300, solve_spending: false });
    for (const band of [...run.bands, { year: 0, ...run.ending_balance }]) {
      expect(band.p10_cents).toBeLessThanOrEqual(band.p25_cents);
      expect(band.p25_cents).toBeLessThanOrEqual(band.p50_cents);
      expect(band.p50_cents).toBeLessThanOrEqual(band.p75_cents);
      expect(band.p75_cents).toBeLessThanOrEqual(band.p90_cents);
    }
    // Spread grows with time: the last year's band is wider than the first's.
    const first = run.bands[0];
    const last = run.bands[run.bands.length - 1];
    expect((last?.p90_cents ?? 0) - (last?.p10_cents ?? 0)).toBeGreaterThan((first?.p90_cents ?? 0) - (first?.p10_cents ?? 0));
    expect(run.shortfall_chance).toBeGreaterThanOrEqual(1 - run.success_rate - 1e-12);
  });

  it('succeeds less often as spending grows (the same paths each time)', () => {
    const rates = [150_000, 250_000, 350_000, 450_000].map(
      (monthly) => simulateRetirement(household({ spending: [spendingItem({ monthly_cents: monthly })] }), { paths: 300, solve_spending: false }).success_rate,
    );
    for (let i = 1; i < rates.length; i += 1) expect(rates[i]).toBeLessThanOrEqual(rates[i - 1] ?? 1);
    expect(rates[0]).toBeGreaterThan(rates[rates.length - 1] ?? 1);
  });

  it('says the depletion ages once enough paths run out', () => {
    const run = simulateRetirement(household({ spending: [spendingItem({ monthly_cents: 600_000 })] }), { paths: 300, solve_spending: false });
    expect(run.depletion.depleted_share).toBeGreaterThan(0.5);
    expect(run.depletion.median_age).not.toBeNull();
    expect(run.depletion.p10_age).not.toBeNull();
    expect(run.depletion.p10_age ?? 0).toBeLessThanOrEqual(run.depletion.median_age ?? 0);
    const safe = simulateRetirement(household({ spending: [spendingItem({ monthly_cents: 10_000 })] }), { paths: 100, solve_spending: false });
    expect(safe.depletion).toMatchObject({ depleted_share: 0, median_age: null, p10_age: null });
  });

  it('solves the spending supported at the target confidence, on the same paths', () => {
    const plan = household();
    const run = simulateRetirement(plan, { paths: 300 });
    const answer = run.confidence_spending;
    expect(answer?.achievable).toBe(true);
    expect(answer?.scope).toBe('optional');
    const multiplier = answer?.multiplier ?? 0;
    // At the scale found the target is met; 0.2% more and it isn't.
    const at = (m: number) => {
      const scaled = household({ spending: [spendingItem({ monthly_cents: 250_000 }), spendingItem({ budget_item_uuid: 'travel', name: 'Travel', essential: false, monthly_cents: Math.round(150_000 * m) })] });
      return simulateRetirement(scaled, { paths: 300, solve_spending: false }).success_rate;
    };
    expect(at(multiplier)).toBeGreaterThanOrEqual(0.85);
    expect(at(multiplier * 1.01 + 0.01)).toBeLessThan(0.85);
    // A higher confidence supports less.
    const surer = simulateRetirement(plan, { paths: 300, target_success_percent: 95 }).confidence_spending;
    expect(surer?.monthly_spending_cents ?? 0).toBeLessThan(answer?.monthly_spending_cents ?? 0);
  });

  it('says none is supported when even no spending misses the target', () => {
    const plan = household({ settings: { target: { min_ending_balance: '99999999.00' } } });
    expect(simulateRetirement(plan, { paths: 100 }).confidence_spending).toMatchObject({ achievable: false, multiplier: 0, monthly_spending_cents: 0 });
  });

  it('answers no spending as nothing to scale, not as capped, and quickly', () => {
    const started = performance.now();
    const none = simulateRetirement(household({ spending: [] }), { paths: 500 }).confidence_spending;
    expect(none).toMatchObject({ scope: 'all', multiplier: 1, monthly_spending_cents: 0, capped: false, achievable: true });
    // Tiny spending: bracketed from the deterministic answer, not doubled up from 1.
    const tiny = simulateRetirement(household({ spending: [spendingItem({ monthly_cents: 100 })] }), { paths: 500 }).confidence_spending;
    expect(tiny?.multiplier ?? 0).toBeGreaterThan(100);
    expect(tiny?.capped).toBe(false);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('gives the depletion as years too, past the first person’s own planning age when another runs on', () => {
    const plan = household({
      people: [person({ birth_date: '1962-03-15', planning_age_years: 85 }), person({ uuid: 'person-b', name: 'Sam', birth_date: '1966-03-15', planning_age_years: 100 })],
      spending: [spendingItem({ monthly_cents: 500_000 })],
    });
    const run = simulateRetirement(plan, { paths: 200, solve_spending: false });
    expect(run.depletion.median_year).not.toBeNull();
    // Each said by the first person alive that year: the first until the end of 2047 (85), then Sam.
    const sayer = (year: number | null) => (year !== null && year > 2047 ? { uuid: 'person-b', age: year - 1966 } : { uuid: 'person-a', age: (year ?? 0) - 1962 });
    expect(run.depletion.median_person_uuid).toBe(sayer(run.depletion.median_year).uuid);
    expect(run.depletion.median_age).toBe(sayer(run.depletion.median_year).age);
    expect(run.depletion.p10_person_uuid).toBe(sayer(run.depletion.p10_year).uuid);
    expect(run.depletion.p10_age).toBe(sayer(run.depletion.p10_year).age);
    expect(run.depletion.person_uuid).toBe('person-a');
  });

  it('runs a couple through a death the same on every path: no volatility is the deterministic projection, survivor years included', () => {
    const plan = household({
      people: [
        person({ uuid: 'alex', birth_date: '1962-03-15', planning_age_years: 92, death_age_years: 75, ss_benefit_at_fra_cents: 250_000, ss_claim_age_months: 67 * 12 }),
        person({ uuid: 'blake', name: 'Blake', relationship: 'spouse', birth_date: '1963-03-15', planning_age_years: 92, ss_benefit_at_fra_cents: 120_000, ss_claim_age_months: 67 * 12 }),
      ],
    });
    const deterministic = projectRetirement(plan);
    expect(deterministic.years.some((y) => y.survivor_household)).toBe(true);
    const run = simulateRetirement(plan, { risk: ZERO_RISK, paths: 20, solve_spending: false });
    expect(run.bands).toHaveLength(deterministic.years.length);
    run.bands.forEach((band, y) => expect(Math.abs(band.p50_cents - (deterministic.years[y]?.total_balance_cents ?? NaN))).toBeLessThanOrEqual(5));
    const again = simulateRetirement(plan, { paths: 100, seed: 9, solve_spending: false });
    expect(simulateRetirement(plan, { paths: 100, seed: 9, solve_spending: false })).toEqual(again);
  });

  it('reads a number that isn’t one as the plan’s own setting', () => {
    const run = simulateRetirement(household(), { paths: Number.NaN, seed: Number.NaN, target_success_percent: Number.NaN, solve_spending: false });
    expect(run).toMatchObject({ paths: 1000, seed: 20_261_116, target_success_percent: 85 });
    expect(Number.isFinite(run.success_rate)).toBe(true);
  });

  it('keeps the paths and the seed within the limits', () => {
    const run = simulateRetirement(household(), { paths: 5, seed: 0, solve_spending: false });
    expect(run.paths).toBe(100);
    expect(run.seed).toBe(1);
  });
});

describe('percentileOf', () => {
  it('interpolates between ranks', () => {
    const sorted = [0, 10, 20, 30, 40];
    expect(percentileOf(sorted, 0.5)).toBe(20);
    expect(percentileOf(sorted, 0.1)).toBe(4);
    expect(percentileOf(sorted, 0.9)).toBe(36);
    expect(percentileOf([], 0.5)).toBe(0);
  });
});

describe('the simulation settings', () => {
  it('default, patch and refuse values out of range', () => {
    expect(retirementPlanSettingsSchema.parse({}).simulation).toEqual({ paths: 1000, seed: 20_261_116, target_success_percent: 85, single_stock_swings: true });
    expect(retirementPlanSettingsSchema.parse({ simulation: { paths: 2000 } }).simulation).toEqual({ paths: 2000, seed: 20_261_116, target_success_percent: 85, single_stock_swings: true });
    for (const bad of [{ paths: 99 }, { paths: 5001 }, { paths: 1000.5 }, { seed: 0 }, { seed: 2 ** 31 }, { target_success_percent: 49 }, { target_success_percent: 100 }, { extra: 1 }]) {
      expect(retirementPlanSettingsPatchSchema.safeParse({ simulation: bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('projectRetirement with a returns path', () => {
  it('loses at most the whole balance in a year far down, never a number that isn’t one', () => {
    const plan = model({
      start_date: '2026-12-01',
      accounts: [account({ uuid: 'one', tax_treatment: 'taxable', balance_cents: 100_000_000, expected_return_percent: 1, allocation: { stock: 1, bond: 0, cash: 0 }, fee_percent: 1 })],
    });
    const run = projectRetirement(plan, { returns_path: { stock: [-0.97, -0.99], bond: [0, 0], cash: [0, 0] } });
    for (const row of run.years) expect(Number.isFinite(row.total_balance_cents) && row.total_balance_cents >= 0).toBe(true);
  });

  const single = (over: Parameters<typeof account>[0] = {}) =>
    model({ accounts: [account({ uuid: 'one', tax_treatment: 'taxable', balance_cents: 100_000_000, expected_return_percent: null, allocation: { stock: 0.5, bond: 0.5, cash: 0 }, ...over })] });

  it('grows each year at the path’s returns by the allocation, less the fee', () => {
    const plan = single({ fee_percent: 0.2 });
    const path = { stock: [0.1, -0.2], bond: [0.02, 0.04], cash: [0, 0] };
    const run = projectRetirement(plan, { returns_path: path });
    const i = 0.024;
    const rate = (s: number, b: number) => (1 + ((0.5 * ((1 + s) * (1 + i) - 1) + 0.5 * ((1 + b) * (1 + i) - 1)) * 100 - 0.2) / 100) / (1 + i) - 1;
    const first = Math.round(100_000_000 * (1 + rate(0.1, 0.02)));
    expect(run.years[0]?.total_balance_cents).toBe(first);
    expect(run.years[1]?.total_balance_cents).toBe(first + Math.round(first * rate(-0.2, 0.04)));
    // Past the path's end: the constant return.
    const deterministic = projectRetirement(plan);
    const constant = (deterministic.years[2]?.total_balance_cents ?? 0) / (deterministic.years[1]?.total_balance_cents ?? 1);
    expect((run.years[2]?.total_balance_cents ?? 0) / (run.years[1]?.total_balance_cents ?? 1)).toBeCloseTo(constant, 7);
  });

  it('moves an account with a return override around its override, by its allocation', () => {
    const plan = single({ expected_return_percent: 8 });
    const deterministic = projectRetirement(plan);
    const means = { stock: 1.058 / 1.024 - 1, bond: 1.043 / 1.024 - 1 };
    const flat = projectRetirement(plan, { returns_path: { stock: [means.stock], bond: [means.bond], cash: [0] } });
    expect(Math.abs((flat.years[0]?.total_balance_cents ?? 0) - (deterministic.years[0]?.total_balance_cents ?? 0))).toBeLessThanOrEqual(1);
    const down = projectRetirement(plan, { returns_path: { stock: [means.stock - 0.1], bond: [means.bond], cash: [0] } });
    // Half the account in stock, 10 points (real, ×1.024 nominal) lower: about 5.1 points less.
    const fall = 1 - (down.years[0]?.total_balance_cents ?? 0) / (deterministic.years[0]?.total_balance_cents ?? 1);
    expect(fall).toBeCloseTo((0.5 * 0.1 * 1.024) / (1.08 / 1.024) / 1.024, 3);
  });
});
