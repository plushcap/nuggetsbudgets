import { useEffect, useMemo, useState } from 'react';
import {
  earliestRetirement,
  maxSustainableSpending,
  projectRetirement,
  simulateRetirement,
  type EarliestRetirement,
  type RetirementModel,
  type RetirementProjection,
  type RetirementSimulation,
  type SustainableSpending,
} from '@nuggets/shared';
import { logger } from '../../utils/logger';

/**
 * The engine runs in the browser, over the plan's model (GET …/model): pure, so the same model
 * gives the same answer. Each save invalidates the model's query, and the hooks here work the
 * answer out again only when the model they are given changes.
 */

/** The solvers' answers: the earliest retirement for each working person, and the spending the plan supports. */
export interface RetirementSolved {
  earliest: EarliestRetirement[];
  sustainable: SustainableSpending;
}

export function solveRetirement(model: RetirementModel): RetirementSolved {
  return { earliest: earliestRetirement(model), sustainable: maxSustainableSpending(model) };
}

/** The projection as planned; null until there is a model. */
export function useRetirementProjection(model: RetirementModel | undefined): RetirementProjection | null {
  return useMemo(() => (model ? projectRetirement(model) : null), [model]);
}

/** A worker's request: which answer, for which model. */
export interface RetirementWorkerRequest {
  id: number;
  kind: 'solve' | 'simulate';
  model: RetirementModel;
}

/**
 * A hook that works an answer out in a worker, off the page's thread, matched by request: one
 * worker a kind for the page. Where there is no worker (the tests' DOM) or it fails, the answer
 * is worked out on the page instead (null, logged, should that throw). The hook answers null until
 * there is a model and until its answer comes: never another model's.
 */
function workerAnswer<A>(
  kind: RetirementWorkerRequest['kind'],
  start: () => Worker,
  here: (model: RetirementModel) => A,
  failure: string,
  /**
   * End the worker when a request is dropped unanswered (another model came, or the page left),
   * so a long run that is no longer wanted doesn't hold up the next: for a hook one component
   * uses at a time, since another's request on the worker would end with it.
   */
  cancelStale = false,
) {
  let worker: Worker | null | undefined;
  const current = (): Worker | null => {
    if (worker === undefined) {
      try {
        worker = typeof Worker === 'undefined' ? null : start();
      } catch {
        worker = null;
      }
    }
    return worker;
  };
  const workHere = (model: RetirementModel): A | null => {
    try {
      return here(model);
    } catch (err) {
      logger.error({ err }, failure);
      return null;
    }
  };
  return function useWorkerAnswer(model: RetirementModel | undefined): A | null {
    const [answer, setAnswer] = useState<{ model: RetirementModel; value: A | null } | null>(null);
    // Whether there is a worker at all: not which one (a cancelled run's is replaced by a new one).
    const inWorker = current() !== null;
    // Without a worker: worked out here, as the model changes.
    const onPage = useMemo(() => (!inWorker && model ? workHere(model) : null), [inWorker, model]);
    useEffect(() => {
      if (!inWorker || !model) return undefined;
      // Fresh: a stale run's cleanup may have ended the worker this render saw.
      const target = current();
      if (target === null) return undefined;
      const id = (nextRequest += 1);
      let done = false;
      const onMessage = (event: MessageEvent<{ id: number; answer: A }>) => {
        if (done || event.data.id !== id) return;
        done = true;
        setAnswer({ model, value: event.data.answer });
      };
      const onFailure = () => {
        if (done) return;
        done = true;
        // The worker didn't load or failed: from here on this answer is worked out on the page.
        if (worker === target) {
          target.terminate();
          worker = null;
        }
        setAnswer({ model, value: workHere(model) });
      };
      target.addEventListener('message', onMessage);
      target.addEventListener('error', onFailure);
      target.addEventListener('messageerror', onFailure);
      const request: RetirementWorkerRequest = { id, kind, model };
      target.postMessage(request);
      return () => {
        const stale = !done;
        done = true;
        target.removeEventListener('message', onMessage);
        target.removeEventListener('error', onFailure);
        target.removeEventListener('messageerror', onFailure);
        // A new worker starts with the next request.
        if (stale && cancelStale && worker === target) {
          target.terminate();
          worker = undefined;
        }
      };
    }, [inWorker, model]);
    if (!inWorker) return onPage;
    // Only this model's answer: a plan switched to shows "working it out" until its own comes.
    return model && answer?.model === model ? answer.value : null;
  };
}

let nextRequest = 0;

/**
 * The solvers' answers for the model, from their worker (retirementSolver.worker.ts): a few dozen
 * projections a working person, quick in a normal plan, but the page stays responsive while a
 * large one works.
 */
export const useRetirementSolved = workerAnswer(
  'solve',
  () => new Worker(new URL('./retirementSolver.worker.ts', import.meta.url), { type: 'module' }),
  solveRetirement,
  'The retirement solvers failed',
);

/**
 * The market simulation for the model (simulateRetirement, with the plan's paths and seed), from a
 * worker of its own (retirementSimulation.worker.ts), so a run of a second or so holds up neither
 * the page nor the solvers. A new seed saved ("Run again") is a new model, so a new run.
 */
export const useRetirementSimulation = workerAnswer<RetirementSimulation>(
  'simulate',
  () => new Worker(new URL('./retirementSimulation.worker.ts', import.meta.url), { type: 'module' }),
  (model) => simulateRetirement(model),
  'The retirement simulation failed',
  true,
);
