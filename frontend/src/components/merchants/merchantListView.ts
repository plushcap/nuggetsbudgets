import type { Merchant } from '../../services/api';
import type { MerchantShow, MerchantSort } from '../../hooks/useMerchantListPaging';

/**
 * The merchant list's order and cleanup views, worked out in the browser from the ledger's
 * whole merchant list (GET /merchants, which carries each merchant's transaction and rule
 * counts). The server's paged list (GET /merchants/paginated) is by name and takes a search
 * only, so the list page uses it for that view and this for the others.
 */

/** Whether the view needs the whole list: any order but by name, any view but every merchant. */
export const needsWholeList = (sort: MerchantSort, show: MerchantShow): boolean => sort !== 'name' || show !== 'all';

const VIEWS: Record<MerchantShow, (merchant: Merchant) => boolean> = {
  all: () => true,
  'no-logo': (merchant) => !merchant.merchant_image,
  'no-rules': (merchant) => (merchant.rule_count ?? 0) === 0,
  'no-transactions': (merchant) => (merchant.transaction_count ?? 0) === 0,
};

/** As the server's search reads it: the merchant's name, website or notes contains the text, ignoring case. */
const matches = (merchant: Merchant, needle: string): boolean =>
  [merchant.name, merchant.merchant_website, merchant.notes].some((text) => text?.toLowerCase().includes(needle));

/**
 * The merchants of a view, in its order. `merchants` is in the server's order, by name: the
 * other orders keep it for ties (most used first, then by name; newest first, then by name).
 */
export function merchantListView(
  merchants: readonly Merchant[],
  view: { search: string; sort: MerchantSort; show: MerchantShow },
): Merchant[] {
  const needle = view.search.trim().toLowerCase();
  const shown = merchants.filter((merchant) => VIEWS[view.show](merchant) && (!needle || matches(merchant, needle)));
  if (view.sort === 'used') return shown.sort((a, b) => (b.transaction_count ?? 0) - (a.transaction_count ?? 0));
  if (view.sort === 'newest') return shown.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return shown;
}

/** One page of a list, and how many pages there are; a page past the end is the last one. */
export function pageOfList<Item>(items: readonly Item[], page: number, pageSize: number): { items: Item[]; page: number; totalPages: number } {
  const totalPages = Math.ceil(items.length / pageSize);
  const shownPage = Math.min(Math.max(page, 1), Math.max(totalPages, 1));
  return { items: items.slice((shownPage - 1) * pageSize, shownPage * pageSize), page: shownPage, totalPages };
}

/** "26 transactions", "1 rule": a count with its noun. */
export const counted = (count: number, noun: string): string => `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;

/** A merchant's counts as its card reads them: "26 transactions · 1 rule". */
export const merchantCounts = (merchant: Pick<Merchant, 'transaction_count' | 'rule_count'>): string =>
  `${counted(merchant.transaction_count ?? 0, 'transaction')} · ${counted(merchant.rule_count ?? 0, 'rule')}`;
