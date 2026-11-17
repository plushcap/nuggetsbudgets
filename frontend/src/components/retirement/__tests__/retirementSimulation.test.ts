import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { DEFAULT_RETIREMENT_SETTINGS, type RetirementModel, type RetirementSimulation } from '@nuggets/shared';
import { chanceText, depletionText, nextSeed } from '../RetirementSimulation';
import type { RetirementWorkerRequest } from '../useRetirementProjection';

const run = (depletion: Partial<RetirementSimulation['depletion']>): RetirementSimulation =>
  ({ depletion: { person_uuid: 'a', depleted_share: 0, median_year: null, p10_year: null, median_person_uuid: 'a', p10_person_uuid: 'a', median_age: null, p10_age: null, ...depletion } }) as RetirementSimulation;

describe('the simulation in words', () => {
  it('says a chance as a whole percent, never 0% or 100% when it isn’t', () => {
    expect(chanceText(0)).toBe('0%');
    expect(chanceText(1)).toBe('100%');
    expect(chanceText(0.004)).toBe('under 1%');
    expect(chanceText(0.996)).toBe('over 99%');
    expect(chanceText(0.8749)).toBe('87%');
  });

  it('says when the money runs out by the median, then one path in ten', () => {
    const sam = (uuid: string | null) => (uuid === 'a' ? 'Sam' : uuid === 'b' ? 'Kim' : null);
    expect(depletionText(run({}), sam)).toEqual({ value: 'In no market', note: 'no path runs out' });
    expect(depletionText(run({ depleted_share: 0.6, median_year: 2058, median_age: 88, p10_year: 2050, p10_age: 80 }), sam)).toEqual({
      value: 'By 2058',
      note: 'in half the markets (Sam 88); 1 in 10 by 2050 (Sam 80)',
    });
    expect(depletionText(run({ depleted_share: 0.2, p10_year: 2061, p10_age: 91 }), sam)).toEqual({ value: '1 in 10 by 2061', note: 'Sam 91 then; most markets last the plan' });
    // After the first death, the survivor's age.
    expect(depletionText(run({ depleted_share: 0.7, median_year: 2060, median_person_uuid: 'b', median_age: 86 }), sam)).toEqual({ value: 'By 2060', note: 'in half the markets (Kim 86)' });
    expect(depletionText(run({ depleted_share: 0.05 }), sam)).toEqual({ value: 'Rarely', note: '5% of markets run out' });
  });

  it('picks a new seed in range, never the one just run', () => {
    const draws = [0.5, 0.5, 0.25];
    const random = () => draws.shift() ?? 0;
    const current = 1 + Math.floor(0.5 * 2_147_483_647);
    expect(nextSeed(current, random)).toBe(1 + Math.floor(0.25 * 2_147_483_647));
    expect(nextSeed(5, () => 0.999999999)).toBeLessThanOrEqual(2_147_483_647);
    expect(nextSeed(5, () => 0)).toBe(1);
  });
});

/** A worker that answers only when the test says. */
class FakeWorker extends EventTarget {
  static all: FakeWorker[] = [];
  posted: RetirementWorkerRequest[] = [];
  constructor() {
    super();
    FakeWorker.all.push(this);
  }
  postMessage(message: RetirementWorkerRequest) {
    this.posted.push(message);
  }
  answer(at: number, answer: unknown) {
    const request = this.posted[at];
    if (!request) throw new Error('no such request');
    this.dispatchEvent(new MessageEvent('message', { data: { id: request.id, answer } }));
  }
  terminated = false;
  terminate() {
    this.terminated = true;
  }
}

const model = (seed: number): RetirementModel => ({
  start_date: '2027-01-01',
  people: [],
  accounts: [],
  spending: [],
  cash_flows: [],
  settings: { ...DEFAULT_RETIREMENT_SETTINGS, simulation: { ...DEFAULT_RETIREMENT_SETTINGS.simulation, seed } },
});

afterEach(() => {
  vi.unstubAllGlobals();
  FakeWorker.all = [];
});

describe('useRetirementSimulation, in a worker', () => {
  it('asks its own worker to simulate, and shows only the answer for the model shown', async () => {
    vi.resetModules();
    vi.stubGlobal('Worker', FakeWorker);
    const { useRetirementSimulation } = await import('../useRetirementProjection');
    const a = model(1);
    const b = model(2);
    const { result, rerender } = renderHook(({ m }) => useRetirementSimulation(m), { initialProps: { m: a } });
    const worker = FakeWorker.all[0] as FakeWorker;
    expect(worker.posted[0]).toMatchObject({ kind: 'simulate', model: a });
    expect(result.current).toBeNull();
    act(() => worker.answer(0, { seed: 1 }));
    expect(result.current).toEqual({ seed: 1 });
    // A new seed is a new model: nothing until its run answers, never the old run.
    rerender({ m: b });
    expect(result.current).toBeNull();
    act(() => worker.answer(1, { seed: 2 }));
    expect(result.current).toEqual({ seed: 2 });
  });

  it('ends a run no longer wanted, and asks a new worker for the next', async () => {
    vi.resetModules();
    vi.stubGlobal('Worker', FakeWorker);
    const { useRetirementSimulation } = await import('../useRetirementProjection');
    const { result, rerender } = renderHook(({ m }) => useRetirementSimulation(m), { initialProps: { m: model(1) } });
    const first = FakeWorker.all[0] as FakeWorker;
    rerender({ m: model(2) });
    expect(first.terminated).toBe(true);
    const second = FakeWorker.all[1] as FakeWorker;
    expect(second.posted).toHaveLength(1);
    act(() => second.answer(0, { seed: 2 }));
    expect(result.current).toEqual({ seed: 2 });
  });
});
