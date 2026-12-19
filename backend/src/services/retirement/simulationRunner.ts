import { existsSync } from 'node:fs';
import path from 'node:path';
import { Worker, type ResourceLimits } from 'node:worker_threads';
import {
  retirementModelWarnings,
  type ProjectionJob,
  type RetirementClaimingAnswer,
  type RetirementModel,
  type RetirementModelWarning,
  type RetirementProjectionAnswer,
  type RetirementSimulation,
  type SimulationOptions,
} from '@nuggets/shared';
import { getDirname } from '../../utils/esm-compat.js';
import { createLogger } from '../../utils/logger.js';
import { RetirementError, figuresOutOfRange, projectionInProgress, simulationFailed } from './RetirementError.js';
import type { WorkerJob } from './simulationWorker.js';

const logger = createLogger({ service: 'RetirementSimulation' });

/**
 * The retirement engine's work for the projection route, run off the main thread: the projection
 * and its two solvers (earliest retirement, spending supported) cost hundreds of projections, and
 * a simulation of RETIREMENT_ROUTE_SIMULATION_MAX_PATHS paths with the spending supported solved a
 * few seconds of CPU, which on the main thread would hold up every other request. So each job
 * gets a worker thread of its own (simulationWorker.ts), which is ended when it answers, when its
 * time is up, or when the request it is for is given up (its client went away). The caller runs
 * it with no transaction open: the model is read first, in a short one.
 *
 * At most {@link MAX_CONCURRENT_SIMULATIONS} run at once (each is a thread at full CPU); a job
 * waits for a free one. The wait and the run together get {@link SIMULATION_TIME_LIMIT_MS}: past
 * it the answer is 503 SIMULATION_TIMED_OUT, or SIMULATION_BUSY when it never started. A user
 * has one projection running at a time (429 PROJECTION_IN_PROGRESS for another), so one caller
 * can't hold every slot. A worker that runs out of memory or fails is 503 SIMULATION_FAILED, the
 * cause logged.
 *
 * Not every worker out of memory ends that way: V8 compiles hot functions on background threads,
 * which allocate in the worker's heap, and one that finds it full can end the whole process
 * (SIGABRT), whatever the limit. So the limit is a last stop, not what keeps a large model from
 * harm: plans stay far under it.
 */

/**
 * How long a job may take, its wait for a slot included. A capped simulation takes about 3 s on a
 * fast machine, and a young couple's plan to age 100 about 7 s; a small home server can be two or
 * three times slower, and a job may wait for two others first.
 */
export const SIMULATION_TIME_LIMIT_MS = 60_000;

/** How many jobs run at once. */
export const MAX_CONCURRENT_SIMULATIONS = 2;

/** A worker's heap: the largest plan the limits allow, simulated, fits in 32 MB with 200 budget lines, as does the projection of 5,000. */
const WORKER_RESOURCE_LIMITS: ResourceLimits = { maxOldGenerationSizeMb: 256 };

/** The worker's file: the built one beside this module (dist), else the TypeScript source (the tests). */
function workerFile(): string {
  const here = getDirname(import.meta.url);
  const built = path.join(here, 'simulationWorker.js');
  return existsSync(built) ? built : path.join(here, 'simulationWorker.ts');
}

/** A set of slots: jobs at most `max` at once, the others waiting their turn. */
interface Slots {
  max: number;
  running: number;
  waiting: (() => void)[];
}

/** The projections' and simulations' slots. */
const HEAVY: Slots = { max: MAX_CONCURRENT_SIMULATIONS, running: 0, waiting: [] };
/**
 * A model's own warnings (one projection, tens of milliseconds): slots of their own, so the page's
 * model never waits behind long simulations, and a short limit.
 */
const LIGHT: Slots = { max: 4, running: 0, waiting: [] };
export const MODEL_WARNINGS_TIME_LIMIT_MS = 15_000;
/** The users with a projection running or waiting (one each). */
const usersRunning = new Set<number>();

/** Wait for a slot until `deadline` or until `signal` aborts; false when either came first. */
function acquire(slots: Slots, deadline: number, signal: AbortSignal | undefined): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (slots.running < slots.max) {
    slots.running += 1;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const giveUp = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', giveUp);
      const at = slots.waiting.indexOf(take);
      if (at >= 0) slots.waiting.splice(at, 1);
      resolve(false);
    };
    const take = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', giveUp);
      slots.running += 1;
      resolve(true);
    };
    const timer = setTimeout(giveUp, Math.max(0, deadline - Date.now()));
    signal?.addEventListener('abort', giveUp, { once: true });
    slots.waiting.push(take);
  });
}

function release(slots: Slots): void {
  slots.running -= 1;
  slots.waiting.shift()?.();
}

export const simulationTimedOut = (): RetirementError =>
  new RetirementError(503, 'SIMULATION_TIMED_OUT', 'The projection took too long, so it was stopped. Try again with fewer paths, or later.');

export const simulationBusy = (): RetirementError =>
  new RetirementError(503, 'SIMULATION_BUSY', 'Too many projections are being worked out just now. Try again in a moment.');

/** The job's client went away: nothing is answered, so this only ends the work. */
export const projectionAborted = (): RetirementError =>
  new RetirementError(503, 'SIMULATION_ABORTED', 'The projection was stopped: its request was given up.');

export interface WorkerRunOptions {
  /** The whole job's limit, its wait for a slot included (a test's shorter one). */
  timeLimitMs?: number;
  /** Aborted when the request is given up: the job stops waiting, or its worker is ended. */
  signal?: AbortSignal | undefined;
  /** The worker's heap (a test's smaller one). */
  resourceLimits?: ResourceLimits;
}

type WorkerAnswer = { ok: true; result: unknown } | { ok: false; reason: 'out_of_range' } | { ok: false; reason: 'failed'; message: string };

/** A job in a worker thread of its own, within the time limit and a slot. */
async function runInWorker<T>(job: WorkerJob, { timeLimitMs = SIMULATION_TIME_LIMIT_MS, signal, resourceLimits = WORKER_RESOURCE_LIMITS }: WorkerRunOptions): Promise<T> {
  const slots = job.kind === 'warnings' ? LIGHT : HEAVY;
  const deadline = Date.now() + timeLimitMs;
  if (!(await acquire(slots, deadline, signal))) throw signal?.aborted ? projectionAborted() : simulationBusy();
  try {
    return await new Promise<T>((resolve, reject) => {
      const worker = new Worker(workerFile(), { resourceLimits });
      let settled = false;
      const finish = (outcome: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        void worker.terminate();
        outcome();
      };
      const failed = (err: unknown) => {
        if (settled) return;
        logger.error({ err, kind: job.kind }, 'A retirement projection’s worker failed');
        finish(() => reject(simulationFailed()));
      };
      const onAbort = () => {
        logger.info({ kind: job.kind }, 'A retirement projection was stopped: its request was given up');
        finish(() => reject(projectionAborted()));
      };
      const timer = setTimeout(() => {
        logger.warn({ limitMs: timeLimitMs, kind: job.kind }, 'A retirement projection ran past its time limit and was stopped');
        finish(() => reject(simulationTimedOut()));
      }, Math.max(0, deadline - Date.now()));
      signal?.addEventListener('abort', onAbort, { once: true });
      worker.once('message', (message: WorkerAnswer) => {
        if (message.ok) finish(() => resolve(message.result as T));
        else if (message.reason === 'out_of_range') finish(() => reject(figuresOutOfRange()));
        else failed(new Error(`The retirement engine failed in its worker: ${message.message}`));
      });
      // Out of memory (ERR_WORKER_OUT_OF_MEMORY) or an uncaught error: a refusal, the cause logged.
      worker.once('error', failed);
      worker.once('exit', (code) => failed(new Error(`The retirement engine's worker exited (${code}) before it answered`)));
      try {
        worker.postMessage(job);
      } catch (err) {
        failed(err);
      }
      if (signal?.aborted) onAbort();
    });
  } finally {
    release(slots);
  }
}

/** simulateRetirement(model, options), in a worker thread, within `timeLimitMs` (a test's shorter one). */
export function runSimulation(model: RetirementModel, options: SimulationOptions, timeLimitMs = SIMULATION_TIME_LIMIT_MS, run: Omit<WorkerRunOptions, 'timeLimitMs'> = {}): Promise<RetirementSimulation> {
  return runInWorker<RetirementSimulation>({ kind: 'simulation', model, options }, { ...run, timeLimitMs });
}

/**
 * The projection route's whole answer (runProjectionJob), in a worker thread: one at a time for
 * `userId` (429 PROJECTION_IN_PROGRESS while another of theirs runs or waits).
 */
export async function runProjection(job: ProjectionJob, userId: number, run: WorkerRunOptions = {}): Promise<RetirementProjectionAnswer> {
  if (usersRunning.has(userId)) throw projectionInProgress();
  usersRunning.add(userId);
  try {
    return await runInWorker<RetirementProjectionAnswer>({ kind: 'projection', ...job }, run);
  } finally {
    usersRunning.delete(userId);
  }
}

/**
 * The claiming optimizer's suggestions for a plan's model (optimizeClaiming, within
 * CLAIMING_WORK_BUDGET: about a second for a typical couple, a few for the largest plan), in a worker
 * thread of the heavy slots, one heavy job at a time for `userId` as a projection is.
 */
export async function runClaiming(model: RetirementModel, plan: RetirementClaimingAnswer['plan'], userId: number, run: WorkerRunOptions = {}): Promise<RetirementClaimingAnswer> {
  if (usersRunning.has(userId)) throw projectionInProgress();
  usersRunning.add(userId);
  try {
    return await runInWorker<RetirementClaimingAnswer>({ kind: 'claiming', model, plan }, run);
  } finally {
    usersRunning.delete(userId);
  }
}

/**
 * The most rows (accounts, cash flows and budget lines) a model's own warnings are worked out for
 * on the main thread: about 10 ms at 1,500 rows over a 121-year horizon, measured, against about
 * 110 ms to start a worker for them. Past it they go to a worker.
 */
export const MODEL_WARNINGS_INLINE_ROWS = 1_000;

/**
 * A model's own warnings (retirementModelWarnings, which run one projection), for GET /model: on
 * this thread for a model of at most MODEL_WARNINGS_INLINE_ROWS rows (milliseconds), else in a
 * worker thread of the light slots within MODEL_WARNINGS_TIME_LIMIT_MS, so a model with thousands
 * of budget lines doesn't hold up the main thread.
 */
export async function runModelWarnings(model: RetirementModel, run: Omit<WorkerRunOptions, 'timeLimitMs'> = {}): Promise<RetirementModelWarning[]> {
  if (model.accounts.length + model.cash_flows.length + model.spending.length <= MODEL_WARNINGS_INLINE_ROWS) return retirementModelWarnings(model);
  try {
    return await runInWorker<RetirementModelWarning[]>({ kind: 'warnings', model }, { ...run, timeLimitMs: MODEL_WARNINGS_TIME_LIMIT_MS });
  } catch (err) {
    // Busy, past its limit or failed (each logged where it happened): the model answers without
    // them, saying so, rather than not at all.
    logger.warn({ err }, 'A retirement model’s own warnings could not be worked out');
    return [
      {
        code: 'WARNINGS_UNAVAILABLE',
        account_uuid: null,
        message: 'The plan’s checks of itself (a surplus with nowhere to go, contributions over the limits, and the like) couldn’t be worked out just now. Reload the page to try again.',
      },
    ];
  }
}
