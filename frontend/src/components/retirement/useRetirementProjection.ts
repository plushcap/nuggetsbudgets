import { useEffect, useMemo, useState } from 'react';
import {
  earliestRetirement,
  maxSustainableSpending,
  projectRetirement,
  type EarliestRetirement,
  type RetirementModel,
  type RetirementProjection,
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

/**
 * The solvers run in a worker (retirementSolver.worker.ts), off the page's thread: a few dozen
 * projections a working person, quick in a normal plan, but the page stays responsive while a
 * large one works. One worker for the page, its answers matched by request. Where there is no
 * worker (the tests' DOM) or it fails, they run here instead.
 */
let solver: Worker | null | undefined;
let nextRequest = 0;

const solverWorker = (): Worker | null => {
  if (solver === undefined) {
    try {
      solver = typeof Worker === 'undefined' ? null : new Worker(new URL('./retirementSolver.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      solver = null;
    }
  }
  return solver;
};

/** The solvers on the page's thread; null (logged) should they throw. */
const solveHere = (model: RetirementModel): RetirementSolved | null => {
  try {
    return solveRetirement(model);
  } catch (err) {
    logger.error({ err }, 'The retirement solvers failed');
    return null;
  }
};

/** The solvers' answers for the model; null until there is a model and until its answer comes (never another model's). */
export function useRetirementSolved(model: RetirementModel | undefined): RetirementSolved | null {
  const [answer, setAnswer] = useState<{ model: RetirementModel; solved: RetirementSolved | null } | null>(null);
  const worker = solverWorker();
  // Without a worker: worked out here, as the model changes.
  const here = useMemo(() => (worker === null && model ? solveHere(model) : null), [worker, model]);
  useEffect(() => {
    if (worker === null || !model) return undefined;
    const id = (nextRequest += 1);
    let done = false;
    const onMessage = (event: MessageEvent<{ id: number; solved: RetirementSolved }>) => {
      if (done || event.data.id !== id) return;
      done = true;
      setAnswer({ model, solved: event.data.solved });
    };
    const onFailure = () => {
      if (done) return;
      done = true;
      // The worker didn't load or failed: from here on the solvers run on the page.
      if (solver === worker) {
        worker.terminate();
        solver = null;
      }
      setAnswer({ model, solved: solveHere(model) });
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onFailure);
    worker.addEventListener('messageerror', onFailure);
    worker.postMessage({ id, model });
    return () => {
      done = true;
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onFailure);
      worker.removeEventListener('messageerror', onFailure);
    };
  }, [worker, model]);
  if (worker === null) return here;
  // Only this model's answer: a plan switched to shows "working it out" until its own comes.
  return model && answer?.model === model ? answer.solved : null;
}
