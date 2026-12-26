import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  claimAgeGrid,
  earliestRetirement,
  maxSustainableSpending,
  optimizeClaiming,
  projectRetirement,
  retirementConfidence,
  retirementWays,
  simulateRetirement,
  successRate,
  type ClaimGrid,
  type ClaimingAnswer,
  type EarliestRetirement,
  type RetirementConfidence,
  type RetirementModel,
  type RetirementProjection,
  type RetirementSimulation,
  type RetirementWays,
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
  kind: 'solve' | 'simulate' | 'confidence' | 'claiming' | 'ways' | 'success' | 'claimGrid';
  model: RetirementModel;
}

/** A worker's message: the answer to a request, or that the engine threw on it (the worker caught it). */
export type RetirementWorkerReply<A> = { id: number; answer: A; failed?: undefined } | { id: number; failed: true; answer?: undefined };

/** Where a worker's answer stands: being worked out, come, or failed (the worker didn't load, or the engine threw). */
export type WorkerStatus = 'working' | 'done' | 'failed';

/**
 * A worker's answer as a hook gives it: its status, the answer (null until it is `done`), and
 * `retry`, which asks again: in a fresh worker when the worker itself failed.
 */
export interface WorkerAnswer<A> {
  status: WorkerStatus;
  value: A | null;
  retry: () => void;
}

/** A worker's answer that has come (or nothing, no retry), for a component given a value of its own (the tests'). */
export const settledAnswer = <A,>(value: A | null): WorkerAnswer<A> => ({ status: value === null ? 'working' : 'done', value, retry: () => {} });

let nextRequest = 0;

/**
 * A hook that works an answer out in a worker, off the page's thread, matched by request: one
 * worker a kind for the page. A worker that fails (doesn't load, or the engine throws on the
 * request) is a failure the hook says (`failed`, with `retry`): the work never moves onto the
 * page's thread, where a run of seconds would freeze it. Only where there are no workers at all
 * (the tests' DOM) is it worked out on the page. The hook is `working` until there is a model
 * and until its own answer comes: never another model's.
 */
function workerAnswer<A>(
  kind: RetirementWorkerRequest['kind'],
  start: () => Worker,
  here: (model: RetirementModel) => A,
  failure: string,
  /**
   * End the worker when a request is dropped unanswered (another model came, or the page left),
   * so a long run that is no longer wanted doesn't hold up the next. Only when no other request
   * waits on the worker (two components asking at once: the Overview's plan and the one compared
   * with it): ending it then would drop theirs too.
   */
  cancelStale = false,
) {
  /** The page's worker of this kind; undefined until the next request starts one. */
  let worker: Worker | undefined;
  /** The requests the current worker hasn't answered yet. */
  const waiting = new Set<number>();
  const current = (): Worker | null => {
    if (worker === undefined) {
      try {
        worker = start();
      } catch (err) {
        // A worker that can't start is a failure to say, not a reason to work on the page: a retry tries again.
        logger.error({ err, kind }, failure);
        return null;
      }
    }
    return worker;
  };
  const workHere = (model: RetirementModel): { status: 'done' | 'failed'; value: A | null } => {
    try {
      return { status: 'done', value: here(model) };
    } catch (err) {
      logger.error({ err }, failure);
      return { status: 'failed', value: null };
    }
  };
  return function useWorkerAnswer(model: RetirementModel | undefined): WorkerAnswer<A> {
    const [answer, setAnswer] = useState<{ model: RetirementModel; attempt: number; status: 'done' | 'failed'; value: A | null } | null>(null);
    // Each retry is a new attempt: a new request (and, after the worker failed, a new worker).
    const [attempt, setAttempt] = useState(0);
    const retry = useCallback(() => setAttempt((at) => at + 1), []);
    // Whether the page has workers at all (the tests' DOM has none): not whether one runs now.
    const inWorker = typeof Worker !== 'undefined';
    // Without workers: worked out here, as the model changes (or on a retry).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a retry is a new attempt of the same model
    const onPage = useMemo(() => (!inWorker && model ? workHere(model) : null), [inWorker, model, attempt]);
    useEffect(() => {
      if (!inWorker || !model) return undefined;
      // Fresh: a stale run's cleanup, or a failure, may have ended the worker this render saw.
      const target = current();
      if (target === null) {
        setAnswer({ model, attempt, status: 'failed', value: null });
        return undefined;
      }
      const id = (nextRequest += 1);
      let done = false;
      const onMessage = (event: MessageEvent<RetirementWorkerReply<A>>) => {
        if (done || event.data.id !== id) return;
        done = true;
        waiting.delete(id);
        if (event.data.failed) {
          // The engine threw on this model; the worker is well, and stays for the others.
          logger.error({ kind }, failure);
          setAnswer({ model, attempt, status: 'failed', value: null });
        } else {
          setAnswer({ model, attempt, status: 'done', value: event.data.answer as A });
        }
      };
      const onFailure = () => {
        if (done) return;
        done = true;
        waiting.delete(id);
        // The worker didn't load or failed: ended, so the next request (a retry) starts a new one.
        if (worker === target) {
          logger.error({ kind }, failure);
          target.terminate();
          worker = undefined;
        }
        setAnswer({ model, attempt, status: 'failed', value: null });
      };
      target.addEventListener('message', onMessage);
      target.addEventListener('error', onFailure);
      target.addEventListener('messageerror', onFailure);
      const request: RetirementWorkerRequest = { id, kind, model };
      waiting.add(id);
      target.postMessage(request);
      return () => {
        const stale = !done;
        done = true;
        waiting.delete(id);
        target.removeEventListener('message', onMessage);
        target.removeEventListener('error', onFailure);
        target.removeEventListener('messageerror', onFailure);
        // A new worker starts with the next request.
        if (stale && cancelStale && worker === target && waiting.size === 0) {
          target.terminate();
          worker = undefined;
        }
      };
    }, [inWorker, model, attempt]);
    // Only this model's answer, to this attempt: a plan switched to is `working` until its own comes.
    const settled = inWorker ? (model && answer?.model === model && answer.attempt === attempt ? answer : null) : onPage;
    const status: WorkerStatus = settled?.status ?? 'working';
    const value = settled?.value ?? null;
    return useMemo(() => ({ status, value, retry }), [status, value, retry]);
  };
}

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

/**
 * How many of the model's markets it holds in, and no more, from a worker of its own
 * (retirementSuccess.worker.ts): the simulation without the spending it could support, which takes
 * most of a run, for an answer shown beside the plan's own.
 */
export const useRetirementSuccessRate = workerAnswer<number>(
  'success',
  () => new Worker(new URL('./retirementSuccess.worker.ts', import.meta.url), { type: 'module' }),
  successRate,
  'The retirement simulation failed',
  true,
);

/**
 * The claiming optimizer's suggestions for the model (optimizeClaiming: the claim ages that let the
 * plan spend the most for life), from a worker of its own (retirementClaiming.worker.ts), within its
 * work budget; a plan changed meanwhile ends the run.
 */
export const useRetirementClaiming = workerAnswer<ClaimingAnswer>(
  'claiming',
  () => new Worker(new URL('./retirementClaiming.worker.ts', import.meta.url), { type: 'module' }),
  (model) => optimizeClaiming(model),
  'The claiming optimizer failed',
  true,
);

/**
 * The earliest retirement at the plan's target confidence (retirementConfidence: per working
 * person, together, and the same at steady returns), from a worker of its own
 * (retirementConfidence.worker.ts): a few seconds for a large plan, so a plan changed meanwhile
 * ends the run rather than wait for it.
 */
export const useRetirementConfidence = workerAnswer<RetirementConfidence>(
  'confidence',
  () => new Worker(new URL('./retirementConfidence.worker.ts', import.meta.url), { type: 'module' }),
  (model) => retirementConfidence(model),
  'The retirement confidence solve failed',
  true,
);

/**
 * The earliest ages that hold with everyone's retirement moved together and, when the plan
 * doesn't hold, where it runs short and the ways to get there (retirementWays), from a worker of
 * its own (retirementWays.worker.ts): several seconds for a plan that doesn't hold, so a plan
 * changed meanwhile ends the run.
 */
export const useRetirementWays = workerAnswer<RetirementWays>(
  'ways',
  () => new Worker(new URL('./retirementWays.worker.ts', import.meta.url), { type: 'module' }),
  (model) => retirementWays(model),
  'The retirement ways solve failed',
  true,
);

/**
 * The plan's answer for each pair of claim ages (claimAgeGrid), from a worker of its own
 * (retirementClaimGrid.worker.ts); null with Social Security off or no one to claim.
 */
export const useRetirementClaimGrid = workerAnswer<ClaimGrid | null>(
  'claimGrid',
  () => new Worker(new URL('./retirementClaimGrid.worker.ts', import.meta.url), { type: 'module' }),
  (model) => claimAgeGrid(model),
  'The claim-age grid failed',
  true,
);
