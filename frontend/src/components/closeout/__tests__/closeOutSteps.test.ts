import { describe, it, expect } from 'vitest';
import type { CloseOutStatusResponse } from '@nuggets/shared';
import { closeOutSteps } from '../closeOutSteps';

/** A period with every check done, ended and open; each case changes what it is about. */
const ready: CloseOutStatusResponse = {
  period: {
    uuid: '019a3b2c-1d2e-7f00-8a00-000000000001',
    name: 'October 2031',
    start_date: '2031-10-01',
    end_date: '2031-10-31',
    closed_at: null,
    closed_by_name: null,
    closed_unchecked: false,
    reopened_at: null,
    reopened_by_name: null,
  },
  closed: false,
  steps: [
    { key: 'statement', title: 'Review statement', complete: true, note: 'Nothing overspent' },
    { key: 'accounts', title: 'Balance accounts', complete: true, note: '2 of 2 balanced' },
    { key: 'envelopes', title: 'Reconcile envelopes', complete: true, note: 'Balanced' },
  ],
  steps_complete: true,
  ended: true,
  can_close: true,
  blockers: [],
  close_first: null,
  earlier_open: 0,
  earlier_closable: 0,
  can_close_earlier: false,
  reopen_first: null,
  reopen_blocker: null,
  can_reopen: false,
  may_reopen: false,
};
const steps = (change: Partial<CloseOutStatusResponse> = {}) =>
  closeOutSteps({ state: 'ready', status: { ...ready, ...change } }).map((step) => `${step.title}: ${step.status}, ${String(step.note)}`);

describe('closeOutSteps', () => {
  it("shows the server's checks, and the close as the step in hand once they are done", () => {
    expect(steps()).toEqual([
      'Review statement: done, Nothing overspent',
      'Balance accounts: done, 2 of 2 balanced',
      'Reconcile envelopes: done, Balanced',
      'Close period: current, Ready to close',
    ]);
  });

  it('the first unfinished check is the one in hand; the others wait, done ones stay done', () => {
    expect(steps({
      steps: [
        ready.steps[0]!,
        { key: 'accounts', title: 'Balance accounts', complete: false, note: '1 of 3 balanced' },
        { key: 'envelopes', title: 'Reconcile envelopes', complete: false, note: '$12.50 variance' },
      ],
      steps_complete: false,
      can_close: false,
    })).toEqual([
      'Review statement: done, Nothing overspent',
      'Balance accounts: current, 1 of 3 balanced',
      'Reconcile envelopes: todo, $12.50 variance',
      'Close period: todo, 2 steps to finish first',
    ]);
  });

  it("waits for the period's last day when the checks are done before it ends", () => {
    expect(steps({ ended: false, can_close: false })[3]).toBe('Close period: current, After its last day');
  });

  it('waits for the earlier period that is closed first, whatever else is left', () => {
    const closeFirst = { uuid: '019a3b2c-1d2e-7f00-8a00-000000000002', name: 'September 2031', year: 2031, month_number: 9 };
    expect(steps({ can_close: false, close_first: closeFirst, earlier_open: 1 })[3]).toBe('Close period: current, After September 2031');
    expect(steps({
      steps: [ready.steps[0]!, ready.steps[1]!, { key: 'envelopes', title: 'Reconcile envelopes', complete: false, note: '$12.50 variance' }],
      steps_complete: false,
      can_close: false,
      close_first: closeFirst,
      earlier_open: 1,
    })[3]).toBe('Close period: todo, After September 2031');
  });

  it('a closed period has every step done, with the day it was closed', () => {
    const closed = steps({ closed: true, can_close: false, period: { ...ready.period, closed_at: '2031-11-03T15:00:00.000Z' } });
    expect(closed.slice(0, 3).every((step) => step.includes(': done, '))).toBe(true);
    expect(closed[3]).toMatch(/^Close period: done, Closed .*2031/);
  });

  it('says so while the status loads, and when it failed to', () => {
    expect(closeOutSteps({ state: 'loading' }).map((step) => `${step.status}, ${String(step.note)}`)).toEqual(Array(4).fill('todo, Checking…'));
    expect(closeOutSteps({ state: 'failed' }).map((step) => `${step.status}, ${String(step.note)}`)).toEqual(Array(4).fill("todo, Didn't load"));
  });
});
