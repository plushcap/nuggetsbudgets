import type { Merchant } from '../services/api';
import { usePaginatedMerchantsQuery } from './queries';
import type { MerchantListPaging } from './useMerchantListPaging';
import { EMPTY_LIST } from '../utils/emptyList';

/** Cards to a page: whole rows at two, three and four to a row. */
export const MERCHANT_PAGE_SIZE = 48;

export interface MerchantListData {
  /** The page of merchants shown. */
  merchants: readonly Merchant[];
  /** How many merchants the search and the view find, across every page. */
  total: number;
  totalPages: number;
  /** The first load of the list: nothing to show yet. */
  isLoading: boolean;
  /** The page before is still shown while the one asked for loads: its totals aren't this view's yet. */
  isPrevious: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
  isRefetching: boolean;
}

/**
 * The merchants the list page shows: one page, chosen by the server, which runs the search,
 * the cleanup view and the order (GET /merchants/paginated). The defaults (by name, every
 * merchant) are left out of the request.
 */
export function useMerchantListData(
  paging: Pick<MerchantListPaging, 'currentPage' | 'debouncedSearchTerm' | 'sort' | 'show'>,
): MerchantListData {
  const { currentPage, debouncedSearchTerm: search, sort, show } = paging;
  const pageQuery = usePaginatedMerchantsQuery({
    page: currentPage,
    limit: MERCHANT_PAGE_SIZE,
    search,
    ...(sort === 'name' ? {} : { sort }),
    ...(show === 'all' ? {} : { show }),
  });
  return {
    merchants: pageQuery.data?.merchants ?? EMPTY_LIST,
    total: pageQuery.data?.pagination.total ?? 0,
    totalPages: pageQuery.data?.pagination.totalPages ?? 0,
    isLoading: pageQuery.isLoading,
    isPrevious: pageQuery.isPlaceholderData,
    isError: pageQuery.isError,
    error: pageQuery.error,
    refetch: () => void pageQuery.refetch(),
    isRefetching: pageQuery.isRefetching,
  };
}
