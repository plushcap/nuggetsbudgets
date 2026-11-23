import { describe, it, expect } from 'vitest';
import type { Account, BudgetPeriod, Transaction, User } from '../../../services/api';
import {
  isIncomeAmount,
  latestBudgetPeriods,
  reviewActionWords,
  reviewStatusWords,
  rowLabel,
  selectLabel,
  shortDate,
  shortTypeLabel,
  statusBadgeColor,
  statusDotTone,
  statusLabel,
  transactionRowLookups,
  typeLabel,
} from '../transactionRows';

const transaction = {
  id: 1,
  uuid: 't-1',
  description: 'POS 1234 CORNER',
  merchant_name: null,
  transaction_date: '2026-10-20',
  review_status: 'needs review',
  status: 'pending',
  assigned_to: 7,
  budget_period_id: 3,
  account_id: 9,
  account_name: null,
  running_account_balance: 120.5,
} as unknown as Transaction;
const users = [{ id: 7, first_name: 'Alice', last_name: 'Smith' }] as unknown as User[];
const periods = [
  { id: 1, name: 'August 2026' },
  { id: 2, name: 'September 2026' },
  { id: 3, name: 'October 2026' },
  { id: 4, name: 'November 2026' },
] as unknown as BudgetPeriod[];
const accounts = [{ id: 9, name: 'Checking' }] as unknown as Account[];

describe('the transaction table row labels', () => {
  it('names a row by its merchant, else its description, and its date', () => {
    expect(rowLabel(transaction)).toBe('POS 1234 CORNER, 10/20/2026');
    expect(rowLabel({ ...transaction, merchant_name: 'Corner store' })).toBe('Corner store, 10/20/2026');
    expect(selectLabel(transaction)).toBe('Select POS 1234 CORNER, 10/20/2026');
  });

  it('words the review status, a value it does not know as needing review', () => {
    expect(reviewStatusWords({ ...transaction, review_status: 'reviewed' })).toBe('Reviewed');
    expect(reviewStatusWords({ ...transaction, review_status: 'flagged' })).toBe('Flagged');
    expect(reviewStatusWords(transaction)).toBe('Needs review');
  });

  it('colours a status green once the bank has it, else gray', () => {
    expect(['cleared', 'reconciled', 'pending', 'posted'].map((s) => statusBadgeColor(s as Transaction['status']))).toStrictEqual([
      'green',
      'green',
      'gray',
      'gray',
    ]);
  });

  it("gives a status its dot: green once the bank has it, amber while pending, gray for a value it doesn't know", () => {
    expect(['cleared', 'reconciled', 'pending', 'posted'].map((s) => statusDotTone(s as Transaction['status']))).toStrictEqual([
      'green',
      'green',
      'amber',
      'gray',
    ]);
    expect(statusLabel('cleared' as Transaction['status'])).toBe('Cleared');
    expect(statusLabel('posted' as Transaction['status'])).toBe('posted');
  });

  it('says what a click on the review circle does', () => {
    expect(reviewActionWords(transaction)).toBe('Needs review. Mark reviewed');
    expect(reviewActionWords({ ...transaction, review_status: 'flagged' })).toBe('Flagged. Mark reviewed');
    expect(reviewActionWords({ ...transaction, review_status: 'reviewed' })).toBe('Reviewed. Mark as not reviewed');
  });

  it('shows a date as the month and day, with the year when it is another year', () => {
    expect(shortDate('2026-10-20', '2026-11-14')).toBe('Oct 20');
    expect(shortDate('2025-12-31', '2026-11-14')).toBe('Dec 31, 2025');
    expect(shortDate('not a date', '2026-11-14')).toBe('not a date');
  });

  it('labels a type, the two long ones by a shorter word in the table', () => {
    expect(typeLabel('expense' as Transaction['type'])).toBe('Expense');
    expect(shortTypeLabel('expense' as Transaction['type'])).toBe('Expense');
    expect(typeLabel('balance adjustment' as Transaction['type'])).toBe('Balance Adjustment');
    expect(shortTypeLabel('balance adjustment' as Transaction['type'])).toBe('Adjustment');
    expect(shortTypeLabel('starting balance' as Transaction['type'])).toBe('Starting');
    expect(shortTypeLabel('savings move')).toBe('Savings move');
    // A value from before today's list, as it is.
    expect(shortTypeLabel('refund' as Transaction['type'])).toBe('refund');
  });

  it('marks only income coming in as an income amount', () => {
    expect(isIncomeAmount({ ...transaction, type: 'income', amount: 10 } as Transaction)).toBe(true);
    expect(isIncomeAmount({ ...transaction, type: 'income', amount: -10 } as Transaction)).toBe(false);
    expect(isIncomeAmount({ ...transaction, type: 'transfer', amount: 10 } as Transaction)).toBe(false);
  });

  it('offers the three latest periods, newest first', () => {
    expect(latestBudgetPeriods(periods).map((p) => p.id)).toStrictEqual([4, 3, 2]);
    expect(latestBudgetPeriods(periods.slice(0, 1)).map((p) => p.id)).toStrictEqual([1]);
  });

  it('leaves out a closed period, which takes no transaction', () => {
    const withClosed = periods.map((p) => (p.id === 4 ? { ...p, closed_at: '2026-11-01T12:00:00.000Z' } : p));
    expect(latestBudgetPeriods(withClosed).map((p) => p.id)).toStrictEqual([3, 2, 1]);
  });

  it('leaves out an archived period', () => {
    const withArchived = periods.map((p) => (p.id === 3 ? { ...p, archived_at: '2026-11-01T12:00:00.000Z' } : p));
    expect(latestBudgetPeriods(withArchived).map((p) => p.id)).toStrictEqual([4, 2, 1]);
  });
});

describe('transactionRowLookups', () => {
  const lookups = transactionRowLookups({ users, budgetPeriods: periods, accounts, showBalance: true });

  it("finds the row's person, period and account in the lists", () => {
    expect(lookups.assignedUser(transaction)?.first_name).toBe('Alice');
    expect(lookups.budgetPeriodName(transaction)).toBe('October 2026');
    expect(lookups.accountName(transaction)).toBe('Checking');
  });

  it("names the row's period by its month, or as the list has it when it doesn't say the month", () => {
    // These periods have a name only.
    expect(lookups.budgetPeriodShortName(transaction)).toBe('October 2026');
    const dated = transactionRowLookups({
      users,
      budgetPeriods: [{ id: 3, name: 'October 2026', year: 2026, month_number: 10 }] as unknown as BudgetPeriod[],
      accounts,
      showBalance: false,
    });
    expect(dated.budgetPeriodShortName(transaction)).toBe('Oct 2026');
    // A period the list doesn't have: the name the row came with, if any.
    expect(dated.budgetPeriodShortName({ ...transaction, budget_period_id: 99, budget_period_name: 'June 2020' } as Transaction)).toBe('June 2020');
    expect(dated.budgetPeriodShortName({ ...transaction, budget_period_id: null } as unknown as Transaction)).toBeNull();
  });

  it("prefers the account name the list sent, and is null for what isn't there", () => {
    expect(lookups.accountName({ ...transaction, account_name: 'Savings' })).toBe('Savings');
    const bare = { ...transaction, assigned_to: 99, budget_period_id: null, account_id: 0 } as unknown as Transaction;
    expect(lookups.assignedUser(bare)).toBeNull();
    expect(lookups.budgetPeriodName(bare)).toBeNull();
    expect(lookups.accountName(bare)).toBeNull();
  });

  it("shows the server's running balance only where the page shows balances", () => {
    expect(lookups.runningBalance(transaction)).toBe(120.5);
    expect(lookups.runningBalance({ ...transaction, running_account_balance: null } as unknown as Transaction)).toBe(0);
    const noBalance = transactionRowLookups({ users, budgetPeriods: periods, accounts, showBalance: false });
    expect(noBalance.runningBalance(transaction)).toBe(0);
  });
});
