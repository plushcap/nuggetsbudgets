import { describe, it, expect } from 'vitest';
import { matchUserPatterns, regexRuleVerdicts } from '../userRegex';

/**
 * A worker that answers as userRegex.worker.ts does, except for the patterns in `stuck`, which
 * never answer (a pattern that backtracks without end). It records what was started and ended.
 */
function fakeWorkers(stuck: readonly string[] = []) {
  const started: FakeWorker[] = [];
  class FakeWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    terminated = false;
    asked: string[] = [];
    constructor() {
      started.push(this);
      queueMicrotask(() => this.onmessage?.({ data: { ready: true } } as MessageEvent));
    }
    postMessage({ pattern, text }: { pattern: string; text: string }) {
      this.asked.push(pattern);
      if (stuck.includes(pattern)) return;
      queueMicrotask(() => this.onmessage?.({ data: { matches: new RegExp(pattern, 'i').test(text) } } as MessageEvent));
    }
    terminate() {
      this.terminated = true;
    }
  }
  return { started, start: () => new FakeWorker() as unknown as Worker };
}

describe('matchUserPatterns', () => {
  it('answers each pattern in order, ignoring case, from one worker it ends afterwards', async () => {
    const { started, start } = fakeWorkers();
    expect(await matchUserPatterns(['^ach\\s+\\d+', 'card'], 'ACH 4471 PAYROLL', { start })).toEqual([true, false]);
    expect(started).toHaveLength(1);
    expect(started[0].terminated).toBe(true);
  });

  it('ends a pattern that runs past the limit with its worker, reports it as not tried, and carries on in a new one', async () => {
    const { started, start } = fakeWorkers(['slow']);
    expect(await matchUserPatterns(['a', 'slow', 'b'], 'abc', { start, limitMs: 20 })).toEqual([true, null, true]);
    expect(started.map((worker) => worker.asked)).toEqual([['a', 'slow'], ['b']]);
    expect(started.every((worker) => worker.terminated)).toBe(true);
  });

  it("never sends a pattern the rule form would refuse, and starts no worker for it", async () => {
    const { started, start } = fakeWorkers();
    expect(await matchUserPatterns(['(a+)+$'], 'aaaaaaaaaaaaaaaaaaaaaaaaaaaa!', { start })).toEqual([null]);
    expect(started).toHaveLength(0);
  });

  it('reports every pattern as not tried where there are no workers (it never falls back to the page)', async () => {
    expect(typeof Worker).toBe('undefined');
    expect(await matchUserPatterns(['m[a4]rt'], 'SUPERM4RT')).toEqual([null]);
    expect(await regexRuleVerdicts([{ id: 7, method: 'regex', matching_text: 'm[a4]rt' }], 'SUPERM4RT')).toEqual(new Map([[7, null]]));
  });
});
