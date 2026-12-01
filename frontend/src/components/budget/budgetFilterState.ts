import {
  BUDGET_FILTER_KINDS,
  BUDGET_FILTER_STATUSES,
  BUDGET_PRIORITIES,
  NO_BUDGET_ITEM_FILTER,
  type BudgetFilterStatus,
  type BudgetItemFilter,
} from '@nuggets/shared';

/**
 * The Budget page's filters as its address carries them, and its views. In the address, so a
 * reload, a bookmark or a link opens the same list, the period stepper keeps them from month to
 * month, and an item's edit page comes back to them (its `returnTo` is the page's address):
 * `q` (the search), `status`, `kind` and `priority` (lists, comma-separated, in lower case) and
 * `bills=1`. A value the page doesn't know is left out, so an old or mistyped link still opens.
 */
export const BUDGET_FILTER_PARAM = { search: 'q', statuses: 'status', kinds: 'kind', priorities: 'priority', billsOnly: 'bills' } as const;

/** `allowed`'s values named in a comma-separated `text`, in `allowed`'s order, once each; matched in lower case. */
function listParam<Value extends string>(allowed: readonly Value[], text: string | null): Value[] {
  if (!text) return [];
  const named = new Set(text.split(',').map((one) => one.trim().toLowerCase()));
  return allowed.filter((value) => named.has(value.toLowerCase()));
}

/** The filters the address names (none it doesn't). */
export function budgetFilterFromParams(params: URLSearchParams): BudgetItemFilter {
  return {
    search: params.get(BUDGET_FILTER_PARAM.search) ?? '',
    statuses: listParam(BUDGET_FILTER_STATUSES, params.get(BUDGET_FILTER_PARAM.statuses)),
    kinds: listParam(BUDGET_FILTER_KINDS, params.get(BUDGET_FILTER_PARAM.kinds)),
    priorities: listParam(BUDGET_PRIORITIES, params.get(BUDGET_FILTER_PARAM.priorities)),
    billsOnly: params.get(BUDGET_FILTER_PARAM.billsOnly) === '1',
  };
}

/** `params` (copied) with `filter` in place of the filters it had; a filter not set is left out. Other parameters (the period) stay. */
export function withBudgetFilter(params: URLSearchParams, filter: BudgetItemFilter): URLSearchParams {
  const next = new URLSearchParams(params);
  const put = (key: string, value: string) => (value ? next.set(key, value) : next.delete(key));
  put(BUDGET_FILTER_PARAM.search, filter.search.trim() ? filter.search : '');
  put(BUDGET_FILTER_PARAM.statuses, BUDGET_FILTER_STATUSES.filter((one) => filter.statuses.includes(one)).join(','));
  put(BUDGET_FILTER_PARAM.kinds, BUDGET_FILTER_KINDS.filter((one) => filter.kinds.includes(one)).join(','));
  put(BUDGET_FILTER_PARAM.priorities, BUDGET_PRIORITIES.filter((one) => filter.priorities.includes(one)).join(',').toLowerCase());
  put(BUDGET_FILTER_PARAM.billsOnly, filter.billsOnly ? '1' : '');
  return next;
}

/** One filter in a few characters, the same for the same choices whatever their order: what the sticky rows are kept for. */
export function budgetFilterKey(filter: BudgetItemFilter): string {
  return withBudgetFilter(new URLSearchParams(), filter).toString();
}

/** A view: a named set of the Status filter's choices (and, for bills, Bills only). */
export interface BudgetView {
  value: BudgetViewValue;
  label: string;
  statuses: readonly BudgetFilterStatus[];
  billsOnly: boolean;
}

export type BudgetViewValue = 'all' | 'over' | 'money-left' | 'move-money' | 'bills-to-pay' | 'not-budgeted';

/**
 * The Budget page's views, the buttons at the top of its list: presets of its own filters, nothing stored, the
 * same for every ledger. A view stands for the Status filter and Bills only; the search, Kind
 * and Priority stay as they are when one is chosen, so Money left with Kind Monthly is the money
 * left outside the envelopes.
 */
export const BUDGET_VIEWS: readonly BudgetView[] = [
  { value: 'all', label: 'All', statuses: [], billsOnly: false },
  { value: 'over', label: 'Over budget', statuses: ['over'], billsOnly: false },
  { value: 'money-left', label: 'Money left', statuses: ['money-left'], billsOnly: false },
  { value: 'move-money', label: 'Move money', statuses: ['over', 'money-left'], billsOnly: false },
  { value: 'bills-to-pay', label: 'Bills to pay', statuses: ['money-left'], billsOnly: true },
  { value: 'not-budgeted', label: 'Not budgeted', statuses: ['not-budgeted'], billsOnly: false },
];

const sameChoices = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((one) => b.includes(one));

/** The view the filters make (their statuses and Bills only exactly a view's), or null when they make none. */
export function budgetViewOf(filter: BudgetItemFilter): BudgetView | null {
  return BUDGET_VIEWS.find((view) => view.billsOnly === filter.billsOnly && sameChoices(view.statuses, filter.statuses)) ?? null;
}

/** The filters with `view`'s statuses and Bills only in place of theirs; the rest as they were. */
export function withBudgetView(filter: BudgetItemFilter, view: BudgetView): BudgetItemFilter {
  return { ...filter, statuses: [...view.statuses], billsOnly: view.billsOnly };
}

/**
 * What the filter row's Clear leaves: no search, kind or priority, and the view chosen, if any
 * (Clear clears the filters, not the view, as on Transactions); with none, nothing.
 */
export function clearedBudgetFilter(filter: BudgetItemFilter): BudgetItemFilter {
  const view = budgetViewOf(filter);
  return view ? withBudgetView(NO_BUDGET_ITEM_FILTER, view) : NO_BUDGET_ITEM_FILTER;
}

/** Whether Clear would change anything: a filter is set beyond what the view stands for. */
export function hasClearableBudgetFilter(filter: BudgetItemFilter): boolean {
  return budgetFilterKey(clearedBudgetFilter(filter)) !== budgetFilterKey(filter);
}
