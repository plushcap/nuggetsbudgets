import { useMemo } from 'react';
import type { Merchant } from '../services/api';
import { useMerchantsQuery, usePaginatedMerchantsQuery } from './queries';
import type { MerchantListPaging } from './useMerchantListPaging';
import { merchantListView, needsWholeList, pageOfList } from '../components/merchants/merchantListView';
import { EMPTY_LIST } from '../utils/emptyList';

/** Cards to a page: whole rows at two, three and four to a row. */
export const MERCHANT_PAGE_SIZE = 48;

export interface MerchantListData {
  /** The page of merchants shown. */
  merchants: readonly Merchant[];
  /** How many merchants the search and the view find, across every page. */
  total: number;
  totalPages: number;
  /** The first load of this view: nothing to show yet. */
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
  isRefetching: boolean;
}

/**
 * The merchants the list page shows. Every merchant by name is the server's paged list, which
 * also runs the search. Another order or a cleanup view is worked out here from the ledger's
 * whole list (the paged route has neither), loaded only once such a view is chosen.
 */
export function useMerchantListData(
  paging: Pick<MerchantListPaging, 'currentPage' | 'debouncedSearchTerm' | 'sort' | 'show'>,
): MerchantListData {
  const { currentPage, debouncedSearchTerm: search, sort, show } = paging;
  const whole = needsWholeList(sort, show);
  const pageQuery = usePaginatedMerchantsQuery({ page: currentPage, limit: MERCHANT_PAGE_SIZE, search }, { enabled: !whole });
  const wholeQuery = useMerchantsQuery(undefined, { enabled: whole });

  const all: readonly Merchant[] = wholeQuery.data ?? EMPTY_LIST;
  const view = useMemo(() => merchantListView(all, { search, sort, show }), [all, search, sort, show]);

  if (whole) {
    const page = pageOfList(view, currentPage, MERCHANT_PAGE_SIZE);
    return {
      merchants: page.items,
      total: view.length,
      totalPages: page.totalPages,
      isLoading: wholeQuery.isLoading,
      isError: wholeQuery.isError,
      error: wholeQuery.error,
      refetch: () => void wholeQuery.refetch(),
      isRefetching: wholeQuery.isRefetching,
    };
  }
  return {
    merchants: pageQuery.data?.merchants ?? EMPTY_LIST,
    total: pageQuery.data?.pagination.total ?? 0,
    totalPages: pageQuery.data?.pagination.totalPages ?? 0,
    isLoading: pageQuery.isLoading,
    isError: pageQuery.isError,
    error: pageQuery.error,
    refetch: () => void pageQuery.refetch(),
    isRefetching: pageQuery.isRefetching,
  };
}
