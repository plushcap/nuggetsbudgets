import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMainThread, Worker } from 'node:worker_threads';
import { RetirementFiguresOutOfRange, SIMULATION_WORK_BUDGET, runProjectionJob, simulateRetirement, simulationPathWork, simulationPathsAllowed, type ProjectionJob, type RetirementModel } from '@nuggets/shared';
import { DomainError } from '../../domainErrors.js';
import { MAX_CONCURRENT_SIMULATIONS, runProjection, runSimulation } from '../simulationRunner.js';
import { account, cashFlow, model, person, spendingItem } from './retirementFixtures.js';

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

  it('answers a worker out of memory as a 503 SIMULATION_FAILED refusal, not a bare error', async () => {
    // A 16 MB heap can't hold a model with 300,000 budget lines (the worker reads it into its own heap).
    const heavy = { ...plan(), spending: Array.from({ length: 300_000 }, (_, i) => spendingItem({ budget_item_uuid: `item-${i}`, name: `Item ${i}`, monthly_cents: 1 })) };
    const refused = await runSimulation(heavy, { paths: 100 }, 60_000, { resourceLimits: { maxOldGenerationSizeMb: 16 } }).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(DomainError);
    expect(refused).toMatchObject({ status: 503, code: 'SIMULATION_FAILED' });
    // The slot is given back.
    await expect(runSimulation(plan(), { paths: 100, solve_spending: false })).resolves.toMatchObject({ paths: 100 });
  }, 60_000);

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

describe('runProjection', () => {
  const job = (m: RetirementModel, simulation: ProjectionJob['simulation'] = null): ProjectionJob => ({
    answer: { plan: { uuid: 'p', name: 'Plan', is_scenario: false, base_plan_uuid: 'p' }, model: m, people: [], accounts: [], spending: [], income_items: [], cash_flows: [], removed_cash_flows: [], warnings: [] },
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
    // Never under the fewest a run has.
    expect(simulationPathsAllowed({ ...largest, spending: Array.from({ length: 50_000 }, (_, i) => spendingItem({ budget_item_uuid: `x${i}` })) }, 100)).toBe(100);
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
