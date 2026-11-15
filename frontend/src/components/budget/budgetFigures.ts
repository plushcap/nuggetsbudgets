import { formatMoney, budgetExpenseType } from '@nuggets/shared';
import type { BudgetPeriodItem } from '../../services/api';
import { centsOf } from '../../utils/currency';
import type { BarTone, StatusTone } from '../displayTones';

/**
 * The Budget page's per-item figures, worked out in whole cents: a
 * float comparison could put an item exactly 5% from its limit (1.12 of 22.40 left,
 * 5.000000000000001%) on the wrong side of a threshold, and a sub-cent remainder showed red.
 * Each threshold is compared as integers (remaining × 20 ≤ budget is 5%).
 */

/** The order of the expense types (Monthly first, then Envelope) and of their subtypes. */
export const BUDGET_TYPE_ORDER = ['Monthly', 'Envelope'] as const;
export const BUDGET_SUBTYPE_ORDER = ['Flexible', 'Fixed', 'Paycheck'] as const;

/** An expense's statuses (a goal's too, until it is funded). */
export type ExpenseStatus = 'over-budget' | 'spent' | 'critical' | 'warning' | 'near-limit' | 'on-track';
/** An income item's: what has come in against its plan. */
export type IncomeStatus = 'expected' | 'partly-received' | 'received' | 'above-plan';
export type BudgetStatus = ExpenseStatus | IncomeStatus | 'funded';

/** Each status in words (the budget item's own page shows these too). */
export const BUDGET_STATUS_LABELS: Record<BudgetStatus, string> = {
  'over-budget': 'Over budget',
  spent: 'Spent',
  critical: 'Critical',
  warning: 'Warning',
  'near-limit': 'Near limit',
  'on-track': 'On track',
  expected: 'Expected',
  'partly-received': 'Partly received',
  received: 'Received',
  'above-plan': 'Above plan',
  funded: 'Funded',
};

/** What each status says, as the colour of its dot and word: red over or nearly out, amber getting close, green fine or done, gray nothing yet. */
export const BUDGET_STATUS_TONE: Record<BudgetStatus, StatusTone> = {
  'over-budget': 'red',
  spent: 'gray',
  critical: 'red',
  warning: 'amber',
  'near-limit': 'amber',
  'on-track': 'green',
  expected: 'gray',
  'partly-received': 'amber',
  received: 'green',
  'above-plan': 'green',
  funded: 'green',
};

/**
 * A status as a row of the Budget list shows it: its word and its tone. Over budget is "Over"
 * beside the row's figures. A fixed expense (a bill) spent to the cent is Paid, in green:
 * nothing of it is left to pay, which is what it was budgeted for.
 */
export function statusWord(status: BudgetStatus, item?: Pick<BudgetPeriodItem, 'subtype'>): { label: string; tone: StatusTone } {
  if (status === 'over-budget') return { label: 'Over', tone: 'red' };
  if (status === 'spent' && item?.subtype === 'Fixed') return { label: 'Paid', tone: 'green' };
  return { label: BUDGET_STATUS_LABELS[status], tone: BUDGET_STATUS_TONE[status] };
}

/** What the server worked out the item has left (an envelope's balance, rollover and all). */
export const remainingOf = (item: Pick<BudgetPeriodItem, 'calculated_remaining'>): number =>
  parseFloat(String(item.calculated_remaining)) || 0;

/**
 * Where an item stands, from its actual, budget and remaining (each as the API sends it, or an
 * amount): over budget below zero; spent at exactly zero, once something has been spent; then
 * critical, warning or near the limit at 5%, 25% or 50% of the budget left, else on track.
 *
 * An actual is pre-signed: an expense's spending is negative, so for an expense "something
 * spent" is an actual that isn't zero (`> 0` never held for one, which showed Critical
 * instead).
 *
 * An income item (`kind` 'income') has its own words: what came in (its actual) against its
 * budget, in cents. Expected until anything is received (an actual of 0, or below it after a
 * reversal), Partly received below the budget, Received at it, Above plan past it (an income
 * item budgeted 0 that received money is above its plan). Its remaining doesn't matter: income
 * isn't spent.
 */
export function budgetStatus(actual: unknown, budget: unknown, remaining: unknown, kind: 'expense' | 'income' = 'expense'): BudgetStatus {
  const actualCents = centsOf(actual);
  const budgetCents = centsOf(budget);
  const remainingCents = centsOf(remaining);
  if (kind === 'income') {
    if (actualCents <= 0) return 'expected';
    if (actualCents < budgetCents) return 'partly-received';
    return actualCents === budgetCents ? 'received' : 'above-plan';
  }
  const spentSomething = actualCents !== 0;
  if (remainingCents < 0) return 'over-budget';
  if (remainingCents === 0 && budgetCents > 0 && spentSomething) return 'spent';
  if (budgetCents > 0) {
    if (remainingCents * 20 <= budgetCents) return 'critical';
    if (remainingCents * 4 <= budgetCents) return 'warning';
    if (remainingCents * 2 <= budgetCents) return 'near-limit';
  }
  return 'on-track';
}

const clampPercent = (percent: number): number => Math.max(0, Math.min(percent, 100));

/**
 * How full an item's bar is, 0–100. An envelope's shows what it holds against its target, or
 * against its budget without one (full when it holds money and has no budget); any other item's
 * shows how much of its budget is left.
 */
export function progressPercentage(
  item: Pick<BudgetPeriodItem, 'type' | 'rollover_target_amount' | 'calculated_remaining'>,
  budget: unknown,
): number {
  const budgetCents = centsOf(budget);
  const remainingCents = centsOf(item.calculated_remaining);
  if (item.type === 'Envelope') {
    // An envelope's remaining is what it has saved.
    const savedCents = Math.max(0, remainingCents);
    const targetCents = centsOf(item.rollover_target_amount);
    if (targetCents > 0) return clampPercent((savedCents / targetCents) * 100);
    if (budgetCents === 0) return remainingCents > 0 ? 100 : 0;
    return clampPercent((savedCents / budgetCents) * 100);
  }
  if (budgetCents === 0) return 0;
  // The server's remaining handles a negative actual (a refund) as it should.
  return clampPercent((remainingCents / budgetCents) * 100);
}

/** An envelope's saved amount against its target ("$40.00 of $100.00: 40%"), when it has one. */
export function envelopeTarget(
  item: Pick<BudgetPeriodItem, 'type' | 'rollover_target_amount' | 'calculated_remaining'>,
): { saved: string; target: string; percent: number } | null {
  const targetCents = centsOf(item.rollover_target_amount);
  if (item.type !== 'Envelope' || targetCents <= 0) return null;
  const savedCents = Math.max(0, centsOf(item.calculated_remaining));
  return {
    saved: formatMoney(savedCents / 100),
    target: formatMoney(targetCents / 100),
    percent: Math.round((savedCents / targetCents) * 100),
  };
}

export interface StyledAmount {
  text: string;
  /** The amount's colour: red below zero, else none of its own (the text around it decides). */
  className: string;
}

const NEGATIVE = 'text-[var(--red-11)]';

/**
 * An amount in accounting style, red in parentheses below zero, coloured by its cents: -0.004
 * is $0.00 in the row's own ink, not red.
 */
export function styledAmount(amount: unknown): StyledAmount {
  const cents = centsOf(amount);
  return {
    text: formatMoney(cents / 100, { negative: 'parentheses' }),
    className: cents < 0 ? NEGATIVE : '',
  };
}

/** An amount in accounting style with no colour of its own: a row's Actual, a group's totals. */
export const plainAmount = (amount: unknown): string => formatMoney(centsOf(amount) / 100, { negative: 'parentheses' });

/** The kind of figures an item has, for budgetStatus: an income item's, or an expense's (a goal's too). */
export const statusKind = (item: Pick<BudgetPeriodItem, 'expense_type'>): 'expense' | 'income' =>
  item.expense_type === budgetExpenseType.enum.Income ? 'income' : 'expense';

/**
 * A goal's status: Funded once it has set aside its budget for the period, or more (it
 * showed Spent, or Over Budget, in red); else an expense's, from what it has set aside and
 * what is left.
 */
export function goalStatus(item: Pick<BudgetPeriodItem, 'calculated_actual' | 'calculated_remaining'>, budget: unknown): BudgetStatus {
  // Pre-signed: money set aside is negative.
  const savedCents = -centsOf(item.calculated_actual);
  if (savedCents > 0 && savedCents >= centsOf(budget)) return 'funded';
  return budgetStatus(Math.abs(savedCents) / 100, budget, item.calculated_remaining);
}

/** What a goal's row shows: what it has saved (as a positive amount), what is left, and its status. */
export function goalFigures(item: BudgetPeriodItem, budget: number) {
  // A goal's actual is pre-signed (money set aside is negative); the row shows its size.
  const actual = Math.abs(centsOf(item.calculated_actual)) / 100;
  return {
    actual: styledAmount(actual),
    remaining: styledAmount(remainingOf(item)),
    status: goalStatus(item, budget),
  };
}

/** Which of the page's groups an item is in: an income source, a savings goal, or an expense. */
export type BudgetRowKind = 'income' | 'goal' | 'expense';

export const rowKind = (item: Pick<BudgetPeriodItem, 'expense_type'>): BudgetRowKind =>
  item.expense_type === budgetExpenseType.enum.Income ? 'income' : item.expense_type === budgetExpenseType.enum.Savings ? 'goal' : 'expense';

export interface BudgetBar {
  /** How full, 0 to 100. */
  percent: number;
  tone: BarTone;
  /** Over its budget: the bar is full and red. */
  over: boolean;
}

/**
 * The bar under an item's row, from figures in whole cents:
 * - income: what has come in of what was planned, green once it is all in;
 * - a goal: what it has set aside of this period's budget, in gold;
 * - an envelope: what it holds against its target, or its budget without one (progressPercentage), in gold;
 * - any other expense: how much of its budget is used: ink while on track, amber from Near limit,
 *   red when Critical, green once a bill is Paid; full and red over budget.
 */
export function budgetBar(
  item: Pick<BudgetPeriodItem, 'expense_type' | 'type' | 'subtype' | 'rollover_target_amount' | 'calculated_actual' | 'calculated_remaining'>,
  budget: unknown,
  status: BudgetStatus,
): BudgetBar {
  const budgetCents = centsOf(budget);
  const actualCents = centsOf(item.calculated_actual);
  const share = (cents: number) => (budgetCents > 0 ? clampPercent((cents / budgetCents) * 100) : cents > 0 ? 100 : 0);
  const kind = rowKind(item);
  if (kind === 'income') {
    return { percent: share(actualCents), tone: status === 'received' || status === 'above-plan' ? 'green' : 'ink', over: false };
  }
  // Pre-signed: money set aside is negative.
  if (kind === 'goal') return { percent: share(-actualCents), tone: 'gold', over: false };
  const over = centsOf(item.calculated_remaining) < 0;
  if (item.type === 'Envelope') return { percent: progressPercentage(item, budget), tone: 'gold', over };
  // What is left is the server's (it counts transfers and refunds); the rest of the budget is used.
  const used = budgetCents > 0 ? 100 - progressPercentage(item, budget) : 0;
  const tone: BarTone =
    status === 'critical' ? 'red'
      : status === 'warning' || status === 'near-limit' ? 'amber'
        : status === 'spent' && statusWord(status, item).tone === 'green' ? 'green'
          : 'ink';
  return { percent: used, tone, over };
}
