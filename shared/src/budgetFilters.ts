import type { BudgetPeriodItemResponse } from './budgetResponses.js';
import { amountCents } from './budgetTotals.js';
import { budgetExpenseType, type BudgetPriority } from './vocabulary.js';

/**
 * Where a budget period's item stands, and the Budget page's filters over its items: a search,
 * the statuses, the kinds, the priorities and bills. One definition, so the page's rows and its
 * filters agree on what "over budget" or "near the limit" is, and so will anything else that
 * comes to ask. Figures are compared in whole cents (an amount as the API sends it, read by
 * amountCents), never as floats: an item exactly 5% from its limit stays on its side of it.
 */

/** An expense's statuses. */
export type ExpenseStatus = 'over-budget' | 'spent' | 'critical' | 'warning' | 'near-limit' | 'on-track';
/** An income item's: what has come in against its plan. */
export type IncomeStatus = 'expected' | 'partly-received' | 'received' | 'above-plan';
export type BudgetStatus = ExpenseStatus | IncomeStatus;

/**
 * Where an item stands, from its actual, budget and remaining (each as the API sends it, or an
 * amount): over budget below zero; spent at exactly zero, once something has been spent; then
 * critical, warning or near the limit at 5%, 25% or 50% of the budget left, else on track. Each
 * threshold is compared as integers (remaining × 20 ≤ budget is 5%).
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
  const actualCents = amountCents(actual);
  const budgetCents = amountCents(budget);
  const remainingCents = amountCents(remaining);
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

/**
 * What the Budget page's Status filter offers, in its order. An item can have several: an
 * envelope near its limit still has money left, and one given no budget this month may hold
 * money from the months before.
 * - `over`: an expense over its budget (remaining below zero);
 * - `near-limit`: an expense at half its budget left or less (Near limit, Warning, Critical);
 * - `money-left`: an expense with something left (remaining above zero; an envelope's balance);
 * - `spent`: an expense spent to the cent (a bill, Paid);
 * - `not-budgeted`: nothing planned for it this period;
 * - `not-received`: income still to come (Expected, Partly received);
 * - `received`: income in (Received, Above plan).
 */
export const BUDGET_FILTER_STATUSES = ['over', 'near-limit', 'money-left', 'spent', 'not-budgeted', 'not-received', 'received'] as const;
export type BudgetFilterStatus = (typeof BUDGET_FILTER_STATUSES)[number];

/** What the Status filter calls each. */
export const BUDGET_FILTER_STATUS_LABELS: Record<BudgetFilterStatus, string> = {
  over: 'Over budget',
  'near-limit': 'Near limit',
  'money-left': 'Money left',
  spent: 'Spent or paid',
  'not-budgeted': 'Not budgeted',
  'not-received': 'Not received',
  received: 'Received',
};

/** The Kind filter's: income, an expense by its type (Monthly, Envelope), or an expense of another type. */
export const BUDGET_FILTER_KINDS = ['income', 'monthly', 'envelope', 'other'] as const;
export type BudgetFilterKind = (typeof BUDGET_FILTER_KINDS)[number];

export const BUDGET_FILTER_KIND_LABELS: Record<BudgetFilterKind, string> = {
  income: 'Income',
  monthly: 'Monthly',
  envelope: 'Envelopes',
  other: 'Other',
};

/** The fields of an item the filters read. */
export type BudgetFilterItem = Pick<
  BudgetPeriodItemResponse,
  'budget_item_name' | 'category_name' | 'expense_type' | 'type' | 'priority' | 'isbill' | 'calculated_budget' | 'calculated_actual' | 'calculated_remaining'
>;

/**
 * The Budget page's filters. Within one the choices widen the list (Over budget or Money left);
 * the filters narrow it together (Money left, and Monthly). An empty choice is no filter.
 */
export interface BudgetItemFilter {
  /** Words that must each be in the item's name or its category's name. */
  search: string;
  statuses: readonly BudgetFilterStatus[];
  kinds: readonly BudgetFilterKind[];
  priorities: readonly BudgetPriority[];
  /** Only the items marked as bills. */
  billsOnly: boolean;
}

export const NO_BUDGET_ITEM_FILTER: BudgetItemFilter = { search: '', statuses: [], kinds: [], priorities: [], billsOnly: false };

/** Whether the filter leaves every item in (its search has no words). */
export function isBudgetItemFilterEmpty(filter: BudgetItemFilter): boolean {
  return (
    searchWords(filter.search).length === 0 &&
    filter.statuses.length === 0 &&
    filter.kinds.length === 0 &&
    filter.priorities.length === 0 &&
    !filter.billsOnly
  );
}

/** The kind of an item, or null for one with no expense type (the page lists it nowhere). */
export function budgetFilterKindOf(item: Pick<BudgetFilterItem, 'expense_type' | 'type'>): BudgetFilterKind | null {
  if (item.expense_type === budgetExpenseType.enum.Income) return 'income';
  if (item.expense_type !== budgetExpenseType.enum.Expense) return null;
  if (item.type === 'Monthly') return 'monthly';
  if (item.type === 'Envelope') return 'envelope';
  return 'other';
}

/** Every Status filter choice the item answers to, in the filter's order. */
export function budgetFilterStatusesOf(item: BudgetFilterItem): BudgetFilterStatus[] {
  const statuses = new Set<BudgetFilterStatus>();
  const income = item.expense_type === budgetExpenseType.enum.Income;
  const status = budgetStatus(item.calculated_actual, item.calculated_budget, item.calculated_remaining, income ? 'income' : 'expense');
  if (income) {
    statuses.add(status === 'received' || status === 'above-plan' ? 'received' : 'not-received');
  } else {
    if (status === 'over-budget') statuses.add('over');
    if (status === 'critical' || status === 'warning' || status === 'near-limit') statuses.add('near-limit');
    if (amountCents(item.calculated_remaining) > 0) statuses.add('money-left');
    if (status === 'spent') statuses.add('spent');
  }
  if (amountCents(item.calculated_budget) === 0) statuses.add('not-budgeted');
  return BUDGET_FILTER_STATUSES.filter((one) => statuses.has(one));
}

/** Letters with no accent to take off that a search reads as plain ones ("Smørrebrød" is "smorrebrod"). */
const PLAIN_LETTERS: Record<string, string> = { ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

/**
 * Text as a search compares it: without accents, in lower case ("Café" is "cafe"), the same in
 * every browser language (a Turkish one lower-cased "IKEA" to "ıkea", which "ikea" didn't find).
 */
const folded = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[øæœßłđðþı]/g, (letter) => PLAIN_LETTERS[letter] ?? letter);

/** The words of a search, folded; none for a blank one. */
export function searchWords(search: string): string[] {
  return folded(search).split(/\s+/).filter((word) => word.length > 0);
}

/** Whether every word of `search` is in one of `texts` (a name, a category's name), ignoring case and accents. */
export function matchesBudgetSearch(texts: readonly (string | null | undefined)[], search: string): boolean {
  const words = searchWords(search);
  if (words.length === 0) return true;
  const haystacks = texts.filter((text): text is string => typeof text === 'string').map(folded);
  return words.every((word) => haystacks.some((text) => text.includes(word)));
}

/** Whether an item passes every filter. */
export function matchesBudgetItemFilter(item: BudgetFilterItem, filter: BudgetItemFilter): boolean {
  if (!matchesBudgetSearch([item.budget_item_name, item.category_name], filter.search)) return false;
  if (filter.billsOnly && !item.isbill) return false;
  if (filter.kinds.length > 0) {
    const kind = budgetFilterKindOf(item);
    if (kind === null || !filter.kinds.includes(kind)) return false;
  }
  // A stored priority may be a value from before today's two: it is neither.
  if (filter.priorities.length > 0 && (item.priority === null || !(filter.priorities as readonly string[]).includes(item.priority))) return false;
  if (filter.statuses.length > 0) {
    const statuses = budgetFilterStatusesOf(item);
    if (!filter.statuses.some((status) => statuses.includes(status))) return false;
  }
  return true;
}
