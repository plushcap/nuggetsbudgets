/**
 * The list a transaction was opened from, kept for the tab's session so the transaction's page
 * can step to the one before or after it in that list.
 *
 * A list page records the filters it asks the server for (/transactions/paginated's own, as it
 * sends them) under its own address; a transaction's page opened from it carries that address
 * in `returnTo`, and reads the filters back when the two are the same address. It is one list:
 * the latest one shown, so the one the person has just left. A page opened another way (a
 * link, a new tab, a list that records nothing, or the same page since showing other filters)
 * finds none, and shows no arrows: none rather than another list's.
 *
 * A list is the paged list's filters (/transactions/paginated: Transactions, Tasks, an
 * account's register, a merchant's or a budget item's transactions), or a tag's list
 * (`tagUuid`, /tags/:uuid/transactions, with its range as `params`). A list that keeps its page
 * in its address, as `page`, records its page size too, so Back can return to the page that
 * holds the transaction the person has stepped to.
 *
 * Session storage, not the address: which list someone came from is the visit's, not the
 * transaction's, and a shared link to a transaction shouldn't carry it.
 */
import { readStoredJson, writeStored, writeStoredJson } from './storage';

export const TRANSACTION_LIST_CONTEXT_KEY = 'nuggets-transaction-list-context';

/** A list's filters as /transactions/paginated takes them, without the page and its size. */
export type TransactionListParams = Record<string, string>;

/** What a list page records beside its filters. */
export interface TransactionListExtras {
  /** The list is this tag's (GET /tags/:uuid/transactions), not the paged list. */
  tagUuid?: string | undefined;
  /** The rows per page, for a list whose address names its page as `page`. */
  pageSize?: number | undefined;
}

/** The list a transaction page was opened from, as transactionListContextFor reads it back. */
export interface TransactionListContext {
  params: TransactionListParams;
  tagUuid: string | null;
  pageSize: number | null;
}

interface StoredListContext extends TransactionListExtras {
  address: string;
  params: TransactionListParams;
}

const pathOf = (address: string): string => address.split(/[?#]/)[0] ?? address;

/**
 * An address as it is compared: its path and its query, the parameters in one order and one
 * spelling (`needs+review` and `needs%20review` are one value), without a fragment.
 */
export function listAddress(address: string): string {
  const [beforeHash = ''] = address.split('#');
  const at = beforeHash.indexOf('?');
  if (at === -1) return beforeHash;
  const params = new URLSearchParams(beforeHash.slice(at + 1));
  params.sort();
  const query = params.toString();
  return query ? `${beforeHash.slice(0, at)}?${query}` : beforeHash.slice(0, at);
}

/** Record the list shown at `address` (the page's path and query). */
export function rememberTransactionList(address: string, params: TransactionListParams, extras: TransactionListExtras = {}): void {
  const context: StoredListContext = {
    address: listAddress(address),
    params,
    ...(extras.tagUuid ? { tagUuid: extras.tagUuid } : {}),
    ...(extras.pageSize ? { pageSize: extras.pageSize } : {}),
  };
  writeStoredJson('session', TRANSACTION_LIST_CONTEXT_KEY, context);
}

/**
 * Forget the list recorded for the page at `path`: the page now shows one the paged list can't
 * express, and the one it showed before isn't where its transactions are opened from any more.
 */
export function forgetTransactionList(path: string): void {
  const stored = readStoredJson<Partial<StoredListContext> | null>('session', TRANSACTION_LIST_CONTEXT_KEY, null);
  if (typeof stored?.address === 'string' && pathOf(stored.address) === path) writeStored('session', TRANSACTION_LIST_CONTEXT_KEY, null);
}

/**
 * The filters of the list `returnTo` leads back to, or null when the list recorded isn't the
 * one at that address. What is stored is read as untrusted: anything but text filters is no list.
 */
export function transactionListFor(returnTo: string | null | undefined): TransactionListParams | null {
  return transactionListContextFor(returnTo)?.params ?? null;
}

/** The list `returnTo` leads back to, with what it recorded beside its filters; null as transactionListFor. */
export function transactionListContextFor(returnTo: string | null | undefined): TransactionListContext | null {
  if (!returnTo) return null;
  const stored = readStoredJson<unknown>('session', TRANSACTION_LIST_CONTEXT_KEY, null);
  if (typeof stored !== 'object' || stored === null) return null;
  const { address, params, tagUuid, pageSize } = stored as Partial<Record<keyof StoredListContext, unknown>>;
  if (typeof address !== 'string' || address !== listAddress(returnTo)) return null;
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return null;
  const entries = Object.entries(params);
  if (!entries.every(([, value]) => typeof value === 'string')) return null;
  if (tagUuid !== undefined && (typeof tagUuid !== 'string' || !UUID.test(tagUuid))) return null;
  return {
    // The page and its size are the list's, never a filter.
    params: Object.fromEntries(entries.filter(([key]) => key !== 'page' && key !== 'limit')) as TransactionListParams,
    tagUuid: tagUuid ?? null,
    pageSize: typeof pageSize === 'number' && Number.isInteger(pageSize) && pageSize > 0 ? pageSize : null,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where Back leads from a transaction `position` rows into the list (its neighbours' answer):
 * the list's address with the page that holds it, for a list that keeps its page in its
 * address (`pageSize` recorded); the address as it was otherwise, or when that is the page.
 */
export function returnToPageOf(returnTo: string, pageSize: number | null, position: number | undefined): string {
  if (pageSize === null || position === undefined) return returnTo;
  const [beforeHash = ''] = returnTo.split('#');
  const at = beforeHash.indexOf('?');
  const path = at === -1 ? beforeHash : beforeHash.slice(0, at);
  const params = new URLSearchParams(at === -1 ? '' : beforeHash.slice(at + 1));
  const page = Math.floor(position / pageSize) + 1;
  if ((parseInt(params.get('page') ?? '1', 10) || 1) === page) return returnTo;
  if (page > 1) params.set('page', String(page));
  else params.delete('page');
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
