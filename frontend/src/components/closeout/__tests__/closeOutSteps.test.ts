import { describe, it, expect } from 'vitest';
import type { EnvelopeReconciliation } from '../../../services/api';
import { closeOutSteps, type CloseOutProgress } from '../closeOutSteps';

const reconciled = (amount: number): EnvelopeReconciliation => ({
  envelope_account: { uuid: 'env-1', name: 'Envelopes', icon: null, actual_balance: 100 + amount },
  budget_summary: { expected_balance: 100, envelope_items_count: 1, total_budgeted: 100, total_spent: 0 },
  variance: { amount, status: amount > 0 ? 'overfunded' : amount < 0 ? 'underfunded' : 'balanced', percentage: 0 },
});

/** A period with nothing left to do; each case changes what it is about. */
const finished: CloseOutProgress = {
  loading: false,
  failed: false,
  itemCount: 4,
  overspentCount: 0,
  zeroBalanceAccounts: [{ is_balanced: true }, { is_balanced: true }],
  envelope: reconciled(0),
  envelopeUnavailable: false,
  hasEnvelopeAccount: true,
};
const steps = (change: Partial<CloseOutProgress> = {}) =>
  closeOutSteps({ ...finished, ...change }).map((step) => `${step.title}: ${step.status}, ${String(step.note)}`);

describe('closeOutSteps', () => {
  it('every step done: nothing is left to reconcile', () => {
    expect(steps()).toEqual([
      'Review statement: done, Nothing overspent',
      'Balance accounts: done, 2 of 2 balanced',
      'Reconcile envelopes: done, Balanced',
      'Close period: done, Nothing left to reconcile',
    ]);
  });

  it('the first unfinished step is the one in hand; the others wait, done ones stay done', () => {
    expect(steps({ zeroBalanceAccounts: [{ is_balanced: true }, { is_balanced: false }, { is_balanced: false }], envelope: reconciled(-12.5) })).toEqual([
      'Review statement: done, Nothing overspent',
      'Balance accounts: current, 1 of 3 balanced',
      'Reconcile envelopes: todo, $12.50 variance',
      'Close period: todo, 2 steps to finish first',
    ]);
  });

  it('counts the overspent items, one or many', () => {
    expect(steps({ overspentCount: 1 })[0]).toBe('Review statement: current, 1 item overspent');
    expect(steps({ overspentCount: 3 })[0]).toBe('Review statement: current, 3 items overspent');
    expect(steps({ overspentCount: 3 })[3]).toBe('Close period: todo, 1 step to finish first');
  });

  it('a period without budget items has no statement to review', () => {
    expect(steps({ itemCount: 0 })[0]).toBe('Review statement: current, No budget items this period');
  });

  it('nothing to balance or reconcile is nothing to do, said as what it is', () => {
    expect(steps({ zeroBalanceAccounts: [] })[1]).toBe('Balance accounts: done, No zero-balance accounts');
    expect(steps({ envelope: null, hasEnvelopeAccount: false })[2]).toBe('Reconcile envelopes: done, No envelope account');
    expect(steps({ envelope: null })[2]).toBe('Reconcile envelopes: done, Nothing to reconcile');
  });

  it('an envelope balance that cannot be worked out is not a finished step', () => {
    expect(steps({ envelope: null, envelopeUnavailable: true }).slice(2)).toEqual([
      'Reconcile envelopes: current, Unavailable',
      'Close period: todo, 1 step to finish first',
    ]);
  });

  it('claims nothing while loading, or when the data did not load', () => {
    expect(steps({ loading: true }).every((step) => step.endsWith('todo, Checking…'))).toBe(true);
    expect(steps({ failed: true }).every((step) => step.endsWith("todo, Didn't load"))).toBe(true);
  });
});
