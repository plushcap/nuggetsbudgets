import { describe, expect, it } from 'vitest';
import {
  KEPT_STOCK_UUID,
  RETIREMENT_RETURN_RISK,
  SINGLE_STOCK_VOLATILITY_FALLBACK,
  marketPaths,
  ownSwingStocks,
  pathJudge,
  projectRetirement,
  retirementPlanSettingsPatchSchema,
  simulateRetirement,
  type RetirementModel,
  type RetirementModelSingleStock,
  type RetirementPlanSettingsPatch,
} from '@nuggets/shared';
import { account, model, person, spendingItem } from './retirementFixtures.js';

/** One company's stock in a plan's market simulation: swings of its own on top of the market's. Made-up figures. */

const ACME = '01a00000-0000-7000-8000-0000000000c1';
const GLOBEX = '01a00000-0000-7000-8000-0000000000c2';
const ALEX = '01a00000-0000-7000-8000-00000000000a';

const stock = (over: Partial<RetirementModelSingleStock> = {}): RetirementModelSingleStock => ({
  uuid: ACME,
  ticker: 'ACME',
  name: 'Acme Corp',
  volatility_percent: 40,
  holdings: [{ account_uuid: 'brokerage', value_cents: 60_000_000 }],
  ...over,
});

const allStock = { stock: 1, bond: 0, cash: 0 };
const household = (single_stocks: RetirementModelSingleStock[] | undefined, settings: RetirementPlanSettingsPatch = {}, over: Partial<Omit<RetirementModel, 'settings'>> = {}): RetirementModel =>
  model({
    people: [person({ uuid: ALEX, birth_date: '1962-03-15', planning_age_years: 92 })],
    accounts: [
      account({ uuid: 'brokerage', tax_treatment: 'taxable', balance_cents: 60_000_000, expected_return_percent: null, allocation: allStock }),
      account({ uuid: 'roth', tax_treatment: 'roth', balance_cents: 40_000_000, expected_return_percent: null, allocation: { stock: 0.6, bond: 0.4, cash: 0 } }),
    ],
    spending: [spendingItem({ monthly_cents: 350_000 })],
    ...(single_stocks && { single_stocks }),
    ...over,
    settings,
  });

const PATHS = 1_000;
const simulate = (m: RetirementModel) => simulateRetirement(m, { paths: PATHS, seed: 7, solve_spending: false });
const pathsOf = (m: RetirementModel, paths = PATHS, years = 30, firstYearMonths = 12) => marketPaths(m, RETIREMENT_RETURN_RISK, { paths, years, seed: 7, firstYearMonths });
const mean = (xs: readonly number[]) => xs.reduce((sum, x) => sum + x, 0) / xs.length;
const sd = (xs: readonly number[]) => {
  const middle = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - middle) ** 2)));
};

describe('a single stock’s own swings', () => {
  it('lower the chance a plan leaning on one stock holds, and widen its outcomes', () => {
    const market = simulate(household(undefined));
    const own = simulate(household([stock()]));
    expect(own.success_rate).toBeLessThan(market.success_rate - 0.03);
    const width = (run: typeof own) => (run.bands[5]?.p90_cents ?? 0) - (run.bands[5]?.p10_cents ?? 0);
    expect(width(own)).toBeGreaterThan(width(market) * 1.2);
    expect(own.own_swing_stocks).toEqual([{ uuid: ACME, ticker: 'ACME', name: 'Acme Corp', share: 0.6, volatility_percent: 40, measured: true }]);
    expect(market.own_swing_stocks).toEqual([]);
  });

  it('are on by default, and off leaves the simulation as it was', () => {
    const without = simulate(household(undefined));
    const off = simulate(household([stock()], { simulation: { single_stock_swings: false } }));
    expect(off).toEqual(without);
    expect(retirementPlanSettingsPatchSchema.safeParse({ simulation: { single_stock_swings: false } }).success).toBe(true);
  });

  it('leave the steady projection alone', () => {
    expect(projectRetirement(household([stock()]))).toEqual(projectRetirement(household(undefined)));
  });

  it('need a stock that is 5% of the savings, after a fall the plan has in it', () => {
    const holding = (value_cents: number) => [stock({ holdings: [{ account_uuid: 'brokerage', value_cents }] })];
    expect(ownSwingStocks(household(holding(4_900_000)))).toEqual([]);
    expect(ownSwingStocks(household(holding(5_000_000))).map((s) => s.share)).toEqual([0.05]);
    // Halved, its 60 of 100 is 30 of 70.
    const [fallen] = ownSwingStocks(household([stock()], { stock_grants: { price_drops: { [ACME]: 50 } } }));
    expect(fallen?.share).toBeCloseTo(30 / 70, 10);
  });

  it('count a stock across accounts, but not one left out of the plan, nor more than an account’s stock', () => {
    const across = stock({ holdings: [{ account_uuid: 'brokerage', value_cents: 10_000_000 }, { account_uuid: 'roth', value_cents: 30_000_000 }, { account_uuid: 'elsewhere', value_cents: 90_000_000 }] });
    // The Roth is 60% stock: 24 of its 40, not 30.
    expect(ownSwingStocks(household([across])).map((s) => s.share)).toEqual([0.34]);
  });

  it('take an assumed volatility for a stock without enough prices', () => {
    expect(ownSwingStocks(household([stock({ volatility_percent: null })]))).toMatchObject([{ volatility_percent: SINGLE_STOCK_VOLATILITY_FALLBACK, measured: false }]);
  });

  it('average nothing, and bring the stock to about its own volatility', () => {
    const pathOf = pathsOf(household([stock()]));
    const whole: number[] = [];
    const swings: number[] = [];
    for (let p = 0; p < PATHS; p += 1) {
      const path = pathOf(p);
      for (let y = 0; y < 30; y += 1) {
        const swing = path.own_swings?.[0]?.swings[y] ?? 0;
        swings.push(swing);
        whole.push(Math.log((1 + (path.stock[y] ?? 0)) * (1 + swing)));
      }
    }
    expect(Math.abs(mean(swings))).toBeLessThan(0.01);
    // A 40% volatility is a log σ of about 0.37.
    expect(sd(whole)).toBeGreaterThan(0.35);
    expect(sd(whole)).toBeLessThan(0.39);
  });

  it('draw the first, part year for its months', () => {
    const pathOf = pathsOf(household([stock()]), PATHS, 2, 3);
    const quarter: number[] = [];
    for (let p = 0; p < PATHS; p += 1) quarter.push(1 + (pathOf(p).own_swings?.[0]?.swings[0] ?? 0));
    expect(mean(quarter)).toBeGreaterThan(0.99);
    expect(mean(quarter)).toBeLessThan(1.01);
    expect(sd(quarter.map(Math.log))).toBeLessThan(0.2);
  });

  it('leave the market’s draws alone, and each other’s', () => {
    const plain = pathsOf(household(undefined));
    const one = pathsOf(household([stock()]));
    const other = stock({ uuid: GLOBEX, ticker: 'GLBX', holdings: [{ account_uuid: 'roth', value_cents: 20_000_000 }] });
    const two = pathsOf(household([other, stock()]));
    expect(one(3).stock).toEqual(plain(3).stock);
    expect(plain(3).own_swings).toBeUndefined();
    const [acme, globex] = two(3).own_swings ?? [];
    expect(acme?.swings).toEqual(one(3).own_swings?.[0]?.swings);
    expect(globex?.swings).not.toEqual(acme?.swings);
  });

  it('are none for a stock no more volatile than the market', () => {
    expect(pathsOf(household([stock({ volatility_percent: 12 })]))(0).own_swings).toBeUndefined();
  });

  it('move the money there at the start, not what is saved later', () => {
    // One year up 50% on the stock alone, the market at its set’s return; a big saver with a tiny holding at first.
    const m = household([stock()], {}, {
      people: [person({ uuid: ALEX, birth_date: '1980-01-10', retirement_age_months: 60 * 12, annual_salary_cents: 20_000_000, planning_age_years: 90 })],
      spending: [],
    });
    const flat = new Float64Array(0);
    const years = projectRetirement(m).years.length;
    const swings = new Float64Array(years).fill(0);
    swings[3] = 0.5;
    const path = { stock: flat, bond: flat, cash: flat };
    const still = projectRetirement(m, { returns_path: { ...path, own_swings: [{ weights: new Map([['brokerage', 1]]), swings: new Float64Array(years) }] } });
    const up = projectRetirement(m, { returns_path: { ...path, own_swings: [{ weights: new Map([['brokerage', 1]]), swings }] } });
    const alone = projectRetirement({ ...m, people: m.people.map((p) => ({ ...p, annual_salary_cents: 0 })) }, { returns_path: path });
    const taxable = (run: typeof up, y: number) => run.years[y]?.balances.taxable ?? 0;
    const gain = taxable(up, 3) - taxable(still, 3);
    // Half of what the first money had grown to, which a plan with nothing saved shows.
    expect(gain / (taxable(alone, 3) * 0.5)).toBeCloseTo(1, 4);
    expect(taxable(up, 3)).toBeGreaterThan(taxable(alone, 3) * 1.5);
  });

  it('of a part year move the stock’s own part, up and down, whatever share of the account it is', () => {
    // One month of 2026, 20% of the account in the stock: a swing of 30% is 6% of the account, once.
    const m = household([stock()], {}, { start_date: '2026-12-01', spending: [] });
    const path = { stock: [0, 0], bond: [0, 0], cash: [0, 0] };
    const end = (swing: number) => projectRetirement(m, { returns_path: { ...path, own_swings: [{ weights: new Map([['brokerage', 0.2]]), swings: [swing, 0] }] } }).years[0]?.balances.taxable ?? 0;
    expect((end(0.3) - end(0)) / 60_000_000).toBeCloseTo(0.06, 5);
    expect((end(-0.3) - end(0)) / 60_000_000).toBeCloseTo(-0.06, 5);
  });

  it('move the shares a plan keeps from its vests, by each stock’s part', () => {
    const price = (cents: number) => ({ latest_cents: cents, latest_date: '2026-12-31', median_cents: cents, average_cents: cents, closes: 250, since: '2025-12-31' });
    const grants = {
      securities: [{ uuid: ACME, ticker: 'ACME', name: 'Acme Corp', price: price(10_000) }, { uuid: GLOBEX, ticker: 'GLBX', name: 'Globex', price: price(30_000) }],
      vests: [{ person_uuid: ALEX, security_uuid: ACME, vest_date: '2028-05-15', shares: 10 }, { person_uuid: ALEX, security_uuid: ACME, vest_date: '2029-05-15', shares: 50 }, { person_uuid: ALEX, security_uuid: GLOBEX, vest_date: '2028-05-15', shares: 10 }],
    };
    const both = [stock({ holdings: [] }), stock({ uuid: GLOBEX, ticker: 'GLBX', holdings: [] })];
    const working = [person({ uuid: ALEX, birth_date: '1980-01-10', retirement_age_months: 60 * 12, annual_salary_cents: 10_000_000, planning_age_years: 90 })];
    const kept = (settings: RetirementPlanSettingsPatch) => pathsOf(household(both, settings, { people: working, stock_grants: grants }))(0).own_swings?.map((s) => s.weights.get(KEPT_STOCK_UUID));
    // $6,000 of Acme and $3,000 of Globex; without the vest the plan doesn’t count, $1,000 of Acme.
    const share = (settings: RetirementPlanSettingsPatch) => kept(settings)?.map((part) => Number(part?.toFixed(6)));
    expect(share({ stock_grants: { count: 'all', after_vest: 'keep' } })).toEqual([0.666667, 0.333333]);
    expect(share({ stock_grants: { count: 'until', count_until: '2028-12-31', after_vest: 'keep' } })).toEqual([0.25, 0.75]);
    expect(kept({ stock_grants: { count: 'all', after_vest: 'sell' } })).toBeUndefined();
    expect(kept({ stock_grants: { count: 'none', after_vest: 'keep' } })).toBeUndefined();
  });

  it('are the same markets for the confidence solver as for the simulation', () => {
    const m = household([stock()]);
    expect(pathJudge(m, PATHS, 7, RETIREMENT_RETURN_RISK).succeeded(m) / PATHS).toBe(simulate(m).success_rate);
  });
});
