import React from 'react';
import { Button, Select, Text } from '@radix-ui/themes';
import { X } from 'lucide-react';
import {
  BUDGET_FILTER_KINDS,
  BUDGET_FILTER_KIND_LABELS,
  BUDGET_FILTER_STATUSES,
  BUDGET_FILTER_STATUS_LABELS,
  BUDGET_PRIORITIES,
  amountCents,
  budgetExpenseType,
  type BudgetFilterKind,
  type BudgetItemFilter,
} from '@nuggets/shared';
import type { BudgetPeriodItem } from '../../services/api';
import FilterBar, { FilterChoice, FilterField, FilterMultiSelect, FilterSearch } from '../FilterBar';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { SMALL_TEXT } from '../templateStyles';
import { BUDGET_VIEWS, budgetViewOf, clearedBudgetFilter, hasClearableBudgetFilter, withBudgetView } from './budgetFilterState';

const STATUS_OPTIONS = BUDGET_FILTER_STATUSES.map((value) => ({ value, label: BUDGET_FILTER_STATUS_LABELS[value] }));
const PRIORITY_OPTIONS = BUDGET_PRIORITIES.map((value) => ({ value, label: value }));
const VIEW_OPTIONS: readonly { value: string; label: string }[] = BUDGET_VIEWS.map((view) => ({ value: view.value, label: view.label }));

/** "1 item", "3 items". */
const items = (count: number): string => `${count.toLocaleString()} ${count === 1 ? 'item' : 'items'}`;

/**
 * What the filter rows say at their end: how many items the list has, or shows of them; and,
 * filtered, what the expenses shown are over their budgets by and have left, the two sides of
 * moving money ("2 over by $65.00 · 5 with $1,870.00 left").
 */
export function budgetFilterCount(shown: readonly BudgetPeriodItem[], total: number, filtering: boolean): string {
  if (!filtering) return items(total);
  let overCents = 0;
  let over = 0;
  let leftCents = 0;
  let left = 0;
  for (const item of shown) {
    if (item.expense_type !== budgetExpenseType.enum.Expense) continue;
    const remaining = amountCents(item.calculated_remaining);
    if (remaining < 0) {
      overCents -= remaining;
      over += 1;
    } else if (remaining > 0) {
      leftCents += remaining;
      left += 1;
    }
  }
  return [
    `Showing ${shown.length.toLocaleString()} of ${items(total)}`,
    ...(over > 0 ? [`${over.toLocaleString()} over by ${ledgerMoney(overCents / 100)}`] : []),
    ...(left > 0 ? [`${left.toLocaleString()} with ${ledgerMoney(leftCents / 100)} left`] : []),
  ].join(' · ');
}

interface BudgetFilterRowsProps {
  filter: BudgetItemFilter;
  setFilter: (filter: BudgetItemFilter) => void;
  setSearch: (search: string) => void;
  /** The kinds the period's items have: Other is offered only when an item is one (or the address chose it). */
  kinds: readonly BudgetFilterKind[];
  /** The items the list shows, and how many the period has (the ones the page lists). */
  shown: readonly BudgetPeriodItem[];
  total: number;
  filtering: boolean;
}

/**
 * The Budget list's filters, at the top of its card, as the Tasks and Transactions lists have
 * theirs: the views and the search in the first row; Status, Kind, Priority, Bills and Clear in
 * the tinted row under it, with the count at its end. A view is a preset of Status and Bills;
 * choosing one leaves the search, Kind and Priority as they are.
 */
const BudgetFilterRows: React.FC<BudgetFilterRowsProps> = ({ filter, setFilter, setSearch, kinds, shown, total, filtering }) => {
  const view = budgetViewOf(filter);
  // The kinds the items have, and any chosen that none has (a link, a month stepped to), so the
  // trigger says what filters the list and it can be unticked.
  const kindOptions = BUDGET_FILTER_KINDS.filter((value) => kinds.includes(value) || filter.kinds.includes(value)).map((value) => ({
    value,
    label: BUDGET_FILTER_KIND_LABELS[value],
  }));
  return (
    <>
      <FilterBar variant="row" label="Budget views and search">
        <FilterChoice
          label="Views"
          shape="square"
          // A value no view has leaves every one unpressed: the filters make none of them.
          value={view?.value ?? ''}
          onValueChange={(value) => {
            const chosen = BUDGET_VIEWS.find((one) => one.value === value);
            if (chosen) setFilter(withBudgetView(filter, chosen));
          }}
          options={VIEW_OPTIONS}
        />
        <FilterSearch label="Search items and categories" value={filter.search} onChange={setSearch} />
      </FilterBar>
      <FilterBar
        variant="tinted"
        label="Filter budget items"
        actions={
          <Text color="gray" className={SMALL_TEXT} aria-live="polite" data-budget-filter-count="">
            {budgetFilterCount(shown, total, filtering)}
          </Text>
        }
      >
        <FilterMultiSelect
          label="Status"
          id="budget-filter-status"
          allLabel="All statuses"
          options={STATUS_OPTIONS}
          value={filter.statuses}
          onValueChange={(statuses) => setFilter({ ...filter, statuses })}
        />
        <FilterMultiSelect
          label="Kind"
          id="budget-filter-kind"
          allLabel="All kinds"
          options={kindOptions}
          value={filter.kinds}
          onValueChange={(chosen) => setFilter({ ...filter, kinds: chosen })}
        />
        <FilterMultiSelect
          label="Priority"
          id="budget-filter-priority"
          allLabel="All priorities"
          options={PRIORITY_OPTIONS}
          value={filter.priorities}
          onValueChange={(priorities) => setFilter({ ...filter, priorities })}
        />
        <FilterField label="Bills" htmlFor="budget-filter-bills">
          <Select.Root size="2" value={filter.billsOnly ? 'bills' : 'all'} onValueChange={(value) => setFilter({ ...filter, billsOnly: value === 'bills' })}>
            <Select.Trigger id="budget-filter-bills" />
            <Select.Content>
              <Select.Item value="all">All items</Select.Item>
              <Select.Item value="bills">Bills only</Select.Item>
            </Select.Content>
          </Select.Root>
        </FilterField>
        {hasClearableBudgetFilter(filter) && (
          <Button type="button" size="2" variant="ghost" color="gray" mx="1" onClick={() => setFilter(clearedBudgetFilter(filter))} aria-label="Clear filters">
            <X size={14} aria-hidden="true" />
            Clear
          </Button>
        )}
      </FilterBar>
    </>
  );
};

export default BudgetFilterRows;
