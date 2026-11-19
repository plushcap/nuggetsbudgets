import { describe, expect, it } from 'vitest';
import {
  RETIREMENT_RETURN_RISK,
  WAYS_LUMP_STEP_CENTS,
  WAYS_SAVE_STEP_CENTS,
  WAYS_SPEND_STEP_CENTS,
  claimAgeGrid,
  collapseSpending,
  confidenceTarget,
  lumpFlow,
  pathJudge,
  pathsNeeded,
  projectRetirement,
  retirementWays,
  saveMoreFlow,
  spendLessFlow,
  type RetirementModel,
  type RetirementModelCashFlow,
  type RetirementReturnRisk,
} from '@nuggets/shared';
import { account, cashFlow, federalModel, model, person, spendingItem } from './retirementFixtures.js';

/**
 * The "doesn't hold" section's solvers: each way's amount is the least, on its step, that holds on
 * the solver's own market paths (one step less doesn't), and the earliest ages that hold move
 * everyone by the same months.
 */

const PATHS = 100;
const STEADY: RetirementReturnRisk = { volatility_percent: { stock: 0, bond: 0, cash: 0 }, correlation: { stock_bond: 0, stock_cash: 0, bond_cash: 0 } };

const alex = person({ birth_date: '1980-04-15', retirement_age_months: 62 * 12, annual_salary_cents: 12_000_000, ss_benefit_at_fra_cents: 250_000 });
const blake = person({ uuid: 'person-b', name: 'Blake', relationship: 'spouse', birth_date: '1982-06-15', retirement_age_months: 60 * 12, annual_salary_cents: 7_000_000, ss_benefit_at_fra_cents: 180_000 });
const accounts = [
  account({ uuid: 'k', tax_treatment: 'traditional', balance_cents: 40_000_000, annual_contribution_cents: 2_000_000, allocation: { stock: 0.6, bond: 0.4, cash: 0 }, expected_return_percent: null }),
  account({ uuid: 't', tax_treatment: 'taxable', balance_cents: 20_000_000, allocation: { stock: 0.6, bond: 0.4, cash: 0 }, expected_return_percent: null }),
];
const couple = (over: { alexAge?: number; blakeAge?: number; spending?: number } = {}): RetirementModel =>
  model({
    people: [
      { ...alex, retirement_age_months: (over.alexAge ?? 62) * 12 },
      { ...blake, retirement_age_months: (over.blakeAge ?? 60) * 12 },
    ],
    accounts,
    spending: [spendingItem({ monthly_cents: over.spending ?? 600_000 })],
  });

/** The solver's paths for a model: the same markets each way is judged on. */
const holdsOn = (m: RetirementModel) => {
  const collapsed = collapseSpending(m);
  const judge = pathJudge(collapsed, PATHS, collapsed.settings.simulation.seed, RETIREMENT_RETURN_RISK);
  const needed = pathsNeeded(confidenceTarget(collapsed), PATHS);
  return (variant: RetirementModel) => judge.holds(variant, needed);
};
const plus = (m: RetirementModel, ...flows: RetirementModelCashFlow[]): RetirementModel => ({ ...m, cash_flows: [...m.cash_flows, ...flows] });

describe('ways to get there when the plan doesn’t hold', { timeout: 120_000 }, () => {
  const early = couple({ alexAge: 52, blakeAge: 50 });
  const ways = retirementWays(early, { paths: PATHS });
  const holds = holdsOn(early);
  // Two years later: near enough that saving more while working (spending less then) can hold.
  const nearer = couple({ alexAge: 54, blakeAge: 52 });
  const nearerWays = retirementWays(nearer, { paths: PATHS });
  const holdsNearer = holdsOn(nearer);

  it('offers no extra saving above what the household spends while working', () => {
    // At 52 and 50 it would take more than the $72,000 a year spent: no one spends less than nothing.
    expect(ways.save_more).toBeNull();
    expect(ways.mix).toBeNull();
    const save = nearerWays.save_more;
    expect(save).not.toBeNull();
    expect(save?.annual_cents ?? Infinity).toBeLessThanOrEqual(600_000 * 12);
  });

  it('says the plan as set doesn’t hold, on its paths', () => {
    expect(ways.basis).toBe('simulation');
    expect(ways.paths).toBe(PATHS);
    expect(ways.planned.holds).toBe(false);
    expect(ways.planned.rate).toBeLessThan(0.85);
    expect(holds(early)).toBe(false);
  });

  it('finds the least extra saving a year that holds, to $100', () => {
    const save = nearerWays.save_more;
    expect(save).not.toBeNull();
    if (!save) return;
    expect(save.annual_cents % WAYS_SAVE_STEP_CENTS).toBe(0);
    expect(save.holds).toBe(true);
    expect(holdsNearer(plus(nearer, saveMoreFlow(save.annual_cents)))).toBe(true);
    expect(holdsNearer(plus(nearer, saveMoreFlow(save.annual_cents - WAYS_SAVE_STEP_CENTS)))).toBe(false);
    // Until the household's retirement: Alex's, in 2034.
    expect(save.until_year).toBe(2034);
  });

  it('finds the least spending cut a month that holds, to $10, from the retirement’s spending', () => {
    const spend = ways.spend_less;
    expect(spend).not.toBeNull();
    if (!spend) return;
    expect(spend.monthly_cents % WAYS_SPEND_STEP_CENTS).toBe(0);
    expect(spend.from_monthly_cents).toBe(600_000);
    expect(spend.monthly_cents).toBeLessThanOrEqual(spend.from_monthly_cents);
    expect(holds(plus(early, spendLessFlow(spend.monthly_cents)))).toBe(true);
    expect(holds(plus(early, spendLessFlow(spend.monthly_cents - WAYS_SPEND_STEP_CENTS)))).toBe(false);
  });

  it('finds a mix of the two, less of each than either alone', () => {
    const { mix, save_more: save, spend_less: spend } = nearerWays;
    expect(mix).not.toBeNull();
    if (!mix || !save || !spend) return;
    expect(mix.annual_cents).toBeLessThanOrEqual(save.annual_cents);
    expect(mix.monthly_cents).toBeLessThanOrEqual(spend.monthly_cents);
    expect(mix.annual_cents < save.annual_cents || mix.monthly_cents < spend.monthly_cents).toBe(true);
    expect(holdsNearer(plus(nearer, saveMoreFlow(mix.annual_cents), spendLessFlow(mix.monthly_cents)))).toBe(true);
  });

  it('moves both retirements by the same months to the earliest that holds', () => {
    const earliest = ways.earliest;
    expect(earliest).not.toBeNull();
    if (!earliest) return;
    expect(earliest.shift_months).toBeGreaterThan(0);
    expect(earliest.people).toEqual([
      { person_uuid: 'person-a', age_months: 52 * 12 + earliest.shift_months },
      { person_uuid: 'person-b', age_months: 50 * 12 + earliest.shift_months },
    ]);
    expect(earliest.holds).toBe(true);
    const at = (shift: number): RetirementModel => ({
      ...early,
      people: early.people.map((p) => ({ ...p, retirement_age_months: (p.retirement_age_months ?? 0) + shift })),
    });
    expect(holds(at(earliest.shift_months))).toBe(true);
    expect(holds(at(earliest.shift_months - 1))).toBe(false);
  });

  it('works out the savings needed at the first retirement, to $1,000', () => {
    const needed = ways.shortfall.needed;
    expect(needed).not.toBeNull();
    if (!needed) return;
    expect(needed.year).toBe(2032);
    const before = projectRetirement(early).years.find((y) => y.year === 2031);
    expect(needed.projected_cents).toBe(before?.total_balance_cents);
    expect(needed.needed_cents).toBe(needed.projected_cents + needed.short_cents);
    expect(needed.short_cents % WAYS_LUMP_STEP_CENTS).toBe(0);
    expect(holds(plus(early, lumpFlow(needed.short_cents, 'person-a')))).toBe(true);
    expect(holds(plus(early, lumpFlow(needed.short_cents - WAYS_LUMP_STEP_CENTS, 'person-a')))).toBe(false);
  });

  it('answers claiming at 70 whether it holds or not', () => {
    expect(ways.claim_at_70?.person_uuids).toEqual(['person-a', 'person-b']);
    expect(ways.claim_at_70?.rate).not.toBeNull();
  });

  it('names the gap years, and what is drawn then adds up', () => {
    const { first_retirement: first, gap, drawn } = ways.shortfall;
    expect(first).toEqual({ person_uuid: 'person-a', year: 2032, age_years: 52 });
    // Blake turns 62 in 2044, Alex 67 (full retirement age) in 2047: Blake's claim (at full retirement age, 67) is 2049; Alex's 2047.
    expect(gap?.from_year).toBe(2032);
    expect(gap?.claim).toEqual({ person_uuid: 'person-a', year: 2047, age_years: 67 });
    expect(gap?.to_year).toBe(2046);
    expect(gap?.years).toBe(15);
    expect(drawn).not.toBeNull();
    if (!drawn) return;
    expect(drawn.spending_cents + drawn.taxes_cents - drawn.income_cents + drawn.other_cents).toBe(drawn.drawn_cents);
    const years = projectRetirement(early).years.filter((y) => y.year >= 2032 && y.year <= 2046 && y.months === 12);
    expect(drawn.years).toBe(years.length);
    expect(drawn.drawn_cents).toBe(Math.round(years.reduce((s, y) => s + y.withdrawals_total_cents, 0) / years.length));
  });
});

describe('a plan that holds', { timeout: 60_000 }, () => {
  const ways = retirementWays(couple({ alexAge: 67, blakeAge: 65, spending: 400_000 }), { paths: PATHS });

  it('has no ways to get there, and an earliest that is sooner', () => {
    expect(ways.planned.holds).toBe(true);
    expect(ways.save_more).toBeNull();
    expect(ways.spend_less).toBeNull();
    expect(ways.mix).toBeNull();
    expect(ways.shortfall.needed).toBeNull();
    expect(ways.earliest?.shift_months).toBeLessThanOrEqual(0);
    expect(ways.earliest?.holds).toBe(true);
  });
});

describe('a planned retirement already past', { timeout: 60_000 }, () => {
  it('isn’t moved, nor counted as the first retirement', () => {
    // Retired at 60 in 2020, the plan starting in 2027: a retirement that happened.
    const retired = model({
      start_date: '2027-01-01',
      people: [person({ birth_date: '1960-04-15', retirement_age_months: 60 * 12, annual_salary_cents: 8_000_000, ss_benefit_at_fra_cents: 250_000 })],
      accounts: [account({ uuid: 't', tax_treatment: 'taxable', balance_cents: 300_000_000, allocation: { stock: 0.6, bond: 0.4, cash: 0 }, expected_return_percent: null })],
      spending: [spendingItem({ monthly_cents: 400_000 })],
    });
    const ways = retirementWays(retired, { paths: PATHS });
    expect(ways.planned.holds).toBe(true);
    expect(ways.earliest).toBeNull();
    expect(ways.shortfall.first_retirement).toBeNull();
    expect(ways.shortfall.gap).toBeNull();
  });
});

describe('the steady-returns basis', () => {
  it('falls back when the plan is too large to simulate, and says so', () => {
    const ways = retirementWays(couple({ alexAge: 52, blakeAge: 50 }), { work_budget: 1 });
    expect(ways.basis).toBe('steady_returns');
    expect(ways.paths).toBe(0);
    expect(ways.planned.rate).toBeNull();
    expect(ways.planned.holds).toBe(projectRetirement(couple({ alexAge: 52, blakeAge: 50 })).summary.success);
  });

  it('with no volatility, the earliest is the steady projection’s', () => {
    const m = couple({ alexAge: 52, blakeAge: 50 });
    const ways = retirementWays(m, { paths: PATHS, risk: STEADY });
    const shift = ways.earliest?.shift_months ?? 0;
    const at = (s: number) => projectRetirement({ ...m, people: m.people.map((p) => ({ ...p, retirement_age_months: (p.retirement_age_months ?? 0) + s })) }).summary.success;
    expect(at(shift)).toBe(true);
    expect(at(shift - 1)).toBe(false);
  });
});

describe('the what-if incomes', () => {
  it('are untaxed: saving more changes no year’s tax', () => {
    const m = federalModel({ people: [alex], accounts, spending: [spendingItem({ monthly_cents: 600_000 })] });
    const base = projectRetirement(m).years[0];
    const more = projectRetirement(plus(m, saveMoreFlow(1_000_000))).years[0];
    expect(more?.taxes_cents).toBe(base?.taxes_cents);
    expect(more?.surplus_cents).toBe((base?.surplus_cents ?? 0) + 1_000_000);
  });

  it('leave the plan’s own cash flows as they are', () => {
    const m = { ...couple({ alexAge: 52, blakeAge: 50 }), cash_flows: [cashFlow({ amount_cents: 100_000 })] };
    retirementWays(m, { paths: PATHS, work_budget: 1 });
    expect(m.cash_flows).toHaveLength(1);
  });
});

describe('plan holds by claim ages', { timeout: 120_000 }, () => {
  it('answers each pair of 62, 64, 67 and 70, marking the plan’s and the best', () => {
    const grid = claimAgeGrid(couple({ alexAge: 55, blakeAge: 55 }), { paths: PATHS });
    expect(grid).not.toBeNull();
    if (!grid) return;
    expect(grid.people.map((p) => p.person_uuid)).toEqual(['person-a', 'person-b']);
    expect(grid.ages).toEqual([
      [744, 768, 804, 840],
      [744, 768, 804, 840],
    ]);
    expect(grid.cells).toHaveLength(4);
    expect(grid.cells.every((row) => row.length === 4 && row.every((c) => c.rate !== null && c.rate >= 0 && c.rate <= 1))).toBe(true);
    // Neither has a claim age set: full retirement age, 67.
    expect(grid.plan).toEqual([804, 804]);
    const best = grid.best;
    expect(best).not.toBeNull();
    if (!best) return;
    const top = grid.cells[best.row]?.[best.col]?.rate ?? -1;
    expect(grid.cells.flat().every((c) => (c.rate ?? 0) <= top)).toBe(true);
  });

  it('has one column for one person, and nothing with Social Security off', () => {
    const one = model({ people: [alex], accounts, spending: [spendingItem({ monthly_cents: 400_000 })] });
    const grid = claimAgeGrid(one, { paths: PATHS, risk: STEADY });
    expect(grid?.cells.every((row) => row.length === 1)).toBe(true);
    expect(claimAgeGrid(model({ people: [alex], accounts, settings: { social_security_enabled: false } }), { paths: PATHS })).toBeNull();
  });
});
