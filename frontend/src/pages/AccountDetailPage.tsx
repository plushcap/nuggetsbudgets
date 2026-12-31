import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link as RouterLink, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Badge, Box, Button, DropdownMenu, Flex, IconButton, Link, Select, Text } from '@radix-ui/themes';
import { MoreHorizontal } from 'lucide-react';
import { ResponsiveLine } from '@nivo/line';
import toast from 'react-hot-toast';
import {
  ACCOUNT_TYPE_LABELS,
  REVIEW_STATUSES,
  REVIEW_STATUS_LABELS,
  TRANSACTION_TYPE_LABELS,
  assetType,
  budgetItemStatus,
  type AccountType,
} from '@nuggets/shared';
import { logger } from '../utils/logger';
import { syncFailureMessage, syncOutcomeNotice } from '../utils/importSyncMessages';
import { disconnectBankAccount, type Account, type BudgetItem, type BudgetPeriod, type Transaction } from '../services/api';
import {
  accountKeys,
  useAccountBalanceHistoryQuery,
  useAccountBalanceQuery,
  useAccountQuery,
  useAccountTransactionsQuery,
  useBudgetItemsQuery,
  useBudgetPeriodsQuery,
  useSyncAccountMutation,
  useUpdateAccountWithImageMutation,
  useUsersQuery,
} from '../hooks/queries';
import { useChartTheme } from '../hooks/useChartTheme';
import { useConfirmation } from '../hooks/useConfirmation';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { usePageInRange } from '../hooks/usePageInRange';
import { TRANSACTION_PAGE_SIZES, useTransactionPageSize } from '../hooks/useTransactionPageSize';
import { useTransactionListContext } from '../hooks/useTransactionListContext';
import { buildAccountTransactionFilterParams, parseUrlFilters } from '../utils/transactionFilterParams';
import { TRANSACTION_TYPE_OPTIONS } from '../utils/vocabularyOptions';
import { periodChoices, periodOptionLabel } from '../utils/budgetPeriods';
import { toCents, centsToAmount } from '../utils/currency';
import { INVESTMENT_RECONCILIATION_PATH, bankTotalIncludesHoldings } from '../utils/accountBankComparison';
import { formatCalendarDate, formatInstantDate, MONTH_DAY, mediumDate } from '../utils/dateUtils';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { EMPTY_LIST } from '../utils/emptyList';
import ExternalSiteLink from '../components/ExternalSiteLink';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import StatBand, { Stat } from '../components/StatBand';
import DetailLayout from '../components/DetailLayout';
import ChartFigure from '../components/ChartFigure';
import SectionCard from '../components/SectionCard';
import KeyValueList from '../components/KeyValueList';
import LinkCard from '../components/LinkCard';
import StatementInstructionsCard from '../components/accounts/StatementInstructionsCard';
import Notice from '../components/Notice';
import NuggetSpinner from '../components/NuggetSpinner';
import StatusDot from '../components/StatusDot';
import FilterBar, { FilterField, FilterSearch } from '../components/FilterBar';
import CurrencyInput from '../components/CurrencyInput';
import RadixDatePicker from '../components/RadixDatePicker';
import RadixTransactionTable from '../components/RadixTransactionTable';
import SharedPagination from '../components/SharedPagination';
import ConfirmationDialog from '../components/ConfirmationDialog';
import AdjustBalanceModal from '../components/AdjustBalanceModal';
import ConnectBankOffer from '../components/accounts/ConnectBankOffer';
import { BANK_CONNECTION_PATH, CONNECTION_LABEL, CONNECTION_TONE, accountConnectionHealth } from '../components/AccountConnectionPill';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import type { TransactionFilters } from '../components/SharedTransactionFilter';
import { eyebrowText } from '../components/Eyebrow';
import { useHideGlobalSearch } from '../components/shell/pageChrome';
import AccountTabs from '../components/accounts/AccountTabs';
import { holdsInvestments } from '../utils/accountKinds';
import { accountNumberTail } from '../utils/accountNumber';
import { SMALL_TEXT, scaled } from '../components/templateStyles';

const HISTORY_POINTS = 12;
/** The chart's height on a phone, and the least it is anywhere. */
const CHART_HEIGHT = 240;
/**
 * Beside the side column the chart grows with the Account card's rows, so the two columns end
 * on one line and the register starts under both: 41px a row, on the 102px the two cards' own
 * frames differ by.
 */
const chartHeightBeside = (sideRows: number) => scaled(Math.max(CHART_HEIGHT, 102 + 41 * sideRows));
const NO_FILTERS: TransactionFilters = {
  search: '',
  reviewStatus: 'all',
  dateFrom: '',
  dateTo: '',
  transactionType: 'all',
  budgetPeriodId: null,
  budgetItemId: null,
};

/** The address's params the register writes; the others (the tab, what its Documents show) are left as they are. */
const REGISTER_PARAMS = Object.keys({
  search: true,
  reviewStatus: true,
  dateFrom: true,
  dateTo: true,
  transactionType: true,
  budgetPeriodId: true,
  budgetItemId: true,
  uncategorized: true,
  taxType: true,
  activity: true,
  accountId: true,
  assignee: true,
  closedPeriod: true,
  closeOutPeriod: true,
  tasks: true,
  amountMin: true,
  amountMax: true,
  page: true,
} satisfies Record<keyof TransactionFilters | 'page', true>);

/** A filter's value that narrows the list (not empty, not "all"). */
const narrows = (value: unknown) => value !== null && value !== undefined && value !== '' && value !== 'all';

/**
 * A debt's balance in words: what's owed ("$141.65 owed"), or, paid past zero, the credit
 * ("$20.00 credit"). `0 - balance`, not `-balance`: a zero balance stays 0, never -0.
 */
const owedText = (balance: number) => (balance > 0 ? `${ledgerMoney(balance)} credit` : `${ledgerMoney(0 - balance)} owed`);

/** The provider's name as people write it. */
const providerName = (provider: string | null) => (!provider || provider === 'simplefin' ? 'SimpleFin' : provider);

/** An instant as a day and a time ("Nov 14, 6:00 AM"), in the person's zone. */
const dayAndTime = (instant: string | null | undefined) => {
  if (!instant) return '';
  const date = new Date(instant);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

/**
 * PUT /api/accounts/:uuid's body for the account as it is, with `change` applied. The route
 * replaces the fields that have a default, so each is sent as stored; what isn't sent (the
 * institution, the numbers, the notes, the instructions, how statements are downloaded, the picture) stays as it is.
 */
export function accountUpdateBody(account: Account, change: Partial<Pick<Account, 'hide_account' | 'close_account'>>): FormData {
  const next = { ...account, ...change };
  const body = new FormData();
  body.append('name', next.name);
  body.append('type', next.type || 'Asset');
  body.append('account_type', next.account_type);
  body.append('account_group', next.account_group);
  body.append('icon', next.icon || 'CreditCard');
  body.append('is_active', String(!next.close_account));
  body.append('hide_transactions', String(next.hide_transactions));
  body.append('hide_account', String(next.hide_account));
  body.append('exclude_account_balance', String(next.exclude_account_balance));
  body.append('is_envelope_account', String(next.is_envelope_account));
  body.append('require_zero_balance', String(next.require_zero_balance));
  // Always sent: left out, the route would clear it.
  body.append('default_pay_from_account_id', next.default_pay_from_account_id === null ? '' : String(next.default_pay_from_account_id));
  if (next.custom_sort !== null && next.custom_sort !== undefined) body.append('custom_sort', String(next.custom_sort));
  if (next.subtype) body.append('subtype', next.subtype);
  return body;
}

interface RegisterFiltersProps {
  filters: TransactionFilters;
  onChange: (filters: TransactionFilters) => void;
  budgetPeriods: readonly BudgetPeriod[];
  budgetItems: readonly BudgetItem[];
  /** How many transactions the filters leave, once known. */
  count: number | undefined;
}

/**
 * The register's filters, in one bar: search, review, type and the date range in sight; the
 * budget period, the budget item and an amount range behind "More filters". The search waits for
 * a pause in the typing; everything else applies at once.
 */
const RegisterFilters: React.FC<RegisterFiltersProps> = ({ filters, onChange, budgetPeriods, budgetItems, count }) => {
  const id = useId();
  const [search, setSearch] = useState(filters.search ?? '');
  const hasMore = narrows(filters.budgetPeriodId) || narrows(filters.budgetItemId) || filters.amountMin !== undefined || filters.amountMax !== undefined;
  const [showMore, setShowMore] = useState(hasMore);
  // An amount box whose text isn't an amount leaves the filter as it was.
  const [unreadable, setUnreadable] = useState({ amountMin: false, amountMax: false });

  // The search applies once the typing pauses.
  useEffect(() => {
    if (search === (filters.search ?? '')) return undefined;
    const timer = setTimeout(() => onChange({ ...filters, search }), 300);
    return () => clearTimeout(timer);
  }, [search, filters, onChange]);

  const set = <K extends keyof TransactionFilters>(key: K, value: TransactionFilters[K]) => onChange({ ...filters, search, [key]: value });
  const setBound = (key: 'amountMin' | 'amountMax') => (parsed: number | null, bad: boolean) => {
    setUnreadable((was) => (was[key] === bad ? was : { ...was, [key]: bad }));
    if (bad) return;
    const next = { ...filters, search };
    delete next[key];
    onChange(parsed === null ? next : { ...next, [key]: parsed });
  };
  const clear = () => {
    setSearch('');
    setUnreadable({ amountMin: false, amountMax: false });
    onChange(NO_FILTERS);
  };
  const active = Object.values(filters).some(narrows) || search !== '';

  return (
    <FilterBar
      label="Filter transactions"
      actions={
        <>
          {count !== undefined && (
            <Text color="gray" className={SMALL_TEXT}>
              {count.toLocaleString()} {count === 1 ? 'transaction' : 'transactions'}
            </Text>
          )}
          {active && (
            <Button size="2" variant="ghost" color="gray" onClick={clear}>
              Clear filters
            </Button>
          )}
        </>
      }
    >
      <FilterSearch label="Search this account" value={search} onChange={setSearch} />
      <FilterField label="Review" htmlFor={`${id}-review`}>
        <Select.Root size="2" value={filters.reviewStatus ?? 'all'} onValueChange={(value) => set('reviewStatus', value as TransactionFilters['reviewStatus'])}>
          <Select.Trigger id={`${id}-review`} />
          <Select.Content>
            <Select.Item value="all">All</Select.Item>
            {REVIEW_STATUSES.map((status) => (
              <Select.Item key={status} value={status}>
                {REVIEW_STATUS_LABELS[status]}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </FilterField>
      <FilterField label="Type" htmlFor={`${id}-type`}>
        <Select.Root size="2" value={filters.transactionType ?? 'all'} onValueChange={(value) => set('transactionType', value as TransactionFilters['transactionType'])}>
          <Select.Trigger id={`${id}-type`} />
          <Select.Content>
            <Select.Item value="all">All</Select.Item>
            {TRANSACTION_TYPE_OPTIONS.map((type) => (
              <Select.Item key={type} value={type}>
                {TRANSACTION_TYPE_LABELS[type]}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </FilterField>
      <FilterField label="From" htmlFor={`${id}-from`}>
        <RadixDatePicker id={`${id}-from`} aria-label="From" size="2" placeholder="Any day" whileInvalid="keep" value={filters.dateFrom ?? ''} onChange={(day) => set('dateFrom', day)} />
      </FilterField>
      <FilterField label="To" htmlFor={`${id}-to`}>
        <RadixDatePicker id={`${id}-to`} aria-label="To" size="2" placeholder="Any day" whileInvalid="keep" value={filters.dateTo ?? ''} onChange={(day) => set('dateTo', day)} />
      </FilterField>
      <Button size="2" variant="soft" color="gray" aria-expanded={showMore} onClick={() => setShowMore((shown) => !shown)}>
        {showMore ? 'Fewer filters' : 'More filters'}
      </Button>
      {showMore && (
        <>
          {/* A second row: the rest wrap onto it, and the count stays at its right end. */}
          <Box width="100%" height="0" mt="-2" aria-hidden="true" />
          <FilterField label="Budget period" htmlFor={`${id}-period`}>
            <Select.Root
              size="2"
              value={filters.budgetPeriodId?.toString() ?? 'all'}
              onValueChange={(value) => set('budgetPeriodId', value === 'all' ? null : parseInt(value, 10))}
            >
              <Select.Trigger id={`${id}-period`} />
              <Select.Content>
                <Select.Item value="all">All</Select.Item>
                {periodChoices(budgetPeriods, filters.budgetPeriodId).map((period) => (
                  <Select.Item key={period.id} value={period.id.toString()}>
                    {periodOptionLabel(period)}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
          <FilterField label="Budget item" htmlFor={`${id}-item`}>
            <Select.Root
              size="2"
              value={filters.budgetItemId?.toString() ?? 'all'}
              onValueChange={(value) => set('budgetItemId', value === 'all' ? null : parseInt(value, 10))}
            >
              <Select.Trigger id={`${id}-item`} />
              <Select.Content>
                <Select.Item value="all">All</Select.Item>
                {budgetItems.map((item) => (
                  <Select.Item key={item.id} value={item.id.toString()}>
                    {item.name}
                    {item.status === budgetItemStatus.enum.archived ? ' (archived)' : ''}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
          {(
            [
              ['amountMin', 'Amount from', 'Minimum amount'],
              ['amountMax', 'to', 'Maximum amount'],
            ] as const
          ).map(([key, label, name]) => (
            <FilterField key={key} label={label} htmlFor={`${id}-${key}`}>
              <Box width="120px">
                <CurrencyInput
                  id={`${id}-${key}`}
                  aria-label={name}
                  size="2"
                  placeholder="Any"
                  allowNegative
                  // NaN while it can't be read: the text stays in sight, and Clear filters empties it.
                  value={unreadable[key] ? Number.NaN : (filters[key] ?? null)}
                  onChange={setBound(key)}
                />
              </Box>
            </FilterField>
          ))}
        </>
      )}
    </FilterBar>
  );
};

/** One account's page: keyed by it, so an account opened from another's starts with its own filters, page and selection. */
const AccountDetailPage: React.FC = () => {
  const { uuid } = useParams<{ uuid: string }>();
  return <AccountDetail key={uuid} uuid={uuid} />;
};

const AccountDetail: React.FC<{ uuid: string | undefined }> = ({ uuid }) => {
  // The register has its own search box.
  useHideGlobalSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const chart = useChartTheme();
  const narrow = useMediaQuery('(max-width: 519px)');
  const { confirmAsync, dialogProps } = useConfirmation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [currentPage, setCurrentPage] = useState(parseInt(searchParams.get('page') || '1'));

  // The filters start from the address, and the address follows them (below).
  const [filters, setFilters] = useState<TransactionFilters>(() => {
    const urlFilters = parseUrlFilters(searchParams);
    return {
      search: urlFilters.search || '',
      reviewStatus: urlFilters.reviewStatus || 'all',
      dateFrom: urlFilters.dateFrom || '',
      dateTo: urlFilters.dateTo || '',
      transactionType: urlFilters.transactionType || 'all',
      budgetPeriodId: urlFilters.budgetPeriodId || null,
      budgetItemId: urlFilters.budgetItemId || null,
      // An amount bound only when the URL has one (a 0 reads as none).
      ...(urlFilters.amountMin ? { amountMin: urlFilters.amountMin } : {}),
      ...(urlFilters.amountMax ? { amountMax: urlFilters.amountMax } : {}),
    };
  });

  const [adjustBalanceOpen, setAdjustBalanceOpen] = useState(false);
  // Arriving from Add account (it navigates here with `created`): the next step is offered,
  // until it is taken or put off. The mark is the history entry's, so Back and a reload keep it.
  const location = useLocation();
  const justCreated = (location.state as { created?: unknown } | null)?.created === true;
  const dismissCreated = () => navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });

  // The rows ticked for the table's bulk actions. A new page or filter starts with none.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const clearSelection = useCallback(() => setSelected((was) => (was.size === 0 ? was : new Set())), []);

  // The account, its balance and the lists its pickers and table read.
  const accountQuery = useAccountQuery(uuid);
  const account = accountQuery.data ?? null;
  const { data: balanceData } = useAccountBalanceQuery(uuid);
  // null = unavailable: "Unavailable", never $0.
  const balanceUnavailable = balanceData?.balance.balance_unavailable === true;
  const eventBasedBalance = balanceData?.balance.calculated_balance ?? null;
  const historyQuery = useAccountBalanceHistoryQuery(uuid, HISTORY_POINTS, { meta: { suppressErrorToast: true } });
  const { data: budgetPeriods = EMPTY_LIST } = useBudgetPeriodsQuery();
  const { data: budgetItems = EMPTY_LIST } = useBudgetItemsQuery();
  const { data: users = EMPTY_LIST } = useUsersQuery();

  // The rows per page: this browser's choice for every transaction table.
  const [pageSize, setPageSize] = useTransactionPageSize();
  const transactionParams = useMemo(
    () => ({ page: currentPage, limit: pageSize, ...buildAccountTransactionFilterParams(filters) }),
    [currentPage, pageSize, filters],
  );
  const transactionsQuery = useAccountTransactionsQuery(uuid, transactionParams);
  // A transaction opened from the register steps to its neighbours in it: the register's rows
  // and order are the ledger list's for one account. Its search isn't (it reads the payee
  // alone), so a searched register records no list, and its transactions show no arrows. Back
  // returns to the page that holds the one stepped to (the address's `page`).
  useTransactionListContext(
    useMemo(
      () => (uuid && !filters.search ? { account_uuid: uuid, ...buildAccountTransactionFilterParams(filters) } : null),
      [uuid, filters],
    ),
    { pageSize },
  );

  // Back to the last page when the list shrinks under the one shown: after deletes, or
  // when the last transactions on the last page are moved or deleted. An answer still being fetched (the
  // previous page's, kept while the next loads, or a cached one being refreshed) doesn't count.
  usePageInRange(
    currentPage,
    transactionsQuery.data && !transactionsQuery.isFetching ? transactionsQuery.data.pagination.totalPages : undefined,
    setCurrentPage,
  );
  const transactions = useMemo(() => transactionsQuery.data?.transactions ?? [], [transactionsQuery.data]);
  const loading = transactionsQuery.isLoading;
  const totalTransactions = transactionsQuery.data?.pagination.total;
  const totalPages = transactionsQuery.data?.pagination.totalPages ?? 0;

  const syncMutation = useSyncAccountMutation();
  const updateMutation = useUpdateAccountWithImageMutation();
  const [disconnecting, setDisconnecting] = useState(false);

  const handleFiltersChange = useCallback(
    (newFilters: TransactionFilters) => {
      setFilters(newFilters);
      setCurrentPage(1);
      clearSelection();
    },
    [clearSelection],
  );
  const handlePageChange = (page: number) => {
    setCurrentPage(page);
    clearSelection();
  };
  const toggleSelected = (transactionUuid: string) =>
    setSelected((was) => {
      const next = new Set(was);
      if (!next.delete(transactionUuid)) next.add(transactionUuid);
      return next;
    });
  // The heading's box: every row of the page shown, or none when they all are already.
  const toggleAll = () =>
    setSelected((was) => (transactions.length > 0 && transactions.every((each) => was.has(each.uuid)) ? new Set() : new Set(transactions.map((each) => each.uuid))));

  // Keep the URL in sync with filters + current page.
  useEffect(() => {
    const shown: Record<string, unknown> = { ...filters, page: currentPage > 1 ? currentPage : null };
    const params = new URLSearchParams(searchParams);
    for (const key of REGISTER_PARAMS) {
      if (narrows(shown[key])) params.set(key, String(shown[key]));
      else params.delete(key);
    }
    if (searchParams.toString() !== params.toString()) {
      // The entry keeps its state (the mark Add account leaves) as its address follows the filters.
      setSearchParams(params, { replace: true, state: location.state });
    }
  }, [filters, currentPage, searchParams, setSearchParams, location.state]);

  // Open a transaction for editing, coming back to this page as it is.
  const handleTransactionClick = (transaction: Transaction) => {
    const returnTo = encodeURIComponent(window.location.pathname + window.location.search);
    navigate(`/transactions/${transaction.uuid}?edit=true&returnTo=${returnTo}`);
  };

  // The balance at each month's end, oldest first; the last point is today's.
  const history = useMemo(() => [...(historyQuery.data ?? [])].reverse(), [historyQuery.data]);
  // A debt is charted as what's owed, above zero, so paying it down brings the line down: its
  // balance, below zero, would climb as the debt shrank. Every other account charts its balance.
  const liability = account?.type === assetType.enum.Liability;
  const charted = useMemo(
    () => history.map((point) => ({ day: point.balance_date, value: liability ? 0 - point.balance : point.balance })),
    [history, liability],
  );
  // A charted value in words: what's owed (or the credit) on a debt, else the balance.
  const chartedText = (value: number) => (liability ? owedText(0 - value) : ledgerMoney(value));
  const historyChart = useMemo(() => {
    const values = charted.map((point) => point.value);
    if (values.length === 0) return null;
    const low = Math.min(...values);
    const high = Math.max(...values);
    // Room under the line, without crossing zero for a value that never does.
    const pad = (high - low || Math.abs(high) || 1) * 0.15;
    const floor = low >= 0 ? Math.max(0, low - pad) : low - pad;
    const first = charted[0];
    const last = charted[charted.length - 1];
    return { floor, ceiling: high + pad, first, last };
  }, [charted]);

  if (accountQuery.isError && errorStatus(accountQuery.error) !== 404) {
    return (
      <PageContainer>
        <LoadError
          title="This account didn't load"
          message="Its details didn't arrive. Try again, or go back to Accounts."
          error={accountQuery.error}
          onRetry={() => void accountQuery.refetch()}
          retrying={accountQuery.isFetching}
        />
      </PageContainer>
    );
  }

  if (accountQuery.isError) {
    return (
      <PageContainer>
        <PageHeader eyebrow="Ledger · Account" title="Account not found" backPath="/accounts" backLabel="Back to accounts" />
        <EmptyState
          title="Account not found"
          description="It may have been deleted, or it belongs to another ledger."
          action={
            <Button asChild variant="soft" color="gray">
              <RouterLink to="/accounts">Back to accounts</RouterLink>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  if (!account) {
    return (
      <PageContainer>
        <PageLoader label="Loading account details…" />
      </PageContainer>
    );
  }

  const handleSyncAccount = async () => {
    try {
      // Sync invalidates account + transaction caches, refreshing this page.
      const result = await syncMutation.mutateAsync([account.uuid]);

      // A partial sync says what wasn't saved, rather than "completed successfully".
      const notice = syncOutcomeNotice(result, 'Account sync completed successfully');
      if (notice.tone === 'success') toast.success(notice.text);
      else if (notice.tone === 'warning') toast(notice.text, { duration: 8000 });
      else toast.error(notice.text);
    } catch (error) {
      logger.error({ err: error, accountUuid: uuid }, 'Failed to sync account');
      // e.g. 409: a sync of this Ledger is already running.
      const message = syncFailureMessage(error, 'Failed to sync account');
      if (message) toast.error(message);
    }
  };

  /** Hide or show, close or reopen: the account as it is, with that one flag changed. */
  const changeFlag = async (change: Partial<Pick<Account, 'hide_account' | 'close_account'>>, done: string) => {
    try {
      await updateMutation.mutateAsync({ uuid: account.uuid, formData: accountUpdateBody(account, change) });
      toast.success(done);
    } catch (error) {
      logger.error({ err: error, accountUuid: account.uuid }, 'Failed to update account');
      toast.error(apiErrorMessage(error, "The account wasn't changed."));
    }
  };

  const toggleHidden = async () => {
    if (account.hide_account) return changeFlag({ hide_account: false }, 'Account shown again');
    const confirmed = await confirmAsync({
      title: `Hide ${account.name}?`,
      message: 'A hidden account leaves the Accounts page and the account pickers, and no longer counts toward net worth. Its transactions stay.',
      details: ['Show it again from this page’s menu, or from Edit account.'],
      confirmText: 'Hide account',
      variant: 'warning',
    });
    if (confirmed) await changeFlag({ hide_account: true }, 'Account hidden');
  };

  const toggleClosed = async () => {
    if (account.close_account) return changeFlag({ close_account: false }, 'Account reopened');
    const confirmed = await confirmAsync({
      title: `Close ${account.name}?`,
      message: 'A closed account leaves the Accounts page and the account pickers. Its transactions stay, and its balance still counts toward net worth.',
      details: ['To reopen it, choose “Show hidden and closed” on the Accounts page and open it from there.'],
      confirmText: 'Close account',
      variant: 'warning',
    });
    if (confirmed) await changeFlag({ close_account: true }, 'Account closed');
  };

  const disconnect = async () => {
    const confirmed = await confirmAsync({
      title: `Disconnect ${account.name} from the bank?`,
      message: 'Syncing stops for this account. Its transactions and its balance stay as they are.',
      details: ['An organization admin can connect it again from Edit account.'],
      confirmText: 'Disconnect',
      variant: 'danger',
    });
    if (!confirmed) return;
    setDisconnecting(true);
    try {
      await disconnectBankAccount(account.uuid);
      void queryClient.invalidateQueries({ queryKey: accountKeys.all });
      toast.success('Bank account disconnected');
    } catch (error) {
      logger.error({ err: error, accountUuid: account.uuid }, 'Failed to disconnect bank account');
      toast.error(apiErrorMessage(error, 'Failed to disconnect bank account'));
    } finally {
      setDisconnecting(false);
    }
  };

  const nuggetsBalance: number | null = balanceUnavailable ? null : (eventBasedBalance ?? account.calculated_balance ?? null);
  // The bank's own figure, which a sync writes; none until one has.
  const bankBalance = account.import_balance_date ? account.import_balance : null;
  const bankDay = formatInstantDate(account.import_balance_date, undefined, MONTH_DAY);
  // A broker's total is securities plus cash, and the balance here the account's cash alone: their
  // difference is the holdings' value, which the investments' reconciliation accounts for.
  const withHoldings = bankTotalIncludesHoldings(account);
  // The bank's balance minus Nuggets', in whole cents: above zero, Nuggets is below the bank.
  const differenceCents = bankBalance === null || nuggetsBalance === null || withHoldings ? null : toCents(bankBalance) - toCents(nuggetsBalance);
  const gap = differenceCents === null ? null : centsToAmount(Math.abs(differenceCents));
  // How the two differ, in words. A debt's balances are below zero, so "below" would read
  // backwards: there the bank shows more owed, or less.
  const owed = account.type === assetType.enum.Liability && (nuggetsBalance ?? 0) <= 0 && (bankBalance ?? 0) <= 0;
  const differs =
    differenceCents === null || differenceCents === 0
      ? null
      : owed
        ? differenceCents < 0
          ? { note: 'The bank shows more owed', text: `Nuggets shows ${ledgerMoney(gap)} less owed than the bank’s balance of ${bankDay}.` }
          : { note: 'The bank shows less owed', text: `Nuggets shows ${ledgerMoney(gap)} more owed than the bank’s balance of ${bankDay}.` }
        : differenceCents > 0
          ? { note: 'Nuggets is below the bank', text: `Nuggets is ${ledgerMoney(gap)} below the bank’s balance of ${bankDay}.` }
          : { note: 'Nuggets is above the bank', text: `Nuggets is ${ledgerMoney(gap)} above the bank’s balance of ${bankDay}.` };

  const connected = !!account.import_account_id;
  const health = accountConnectionHealth(account);
  const investments = holdsInvestments(account);
  const typeLabel = ACCOUNT_TYPE_LABELS[account.account_type as AccountType] ?? account.account_type.replace(/_/g, ' ');
  const lastSync = dayAndTime(account.import_last_sync);
  const numberTail = accountNumberTail(account.account_number);
  const subtitle = eyebrowText(
    typeLabel,
    numberTail,
    connected ? `connected via ${providerName(account.import_provider)}` : 'not connected to a bank',
    connected && lastSync && `last synced ${lastSync}`,
  );
  const assignee = users.find((user) => user.id === account.import_default_assigned_to);
  const assigneeName = assignee ? [assignee.first_name, assignee.last_name].filter(Boolean).join(' ') : '';
  const busy = updateMutation.isPending || disconnecting;
  const filtersNarrow = Object.values(filters).some(narrows);

  const accountFacts = [
    { label: 'Institution', value: account.institution_name || '—' },
    { label: 'Type', value: typeLabel },
    ...(numberTail ? [{ label: 'Number', value: numberTail }] : []),
    { label: 'Opened in Nuggets', value: formatInstantDate(account.created_at, 'en-US', { month: 'short', year: 'numeric' }) || '—' },
    ...(health
      ? [
          {
            label: 'Connection',
            value: (
              <StatusDot tone={CONNECTION_TONE[health.status]} weight="regular">
                {CONNECTION_LABEL[health.status]}
              </StatusDot>
            ),
          },
        ]
      : []),
    ...(connected ? [{ label: 'Default assignee', value: assigneeName || '—' }] : []),
  ];
  // A phone stacks the columns: the chart keeps its least height there.
  const chartHeight = { initial: `${CHART_HEIGHT}px`, md: chartHeightBeside(accountFacts.length) };

  const monthName = (day: string) => formatCalendarDate(day, 'en-US', { month: 'short' });
  const historySummary = historyChart?.first && historyChart.last
    ? `${chartedText(historyChart.last.value)} today, from ${chartedText(historyChart.first.value)} at the end of ${formatCalendarDate(historyChart.first.day, 'en-US', { month: 'long', year: 'numeric' })}.`
    : 'No balance history yet.';
  // What the chart shows, and its colours: what's owed on a debt, in a calm colour of its own;
  // the balance elsewhere, in the accent with the theme's gold wash under it.
  const chartTitle = `${liability ? 'Owed' : 'Balance'}, last ${HISTORY_POINTS} months`;
  const lineColor = liability ? chart.owed : chart.accent;
  const washColor = liability ? chart.owed : 'var(--accent-9)';

  const bankBand = (
    <StatBand label={`${account.name} against the bank`}>
      <Stat
        lead
        label="In Nuggets"
        value={nuggetsBalance === null ? 'Unavailable' : <Money amount={nuggetsBalance} />}
        note={nuggetsBalance === null ? 'The balance couldn’t be worked out' : 'Sum of recorded transactions'}
        {...(nuggetsBalance === null ? { tone: 'gray' as const } : {})}
      />
      <Stat
        label="At the bank"
        labelTone="gold"
        tone="gold"
        value={<Money amount={bankBalance} />}
        note={
          bankBalance === null ? (
            connected ? 'No balance from the bank yet' : 'Not connected to a bank'
          ) : account.import_available_balance === null ? (
            bankDay
          ) : (
            <>
              {bankDay} · available <Money amount={account.import_available_balance} />
            </>
          )
        }
      />
      <Stat
        label="Difference"
        tone={differenceCents === null ? 'gray' : differenceCents === 0 ? 'green' : 'red'}
        value={<Money amount={gap} />}
        note={
          withHoldings && bankBalance !== null
            ? 'Not compared: the broker’s total includes holdings'
            : differenceCents === null
              ? 'Nothing to compare with'
              : differs
                ? differs.note
                : 'The balances match'
        }
      />
    </StatBand>
  );

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Ledger · Account"
        title={account.institution_name ? `${account.institution_name} · ${account.name}` : account.name}
        subtitle={subtitle}
        backPath="/accounts"
        backLabel="Back to accounts"
        {...(account.close_account || account.hide_account
          ? {
              badge: (
                <Flex gap="2">
                  {account.close_account && <Badge color="gray">Closed</Badge>}
                  {account.hide_account && <Badge color="gray">Hidden</Badge>}
                </Flex>
              ),
            }
          : {})}
        actions={
          <>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                <IconButton size="3" variant="soft" color="gray" aria-label="More account actions" disabled={busy}>
                  <MoreHorizontal size={18} aria-hidden="true" />
                </IconButton>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end" sideOffset={6}>
                <DropdownMenu.Item onSelect={() => navigate(`/accounts/edit/${account.uuid}`)}>Edit account</DropdownMenu.Item>
                {!account.statements_url && (
                  <DropdownMenu.Item onSelect={() => navigate(`/accounts/edit/${account.uuid}`)}>Add a statements link</DropdownMenu.Item>
                )}
                {connected && (
                  <DropdownMenu.Item onSelect={() => void handleSyncAccount()} disabled={syncMutation.isPending}>
                    {syncMutation.isPending ? 'Syncing…' : 'Sync transactions'}
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Separator />
                <DropdownMenu.Item onSelect={() => void toggleHidden()}>{account.hide_account ? 'Show account' : 'Hide account'}</DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => void toggleClosed()}>{account.close_account ? 'Reopen account' : 'Close account'}</DropdownMenu.Item>
                {connected && (
                  <>
                    <DropdownMenu.Separator />
                    <DropdownMenu.Item color="red" onSelect={() => void disconnect()}>
                      Disconnect from bank
                    </DropdownMenu.Item>
                  </>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
            <ExternalSiteLink url={account.statements_url} label="Statements" describedAs={`${account.name}: statements`} />
            <Button size="3" variant="soft" color="gray" onClick={() => setAdjustBalanceOpen(true)}>
              Adjust balance
            </Button>
            <Button size="3" asChild>
              <RouterLink to={`/accounts/${account.uuid}/add-transaction`}>Add transaction</RouterLink>
            </Button>
          </>
        }
      />
      <PageStack>
        {/* The account's figures, then its tabs: this view is Transactions. */}
        <AccountTabs account={account} investments={investments} band={bankBand}>
        {justCreated && <ConnectBankOffer account={account} onDismiss={dismissCreated} />}

        {withHoldings && bankBalance !== null && (
          <Notice title="The broker’s balance includes holdings">
            The broker reports securities and cash together; the balance in Nuggets is this account’s cash. The two aren’t compared here.{' '}
            <Link asChild underline="always">
              <RouterLink to={INVESTMENT_RECONCILIATION_PATH}>Reconciliation compares the broker’s total with holdings plus cash.</RouterLink>
            </Link>
          </Notice>
        )}

        {differs && (
          <Notice tone="warn" title="Balances don’t match">
            {differs.text} A transaction the bank has and Nuggets doesn’t, or one still pending, is the usual reason. If the gap stays, Adjust
            balance records it as one transaction.
          </Notice>
        )}
        {health && health.status !== 'connected' && (
          <Notice tone={health.status === 'disconnected' ? 'danger' : 'warn'} title={`Bank connection: ${CONNECTION_LABEL[health.status].toLowerCase()}`}>
            {health.reason}.{' '}
            {health.needsReconnect && (
              <Link asChild underline="always">
                <RouterLink to={BANK_CONNECTION_PATH}>Reconnect it on the Bank connection page.</RouterLink>
              </Link>
            )}
          </Notice>
        )}

        <DetailLayout
          side={
            <>
              <KeyValueList title="Account" items={accountFacts} />
              {account.statement_instructions && <StatementInstructionsCard text={account.statement_instructions} />}
              <LinkCard to={`/accounts/edit/${account.uuid}`} title="Edit account" description="Name, type, connection, AI instructions" />
            </>
          }
        >
          <SectionCard
            label={chartTitle}
            flush
            padded
            aside={
              <Text color="gray" className={SMALL_TEXT}>
                {liability ? 'Owed in Nuggets at month end' : 'Nuggets balance at month end'}
              </Text>
            }
          >
            {historyQuery.isLoading ? (
              <Flex align="center" justify="center" height={chartHeight}>
                <NuggetSpinner size={40} />
              </Flex>
            ) : historyQuery.isError || !historyChart ? (
              <Flex align="center" justify="center" height={chartHeight}>
                <Text size="2" color="gray">
                  {historyQuery.isError ? 'The balance history didn’t load.' : 'No balance history yet.'}
                </Text>
              </Flex>
            ) : (
              <ChartFigure
                title={chartTitle}
                summary={historySummary}
                columns={['Day', liability ? 'Owed' : 'Balance']}
                // A debt's figures are words ("$141.65 owed"), still set as figures.
                numericColumns={[1]}
                rows={history.map((point) => [
                  mediumDate(point.balance_date),
                  liability ? owedText(point.balance) : <Money key="balance" amount={point.balance} tone="negative" />,
                ])}
              >
                <Box height={chartHeight}>
                  <ResponsiveLine
                    data={[{ id: 'balance', data: charted.map((point) => ({ x: point.day, y: point.value })) }]}
                    margin={{ top: 8, right: 12, bottom: 28, left: 56 }}
                    xScale={{ type: 'point' }}
                    yScale={{ type: 'linear', min: historyChart.floor, max: historyChart.ceiling }}
                    axisTop={null}
                    axisRight={null}
                    axisBottom={{
                      tickSize: 0,
                      tickPadding: 8,
                      // Every month has room on a desktop; a phone names every other one, ending with today's.
                      tickValues: history.filter((_, at) => !narrow || (history.length - 1 - at) % 2 === 0).map((point) => point.balance_date),
                      format: (day) => monthName(String(day)),
                    }}
                    axisLeft={{ tickSize: 0, tickPadding: 8, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
                    enableGridX={false}
                    gridYValues={4}
                    colors={[lineColor]}
                    lineWidth={2.5}
                    enablePoints={false}
                    enableArea
                    areaBaselineValue={historyChart.floor}
                    areaOpacity={1}
                    // The design's wash under the line: the line's colour (the theme's gold, under a
                    // balance), thinned.
                    defs={[
                      {
                        id: 'balance-wash',
                        type: 'linearGradient',
                        colors: [
                          { offset: 0, color: washColor, opacity: 0.28 },
                          { offset: 100, color: washColor, opacity: 0.12 },
                        ],
                      },
                    ]}
                    fill={[{ match: '*', id: 'balance-wash' }]}
                    useMesh
                    theme={chart.nivo}
                    tooltip={({ point }) => (
                      <Box px="3" py="2" className="whitespace-nowrap rounded-[var(--radius-3)] bg-[var(--color-panel-solid)] border border-[var(--gray-6)] text-[var(--gray-12)]">
                        <Text as="div" size="1" weight="bold">
                          {mediumDate(String(point.data.x))}
                        </Text>
                        <Text as="div" size="1">
                          {chartedText(Number(point.data.y))}
                        </Text>
                      </Box>
                    )}
                  />
                </Box>
              </ChartFigure>
            )}
          </SectionCard>
        </DetailLayout>

        {/* Under both columns: the register has more columns than the main one holds. */}
        <RegisterFilters filters={filters} onChange={handleFiltersChange} budgetPeriods={budgetPeriods} budgetItems={budgetItems} count={totalTransactions} />

        <RadixTransactionTable
          transactions={transactions}
          loading={loading}
          onTransactionClick={handleTransactionClick}
          budgetPeriods={budgetPeriods}
          users={users}
          budgetItems={budgetItems}
          showCheckboxes={true}
          selectedTransactions={selected}
          onTransactionSelect={toggleSelected}
          onSelectAll={toggleAll}
          onClearSelection={clearSelection}
          showBalance={true}
          accountBalance={nuggetsBalance ?? undefined}
          label={`${account.name} transactions`}
          emptyState={
            <EmptyState
              bare
              level="none"
              title={filtersNarrow ? 'No transactions match these filters' : 'No transactions yet'}
              description={filtersNarrow ? 'Change or clear the filters to see more.' : 'Add one, or sync the account with its bank.'}
            />
          }
          footer={
            !loading && transactions.length > 0 ? (
              <SharedPagination
                variant="footer"
                currentPage={currentPage}
                totalPages={totalPages}
                totalItems={totalTransactions ?? 0}
                itemsPerPage={pageSize}
                onPageChange={handlePageChange}
                itemLabel="transactions"
                pageSizeOptions={TRANSACTION_PAGE_SIZES}
                onItemsPerPageChange={setPageSize}
              />
            ) : undefined
          }
        />
        </AccountTabs>
      </PageStack>

      <AdjustBalanceModal
        open={adjustBalanceOpen}
        onOpenChange={setAdjustBalanceOpen}
        accountUuid={account.uuid}
        accountName={account.name}
        currentBalance={nuggetsBalance}
        bankBalance={bankBalance}
        bankBalanceDate={account.import_balance_date}
        bankBalanceComparable={!withHoldings}
      />
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default AccountDetailPage;
