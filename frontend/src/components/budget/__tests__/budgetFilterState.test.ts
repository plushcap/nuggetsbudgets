import { describe, expect, it } from 'vitest';
import { NO_BUDGET_ITEM_FILTER, type BudgetItemFilter } from '@nuggets/shared';
import {
  BUDGET_VIEWS,
  budgetFilterFromParams,
  budgetFilterKey,
  budgetViewOf,
  clearedBudgetFilter,
  hasClearableBudgetFilter,
  withBudgetFilter,
  withBudgetView,
} from '../budgetFilterState';

/** The Budget page's filters in its address, and its views. */

const filter = (overrides: Partial<BudgetItemFilter>): BudgetItemFilter => ({ ...NO_BUDGET_ITEM_FILTER, ...overrides });
const view = (value: string) => {
  const found = BUDGET_VIEWS.find((one) => one.value === value);
  if (!found) throw new Error(`no view ${value}`);
  return found;
};

describe('the address', () => {
  it('reads what it names, in the filters’ order, and leaves out what it doesn’t know', () => {
    const params = new URLSearchParams('period=2026-11&q=vac&status=money-left,OVER,bogus,over&kind=envelope,monthly&priority=optional&bills=1');
    expect(budgetFilterFromParams(params)).toEqual({
      search: 'vac',
      statuses: ['over', 'money-left'],
      kinds: ['monthly', 'envelope'],
      priorities: ['Optional'],
      billsOnly: true,
    });
    expect(budgetFilterFromParams(new URLSearchParams('bills=yes&status='))).toEqual(NO_BUDGET_ITEM_FILTER);
  });

  it('writes the filters in place, keeps the period, and leaves out what isn’t set', () => {
    const start = new URLSearchParams('period=2026-11&q=old&kind=income');
    const written = withBudgetFilter(start, filter({ statuses: ['money-left', 'over'], priorities: ['Essential'] }));
    expect(written.toString()).toBe('period=2026-11&status=over%2Cmoney-left&priority=essential');
    // The original is untouched.
    expect(start.get('q')).toBe('old');
    expect(budgetFilterFromParams(written)).toEqual(filter({ statuses: ['over', 'money-left'], priorities: ['Essential'] }));
    // A blank search is no search.
    expect(withBudgetFilter(start, filter({ search: '   ' })).has('q')).toBe(false);
  });

  it('keys a filter the same whatever the order of its choices', () => {
    expect(budgetFilterKey(filter({ statuses: ['money-left', 'over'] }))).toBe(budgetFilterKey(filter({ statuses: ['over', 'money-left'] })));
    expect(budgetFilterKey(filter({ statuses: ['over'] }))).not.toBe(budgetFilterKey(filter({ statuses: ['money-left'] })));
  });
});

describe('the views', () => {
  it('names the view whose statuses and Bills only the filters have exactly', () => {
    expect(budgetViewOf(NO_BUDGET_ITEM_FILTER)?.value).toBe('all');
    expect(budgetViewOf(filter({ statuses: ['money-left', 'over'] }))?.value).toBe('move-money');
    expect(budgetViewOf(filter({ statuses: ['money-left'], billsOnly: true }))?.value).toBe('bills-to-pay');
    // The search, Kind and Priority aren't a view's: the view stays.
    expect(budgetViewOf(filter({ statuses: ['over'], search: 'gas', kinds: ['monthly'], priorities: ['Optional'] }))?.value).toBe('over');
    // A mix no view has makes none.
    expect(budgetViewOf(filter({ statuses: ['over', 'spent'] }))).toBeNull();
    expect(budgetViewOf(filter({ billsOnly: true }))).toBeNull();
  });

  it('takes a view’s statuses and Bills only, and leaves the rest', () => {
    const start = filter({ search: 'gas', kinds: ['monthly'], statuses: ['spent'], billsOnly: true });
    expect(withBudgetView(start, view('move-money'))).toEqual(filter({ search: 'gas', kinds: ['monthly'], statuses: ['over', 'money-left'] }));
    expect(withBudgetView(start, view('all'))).toEqual(filter({ search: 'gas', kinds: ['monthly'] }));
  });

  it('clears the filters but not the view', () => {
    const inView = filter({ statuses: ['over'], search: 'gas', kinds: ['monthly'] });
    expect(clearedBudgetFilter(inView)).toEqual(filter({ statuses: ['over'] }));
    expect(hasClearableBudgetFilter(inView)).toBe(true);
    expect(hasClearableBudgetFilter(filter({ statuses: ['over'] }))).toBe(false);
    // Statuses no view has are filters, and Clear takes them.
    expect(clearedBudgetFilter(filter({ statuses: ['over', 'spent'] }))).toEqual(NO_BUDGET_ITEM_FILTER);
    expect(hasClearableBudgetFilter(NO_BUDGET_ITEM_FILTER)).toBe(false);
  });
});
