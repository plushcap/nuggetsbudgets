import { householdRetirementMonthIndex, maxSustainableSpending, projectRetirement, spendingReportRow, type ProjectionOptions } from './retirementEngine.js';
import type { ProjectionYear, RetirementModel, SustainableSpending } from './retirementModel.js';
import {
  SIMULATION_PATHS_MAX,
  SIMULATION_PATHS_MIN,
  SIMULATION_SEED_MAX,
  SIMULATION_TARGET_MAX,
  SIMULATION_TARGET_MIN,
  settingsReturns,
} from './retirementSettings.js';

/**
 * Market ups and downs: a Monte Carlo simulation over the deterministic engine. Each path is a
 * sequence of yearly real returns for stock, bonds and cash, drawn at random but reproducibly
 * from the plan's seed, and the engine projects the plan once on each (`returns_path`). Pure, like
 * the engine: the same model and seed give the same answer, in the browser's worker and on the
 * server.
 *
 * The method:
 * - **Returns are lognormal**, a year at a time and independent from year to year: the gross real
 *   return 1 + r of a class is exp(μ + σZ), Z standard normal. μ = ln(1 + g), g the return set's
 *   return made real at the plan's inflation, so **each class's geometric mean (its median)
 *   matches the set**, and its arithmetic mean is higher, (1 + g)·exp(σ²/2) − 1. The sets' figures
 *   are compound (geometric) forecasts, which is why. An account's return a year is its
 *   allocation's weighted average of the classes' (accountPathRate: rebalanced to its mix every
 *   year), and the median of that mix is *above* the weighted average of the classes' medians, the
 *   deterministic projection's rate: a mix's variance is less than its classes' weighted variance
 *   (they aren't perfectly correlated), so less is lost to volatility drag. For 60/40 at the
 *   default risk that is about +0.26% a year. This is the rebalancing (diversification) return,
 *   real and kept: so a 100% one-class account's median path grows as the deterministic one, and a
 *   mixed account's a little faster. The page and SIMULATION_METHOD_TEXT say so. σ is set so the return's standard deviation is the class's volatility (below), exactly:
 *   e^{σ²} = (1 + √(1 + 4v²/(1 + g)²)) / 2.
 * - **Correlated** through the classes' correlation matrix, applied to the normals (the log
 *   returns) by its Cholesky factor.
 * - **The first, part year** draws for its months (μt, σ√t, t = months / 12), handed to the
 *   engine as the annual rate the engine compounds for those months.
 * - **Inflation is fixed** at the plan's rate: only returns vary. The volatilities are of nominal
 *   returns, applied to real ones, so inflation's own variation (about 1.7% a year in Vanguard's
 *   model) is left out: a little less spread than the markets have.
 * - **The seed** drives xoshiro128** (Blackman and Vigna's 32-bit generator, period 2^128 − 1),
 *   one generator for each path, its state filled by splitmix32 from the seed and the path's
 *   number (createPathRandom); normals by the Box–Muller transform, both of each pair used. A
 *   path draws year by year, stock then bonds then cash. So year y of path p is the same draw
 *   whatever the horizon and however many paths: two plans that differ in when someone dies, or a
 *   run of 500 paths and one of 2000, are compared on the same markets.
 * - **The spending supported at a confidence** is solved on the same paths (common random
 *   numbers), so the answer moves only with the spending: the same scale on spending as
 *   maxSustainableSpending (optional spending, essentials as planned; or all of it when essentials
 *   alone miss the target), bracketed from the deterministic answer (doubled up or halved down),
 *   then halved until the share of paths that succeed is just at the target, to within 0.1% of
 *   the spending (or a dollar). Each of those runs stops at the path's first shortfall, and a
 *   step stops counting once the answer is certain.
 */

/** The age a shortfall is said to come early by: the chance of running out before it is shown beside the chance of any shortfall. */
export const SHORTFALL_EARLY_AGE = 85;

/**
 * Differences between two success rates smaller than this many points are within the noise of a
 * run of {@link SIMULATION_NOISE_PATHS} paths (about two standard errors of a rate near 85%:
 * 2 × √(0.85 × 0.15 / 1000) ≈ 2.3 points); the page says so.
 */
export const SIMULATION_NOISE_POINTS = 2;
export const SIMULATION_NOISE_PATHS = 1_000;

/** Volatility and correlation, the simulation's assumptions beside the return sets' means. */
export interface RetirementReturnRisk {
  /** Standard deviation of a year's return, in percent. */
  volatility_percent: { stock: number; bond: number; cash: number };
  correlation: { stock_bond: number; stock_cash: number; bond_cash: number };
}

export interface RetirementReturnRiskTable extends RetirementReturnRisk {
  /** The day the volatilities are as of, 'YYYY-MM-DD'. */
  as_of: string;
  sources: { label: string; url: string; note: string }[];
}

/**
 * The one table of volatilities and correlations, used with every return set. The volatilities are
 * Vanguard's published medians; the correlations are approximate (no forecaster in the sources
 * publishes them freely), set near the long-run historical figures.
 */
export const RETIREMENT_RETURN_RISK: RetirementReturnRiskTable = {
  as_of: '2026-03-31',
  volatility_percent: { stock: 15.1, bond: 6.2, cash: 1.1 },
  correlation: { stock_bond: 0.1, stock_cash: 0, bond_cash: 0.2 },
  sources: [
    {
      label: 'Vanguard Capital Markets Model forecasts, March 2026',
      url: 'https://www.vanguardsouthamerica.com/en/home/insights/economic-market-outlook/vanguard-capital-markets-model-forecasts-2026',
      note: 'Median 10-year volatility: US equities 15.1%, US aggregate bonds 6.2%, US cash 1.1% (simulations as of March 31, 2026).',
    },
    {
      label: 'J.P. Morgan Long-Term Capital Market Assumptions',
      url: 'https://am.jpmorgan.com/us/en/asset-management/adv/insights/portfolio-insights/ltcma/',
      note: 'Expects the stock–bond correlation to drift higher and turn positive. The correlations here are approximate: stock–bond 0.1, near its long-run average, stock–cash 0, bonds–cash 0.2.',
    },
  ],
};

/** The method in a few sentences, as the page and the projection route say it (FINRA Rule 2214: describe the method and its assumptions). */
export const SIMULATION_METHOD_TEXT =
  'A Monte Carlo simulation: the plan is projected once on each of many market paths. Each year of a path draws a real return for stock, bonds and cash at random, ' +
  'lognormal and correlated, centred so each class’s median return is the return set’s and spread by each class’s volatility. ' +
  'An account holding a mix is kept at its mix each year, so its median grows a little faster than the steady-returns line (about a quarter of a point a year for 60/40 stock and bonds): the classes don’t fall together. ' +
  'Inflation, spending and income stay as planned; only returns vary. ' +
  'The draws come from a seed, so the same seed gives the same run; results vary with each run and over time. The spending supported is solved on the same paths.';

/** A simulation's run: how many paths, the seed, the target confidence (percent), and whether to solve the spending supported at it. */
export interface SimulationOptions {
  paths?: number;
  seed?: number;
  target_success_percent?: number;
  /** Default true. */
  solve_spending?: boolean;
  /** In place of {@link RETIREMENT_RETURN_RISK}: the tests' zero-volatility run. */
  risk?: RetirementReturnRisk;
}

/** Percentiles of a figure across the paths, in cents. */
export interface SimulationPercentiles {
  p10_cents: number;
  p25_cents: number;
  p50_cents: number;
  p75_cents: number;
  p90_cents: number;
}

export interface SimulationBand extends SimulationPercentiles {
  year: number;
}

export interface RetirementSimulation {
  paths: number;
  seed: number;
  target_success_percent: number;
  /** The share of paths (0 to 1) with no shortfall and the ending balance at or above the target. */
  success_rate: number;
  /** The share of paths with a shortfall in any year: a cut to planned spending. */
  shortfall_chance: number;
  /** The total balance at each year's end, today's dollars. */
  bands: SimulationBand[];
  ending_balance: SimulationPercentiles;
  /**
   * When the money runs out, as the first year short: the median (half the paths run out by then)
   * and the 10th percentile (one in ten by then); null when fewer paths than that run out. Each is
   * said as the age then of the first in-plan person alive in that year (deaths are the same on
   * every path: a survivor's age once the first has died), `median_person_uuid` / `p10_person_uuid`.
   */
  depletion: {
    /** The first in-plan person. */
    person_uuid: string | null;
    depleted_share: number;
    median_year: number | null;
    p10_year: number | null;
    median_person_uuid: string | null;
    p10_person_uuid: string | null;
    median_age: number | null;
    p10_age: number | null;
  };
  /**
   * How large and how late the shortfalls are, so a cut of $50 in the last year isn't read like
   * running dry at 78: among the paths with a shortfall, the median of their total short over the
   * plan (today's dollars) and the median first year short (with the age then of the person it is
   * said by, as `depletion`'s); and the share of all paths that first fall short before that person
   * is {@link SHORTFALL_EARLY_AGE}, beside the share short at any age (`shortfall_chance`).
   */
  shortfall: {
    median_total_cents: number | null;
    median_first_year: number | null;
    median_first_person_uuid: string | null;
    median_first_age: number | null;
    before_age_chance: number;
    early_age: number;
  };
  /** The spending supported with the target share of paths succeeding (null when not solved). */
  confidence_spending: SustainableSpending | null;
  /** The return model: the real geometric means each class's draws are centred on, and the risk used. */
  returns: { real_geometric_percent: { stock: number; bond: number; cash: number }; risk: RetirementReturnRisk };
}

// ---------------------------------------------------------------------------
// The generator

/** splitmix32: spreads a 32-bit seed into the generator's state words. */
function splitmix32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x9e3779b9) | 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t ^= t >>> 15;
    t = Math.imul(t, 0x735a2d97);
    return (t ^ (t >>> 15)) >>> 0;
  };
}

const rotl = (x: number, k: number): number => (x << k) | (x >>> (32 - k));

/** xoshiro128**, seeded by splitmix32: uniform numbers in (0, 1), the same sequence for the same seed. */
export function createRandom(seed: number): () => number {
  const fill = splitmix32(seed);
  let a = fill();
  const b = fill();
  const c = fill();
  const d = fill();
  // An all-zero state never leaves zero; splitmix32 can't give four zeros, but be sure.
  if ((a | b | c | d) === 0) a = 1;
  return xoshiro128ss(a, b, c, d);
}

/**
 * The generator for path `path` of a run seeded `seed`: its own stream, so a path's draws don't
 * depend on how many years the paths before it drew. The state comes from splitmix32 over the
 * seed, its first word mixed with the path's number (an odd multiplier, so different paths of one
 * seed start from different splitmix32 seeds), with the seed's own stream folded into two words.
 */
export function createPathRandom(seed: number, path: number): () => number {
  const ofSeed = splitmix32(seed);
  const fill = splitmix32(ofSeed() ^ Math.imul((path | 0) + 1, 0x85ebca6b));
  let a = fill();
  const b = fill();
  const c = fill() ^ ofSeed();
  const d = fill() ^ ofSeed();
  if ((a | b | c | d) === 0) a = 1;
  return xoshiro128ss(a, b, c, d);
}

/** xoshiro128** from its four state words. */
function xoshiro128ss(a0: number, b0: number, c0: number, d0: number): () => number {
  let a = a0;
  let b = b0;
  let c = c0;
  let d = d0;
  return () => {
    const result = Math.imul(rotl(Math.imul(b, 5), 7), 9) >>> 0;
    const t = b << 9;
    c ^= a;
    d ^= b;
    b ^= c;
    a ^= d;
    c ^= t;
    d = rotl(d, 11);
    return (result + 0.5) / 4_294_967_296;
  };
}

/** Standard normals from a uniform source, by Box–Muller, both of each pair used. */
export function createNormal(uniform: () => number): () => number {
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const out = spare;
      spare = null;
      return out;
    }
    const radius = Math.sqrt(-2 * Math.log(uniform()));
    const angle = 2 * Math.PI * uniform();
    spare = radius * Math.sin(angle);
    return radius * Math.cos(angle);
  };
}

/** The lower-triangular Cholesky factor of a symmetric positive-definite matrix; throws when it isn't one. */
export function cholesky(matrix: readonly (readonly number[])[]): number[][] {
  const n = matrix.length;
  const out = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let sum = matrix[i]?.[j] ?? 0;
      for (let k = 0; k < j; k += 1) sum -= (out[i]?.[k] ?? 0) * (out[j]?.[k] ?? 0);
      const row = out[i] as number[];
      if (i === j) {
        if (sum <= 0) throw new Error('The correlation matrix is not positive definite.');
        row[j] = Math.sqrt(sum);
      } else {
        row[j] = sum / (out[j]?.[j] ?? 1);
      }
    }
  }
  return out;
}

/** The log-return σ whose lognormal, with median 1 + g, has a standard deviation of `volatility` (fractions). */
export function lognormalSigma(g: number, volatility: number): number {
  if (volatility <= 0) return 0;
  const m = 1 + g;
  const u = (1 + Math.sqrt(1 + (4 * volatility * volatility) / (m * m))) / 2;
  return Math.sqrt(Math.log(u));
}

/** The classes' real geometric means, as fractions: the return set's nominal returns at the plan's inflation. */
function realMeans(model: RetirementModel): { stock: number; bond: number; cash: number } {
  const returns = settingsReturns(model.settings);
  const i = model.settings.inflation_percent / 100;
  const real = (nominalPercent: number) => (1 + nominalPercent / 100) / (1 + i) - 1;
  return { stock: real(returns.stock_percent), bond: real(returns.bond_percent), cash: real(returns.cash_percent) };
}

/** `paths` × `years` real returns per class, path by path (index path × years + year); a path's years are its own stream's (createPathRandom). */
export interface SimulatedReturns {
  paths: number;
  years: number;
  stock: Float64Array;
  bond: Float64Array;
  cash: Float64Array;
}

/**
 * The paths' returns. `firstYearMonths` is the months of the projection's first year (the rest of
 * its calendar year): that year's draw is for those months, given as the equivalent annual rate.
 */
export function simulateReturns(
  means: { stock: number; bond: number; cash: number },
  risk: RetirementReturnRisk,
  options: { paths: number; years: number; seed: number; firstYearMonths?: number },
): SimulatedReturns {
  const { paths, years } = options;
  const firstT = Math.min(12, Math.max(1, options.firstYearMonths ?? 12)) / 12;
  const g = [means.stock, means.bond, means.cash];
  const v = [risk.volatility_percent.stock / 100, risk.volatility_percent.bond / 100, risk.volatility_percent.cash / 100];
  const mu = g.map((x) => Math.log(1 + x));
  const sigma = g.map((x, k) => lognormalSigma(x, v[k] ?? 0));
  const { stock_bond: sb, stock_cash: sc, bond_cash: bc } = risk.correlation;
  const L = cholesky([
    [1, sb, sc],
    [sb, 1, bc],
    [sc, bc, 1],
  ]);
  const [l0 = [], l1 = [], l2 = []] = L;
  const out = [new Float64Array(paths * years), new Float64Array(paths * years), new Float64Array(paths * years)];
  for (let p = 0; p < paths; p += 1) {
    // Each path its own stream: its years don't move with the horizon or the paths before it.
    const normal = createNormal(createPathRandom(options.seed, p));
    for (let y = 0; y < years; y += 1) {
      const t = y === 0 ? firstT : 1;
      const z0 = normal();
      const z1 = normal();
      const z2 = normal();
      const e = [(l0[0] ?? 0) * z0, (l1[0] ?? 0) * z0 + (l1[1] ?? 0) * z1, (l2[0] ?? 0) * z0 + (l2[1] ?? 0) * z1 + (l2[2] ?? 0) * z2];
      for (let k = 0; k < 3; k += 1) {
        const s = sigma[k] ?? 0;
        // Zero volatility: exactly the mean, not exp(log(1 + g)) − 1's rounding of it.
        const r = s === 0 ? (g[k] ?? 0) : Math.exp(((mu[k] ?? 0) * t + s * Math.sqrt(t) * (e[k] ?? 0)) / t) - 1;
        (out[k] as Float64Array)[p * years + y] = r;
      }
    }
  }
  const [stock = new Float64Array(0), bond = new Float64Array(0), cash = new Float64Array(0)] = out;
  return { paths, years, stock, bond, cash };
}

// ---------------------------------------------------------------------------
// The simulation

/** The p-th percentile (0 to 1) of sorted values, interpolated between ranks; rounded to a cent. */
export function percentileOf(sorted: ArrayLike<number>, p: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const at = (n - 1) * p;
  const low = Math.floor(at);
  const high = Math.min(n - 1, low + 1);
  const a = sorted[low] ?? 0;
  const b = sorted[high] ?? 0;
  return Math.round(a + (b - a) * (at - low));
}

const percentiles = (sorted: ArrayLike<number>): SimulationPercentiles => ({
  p10_cents: percentileOf(sorted, 0.1),
  p25_cents: percentileOf(sorted, 0.25),
  p50_cents: percentileOf(sorted, 0.5),
  p75_cents: percentileOf(sorted, 0.75),
  p90_cents: percentileOf(sorted, 0.9),
});

/** A whole number within [min, max]; `fallback` for one that isn't a number. */
const clampInt = (value: number, min: number, max: number, fallback: number): number =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : Math.min(max, Math.max(min, Math.round(fallback)));

/** Past this many budget lines, a simulation sums the lines that behave alike (collapseSpending). */
export const SPENDING_COLLAPSE_MIN = 100;

/**
 * A model whose budget lines that behave alike (the same fate, change, milestone, inflation class,
 * curve and priority) are one line of their sum: the same spending each year to the cent but for
 * each line's rounding (a cent a line a year at most), at a cost a year of one line per kind, not
 * per item. Only for a model of more than SPENDING_COLLAPSE_MIN lines; a smaller one as it is.
 */
export function collapseSpending(model: RetirementModel): RetirementModel {
  if (model.spending.length <= SPENDING_COLLAPSE_MIN) return model;
  const groups = new Map<string, RetirementModel['spending'][number]>();
  for (const item of model.spending) {
    if (item.fate === 'excluded' || item.monthly_cents === 0) continue;
    const key = JSON.stringify([item.fate, item.change_percent, item.milestone, item.inflation_class, item.follows_curve, item.essential]);
    const group = groups.get(key);
    if (group) group.monthly_cents += item.monthly_cents;
    else groups.set(key, { ...item, budget_item_uuid: `group-${groups.size}`, name: 'Budget lines', milestone: item.milestone });
  }
  return { ...model, spending: [...groups.values()] };
}

/** The plan's market simulation: `options` over the plan's `simulation` settings. */
export function simulateRetirement(input: RetirementModel, options: SimulationOptions = {}): RetirementSimulation {
  // Thousands of budget lines cost a path thousands of lines a year: summed by kind first.
  const model = collapseSpending(input);
  const settings = model.settings.simulation;
  const paths = clampInt(options.paths ?? settings.paths, SIMULATION_PATHS_MIN, SIMULATION_PATHS_MAX, settings.paths);
  const seed = clampInt(options.seed ?? settings.seed, 1, SIMULATION_SEED_MAX, settings.seed);
  const wanted = options.target_success_percent ?? settings.target_success_percent;
  const target = Number.isFinite(wanted) ? Math.min(SIMULATION_TARGET_MAX, Math.max(SIMULATION_TARGET_MIN, wanted)) : settings.target_success_percent;
  const risk = options.risk ?? RETIREMENT_RETURN_RISK;
  const means = realMeans(model);

  const deterministic = projectRetirement(model);
  const years = deterministic.years.length;
  const calendar = deterministic.years.map((y) => y.year);
  const returns = simulateReturns(means, risk, { paths, years, seed, firstYearMonths: deterministic.years[0]?.months ?? 12 });
  const pathOf = (p: number): NonNullable<ProjectionOptions['returns_path']> => ({
    stock: returns.stock.subarray(p * years, (p + 1) * years),
    bond: returns.bond.subarray(p * years, (p + 1) * years),
    cash: returns.cash.subarray(p * years, (p + 1) * years),
  });

  const first = model.people.find((person) => person.in_plan);
  const balances = new Float64Array(paths * years);
  const endings = new Float64Array(paths);
  const depletionYears: number[] = [];
  const shortTotals: number[] = [];
  let successes = 0;
  let shortfalls = 0;
  for (let p = 0; p < paths; p += 1) {
    const run = projectRetirement(model, { returns_path: pathOf(p) });
    if (run.summary.success) successes += 1;
    if (run.summary.depletion_year !== null) {
      shortfalls += 1;
      depletionYears.push(run.summary.depletion_year);
      shortTotals.push(run.summary.total_shortfall_cents);
    }
    endings[p] = run.summary.ending_balance_cents;
    run.years.forEach((row, y) => {
      balances[y * paths + p] = row.total_balance_cents;
    });
  }

  const bands: SimulationBand[] = calendar.map((year, y) => {
    const column = balances.subarray(y * paths, (y + 1) * paths).sort();
    return { year, ...percentiles(column) };
  });
  depletionYears.sort((a, b) => a - b);
  /** The year by which a share `p` of all paths has run out; null when fewer have. */
  const depletionAt = (p: number): number | null => {
    const rank = Math.max(1, Math.ceil(p * paths));
    return rank <= depletionYears.length ? (depletionYears[rank - 1] ?? null) : null;
  };
  /** Who a depletion year is said by: the first in-plan person alive then (the deaths don't vary by path), and their age. */
  const sayer = (year: number | null): { uuid: string | null; age: number | null } => {
    if (year === null || !first) return { uuid: null, age: null };
    const row = deterministic.years.find((y) => y.year === year);
    const living = row?.alive.find((a) => a.alive)?.person_uuid ?? first.uuid;
    const age = row?.ages.find((a) => a.person_uuid === living)?.age_years ?? year - Number(first.birth_date.slice(0, 4));
    return { uuid: living, age };
  };
  // Among the paths that fall short: the median total short and the median first year short.
  const medianOf = (sorted: readonly number[]): number | null => (sorted.length === 0 ? null : (sorted[Math.floor((sorted.length - 1) / 2)] ?? null));
  shortTotals.sort((a, b) => a - b);
  const medianFirst = medianOf(depletionYears);
  const medianFirstSayer = sayer(medianFirst);
  const early = depletionYears.filter((year) => {
    const said = sayer(year);
    return said.age !== null && said.age < SHORTFALL_EARLY_AGE;
  }).length;
  const medianYear = depletionAt(0.5);
  const p10Year = depletionAt(0.1);
  const medianSayer = sayer(medianYear);
  const p10Sayer = sayer(p10Year);

  return {
    paths,
    seed,
    target_success_percent: target,
    success_rate: successes / paths,
    shortfall_chance: shortfalls / paths,
    bands,
    ending_balance: percentiles(endings.sort()),
    depletion: {
      person_uuid: first?.uuid ?? null,
      depleted_share: shortfalls / paths,
      median_year: medianYear,
      p10_year: p10Year,
      median_person_uuid: medianSayer.uuid,
      p10_person_uuid: p10Sayer.uuid,
      median_age: medianSayer.age,
      p10_age: p10Sayer.age,
    },
    shortfall: {
      median_total_cents: medianOf(shortTotals),
      median_first_year: medianFirst,
      median_first_person_uuid: medianFirstSayer.uuid,
      median_first_age: medianFirstSayer.age,
      before_age_chance: early / paths,
      early_age: SHORTFALL_EARLY_AGE,
    },
    confidence_spending: options.solve_spending === false ? null : confidenceSpending(model, paths, pathOf, target),
    returns: {
      real_geometric_percent: { stock: means.stock * 100, bond: means.bond * 100, cash: means.cash * 100 },
      risk,
    },
  };
}

/**
 * The most spending at which at least `target` percent of the paths succeed: the scale searched as
 * maxSustainableSpending searches it, on the same paths each step.
 */
function confidenceSpending(
  model: RetirementModel,
  paths: number,
  pathOf: (p: number) => NonNullable<ProjectionOptions['returns_path']>,
  target: number,
): SustainableSpending {
  const needed = Math.max(1, Math.ceil((target / 100) * paths - 1e-9));
  /** Whether at least `needed` paths succeed at these scales: stops counting once it's certain. */
  const passes = (essential: number, optional: number): boolean => {
    let succeeded = 0;
    let failed = 0;
    for (let p = 0; p < paths; p += 1) {
      const run = projectRetirement(model, { essential_multiplier: essential, optional_multiplier: optional, stop_at_shortfall: true, returns_path: pathOf(p) });
      if (run.summary.success) succeeded += 1;
      else failed += 1;
      if (succeeded >= needed) return true;
      if (failed > paths - needed) return false;
    }
    return succeeded >= needed;
  };
  const run = (essential: number, optional: number) => projectRetirement(model, { essential_multiplier: essential, optional_multiplier: optional });
  const fullYear = Math.ceil(householdRetirementMonthIndex(model) / 12);
  const reportYear = (years: readonly ProjectionYear[]): ProjectionYear | undefined => spendingReportRow(years, fullYear, null);
  /** The answer at a scale: the spending a month in the year it is read in, and that year (spendingReportRow). */
  const answerAt = (essential: number, optional: number, scope: SustainableSpending['scope']): { monthly: number; year: number | null } => {
    const row = spendingReportRow(run(essential, optional).years, fullYear, scope);
    return { monthly: row && row.months > 0 ? Math.round(row.spending.total_cents / row.months) : 0, year: row?.year ?? null };
  };
  const peak = (years: readonly ProjectionYear[]): number => years.reduce((most, row) => Math.max(most, row.spending.total_cents), 0);
  const deterministic = maxSustainableSpending(model);
  const guessFor = (scope: SustainableSpending['scope']): number => (deterministic.achievable && deterministic.scope === scope ? deterministic.multiplier : 1);
  const optionalAtOne = run(0, 1);
  const year = reportYear(optionalAtOne.years)?.year ?? null;
  const optionalPeak = peak(optionalAtOne.years);

  /**
   * The largest scale `test` passes, given it passes 0: bracketed from `guess` (the deterministic
   * answer, usually within a factor of two), doubling up or halving down, then halved to 0.1% of
   * the spending (or a dollar).
   */
  const searchMax = (test: (scale: number) => boolean, spendAtOne: number, guess: number): { scale: number; capped: boolean } => {
    // No spending to scale: any scale is the same plan.
    if (spendAtOne <= 0) return { scale: 1, capped: false };
    const start = Number.isFinite(guess) && guess > 0 ? Math.min(guess, 2 ** 30) : 1;
    let low = 0;
    let high = start;
    if (test(start)) {
      low = start;
      high = start * 2;
      while (test(high)) {
        low = high;
        if (high >= 2 ** 30) return { scale: low, capped: true };
        high *= 2;
      }
    } else {
      for (;;) {
        const half = high / 2;
        if (half * spendAtOne <= 100) break;
        if (test(half)) {
          low = half;
          break;
        }
        high = half;
      }
    }
    for (let i = 0; i < 60 && (high - low) * spendAtOne > Math.max(100, 0.001 * low * spendAtOne); i += 1) {
      const middle = (low + high) / 2;
      if (test(middle)) low = middle;
      else high = middle;
    }
    return { scale: low, capped: false };
  };

  if (optionalPeak > 0 && passes(1, 0)) {
    const { scale, capped } = searchMax((m) => passes(1, m), optionalPeak, guessFor('optional'));
    const at = answerAt(1, scale, 'optional');
    return { scope: 'optional', multiplier: scale, monthly_spending_cents: at.monthly, year: at.year ?? year, achievable: true, capped };
  }
  if (!passes(0, 0)) return { scope: 'all', multiplier: 0, monthly_spending_cents: 0, year, achievable: false, capped: false };
  const { scale, capped } = searchMax((m) => passes(m, m), peak(run(1, 1).years), guessFor('all'));
  const at = answerAt(scale, scale, 'all');
  return { scope: 'all', multiplier: scale, monthly_spending_cents: at.monthly, year: at.year ?? year, achievable: true, capped };
}
