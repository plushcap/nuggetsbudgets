import React, { useMemo, useState } from 'react';
import { useTransactionListContext } from '../hooks/useTransactionListContext';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Box, Button, DropdownMenu, IconButton, Link as TextLink, Table, Text } from '@radix-ui/themes';
import { MoreHorizontal } from 'lucide-react';
import { ResponsiveBar } from '@nivo/bar';
import { toast } from 'react-hot-toast';
import { transactionReviewStatus } from '@nuggets/shared';
import { mergeMerchants, getTransactionsWithFilters, type BudgetItem, type Merchant, type MerchantSpending, type Transaction } from '../services/api';
import {
  useMerchantQuery,
  useMerchantsQuery,
  useMerchantSpendingQuery,
  usePaginatedTransactionsQuery,
  useBudgetItemsQuery,
  useBulkUpdateTransactionsMutation,
  useDeleteMerchantMutation,
  invalidateTransactionData,
} from '../hooks/queries';
import { useChartTheme } from '../hooks/useChartTheme';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useSeededState } from '../hooks/useSeededState';
import { usePageInRange } from '../hooks/usePageInRange';
import { SMALLEST_TRANSACTION_PAGE_SIZE, TRANSACTION_PAGE_SIZES, useTransactionPageSize } from '../hooks/useTransactionPageSize';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import StatBand, { Stat } from '../components/StatBand';
import DetailLayout from '../components/DetailLayout';
import SectionCard from '../components/SectionCard';
import ChartFigure from '../components/ChartFigure';
import AllocationBar from '../components/AllocationBar';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import LinkCard from '../components/LinkCard';
import Notice from '../components/Notice';
import StatusDot from '../components/StatusDot';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import {
  CELL,
  ChartTooltip,
  FIRST_CELL,
  LAST_CELL,
  PHONE_ONLY,
  TransactionRowButtons,
  WIDE_ONLY,
  useTransactionRowActions,
} from '../components/entityDetail/transactionRowActions';
import { shortDate } from '../components/transactions/transactionRows';
import { percentOf } from '../components/entityDetail/budgetItemActivity';
import AssignBudgetItemDialog from '../components/merchants/AssignBudgetItemDialog';
import DeleteMerchantDialog from '../components/merchants/DeleteMerchantDialog';
import MergeDuplicatesDialog, { type DuplicateCandidate } from '../components/merchants/MergeDuplicatesDialog';
import MergeMerchantDialog from '../components/merchants/MergeMerchantDialog';
import { merchantPaths } from '../components/merchants/merchantFields';
import TagRulesCard from '../components/tagRules/TagRulesCard';
import { tagRulePaths } from '../components/tagRules/tagRulePaths';
import { logger } from '../utils/logger';
import { EMPTY_LIST } from '../utils/emptyList';
import { websiteHref } from '../utils/safeUrls';
import { centsOf, centsToAmount } from '../utils/currency';
import { formatCalendarMonth, formatInstantDate } from '../utils/dateUtils';
import { apiErrorMessage, errorMessage, errorStatus } from '../utils/errors';
import { assignToAllTargets } from '../components/merchants/assignToAll';

interface MonthlyTotal {
  /** The month's 'YYYY-MM' key. */
  key: string;
  month: string;
  total: number;
  [key: string]: string | number; // Index signature for Nivo
}

interface BudgetItemTotal {
  name: string;
  value: number;
}

/**
 * Which way the merchant's money runs: `out` for somewhere the household spends (the net of its
 * pre-signed amounts over the 24 months is below zero, or nothing), `in` for one that pays it.
 */
export type MerchantFlow = 'out' | 'in';

export const merchantFlow = (spending: MerchantSpending | undefined): MerchantFlow =>
  (spending?.monthly ?? []).reduce((sum, month) => sum + centsOf(month.net), 0) > 0 ? 'in' : 'out';

/**
 * A net of pre-signed amounts as the page shows it: what was spent (or, for a merchant that
 * pays the household, received) as a positive amount. A refund takes from spending and a
 * transfer's two sides cancel; the sum of the sizes counted the first as more and the second twice.
 */
const flowAmount = (net: number, flow: MerchantFlow): number => centsToAmount(flow === 'out' ? -centsOf(net) : centsOf(net));

/** The page's words for each way. */
const FLOW_WORDS = {
  out: { band: 'Spending at this merchant', total: 'Past 24 months', month: 'This month', share: 'of spending', monthly: 'Monthly spending', byItem: 'Spending by budget item', column: 'Spent', none: 'No spending' },
  in: { band: 'Income from this merchant', total: 'Received, past 24 months', month: 'Received this month', share: 'of income', monthly: 'Monthly income', byItem: 'Income by budget item', column: 'Received', none: 'No income' },
} as const;

/** The summary's months, oldest first, labelled for the axis: each month's net, as spent or received. */
export function monthlyTotals(spending: MerchantSpending | undefined, flow: MerchantFlow = merchantFlow(spending)): MonthlyTotal[] {
  if (!spending) return [];
  return spending.monthly.map((m) => ({
    key: m.month,
    month: formatCalendarMonth(m.month, 'en-US', { month: 'short', year: 'numeric' }),
    total: flowAmount(m.net, flow),
  }));
}

/** The budget items the merchant's money went under (or came in under), by their net, largest first. */
export function budgetItemTotals(
  spending: MerchantSpending | undefined,
  budgetItems: readonly BudgetItem[],
  flow: MerchantFlow = merchantFlow(spending),
): BudgetItemTotal[] {
  // Names from the live budget items when they're loaded (a rename refreshes them), else the summary's.
  const nameOf = (uuid: string, fallback: string | null) =>
    budgetItems.find((b) => b.uuid === uuid)?.name || fallback || 'Unknown budget item';
  return (spending?.by_budget_item ?? [])
    .map((b) => ({ name: b.budget_item_uuid ? nameOf(b.budget_item_uuid, b.budget_item_name) : 'No budget item', value: flowAmount(b.net, flow) }))
    // One whose net runs the other way (refunds alone) is no share of the spending.
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value);
}

/** The budget items the proportion bar names; the rest are one "Other" share. */
const ITEM_SHARES = 5;

/** The bar's shares: the largest budget items by name, and the rest together. */
function itemShares(items: readonly BudgetItemTotal[]): { label: string; amount: number }[] {
  const named = items.slice(0, ITEM_SHARES).map((item) => ({ label: item.name, amount: item.value }));
  const rest = items.slice(ITEM_SHARES);
  if (rest.length === 0) return named;
  const restCents = rest.reduce((sum, item) => sum + centsOf(item.value), 0);
  return [...named, { label: `${rest.length} other budget ${rest.length === 1 ? 'item' : 'items'}`, amount: centsToAmount(restCents) }];
}

/**
 * The household's month today ('YYYY-MM'), from the summary: it counts from 24 months before
 * the household's today, so its first day's month two years on is this month.
 */
const currentMonthKey = (since: string): string => `${Number(since.slice(0, 4)) + 2}${since.slice(4, 7)}`;

/** A website as the header shows it: its host, without the scheme or a leading www. */
function websiteName(website: string): string {
  return website.replace(/^[a-z]+:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
}

/**
 * A month's label under its bar ("Jun 2026"), cut to the room the bars leave: "Jun ’26" for a
 * few bars, "Jun" for a year of them, "J" for two years. The tooltip and the data table name
 * the month in full.
 */
function monthTick(label: string, bars: number, narrow = false): string {
  const [month = '', year = ''] = label.split(' ');
  // A phone has about half the room: it shortens the labels at half as many bars.
  const crowding = narrow ? bars * 2 : bars;
  if (crowding > 12) return month.slice(0, 1);
  return crowding > 6 ? month : `${month} ’${year.slice(2)}`;
}

/** Where the monthly chart is too narrow for a year on each label. */
const NARROW_CHART = '(max-width: 519px)';

/** "1 transaction", "24 transactions". */
const plural = (count: number, one: string, many: string): string => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** The last day of a month ('YYYY-MM'), as 'YYYY-MM-DD': counted, never parsed from a date string. */
function monthEnd(month: string): string {
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return `${month}-${String(days).padStart(2, '0')}`;
}

type OpenDialog = 'assign' | 'duplicates' | 'merge' | 'delete' | null;

const ViewMerchantPage: React.FC = () => {
  const { merchantUuid } = useParams<{ merchantUuid: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const chart = useChartTheme();
  const narrowChart = useMediaQuery(NARROW_CHART);

  const queryClient = useQueryClient();
  // One merchant by uuid for the header; the names (lite: no per-merchant counts) only to
  // offer duplicates; the charts and counts as one summary; the table a page at a time
  // from the server.
  const merchantQuery = useMerchantQuery(merchantUuid, { meta: { suppressErrorToast: true } });
  const merchant = merchantQuery.data ?? null;
  const { data: allMerchants = EMPTY_LIST } = useMerchantsQuery({ lite: true });
  const { data: budgetItems = EMPTY_LIST } = useBudgetItemsQuery();
  const spendingQuery = useMerchantSpendingQuery(merchantUuid);
  const spending = spendingQuery.data;
  const [dialog, setDialog] = useState<OpenDialog>(null);
  // The full list (with each merchant's transaction count) only while a merge or a delete is
  // being confirmed, so the dialog says how many transactions each one carries.
  const needsFullList = dialog === 'duplicates' || dialog === 'merge' || dialog === 'delete';
  const { data: fullMerchants = EMPTY_LIST } = useMerchantsQuery(undefined, { enabled: needsFullList });

  // Pagination for the merchant transactions table: back to the first page when
  // switching merchants.
  const [transactionPage, setTransactionPage] = useSeededState(() => 1, [merchantUuid]);
  const [transactionsPerPage, setTransactionsPerPage] = useTransactionPageSize();
  const transactionsQuery = usePaginatedTransactionsQuery(
    transactionPage,
    transactionsPerPage,
    { merchant_uuid: merchantUuid ?? '' },
    { enabled: !!merchantUuid, meta: { suppressErrorToast: true } },
  );
  // A transaction opened from this table steps to its neighbours among the merchant's.
  useTransactionListContext(useMemo(() => (merchantUuid ? { merchant_uuid: merchantUuid } : null), [merchantUuid]));
  const pageTransactions: Transaction[] = transactionsQuery.data?.transactions ?? EMPTY_LIST;
  const totalTransactions = transactionsQuery.data?.pagination.total ?? 0;
  const totalPages = Math.ceil(totalTransactions / transactionsPerPage);
  // Back to the last page when the list shrinks under the one shown.
  usePageInRange(transactionPage, transactionsQuery.data && !transactionsQuery.isFetching ? totalPages : undefined, setTransactionPage);

  // This month's transactions, counted by the server (one row asked for; its total is the count):
  // the calendar month the band's total is for, so a transaction dated ahead isn't counted in.
  const thisMonth = spending ? currentMonthKey(spending.since) : null;
  const monthCountQuery = usePaginatedTransactionsQuery(
    1,
    1,
    { merchant_uuid: merchantUuid ?? '', date_from: `${thisMonth ?? ''}-01`, ...(thisMonth ? { date_to: monthEnd(thisMonth) } : {}) },
    { enabled: !!merchantUuid && !!thisMonth, meta: { suppressErrorToast: true } },
  );
  const monthCount = thisMonth ? monthCountQuery.data?.pagination.total : undefined;

  const spendingError = spendingQuery.isError ? apiErrorMessage(spendingQuery.error, 'Could not load the spending charts') : null;
  const transactionsError = transactionsQuery.isError ? apiErrorMessage(transactionsQuery.error, 'Could not load the transactions') : null;

  const [selectedMerchantsToMerge, setSelectedMerchantsToMerge] = useState<Set<string>>(new Set());
  const [isMerging, setIsMerging] = useState(false);
  // The more-menu's merge (this merchant into another, unless the dialog's own picker names
  // another to merge away) and delete (with a replacement).
  const [mergeSource, setMergeSource] = useState<Merchant | null>(null);
  const [mergeTarget, setMergeTarget] = useState<string | null>(null);
  const [replacement, setReplacement] = useState<string | null>(null);
  const deleteMerchantMutation = useDeleteMerchantMutation();

  // Assign budget item state
  const [selectedBudgetItemId, setSelectedBudgetItemId] = useState<number | null>(null);
  const bulkUpdateMutation = useBulkUpdateTransactionsMutation();
  const [collectingUuids, setCollectingUuids] = useState(false);
  const isAssigning = collectingUuids || bulkUpdateMutation.isPending;

  const rowActions = useTransactionRowActions({ budgetItems });

  // Derived chart/table data. Memoized on exact inputs (no state-mirroring, no
  // extra render): each value recomputes only when its own inputs change.

  // Monthly spending over the last 24 months (bar chart), from the server's summary.
  const flow = merchantFlow(spending);
  const words = FLOW_WORDS[flow];
  const monthlyData = useMemo<MonthlyTotal[]>(() => monthlyTotals(spending, flow), [spending, flow]);

  // Spending grouped by budget item over the same 24 months (proportion bar).
  const itemTotals = useMemo(() => budgetItemTotals(spending, budgetItems, flow), [spending, budgetItems, flow]);

  // Possible duplicate merchants (name similarity) offered for merging: names from the lite
  // list, which has no counts (the merge dialog states each one's).
  const similarMerchants = useMemo<DuplicateCandidate[]>(() => {
    if (!merchant) return [];
    const currentName = merchant.name.toLowerCase().trim();
    const currentWords = currentName.split(/\s+/).filter((w: string) => w.length > 2);

    return allMerchants.filter((m) => {
      if (m.id === merchant.id) return false; // Exclude current merchant
      const merchantName = m.name.toLowerCase().trim();

      // Exact match, or one name contains the other.
      if (currentName === merchantName) return true;
      if (currentName.includes(merchantName) || merchantName.includes(currentName)) return true;

      // Otherwise require shared significant words (exact, case-insensitive):
      // 2 by default, or 1 when both names are short (≤2 words).
      const merchantWords = merchantName.split(/\s+/).filter((w: string) => w.length > 2);
      const sharedWords = currentWords.filter(word => merchantWords.includes(word));
      const minSharedWords = (currentWords.length <= 2 && merchantWords.length <= 2) ? 1 : 2;
      return sharedWords.length >= minSharedWords;
    }).map(({ id, uuid, name }) => ({ id, uuid, name }));
  }, [merchant, allMerchants]);
  // The same candidates with their counts, once the full list has loaded (the dialog is open).
  const duplicateCandidates = useMemo<DuplicateCandidate[]>(
    () =>
      similarMerchants.map((candidate) => {
        const counted = fullMerchants.find((m) => m.uuid === candidate.uuid);
        return counted ? { ...candidate, transaction_count: counted.transaction_count, rule_count: counted.rule_count } : candidate;
      }),
    [similarMerchants, fullMerchants],
  );
  const otherMerchants = useMemo(() => fullMerchants.filter((m) => m.uuid !== merchant?.uuid), [fullMerchants, merchant]);

  const closeDialog = () => {
    setDialog(null);
    setMergeSource(null);
    setMergeTarget(null);
    setReplacement(null);
  };

  const handleMergeCheckboxChange = (uuid: string) => {
    setSelectedMerchantsToMerge(prev => {
      const newSet = new Set(prev);
      if (newSet.has(uuid)) {
        newSet.delete(uuid);
      } else {
        newSet.add(uuid);
      }
      return newSet;
    });
  };

  const handleAssignBudgetItemToAll = async () => {
    if (!merchant || selectedBudgetItemId === null) {
      toast.error('Please select a budget item');
      return;
    }

    try {
      // Every one of the merchant's transactions, asked for only now (the table holds one page).
      setCollectingUuids(true);
      let all: Transaction[];
      try {
        all = await getTransactionsWithFilters({ merchant_uuid: merchant.uuid });
      } finally {
        setCollectingUuids(false);
      }
      // A closed budget period's transactions, and the sides of savings moves, are left out
      // (assignToAllTargets), and the message says how many.
      const { uuids: transactionUuids, movesCount, notes } = assignToAllTargets(all);
      const left = notes.length === 0 ? '' : `. ${notes.join(' ')}`;
      if (transactionUuids.length === 0) {
        toast.error(
          all.length === 0
            ? 'No transactions to update'
            : movesCount === 0
              ? 'Every transaction of this merchant is in a closed budget period, so none was changed'
              : `None was changed. ${notes.join(' ')}`,
        );
        return;
      }

      // Bulk update all transactions (invalidation refreshes the lists)
      await bulkUpdateMutation.mutateAsync([transactionUuids, { budget_item_id: selectedBudgetItemId }]);

      toast.success(`Assigned ${plural(transactionUuids.length, 'transaction', 'transactions')} to the budget item${left}`);
      setDialog(null);
      setSelectedBudgetItemId(null);
    } catch (err) {
      logger.error({ err, merchantUuid }, 'Failed to assign budget item');
      // The server's reason when it gave one.
      toast.error(apiErrorMessage(err, 'Failed to assign budget item to transactions'));
    }
  };

  // Merge the ticked duplicates into this merchant.
  const handleMergeConfirm = async () => {
    if (!merchant || selectedMerchantsToMerge.size === 0) return;

    setIsMerging(true);
    try {
      // Merge each selected merchant into the current merchant
      const merchantUuids = Array.from(selectedMerchantsToMerge);
      for (const sourceMerchantUuid of merchantUuids) {
        await mergeMerchants(sourceMerchantUuid, merchant.uuid);
      }

      toast.success(`Merged ${plural(selectedMerchantsToMerge.size, 'merchant', 'merchants')} into ${merchant.name}`);

      // Merges change merchants and the transactions reassigned to the target.
      invalidateTransactionData(queryClient);
      setSelectedMerchantsToMerge(new Set());
      setDialog(null);
    } catch (err) {
      logger.error({ err, merchantUuid }, 'Failed to merge merchants');
      toast.error('Failed to merge merchants');
    } finally {
      setIsMerging(false);
    }
  };

  // Merge a merchant into another. When it is this one, it is deleted, so the page moves to
  // the one kept.
  const handleMergeInto = async () => {
    if (!merchant || !mergeSource || !mergeTarget) return;
    try {
      await mergeMerchants(mergeSource.uuid, mergeTarget);
      toast.success('Merchants merged successfully');
      const target = mergeTarget;
      const source = mergeSource.uuid;
      const mergedAway = source === merchant.uuid;
      closeDialog();
      if (mergedAway) navigate(merchantPaths.view({ uuid: target }), { replace: true });
      // The merged merchant is deleted: its own queries aren't refetched (they'd answer 404).
      invalidateTransactionData(queryClient, source);
    } catch (err) {
      toast.error(errorMessage(err, 'Failed to merge merchants'));
    }
  };

  const handleDelete = async () => {
    if (!merchant) return;
    try {
      await deleteMerchantMutation.mutateAsync({ uuid: merchant.uuid, ...(replacement ? { replacementMerchantUuid: replacement } : {}) });
      toast.success('Merchant deleted successfully');
      closeDialog();
      navigate(merchantPaths.list, { replace: true });
    } catch (err) {
      if (errorMessage(err, '').includes('Merchant in use')) {
        toast.error('This merchant is in use. Please select a replacement merchant.');
      } else {
        toast.error('Failed to delete merchant');
      }
    }
  };

  if (merchantQuery.isLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading merchant…" minHeight="100vh" />
      </PageContainer>
    );
  }

  if (merchantQuery.isError && errorStatus(merchantQuery.error) !== 404) {
    return (
      <LoadError
        title="Couldn't load this merchant"
        message={apiErrorMessage(merchantQuery.error, 'Could not load the merchant')}
        error={merchantQuery.error}
        onRetry={() => void merchantQuery.refetch()}
        retrying={merchantQuery.isFetching}
      />
    );
  }

  if (!merchant) {
    return (
      <PageContainer>
        <PageHeader eyebrow="Settings · Merchant" title="Merchant not found" backPath={merchantPaths.list} backLabel="Back to merchants" />
        <EmptyState
          title="Merchant not found"
          description="It may have been merged into another merchant or deleted."
          action={
            <Button asChild variant="soft" color="gray">
              <Link to={merchantPaths.list}>Back to merchants</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  const here = location.pathname + location.search;
  // Back returns here, not to the transactions list.
  const transactionHref = (transaction: Transaction) => `/transactions/${transaction.uuid}?returnTo=${encodeURIComponent(here)}`;
  const rulesHref = merchantPaths.rules(merchant);

  // ---- The band ---------------------------------------------------------------------------
  // The summary's nets: the plain sum of the pre-signed amounts, shown as what was spent (or received).
  const totalCents = monthlyData.reduce((sum, row) => sum + centsOf(row.total), 0);
  const monthTotal = thisMonth ? (monthlyData.find((row) => row.key === thisMonth)?.total ?? 0) : null;
  // Months to draw: none when every month's money in and out cancel (a transfer's two sides).
  const hasMonthly = monthlyData.some((row) => centsOf(row.total) !== 0);
  const noMonthly = monthlyData.length > 0 ? 'Money in and out cancel in the past 24 months' : `${words.none} in the past 24 months`;
  const topItem = itemTotals[0];
  const itemsCents = itemTotals.reduce((sum, item) => sum + centsOf(item.value), 0);
  // The merchant's transactions as the table counts them (a split once, not once per part);
  // unknown until its first page loads.
  const transactionCount = transactionsQuery.data ? totalTransactions : undefined;

  const website = merchant.merchant_website;
  const websiteLink = website ? websiteHref(website) : null;

  // ---- The charts' one-line text alternatives ----------------------------------------------
  const firstMonth = monthlyData[0];
  const lastMonth = monthlyData[monthlyData.length - 1];
  const monthlySummary = firstMonth && lastMonth
    ? `${ledgerMoney(centsToAmount(totalCents))} over ${monthlyData.length} ${monthlyData.length === 1 ? 'month' : 'months'}, from ${firstMonth.month} to ${lastMonth.month}.`
    : `${words.none} in the past 24 months.`;
  const budgetItemSummary = topItem
    ? `${itemTotals.length} ${itemTotals.length === 1 ? 'budget item' : 'budget items'}; the most under ${topItem.name}, ${ledgerMoney(topItem.value)}.`
    : `${words.none} by budget item.`;

  const chartState = (empty: string) =>
    spendingError ? (
      <Notice tone="danger">{spendingError}</Notice>
    ) : spendingQuery.isLoading ? (
      <PageLoader label="Loading spending…" />
    ) : (
      <EmptyState bare compact level="none" title={empty} />
    );

  const duplicateNames = similarMerchants.slice(0, 2).map((m) => `“${m.name}”`);
  const duplicatesText =
    similarMerchants.length === 1
      ? `${duplicateNames[0]} looks like this merchant.`
      : similarMerchants.length === 2
        ? `${duplicateNames.join(' and ')} look like this merchant.`
        : `${duplicateNames.join(', ')} and ${similarMerchants.length - 2} more look like this merchant.`;

  const side = (
    <>
      <KeyValueList title="Merchant">
        <KeyValueRow
          label="Website"
          value={
            !website ? (
              '—'
            ) : websiteLink ? (
              <TextLink href={websiteLink} target="_blank" rel="noopener noreferrer" underline="always" className="break-all">
                {websiteName(website)}
              </TextLink>
            ) : (
              <span className="break-all">{website}</span>
            )
          }
        />
        {merchant.merchant_accountid && <KeyValueRow label="Account ID" value={merchant.merchant_accountid} />}
        <KeyValueRow
          label="Rules"
          value={
            <TextLink asChild underline="always">
              <Link to={rulesHref}>{spending ? plural(spending.rule_count, 'matching rule', 'matching rules') : 'Matching rules'}</Link>
            </TextLink>
          }
        />
        {transactionCount !== undefined && <KeyValueRow label="Transactions" value={transactionCount.toLocaleString()} />}
        <KeyValueRow label="Added" value={formatInstantDate(merchant.created_at, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' })} />
      </KeyValueList>

      <TagRulesCard filter={{ merchant_uuid: merchant.uuid }} what="merchant" addPath={tagRulePaths.addFor({ merchant: merchant.uuid })} />

      {merchant.notes && (
        <SectionCard label="Notes" padded>
          <Text as="p" size="2" className="whitespace-pre-wrap">
            {merchant.notes}
          </Text>
        </SectionCard>
      )}

      {similarMerchants.length > 0 && (
        <LinkCard title="Possible duplicates" edge="gold" description={duplicatesText}>
          <Box mt="auto" pt="1">
            {/* The card's figure in the design: the action itself, in a figure's type. */}
            <Button variant="ghost" size="3" onClick={() => setDialog('duplicates')}>
              <span className="figure-3">Review merge</span>
            </Button>
          </Box>
        </LinkCard>
      )}
    </>
  );

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Settings · Merchant"
        title={merchant.name}
        subtitle={[
          website && websiteName(website),
          transactionCount !== undefined && plural(transactionCount, 'transaction', 'transactions'),
          spending && plural(spending.rule_count, 'matching rule', 'matching rules'),
        ]
          .filter(Boolean)
          .join(' · ')}
        onBack={() => navigate(-1)}
        actions={
          <>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                <IconButton size="3" variant="soft" color="gray" aria-label="More actions">
                  <MoreHorizontal size={18} aria-hidden="true" />
                </IconButton>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                <DropdownMenu.Item onSelect={() => setDialog('assign')}>Assign a budget item to all…</DropdownMenu.Item>
                <DropdownMenu.Item
                  onSelect={() => {
                    setMergeSource(merchant);
                    setDialog('merge');
                  }}
                >
                  Merge into another merchant…
                </DropdownMenu.Item>
                <DropdownMenu.Separator />
                <DropdownMenu.Item color="red" onSelect={() => setDialog('delete')}>
                  Delete merchant…
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
            <Button size="3" variant="soft" color="gray" asChild>
              <Link to={rulesHref}>Rules</Link>
            </Button>
            <Button size="3" asChild>
              <Link to={merchantPaths.edit(merchant)}>Edit</Link>
            </Button>
          </>
        }
      />
      <PageStack>
        <StatBand label={words.band}>
          <Stat
            lead
            label={words.total}
            value={<Money amount={spending ? centsToAmount(totalCents) : null} />}
            note={transactionCount === undefined ? undefined : `${plural(transactionCount, 'transaction', 'transactions')} in all`}
          />
          <Stat
            label={words.month}
            value={<Money amount={monthTotal} />}
            note={monthCount === undefined ? undefined : plural(monthCount, 'transaction', 'transactions')}
          />
          <Stat
            label="Mostly"
            labelTone="gold"
            tone="gold"
            value={topItem?.name ?? '—'}
            note={topItem ? `${percentOf(topItem.value, centsToAmount(itemsCents)) ?? '—'} ${words.share}` : undefined}
          />
        </StatBand>

        <DetailLayout side={side}>
          {hasMonthly ? (
            <ChartFigure
              card
              title={`${words.monthly}, past 24 months`}
              note="This month highlighted"
              summary={monthlySummary}
              columns={['Month', words.column]}
              rows={monthlyData.map((row) => [row.month, ledgerMoney(row.total)])}
            >
              <Box height="240px">
                <ResponsiveBar
                  data={monthlyData}
                  keys={['total']}
                  indexBy="month"
                  margin={{ top: 12, right: 12, bottom: 28, left: 56 }}
                  padding={0.2}
                  valueScale={{ type: 'linear' }}
                  indexScale={{ type: 'band', round: true }}
                  // A month in the chart's one-series colour, this month in the next of the
                  // palette (navy and gold on paper). Resolved colours, not variables: nivo
                  // animates a bar's colour and can't read `var(--…)`.
                  colors={(bar) => (bar.data.key === thisMonth ? (chart.series[1] ?? chart.warning) : chart.accent)}
                  enableGridY
                  gridYValues={4}
                  axisTop={null}
                  axisRight={null}
                  axisBottom={{ tickSize: 0, tickPadding: 8, format: (label) => monthTick(String(label), monthlyData.length, narrowChart) }}
                  axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
                  enableLabel={false}
                  theme={chart.nivo}
                  tooltip={({ value, indexValue }) => <ChartTooltip value={ledgerMoney(Number(value))} label={indexValue} />}
                />
              </Box>
            </ChartFigure>
          ) : (
            <SectionCard label={`${words.monthly}, past 24 months`} flush padded>
              {chartState(noMonthly)}
            </SectionCard>
          )}

          {itemTotals.length > 0 ? (
            <ChartFigure
              card
              title={words.byItem}
              note="Past 2 years"
              summary={budgetItemSummary}
              columns={['Budget item', words.column]}
              rows={itemTotals.map((item) => [item.name, ledgerMoney(item.value)])}
            >
              <AllocationBar legend="list" size="2" label={words.byItem} segments={itemShares(itemTotals)} />
            </ChartFigure>
          ) : (
            <SectionCard label={words.byItem} flush padded>
              {chartState(`${words.none} by budget item`)}
            </SectionCard>
          )}

          <TableCard
            title="Transactions"
            {...(transactionCount !== undefined ? { note: plural(transactionCount, 'transaction', 'transactions') } : {})}
            minWidth="0"
            empty={
              transactionsError ? (
                <Box p="4">
                  <Notice tone="danger">{transactionsError}</Notice>
                </Box>
              ) : transactionsQuery.isLoading ? (
                <PageLoader label="Loading transactions…" />
              ) : totalTransactions === 0 ? (
                <EmptyState bare compact level="none" title="No transactions yet" description="Transactions matched to this merchant are listed here." />
              ) : undefined
            }
            footer={
              totalTransactions > 0 && !transactionsError ? (
                <SharedPagination
                  variant="footer"
                  currentPage={transactionPage}
                  totalPages={totalPages}
                  totalItems={totalTransactions}
                  itemsPerPage={transactionsPerPage}
                  onPageChange={setTransactionPage}
                  itemLabel="transactions"
                  // The picker whenever the size could change what shows, so a choice can be taken back.
                  {...(totalTransactions > SMALLEST_TRANSACTION_PAGE_SIZE
                    ? { pageSizeOptions: TRANSACTION_PAGE_SIZES, onItemsPerPageChange: setTransactionsPerPage }
                    : {})}
                />
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell {...FIRST_CELL}>Date</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell {...CELL} className={WIDE_ONLY}>
                  Account
                </Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell {...CELL} className={WIDE_ONLY}>
                  Budget item
                </Table.ColumnHeaderCell>
                <MoneyHeaderCell {...CELL}>Amount</MoneyHeaderCell>
                <ActionsHeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {pageTransactions.map((transaction) => {
                const reviewed = transaction.review_status === transactionReviewStatus.enum.reviewed;
                const flagged = transaction.review_status === transactionReviewStatus.enum.flagged;
                const filedUnder = (
                  <>
                    {transaction.is_split_parent ? (
                      <Text color="gray">Split</Text>
                    ) : transaction.budget_item_uuid && transaction.budget_item_name ? (
                      <TextLink asChild>
                        <Link to={`/budget-items/${transaction.budget_item_uuid}/view`}>{transaction.budget_item_name}</Link>
                      </TextLink>
                    ) : (
                      <Text color="gray">No budget item</Text>
                    )}
                    {!reviewed && (
                      <Box>
                        <StatusDot tone={flagged ? 'red' : 'amber'} size="1">
                          {flagged ? 'Flagged' : 'Needs review'}
                        </StatusDot>
                      </Box>
                    )}
                  </>
                );
                return (
                  <TableRow key={transaction.uuid}>
                    <Table.RowHeaderCell {...FIRST_CELL}>
                      <span className="whitespace-nowrap">
                        <RowLink to={transactionHref(transaction)}>{shortDate(transaction.transaction_date)}</RowLink>
                      </span>
                      {transaction.account_name && (
                        <Text as="div" color="gray" weight="regular" className={`note-text ${PHONE_ONLY}`}>
                          {transaction.account_name}
                        </Text>
                      )}
                      {/* A phone has no room for a Budget item column: it reads under the account. */}
                      <Box className={`font-normal ${PHONE_ONLY}`}>{filedUnder}</Box>
                    </Table.RowHeaderCell>
                    <Table.Cell {...CELL} className={WIDE_ONLY}>
                      {transaction.account_name ?? '—'}
                    </Table.Cell>
                    <Table.Cell {...CELL} className={`whitespace-nowrap ${WIDE_ONLY}`}>
                      {filedUnder}
                    </Table.Cell>
                    <MoneyCell {...CELL}>
                      <Money amount={transaction.amount} tone="signed" plusSign />
                    </MoneyCell>
                    <ActionsCell {...LAST_CELL}>
                      <TransactionRowButtons transaction={transaction} actions={rowActions} />
                    </ActionsCell>
                  </TableRow>
                );
              })}
            </Table.Body>
          </TableCard>
        </DetailLayout>
      </PageStack>

      {rowActions.dialog}

      <AssignBudgetItemDialog
        open={dialog === 'assign'}
        onOpenChange={(open) => setDialog(open ? 'assign' : null)}
        merchantName={merchant.name}
        // Unknown until the page has loaded (the action itself asks for every uuid when it runs).
        transactionCount={transactionCount}
        budgetItems={budgetItems}
        value={selectedBudgetItemId}
        onChange={setSelectedBudgetItemId}
        onConfirm={() => void handleAssignBudgetItemToAll()}
        assigning={isAssigning}
      />

      <MergeDuplicatesDialog
        open={dialog === 'duplicates'}
        onOpenChange={(open) => setDialog(open ? 'duplicates' : null)}
        merchant={merchant}
        merchantTransactions={spending?.transaction_count}
        // The merchant lists count each part of a split; the page's table counts a split once.
        {...(spending && transactionCount !== undefined && spending.transaction_count !== transactionCount
          ? { countsNote: 'These counts include each part of a split transaction.' }
          : {})}
        candidates={duplicateCandidates}
        selected={selectedMerchantsToMerge}
        onToggle={handleMergeCheckboxChange}
        onConfirm={() => void handleMergeConfirm()}
        merging={isMerging}
      />

      {dialog === 'merge' && (
        <MergeMerchantDialog
          sourceMerchant={mergeSource}
          onSourceChange={setMergeSource}
          merchants={fullMerchants}
          targetMerchant={mergeTarget}
          onTargetChange={setMergeTarget}
          onConfirm={() => void handleMergeInto()}
          onCancel={closeDialog}
        />
      )}

      {dialog === 'delete' && (
        <DeleteMerchantDialog
          // The list's copy has its transaction count, which the dialog warns by.
          merchant={fullMerchants.find((m) => m.uuid === merchant.uuid) ?? merchant}
          merchants={otherMerchants}
          replacementMerchant={replacement}
          onReplacementChange={setReplacement}
          onConfirm={() => void handleDelete()}
          onCancel={closeDialog}
        />
      )}
    </PageContainer>
  );
};

export default ViewMerchantPage;
