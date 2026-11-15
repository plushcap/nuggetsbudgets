import { useCallback, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { BudgetPeriod } from '../services/api';
import { periodKey, resolvePeriodIndex } from '../utils/budgetPeriods';
import { readStored, writeStored } from '../utils/storage';
import { useHouseholdToday } from './useHouseholdToday';
import { usePeriodStepper } from '../components/shell/pageChrome';

export interface BudgetPeriodSelection {
  /** The period shown, or undefined while there is none. */
  currentPeriod: BudgetPeriod | undefined;
  /** Show `period`: it goes into the URL, and is saved for this session. */
  selectPeriod: (period: BudgetPeriod) => void;
  /** Whether the period shown is the household's month today (true while there is none). */
  isCurrentMonth: boolean;
}

/** Where this session's last choice of period is kept (a `YYYY-MM`): one for every page. */
export const SELECTED_PERIOD_STORAGE_KEY = 'selected-budget-period';

/** A period's name as the stepper and the pickers show it ("November 2026"). */
export const periodLabel = (period: Pick<BudgetPeriod, 'year' | 'month_number'>, month: 'long' | 'short' = 'long'): string =>
  new Date(period.year, period.month_number - 1).toLocaleDateString('en-US', { month, year: 'numeric' });

/**
 * The one selected budget period, as the header's stepper and the pages both read and write it:
 * the URL's `period` (a YYYY-MM or a uuid), else this session's last choice, else the
 * household's month today. Choosing one puts it in the URL and saves it for the session, so the
 * next page that shows a period opens on the same one.
 *
 * This is the part the stepper and the pages share; a page calls `useBudgetPeriodSelection`.
 */
export function useSharedPeriodSelection(budgetPeriods: BudgetPeriod[], { keepUrl = false }: { keepUrl?: boolean } = {}): BudgetPeriodSelection {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlPeriod = searchParams.get('period');
  const { today, known: todayKnown } = useHouseholdToday();
  const currentPeriodIndex = useMemo(
    () => resolvePeriodIndex(budgetPeriods, urlPeriod, readStored('session', SELECTED_PERIOD_STORAGE_KEY), today),
    [budgetPeriods, urlPeriod, today],
  );
  const currentPeriod = budgetPeriods[currentPeriodIndex];
  const currentPeriodKey = currentPeriod ? periodKey(currentPeriod) : null;

  const selectPeriod = useCallback(
    (period: BudgetPeriod) => {
      const key = periodKey(period);
      const params = new URLSearchParams(searchParams);
      params.set('period', key);
      setSearchParams(params, { replace: true });
      // Storage unavailable: the URL still holds the selection.
      writeStored('session', SELECTED_PERIOD_STORAGE_KEY, key);
    },
    [searchParams, setSearchParams],
  );

  // A uuid, an unknown period or none at all becomes the shown period's YYYY-MM: once the
  // household's day is known, so a default month isn't the browser's. The page does this
  // (`keepUrl`), not the stepper beside it.
  useEffect(() => {
    if (!keepUrl || !todayKnown || !currentPeriodKey || urlPeriod === currentPeriodKey) return;
    const params = new URLSearchParams(searchParams);
    params.set('period', currentPeriodKey);
    setSearchParams(params, { replace: true });
  }, [keepUrl, todayKnown, currentPeriodKey, urlPeriod, searchParams, setSearchParams]);

  const isCurrentMonth = !currentPeriod || periodKey(currentPeriod) === today.slice(0, 7);

  return { currentPeriod, selectPeriod, isCurrentMonth };
}

/**
 * The period a page shows (the Budget page's, Close-Out's): the one selected period, which the
 * header's stepper steps through. Calling this is also how a page gets that stepper: the
 * header shows it while a page that calls this is mounted. The URL is rewritten to name the
 * period shown, as its YYYY-MM.
 *
 *   const { data: budgetPeriods = EMPTY_LIST } = useBudgetPeriodsQuery();
 *   const { currentPeriod, isCurrentMonth } = useBudgetPeriodSelection(budgetPeriods);
 *
 * The selection is one for the whole app.
 */
export function useBudgetPeriodSelection(budgetPeriods: BudgetPeriod[]): BudgetPeriodSelection {
  usePeriodStepper();
  return useSharedPeriodSelection(budgetPeriods, { keepUrl: true });
}
