import { monthIndexOf } from './retirementDates.js';
import type { RetirementModel } from './retirementModel.js';
import { deathMonthIndex } from './retirementSocialSecurity.js';
import { collapseSpending } from './retirementSimulation.js';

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
  /**
   * Accounts a plan includes: each costs a simulation's path about 15 rows' work a year (its
   * buckets, growth and withdrawals), so 200 of them ran close to a minute.
   */
  plan_accounts: 40,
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
 * The work a simulation may do on the server, in path-years × the model's size (simulationPathWork):
 * the most a run takes, well inside the route's time limit. Measured on a fast machine, the
 * spending supported solved, about 0.4 to 0.6 µs a unit: a two-person plan of 49 years and 30
 * budget lines, 1,500 or so paths in about 5 s; the largest the limits allow (121 years, 8 people,
 * 20 accounts, 200 cash flows), about 500 paths in 10 to 14 s with no budget lines, 30, or 6,000
 * of a few kinds (collapseSpending). A model past it at the fewest paths a run has is refused
 * (simulationPathsWithinBudget), not run long.
 */
export const SIMULATION_WORK_BUDGET = 26_000_000;

/**
 * An included account's work a path-year, in rows: measured about 6 to 7 µs against about 0.45 µs
 * a row (200 accounts with 200 cash flows, 121 years: 1.06 ms a path-year against 0.026 ms with none).
 */
const ACCOUNT_WORK = 15;

/**
 * A path's work for a model: its horizon's years × (200 + its people and cash flows + 15 × its
 * included accounts + 4 × its budget lines as the simulation runs them: collapseSpending's kinds).
 */
export function simulationPathWork(model: RetirementModel): number {
  const lines = collapseSpending(model).spending.length;
  const included = model.accounts.filter((a) => a.included).length;
  const rows = 200 + model.people.length + ACCOUNT_WORK * included + model.cash_flows.length + 4 * lines;
  return Math.max(1, planHorizonYears(model)) * rows;
}

/** The most paths the server simulates for a model within SIMULATION_WORK_BUDGET, never under `floor` (the fewest paths a run has). */
export function simulationPathsAllowed(model: RetirementModel, floor: number): number {
  return Math.max(floor, Math.floor(SIMULATION_WORK_BUDGET / simulationPathWork(model)));
}

/** The most paths the budget allows a model (simulationPathWork), with no floor: fewer than a run's least and it can't be simulated on the server. */
export function simulationPathsWithinBudget(model: RetirementModel): number {
  return Math.floor(SIMULATION_WORK_BUDGET / simulationPathWork(model));
}
