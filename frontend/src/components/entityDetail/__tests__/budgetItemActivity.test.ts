import { describe, it, expect } from 'vitest';
import type { BudgetEventHistory, Transaction } from '../../../services/api';
import { pinTimeZone } from '../../../test/timeZone';
import { activityRows, eventDay, eventLabel, itemKind, percentOf, signedEventAmount, transactionLabel } from '../budgetItemActivity';

const event = (id: number, extra: Partial<BudgetEventHistory> = {}): BudgetEventHistory => ({
  eventId: id,
  timestamp: '2026-10-12T15:00:00.000Z',
  budgetItemName: 'Car repairs',
  periodName: 'October 2026',
  eventType: 'budget_update',
  transactionType: 'add',
  amount: 75,
  description: null,
  userName: 'Pat Example',
  ...extra,
});
const tx = (id: number, day: string, amount: number, extra: Record<string, unknown> = {}) =>
  ({ id, uuid: `tx-${id}`, transaction_date: day, amount, type: 'expense', budget_item_uuid: 'item-1', is_split_parent: false, ...extra }) as unknown as Transaction;
const october = { name: 'October 2026', start_date: '2026-10-01', end_date: '2026-10-31' };
const item = { uuid: 'item-1', expense_type: 'Expense' as const };

describe('a budget event in the activity stream', () => {
  pinTimeZone('America/New_York');

  it('is signed by which way the money went, whatever sign the log kept', () => {
    expect(signedEventAmount({ amount: 75, transactionType: 'add' })).toBe(75);
    expect(signedEventAmount({ amount: 75, transactionType: 'move_in' })).toBe(75);
    expect(signedEventAmount({ amount: 75, transactionType: 'remove' })).toBe(-75);
    expect(signedEventAmount({ amount: -75, transactionType: 'move_out' })).toBe(-75);
  });

  it('is named for what it did', () => {
    expect(eventLabel({ eventType: 'budget_update', transactionType: 'add' })).toBe('Budgeted');
    expect(eventLabel({ eventType: 'budget_update', transactionType: 'remove' })).toBe('Budget reduced');
    expect(eventLabel({ eventType: 'transfer', transactionType: 'move_in' })).toBe('Moved in');
    expect(eventLabel({ eventType: 'transfer', transactionType: 'move_out' })).toBe('Moved out');
    expect(eventLabel({ eventType: 'starting_balance', transactionType: 'add' })).toBe('Starting balance');
  });

  it('is listed on the day it was recorded when that is inside its period', () => {
    expect(eventDay(event(1), october)).toBe('2026-10-12');
  });

  it('is listed on its period’s first day when it was recorded before the period began', () => {
    expect(eventDay(event(1, { timestamp: '2026-09-20T15:00:00.000Z' }), october)).toBe('2026-10-01');
  });

  it('recorded after its period: a budget goes to the period’s first day, money moved to its last', () => {
    const late = { timestamp: '2026-11-03T15:00:00.000Z' };
    expect(eventDay(event(1, late), october)).toBe('2026-10-01');
    expect(eventDay(event(1, { ...late, eventType: 'starting_balance' }), october)).toBe('2026-10-01');
    expect(eventDay(event(1, { ...late, eventType: 'transfer', transactionType: 'move_out' }), october)).toBe('2026-10-31');
  });

  it('is listed on the day it was recorded when its period isn’t known', () => {
    expect(eventDay(event(1, { timestamp: '2026-11-03T15:00:00.000Z' }), undefined)).toBe('2026-11-03');
  });
});

describe('a transaction in the activity stream', () => {
  it('is spent, received, a refund or a transfer', () => {
    expect(transactionLabel({ amount: -12, type: 'expense' }, { expense_type: 'Expense' })).toBe('Spent');
    expect(transactionLabel({ amount: 12, type: 'income' }, { expense_type: 'Expense' })).toBe('Refund');
    expect(transactionLabel({ amount: 12, type: 'income' }, { expense_type: 'Income' })).toBe('Received');
    expect(transactionLabel({ amount: -12, type: 'transfer' }, { expense_type: 'Savings' })).toBe('Transfer');
  });

  // A savings move's side filed under the item counts in it: set aside, or brought back in.
  it('says a savings move was saved, or came back from savings', () => {
    expect(transactionLabel({ amount: -500, type: 'savings move' }, { expense_type: 'Expense' })).toBe('Saved');
    expect(transactionLabel({ amount: 2000, type: 'savings move' }, { expense_type: 'Income' })).toBe('From savings');
  });
});

describe('activityRows', () => {
  pinTimeZone('America/New_York');

  it('merges spending and budget events newest first, a day’s transactions before its budget events', () => {
    const rows = activityRows(
      item,
      [tx(1, '2026-10-12', -20), tx(2, '2026-10-20', -5), tx(3, '2026-10-15', -9, { is_split_parent: true }), tx(4, '2026-10-16', -9, { budget_item_uuid: 'another' })],
      [event(7), event(8, { timestamp: '2026-10-25T15:00:00.000Z', eventType: 'transfer', transactionType: 'move_out', amount: 30 })],
      [october],
      '2026-10-01',
    );
    expect(rows.map((row) => [row.key, row.day, row.amount])).toEqual([
      ['event-8', '2026-10-25', -30],
      ['transaction-tx-2', '2026-10-20', -5],
      ['transaction-tx-1', '2026-10-12', -20],
      ['event-7', '2026-10-12', 75],
    ]);
  });

  it('leaves out budget events dated before the window', () => {
    const rows = activityRows(item, [], [event(7), event(9, { periodName: 'September 2026', timestamp: '2026-09-02T15:00:00.000Z' })], [october], '2026-10-01');
    expect(rows.map((row) => row.key)).toEqual(['event-7']);
  });
});

describe('itemKind and percentOf', () => {
  it('reads an item’s kind: income, an envelope (a saved-up bill too), a bill, savings, an expense', () => {
    expect(itemKind({ expense_type: 'Income', type: 'Monthly', isbill: false })).toBe('income');
    expect(itemKind({ expense_type: 'Expense', type: 'Envelope', isbill: true })).toBe('envelope');
    expect(itemKind({ expense_type: 'Expense', type: 'Non-Monthly', isbill: false })).toBe('envelope');
    expect(itemKind({ expense_type: 'Expense', type: 'Monthly', isbill: true })).toBe('bill');
    expect(itemKind({ expense_type: 'Savings', type: 'Monthly', isbill: false })).toBe('savings');
    expect(itemKind({ expense_type: 'Expense', type: 'Monthly', isbill: false })).toBe('expense');
    expect(itemKind({ expense_type: 'Transfer', type: 'Monthly', isbill: false })).toBe('transfer');
  });

  it('works a share out in cents, and has none of nothing', () => {
    expect(percentOf(314.08, 900)).toBe('34.9%');
    expect(percentOf(0.1 + 0.2, 0.3)).toBe('100.0%');
    expect(percentOf(5, 0)).toBeNull();
  });
});
