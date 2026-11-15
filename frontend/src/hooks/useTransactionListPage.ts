import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { annotationAuthorKind, annotationSubjectType } from '@nuggets/shared';
import type { Account, BudgetItem, BudgetPeriod, Transaction, User } from '../services/api';
import { getAnnotationThreads } from '../services/api/annotations';
import {
  annotationKeys,
  useAccountsQuery,
  useBudgetItemsQuery,
  useBudgetPeriodsQuery,
  usePaginatedTransactionsQuery,
  useUsersQuery,
} from './queries';
import type { TransactionFilters } from '../components/SharedTransactionFilter';
import type { TransactionNoteMark } from '../components/transactions/transactionRows';
import { useAuth } from '../contexts/AuthContext';
import { buildTransactionFilterParams, parseUrlFilters } from '../utils/transactionFilterParams';
import { periodKey } from '../utils/budgetPeriods';
import { EMPTY_LIST } from '../utils/emptyList';
import { readStored, writeStored } from '../utils/storage';
import { SELECTED_PERIOD_STORAGE_KEY, useSharedPeriodSelection } from './useBudgetPeriodSelection';
import { usePeriodStepper } from '../components/shell/pageChrome';
import { usePageInRange } from './usePageInRange';
import { useSeededState } from './useSeededState';

/** The page sizes the lists offer; the first is the one they start with. */
export const TRANSACTION_PAGE_SIZES = [25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = TRANSACTION_PAGE_SIZES[0];

/** No filter set, as the filter bar reads it. */
const NO_FILTERS = {
  search: '',
  reviewStatus: 'all',
  dateFrom: '',
  dateTo: '',
  transactionType: 'all',
  budgetItemId: null,
  accountId: null,
  assignee: 'all',
} as const satisfies TransactionFilters;

export interface TransactionListPageOptions {
  /** Filters the list always has (Tasks: needs review). They aren't in the address or the filter bar. */
  fixedFilters?: TransactionFilters;
  /** The filters the list starts with, and "Clear" goes back to (Tasks: mine and unassigned). */
  defaultFilters?: TransactionFilters;
  /**
   * Filters to start with when the address names none of its own: an older link's
   * parameters, a view remembered for the session. They win over `defaultFilters`.
   */
  initialFilters?: (searchParams: URLSearchParams) => TransactionFilters;
  /** Where the chosen page size is kept for the session. */
  pageSizeStorageKey: string;
}

export interface TransactionListPage {
  /** The filters as the bar shows them: the period among them is the header's while one is chosen. */
  filters: TransactionFilters;
  setFilters: (filters: TransactionFilters) => void;
  /** What "Clear" goes back to. */
  defaultFilters: TransactionFilters;
  /** Whether any filter is set beyond the list's own. */
  filtered: boolean;
  transactions: Transaction[];
  loading: boolean;
  /** The list couldn't be read (the reason has been shown); `retry` asks again. */
  failed: boolean;
  retry: () => void;
  total: number;
  totalPages: number;
  page: number;
  setPage: (page: number) => void;
  pageSize: number;
  setPageSize: (pageSize: number) => void;
  selected: Set<string>;
  toggleSelected: (uuid: string) => void;
  toggleAll: () => void;
  clearSelection: () => void;
  budgetPeriods: BudgetPeriod[];
  budgetItems: BudgetItem[];
  users: User[];
  accounts: Account[];
  currentUserId: number | null;
  /** The open notes on the ledger's transactions (its 200 newest threads), by transaction. */
  openNotes: ReadonlyMap<string, TransactionNoteMark>;
}

const readPageSize = (searchParams: URLSearchParams, storageKey: string): number => {
  const asked = Number(searchParams.get('pageSize') ?? readStored('session', storageKey));
  return (TRANSACTION_PAGE_SIZES as readonly number[]).includes(asked) ? asked : DEFAULT_PAGE_SIZE;
};

/** A filter's value as the address holds it, or null when it is the list's default (and so left out). */
const urlValue = (value: unknown, fallback: unknown): string | null => {
  const empty = (v: unknown) => v === null || v === undefined || v === '';
  if (empty(value) ? empty(fallback) : value === fallback) return null;
  return empty(value) ? '' : String(value);
};

/** The open threads the rows are marked from: as many as the API gives at once. */
const OPEN_THREADS = { status: 'open', limit: 200 } as const;

/**
 * The state of a page that lists the ledger's transactions (Transactions, Tasks): its filters,
 * page and page size, kept in the address so a reload or a shared link opens the same list; the
 * page of transactions they ask for; the selection; and the lists its filters and rows name
 * things from.
 *
 * The period filter is the header's: choosing a period here moves the header's stepper to it,
 * and stepping the header filters the list by the period it lands on. "All periods" leaves the
 * header's period alone and filters by none.
 */
export function useTransactionListPage({
  fixedFilters,
  defaultFilters: ownDefaults,
  initialFilters,
  pageSizeStorageKey,
}: TransactionListPageOptions): TransactionListPage {
  const { user } = useAuth();
  const currentUserId = user?.id ?? null;
  const [searchParams, setSearchParams] = useSearchParams();

  const [defaults] = useState<TransactionFilters>(() => ({ ...NO_FILTERS, ...ownDefaults }));

  // The filters but the period, which is the header's (below).
  const [filters, setOwnFilters] = useState<TransactionFilters>(() => {
    const start: TransactionFilters = { ...defaults, ...initialFilters?.(searchParams), ...parseUrlFilters(searchParams) };
    delete start.budgetPeriodId;
    return start;
  });

  // Reference data
  const { data: budgetPeriods = EMPTY_LIST } = useBudgetPeriodsQuery();
  const { data: budgetItems = EMPTY_LIST } = useBudgetItemsQuery();
  const { data: users = EMPTY_LIST } = useUsersQuery();
  const { data: accounts = EMPTY_LIST } = useAccountsQuery();

  // The period filter. `filterByPeriod` says whether the list is one period's; which one is the
  // header's, but for a period just asked for here (a link's, or one chosen in the filter bar),
  // which is `requestedPeriodId` until the header shows it.
  // The header's stepper and its period, read as useBudgetPeriodSelection reads them, but
  // without naming the period in the address while the list isn't one period's: "All periods"
  // is this page's start, and its address then says nothing of a period.
  usePeriodStepper();
  const { currentPeriod } = useSharedPeriodSelection(budgetPeriods);
  const headerPeriodId = currentPeriod?.id;
  const [requestedPeriodId, setRequestedPeriodId] = useState<number | null>(() => parseUrlFilters(searchParams).budgetPeriodId ?? null);
  const [filterByPeriod, setFilterByPeriod] = useState(requestedPeriodId !== null);
  const [seenHeaderPeriodId, setSeenHeaderPeriodId] = useState(headerPeriodId);
  if (requestedPeriodId !== null && headerPeriodId === requestedPeriodId) setRequestedPeriodId(null);
  if (headerPeriodId !== seenHeaderPeriodId) {
    setSeenHeaderPeriodId(headerPeriodId);
    // The header was stepped to another period: the list follows it.
    if (seenHeaderPeriodId !== undefined && headerPeriodId !== undefined && requestedPeriodId === null) setFilterByPeriod(true);
  }
  const budgetPeriodId = filterByPeriod ? (requestedPeriodId ?? headerPeriodId ?? null) : null;
  const requestedPeriod = requestedPeriodId === null ? undefined : budgetPeriods.find((period) => period.id === requestedPeriodId);
  const requestedPeriodKey = requestedPeriod ? periodKey(requestedPeriod) : null;

  const shownFilters = useMemo<TransactionFilters>(() => ({ ...filters, budgetPeriodId }), [filters, budgetPeriodId]);

  const setFilters = (next: TransactionFilters) => {
    const { budgetPeriodId: nextPeriodId = null, ...rest } = next;
    setOwnFilters(rest);
    if (nextPeriodId === budgetPeriodId) return;
    setFilterByPeriod(nextPeriodId !== null);
    setRequestedPeriodId(nextPeriodId !== null && nextPeriodId !== headerPeriodId ? nextPeriodId : null);
    // Kept for the session, as a period chosen in the header is.
    const chosen = nextPeriodId === null ? undefined : budgetPeriods.find((period) => period.id === nextPeriodId);
    if (chosen) writeStored('session', SELECTED_PERIOD_STORAGE_KEY, periodKey(chosen));
  };

  const [pageSize, setPageSizeState] = useState(() => readPageSize(searchParams, pageSizeStorageKey));

  // The page starts as the URL has it, and goes back to 1 when the filters change.
  const [page, setPage] = useSeededState<number>(
    (current) => (current === undefined ? parseInt(searchParams.get('page') || '1') || 1 : 1),
    [filters, budgetPeriodId, pageSize],
  );

  const setPageSize = (next: number) => {
    setPageSizeState(next);
    writeStored('session', pageSizeStorageKey, String(next));
  };

  // Paginated transactions, keyed on the filters + page.
  const filterParams = useMemo(
    () => buildTransactionFilterParams({ ...shownFilters, ...fixedFilters }, currentUserId),
    [shownFilters, fixedFilters, currentUserId],
  );
  const transactionsQuery = usePaginatedTransactionsQuery(page, pageSize, filterParams);

  // Back to the last page when the list shrinks under the one shown: after deletes, or
  // when the last transactions on the last page are moved out of the filter. An answer still being fetched (the
  // previous page's, kept while the next loads, or a cached one being refreshed) doesn't count.
  usePageInRange(
    page,
    transactionsQuery.data && !transactionsQuery.isFetching ? transactionsQuery.data.pagination.totalPages : undefined,
    setPage,
  );
  const transactions = useMemo(() => transactionsQuery.data?.transactions ?? EMPTY_LIST, [transactionsQuery.data]);

  // Keep the URL in sync with the filters, the page and the page size. The header's `period`
  // stays as it is, but for a period asked for here, which is written until the header shows it.
  useEffect(() => {
    const next = new URLSearchParams();
    (Object.keys({ ...defaults, ...filters }) as (keyof TransactionFilters)[]).forEach((key) => {
      const value = urlValue(filters[key], defaults[key]);
      if (value !== null) next.set(key, value);
    });
    if (budgetPeriodId !== null) next.set('budgetPeriodId', String(budgetPeriodId));
    if (page > 1) next.set('page', String(page));
    if (pageSize !== DEFAULT_PAGE_SIZE) next.set('pageSize', String(pageSize));
    const period = requestedPeriodKey ?? searchParams.get('period');
    if (period) next.set('period', period);
    next.sort();
    const current = new URLSearchParams(searchParams);
    current.sort();
    if (current.toString() !== next.toString()) setSearchParams(next, { replace: true });
  }, [filters, defaults, budgetPeriodId, page, pageSize, requestedPeriodKey, searchParams, setSearchParams]);

  // The selection is of the rows shown: another page, or other filters, starts it over.
  const [selected, setSelected] = useSeededState<Set<string>>(() => new Set(), [filters, budgetPeriodId, page, pageSize]);
  const toggleSelected = (uuid: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(uuid)) next.delete(uuid);
      else next.add(uuid);
      return next;
    });
  };
  const toggleAll = () => {
    setSelected((prev) => (transactions.every((t) => prev.has(t.uuid)) ? new Set() : new Set(transactions.map((t) => t.uuid))));
  };
  const clearSelection = () => setSelected(new Set());

  // The open notes, to mark the rows that have one. A list that can't be read marks none.
  const threadsQuery = useQuery({
    queryKey: annotationKeys.threads(OPEN_THREADS),
    queryFn: () => getAnnotationThreads(OPEN_THREADS),
    meta: { suppressErrorToast: true },
  });
  const openNotes = useMemo(() => {
    const notes = new Map<string, TransactionNoteMark>();
    for (const thread of threadsQuery.data?.threads ?? []) {
      if (thread.subject_type !== annotationSubjectType.enum.transaction || !thread.subject_uuid) continue;
      const mark = notes.get(thread.subject_uuid);
      notes.set(thread.subject_uuid, {
        count: (mark?.count ?? 0) + 1,
        fromAgent: (mark?.fromAgent ?? false) || thread.author_kind === annotationAuthorKind.enum.agent,
      });
    }
    return notes;
  }, [threadsQuery.data]);

  const filtered =
    budgetPeriodId !== null ||
    (Object.keys({ ...defaults, ...filters }) as (keyof TransactionFilters)[]).some((key) => urlValue(filters[key], defaults[key]) !== null);

  return {
    filters: shownFilters,
    setFilters,
    defaultFilters: defaults,
    filtered,
    transactions,
    loading: transactionsQuery.isLoading,
    failed: transactionsQuery.isError,
    retry: () => void transactionsQuery.refetch(),
    total: transactionsQuery.data?.pagination.total ?? 0,
    totalPages: transactionsQuery.data?.pagination.totalPages ?? 0,
    page,
    setPage,
    pageSize,
    setPageSize,
    selected,
    toggleSelected,
    toggleAll,
    clearSelection,
    budgetPeriods,
    budgetItems,
    users,
    accounts,
    currentUserId,
    openNotes,
  };
}
