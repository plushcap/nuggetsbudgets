import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { setFlagsFromString } from 'node:v8';
import type { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import type { RetirementModel } from '@nuggets/shared';
import { DomainError } from '../../domainErrors.js';
import { MAX_CONCURRENT_SIMULATIONS, runClaiming, runProjection, runSimulation, type WorkerRunOptions } from '../simulationRunner.js';
import { plan, projectionAnswer, spendingItem } from './retirementFixtures.js';

// A worker that fills its heap normally ends alone (ERR_WORKER_OUT_OF_MEMORY), but a background
// compile that finds the heap full ends the whole process (simulationRunner.ts), which took
// Vitest's down with it, rarely. So functions are compiled on the worker's own thread here, by
// the optimizing compilers and the baseline one. The flags are the whole process's: these tests
// have a file of their own, which Vitest runs in a process of its own.
setFlagsFromString('--no-concurrent-recompilation');
setFlagsFromString('--no-concurrent-sparkplug');
// A heap size in NODE_OPTIONS (--max-old-space-size) is the whole process's too, and wins over a
// worker's own limit, so the plans that must not fit would: put back to V8's default.
setFlagsFromString('--max-old-space-size=0');

/** A heap the engine loads in (it needs about 24 MB), but 300,000 budget lines don't fit (over 80 MB). */
const SMALL_HEAP: WorkerRunOptions = { timeLimitMs: 20_000, resourceLimits: { maxOldGenerationSizeMb: 48 } };
const HEAVY: RetirementModel = { ...plan(), spending: Array.from({ length: 300_000 }, (_, i) => spendingItem({ budget_item_uuid: `item-${i}`, name: `Item ${i}`, monthly_cents: 1 })) };

/** Each kind of job, and what tells its answer from another's. */
const JOBS: [string, (m: RetirementModel, run: WorkerRunOptions) => Promise<unknown>, object][] = [
  ['simulation', (m, run) => runSimulation(m, { paths: 100 }, run.timeLimitMs, run), { paths: 100 }],
  ['projection', (m, run) => runProjection({ answer: projectionAnswer(m), detail: 'summary', simulation: null }, 901, run), { plan: { uuid: 'p' }, summary: expect.any(Object) }],
  ['claiming search', (m, run) => runClaiming(m, projectionAnswer(m).plan, 902, run), { plan: { uuid: 'p' }, tries: expect.any(Number) }],
];

describe('a worker out of memory', () => {
  it.each(JOBS)('answers a %s as a 503 SIMULATION_FAILED refusal, not a bare error, and gives back its slot and turn', async (_kind, run, answer) => {
    // The same heap answers a small plan, so it is the budget lines that don't fit, not the engine.
    await expect(run(plan(), SMALL_HEAP)).resolves.toMatchObject(answer);

    const causes: unknown[] = [];
    const watch = (message: unknown) => {
      (message as { worker: Worker }).worker.once('error', (err: NodeJS.ErrnoException) => causes.push(err.code));
    };
    subscribe('worker_threads', watch);
    // As many as there are slots, one after another: none given back would leave the next run none.
    for (let i = 0; i < MAX_CONCURRENT_SIMULATIONS; i++) {
      const refused = await run(HEAVY, SMALL_HEAP).catch((err: unknown) => err);
      expect(refused).toBeInstanceOf(DomainError);
      expect(refused).toMatchObject({ status: 503, code: 'SIMULATION_FAILED' });
    }
    unsubscribe('worker_threads', watch);
    expect(causes).toEqual(Array.from({ length: MAX_CONCURRENT_SIMULATIONS }, () => 'ERR_WORKER_OUT_OF_MEMORY'));

    await expect(run(plan(), { timeLimitMs: 20_000 })).resolves.toMatchObject(answer);
  }, 120_000);
});
