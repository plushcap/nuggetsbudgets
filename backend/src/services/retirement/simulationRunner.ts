import { existsSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { RetirementModel, RetirementSimulation, SimulationOptions } from '@nuggets/shared';
import { getDirname } from '../../utils/esm-compat.js';
import { createLogger } from '../../utils/logger.js';
import { RetirementError } from './RetirementError.js';

const logger = createLogger({ service: 'RetirementSimulation' });

/**
 * The projection route's market simulation, run off the main thread: a simulation of
 * RETIREMENT_ROUTE_SIMULATION_MAX_PATHS paths with the spending supported solved takes a few
 * seconds of CPU, which on the main thread would hold up every other request. So each run gets a
 * worker thread of its own (simulationWorker.ts), which is ended when it answers or when its time
 * is up. The caller runs it with no transaction open: the model is read first, in a short one.
 *
 * At most {@link MAX_CONCURRENT_SIMULATIONS} run at once (each is a thread at full CPU); a run
 * waits for a free one. The wait and the run together get {@link SIMULATION_TIME_LIMIT_MS}: past
 * it the answer is 503 SIMULATION_TIMED_OUT, or SIMULATION_BUSY when it never started.
 */

/**
 * How long a simulation may take, its wait for a slot included. A capped run takes about 3 s on a
 * fast machine, and a young couple's plan to age 100 about 7 s; a small home server can be two or
 * three times slower, and a run may wait for two others first.
 */
export const SIMULATION_TIME_LIMIT_MS = 60_000;

/** How many simulations run at once. */
export const MAX_CONCURRENT_SIMULATIONS = 2;

/** The worker's file: the built one beside this module (dist), else the TypeScript source (the tests). */
function workerFile(): string {
  const here = getDirname(import.meta.url);
  const built = path.join(here, 'simulationWorker.js');
  return existsSync(built) ? built : path.join(here, 'simulationWorker.ts');
}

let running = 0;
const waiting: (() => void)[] = [];

/** Wait for a slot until `deadline`; false when it passed first. */
function acquire(deadline: number): Promise<boolean> {
  if (running < MAX_CONCURRENT_SIMULATIONS) {
    running += 1;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const take = () => {
      clearTimeout(timer);
      running += 1;
      resolve(true);
    };
    const timer = setTimeout(() => {
      const at = waiting.indexOf(take);
      if (at >= 0) waiting.splice(at, 1);
      resolve(false);
    }, Math.max(0, deadline - Date.now()));
    waiting.push(take);
  });
}

function release(): void {
  running -= 1;
  waiting.shift()?.();
}

export const simulationTimedOut = (): RetirementError =>
  new RetirementError(503, 'SIMULATION_TIMED_OUT', 'The market simulation took too long, so it was stopped. Try again with fewer paths, or later.');

export const simulationBusy = (): RetirementError =>
  new RetirementError(503, 'SIMULATION_BUSY', 'Too many market simulations are running just now. Try again in a moment.');

/** simulateRetirement(model, options), in a worker thread, within `timeLimitMs` (a test's shorter one). */
export async function runSimulation(model: RetirementModel, options: SimulationOptions, timeLimitMs = SIMULATION_TIME_LIMIT_MS): Promise<RetirementSimulation> {
  const deadline = Date.now() + timeLimitMs;
  if (!(await acquire(deadline))) throw simulationBusy();
  try {
    return await new Promise<RetirementSimulation>((resolve, reject) => {
      const worker = new Worker(workerFile(), { resourceLimits: { maxOldGenerationSizeMb: 256 } });
      let settled = false;
      const finish = (outcome: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker.terminate();
        outcome();
      };
      const timer = setTimeout(() => {
        logger.warn({ limitMs: timeLimitMs, paths: options.paths }, 'A market simulation ran past its time limit and was stopped');
        finish(() => reject(simulationTimedOut()));
      }, Math.max(0, deadline - Date.now()));
      worker.once('message', (message: { ok: true; run: RetirementSimulation } | { ok: false; message: string }) => {
        finish(() => (message.ok ? resolve(message.run) : reject(new Error(`The market simulation failed: ${message.message}`))));
      });
      worker.once('error', (err) => finish(() => reject(err)));
      worker.once('exit', (code) => finish(() => reject(new Error(`The market simulation's worker exited (${code}) before it answered`))));
      try {
        worker.postMessage({ model, options });
      } catch (err) {
        finish(() => reject(err));
      }
    });
  } finally {
    release();
  }
}
