import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { DEFAULT_RETIREMENT_SETTINGS, type RetirementModel } from '@nuggets/shared';
import type { RetirementSolved } from '../useRetirementProjection';

/** A worker that answers only when the test says, so the order of answers can be chosen. */
class FakeWorker extends EventTarget {
  static last: FakeWorker | null = null;
  posted: { id: number; kind: string; model: RetirementModel }[] = [];
  terminated = false;
  constructor() {
    super();
    FakeWorker.last = this;
  }
  postMessage(message: { id: number; kind: string; model: RetirementModel }) {
    this.posted.push(message);
  }
  answer(at: number, solved: RetirementSolved) {
    const request = this.posted[at];
    if (!request) throw new Error('no such request');
    this.dispatchEvent(new MessageEvent('message', { data: { id: request.id, answer: solved } }));
  }
  fail() {
    this.dispatchEvent(new Event('error'));
  }
  terminate() {
    this.terminated = true;
  }
}

const model = (start_date: string): RetirementModel => ({ start_date, people: [], accounts: [], spending: [], cash_flows: [], settings: DEFAULT_RETIREMENT_SETTINGS });
const solved = (cents: number): RetirementSolved => ({
  earliest: [],
  sustainable: { scope: 'all', multiplier: 1, monthly_spending_cents: cents, year: 2027, achievable: true, capped: false },
});

/** The hook's module, fresh, with the fake worker in place (the module keeps one worker for the page). */
async function load() {
  vi.resetModules();
  vi.stubGlobal('Worker', FakeWorker);
  return (await import('../useRetirementProjection')).useRetirementSolved;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useRetirementSolved, in a worker', () => {
  it('answers only the model it was asked for: another plan’s answer is never shown', async () => {
    const useRetirementSolved = await load();
    const a = model('2027-01-01');
    const b = model('2028-01-01');
    const { result, rerender } = renderHook(({ m }) => useRetirementSolved(m), { initialProps: { m: a } });
    expect(result.current).toBeNull();
    const worker = FakeWorker.last as FakeWorker;
    act(() => worker.answer(0, solved(100)));
    expect(result.current?.sustainable.monthly_spending_cents).toBe(100);

    rerender({ m: b });
    // B's answer hasn't come: not A's.
    expect(result.current).toBeNull();
    // A late answer to the first request changes nothing.
    act(() => worker.answer(0, solved(999)));
    expect(result.current).toBeNull();
    act(() => worker.answer(1, solved(200)));
    expect(result.current?.sustainable.monthly_spending_cents).toBe(200);
  });

  it('works it out on the page when the worker fails, and ends the worker', async () => {
    const useRetirementSolved = await load();
    const { result } = renderHook(() => useRetirementSolved(model('2027-01-01')));
    const worker = FakeWorker.last as FakeWorker;
    act(() => worker.fail());
    expect(worker.terminated).toBe(true);
    expect(result.current?.earliest).toEqual([]);
    expect(result.current?.sustainable.achievable).toBe(true);
  });
});
