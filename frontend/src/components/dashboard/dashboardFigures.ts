import { amountCents, budgetExpenseType, budgetItemStatus, centsAmount, deriveAccountConnectionHealth, type ActualRemaining, type BillMonthView, type BillOccurrence } from '@nuggets/shared';
import { computeAllSubtotals, deriveBudgetSections } from '../../pages/budgetPageCalcs';
import type { Account, BudgetPeriodItem, Goal } from '../../services/api';
import { calculateActualRemaining } from '../../utils/budgetRemaining';
import { calendarDaysBetween } from '../../utils/dateUtils';

/**
 * Home's figures, each from the code that already owns it: nothing here is a new sum.
 *
 * - The plan check is the Budget page's plan balance: its sections' planned income against
 *   planned expenses plus planned savings (deriveBudgetSections and computeAllSubtotals).
 * - "Left this month" and the rest of the statement are calculateActualRemaining's, which
 *   the Budget page and Close-Out show.
 * - Overspent items are Close-Out's: a monthly expense or an envelope whose remaining is below
 *   zero by a cent or more.
 */
export interface DashboardBudget {
  /** The period's statement: actual income, what went where and what is left. */
  actual: ActualRemaining;
  /** The plan's income, in whole cents. */
  plannedIncomeCents: number;
  /** Everything the plan assigns: planned expenses plus planned savings, in whole cents. */
  assignedCents: number;
  /** Planned income. */
  incomePlanned: number;
  /** What every expense item (monthly and envelope) spent, as a positive amount; a month of net refunds is below zero. */
  expensesSpent: number;
  /** Planned expenses. */
  expensesPlanned: number;
  /** What the plan puts toward goals and savings this period. */
  goalsPlanned: number;
  /** What the goals have actually set aside this period (the event log's actual), as a positive amount. */
  goalsSetAside: number;
  /** Monthly expenses and envelopes over their budget, the furthest over first. */
  overspent: BudgetPeriodItem[];
}

export function dashboardBudget(items: readonly BudgetPeriodItem[]): DashboardBudget {
  const subtotals = computeAllSubtotals(deriveBudgetSections(items));
  const overspent = items
    .filter(
      (item) =>
        amountCents(item.calculated_remaining) < 0 &&
        (item.type === 'Envelope' || (item.type === 'Monthly' && item.expense_type === budgetExpenseType.enum.Expense)),
    )
    .sort((a, b) => amountCents(a.calculated_remaining) - amountCents(b.calculated_remaining));
  return {
    actual: calculateActualRemaining(items),
    plannedIncomeCents: amountCents(subtotals.income.budget),
    assignedCents: amountCents(subtotals.expense.budget) + amountCents(subtotals.savings.budget),
    incomePlanned: subtotals.income.budget,
    // Actuals are pre-signed: spending is negative.
    expensesSpent: centsAmount(-amountCents(subtotals.expense.actual)),
    expensesPlanned: subtotals.expense.budget,
    goalsPlanned: subtotals.savings.budget,
    // Pre-signed too: money set aside is negative (the Budget page's goal bar reads it the same way).
    goalsSetAside: centsAmount(-amountCents(subtotals.savings.actual)),
    overspent,
  };
}

export interface DashboardBills {
  /** What the month's bills still have to pay (the Bills page's "remaining"). */
  remaining: number;
  /** The due dates not paid in full and not skipped. */
  unpaid: BillOccurrence[];
  /** Those past their day. */
  overdue: BillOccurrence[];
  /**
   * The month is over and has no due dates at all: bills weren't tracked then, so what was left
   * to pay isn't known. Home shows no figure rather than a $0.00 nobody worked out.
   */
  untracked: boolean;
}

/** The month's bills still to pay, from GET /api/bills as the Bills page reads it. */
export function dashboardBills(view: BillMonthView): DashboardBills {
  const unpaid = view.occurrences.filter((occurrence) => occurrence.status !== 'paid' && occurrence.status !== 'skipped');
  return {
    remaining: view.totals.remaining,
    unpaid,
    overdue: unpaid.filter((occurrence) => occurrence.status === 'overdue'),
    // 'YYYY-MM' sorts as text.
    untracked: view.occurrences.length === 0 && view.month < view.today.slice(0, 7),
  };
}

/** What a due date still owes: what was expected less what was paid, never below zero. */
export const billOwed = (occurrence: Pick<BillOccurrence, 'expected' | 'paid'>): number =>
  centsAmount(Math.max(0, amountCents(occurrence.expected) - amountCents(occurrence.paid)));

export interface ConnectionHealth {
  /** Accounts a bank connection syncs. */
  total: number;
  /** Those whose connection has failed. */
  disconnected: number;
  /** Those whose connection is behind. */
  delayed: number;
  healthy: number;
}

/**
 * The bank connections' health, across the accounts SimpleFin syncs: each one's status from
 * the fields the account list already carries (deriveAccountConnectionHealth), no live call.
 */
export function connectionHealth(accounts: readonly Account[]): ConnectionHealth {
  const synced = accounts.filter((account) => account.import_provider === 'simplefin' && account.import_enabled);
  let disconnected = 0;
  let delayed = 0;
  for (const account of synced) {
    const { status } = deriveAccountConnectionHealth({
      import_provider: account.import_provider,
      import_balance_date: account.import_balance_date ?? null,
      import_last_error_code: account.import_last_error_code ?? null,
    });
    if (status === 'disconnected') disconnected += 1;
    else if (status === 'delayed') delayed += 1;
  }
  return { total: synced.length, disconnected, delayed, healthy: synced.length - disconnected - delayed };
}

/** How many days back Home's net worth chart reaches. */
export const NET_WORTH_TREND_DAYS = 90;

/** One day of Home's net worth chart. */
export interface NetWorthPoint {
  /** 'YYYY-MM-DD'. */
  day: string;
  netWorth: number;
}

export interface NetWorthTrend {
  /**
   * Each day's net worth from `days` days before `today` (or the history's first day, when it
   * starts later) up to today's, oldest first. Today's is `current`, the figure computed when it
   * was read, not the day's stored snapshot, which is as old as the last write that recorded one.
   */
  points: NetWorthPoint[];
  /** Today's less the first day's, in whole cents; null when the history has no earlier day. */
  change: number | null;
  /** The first day; null when the history has no earlier day. */
  since: string | null;
}

/**
 * Net worth over the last `days` days, from the daily history (GET /api/net-worth/history by
 * day, newest first) and today's figure. Days after today, or more than `days` before it, are
 * left out.
 */
export function netWorthTrend(
  current: number,
  today: string,
  history: readonly { snapshot_date: string; net_worth: number }[],
  days: number = NET_WORTH_TREND_DAYS,
): NetWorthTrend {
  const earlier = history
    .map((point) => ({ day: point.snapshot_date.slice(0, 10), netWorth: point.net_worth }))
    .filter((point) => {
      // NaN for a day that isn't one: left out.
      const back = calendarDaysBetween(point.day, today);
      return back > 0 && back <= days;
    })
    // 'YYYY-MM-DD' sorts as text.
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const first = earlier[0];
  return {
    points: [...earlier, { day: today, netWorth: current }],
    change: first ? centsAmount(amountCents(current) - amountCents(first.netWorth)) : null,
    since: first?.day ?? null,
  };
}

/** The goals Home lists: the active ones, in the order the Goals page lists them, the first few. */
export const dashboardGoals = (goals: readonly Goal[], limit = 5): Goal[] => goals.filter((goal) => goal.status === budgetItemStatus.enum.active).slice(0, limit);

/** "Good morning", "Good afternoon" or "Good evening", by the hour on the person's own clock. */
export const greeting = (hour: number): string => (hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening');
