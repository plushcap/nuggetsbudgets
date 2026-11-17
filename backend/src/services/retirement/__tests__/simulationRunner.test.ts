import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMainThread, Worker } from 'node:worker_threads';
import { simulateRetirement, type RetirementModel } from '@nuggets/shared';
import { DomainError } from '../../domainErrors.js';
import { MAX_CONCURRENT_SIMULATIONS, runSimulation } from '../simulationRunner.js';
import { account, model, person, spendingItem } from './retirementFixtures.js';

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

  it('runs at most a few at once, and answers SIMULATION_BUSY to one that waits past its limit', async () => {
    const long = Array.from({ length: MAX_CONCURRENT_SIMULATIONS }, () => runSimulation(plan(), { paths: 2_000 }, 60_000));
    const waiting = await runSimulation(plan(), { paths: 100 }, 50).catch((err: unknown) => err);
    expect(waiting).toMatchObject({ status: 503, code: 'SIMULATION_BUSY' });
    await Promise.all(long);
  }, 60_000);
});
