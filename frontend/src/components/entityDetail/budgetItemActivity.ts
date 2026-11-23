import { budgetEventTransactionType, budgetEventType, budgetExpenseType, transactionType } from '@nuggets/shared';
import type { BudgetEventHistory, BudgetItem, BudgetPeriod, Transaction } from '../../services/api';
import { centsOf, centsToAmount } from '../../utils/currency';
import { calendarDatePart, compareCalendarDates, toCalendarDateString } from '../../utils/dateUtils';

/**
 * A budget item's activity as one stream: what its budget did (the event log: budgeted, moved
 * in or out, a starting balance) and what was spent or received (its transactions), newest
 * first. Nothing here is a stored total: every amount is one event or one transaction.
 */

/** A budget event in the stream. */
export interface ActivityEventRow {
  kind: 'event';
  key: string;
  /** The day it is listed under ('YYYY-MM-DD'): see {@link eventDay}. */
  day: string;
  /** What it did, in a word or two ("Budgeted", "Moved in"). */
  label: string;
  /** Signed: money into the item positive, out of it negative. */
  amount: number;
  event: BudgetEventHistory;
}

/** A transaction in the stream. */
export interface ActivityTransactionRow {
  kind: 'transaction';
  key: string;
  day: string;
  label: string;
  /** Pre-signed, as the transaction has it. */
  amount: number;
  transaction: Transaction;
}

export type ActivityRow = ActivityEventRow | ActivityTransactionRow;

/** The item's transactions in a window, without split parents: their splits carry the spending. */
export const spendingOf = (item: Pick<BudgetItem, 'uuid'>, transactions: readonly Transaction[]): Transaction[] =>
  transactions.filter((t) => t.budget_item_uuid === item.uuid && !t.is_split_parent);

const intoItem = (event: Pick<BudgetEventHistory, 'transactionType'>): boolean =>
  event.transactionType === budgetEventTransactionType.enum.add || event.transactionType === budgetEventTransactionType.enum.move_in;

/** A budget event's amount, signed by which way the money went (the log keeps its size). */
export const signedEventAmount = (event: Pick<BudgetEventHistory, 'amount' | 'transactionType'>): number => {
  const cents = Math.abs(centsOf(event.amount));
  return centsToAmount(intoItem(event) ? cents : -cents);
};

/** What a budget event did, in a word or two. */
export function eventLabel(event: Pick<BudgetEventHistory, 'eventType' | 'transactionType'>): string {
  if (event.eventType === budgetEventType.enum.starting_balance) return 'Starting balance';
  if (event.eventType === budgetEventType.enum.transfer) return intoItem(event) ? 'Moved in' : 'Moved out';
  return intoItem(event) ? 'Budgeted' : 'Budget reduced';
}

/**
 * What a transaction did to the item: spent from it, received into it, refunded to it, or moved.
 * A savings move's side filed under the item counts in it: money set aside out of the account
 * ("Saved", the side that leaves it) or brought back in from savings ("From savings").
 */
export function transactionLabel(transaction: Pick<Transaction, 'amount' | 'type'>, item: Pick<BudgetItem, 'expense_type'>): string {
  if (transaction.type === transactionType.enum.transfer) return 'Transfer';
  if (transaction.type === transactionType.enum['savings move']) return centsOf(transaction.amount) <= 0 ? 'Saved' : 'From savings';
  if (centsOf(transaction.amount) <= 0) return 'Spent';
  return item.expense_type === budgetExpenseType.enum.Income ? 'Received' : 'Refund';
}

/**
 * The day a budget event is listed under. The log has the moment it was recorded and the period
 * it belongs to, and the two can be far apart (a period budgeted ahead, or filled in later): so
 * it is the day it was recorded when that falls inside its period; the period's first day when
 * it was recorded before the period began; and when it was recorded after the period ended, the
 * period's last day for money moved (a month-end sweep) and its first day for a budget or a
 * starting balance. Without a known period it is the day it was recorded.
 */
export function eventDay(
  event: Pick<BudgetEventHistory, 'timestamp' | 'eventType'>,
  period: Pick<BudgetPeriod, 'start_date' | 'end_date'> | undefined,
): string {
  const recorded = toCalendarDateString(new Date(event.timestamp));
  const start = calendarDatePart(period?.start_date);
  const end = calendarDatePart(period?.end_date);
  if (!start || !end) return recorded;
  if (recorded < start) return start;
  if (recorded > end) return event.eventType === budgetEventType.enum.transfer ? end : start;
  return recorded;
}

/**
 * The stream: the item's transactions in the window and its budget events dated on or after
 * `since`, newest first. On one day the transactions come before the budget events (a budget
 * opens its day), each in the order recorded, newest first.
 */
export function activityRows(
  item: Pick<BudgetItem, 'uuid' | 'expense_type'>,
  transactions: readonly Transaction[],
  events: readonly BudgetEventHistory[],
  periods: readonly Pick<BudgetPeriod, 'name' | 'start_date' | 'end_date'>[],
  since: string,
): ActivityRow[] {
  const periodByName = new Map(periods.map((period) => [period.name, period]));
  const eventRows: ActivityEventRow[] = events
    .map((event) => ({
      kind: 'event' as const,
      key: `event-${event.eventId}`,
      day: eventDay(event, periodByName.get(event.periodName)),
      label: eventLabel(event),
      amount: signedEventAmount(event),
      event,
    }))
    .filter((row) => row.day >= since);
  const transactionRows: ActivityTransactionRow[] = spendingOf(item, transactions).map((transaction) => ({
    kind: 'transaction' as const,
    key: `transaction-${transaction.uuid}`,
    day: calendarDatePart(transaction.transaction_date) ?? '',
    label: transactionLabel(transaction, item),
    amount: transaction.amount,
    transaction,
  }));
  const order = (row: ActivityRow) => (row.kind === 'transaction' ? row.transaction.id : row.event.eventId);
  return [...transactionRows, ...eventRows].sort((a, b) => {
    const byDay = compareCalendarDates(b.day, a.day);
    if (byDay !== 0) return byDay;
    if (a.kind !== b.kind) return a.kind === 'transaction' ? -1 : 1;
    return order(b) - order(a);
  });
}

/** The kinds of budget item this page words itself for. */
export type ItemKind = 'income' | 'envelope' | 'bill' | 'savings' | 'transfer' | 'expense';

/** Which kind an item is: an envelope (it carries a balance) before a bill, since a bill saved up for is both. */
export function itemKind(item: Pick<BudgetItem, 'expense_type' | 'type' | 'isbill'>): ItemKind {
  if (item.expense_type === budgetExpenseType.enum.Income) return 'income';
  if (item.type === 'Envelope' || item.type === 'Non-Monthly') return 'envelope';
  if (item.isbill) return 'bill';
  if (item.expense_type === budgetExpenseType.enum.Savings) return 'savings';
  if (item.expense_type === budgetExpenseType.enum.Expense) return 'expense';
  return 'transfer';
}

export const ITEM_KIND_LABELS: Record<ItemKind, string> = {
  income: 'Income',
  envelope: 'Envelope',
  bill: 'Bill',
  savings: 'Savings',
  transfer: 'Transfer',
  expense: 'Expense',
};

/** A share as "70.2%", worked out in whole cents; null when there is nothing to divide by. */
export function percentOf(part: number, whole: number): string | null {
  const wholeCents = centsOf(whole);
  if (wholeCents <= 0) return null;
  return `${((centsOf(part) / wholeCents) * 100).toFixed(1)}%`;
}
