import { parentPort } from 'node:worker_threads';
import { simulateRetirement, type RetirementModel, type SimulationOptions } from '@nuggets/shared';

/**
 * The market simulation's worker thread (simulationRunner.ts starts it): one job, the shared
 * engine's simulateRetirement on the model it is sent, answered with the run or with the failure.
 * It imports nothing of the backend's own, so it runs as built JavaScript (dist) and, in the
 * tests, as this TypeScript file with Node's type stripping.
 */
parentPort?.once('message', (job: { model: RetirementModel; options: SimulationOptions }) => {
  try {
    parentPort?.postMessage({ ok: true, run: simulateRetirement(job.model, job.options) });
  } catch (err) {
    parentPort?.postMessage({ ok: false, message: err instanceof Error ? err.message : String(err) });
  }
});
