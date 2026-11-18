import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { DEFAULT_RETIREMENT_SETTINGS, type RetirementModel, type RetirementSimulation } from '@nuggets/shared';
import { chanceText, depletionText, nextSeed, shortfallText } from '../RetirementSimulation';
import type { RetirementWorkerRequest } from '../useRetirementProjection';

const run = (depletion: Partial<RetirementSimulation['depletion']>): RetirementSimulation =>
  ({ depletion: { person_uuid: 'a', depleted_share: 0, median_year: null, p10_year: null, median_person_uuid: 'a', p10_person_uuid: 'a', median_age: null, p10_age: null, ...depletion } }) as RetirementSimulation;

describe('the simulation in words', () => {
  it('says how large and how late a shortfall is, among the markets that fall short', () => {
    const short = (over: Partial<RetirementSimulation['shortfall']>, chance = 0.2): RetirementSimulation =>
      ({
        shortfall_chance: chance,
        shortfall: { median_total_cents: 4_250_049, median_first_year: 2061, median_first_person_uuid: 'a', median_first_age: 88, before_age_chance: 0.04, early_age: 85, ...over },
      }) as RetirementSimulation;
    const nameOf = (uuid: string | null) => (uuid === 'a' ? 'Sam' : null);
    // Whole dollars: $42,500.49 is $42,500.
    expect(shortfallText(short({}), nameOf)).toEqual({ value: '$42,500', note: 'in all, the median of the markets that fall short; first short in 2061 (Sam 88)' });
    expect(shortfallText(short({ median_first_year: null }), nameOf)?.note).toBe('in all, the median of the markets that fall short');
    expect(shortfallText(short({ median_total_cents: null }, 0), nameOf)).toBeNull();
  });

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
    expect(result.current.value).toBeNull();
    act(() => worker.answer(0, { seed: 1 }));
    expect(result.current.value).toEqual({ seed: 1 });
    // A new seed is a new model: nothing until its run answers, never the old run.
    rerender({ m: b });
    expect(result.current.value).toBeNull();
    act(() => worker.answer(1, { seed: 2 }));
    expect(result.current.value).toEqual({ seed: 2 });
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
    expect(result.current.value).toEqual({ seed: 2 });
  });

  it('keeps a worker another component still waits on when one drops its run', async () => {
    vi.resetModules();
    vi.stubGlobal('Worker', FakeWorker);
    const { useRetirementSimulation } = await import('../useRetirementProjection');
    // The Overview's plan and the one compared with it, on one worker.
    const mine = model(1);
    const theirs = model(2);
    const shown = renderHook(() => useRetirementSimulation(mine));
    const compared = renderHook(() => useRetirementSimulation(theirs));
    const worker = FakeWorker.all[0] as FakeWorker;
    expect(worker.posted).toHaveLength(2);
    // The comparison closes before its run answers: the shown plan's run goes on.
    compared.unmount();
    expect(worker.terminated).toBe(false);
    act(() => worker.answer(0, { seed: 1 }));
    expect(shown.result.current.value).toEqual({ seed: 1 });
  });
});

describe('useRetirementConfidence, in a worker', () => {
  it('asks a worker of its own for the confidence answer, and ends a run no longer wanted', async () => {
    vi.resetModules();
    vi.stubGlobal('Worker', FakeWorker);
    const { useRetirementConfidence, useRetirementSimulation } = await import('../useRetirementProjection');
    const simulated = model(9);
    const sim = renderHook(() => useRetirementSimulation(simulated));
    const { result, rerender } = renderHook(({ m }) => useRetirementConfidence(m), { initialProps: { m: model(1) } });
    const simWorker = FakeWorker.all[0] as FakeWorker;
    const first = FakeWorker.all[1] as FakeWorker;
    expect(simWorker.posted.map((r) => r.kind)).toEqual(['simulate']);
    expect(first.posted[0]).toMatchObject({ kind: 'confidence' });
    rerender({ m: model(2) });
    expect(first.terminated).toBe(true);
    // The simulation's worker is another, untouched.
    expect(simWorker.terminated).toBe(false);
    const second = FakeWorker.all[2] as FakeWorker;
    act(() => second.answer(0, { basis: 'simulation' }));
    expect(result.current.value).toEqual({ basis: 'simulation' });
    sim.unmount();
  });
});
