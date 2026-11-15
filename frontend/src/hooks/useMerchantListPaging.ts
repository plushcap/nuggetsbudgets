import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MERCHANT_SHOWS, MERCHANT_SORTS, type MerchantShow, type MerchantSort } from '@nuggets/shared';

/** How long the search waits after the last keystroke before it asks the server. */
export const MERCHANT_SEARCH_DEBOUNCE_MS = 500;

// The orders and the cleanup views are the server's (GET /merchants/paginated `sort` and `show`).
export { MERCHANT_SORTS, MERCHANT_SHOWS, type MerchantSort, type MerchantShow };

export interface MerchantListPaging {
  /** The search box's text, as typed. */
  searchTerm: string;
  setSearchTerm: (term: string) => void;
  /** The search the list asks for: the URL's `q`, which the typed text becomes once it has settled. */
  debouncedSearchTerm: string;
  currentPage: number;
  setCurrentPage: (page: number) => void;
  /** The list's order: the URL's `sort` (left out for `name`). */
  sort: MerchantSort;
  setSort: (sort: MerchantSort) => void;
  /** The cleanup view: the URL's `show` (left out for `all`). */
  show: MerchantShow;
  setShow: (show: MerchantShow) => void;
  /** Back to every merchant by name, with no search. */
  clear: () => void;
}

/** The URL's `page`: a whole number from 1, else 1. */
const pageOf = (param: string | null): number => {
  const page = Number(param);
  return Number.isInteger(page) && page >= 1 ? page : 1;
};

/** A URL param as one of `choices`, else the first (the default). */
const choiceOf = <Choice extends string>(choices: readonly Choice[], param: string | null): Choice =>
  choices.find((choice) => choice === param) ?? (choices[0] as Choice);

/**
 * The merchant list's search, page, order and cleanup view. All four are URL params (`q`,
 * `page`, `sort` and `show`, each left out at its default), read on every render, so a link to
 * the list or to another of its pages while it is open is followed (kept in state, it was put
 * back), and a view can be linked to. The search box's text is state, written to `q` once the
 * typing settles. The page goes back to 1 when the search, the order or the view changes.
 */
export function useMerchantListPaging(): MerchantListPaging {
  const [searchParams, setSearchParams] = useSearchParams();
  const debouncedSearchTerm = searchParams.get('q') ?? '';
  const [searchTerm, setSearchTerm] = useState(debouncedSearchTerm);
  /** The `q` the box last agreed with: what it wrote, or what it was last filled from. */
  const settled = useRef(debouncedSearchTerm);
  const currentPage = pageOf(searchParams.get('page'));
  const sort = choiceOf(MERCHANT_SORTS, searchParams.get('sort'));
  const show = choiceOf(MERCHANT_SHOWS, searchParams.get('show'));

  /** Sets (or, for a default, removes) URL params; the list's own changes replace the URL, as before: Back leaves the list. */
  const setParams = useCallback(
    (changes: Record<string, string | null>) =>
      setSearchParams(
        (params) => {
          const next = new URLSearchParams(params);
          for (const [name, value] of Object.entries(changes)) {
            if (value === null) next.delete(name);
            else next.set(name, value);
          }
          return next;
        },
        { replace: true },
      ),
    [setSearchParams],
  );

  const setCurrentPage = useCallback((page: number) => setParams({ page: page > 1 ? String(page) : null }), [setParams]);
  const setSort = useCallback(
    (next: MerchantSort) => setParams({ sort: next === MERCHANT_SORTS[0] ? null : next, page: null }),
    [setParams],
  );
  const setShow = useCallback(
    (next: MerchantShow) => setParams({ show: next === MERCHANT_SHOWS[0] ? null : next, page: null }),
    [setParams],
  );
  const clear = useCallback(() => {
    settled.current = '';
    setSearchTerm('');
    setParams({ q: null, sort: null, show: null, page: null });
  }, [setParams]);

  // A `q` the box didn't write (a link followed, Back): the box shows it.
  useEffect(() => {
    if (debouncedSearchTerm === settled.current) return;
    settled.current = debouncedSearchTerm;
    setSearchTerm(debouncedSearchTerm);
  }, [debouncedSearchTerm]);

  // Once the typing settles, the list asks for the search, from its first page. Blank text is
  // no search (the server trims it), so the box keeps its spaces and the URL has no `q`.
  useEffect(() => {
    const next = searchTerm.trim() === '' ? '' : searchTerm;
    if (next === settled.current) return;
    const timer = setTimeout(() => {
      settled.current = next;
      setParams({ q: next === '' ? null : next, page: null });
    }, MERCHANT_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchTerm, setParams]);

  return { searchTerm, setSearchTerm, debouncedSearchTerm, currentPage, setCurrentPage, sort, setSort, show, setShow, clear };
}
