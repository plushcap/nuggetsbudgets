import { useMemo, useState } from 'react';
import { isBudgetItemFilterEmpty, matchesBudgetItemFilter, type BudgetItemFilter } from '@nuggets/shared';
import type { BudgetPeriodItem } from '../../services/api';
import { budgetFilterKey } from './budgetFilterState';

const NONE: ReadonlySet<number> = new Set();

export interface FilteredBudgetItems {
  /** The items the list shows: every item while no filter is set. */
  shown: BudgetPeriodItem[];
  /** The ids of shown items that no longer match: kept since a change made here (an edit, a move of money). */
  stale: ReadonlySet<number>;
  /** Whether a filter is set. */
  filtering: boolean;
}

/**
 * The period's items the filters leave, and the ones that stopped matching while the filters
 * stayed as they are. Move money into an item over its budget and it isn't over any more:
 * leaving it where it was, marked, keeps the row just changed under the pointer instead of
 * pulling it out of the list. Every item shown since the filters (or the period) last changed
 * is kept; choosing other filters starts over. An item that comes to match meanwhile joins.
 */
export function useFilteredBudgetItems(items: readonly BudgetPeriodItem[], filter: BudgetItemFilter, periodUuid: string | undefined): FilteredBudgetItems {
  const filtering = !isBudgetItemFilterEmpty(filter);
  const key = filtering ? `${periodUuid ?? ''}|${budgetFilterKey(filter)}` : null;
  const [kept, setKept] = useState<{ key: string | null; ids: ReadonlySet<number> }>({ key: null, ids: NONE });
  const keptIds = kept.key === key ? kept.ids : NONE;

  const result = useMemo<FilteredBudgetItems & { ids: number[] }>(() => {
    if (key === null) return { shown: [...items], stale: NONE, filtering: false, ids: [] };
    const shown: BudgetPeriodItem[] = [];
    const stale = new Set<number>();
    for (const item of items) {
      const matches = matchesBudgetItemFilter(item, filter);
      if (!matches && !keptIds.has(item.id)) continue;
      shown.push(item);
      if (!matches) stale.add(item.id);
    }
    return { shown, stale, filtering: true, ids: shown.map((item) => item.id) };
    // `filter` is read through `key`, which says it in full.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, key, keptIds]);

  // Remember what is shown, during the render (React's way to adjust state to new props):
  // set only when something new is shown, so it settles at once.
  if (key !== kept.key || result.ids.some((id) => !keptIds.has(id))) {
    setKept({ key, ids: new Set([...keptIds, ...result.ids]) });
  }

  return { shown: result.shown, stale: result.stale, filtering: result.filtering };
}
