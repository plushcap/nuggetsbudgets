import { describe, expect, it } from 'vitest';
import {
  NO_BUDGET_ITEM_FILTER,
  budgetFilterKindOf,
  budgetFilterStatusesOf,
  isBudgetItemFilterEmpty,
  matchesBudgetItemFilter,
  matchesBudgetSearch,
  type BudgetFilterItem,
  type BudgetItemFilter,
} from '@nuggets/shared';

/** The Budget page's filters, from @nuggets/shared: what each status means, and how the filters combine. */

const item = (overrides: Partial<BudgetFilterItem>): BudgetFilterItem => ({
  budget_item_name: 'Groceries',
  category_name: null,
  expense_type: 'Expense',
  type: 'Monthly',
  priority: 'Essential',
  isbill: false,
  calculated_budget: 100,
  calculated_actual: 0,
  calculated_remaining: 100,
  ...overrides,
});

const filter = (overrides: Partial<BudgetItemFilter>): BudgetItemFilter => ({ ...NO_BUDGET_ITEM_FILTER, ...overrides });

describe('budgetFilterStatusesOf', () => {
  it('reads an expense as the rows do: over, near the limit, money left, spent', () => {
    expect(budgetFilterStatusesOf(item({ calculated_actual: -120, calculated_remaining: -20 }))).toEqual(['over']);
    // Half left is near the limit, and still money left.
    expect(budgetFilterStatusesOf(item({ calculated_actual: -50, calculated_remaining: 50 }))).toEqual(['near-limit', 'money-left']);
    // A cent past half is on track.
    expect(budgetFilterStatusesOf(item({ calculated_actual: -49.99, calculated_remaining: 50.01 }))).toEqual(['money-left']);
    expect(budgetFilterStatusesOf(item({ calculated_actual: -100, calculated_remaining: 0 }))).toEqual(['spent']);
  });

  it('compares cents, not floats: 5% left of 22.40 is critical, so near the limit', () => {
    expect(budgetFilterStatusesOf(item({ calculated_budget: 22.4, calculated_actual: -21.28, calculated_remaining: 1.12 }))).toEqual([
      'near-limit',
      'money-left',
    ]);
  });

  it('calls an item with nothing planned not budgeted, an envelope holding money from before included', () => {
    expect(budgetFilterStatusesOf(item({ calculated_budget: 0, calculated_remaining: 0 }))).toEqual(['not-budgeted']);
    expect(
      budgetFilterStatusesOf(item({ type: 'Envelope', calculated_budget: 0, calculated_remaining: 340 })),
    ).toEqual(['money-left', 'not-budgeted']);
    // Spending with no budget is over it.
    expect(budgetFilterStatusesOf(item({ calculated_budget: 0, calculated_actual: -5, calculated_remaining: -5 }))).toEqual([
      'over',
      'not-budgeted',
    ]);
  });

  it('gives income its own: not received until it is all in, then received; never over or money left', () => {
    const income = (actual: number) =>
      item({ expense_type: 'Income', calculated_budget: 3000, calculated_actual: actual, calculated_remaining: -500 });
    expect(budgetFilterStatusesOf(income(0))).toEqual(['not-received']);
    expect(budgetFilterStatusesOf(income(1500))).toEqual(['not-received']);
    expect(budgetFilterStatusesOf(income(3000))).toEqual(['received']);
    expect(budgetFilterStatusesOf(income(3100))).toEqual(['received']);
  });
});

describe('budgetFilterKindOf', () => {
  it('is income, an expense by its type, other for any other type, or none without an expense type', () => {
    expect(budgetFilterKindOf({ expense_type: 'Income', type: 'Monthly' })).toBe('income');
    expect(budgetFilterKindOf({ expense_type: 'Expense', type: 'Monthly' })).toBe('monthly');
    expect(budgetFilterKindOf({ expense_type: 'Expense', type: 'Envelope' })).toBe('envelope');
    expect(budgetFilterKindOf({ expense_type: 'Expense', type: 'Fixed' })).toBe('other');
    expect(budgetFilterKindOf({ expense_type: 'Expense', type: null })).toBe('other');
    expect(budgetFilterKindOf({ expense_type: null, type: null })).toBeNull();
  });
});

describe('matchesBudgetSearch', () => {
  it('needs every word, in the name or the category, ignoring case and accents', () => {
    expect(matchesBudgetSearch(['Summer vacation', 'Travel'], 'VAC')).toBe(true);
    expect(matchesBudgetSearch(['Summer vacation', 'Travel'], 'vacation travel')).toBe(true);
    expect(matchesBudgetSearch(['Summer vacation', 'Travel'], 'vacation food')).toBe(false);
    expect(matchesBudgetSearch(['Café visits', null], 'cafe')).toBe(true);
    expect(matchesBudgetSearch(['Cafe visits', null], 'café')).toBe(true);
    expect(matchesBudgetSearch(['Rent', null], '   ')).toBe(true);
  });

  it('reads letters with no accent to take off as plain ones, and capitals the same in every language', () => {
    expect(matchesBudgetSearch(['Smørrebrød'], 'smorrebrod')).toBe(true);
    expect(matchesBudgetSearch(['Straße'], 'strasse')).toBe(true);
    expect(matchesBudgetSearch(['Łódź trip'], 'lodz')).toBe(true);
    expect(matchesBudgetSearch(['IKEA'], 'ikea')).toBe(true);
    expect(matchesBudgetSearch(['İstanbul'], 'istanbul')).toBe(true);
  });

  it('reads a search as text: its % and _ match themselves', () => {
    expect(matchesBudgetSearch(['50% off'], '50%')).toBe(true);
    expect(matchesBudgetSearch(['Rent'], '%')).toBe(false);
  });
});

describe('matchesBudgetItemFilter', () => {
  const groceries = item({});
  const vacation = item({ budget_item_name: 'Vacation', category_name: 'Travel', type: 'Envelope', priority: 'Optional', calculated_remaining: 1850 });
  const dining = item({ budget_item_name: 'Dining out', priority: 'Optional', calculated_actual: -145, calculated_remaining: -45 });
  const phone = item({ budget_item_name: 'Phone', isbill: true, calculated_remaining: 80 });
  const internet = item({ budget_item_name: 'Internet', isbill: true, calculated_actual: -100, calculated_remaining: 0 });
  const paycheck = item({ budget_item_name: 'Paycheck', expense_type: 'Income', calculated_actual: 3000, calculated_budget: 3000 });
  const all = [groceries, vacation, dining, phone, internet, paycheck];
  const names = (f: BudgetItemFilter) => all.filter((one) => matchesBudgetItemFilter(one, f)).map((one) => one.budget_item_name);

  it('leaves everything with no filter', () => {
    expect(names(NO_BUDGET_ITEM_FILTER)).toEqual(['Groceries', 'Vacation', 'Dining out', 'Phone', 'Internet', 'Paycheck']);
  });

  it('widens within the Status filter and narrows across filters', () => {
    expect(names(filter({ statuses: ['over'] }))).toEqual(['Dining out']);
    expect(names(filter({ statuses: ['over', 'money-left'] }))).toEqual(['Groceries', 'Vacation', 'Dining out', 'Phone']);
    // Leaving the envelopes out.
    expect(names(filter({ statuses: ['over', 'money-left'], kinds: ['monthly'] }))).toEqual(['Groceries', 'Dining out', 'Phone']);
    expect(names(filter({ statuses: ['money-left'], billsOnly: true }))).toEqual(['Phone']);
    expect(names(filter({ priorities: ['Optional'] }))).toEqual(['Vacation', 'Dining out']);
    expect(names(filter({ search: 'travel' }))).toEqual(['Vacation']);
    expect(names(filter({ kinds: ['income'] }))).toEqual(['Paycheck']);
  });

  it('counts a priority from before today’s two as neither, and an item with no expense type as no kind', () => {
    expect(matchesBudgetItemFilter(item({ priority: 'High' }), filter({ priorities: ['Essential', 'Optional'] }))).toBe(false);
    expect(matchesBudgetItemFilter(item({ priority: null }), filter({ priorities: ['Essential'] }))).toBe(false);
    expect(matchesBudgetItemFilter(item({ expense_type: null }), filter({ kinds: ['monthly', 'envelope', 'income', 'other'] }))).toBe(false);
  });
});

describe('isBudgetItemFilterEmpty', () => {
  it('is empty with nothing chosen and a blank search', () => {
    expect(isBudgetItemFilterEmpty(NO_BUDGET_ITEM_FILTER)).toBe(true);
    expect(isBudgetItemFilterEmpty(filter({ search: '  ' }))).toBe(true);
    expect(isBudgetItemFilterEmpty(filter({ search: 'a' }))).toBe(false);
    expect(isBudgetItemFilterEmpty(filter({ billsOnly: true }))).toBe(false);
    expect(isBudgetItemFilterEmpty(filter({ kinds: ['income'] }))).toBe(false);
  });
});
