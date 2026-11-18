import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { DEFAULT_RETIREMENT_SETTINGS, type RetirementModel } from '@nuggets/shared';
import type { RetirementSolved } from '../useRetirementProjection';

/** A worker that answers only when the test says, so the order of answers can be chosen. */
class FakeWorker extends EventTarget {
  static last: FakeWorker | null = null;
  static started = 0;
  posted: { id: number; kind: string; model: RetirementModel }[] = [];
  terminated = false;
  constructor() {
    super();
    FakeWorker.last = this;
    FakeWorker.started += 1;
  }
  postMessage(message: { id: number; kind: string; model: RetirementModel }) {
    this.posted.push(message);
  }
  answer(at: number, solved: RetirementSolved) {
    const request = this.posted[at];
    if (!request) throw new Error('no such request');
    this.dispatchEvent(new MessageEvent('message', { data: { id: request.id, answer: solved } }));
  }
  /** The worker didn't load, or threw outside a request. */
  fail() {
    this.dispatchEvent(new Event('error'));
  }
  /** The engine threw for one request, which the worker caught and said. */
  failRequest(at: number) {
    const request = this.posted[at];
    if (!request) throw new Error('no such request');
    this.dispatchEvent(new MessageEvent('message', { data: { id: request.id, failed: true } }));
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

/** The engine's solvers, counted: a worker's failure must never run them on the page. */
const engine = vi.hoisted(() => ({ calls: 0 }));

/** The hook's module, fresh, with the fake worker in place (the module keeps one worker for the page). */
async function load() {
  vi.resetModules();
  vi.stubGlobal('Worker', FakeWorker);
  vi.doMock('@nuggets/shared', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@nuggets/shared')>();
    return {
      ...actual,
      earliestRetirement: (...args: Parameters<typeof actual.earliestRetirement>) => {
        engine.calls += 1;
        return actual.earliestRetirement(...args);
      },
      maxSustainableSpending: (...args: Parameters<typeof actual.maxSustainableSpending>) => {
        engine.calls += 1;
        return actual.maxSustainableSpending(...args);
      },
    };
  });
  engine.calls = 0;
  FakeWorker.started = 0;
  return (await import('../useRetirementProjection')).useRetirementSolved;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('@nuggets/shared');
});

describe('useRetirementSolved, in a worker', () => {
  it('answers only the model it was asked for: another plan’s answer is never shown', async () => {
    const useRetirementSolved = await load();
    const a = model('2027-01-01');
    const b = model('2028-01-01');
    const { result, rerender } = renderHook(({ m }) => useRetirementSolved(m), { initialProps: { m: a } });
    expect(result.current).toMatchObject({ status: 'working', value: null });
    const worker = FakeWorker.last as FakeWorker;
    act(() => worker.answer(0, solved(100)));
    expect(result.current.status).toBe('done');
    expect(result.current.value?.sustainable.monthly_spending_cents).toBe(100);

    rerender({ m: b });
    // B's answer hasn't come: not A's.
    expect(result.current).toMatchObject({ status: 'working', value: null });
    // A late answer to the first request changes nothing.
    act(() => worker.answer(0, solved(999)));
    expect(result.current.value).toBeNull();
    act(() => worker.answer(1, solved(200)));
    expect(result.current.value?.sustainable.monthly_spending_cents).toBe(200);
  });

  it('says it failed when the worker fails, never works it out on the page, and retries in a fresh worker', async () => {
    const useRetirementSolved = await load();
    const m = model('2027-01-01');
    const { result } = renderHook(() => useRetirementSolved(m));
    const worker = FakeWorker.last as FakeWorker;
    act(() => worker.fail());
    expect(worker.terminated).toBe(true);
    expect(result.current).toMatchObject({ status: 'failed', value: null });
    // Not on the page's thread: the solvers never ran here.
    expect(engine.calls).toBe(0);

    act(() => result.current.retry());
    expect(result.current).toMatchObject({ status: 'working', value: null });
    const fresh = FakeWorker.last as FakeWorker;
    expect(fresh).not.toBe(worker);
    expect(FakeWorker.started).toBe(2);
    expect(fresh.posted).toHaveLength(1);
    act(() => fresh.answer(0, solved(300)));
    expect(result.current.status).toBe('done');
    expect(result.current.value?.sustainable.monthly_spending_cents).toBe(300);
    expect(engine.calls).toBe(0);
  });

  it('says a request failed when the worker caught the engine’s error, and posts it again on retry', async () => {
    const useRetirementSolved = await load();
    const m = model('2027-01-01');
    const { result } = renderHook(() => useRetirementSolved(m));
    const worker = FakeWorker.last as FakeWorker;
    act(() => worker.failRequest(0));
    expect(result.current).toMatchObject({ status: 'failed', value: null });
    // The worker itself is well: kept for anyone else waiting on it.
    expect(worker.terminated).toBe(false);
    act(() => result.current.retry());
    expect(result.current.status).toBe('working');
    expect(worker.posted).toHaveLength(2);
    act(() => worker.answer(1, solved(400)));
    expect(result.current.value?.sustainable.monthly_spending_cents).toBe(400);
    expect(engine.calls).toBe(0);
  });
});

describe('useRetirementSolved, without workers (the tests’ DOM)', () => {
  it('works the answer out on the page, which is no worker failure', async () => {
    vi.resetModules();
    vi.stubGlobal('Worker', undefined);
    const { useRetirementSolved } = await import('../useRetirementProjection');
    const m = model('2027-01-01');
    const { result } = renderHook(() => useRetirementSolved(m));
    expect(result.current.status).toBe('done');
    expect(result.current.value?.sustainable.achievable).toBe(true);
  });
});
