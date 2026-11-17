import {
  RETIREMENT_LIMITS,
  RETIREMENT_ROUTE_SIMULATION_MAX_PATHS,
  SIMULATION_PATHS_MIN,
  planHorizonYears,
  simulationPathsAllowed,
  simulationPathsWithinBudget,
  type ProjectionJob,
  type RetirementModelAnswer,
  type RetirementClaimingAnswer,
  type RetirementProjectionAnswer,
  type RetirementProjectionDetail,
} from '@nuggets/shared';
import { withTenant } from '../../db/withTenant.js';
import { buildRetirementModel } from './RetirementModelService.js';
import { limitReached, planTooLong, simulationTooLarge } from './RetirementError.js';
import { runClaiming, runProjection, type WorkerRunOptions } from './simulationRunner.js';

/**
 * A plan's projection worked out on the server (GET /api/retirement/plans/:uuid/projection), for
 * the MCP tools: the plan's model (buildRetirementModel), run through the shared engine the
 * Retirement page runs in the browser (runProjectionJob in @nuggets/shared: projectRetirement,
 * earliestRetirement, maxSustainableSpending and, when asked, simulateRetirement), so the same
 * model gives the same figures, in dollars. Read only: nothing is written or stored. The model is
 * read in a short transaction of the ledger's; the engine's work runs after it, with none open, in
 * a worker thread (simulationRunner.ts), the model's own warnings (retirementModelWarnings, which
 * run a projection) with it: none on the main thread.
 *
 * A plan past RETIREMENT_LIMITS (stored before they were checked: a birth date years ahead, say)
 * is refused before any work: 400 PLAN_TOO_LONG, or 409 PLAN_PEOPLE_LIMIT. The answer is then
 * bounded: at most horizon_years years, each with at most plan_people people.
 */

/** What to simulate: the paths and the seed in place of the plan's (each within the route's limits). */
export interface SimulationRequest {
  paths?: number | undefined;
  seed?: number | undefined;
}

/** The job for a model answer: its simulation's paths at most the route's cap, and the model's work budget (simulationPathsAllowed). */
export function projectionJob(answer: RetirementModelAnswer, detail: RetirementProjectionDetail, simulate: SimulationRequest | null): ProjectionJob {
  if (simulate === null) return { answer, detail, simulation: null };
  const wanted = simulate.paths ?? answer.model.settings.simulation.paths;
  // Too large to simulate within the budget even at the fewest paths a run has: refused, not run for a minute.
  if (simulationPathsWithinBudget(answer.model) < SIMULATION_PATHS_MIN) throw simulationTooLarge();
  // At most the route's cap, and fewer for a large model (its years and rows): the answer says so (paths_capped).
  const paths = Math.min(wanted, RETIREMENT_ROUTE_SIMULATION_MAX_PATHS, simulationPathsAllowed(answer.model, SIMULATION_PATHS_MIN));
  return { answer, detail, simulation: { paths, wanted, ...(simulate.seed !== undefined && { seed: simulate.seed }) } };
}

/** Refuse a model past the limits, before any of the engine's work. */
export function refuseOversizedPlan(answer: RetirementModelAnswer): void {
  const horizon = planHorizonYears(answer.model);
  if (horizon > RETIREMENT_LIMITS.horizon_years) throw planTooLong(horizon, RETIREMENT_LIMITS.horizon_years);
  const people = answer.model.people.filter((p) => p.in_plan).length;
  const limit = RETIREMENT_LIMITS.plan_people;
  if (people > limit) throw limitReached('PLAN_PEOPLE_LIMIT', `This plan models ${people} people, more than the ${limit} a plan may. Take someone out of it first.`, limit);
}

/**
 * The plan's projection: its model, read live in a short transaction of the ledger's, then the
 * engine in a worker thread with no transaction open, one at a time for `userId`. For a route
 * with no request transaction (tenantNetworkHandler); `run.signal` ends the work when the
 * request is given up.
 */
export async function retirementProjection(
  tenantId: number,
  userId: number,
  planUuid: string,
  detail: RetirementProjectionDetail,
  simulate: SimulationRequest | null = null,
  run: WorkerRunOptions = {},
): Promise<RetirementProjectionAnswer> {
  // The model's own warnings are the job's, in the worker.
  const answer = await withTenant(tenantId, () => buildRetirementModel(planUuid, { modelWarnings: false }));
  refuseOversizedPlan(answer);
  return runProjection(projectionJob(answer, detail, simulate), userId, run);
}

/**
 * The claiming optimizer's suggestions for a plan (GET /api/retirement/plans/:uuid/claiming): the
 * model read live in a short transaction, then optimizeClaiming in a worker thread with none open.
 * Read only: nothing is written. A plan past the limits is refused first, as the projection is.
 */
export async function retirementClaiming(tenantId: number, userId: number, planUuid: string, run: WorkerRunOptions = {}): Promise<RetirementClaimingAnswer> {
  const answer = await withTenant(tenantId, () => buildRetirementModel(planUuid, { modelWarnings: false }));
  refuseOversizedPlan(answer);
  return runClaiming(answer.model, answer.plan, userId, run);
}
