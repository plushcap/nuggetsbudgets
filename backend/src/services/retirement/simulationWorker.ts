import { parentPort } from 'node:worker_threads';
import {
  RetirementFiguresOutOfRange,
  claimingInDollars,
  optimizeClaiming,
  retirementModelWarnings,
  runProjectionJob,
  simulateRetirement,
  type ProjectionJob,
  type RetirementClaimingAnswer,
  type RetirementModel,
  type SimulationOptions,
} from '@nuggets/shared';

/**
 * The retirement engine's worker thread (simulationRunner.ts starts it): one job, then it is
 * ended. `simulation`: the shared engine's simulateRetirement on the model it is sent;
 * `warnings`: retirementModelWarnings (a model's own warnings, which run one projection);
 * `projection`: the projection route's whole answer (runProjectionJob: the projection, the
 * earliest retirement, the spending supported and, when asked, the simulation); `claiming`: the
 * claiming optimizer's suggestions (optimizeClaiming, in dollars). It answers with
 * the result, or with the failure: `out_of_range` for figures too large to write exactly, else
 * `failed` with the error's message (logged by the runner, never answered).
 *
 * It imports nothing of the backend's own, so it runs as built JavaScript (dist) and, in the
 * tests, as this TypeScript file with Node's type stripping.
 */
export type WorkerJob =
  | { kind: 'simulation'; model: RetirementModel; options: SimulationOptions }
  | ({ kind: 'projection' } & ProjectionJob)
  | { kind: 'warnings'; model: RetirementModel }
  | { kind: 'claiming'; model: RetirementModel; plan: RetirementClaimingAnswer['plan'] };

parentPort?.once('message', (job: WorkerJob) => {
  try {
    const result =
      job.kind === 'simulation'
        ? simulateRetirement(job.model, job.options)
        : job.kind === 'warnings'
          ? retirementModelWarnings(job.model)
          : job.kind === 'claiming'
            ? claimingInDollars(job.plan, optimizeClaiming(job.model))
            : runProjectionJob(job);
    parentPort?.postMessage({ ok: true, result });
  } catch (err) {
    if (err instanceof RetirementFiguresOutOfRange) parentPort?.postMessage({ ok: false, reason: 'out_of_range' });
    else parentPort?.postMessage({ ok: false, reason: 'failed', message: err instanceof Error ? err.message : String(err) });
  }
});
