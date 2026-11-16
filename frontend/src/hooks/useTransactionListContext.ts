import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { forgetTransactionList, rememberTransactionList, type TransactionListExtras, type TransactionListParams } from '../utils/transactionListContext';

/**
 * Records the list this page shows (its /transactions/paginated filters) under the page's
 * address, so a transaction opened from it can step to its neighbours in the same list
 * (utils/transactionListContext.ts). Call it with the filters the page's list query sends,
 * without the page; null while the page has no such list yet (its merchant or budget item
 * still unknown), or shows one the paged list can't express: the list recorded for this page
 * before is then forgotten.
 *
 * The address is the one the page's rows carry as `returnTo` (its path and query), so it is
 * recorded again whenever either changes: a page that keeps its filters in the address records
 * each of its lists under the address that names it.
 *
 * `params` must keep its identity while the filters stay the same (a useMemo). `tagUuid`
 * makes the list a tag's (its params are the tag list's range); `pageSize` is for a page that
 * keeps its page in its address as `page`, so Back can return to the page the person has
 * stepped to (utils/transactionListContext.ts).
 */
export function useTransactionListContext(params: TransactionListParams | null, { tagUuid, pageSize }: TransactionListExtras = {}): void {
  const { pathname, search } = useLocation();
  useEffect(() => {
    if (params === null) forgetTransactionList(pathname);
    else rememberTransactionList(pathname + search, params, { tagUuid, pageSize });
  }, [pathname, search, params, tagUuid, pageSize]);
}
