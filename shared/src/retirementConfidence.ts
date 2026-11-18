import { addMonthsToDay, monthIndexOf } from './retirementDates.js';
import { earliestRetirement, personWorks, projectRetirement, type ProjectionOptions } from './retirementEngine.js';
import type { EarliestRetirement, RetirementModel, RetirementModelPerson } from './retirementModel.js';
import { SIMULATION_PATHS_MIN, SIMULATION_TARGET_MAX, SIMULATION_TARGET_MIN, settingsReturns } from './retirementSettings.js';
import { RETIREMENT_RETURN_RISK, collapseSpending, simulateReturns, type RetirementReturnRisk } from './retirementSimulation.js';
import { deathMonthIndex } from './retirementSocialSecurity.js';
import { SIMULATION_WORK_BUDGET, simulationPathWork } from './retirementLimits.js';

/**
 * The headline's answer: the earliest retirement at the plan's target confidence (its
 * `simulation.target_success_percent`, 85% unless set), so the date a household reads first is
 * one the plan holds on that share of market paths, not on steady median returns alone.
 *
 * - **Per person:** each working person's earliest retirement month with the others at their
 *   planned ages, as the steady-returns solver (earliestRetirement) asks it.
 * - **Both retire (joint):** with two or more working people, the earliest month at which all of
 *   them retire together, the same month: the household's date.
 *
 * The method: the market paths are drawn once (simulateReturns, the plan's seed) and every
 * candidate month is judged on the same paths (common random numbers), so the answer moves only
 * with the month. A candidate passes when at least the target share of paths succeeds (each run
 * stopping at its first shortfall, and the count stopping once the outcome is certain). The month
 * is found by bisection between the person's age today (or the plan's start) and 75, so it
 * assumes that retiring later never hurts at the target: a plan whose spending ends at
 * retirement can break that, and the answer is then a month that holds, not always the earliest.
 * The steady-returns answer, solved by its own scan, starts the search.
 *
 * The cost is bounded by the server's work budget ({@link CONFIDENCE_WORK_BUDGET}): fewer paths
 * for a large plan, and none at all below SIMULATION_PATHS_MIN, when the answer falls back to the
 * steady-returns dates (`basis: 'steady_returns'`), said as such.
 */

/**
 * At most this many paths a candidate month (the plan's own paths, the seed's first ones: the same
 * markets as its simulation's). The noise of a rate near 85% is then about ±2 points (one standard
 * error), a few months of the date either way. Measured on a couple's 49-year plan of 30 budget
 * lines: about 1.9 s at 300 paths, against 4.1 s at 629 (the budget's) and 3.2 s at 500; every
 * projection answer and the page's headline pay it, so it is kept near the 2 s a typical plan may add.
 */
export const CONFIDENCE_PATHS_MAX = 300;

/**
 * The work the confidence solve may do, in simulationPathWork units: two simulation runs' budget.
 * It bounds a large plan (fewer paths, or the steady-returns fallback); a typical one is held to
 * CONFIDENCE_PATHS_MAX first.
 */
export const CONFIDENCE_WORK_BUDGET = 2 * SIMULATION_WORK_BUDGET;

/** The latest age the solvers look to, in months (75). */
const LATEST_MONTHS = 75 * 12;

export interface ConfidenceEarliest {
  person_uuid: string;
  /** Null when no month to 75 holds at the target. */
  age_months: number | null;
  date: string | null;
}

/** Everyone who works retiring in one month: the month ('YYYY-MM-01'), and each person's age then. */
export interface JointRetirement {
  date: string | null;
  people: { person_uuid: string; age_months: number | null }[];
}

export interface RetirementConfidence {
  /** `simulation`: solved on the paths; `steady_returns`: the plan was too large to simulate, so these are the steady-returns dates. */
  basis: 'simulation' | 'steady_returns';
  target_success_percent: number;
  /** The paths each candidate was judged on (0 on the steady-returns basis). */
  paths: number;
  seed: number;
  /** The plan as planned: the share of the paths that succeed (null on the steady-returns basis). */
  success_rate: number | null;
  earliest: ConfidenceEarliest[];
  /** With two or more working people; else null. */
  joint: JointRetirement | null;
  /** The same questions at steady median returns: the secondary line. */
  steady: { earliest: EarliestRetirement[]; joint: JointRetirement | null };
}

export interface ConfidenceOptions {
  paths?: number;
  seed?: number;
  target_success_percent?: number;
  /** In place of {@link CONFIDENCE_WORK_BUDGET} (a test's smaller one). */
  work_budget?: number;
  risk?: RetirementReturnRisk;
}

const pad = (n: number): string => String(n).padStart(2, '0');
const monthDate = (index: number): string => `${String(Math.floor(index / 12)).padStart(4, '0')}-${pad((index % 12) + 1)}-01`;

/** A model with these people's retirement ages in place of theirs. */
function withRetirementAges(model: RetirementModel, ages: ReadonlyMap<string, number>): RetirementModel {
  return { ...model, people: model.people.map((p) => (ages.has(p.uuid) ? { ...p, retirement_age_months: ages.get(p.uuid) ?? p.retirement_age_months } : p)) };
}

/** The least of lo..hi that `holds`, given hi holds and lo doesn't (bisection, whole months). */
function bisect(lo: number, hi: number, holds: (x: number) => boolean): number {
  let low = lo;
  let high = hi;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (holds(middle)) high = middle;
    else low = middle;
  }
  return high;
}

/**
 * The first of from..to (whole months) that `holds`, by the steady solver's scan: a year apart,
 * then month by month back from the first year that holds; null when none does.
 */
function scan(from: number, to: number, holds: (x: number) => boolean): number | null {
  let failed: number | null = null;
  for (let x = from; ; x = Math.min(x + 12, to)) {
    if (holds(x)) {
      for (let m = failed === null ? x : failed + 1; m < x; m += 1) if (holds(m)) return m;
      return x;
    }
    if (x >= to) return null;
    failed = x;
  }
}

/** The month range a joint retirement is searched in: the plan's start to the month the last working person is 75. */
function jointRange(model: RetirementModel, working: readonly RetirementModelPerson[]): { from: number; to: number } {
  const start = monthIndexOf(model.start_date);
  const to = Math.max(start, ...working.map((p) => monthIndexOf(p.birth_date) + LATEST_MONTHS));
  return { from: start, to };
}

const jointAnswer = (working: readonly RetirementModelPerson[], month: number | null): JointRetirement => ({
  date: month === null ? null : monthDate(month),
  people: working.map((p) => ({ person_uuid: p.uuid, age_months: month === null ? null : month - monthIndexOf(p.birth_date) })),
});

const jointAges = (working: readonly RetirementModelPerson[], month: number): Map<string, number> =>
  new Map(working.map((p) => [p.uuid, Math.max(0, month - monthIndexOf(p.birth_date))]));

/** The steady-returns joint answer: the first month all working people can retire together, by the scan. */
export function steadyJointRetirement(model: RetirementModel): JointRetirement | null {
  const working = model.people.filter((p) => personWorks(model, p) && deathMonthIndex(p) > monthIndexOf(model.start_date));
  if (working.length < 2) return null;
  const { from, to } = jointRange(model, working);
  const holds = (month: number): boolean => projectRetirement(withRetirementAges(model, jointAges(working, month)), { stop_at_shortfall: true }).summary.success;
  return jointAnswer(working, scan(from, to, holds));
}

/** The target share, in percent, a plan is judged at: the one asked for, else the plan's own, within the settings' bounds. */
export function confidenceTarget(model: RetirementModel, wanted?: number): number {
  const own = model.settings.simulation.target_success_percent;
  const asked = wanted ?? own;
  return Number.isFinite(asked) ? Math.min(SIMULATION_TARGET_MAX, Math.max(SIMULATION_TARGET_MIN, asked)) : own;
}

/** The paths of `paths` that must succeed for a plan to hold at `target` percent (at least one). */
export const pathsNeeded = (target: number, paths: number): number => Math.max(1, Math.ceil((target / 100) * paths - 1e-9));

/** A model's market paths, drawn once: each variant of it is judged on the same paths (common random numbers). */
export interface PathJudge {
  paths: number;
  /** How many of the paths a variant succeeds on (each run stopping at its first shortfall). */
  succeeded: (variant: RetirementModel) => number;
  /** Whether at least `needed` paths succeed: stops counting once it's certain. */
  holds: (variant: RetirementModel, needed: number) => boolean;
}

/**
 * The paths a model's variants are judged on: the plan's seed, its return set's real returns and
 * `risk`, `paths` of them (the seed's first ones: the same markets as its simulation's). The
 * variants must keep the model's horizon (its people's planning and death ages).
 */
export function pathJudge(model: RetirementModel, paths: number, seed: number, risk: RetirementReturnRisk): PathJudge {
  const base = projectRetirement(model);
  const years = base.years.length;
  const returnsOf = settingsReturns(model.settings);
  const real = (nominal: number) => (1 + nominal / 100) / (1 + model.settings.inflation_percent / 100) - 1;
  const returns = simulateReturns(
    { stock: real(returnsOf.stock_percent), bond: real(returnsOf.bond_percent), cash: real(returnsOf.cash_percent) },
    risk,
    { paths, years, seed, firstYearMonths: base.years[0]?.months ?? 12 },
  );
  const pathOf = (p: number): NonNullable<ProjectionOptions['returns_path']> => ({
    stock: returns.stock.subarray(p * years, (p + 1) * years),
    bond: returns.bond.subarray(p * years, (p + 1) * years),
    cash: returns.cash.subarray(p * years, (p + 1) * years),
  });
  const succeedsOn = (variant: RetirementModel, p: number): boolean => projectRetirement(variant, { stop_at_shortfall: true, returns_path: pathOf(p) }).summary.success;
  return {
    paths,
    succeeded: (variant) => {
      let count = 0;
      for (let p = 0; p < paths; p += 1) if (succeedsOn(variant, p)) count += 1;
      return count;
    },
    holds: (variant, needed) => {
      let succeeded = 0;
      let failed = 0;
      for (let p = 0; p < paths; p += 1) {
        if (succeedsOn(variant, p)) succeeded += 1;
        else failed += 1;
        if (succeeded >= needed) return true;
        if (failed > paths - needed) return false;
      }
      return succeeded >= needed;
    },
  };
}

/** The earliest retirement at the plan's target confidence, per working person and together; see the header. */
export function retirementConfidence(input: RetirementModel, options: ConfidenceOptions = {}): RetirementConfidence {
  const model = collapseSpending(input);
  const settings = model.settings.simulation;
  const target = confidenceTarget(model, options.target_success_percent);
  const seed = options.seed ?? settings.seed;
  const steady = { earliest: earliestRetirement(input), joint: steadyJointRetirement(input) };
  const startIndex = monthIndexOf(model.start_date);
  const working = model.people.filter((p) => personWorks(model, p));
  const livingWorkers = working.filter((p) => deathMonthIndex(p) > startIndex);
  const joint = livingWorkers.length >= 2;

  // The work: about a full path's work a path for each search, measured (a bisection's dozen
  // candidates mostly stop early: at a path's first shortfall, or once the count is certain), at
  // most the budget.
  const searches = working.length + (joint ? 1 : 0) + 1;
  const budget = options.work_budget ?? CONFIDENCE_WORK_BUDGET;
  const affordable = Math.floor(budget / (simulationPathWork(model) * searches));
  const paths = Math.min(Math.max(1, Math.round(options.paths ?? settings.paths)), CONFIDENCE_PATHS_MAX, affordable);
  if (paths < SIMULATION_PATHS_MIN) {
    return {
      basis: 'steady_returns',
      target_success_percent: target,
      paths: 0,
      seed,
      success_rate: null,
      earliest: steady.earliest.map((e) => ({ person_uuid: e.person_uuid, age_months: e.age_months, date: e.date })),
      joint: steady.joint,
      steady,
    };
  }

  const judge = pathJudge(model, paths, seed, options.risk ?? RETIREMENT_RETURN_RISK);
  const needed = pathsNeeded(target, paths);
  /** Whether at least the target share of paths succeeds for a model: stops counting once it's certain. */
  const holds = (variant: RetirementModel): boolean => judge.holds(variant, needed);
  const planSucceeded = judge.succeeded(model);

  /** The least month from..to that holds, starting from the steady answer when there is one. */
  const search = (from: number, to: number, steadyAt: number | null, at: (x: number) => boolean): number | null => {
    if (to < from || !at(to)) return null;
    let lo = from;
    let hi = to;
    if (steadyAt !== null && steadyAt > from && steadyAt < to) {
      if (at(steadyAt)) hi = steadyAt;
      else lo = steadyAt;
    }
    if (lo === from && at(from)) return from;
    return bisect(lo, hi, at);
  };

  const earliest: ConfidenceEarliest[] = working.map((person) => {
    if (deathMonthIndex(person) <= startIndex) return { person_uuid: person.uuid, age_months: null, date: null };
    const today = Math.max(0, startIndex - monthIndexOf(person.birth_date));
    const latest = Math.max(today, LATEST_MONTHS);
    const steadyAge = steady.earliest.find((e) => e.person_uuid === person.uuid)?.age_months ?? null;
    const age = search(today, latest, steadyAge, (months) => holds(withRetirementAges(model, new Map([[person.uuid, months]]))));
    return { person_uuid: person.uuid, age_months: age, date: age === null ? null : addMonthsToDay(person.birth_date, age) };
  });

  let jointResult: JointRetirement | null = null;
  if (joint) {
    const { from, to } = jointRange(model, livingWorkers);
    const steadyDate = steady.joint?.date ?? null;
    const month = search(from, to, steadyDate === null ? null : monthIndexOf(steadyDate), (m) => holds(withRetirementAges(model, jointAges(livingWorkers, m))));
    jointResult = jointAnswer(livingWorkers, month);
  }

  return { basis: 'simulation', target_success_percent: target, paths, seed, success_rate: planSucceeded / paths, earliest, joint: jointResult, steady };
}
