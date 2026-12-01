import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigationType, useSearchParams } from 'react-router-dom';
import type { BudgetItemFilter } from '@nuggets/shared';
import { BUDGET_FILTER_PARAM, budgetFilterFromParams, withBudgetFilter } from './budgetFilterState';

/** How long the search box waits for typing to stop before it writes the address. */
export const SEARCH_ADDRESS_DELAY_MS = 300;

export interface BudgetItemFilterState {
  /** The filters, the search as typed (the list follows it at once). */
  filter: BudgetItemFilter;
  /** Set every filter: the address follows at once. */
  setFilter: (filter: BudgetItemFilter) => void;
  /** Set the search as it is typed: the address follows once typing stops. */
  setSearch: (search: string) => void;
  /** The address with the filters as they are now, the search included before it is written. */
  addressParams: () => URLSearchParams;
}

const searchOf = (params: URLSearchParams): string => params.get(BUDGET_FILTER_PARAM.search) ?? '';

/**
 * The Budget page's filters, kept in its address (budgetFilterState.ts). The search box's text
 * is kept here too: the list follows each key at once, and the address, rewritten in place
 * (no history entry), once typing stops, as on Transactions; an address the search box set
 * then reads back as the text already typed.
 *
 * Others change the address too. One rewritten in place (the period stepper) keeps the text
 * typed, and the search written once typing stops goes into that address, never the one there
 * was when the key was pressed (which undid the step to another month). The router commits a
 * navigation in a transition, a moment after the browser's address changed: a write in that
 * moment reads the browser's address, which is the step's already. A navigation (a link
 * to the page, the browser's back) is a fresh address: its search goes in the box, and a
 * search still waiting to be written is dropped. So is a change of the search by anyone else.
 */
export function useBudgetItemFilter(): BudgetItemFilterState {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigationType = useNavigationType();
  const fromAddress = useMemo(() => budgetFilterFromParams(searchParams), [searchParams]);
  const [search, setSearchText] = useState(fromAddress.search);
  // The searches this hook wrote to the address, oldest first, until the address reads them.
  const written = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The address as it is now, for a write made after the render that scheduled it.
  const latest = useRef(searchParams);
  useEffect(() => {
    latest.current = searchParams;
  }, [searchParams]);

  const cancelSearchWrite = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  /** Take the address's search into the box, dropping anything of ours still on its way. */
  const takeAddressSearch = useCallback(
    (text: string) => {
      cancelSearchWrite();
      written.current = [];
      setSearchText(text);
    },
    [cancelSearchWrite],
  );

  // A search in the address that this hook didn't write: someone else's.
  useEffect(() => {
    const at = written.current.indexOf(fromAddress.search);
    if (at >= 0) {
      written.current = written.current.slice(at + 1);
      return;
    }
    takeAddressSearch(fromAddress.search);
  }, [fromAddress.search, takeAddressSearch]);

  // A navigation to the page (not a rewrite in place): a fresh address, whatever its search.
  useEffect(() => {
    if (navigationType !== 'REPLACE') takeAddressSearch(searchOf(latest.current));
    // Once per navigation: its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  // Leaving the page drops a write still waiting: the address is another page's by then.
  useEffect(() => cancelSearchWrite, [cancelSearchWrite]);

  /**
   * The address as it is now: the browser's, while it is this page's (the router writes it
   * before it renders the navigation); else the last one rendered (a router of its own, the
   * tests' memory one).
   */
  const pathname = location.pathname;
  const currentAddress = useCallback(
    (): URLSearchParams =>
      window.location.pathname === pathname ? new URLSearchParams(window.location.search) : latest.current,
    [pathname],
  );

  /**
   * Rewrite the address in place: `change` of the address as it is now. A search it changes
   * is noted first, so the address reading it back isn't taken for someone else's change.
   */
  const rewrite = useCallback(
    (change: (current: URLSearchParams) => URLSearchParams) => {
      const current = currentAddress();
      const next = change(current);
      if (searchOf(next) !== searchOf(current)) written.current.push(searchOf(next));
      latest.current = next;
      setSearchParams(next, { replace: true });
    },
    [setSearchParams, currentAddress],
  );

  const filter = useMemo<BudgetItemFilter>(() => ({ ...fromAddress, search }), [fromAddress, search]);

  const setFilter = useCallback(
    (next: BudgetItemFilter) => {
      cancelSearchWrite();
      setSearchText(next.search);
      rewrite((current) => withBudgetFilter(current, next));
    },
    [rewrite, cancelSearchWrite],
  );

  const setSearch = useCallback(
    (text: string) => {
      setSearchText(text);
      cancelSearchWrite();
      // Only the search, into the address as it is when typing stops.
      timer.current = setTimeout(() => {
        timer.current = null;
        rewrite((current) => withBudgetFilter(current, { ...budgetFilterFromParams(current), search: text }));
      }, SEARCH_ADDRESS_DELAY_MS);
    },
    [rewrite, cancelSearchWrite],
  );

  const addressParams = useCallback(() => withBudgetFilter(searchParams, filter), [searchParams, filter]);

  return { filter, setFilter, setSearch, addressParams };
}
