import { afterEach, describe, expect, it, vi } from 'vitest';
import { fork } from 'node:child_process';
import path from 'node:path';
import { isMainThread, Worker } from 'node:worker_threads';
import { RetirementFiguresOutOfRange, SIMULATION_WORK_BUDGET, collapseSpending, projectRetirement, retirementModelWarnings, simulationPathsWithinBudget, runProjectionJob, simulateRetirement, simulationPathWork, simulationPathsAllowed, type ProjectionJob, type RetirementModel } from '@nuggets/shared';
import { DomainError } from '../../domainErrors.js';
import { MAX_CONCURRENT_SIMULATIONS, MODEL_WARNINGS_INLINE_ROWS, runModelWarnings, runProjection, runSimulation } from '../simulationRunner.js';
import { account, cashFlow, model, person, spendingItem } from './retirementFixtures.js';
import { STARVED_PROCESS_FLAGS, type StarvedAnswers } from './starvedWorkers.js';

const plan = (): RetirementModel =>
  model({
    people: [person({ birth_date: '1962-03-15', planning_age_years: 92 })],
    accounts: [account({ uuid: 'b', tax_treatment: 'taxable', balance_cents: 80_000_000, expected_return_percent: null, allocation: { stock: 0.6, bond: 0.4, cash: 0 } })],
    spending: [spendingItem({ monthly_cents: 300_000 })],
  });

afterEach(() => {
  vi.useRealTimers();
});

describe('runSimulation', () => {
  it('answers in a worker thread what the engine answers on this one', async () => {
    expect(isMainThread).toBe(true);
    const run = await runSimulation(plan(), { paths: 120, seed: 9 });
    expect(run).toEqual(simulateRetirement(plan(), { paths: 120, seed: 9 }));
  });

  it('stops a run past its time limit and answers a 503 refusal', async () => {
    // 2,000 paths with the spending solved take far longer than 1 ms.
    const refused = await runSimulation(plan(), { paths: 2_000 }, 1).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(DomainError);
    expect(refused).toMatchObject({ status: 503, code: 'SIMULATION_TIMED_OUT' });
    // The slot is given back: the next run runs.
    await expect(runSimulation(plan(), { paths: 100, solve_spending: false })).resolves.toMatchObject({ paths: 100 });
  });

  it('ends the worker at once when the model can’t be sent to it', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const started = Date.now();
    const unsendable = { ...plan(), f: () => 1 } as unknown as RetirementModel;
    await expect(runSimulation(unsendable, { paths: 10 }, 60_000)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(terminate).toHaveBeenCalled();
    terminate.mockRestore();
  });

  it('ends the worker when the request is given up, and frees its slot', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    const gone = new AbortController();
    const started = Date.now();
    const run = runSimulation(plan(), { paths: 2_000 }, 60_000, { signal: gone.signal }).catch((err: unknown) => err);
    setTimeout(() => gone.abort(), 50);
    expect(await run).toMatchObject({ code: 'SIMULATION_ABORTED' });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(terminate).toHaveBeenCalled();
    terminate.mockRestore();
    // Every slot is free again: as many runs as there are slots start at once and finish.
    await expect(Promise.all(Array.from({ length: MAX_CONCURRENT_SIMULATIONS }, () => runSimulation(plan(), { paths: 20, solve_spending: false }, 5_000)))).resolves.toHaveLength(
      MAX_CONCURRENT_SIMULATIONS,
    );
  }, 60_000);
});

/** What starvedWorkers.ts answers, run in a process of its own (why is there). */
function starvedAnswers(): Promise<StarvedAnswers> {
  return new Promise((resolve, reject) => {
    const child = fork(path.join(import.meta.dirname, 'starvedWorkers.ts'), {
      execArgv: STARVED_PROCESS_FLAGS,
      // A --max-old-space-size in NODE_OPTIONS would win over the workers' own limits.
      env: { ...process.env, NODE_OPTIONS: '' },
      silent: true,
      timeout: 100_000,
    });
    let answers: StarvedAnswers | undefined;
    let output = '';
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-4_000);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.once('message', (message) => {
      answers = message as StarvedAnswers;
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (answers) resolve(answers);
      else reject(new Error(`The starved workers' process ended (${signal ?? code}) without its answers:\n${output}`));
    });
  });
}

describe('a worker out of memory', () => {
  it('is a 503 SIMULATION_FAILED refusal, not a bare error, and gives back its slot and its user’s turn', async () => {
    const { small, starved, causes, after } = await starvedAnswers();
    // The heap is enough for the engine: it is the 300,000 budget lines the worker can't hold.
    expect(small).toEqual({ simulation: { answered: true }, projection: { answered: true }, claiming: { answered: true } });
    const refused = { answered: false, domainError: true, status: 503, code: 'SIMULATION_FAILED' };
    expect(starved).toEqual({ simulation: refused, projection: refused, claiming: refused });
    expect(causes).toEqual(Array.from({ length: 3 }, () => 'ERR_WORKER_OUT_OF_MEMORY'));
    // Every slot is free again, and both users may run another.
    expect(after).toEqual(Array.from({ length: after.length }, () => ({ answered: true })));
    expect(after.length).toBeGreaterThanOrEqual(MAX_CONCURRENT_SIMULATIONS);
  }, 120_000);
});

describe('runProjection', () => {
  const job = (m: RetirementModel, simulation: ProjectionJob['simulation'] = null): ProjectionJob => ({
    answer: { plan: { uuid: 'p', name: 'Plan', is_scenario: false, base_plan_uuid: 'p' }, model: m, people: [], accounts: [], spending: [], income_items: [], paycheck_hints: [], cash_flows: [], removed_cash_flows: [],
    liabilities: [],
    spending_basis: { window_start: '2025-11-01', window_end: '2026-10-31', unreviewed: { count: 0, cents: 0 }, archived: { count: 0, monthly_cents: 0, names: [] }, loan_transfers: { count: 0, monthly_cents: 0 } },
    money: { currency: 'USD', us: true }, warnings: [] },
    detail: 'summary',
    simulation,
  });

  it('answers the projection route’s whole answer from a worker thread, the same as on this one', async () => {
    const postMessage = vi.spyOn(Worker.prototype, 'postMessage');
    const answer = await runProjection(job(plan()), 1);
    expect(answer).toEqual(runProjectionJob(job(plan())));
    // The engine's work went to the worker: the projection and both solvers, not only a simulation.
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'projection' }));
    postMessage.mockRestore();
  });

  it('runs one projection a user at a time: another while theirs runs is 429 PROJECTION_IN_PROGRESS', async () => {
    const first = runProjection(job(plan(), { paths: 1_000, wanted: 1_000 }), 7);
    const second = await runProjection(job(plan()), 7).catch((err: unknown) => err);
    expect(second).toMatchObject({ status: 429, code: 'PROJECTION_IN_PROGRESS' });
    // Another user's runs meanwhile.
    await expect(runProjection(job(plan()), 8)).resolves.toMatchObject({ summary: expect.any(Object) });
    await first;
    // Theirs done, the next one runs.
    await expect(runProjection(job(plan()), 7)).resolves.toMatchObject({ summary: expect.any(Object) });
  }, 60_000);

  it('refuses figures too large to write as exact cents (422 PROJECTION_OUT_OF_RANGE), never malformed text', () => {
    // A 50% return on $100 billion for a century: past 2^53 cents.
    const huge = model({
      people: [person({ birth_date: '2000-01-15', planning_age_years: 120, retirement_age_months: null, annual_salary_cents: 0 })],
      accounts: [account({ uuid: 'b', tax_treatment: 'roth', balance_cents: 10_000_000_000_000, expected_return_percent: 50, allocation: { stock: 1, bond: 0, cash: 0 } })],
      spending: [],
    });
    expect(() => runProjectionJob(job(huge))).toThrow(RetirementFiguresOutOfRange);
    return expect(runProjection(job(huge), 9)).rejects.toMatchObject({ status: 422, code: 'PROJECTION_OUT_OF_RANGE' });
  }, 60_000);
});

describe('runModelWarnings', () => {
  it('answers a large model’s warnings from a worker, and a note in their place when the worker fails', async () => {
    const lines = Array.from({ length: MODEL_WARNINGS_INLINE_ROWS + 1 }, (_, i) => spendingItem({ budget_item_uuid: `s${i}`, monthly_cents: 100 }));
    const large = { ...plan(), spending: lines };
    expect(await runModelWarnings(large)).toEqual(retirementModelWarnings(large));
    // A model the worker can't be sent: no warnings to give, and the model still answers.
    const unsendable = { ...large, f: () => 1 } as unknown as RetirementModel;
    expect((await runModelWarnings(unsendable)).map((w) => w.code)).toEqual(['WARNINGS_UNAVAILABLE']);
  });
});

describe('simulationPathsAllowed', () => {
  it('lets a typical plan run the route’s 2,000 paths and the largest the limits allow far fewer, in budget', () => {
    expect(simulationPathsAllowed(plan(), 100)).toBeGreaterThanOrEqual(2_000);
    // A newborn to 120 (121 years) with 200 cash flows and 100 budget lines: about 500 paths.
    const largest = model({
      start_date: '2026-11-17',
      people: [person({ birth_date: '2026-11-17', planning_age_years: 120 }), ...Array.from({ length: 7 }, (_, i) => person({ uuid: `p${i}`, birth_date: '1980-01-01' }))],
      cash_flows: Array.from({ length: 200 }, (_, i) => cashFlow({ uuid: `f${i}` })),
      spending: Array.from({ length: 100 }, (_, i) => spendingItem({ budget_item_uuid: `s${i}` })),
    });
    const allowed = simulationPathsAllowed(largest, 100);
    expect(allowed).toBeLessThan(1_000);
    expect(allowed * simulationPathWork(largest)).toBeLessThanOrEqual(SIMULATION_WORK_BUDGET);
    // An included account costs a path about 15 rows' work: 40 of them halve the paths.
    const accounts = { ...largest, accounts: Array.from({ length: 40 }, (_, i) => account({ uuid: `a${i}` })) };
    expect(simulationPathWork(accounts) - simulationPathWork(largest)).toBe(121 * 15 * 40);
    expect(simulationPathsAllowed(accounts, 100)).toBeLessThan(allowed / 2 + 50);
    // Lines that behave alike are summed: 6,000 of a kind cost what one does.
    const alike = { ...largest, spending: Array.from({ length: 6_000 }, (_, i) => spendingItem({ budget_item_uuid: `x${i}` })) };
    expect(collapseSpending(alike).spending).toHaveLength(1);
    expect(simulationPathsAllowed(alike, 100)).toBeGreaterThan(allowed);
    // 6,000 that each differ (a change of their own): past the budget at the fewest paths, so refused; never under the floor.
    const distinct = {
      ...largest,
      spending: Array.from({ length: 6_000 }, (_, i) => spendingItem({ budget_item_uuid: `d${i}`, fate: 'changes', change_percent: -(i % 99) - Math.floor(i / 99) / 100, milestone: { kind: 'retirement', person_uuid: null } })),
    };
    expect(simulationPathsAllowed(distinct, 100)).toBe(100);
    expect(simulationPathsWithinBudget(distinct)).toBeLessThan(100);
  });
});

describe('collapseSpending', () => {
  it('sums the lines that behave alike, and leaves a model of few lines as it is', () => {
    const few = plan();
    expect(collapseSpending(few)).toBe(few);
    const lines = Array.from({ length: 150 }, (_, i) =>
      spendingItem({ budget_item_uuid: `l${i}`, monthly_cents: 1_000 + i, essential: i % 2 === 0, inflation_class: i % 3 === 0 ? 'healthcare' : 'general' }),
    );
    const many = { ...few, spending: lines };
    const collapsed = collapseSpending(many);
    expect(collapsed.spending).toHaveLength(4);
    expect(collapsed.spending.reduce((sum, s) => sum + s.monthly_cents, 0)).toBe(lines.reduce((sum, s) => sum + s.monthly_cents, 0));
    // The same spending each year, to a cent a line.
    const before = projectRetirement(many).years;
    const after = projectRetirement(collapsed).years;
    before.forEach((y, i) => expect(Math.abs(y.spending.total_cents - (after[i]?.spending.total_cents ?? 0))).toBeLessThanOrEqual(150));
  });
});

describe('runSimulation, slots', () => {
  it('runs at most a few at once, and answers SIMULATION_BUSY to one that waits past its limit', async () => {
    const long = Array.from({ length: MAX_CONCURRENT_SIMULATIONS }, () => runSimulation(plan(), { paths: 2_000 }, 60_000));
    const waiting = await runSimulation(plan(), { paths: 100 }, 50).catch((err: unknown) => err);
    expect(waiting).toMatchObject({ status: 503, code: 'SIMULATION_BUSY' });
    await Promise.all(long);
  }, 60_000);
});
