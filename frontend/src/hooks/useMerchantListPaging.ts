import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

/** How long the search waits after the last keystroke before it asks the server. */
export const MERCHANT_SEARCH_DEBOUNCE_MS = 500;

/** The list's orders: by name (the server's own), by how many transactions use it, by when it was added. */
export const MERCHANT_SORTS = ['name', 'used', 'newest'] as const;
export type MerchantSort = (typeof MERCHANT_SORTS)[number];

/** The cleanup views: every merchant, those without a logo, without a matching rule, without a transaction. */
export const MERCHANT_SHOWS = ['all', 'no-logo', 'no-rules', 'no-transactions'] as const;
export type MerchantShow = (typeof MERCHANT_SHOWS)[number];

export interface MerchantListPaging {
  /** The search box's text, as typed. */
  searchTerm: string;
  setSearchTerm: (term: string) => void;
  /** The search the list asks for: the typed text once it has settled. */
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
 * The merchant list's search, page, order and cleanup view. The page, the order and the view are
 * the URL's `page`, `sort` and `show` params (each left out at its default), read on every
 * render, so a link to the list or to another of its pages while it is open is followed (kept
 * in state, it was put back), and a view can be linked to. The page goes back to 1 when the
 * (debounced) search, the order or the view changes.
 */
export function useMerchantListPaging(): MerchantListPaging {
  const [searchParams, setSearchParams] = useSearchParams();
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState('');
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
    setSearchTerm('');
    setDebouncedSearchTerm('');
    setParams({ sort: null, show: null, page: null });
  }, [setParams]);

  // Once the typing settles, the list asks for the search, from its first page.
  useEffect(() => {
    if (searchTerm === debouncedSearchTerm) return;
    const timer = setTimeout(() => {
      setDebouncedSearchTerm(searchTerm);
      setCurrentPage(1);
    }, MERCHANT_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchTerm, debouncedSearchTerm, setCurrentPage]);

  return { searchTerm, setSearchTerm, debouncedSearchTerm, currentPage, setCurrentPage, sort, setSort, show, setShow, clear };
}
