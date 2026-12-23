import { describe, it, expect } from 'vitest';
import { billMonthViewResponseSchema, type BillMonthView } from '@nuggets/shared';
import { account, budgetPeriod, budgetPeriodItem } from '../../../test/fixtures';
import type { Account, BudgetPeriodItem, Goal } from '../../../services/api';
import {
  billOwed,
  connectionHealth,
  dashboardBills,
  dashboardBudget,
  dashboardGoals,
  greeting,
  netWorthTrend,
} from '../dashboardFigures';
import { attentionEmptyText, billLabel } from '../DashboardCards';
import type { DashboardData } from '../useDashboardData';

const period = budgetPeriod(2026, 10);
const items = (...rows: Parameters<typeof budgetPeriodItem>[1][]) => rows.map((row) => budgetPeriodItem(period, row)) as unknown as BudgetPeriodItem[];

describe('dashboardBudget', () => {
  const month = items(
    { id: 1, budget_item_name: 'Pay', expense_type: 'Income', subtype: 'Paycheck', calculated_budget: '3000.00', calculated_actual: '1500.10', calculated_remaining: '-1499.90' },
    { id: 2, budget_item_name: 'Rent', calculated_budget: '1200.00', calculated_actual: '-1200.00', calculated_remaining: '0.00' },
    { id: 3, budget_item_name: 'Power', calculated_budget: '90.00', calculated_actual: '0.00', calculated_remaining: '90.00' },
    { id: 4, budget_item_name: 'Food', subtype: 'Flexible', calculated_budget: '400.00', calculated_actual: '-410.25', calculated_remaining: '-10.25' },
    { id: 5, budget_item_name: 'Repairs', type: 'Envelope', subtype: 'Flexible', calculated_budget: '150.00', calculated_actual: '-20.00', calculated_remaining: '-0.01' },
    // Money set aside: a Savings line (Monthly · Fixed), the checking side of the month's savings move filed under it.
    { id: 6, budget_item_name: 'Savings', calculated_budget: '250.00', calculated_actual: '-250.00', calculated_remaining: '0.00' },
  );

  // The plan check is the Budget page's plan balance: planned income against planned expenses.
  it('totals the plan as the Budget page does, in whole cents', () => {
    const budget = dashboardBudget(month);
    expect(budget.plannedIncomeCents).toBe(300000);
    expect(budget.assignedCents).toBe(120000 + 9000 + 40000 + 15000 + 25000);
    expect(budget.incomePlanned).toBe(3000);
    expect(budget.expensesPlanned).toBe(2090);
  });

  // A savings goal isn't in the budget: Home's budget figures have no goals share.
  it('has no goals figures: money set aside is the Savings line, an expense', () => {
    const budget = dashboardBudget(month);
    expect(budget).not.toHaveProperty('goalsPlanned');
    expect(budget).not.toHaveProperty('goalsSetAside');
    expect(budget.actual).not.toHaveProperty('savingsBudgetAmount');
  });

  // "Left this month" is calculateActualRemaining: actual income, less monthly spending and envelope plans.
  it('takes what is left from the statement the Budget page and Close-Out show', () => {
    const { actual } = dashboardBudget(month);
    expect(actual.actualIncome).toBe(1500.1);
    expect(actual.remaining).toBe(-510.15);
    expect(actual.fixedRemaining).toBe(90);
    expect(actual.estimatedRemaining).toBe(-600.15);
  });

  it('shows spending as a positive amount, envelopes and the Savings line included', () => {
    expect(dashboardBudget(month).expensesSpent).toBe(1880.25);
  });

  // Income not all received has a remaining below zero too: it isn't overspent.
  it('counts as overspent a monthly expense or an envelope a cent or more over, the furthest over first', () => {
    expect(dashboardBudget(month).overspent.map((item) => item.budget_item_name)).toEqual(['Food', 'Repairs']);
  });
});

describe('dashboardBills', () => {
  const occurrence = (n: number, status: string, expected: number, paid: number) => ({
    uuid: `0190a000-0009-7000-8000-00000000000${n}`,
    bill: { uuid: `0190a000-0003-7000-8000-00000000000${n}`, name: `Bill ${n}`, varies: false, loan: null },
    due_date: `2026-10-0${n}`,
    expected,
    paid,
    status,
    paid_date: null,
    resolution: null,
    note: null,
    payments: [],
  });
  const view: BillMonthView = billMonthViewResponseSchema.parse({
    month: '2026-10',
    today: '2026-10-05',
    totals: { expected: 300, paid: 110, remaining: 190 },
    occurrences: [occurrence(1, 'paid', 100, 100), occurrence(2, 'overdue', 80, 0), occurrence(3, 'partly_paid', 60, 10), occurrence(4, 'skipped', 40, 0), occurrence(5, 'upcoming', 60, 0)],
    unplaced: [],
  });

  it('lists the due dates still to pay and, of them, the overdue ones', () => {
    const bills = dashboardBills(view);
    expect(bills.remaining).toBe(190);
    expect(bills.unpaid.map((bill) => bill.bill.name)).toEqual(['Bill 2', 'Bill 3', 'Bill 5']);
    expect(bills.overdue.map((bill) => bill.bill.name)).toEqual(['Bill 2']);
    expect(bills.untracked).toBe(false);
  });

  // The app keeps no due dates for months before bill tracking: nothing to pay there is unknown, not $0.00.
  it('marks a month gone by without any due date as untracked, never this month or one with due dates', () => {
    const empty = { ...view, totals: { expected: 0, paid: 0, remaining: 0 }, occurrences: [] };
    expect(dashboardBills({ ...empty, month: '2026-09' }).untracked).toBe(true);
    expect(dashboardBills({ ...empty, month: '2025-12' }).untracked).toBe(true);
    expect(dashboardBills(empty).untracked).toBe(false);
    expect(dashboardBills({ ...empty, month: '2026-11' }).untracked).toBe(false);
    expect(dashboardBills({ ...view, month: '2026-09' }).untracked).toBe(false);
  });

  it('says what a due date still owes, never below zero', () => {
    expect(billOwed({ expected: 60, paid: 10.01 })).toBe(49.99);
    expect(billOwed({ expected: 60, paid: 75 })).toBe(0);
  });
});

describe('connectionHealth', () => {
  it('counts the accounts a bank connection syncs, by their status', () => {
    const accounts = [
      account({ id: 1, name: 'By hand' }),
      account({ id: 2, name: 'Fresh', import_provider: 'simplefin', import_enabled: true, import_balance_date: new Date().toISOString() }),
      account({ id: 3, name: 'Failing', import_provider: 'simplefin', import_enabled: true, import_last_error_code: 'con.auth' }),
      account({ id: 4, name: 'Off', import_provider: 'simplefin', import_enabled: false, import_last_error_code: 'con.auth' }),
    ] as unknown as Account[];
    expect(connectionHealth(accounts)).toEqual({ total: 2, disconnected: 1, delayed: 0, healthy: 1 });
  });
});

describe('netWorthTrend', () => {
  const history = [
    { snapshot_date: '2026-12-01', net_worth: 5000 },
    { snapshot_date: '2026-11-14', net_worth: 1000.3 },
    { snapshot_date: '2026-11-13', net_worth: 990.2 },
    { snapshot_date: '2026-08-16', net_worth: 900.1 },
    { snapshot_date: '2026-08-15', net_worth: 800 },
    { snapshot_date: 'soon', net_worth: 1 },
  ];

  it('draws the last 90 days oldest first, ending with today’s figure, and the change since the first, to the cent', () => {
    const trend = netWorthTrend(1000.4, '2026-11-14', history);
    // Today's stored snapshot gives way to today's figure; a day after today, one more than 90 days back and one that isn't a day are left out.
    expect(trend.points).toEqual([
      { day: '2026-08-16', netWorth: 900.1 },
      { day: '2026-11-13', netWorth: 990.2 },
      { day: '2026-11-14', netWorth: 1000.4 },
    ]);
    expect(trend.change).toBe(100.3);
    expect(trend.since).toBe('2026-08-16');
    expect(netWorthTrend(800, '2026-11-14', history).change).toBe(-100.1);
  });

  it('starts where a shorter history starts', () => {
    const trend = netWorthTrend(1000.4, '2026-11-14', history, 1);
    expect(trend.points.map((point) => point.day)).toEqual(['2026-11-13', '2026-11-14']);
    expect(trend.since).toBe('2026-11-13');
    expect(trend.change).toBe(10.2);
  });

  it('is just today’s figure, with no change, without an earlier day', () => {
    expect(netWorthTrend(1000.4, '2026-11-14', [])).toEqual({ points: [{ day: '2026-11-14', netWorth: 1000.4 }], change: null, since: null });
    expect(netWorthTrend(1000.4, '2026-11-14', [{ snapshot_date: '2026-11-14', net_worth: 3 }]).change).toBeNull();
  });
});

describe('dashboardGoals', () => {
  it('keeps the active goals, in the order given, up to the limit', () => {
    const goal = (name: string, status: string) => ({ name, status }) as unknown as Goal;
    const goals = [goal('A', 'active'), goal('B', 'paused'), goal('C', 'active'), goal('D', 'archived'), goal('E', 'active')];
    expect(dashboardGoals(goals, 2).map((g) => g.name)).toEqual(['A', 'C']);
  });
});

describe('greeting', () => {
  it('follows the hour', () => {
    expect([0, 11, 12, 17, 18, 23].map(greeting)).toEqual(['Good morning', 'Good morning', 'Good afternoon', 'Good afternoon', 'Good evening', 'Good evening']);
  });
});

describe('billLabel', () => {
  it('names an overdue bill as one, unless its name already says so', () => {
    expect(['Power', 'Water bill', 'Car Loan Payment', 'Billiards club'].map(billLabel)).toEqual([
      'Power bill',
      'Water bill',
      'Car Loan Payment',
      'Billiards club bill',
    ]);
  });
});

describe('attentionEmptyText', () => {
  const settled: DashboardData = {
    periodKey: '2026-10',
    budget: { state: 'ready', value: null },
    netWorth: { state: 'loading' },
    bills: { state: 'ready', value: { remaining: 0, unpaid: [], overdue: [], untracked: false } },
    toReview: { state: 'ready', value: 0 },
    myTasks: { state: 'ready', value: 0 },
    closedPeriodReview: { state: 'ready', value: 0 },
    zeroBalance: { state: 'ready', value: null },
    openThreads: { state: 'ready', value: 0 },
    flaggedThreads: { state: 'ready', value: 0 },
    connections: { state: 'ready', value: { total: 0, disconnected: 0, delayed: 0, healthy: 0 } },
    recent: { state: 'loading' },
    goals: { state: 'error' },
    accounts: [],
  };

  // Net worth, recent activity and the goals are not what the card checks.
  it('says nothing needs attention once everything it checks has answered', () => {
    expect(attentionEmptyText(settled)).toBe('Nothing needs attention.');
  });

  it('is still checking while a source loads', () => {
    expect(attentionEmptyText({ ...settled, bills: { state: 'loading' } })).toBe('Checking what needs attention…');
  });

  it('says it could not check everything when a source did not load', () => {
    expect(attentionEmptyText({ ...settled, bills: { state: 'loading' }, openThreads: { state: 'error' } })).toBe(
      'Couldn’t check everything. Reload the page to try again.',
    );
  });
});
