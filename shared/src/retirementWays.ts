import { monthIndexOf } from './retirementDates.js';
import { householdRetirementMonthIndex, personWorks, projectRetirement, spendingReportRow } from './retirementEngine.js';
import { CONFIDENCE_PATHS_MAX, CONFIDENCE_WORK_BUDGET, confidenceTarget, pathJudge, pathsNeeded } from './retirementConfidence.js';
import { claimingPeople } from './retirementClaiming.js';
import { SIMULATION_PATHS_MIN } from './retirementSettings.js';
import { RETIREMENT_RETURN_RISK, collapseSpending, type RetirementReturnRisk } from './retirementSimulation.js';
import { simulationPathWork } from './retirementLimits.js';
import { deathMonthIndex } from './retirementSocialSecurity.js';
import { fullRetirementAgeMonths } from './socialSecurity.js';
import type { ProjectionYear, RetirementModel, RetirementModelCashFlow, RetirementModelPerson } from './retirementModel.js';

/**
 * When the plan as set doesn't hold at its target confidence: where it runs short, and ways to
 * get there, each on its own (the Overview's "doesn't hold" section). And, whether it holds or
 * not, the earliest ages that hold with everyone's retirement moved by the same months (the
 * band's "Earliest that holds").
 *
 * Every way is judged on the same market paths (retirementConfidence's: the plan's seed, the
 * seed's first paths, common random numbers), so the answers move only with the lever. The paths
 * are bounded by the work budget, and below SIMULATION_PATHS_MIN the answers fall back to steady
 * returns (`basis: 'steady_returns'`, `rate` null).
 *
 * The levers are what-ifs on the model, never saved:
 * - **Save more a year** until the household's retirement: an untaxed income of that amount a
 *   year to then. In the engine that is the same as spending that much less while working: the
 *   year's surplus grows by it and is saved, as every surplus is.
 * - **Spend less a month** in retirement: an untaxed income of that amount a month from the
 *   household's retirement on (the same as that much less spending, while there is that much).
 * - **Savings needed**: a one-time untaxed lump at the first retirement.
 * Each amount is the least, on a round step, that holds; the searches assume more never hurts.
 */

export interface WayAnswer {
  /** The share of the solver's paths that hold (null on the steady-returns basis). */
  rate: number | null;
  /** Holds at the target (on the steady-returns basis: the steady projection succeeds). */
  holds: boolean;
}

export interface RetirementWays {
  basis: 'simulation' | 'steady_returns';
  /** The paths each answer is judged on (0 on the steady-returns basis). */
  paths: number;
  seed: number;
  target_success_percent: number;
  /** The plan as set, on the solver's paths. */
  planned: WayAnswer;
  /**
   * Every working in-plan person's planned retirement moved by the same months (negative: sooner),
   * each held between their age today and 75 (or their planned age, when later): the least move
   * that holds. Null when none does, or no one works.
   */
  earliest: (WayAnswer & { shift_months: number; people: { person_uuid: string; age_months: number }[] }) | null;
  /** Save this much more a year until the household's retirement (`until_year`, its year). Null when the plan holds or no amount up to the salaries does. */
  save_more: (WayAnswer & { annual_cents: number; until_year: number }) | null;
  /** Spend this much less a month in retirement, from `from_monthly_cents` a month in `year` (the first whole year of the household's retirement). */
  spend_less: (WayAnswer & { monthly_cents: number; from_monthly_cents: number; year: number }) | null;
  /** The least share of both that holds together. */
  mix: (WayAnswer & { annual_cents: number; monthly_cents: number }) | null;
  /** Everyone who can still claim claiming at 70, the rest as planned; answered whether it holds or not. */
  claim_at_70: (WayAnswer & { person_uuids: string[] }) | null;
  /** Where it runs short, from the steady projection as planned. */
  shortfall: {
    first_retirement: { person_uuid: string; year: number; age_years: number } | null;
    gap: { from_year: number; to_year: number; years: number; claim: { person_uuid: string; year: number; age_years: number } } | null;
    /** The gap's whole years' averages a year: spending + taxes − income + other = drawn, exactly. */
    drawn: { years: number; drawn_cents: number; spending_cents: number; taxes_cents: number; income_cents: number; other_cents: number } | null;
    needed: { year: number; projected_cents: number; needed_cents: number; short_cents: number } | null;
  };
}

export interface WaysOptions {
  paths?: number;
  seed?: number;
  /** In place of CONFIDENCE_WORK_BUDGET (a test's smaller one). */
  work_budget?: number;
  risk?: RetirementReturnRisk;
}

/** The latest age the solvers move a retirement to, in months (75). */
const LATEST_MONTHS = 75 * 12;
const CLAIM_AT_70 = 70 * 12;

/** The steps the amounts are found to: $100 a year, $10 a month, $1,000 of savings. */
export const WAYS_SAVE_STEP_CENTS = 10_000;
export const WAYS_SPEND_STEP_CENTS = 1_000;
export const WAYS_LUMP_STEP_CENTS = 100_000;

/** Bisection's searches: about this many full paths' work each, for the budget. */
const WAYS_SEARCHES = 6;

/** A what-if income: untaxed, in today's dollars, the household's (no owner). Its uuid says it is the solver's. */
const income = (uuid: string, kind: RetirementModelCashFlow['kind'], over: Pick<RetirementModelCashFlow, 'amount_cents' | 'frequency' | 'start' | 'end'>): RetirementModelCashFlow => ({
  uuid,
  name: 'What-if',
  direction: 'income',
  kind,
  every_n_years: null,
  inflation_class: 'general',
  cola_percent: null,
  essential: true,
  owner_person_uuid: null,
  taxable: false,
  survivor_percent: null,
  ...over,
});

const withFlows = (model: RetirementModel, flows: readonly RetirementModelCashFlow[]): RetirementModel => ({ ...model, cash_flows: [...model.cash_flows, ...flows] });

/** Saving `annual` more a year until the household's retirement (the same, to the engine, as spending that much less). */
export const saveMoreFlow = (annual: number): RetirementModelCashFlow =>
  income('ways-save-more', 'other', { amount_cents: annual, frequency: 'annual', start: { kind: 'now' }, end: { kind: 'retirement', person_uuid: null } });

/** Spending `monthly` less a month from the household's retirement. */
export const spendLessFlow = (monthly: number): RetirementModelCashFlow =>
  income('ways-spend-less', 'other', { amount_cents: monthly, frequency: 'monthly', start: { kind: 'retirement', person_uuid: null }, end: { kind: 'never' } });

/** `cents` more savings at a person's retirement. */
export const lumpFlow = (cents: number, personUuid: string): RetirementModelCashFlow =>
  income('ways-needed', 'windfall', { amount_cents: cents, frequency: 'once', start: { kind: 'retirement', person_uuid: personUuid }, end: null });

/** The least whole n in 1..max with `holds(n)`, given holds(max); holds(0) is taken as false. */
function leastHolding(max: number, holds: (n: number) => boolean): number {
  let low = 0;
  let high = max;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (holds(middle)) high = middle;
    else low = middle;
  }
  return high;
}

/** The judge a solve uses: on the paths, or at steady returns when the plan is too large to simulate. */
interface Judge {
  basis: 'simulation' | 'steady_returns';
  paths: number;
  seed: number;
  target: number;
  holds: (variant: RetirementModel) => boolean;
  answer: (variant: RetirementModel) => WayAnswer;
}

function makeJudge(model: RetirementModel, options: WaysOptions, searches: number): Judge {
  const settings = model.settings.simulation;
  const target = confidenceTarget(model);
  const seed = options.seed ?? settings.seed;
  const budget = options.work_budget ?? CONFIDENCE_WORK_BUDGET;
  const affordable = Math.floor(budget / (simulationPathWork(model) * searches));
  const paths = Math.min(Math.max(1, Math.round(options.paths ?? settings.paths)), CONFIDENCE_PATHS_MAX, affordable);
  if (paths < SIMULATION_PATHS_MIN) {
    const steady = (variant: RetirementModel): boolean => projectRetirement(variant, { stop_at_shortfall: true }).summary.success;
    return { basis: 'steady_returns', paths: 0, seed, target, holds: steady, answer: (variant) => ({ rate: null, holds: steady(variant) }) };
  }
  const judge = pathJudge(model, paths, seed, options.risk ?? RETIREMENT_RETURN_RISK);
  const needed = pathsNeeded(target, paths);
  return {
    basis: 'simulation',
    paths,
    seed,
    target,
    holds: (variant) => judge.holds(variant, needed),
    answer: (variant) => {
      const succeeded = judge.succeeded(variant);
      return { rate: succeeded / paths, holds: succeeded >= needed };
    },
  };
}

/** A model with each person's claim age in place of theirs. */
const withClaims = (model: RetirementModel, claims: ReadonlyMap<string, number>): RetirementModel => ({
  ...model,
  people: model.people.map((p) => (claims.has(p.uuid) ? { ...p, ss_claim_age_months: claims.get(p.uuid) ?? p.ss_claim_age_months } : p)),
});

/** The people who can still claim (claimingPeople), with Social Security on. */
const claimers = (model: RetirementModel) => (model.settings.social_security_enabled === false ? [] : claimingPeople(model));

interface Mover {
  person: RetirementModelPerson;
  planned: number;
  low: number;
  high: number;
}

/** The working people a shift moves: in the plan, working, alive at the start; each held between their age today and 75 (or their plan, when later). */
function shiftable(model: RetirementModel): Mover[] {
  const start = monthIndexOf(model.start_date);
  return model.people
    // A planned retirement already past (the plan saved years ago) is a retirement that happened:
    // not one to move, nor the first retirement the gap is counted from.
    .filter((p) => personWorks(model, p) && deathMonthIndex(p) > start && p.retirement_age_months !== null && monthIndexOf(p.birth_date) + p.retirement_age_months >= start)
    .map((person) => {
      const planned = person.retirement_age_months ?? 0;
      const low = Math.max(0, start - monthIndexOf(person.birth_date));
      return { person, planned, low, high: Math.max(LATEST_MONTHS, planned, low) };
    });
}

const shiftedAges = (movers: readonly Mover[], shift: number) =>
  movers.map((p) => ({ person_uuid: p.person.uuid, age_months: Math.min(p.high, Math.max(p.low, p.planned + shift)) }));

const withAges = (model: RetirementModel, ages: readonly { person_uuid: string; age_months: number }[]): RetirementModel => {
  const byUuid = new Map(ages.map((a) => [a.person_uuid, a.age_months]));
  return { ...model, people: model.people.map((p) => (byUuid.has(p.uuid) ? { ...p, retirement_age_months: byUuid.get(p.uuid) ?? p.retirement_age_months } : p)) };
};

type Shortfall = Omit<RetirementWays['shortfall'], 'needed'> & { projected: { year: number; cents: number } | null };

/** Where it runs short, from the steady projection as planned (the page's own: the model as given). */
function shortfallOf(input: RetirementModel): Shortfall {
  const years = projectRetirement(input).years;
  const first = shiftable(input)
    .map((p) => ({ p, index: monthIndexOf(p.person.birth_date) + p.planned }))
    .sort((a, b) => a.index - b.index)[0];
  if (!first) return { first_retirement: null, gap: null, drawn: null, projected: null };
  const firstRetirement = { person_uuid: first.p.person.uuid, year: Math.floor(first.index / 12), age_years: Math.floor(first.p.planned / 12) };
  const before = years.find((y) => y.year === firstRetirement.year - 1);
  const startBalance = input.accounts.filter((a) => a.included).reduce((sum, a) => sum + Math.max(0, a.balance_cents), 0);
  const projected = { year: firstRetirement.year, cents: before ? before.total_balance_cents : startBalance };
  const ssRow = years.find((y) => y.income.social_security_cents > 0);
  const claimant = ssRow?.social_security_by_person.find((s) => s.total_cents > 0);
  const claimAge = ssRow?.ages.find((a) => a.person_uuid === claimant?.person_uuid)?.age_years;
  if (!ssRow || !claimant || claimAge === undefined || ssRow.year <= firstRetirement.year) return { first_retirement: firstRetirement, gap: null, drawn: null, projected };
  const gap = {
    from_year: firstRetirement.year,
    to_year: ssRow.year - 1,
    years: ssRow.year - firstRetirement.year,
    claim: { person_uuid: claimant.person_uuid, year: ssRow.year, age_years: claimAge },
  };
  const whole = years.filter((y) => y.year >= gap.from_year && y.year <= gap.to_year && y.months === 12);
  if (whole.length === 0) return { first_retirement: firstRetirement, gap, drawn: null, projected };
  const average = (of: (y: ProjectionYear) => number) => Math.round(whole.reduce((sum, y) => sum + of(y), 0) / whole.length);
  const drawnCents = average((y) => y.withdrawals_total_cents);
  const spending = average((y) => y.spending.total_cents);
  const taxes = average((y) => y.taxes_cents);
  const incomeCents = average((y) => y.income.total_cents);
  return {
    first_retirement: firstRetirement,
    gap,
    drawn: { years: whole.length, drawn_cents: drawnCents, spending_cents: spending, taxes_cents: taxes, income_cents: incomeCents, other_cents: drawnCents - spending - taxes + incomeCents },
    projected,
  };
}

/** The least move of everyone's retirement that holds; see RetirementWays.earliest. */
function earliestShift(model: RetirementModel, judge: Judge, plannedHolds: boolean): RetirementWays['earliest'] {
  const movers = shiftable(model);
  if (movers.length === 0) return null;
  const low = Math.min(...movers.map((p) => p.low - p.planned));
  const high = Math.max(...movers.map((p) => p.high - p.planned), 0);
  const holdsAt = (shift: number) => judge.holds(withAges(model, shiftedAges(movers, shift)));
  if (!holdsAt(high)) return null;
  let lo = low;
  let hi = high;
  // The plan as set starts the search: it holds (search below it), or it doesn't (above).
  if (low < 0 && high > 0) {
    if (plannedHolds) hi = 0;
    else lo = 0;
  }
  const found = lo === low && holdsAt(low) ? low : lo + leastHolding(hi - lo, (n) => holdsAt(lo + n));
  const people = shiftedAges(movers, found);
  return { shift_months: found, people, ...judge.answer(withAges(model, people)) };
}

/** Where the plan runs short and ways to get there; see the header. */
export function retirementWays(input: RetirementModel, options: WaysOptions = {}): RetirementWays {
  const model = collapseSpending(input);
  const judge = makeJudge(model, options, WAYS_SEARCHES);
  const planned = judge.answer(model);
  const { projected, ...short } = shortfallOf(input);
  const earliest = earliestShift(model, judge, planned.holds);

  // Claim at 70: whether it holds or not.
  const claiming = claimers(model).filter((p) => p.min_claim_age_months <= CLAIM_AT_70);
  const claimAt70: RetirementWays['claim_at_70'] =
    claiming.length === 0
      ? null
      : { person_uuids: claiming.map((p) => p.person_uuid), ...judge.answer(withClaims(model, new Map(claiming.map((p) => [p.person_uuid, CLAIM_AT_70])))) };

  const always = { basis: judge.basis, paths: judge.paths, seed: judge.seed, target_success_percent: judge.target, planned, earliest, claim_at_70: claimAt70 };
  if (planned.holds) return { ...always, save_more: null, spend_less: null, mix: null, shortfall: { ...short, needed: null } };

  // Save more a year until the household's retirement, up to the salaries and up to what the
  // household spends a year while working: the year's surplus is saved already, so more saving
  // is spending less (the way says so), and no one can spend less than nothing.
  const retireIndex = householdRetirementMonthIndex(model);
  const working = retireIndex > monthIndexOf(model.start_date);
  const salaries = model.people.filter((p) => personWorks(model, p)).reduce((sum, p) => sum + p.annual_salary_cents, 0);
  const plannedYears = projectRetirement(model).years;
  const workingYear = plannedYears.find((y) => y.months === 12 && (y.year + 1) * 12 <= retireIndex) ?? plannedYears.find((y) => y.months > 0);
  const spentWorking = workingYear ? Math.round((workingYear.spending.total_cents * 12) / workingYear.months) : salaries;
  const saveSteps = Math.floor(Math.min(salaries, spentWorking) / WAYS_SAVE_STEP_CENTS);
  const saveModel = (steps: number) => withFlows(model, [saveMoreFlow(steps * WAYS_SAVE_STEP_CENTS)]);
  const saveFound = working && saveSteps > 0 && judge.holds(saveModel(saveSteps)) ? leastHolding(saveSteps, (n) => judge.holds(saveModel(n))) : null;
  const saveMore: RetirementWays['save_more'] =
    saveFound === null ? null : { annual_cents: saveFound * WAYS_SAVE_STEP_CENTS, until_year: Math.floor(retireIndex / 12), ...judge.answer(saveModel(saveFound)) };

  // Spend less a month in retirement, up to all of it.
  const row = spendingReportRow(plannedYears, Math.ceil(retireIndex / 12), null);
  const fromMonthly = row && row.months > 0 ? Math.round(row.spending.total_cents / row.months) : 0;
  const spendSteps = Math.ceil(fromMonthly / WAYS_SPEND_STEP_CENTS);
  const spendModel = (steps: number) => withFlows(model, [spendLessFlow(steps * WAYS_SPEND_STEP_CENTS)]);
  const spendFound = row && spendSteps > 0 && judge.holds(spendModel(spendSteps)) ? leastHolding(spendSteps, (n) => judge.holds(spendModel(n))) : null;
  const spendLess: RetirementWays['spend_less'] =
    spendFound === null || !row
      ? null
      : { monthly_cents: spendFound * WAYS_SPEND_STEP_CENTS, from_monthly_cents: fromMonthly, year: row.year, ...judge.answer(spendModel(spendFound)) };

  // A mix: the least share of both, in whole percent, each rounded up to its step.
  let mix: RetirementWays['mix'] = null;
  if (saveMore && spendLess) {
    const amounts = (percent: number) => ({
      annual: Math.ceil((saveMore.annual_cents * percent) / 100 / WAYS_SAVE_STEP_CENTS) * WAYS_SAVE_STEP_CENTS,
      monthly: Math.ceil((spendLess.monthly_cents * percent) / 100 / WAYS_SPEND_STEP_CENTS) * WAYS_SPEND_STEP_CENTS,
    });
    const mixModel = (percent: number) => {
      const a = amounts(percent);
      return withFlows(model, [saveMoreFlow(a.annual), spendLessFlow(a.monthly)]);
    };
    const percent = leastHolding(100, (p) => judge.holds(mixModel(p)));
    const a = amounts(percent);
    mix = { annual_cents: a.annual, monthly_cents: a.monthly, ...judge.answer(mixModel(percent)) };
  }

  // The savings needed at the first retirement: the least lump then that holds, doubled to bound it ($1 billion at most).
  let needed: RetirementWays['shortfall']['needed'] = null;
  const first = short.first_retirement;
  if (first && projected) {
    const lumpHolds = (steps: number) => judge.holds(withFlows(model, [lumpFlow(steps * WAYS_LUMP_STEP_CENTS, first.person_uuid)]));
    let bound = 100;
    while (bound <= 1_000_000 && !lumpHolds(bound)) bound *= 2;
    if (bound <= 1_000_000) {
      const lump = leastHolding(bound, lumpHolds) * WAYS_LUMP_STEP_CENTS;
      needed = { year: projected.year, projected_cents: projected.cents, needed_cents: projected.cents + lump, short_cents: lump };
    }
  }

  return { ...always, save_more: saveMore, spend_less: spendLess, mix, shortfall: { ...short, needed } };
}

export interface ClaimGrid {
  basis: 'simulation' | 'steady_returns';
  paths: number;
  target_success_percent: number;
  /** One or two in-plan adults who can still claim; rows are the first's ages, columns the second's (one column for one person). */
  people: { person_uuid: string; name: string }[];
  /** Each person's claim ages, in months: 62, 64, 67 and 70, each at least their age now. */
  ages: number[][];
  /** cells[row][col]: the share of the paths that hold (null at steady returns), and whether it meets the target. */
  cells: WayAnswer[][];
  /** The plan's own claim ages, in months (a person with none set: their full retirement age). */
  plan: number[];
  /** The cell with the highest share (on the steady basis: a holding one); ties to the later ages. */
  best: { row: number; col: number } | null;
}

const GRID_YEARS = [62, 64, 67, 70];

/** The plan's answer for each pair of claim ages; null with Social Security off or no one to claim. */
export function claimAgeGrid(input: RetirementModel, options: WaysOptions = {}): ClaimGrid | null {
  const model = collapseSpending(input);
  const people = claimers(model).slice(0, 2);
  const [first, second] = people;
  if (!first) return null;
  const ages = people.map((p) => [...new Set(GRID_YEARS.map((y) => Math.max(y * 12, p.min_claim_age_months)).filter((m) => m <= p.max_claim_age_months))]);
  const rows = ages[0] ?? [];
  const cols: (number | null)[] = second ? (ages[1] ?? []) : [null];
  const judge = makeJudge(model, options, rows.length * cols.length + 1);
  const cells = rows.map((rowAge) =>
    cols.map((colAge) => {
      const claims = new Map<string, number>([[first.person_uuid, rowAge]]);
      if (colAge !== null && second) claims.set(second.person_uuid, colAge);
      return judge.answer(withClaims(model, claims));
    }),
  );
  let best: ClaimGrid['best'] = null;
  let bestScore = -1;
  cells.forEach((line, row) =>
    line.forEach((cell, col) => {
      const score = cell.rate ?? (cell.holds ? 1 : 0);
      if (score >= bestScore) {
        bestScore = score;
        best = { row, col };
      }
    }),
  );
  const plan = people.map((p) => {
    const person = model.people.find((q) => q.uuid === p.person_uuid);
    return person?.ss_claim_age_months ?? (person ? fullRetirementAgeMonths(person.birth_date) : 0);
  });
  return {
    basis: judge.basis,
    paths: judge.paths,
    target_success_percent: judge.target,
    people: people.map((p) => ({ person_uuid: p.person_uuid, name: p.name })),
    ages,
    cells,
    plan,
    best,
  };
}
