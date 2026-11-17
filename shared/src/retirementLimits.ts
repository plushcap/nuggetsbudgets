import { monthIndexOf } from './retirementDates.js';
import type { RetirementModel } from './retirementModel.js';
import { deathMonthIndex } from './retirementSocialSecurity.js';

/**
 * How large a retirement plan may be. The projection and its solvers cost a projection per step,
 * each a year per year of the horizon and a pass per person, cash flow and budget line, so a plan
 * without bounds could keep the server's worker threads busy for minutes and answer megabytes.
 * The services refuse a write past these (409, or 400 for a value no plan has), and the
 * projection route refuses a plan stored before them that is past one.
 */
export const RETIREMENT_LIMITS = {
  /** People one plan models (its `retirement_plan_people` rows, a scenario's merged over the base's). */
  plan_people: 8,
  /** The household's people: the plan's and the others its milestones name (children, say). */
  household_people: 30,
  /** Cash flows of one plan: the base's, or a scenario's own changes and additions. */
  cash_flows_per_plan: 200,
  /** Scenarios of the base plan. */
  scenarios_per_plan: 20,
  /** Years a projection runs, the start year included. */
  horizon_years: 121,
  /**
   * The largest balance or amount a projection reads, in cents ($100 billion). A stored amount is
   * at most 9,999,999,999.99 (DECIMAL(12,2)); an account's balance, a sum, can be more, and is
   * left out of a plan with a warning past this.
   */
  amount_cents: 10_000_000_000_000,
} as const;

/**
 * The years a model's projection runs at the most: from the start year through the year the
 * last in-plan person dies (their death age, else their planning age). 0 with no one in the plan.
 */
export function planHorizonYears(model: Pick<RetirementModel, 'start_date' | 'people'>): number {
  const startYear = Math.floor(monthIndexOf(model.start_date) / 12);
  const lastYears = model.people.filter((p) => p.in_plan).map((p) => deathMonthIndex(p) / 12 - 1);
  if (lastYears.length === 0) return 0;
  return Math.max(startYear, ...lastYears) - startYear + 1;
}

/**
 * A figure of a projection that can't be written as cents: not a whole number of cents a double
 * holds exactly (past 2^53, about $90 trillion, or not finite). A projection that reaches one
 * (a return far above any market's, compounded for a century) is refused, never answered as
 * malformed text ("1e+21") or a rounded figure.
 */
export class RetirementFiguresOutOfRange extends Error {
  constructor() {
    super('The projection reaches figures too large to work out exactly.');
    this.name = 'RetirementFiguresOutOfRange';
  }
}

/** Cents as decimal text ("1234.56", "-0.05"), refusing a figure that isn't a safe whole number of cents. */
export function centsText(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RetirementFiguresOutOfRange();
  const magnitude = Math.abs(cents);
  const whole = Math.floor(magnitude / 100);
  const fraction = String(magnitude % 100).padStart(2, '0');
  return `${cents < 0 ? '-' : ''}${whole}.${fraction}`;
}

/**
 * The work a simulation may do on the server, in path-years × the model's size: what a capped
 * run of the largest plans finishes in, well inside the route's time limit. A path costs about
 * (200 + its people, accounts, cash flows and budget lines) units a year of the horizon: measured
 * at about 0.25 µs a unit on a fast machine (a plan of 52 years and 30 rows, 3 ms a path; one of
 * 121 years and 318 rows, 16 ms), the spending supported solved. This budget is 5 to 10 s of it
 * there, so a home server two or three times slower stays under the 60 s limit with a wait.
 */
export const SIMULATION_WORK_BUDGET = 32_000_000;

/** A path's work for a model: its horizon's years × (200 + its people, accounts, cash flows and budget lines). */
export function simulationPathWork(model: Pick<RetirementModel, 'start_date' | 'people' | 'accounts' | 'cash_flows' | 'spending'>): number {
  const rows = 200 + model.people.length + model.accounts.length + model.cash_flows.length + model.spending.length;
  return Math.max(1, planHorizonYears(model)) * rows;
}

/** The most paths the server simulates for a model within SIMULATION_WORK_BUDGET, never under `floor` (the fewest paths a run has). */
export function simulationPathsAllowed(model: Pick<RetirementModel, 'start_date' | 'people' | 'accounts' | 'cash_flows' | 'spending'>, floor: number): number {
  return Math.max(floor, Math.floor(SIMULATION_WORK_BUDGET / simulationPathWork(model)));
}
