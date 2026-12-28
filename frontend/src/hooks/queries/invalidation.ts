import { useMemo, useSyncExternalStore } from 'react';
import type { Query, QueryClient, QueryKey } from '@tanstack/react-query';
import { setFormatMoneyDefaults } from '@nuggets/shared';
import { CHAT_DRAFT_PREFIX, removeStoredWithPrefix } from '../../utils/storage';
import { clearTimezoneCache } from '../../utils/timezone';
import { authKeys } from './auth';
import { billKeys } from './bills';
import {
  accountKeys,
  budgetKeys,
  dashboardKeys,
  documentKeys,
  goalKeys,
  investmentKeys,
  loanKeys,
  merchantKeys,
  netWorthKeys,
  reportKeys,
  retirementKeys,
  storeOrderKeys,
  tagKeys,
  tagRuleKeys,
  tenantKeys,
  transactionKeys,
} from './keys';

/**
 * Everything a write to transactions can change: the transactions, account balances and
 * budget spend, and every total derived from them (tag and merchant totals, what the tag rules tag, bills paid,
 * net worth, goal progress, loans, reports, investment cash, and the retirement plans' models, which
 * read the balances and the spending history). Invalidating only marks the queries not on
 * screen as stale, so a broad list costs nothing until they're shown.
 */
const TRANSACTION_DERIVED = [
  transactionKeys.all,
  accountKeys.all,
  budgetKeys.all,
  tagKeys.all,
  // The tag rules run on every transaction change: what each one tags now.
  tagRuleKeys.all,
  merchantKeys.all,
  billKeys.all,
  netWorthKeys.all,
  dashboardKeys.all,
  goalKeys.all,
  // A loan owes its account's balance, and its payments are its bill's transactions.
  loanKeys.all,
  // An order shows the transactions that paid for it, and which still have none.
  storeOrderKeys.all,
  reportKeys.all,
  investmentKeys.all,
  retirementKeys.models(),
  // A budget item lists the documents of the transactions filed under it, and a merge, a split or a
  // delete moves or takes the links the Documents page names.
  documentKeys.records('budget_item'),
  documentKeys.lists(),
];

/**
 * What a change of the ledger's accounts, budget items or categories outside the Retirement page
 * moves in it: every plan's model reads them live (balances, treatments, spending lines and their
 * categories).
 */
export function invalidateRetirementModels(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: retirementKeys.models() });
}

/** Whether a query is about the record with this uuid: its key names it, at any depth. */
const namesRecord = (query: Query, uuid: string) => JSON.stringify(query.queryKey).includes(uuid);

/**
 * Invalidate everything under each key. `removedUuid` names a record the write deleted or
 * merged away: the page still showing it (until it has navigated on) would refetch its
 * queries and get only 404s, so those are marked stale without a refetch. Opening the
 * record again fetches it, and shows it gone.
 */
export function invalidateKeys(qc: QueryClient, queryKeys: readonly QueryKey[], removedUuid?: string): void {
  for (const queryKey of queryKeys) {
    if (!removedUuid) {
      void qc.invalidateQueries({ queryKey });
      continue;
    }
    void qc.invalidateQueries({ queryKey, predicate: (query) => !namesRecord(query, removedUuid) });
    void qc.invalidateQueries({ queryKey, predicate: (query) => namesRecord(query, removedUuid), refetchType: 'none' });
  }
}

/**
 * Refresh every screen a transaction write (create, edit, delete, tag, split, import, rule)
 * can change. `removedUuid`: a record the write deleted or merged away (invalidateKeys).
 */
export function invalidateTransactionData(qc: QueryClient, removedUuid?: string): void {
  invalidateKeys(qc, TRANSACTION_DERIVED, removedUuid);
}

const AUTH_ROOT = authKeys.me()[0];
const MEMBERSHIP_KEY = tenantKeys.mine();

/** The session itself; every other query belongs to one person's view of one ledger. */
const isSessionQuery = (query: Query) => query.queryKey[0] === AUTH_ROOT;
const isMembershipQuery = (query: Query) =>
  query.queryKey.length === MEMBERSHIP_KEY.length && MEMBERSHIP_KEY.every((part, i) => query.queryKey[i] === part);

/**
 * Drop everything the previous session loaded, on sign-in, sign-out and expiry, so the
 * next person never sees it (the cache outlives a sign-out by minutes otherwise).
 */
export function removeSessionData(qc: QueryClient): void {
  qc.removeQueries({ predicate: (query) => !isSessionQuery(query) });
  removeStoredWithPrefix('session', CHAT_DRAFT_PREFIX);
  clearTimezoneCache();
  // The last ledger's currency and locale (LedgerMoneyFormat) go too.
  setFormatMoneyDefaults({});
}

// Counts ledger switches, so paged lists can tell their previous page came from
// another ledger (useKeepPreviousLedgerData).
let ledgerGeneration = 0;
const generationListeners = new Set<() => void>();
const subscribeToGeneration = (listener: () => void) => {
  generationListeners.add(listener);
  return () => generationListeners.delete(listener);
};

/**
 * `placeholderData` for paged lists: keep the previous page on screen while the next
 * loads, like keepPreviousData, but never across a ledger switch. React Query reuses
 * a placeholder it already shows for as long as the option is the same function, so
 * a page change in flight at a switch kept showing the old ledger's rows until the
 * new ledger answered. A new function per ledger generation, which
 * also declines a previous page that the switch reset, ends that.
 *
 * `listOf` names whose list a query key holds (a merchant's transactions, say), and
 * `queryKey` is the key being shown. With them, a previous page is kept only from the
 * same list: a page whose route moves to another merchant without remounting shows its
 * loader, not the last merchant's rows and total. `listOf` is a module-level
 * function; the placeholder is a new function for each list, for the reason above.
 */
export function useKeepPreviousLedgerData<T>(queryKey?: QueryKey, listOf?: (queryKey: QueryKey) => string) {
  const generation = useSyncExternalStore(subscribeToGeneration, () => ledgerGeneration);
  const list = queryKey && listOf ? listOf(queryKey) : undefined;
  // One function per generation (and list). A function from an earlier generation (one
  // still held somewhere after a switch) declines too: the previous page is another
  // ledger's.
  return useMemo(
    () => (
      previousData: T | undefined,
      previousQuery: { queryKey: QueryKey; state: { data: unknown } } | undefined,
    ): T | undefined =>
      generation === ledgerGeneration
      && previousQuery?.state.data !== undefined
      && (listOf === undefined || listOf(previousQuery.queryKey) === list)
        ? previousData
        : undefined,
    [generation, list, listOf],
  );
}

/**
 * After a ledger switch: empty every query of the old ledger, so a screen shows its
 * loader rather than the old ledger's data, and refetch the ones on screen. The
 * membership summary only refetches, keeping the switcher in place meanwhile. Each
 * ledger has its own time zone, so the cached one goes too.
 */
export async function resetLedgerData(qc: QueryClient): Promise<void> {
  ledgerGeneration += 1;
  generationListeners.forEach((listener) => listener());
  clearTimezoneCache();
  await Promise.all([
    qc.resetQueries({ predicate: (query) => !isSessionQuery(query) && !isMembershipQuery(query) }),
    qc.invalidateQueries({ queryKey: MEMBERSHIP_KEY }),
  ]);
}
