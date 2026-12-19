import { subscribe } from 'node:diagnostics_channel';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Worker } from 'node:worker_threads';
import type { ProjectionJob, RetirementModel } from '@nuggets/shared';
import ts from 'typescript';

/**
 * simulationRunner.test.ts's workers that run out of memory, run in a process of their own: the
 * test starts this file with {@link STARVED_PROCESS_FLAGS} and checks the {@link StarvedAnswers}
 * it sends back.
 *
 * Node ends a worker thread that reaches its heap limit (ERR_WORKER_OUT_OF_MEMORY) from a hook V8
 * calls on that thread. V8 also compiles hot functions on background threads, which allocate in
 * the same heap, and one that finds it full ends the whole process (SIGABRT, "CALL_AND_RETRY_LAST
 * Allocation failed"), whatever the limit's size. In Vitest's own process that took the test file
 * down with it, rarely. The flag compiles on the worker's thread instead, so a full heap always
 * reaches the hook; it is the whole process's, so it needs a process of its own.
 */
export const STARVED_PROCESS_FLAGS = ['--no-concurrent-recompilation'];

/** A heap the engine loads in with room to spare (it needs about 24 MB), but 300,000 budget lines don't fit (over 80 MB). */
const SMALL_HEAP = { timeLimitMs: 30_000, resourceLimits: { maxOldGenerationSizeMb: 48 } };

/** How one run ended: its answer, or the refusal it was answered with. */
export type Outcome = { answered: true } | { answered: false; domainError: boolean; status: unknown; code: unknown };

export interface StarvedAnswers {
  /** Each kind of job on a plan of one budget line, in the small heap. */
  small: Record<'simulation' | 'projection' | 'claiming', Outcome>;
  /** The same jobs on 300,000 budget lines. */
  starved: Record<'simulation' | 'projection' | 'claiming', Outcome>;
  /** Why each starved worker ended: the `code` of its error event. */
  causes: unknown[];
  /** After them, the same users' next jobs, in the usual heap: as many at once as there are slots. */
  after: Outcome[];
}

/** Load the backend's TypeScript as Vitest does: Node's own type stripping refuses parameter properties. */
function loadTypeScript(): void {
  registerHooks({
    resolve: (specifier, context, next) =>
      next(specifier.startsWith('.') && context.parentURL?.endsWith('.ts') ? specifier.replace(/\.js$/, '.ts') : specifier, context),
    load: (url, context, next) => {
      if (!url.endsWith('.ts')) return next(url, context);
      const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
      });
      return { format: 'module', source: outputText, shortCircuit: true };
    },
  });
}

async function starve(): Promise<StarvedAnswers> {
  loadTypeScript();
  const { MAX_CONCURRENT_SIMULATIONS, runClaiming, runProjection, runSimulation } = await import('../simulationRunner.js');
  const { DomainError } = await import('../../domainErrors.js');
  const { account, model, person, spendingItem } = await import('./retirementFixtures.js');

  const planOf = (lines: number): RetirementModel =>
    model({
      people: [person({ birth_date: '1962-03-15', planning_age_years: 92 })],
      accounts: [account({ uuid: 'b', tax_treatment: 'taxable', balance_cents: 80_000_000, expected_return_percent: null, allocation: { stock: 0.6, bond: 0.4, cash: 0 } })],
      spending: Array.from({ length: lines }, (_, i) => spendingItem({ budget_item_uuid: `item-${i}`, name: `Item ${i}`, monthly_cents: 1 })),
    });
  const answerOf = (m: RetirementModel): ProjectionJob['answer'] => ({
    plan: { uuid: 'p', name: 'P', is_scenario: false, base_plan_uuid: 'p' }, model: m, people: [], accounts: [], spending: [], income_items: [], paycheck_hints: [], cash_flows: [], removed_cash_flows: [],
    liabilities: [],
    spending_basis: { window_start: '2025-11-01', window_end: '2026-10-31', unreviewed: { count: 0, cents: 0 }, archived: { count: 0, monthly_cents: 0, names: [] }, loan_transfers: { count: 0, monthly_cents: 0 } },
    money: { currency: 'USD', us: true }, warnings: [],
  });
  const outcome = (run: Promise<unknown>): Promise<Outcome> =>
    run.then(
      () => ({ answered: true }),
      (err: unknown) => ({ answered: false, domainError: err instanceof DomainError, status: (err as { status?: unknown }).status, code: (err as { code?: unknown }).code }),
    );
  // One after another, each for a user of its own.
  const eachJob = async (m: RetirementModel) => ({
    simulation: await outcome(runSimulation(m, { paths: 100 }, SMALL_HEAP.timeLimitMs, SMALL_HEAP)),
    projection: await outcome(runProjection({ answer: answerOf(m), detail: 'summary', simulation: null }, 901, SMALL_HEAP)),
    claiming: await outcome(runClaiming(m, answerOf(m).plan, 902, SMALL_HEAP)),
  });

  const small = await eachJob(planOf(1));
  const causes: unknown[] = [];
  subscribe('worker_threads', (message) => {
    (message as { worker: Worker }).worker.once('error', (err: NodeJS.ErrnoException) => causes.push(err.code));
  });
  const starved = await eachJob(planOf(300_000));
  const usual = planOf(1);
  const next = [
    () => runProjection({ answer: answerOf(usual), detail: 'summary', simulation: null }, 901, { timeLimitMs: 20_000 }),
    () => runClaiming(usual, answerOf(usual).plan, 902, { timeLimitMs: 20_000 }),
  ];
  const after = await Promise.all(Array.from({ length: Math.max(MAX_CONCURRENT_SIMULATIONS, next.length) }, (_, i) => outcome(next[i]?.() ?? runSimulation(usual, { paths: 100 }, 20_000))));
  return { small, starved, causes, after };
}

// Started by the test (fork), not imported by it for its types and flags.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const answers = await starve();
  process.send?.(answers, () => process.exit(0));
}
