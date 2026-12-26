import React, { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Box, Button, Flex, Link as TextLink, SegmentedControl, Table, Text } from '@radix-ui/themes';
import { ResponsiveBar, type BarCustomLayerProps } from '@nivo/bar';
import { budgetEventHistoryResponseSchema, budgetExpenseType, BUDGET_PRIORITY_LABELS, monthIndexOf, transactionReviewStatus, vocabularyLabel } from '@nuggets/shared';
import type { z } from 'zod';
import { currentPeriodFigures, type BudgetItem, type BudgetItemHistory, type BudgetItemMatchingRule, type BudgetPeriodItem, type Transaction } from '../services/api';
import {
  budgetKeys,
  useBudgetEventHistoryQuery,
  useBudgetItemHistoryQuery,
  useBudgetItemMatchingRulesByItemQuery,
  useBudgetItemsQuery,
  useBudgetPeriodItemsQuery,
  useBudgetPeriodsQuery,
  useCategoriesQuery,
  useMerchantsQuery,
  useTransactionsWithFiltersQuery,
} from '../hooks/queries';
import { useChartTheme } from '../hooks/useChartTheme';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { useConfirmation } from '../hooks/useConfirmation';
import { useSeededState } from '../hooks/useSeededState';
import { usePageInRange } from '../hooks/usePageInRange';
import { SMALLEST_TRANSACTION_PAGE_SIZE, TRANSACTION_PAGE_SIZES, useTransactionPageSize } from '../hooks/useTransactionPageSize';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import { eyebrowText } from '../components/Eyebrow';
import StatBand, { Stat } from '../components/StatBand';
import DetailLayout from '../components/DetailLayout';
import SectionCard from '../components/SectionCard';
import ChartFigure from '../components/ChartFigure';
import AllocationBar from '../components/AllocationBar';
import ConfirmationDialog from '../components/ConfirmationDialog';
import RecordDocumentsCard from '../components/attachments/RecordDocumentsCard';
import ProgressBar from '../components/ProgressBar';
import KeyValueList, { KeyValueRow } from '../components/KeyValueList';
import { categoryPathOfId } from '../utils/categoryTree';
import Notice from '../components/Notice';
import StatusDot from '../components/StatusDot';
import FilterBar, { FilterChoice } from '../components/FilterBar';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import BudgetTransferModal from '../components/BudgetTransferModal';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import type { TextTone } from '../components/displayTones';
import EnvelopeBalanceChart from '../components/entityDetail/EnvelopeBalanceChart';
import TransactionDateChart, { type DateTotal } from '../components/entityDetail/TransactionDateChart';
import {
  CELL,
  ChartTooltip,
  FIRST_CELL,
  LAST_CELL,
  PHONE_ONLY,
  TransactionRowButtons,
  WIDE_ONLY,
  transactionName,
  useTransactionRowActions,
} from '../components/entityDetail/transactionRowActions';
import { shortDate } from '../components/transactions/transactionRows';
import {
  ITEM_KIND_LABELS,
  activityRows,
  itemKind,
  percentOf,
  spendingOf,
  type ActivityRow,
  type ItemKind,
} from '../components/entityDetail/budgetItemActivity';
import { BUDGET_STATUS_LABELS, budgetStatus, type BudgetStatus } from '../components/budget/budgetFigures';
import { deletePageHref } from '../components/budget/deletion/deletionParts';
import { getIconByName } from '../utils/iconCatalog';
import { apiErrorMessage } from '../utils/errors';
import { EMPTY_LIST } from '../utils/emptyList';
import { centsOf, centsToAmount } from '../utils/currency';
import { amountSpent } from '../utils/budgetRemaining';
import { nextDueDate } from '../utils/billSchedule';
import { formatCalendarDate, formatInstantDate, parseCalendarDate, toCalendarDateString, MEDIUM_DATE, mediumDate } from '../utils/dateUtils';
import {
  CHART_RANGE_OPTIONS,
  bucketsBetween,
  getBucketKey,
  getRangeStartDate,
  type ChartRangeOption,
} from '../utils/chartRanges';

/** A bar: one budget period (its uuid, the bar's index), its name, and the size of what is filed under it. */
interface PeriodTotal {
  period: string;
  name: string;
  /** The axis's label: the period's month, short ("Nov 2026"). */
  label: string;
  total: number;
  [key: string]: string | number; // Index signature for Nivo
}

interface MerchantTotal {
  name: string;
  value: number;
}

type BudgetEvent = z.infer<typeof budgetEventHistoryResponseSchema>['data'][number];

// Amounts are pre-signed, so a bucket's total is the net of its transactions (an
// expense refunded, a paycheck less what went out of it), drawn as its size. Added in whole
// cents: as floats, -0.10, -0.20 and +0.30 left a 5.6e-17 sliver, a merchant
// drawn and listed at $0.00.

/**
 * The periods the page asks the server's history for, once whatever the range: the longest
 * range's months and a year more, since the history's last N periods count back from the
 * latest period made (the months ahead a ledger has set up) and the chart stops at today's.
 */
const PERIODS_AHEAD = 12;
const HISTORY_PERIODS = Math.min(120, Math.max(13, ...CHART_RANGE_OPTIONS.map((range) => range.months ?? 1)) + PERIODS_AHEAD);

/**
 * The page's ranges: the shared ones, and 13 months, its default: this budget period and the
 * same one a year before, side by side.
 */
const THIRTEEN_MONTHS: ChartRangeOption = { key: '13m', label: '13 months', months: 13, bucket: 'month' };
const RANGE_OPTIONS: readonly ChartRangeOption[] = [
  ...CHART_RANGE_OPTIONS.filter((range) => (range.months ?? 0) <= 12),
  THIRTEEN_MONTHS,
  ...CHART_RANGE_OPTIONS.filter((range) => (range.months ?? 0) > 12),
];
const rangeOption = (key: string): ChartRangeOption => RANGE_OPTIONS.find((range) => range.key === key) ?? THIRTEEN_MONTHS;

/** The two views of the item's transaction history: by the budget period they're filed under (the default), or by their dates. */
type ChartView = 'period' | 'date';

/**
 * The item's transactions by date: every whole day, week or month (by the range) from its first
 * day to today, or to the latest transaction dated after it, each the size of the net of the
 * transactions dated in it (0 for none), oldest first. A week or month the range starts partway
 * into is left out, as a part of one would read as a dip: 13 months are the 13 the budget-period
 * view shows. Added in whole cents.
 */
function transactionHistory(item: BudgetItem, transactions: Transaction[], range: ChartRangeOption, start: string, today: string): DateTotal[] {
  const cents = new Map<string, number>();
  let last = today;
  for (const transaction of spendingOf(item, transactions)) {
    const { label } = getBucketKey(parseCalendarDate(transaction.transaction_date), range.bucket);
    cents.set(label, (cents.get(label) ?? 0) + centsOf(transaction.amount));
    if (transaction.transaction_date > last) last = transaction.transaction_date;
  }
  const first = parseCalendarDate(start);
  return bucketsBetween(first, parseCalendarDate(last), range.bucket)
    .filter(({ sortKey }) => sortKey >= first)
    .map(({ label }) => ({ label, total: centsToAmount(Math.abs(cents.get(label) ?? 0)) }));
}

/**
 * What was filed under the item in each budget period that began in the range, up to the one
 * holding today, oldest first: a transaction counts in the period it is filed under, whatever its
 * date. Each bar is the size of the period's actual (calculate_actual_for_period_item, the Budget
 * page's figure): its transactions' net, pre-signed, as the server adds it up.
 */
function periodHistory(history: BudgetItemHistory | undefined, rangeStart: string, today: string): PeriodTotal[] {
  if (!history) return [];
  return history.periods
    .filter((period) => period.start_date >= rangeStart && period.start_date <= today)
    .map((period) => ({
      period: period.period_uuid,
      name: period.period_name,
      label: formatCalendarDate(period.start_date, 'en-US', { month: 'short', year: 'numeric' }),
      total: centsToAmount(Math.abs(centsOf(period.actual))),
    }));
}

/** Spending grouped by merchant name, largest first; a merchant whose spending came to nothing is left out. */
function merchantSpending(item: BudgetItem, transactions: Transaction[]): MerchantTotal[] {
  const merchantCents = new Map<string, number>();
  spendingOf(item, transactions).forEach((transaction) => {
    const name = transaction.merchant_name || 'No merchant';
    merchantCents.set(name, (merchantCents.get(name) || 0) + centsOf(transaction.amount));
  });
  return Array.from(merchantCents.entries())
    .map(([name, cents]) => ({ name, value: centsToAmount(Math.abs(cents)) }))
    .filter((merchant) => merchant.value > 0)
    .sort((a, b) => b.value - a.value);
}

/** The merchants the proportion bar names; the rest are one "Other" share. */
const MERCHANT_SHARES = 5;

/** The bar's shares: the largest merchants by name, and the rest together. */
function merchantShares(merchants: readonly MerchantTotal[]): { label: string; amount: number }[] {
  const named = merchants.slice(0, MERCHANT_SHARES).map((merchant) => ({ label: merchant.name, amount: merchant.value }));
  const rest = merchants.slice(MERCHANT_SHARES);
  if (rest.length === 0) return named;
  const restCents = rest.reduce((sum, merchant) => sum + centsOf(merchant.value), 0);
  return [...named, { label: `${rest.length} other ${rest.length === 1 ? 'merchant' : 'merchants'}`, amount: centsToAmount(restCents) }];
}

/** The least-squares line through the buckets' totals: where it starts and ends. */
function trendLine(data: readonly PeriodTotal[]): { start: number; end: number } | null {
  const n = data.length;
  if (n < 2) return null;
  const sumX = data.reduce((sum, _, i) => sum + i, 0);
  const sumY = data.reduce((sum, d) => sum + d.total, 0);
  const sumXY = data.reduce((sum, d, i) => sum + i * d.total, 0);
  const sumXX = data.reduce((sum, _, i) => sum + i * i, 0);
  const slope = (n * sumXY - sumX * sumY) / (n * sumXX - sumX * sumX);
  const intercept = (sumY - slope * sumX) / n;
  return { start: intercept, end: slope * (n - 1) + intercept };
}

/** Periods of envelope balance the chart shows. */
const ENVELOPE_HISTORY_PERIODS = 24;

/** The most budget events the log is asked for: the route's own ceiling. */
const EVENT_LIMIT = 500;

const ACTIVITY_VIEWS = [
  { value: 'all', label: 'All' },
  { value: 'transactions', label: 'Transactions' },
  { value: 'budget', label: 'Budget changes' },
] as const;
type ActivityView = (typeof ACTIVITY_VIEWS)[number]['value'];

const RANGE_CHOICES = RANGE_OPTIONS.map((option) => ({ value: option.key, label: option.label }));

/** A status word's colour in the band. */
const STATUS_TONES: Record<BudgetStatus, TextTone> = {
  'over-budget': 'red',
  spent: 'ink',
  critical: 'red',
  warning: 'amber',
  'near-limit': 'amber',
  'on-track': 'green',
  expected: 'ink',
  'partly-received': 'gold',
  received: 'green',
  'above-plan': 'green',
};

/** "On track", not "On Track": the status words in sentence case. */
const statusWords = (status: BudgetStatus): string => {
  const words = BUDGET_STATUS_LABELS[status];
  return words.charAt(0) + words.slice(1).toLowerCase();
};

/** How an envelope with a target and a schedule is doing: what it should hold by its next payment. */
interface Pace {
  amount: number;
  day: string;
  status: 'success' | 'warning' | 'danger';
}

const PACE: Record<Pace['status'], { words: string; tone: TextTone }> = {
  success: { words: 'On pace', tone: 'green' },
  warning: { words: 'Just on pace', tone: 'amber' },
  danger: { words: 'Behind pace', tone: 'red' },
};

/** The merchants an item's active rules name, for the automation note: "A and B", "A, B and 2 more". */
function ruleMerchants(rules: readonly BudgetItemMatchingRule[]): string | null {
  const names = [...new Set(rules.map((rule) => rule.merchant_name).filter((name): name is string => !!name))];
  const [first, second, ...rest] = names;
  if (!first) return null;
  if (!second) return first;
  return rest.length === 0 ? `${first} and ${second}` : `${first}, ${second} and ${rest.length} more`;
}

const ViewBudgetItemPage: React.FC = () => {
  const { budgetItemUuid } = useParams<{ budgetItemUuid: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const chart = useChartTheme();
  // The household's day (the server's app_today()): when the next payment is, and how many months off.
  const { today } = useHouseholdToday();

  // Reference data
  const itemsQuery = useBudgetItemsQuery();
  const allBudgetItems = itemsQuery.data ?? EMPTY_LIST;
  const { data: categories = EMPTY_LIST } = useCategoriesQuery();
  const { data: merchants = EMPTY_LIST } = useMerchantsQuery({ lite: true });
  const { data: budgetPeriods = EMPTY_LIST } = useBudgetPeriodsQuery();
  const budgetItem = useMemo(
    () => allBudgetItems.find((i: BudgetItem) => i.uuid === budgetItemUuid) ?? null,
    [allBudgetItems, budgetItemUuid],
  );

  // The window the history chart, the activity and the merchant shares cover (default: 13
  // months, this period and the same one a year before; an unknown key resolves to it too).
  const [chartRangeKey, setChartRangeKey] = useState<string>(THIRTEEN_MONTHS.key);
  const chartRange = rangeOption(chartRangeKey);
  const [chartView, setChartView] = useState<ChartView>('period');
  const [activityView, setActivityView] = useState<ActivityView>('all');

  // Activity paging: back to page 1 on a window or view change (not on background refreshes).
  const [activityPage, setActivityPage] = useSeededState(() => 1, [chartRangeKey, activityView]);
  // The rows per page: this browser's choice for every transaction table.
  const [activityPerPage, setActivityPerPage] = useTransactionPageSize();

  // Range-scoped transactions for this item (only the selected window is fetched;
  // include_children pulls split allocations). keepPreviousData keeps the chart/
  // list stable while a background refresh (e.g. after a tag edit) runs.
  const rangeStartDate = useMemo(() => toCalendarDateString(getRangeStartDate(chartRange)), [chartRange]);
  const rangeTxQuery = useTransactionsWithFiltersQuery(
    budgetItem ? { budget_item_uuid: budgetItem.uuid, include_children: 'true', start_date: rangeStartDate } : {},
    { enabled: !!budgetItem, meta: { suppressErrorToast: true } },
  );
  const isTransactionsLoading = rangeTxQuery.isLoading;
  const transactionsError = rangeTxQuery.isError
    ? apiErrorMessage(rangeTxQuery.error, "Could not load this budget item's transactions")
    : null;

  // The item's budget events (budgeted, moved, a starting balance): the log's latest.
  const eventsQuery = useBudgetEventHistoryQuery(budgetItem?.uuid, undefined, EVENT_LIMIT);
  const events: readonly BudgetEvent[] = eventsQuery.data?.data ?? EMPTY_LIST;

  // The transaction-derived sections, from the scoped data (empty until it loads).
  const scoped = rangeTxQuery.data;
  const dateHistory = useMemo(
    () => (budgetItem && scoped ? transactionHistory(budgetItem, scoped, chartRange, rangeStartDate, today) : EMPTY_LIST),
    [budgetItem, scoped, chartRange, rangeStartDate, today],
  );
  const merchantTotals = useMemo(() => (budgetItem && scoped ? merchantSpending(budgetItem, scoped) : EMPTY_LIST), [budgetItem, scoped]);
  const stream = useMemo(
    () => (budgetItem && scoped ? activityRows(budgetItem, scoped, events, budgetPeriods, rangeStartDate) : EMPTY_LIST),
    [budgetItem, scoped, events, budgetPeriods, rangeStartDate],
  );
  const transactionCount = stream.filter((row) => row.kind === 'transaction').length;
  const eventCount = stream.length - transactionCount;
  const viewRows = useMemo(
    () =>
      activityView === 'all' ? stream : stream.filter((row) => (activityView === 'transactions' ? row.kind === 'transaction' : row.kind === 'event')),
    [stream, activityView],
  );
  const activityPages = Math.ceil(viewRows.length / activityPerPage);
  // Back to the last page when the list shrinks under the one shown.
  usePageInRange(activityPage, scoped ? activityPages : undefined, setActivityPage);
  const pageRows = viewRows.slice((activityPage - 1) * activityPerPage, activityPage * activityPerPage);

  // The item's figures in the current period and its recent periods: one request, keyed under
  // the item so a budget edit refreshes it, for the band, the transaction history by budget
  // period and, for an envelope, its balance over the last 24. Every figure is worked out from
  // the event log by the server; none is a stored total.
  const kind: ItemKind = budgetItem ? itemKind(budgetItem) : 'expense';
  const isEnvelope = kind === 'envelope';
  const historyQuery = useBudgetItemHistoryQuery(budgetItem?.uuid, HISTORY_PERIODS, {
    enabled: !!budgetItem,
  });
  const historyError = historyQuery.isError ? apiErrorMessage(historyQuery.error, "Could not load this budget item's period figures") : null;
  // The chart's bars: what is filed under the item in each budget period (never a sum by transaction date).
  const historyData = useMemo(() => periodHistory(historyQuery.data, rangeStartDate, today), [historyQuery.data, rangeStartDate, today]);
  const envelopePeriods = useMemo(() => historyQuery.data?.periods.slice(-ENVELOPE_HISTORY_PERIODS) ?? EMPTY_LIST, [historyQuery.data]);
  const current = useMemo(() => currentPeriodFigures(historyQuery.data), [historyQuery.data]);
  const currentPeriodUuid = historyQuery.data?.current?.period_uuid;

  // The rules that file transactions here, for the automation note.
  const rulesQuery = useBudgetItemMatchingRulesByItemQuery(budgetItem?.uuid, { meta: { suppressErrorToast: true } });
  const activeRules = useMemo(() => (rulesQuery.data ?? EMPTY_LIST).filter((rule) => rule.is_active), [rulesQuery.data]);

  // Moving money between this month's items: the Budget page's own dialog, which wants the
  // period's items. They are asked for when it opens.
  const [transferOpen, setTransferOpen] = useState(false);
  const { dialogProps, confirmAsync } = useConfirmation();
  const periodItemsQuery = useBudgetPeriodItemsQuery(currentPeriodUuid, undefined, { enabled: transferOpen && !!currentPeriodUuid });
  const periodItems: BudgetPeriodItem[] = periodItemsQuery.data?.data ?? EMPTY_LIST;
  const ownPeriodItem = periodItems.find((periodItem) => periodItem.budget_item_uuid === budgetItem?.uuid);

  const rowActions = useTransactionRowActions({
    budgetItems: allBudgetItems,
    // Refresh the scoped data in place (tags, review status, etc.) without a chart spinner
    // flash or page reset.
    onUpdated: () => void rangeTxQuery.refetch(),
  });

  if (itemsQuery.isLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading budget item…" minHeight="100vh" />
      </PageContainer>
    );
  }

  if (itemsQuery.isError && !budgetItem) {
    return (
      <LoadError
        title="Couldn't load this budget item"
        message="The budget items didn't load. Try again in a moment."
        error={itemsQuery.error}
        onRetry={() => void itemsQuery.refetch()}
        retrying={itemsQuery.isFetching}
      />
    );
  }

  if (!budgetItem) {
    return (
      <PageContainer>
        <PageHeader eyebrow="Planning · Budget item" title="Budget item not found" onBack={() => navigate(-1)} />
        <EmptyState
          title="Budget item not found"
          description="It may have been merged into another item or removed."
          action={
            <Button asChild variant="soft" color="gray">
              <Link to="/budget-items">All budget items</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  const here = location.pathname + location.search;
  const transactionHref = (transaction: Transaction) => `/transactions/${transaction.uuid}?returnTo=${encodeURIComponent(here)}`;
  // Budget items are edited through the unified route, which infers the kind
  // (income / bill / expense) and renders the matching editor.
  const editHref = `/budget-items/${budgetItem.uuid}/edit`;
  const rulesHref = `/budget-items/${budgetItem.uuid}/rules`;

  // The category's path ("Home › Utilities"), from the ledger's categories; its name alone until they load.
  const categoryName = categoryPathOfId(budgetItem.category_id, categories) ?? budgetItem.category_name ?? null;
  const merchantName = budgetItem.merchant_id ? (merchants.find((m) => m.id === budgetItem.merchant_id)?.name ?? null) : null;
  const kindWords = [budgetItem.expense_type, budgetItem.type?.toLowerCase(), budgetItem.subtype?.toLowerCase()].filter(Boolean).join(' · ');
  const icon = getIconByName(budgetItem.icon);

  // Months between payments, or null for none: below 1 is no schedule (one stored before the API refused it).
  const frequency = budgetItem.recurring_payment_frequency;
  const scheduledMonths = frequency != null && frequency >= 1 ? frequency : null;
  const nextPayment = nextDueDate(budgetItem.recurring_next_payment_date, budgetItem.recurring_payment_frequency, today);

  const target = budgetItem.rollover_target_amount && budgetItem.rollover_target_amount > 0 ? budgetItem.rollover_target_amount : null;
  // A target is tracked for what saves up: a bill with rollover, and an envelope expense.
  const tracksTarget =
    target !== null && ((budgetItem.rollover && budgetItem.isbill) || (isEnvelope && budgetItem.expense_type === budgetExpenseType.enum.Expense));
  const saved = current ? Math.max(0, current.calculated_remaining) : 0;
  // What is still to save toward the target, in whole cents.
  const toGo = target === null ? 0 : centsToAmount(Math.max(0, centsOf(target) - centsOf(saved)));

  // What the envelope should hold by its next payment: what it has, plus the monthly budget
  // for each month until then. Short of the target is behind; within 5% over it, just on pace.
  const pace = ((): Pace | null => {
    if (!current || target === null) return null;
    if (!nextPayment) return null;
    // Whole months from the household's month to the payment's, and the money in whole cents.
    const monthsUntil = monthIndexOf(nextPayment) - monthIndexOf(today);
    const cents = centsOf(saved) + centsOf(budgetItem.default_budget_amount) * monthsUntil;
    const targetCents = centsOf(target);
    const status = cents < targetCents ? 'danger' : cents * 100 < targetCents * 105 ? 'warning' : 'success';
    return { amount: centsToAmount(cents), day: mediumDate(nextPayment), status };
  })();

  // ---- The band: this month's figures, worded for the kind of item -------------------------
  const spentThisMonth = current ? (amountSpent(current.calculated_actual) ?? 0) : 0;
  const status = current
    ? budgetStatus(current.calculated_actual, current.calculated_budget, current.calculated_remaining, kind === 'income' ? 'income' : 'expense')
    : null;
  const noFigures = historyQuery.isLoading
    ? 'Loading this month’s figures…'
    : historyQuery.isError
      ? 'This month’s figures didn’t load'
      : 'Not in this month’s budget';
  const moved =
    current && current.calculated_transfers !== 0
      ? ` · ${ledgerMoney(Math.abs(current.calculated_transfers))} moved ${current.calculated_transfers > 0 ? 'in' : 'out'}`
      : '';
  const targetNote = target === null
    ? 'No target set'
    : `Target ${ledgerMoney(target)}${budgetItem.rollover_target_date ? ` by ${mediumDate(budgetItem.rollover_target_date)}` : pace ? ` by ${pace.day}` : ''}`;

  const band = (() => {
    if (kind === 'income') {
      const stillExpected = current ? Math.max(0, centsToAmount(centsOf(current.calculated_budget) - centsOf(current.calculated_actual))) : 0;
      return (
        <StatBand label="This month">
          <Stat
            lead
            label="Received this month"
            value={<Money amount={current?.calculated_actual} />}
            note={current ? `Of ${ledgerMoney(current.calculated_budget)} planned` : noFigures}
          />
          <Stat
            label="Still expected"
            value={<Money amount={current ? stillExpected : null} />}
            note={current ? (stillExpected > 0 ? 'Before the month ends' : 'Received in full') : undefined}
          />
          <Stat
            label="Progress"
            value={(current && percentOf(current.calculated_actual, current.calculated_budget)) ?? '—'}
            {...(status ? { tone: STATUS_TONES[status], note: statusWords(status) } : {})}
          />
        </StatBand>
      );
    }
    const progress = tracksTarget && target !== null
      ? {
          value: current ? (percentOf(saved, target) ?? '—') : '—',
          tone: pace ? PACE[pace.status].tone : ('green' as TextTone),
          note: pace ? PACE[pace.status].words : current ? `${ledgerMoney(toGo)} to go` : undefined,
        }
      : {
          value: (current && percentOf(spentThisMonth, current.calculated_budget)) ?? '—',
          tone: (status ? STATUS_TONES[status] : 'ink') as TextTone,
          note: status ? statusWords(status) : undefined,
        };
    return (
      <StatBand label="This month">
        {isEnvelope ? (
          <Stat lead label="Envelope balance" value={<Money amount={current?.calculated_remaining} />} note={current ? targetNote : noFigures} />
        ) : (
          <Stat
            lead
            label="Left this month"
            value={<Money amount={current?.calculated_remaining} />}
            note={current ? `Of ${ledgerMoney(current.calculated_budget)} budgeted${moved}` : noFigures}
          />
        )}
        {isEnvelope ? (
          <Stat
            label="This month"
            value={<Money amount={current?.calculated_budget} />}
            note={current ? `Budgeted · ${ledgerMoney(spentThisMonth)} spent${moved}` : undefined}
          />
        ) : (
          <Stat
            label={kind === 'transfer' ? 'Set aside this month' : 'Spent this month'}
            value={<Money amount={current?.calculated_actual} />}
            note={current ? 'From this month’s transactions' : undefined}
          />
        )}
        <Stat label={tracksTarget ? 'Progress' : 'Budget used'} value={progress.value} tone={progress.tone} note={progress.note} />
      </StatBand>
    );
  })();

  // ---- The charts' one-line text alternatives -------------------------------------------------
  const historyTotal = centsToAmount(historyData.reduce((sum, row) => sum + centsOf(row.total), 0));
  const historyPeak = historyData.reduce<PeriodTotal | null>((top, row) => (row.total > 0 && (!top || row.total > top.total) ? row : top), null);
  const periodsText = `${historyData.length} budget ${historyData.length === 1 ? 'period' : 'periods'}`;
  const historySummary = historyPeak
    ? `${ledgerMoney(historyTotal)} in total across ${periodsText}; the most, ${ledgerMoney(historyPeak.total)}, in ${historyPeak.name}.`
    : `Nothing filed under it in ${periodsText}.`;
  const topMerchant = merchantTotals[0];
  const merchantSummary = topMerchant
    ? `${merchantTotals.length} ${merchantTotals.length === 1 ? 'merchant' : 'merchants'}; the most at ${topMerchant.name}, ${ledgerMoney(topMerchant.value)}.`
    : 'No merchant spending.';
  const trend = trendLine(historyData);
  const periodLabels = new Map(historyData.map((row) => [row.period, row.label]));
  const periodNames = new Map(historyData.map((row) => [row.period, row.name]));

  const transactionsNote = `${transactionCount} ${transactionCount === 1 ? 'transaction' : 'transactions'}`;
  const activityNote = !scoped
    ? `Last ${chartRange.label}`
    : eventsQuery.isError
      ? // The budget changes didn't load: none are counted.
        `${transactionsNote} in the last ${chartRange.label}`
      : `${transactionsNote} and ${eventCount} budget ${eventCount === 1 ? 'change' : 'changes'} in the last ${chartRange.label}`;

  // The design's rows: the day in semibold ink, what happened in plain words, money in red
  // when it left the item and green when it came in.
  const dayCell = (row: ActivityRow) => (
    <Table.Cell {...FIRST_CELL} className={`${WIDE_ONLY} whitespace-nowrap`}>
      <Text weight="medium">{shortDate(row.day)}</Text>
    </Table.Cell>
  );
  const eventCell = (row: ActivityRow) => (
    <Table.Cell {...CELL} className={`${WIDE_ONLY} whitespace-nowrap`}>
      <Text className="legend-text">{row.label}</Text>
    </Table.Cell>
  );
  const amountCell = (row: ActivityRow) => (
    <MoneyCell {...CELL}>
      <Money amount={row.amount} tone="signed" plusSign />
    </MoneyCell>
  );

  const activityRow = (row: ActivityRow) => {
    if (row.kind === 'transaction') {
      const review = row.transaction.review_status;
      const flagged = review === transactionReviewStatus.enum.flagged;
      const needsReview = review !== transactionReviewStatus.enum.reviewed;
      return (
        <TableRow key={row.key}>
          {dayCell(row)}
          <Table.RowHeaderCell {...CELL} pl={{ initial: '4', sm: '4' }}>
            <RowLink to={transactionHref(row.transaction)}>{transactionName(row.transaction)}</RowLink>
            <Flex align="center" gap="2" wrap="wrap">
              <Text color="gray" weight="regular" className="note-text">
                <span className={PHONE_ONLY}>
                  {shortDate(row.day)} · {row.label}
                  {row.transaction.account_name ? ' · ' : ''}
                </span>
                {row.transaction.account_name}
              </Text>
              {needsReview && (
                <StatusDot tone={flagged ? 'red' : 'amber'} size="1">
                  {flagged ? 'Flagged' : 'Needs review'}
                </StatusDot>
              )}
            </Flex>
          </Table.RowHeaderCell>
          {eventCell(row)}
          {amountCell(row)}
          <ActionsCell {...LAST_CELL}>
            <TransactionRowButtons transaction={row.transaction} actions={rowActions} />
          </ActionsCell>
        </TableRow>
      );
    }
    return (
      <TableRow key={row.key}>
        {dayCell(row)}
        <Table.RowHeaderCell {...CELL} pl={{ initial: '4', sm: '4' }}>
          <Text weight="medium">{row.event.description || row.label}</Text>
          <Text as="div" color="gray" weight="regular" className="note-text">
            <span className={PHONE_ONLY}>
              {shortDate(row.day)} · {row.label}
              {row.event.periodName !== 'Unknown' ? ` · ${row.event.periodName}` : ''}
            </span>
            <span className={WIDE_ONLY}>
              {[
                row.event.periodName !== 'Unknown' && row.event.periodName,
                `recorded ${formatInstantDate(row.event.timestamp, 'en-US', MEDIUM_DATE)} by ${row.event.userName}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </Text>
        </Table.RowHeaderCell>
        {eventCell(row)}
        {amountCell(row)}
        <Table.Cell {...LAST_CELL} />
      </TableRow>
    );
  };

  // The failure itself is said once, where the history chart goes.
  const activityEmpty = transactionsError ? (
    <EmptyState bare compact level="none" title="The activity didn’t load" description="The transactions couldn’t be read: see the message above." />
  ) : isTransactionsLoading ? (
    <PageLoader label="Loading activity…" />
  ) : viewRows.length === 0 ? (
    <EmptyState
      bare
      compact
      level="none"
      title={activityView === 'budget' ? 'No budget changes in this range' : activityView === 'transactions' ? 'No transactions in this range' : 'No activity in this range'}
      description={`Nothing in the last ${chartRange.label}. Choose a longer range above.`}
    />
  ) : undefined;

  const side = (
    <>
      <KeyValueList title="Item">
        <KeyValueRow label="Kind" value={kindWords || '—'} />
        <KeyValueRow label="Category" value={categoryName ?? '—'} />
        <KeyValueRow label="Essential or optional" value={vocabularyLabel(BUDGET_PRIORITY_LABELS, budgetItem.priority) || '—'} />
        {merchantName && <KeyValueRow label="Merchant" value={merchantName} />}
        {budgetItem.default_budget_amount ? <KeyValueRow label="Monthly" value={<Money amount={budgetItem.default_budget_amount} />} /> : null}
        {budgetItem.recurring_payment_amount ? (
          <KeyValueRow label="Bill amount" value={<Money amount={budgetItem.recurring_payment_amount} />} />
        ) : null}
        {/* A frequency below 1 (one stored before the API refused it) is no schedule: such a
            bill isn't on the Bills page. */}
        {scheduledMonths !== null ? (
          <KeyValueRow label="Payment frequency" value={scheduledMonths === 1 ? 'Every month' : `Every ${scheduledMonths} months`} />
        ) : budgetItem.isbill ? (
          <KeyValueRow label="Payment frequency" value="None set" note="The Bills page doesn’t list it. Edit the bill to choose one." />
        ) : null}
        {/* The schedule's next due day, not its anchor (which may be long past). */}
        {budgetItem.recurring_next_payment_date && (
          <KeyValueRow label="Next payment" value={mediumDate(nextPayment ?? budgetItem.recurring_next_payment_date)} />
        )}
        {budgetItem.recurring_last_payment_date && <KeyValueRow label="Last payment" value={mediumDate(budgetItem.recurring_last_payment_date)} />}
        {budgetItem.rollover && budgetItem.rollover_starting_balance !== null && (
          <KeyValueRow
            label="Starting balance"
            value={
              <>
                <Money amount={budgetItem.rollover_starting_balance} />
                {budgetItem.rollover_starting_balance_date && ` (${mediumDate(budgetItem.rollover_starting_balance_date)})`}
              </>
            }
          />
        )}
        {budgetItem.rollover && target !== null && <KeyValueRow label="Target" value={<Money amount={target} />} />}
        {budgetItem.rollover && budgetItem.rollover_target_date && <KeyValueRow label="Target date" value={mediumDate(budgetItem.rollover_target_date)} />}
        {(icon || budgetItem.color) && (
          <KeyValueRow
            label="Icon and colour"
            value={
              <Flex as="span" display="inline-flex" align="center" gap="2">
                {icon && <icon.component size={16} aria-label={budgetItem.icon ?? undefined} />}
                {budgetItem.color && (
                  <Box
                    as="span"
                    display="inline-block"
                    width="12px"
                    height="12px"
                    className="rounded-[2px] border border-[var(--hairline)]"
                    title={budgetItem.color}
                    style={{ /* lint:guard colour: a swatch of the item's own colour */ backgroundColor: budgetItem.color }}
                  />
                )}
              </Flex>
            }
          />
        )}
      </KeyValueList>

      {tracksTarget && target !== null && current && (
        <SectionCard label="Toward the target" padded>
          <Flex direction="column" gap="3">
            <ProgressBar size="3" tone="gold" value={saved} max={target} over={false} label="Saved toward the target" />
            <KeyValueList density="compact">
              <KeyValueRow label="Saved so far" value={<Money amount={saved} />} />
              <KeyValueRow label="Target" value={<Money amount={target} />} />
              <KeyValueRow label="To go" value={<Money amount={toGo} />} />
              {pace && (
                <KeyValueRow label={`Expected by ${pace.day}`} value={<Money amount={pace.amount} />} tone={PACE[pace.status].tone} />
              )}
              <KeyValueRow label="Budgeted this month" value={<Money amount={current.calculated_budget} />} />
              {spentThisMonth > 0 && <KeyValueRow label="Spent this month" value={<Money amount={-spentThisMonth} />} tone="red" />}
              {current.calculated_transfers !== 0 && (
                <KeyValueRow label="Moved this month" value={<Money amount={current.calculated_transfers} tone="signed" plusSign />} />
              )}
            </KeyValueList>
          </Flex>
        </SectionCard>
      )}

      <Notice title="Automation">
        {rulesQuery.isLoading ? (
          'Loading matching rules…'
        ) : rulesQuery.isError ? (
          'The matching rules didn’t load. '
        ) : activeRules.length === 0 ? (
          'No matching rules yet: imported transactions are filed here by hand or by the agent. '
        ) : (
          <>
            {activeRules.length} matching {activeRules.length === 1 ? 'rule files' : 'rules file'} {ruleMerchants(activeRules) ?? 'matching transactions'} here
            automatically.{' '}
          </>
        )}
        {!rulesQuery.isLoading && (
          <TextLink asChild weight="medium" underline="always">
            <Link to={rulesHref}>{activeRules.length === 0 ? 'Add a rule' : 'Manage rules'}</Link>
          </TextLink>
        )}
      </Notice>

      {(budgetItem.description || budgetItem.notes) && (
        <SectionCard label="Notes" padded>
          <Flex direction="column" gap="2">
            {budgetItem.description && (
              <Text as="p" size="2">
                {budgetItem.description}
              </Text>
            )}
            {budgetItem.notes && (
              <Text as="p" size="2" color="gray" className="whitespace-pre-wrap">
                {budgetItem.notes}
              </Text>
            )}
          </Flex>
        </SectionCard>
      )}
    </>
  );

  return (
    <PageContainer>
      <PageHeader
        // A bill saved up for is an envelope in its figures and a bill by name.
        eyebrow={eyebrowText('Planning', budgetItem.isbill && kind === 'envelope' ? ITEM_KIND_LABELS.bill : ITEM_KIND_LABELS[kind])}
        title={budgetItem.name}
        subtitle={[budgetItem.expense_type, budgetItem.type?.toLowerCase(), categoryName !== budgetItem.expense_type && categoryName]
          .filter(Boolean)
          .join(' · ')}
        onBack={() => navigate(-1)}
        actions={
          <>
            {currentPeriodUuid && (
              <Button size="3" variant="soft" color="gray" onClick={() => setTransferOpen(true)}>
                Move money
              </Button>
            )}
            <Button size="3" variant="soft" color="gray" asChild>
              <Link to={rulesHref}>Rules</Link>
            </Button>
            <Button size="3" variant="soft" color="red" asChild>
              <Link to={deletePageHref([budgetItem.uuid])}>Delete…</Link>
            </Button>
            <Button size="3" asChild>
              <Link to={editHref}>Edit</Link>
            </Button>
          </>
        }
      />
      <PageStack>
        {historyError && <Notice tone="danger">{historyError}</Notice>}
        {transactionsError && <Notice tone="danger">{transactionsError}</Notice>}
        {band}
        <DetailLayout side={side}>
          {isEnvelope && historyQuery.data && <EnvelopeBalanceChart periods={envelopePeriods} target={target} />}
          {isEnvelope && historyQuery.isLoading && (
            <SectionCard label="Envelope balance, past 2 years" flush padded>
              <PageLoader label="Loading the balance history…" />
            </SectionCard>
          )}

          <SectionCard
            label={`Transaction history, last ${chartRange.label}`}
            flush
            padded
            aside={<FilterChoice label="Range" value={chartRange.key} onValueChange={setChartRangeKey} options={RANGE_CHOICES} />}
          >
            <Flex direction="column" gap="3">
              <Flex>
                <SegmentedControl.Root
                  value={chartView}
                  onValueChange={(value) => setChartView(value === 'date' ? 'date' : 'period')}
                  size="1"
                  aria-label="Chart the transactions by"
                >
                  <SegmentedControl.Item value="period">By budget period</SegmentedControl.Item>
                  <SegmentedControl.Item value="date">By transaction date</SegmentedControl.Item>
                </SegmentedControl.Root>
              </Flex>
              {chartView === 'date' ? (
                transactionsError ? (
                  <EmptyState bare compact level="none" title="The transactions didn’t load" description="They couldn’t be read: see the message above." />
                ) : isTransactionsLoading ? (
                  <PageLoader label="Loading transactions…" />
                ) : dateHistory.some((point) => point.total > 0) ? (
                  <TransactionDateChart points={dateHistory} bucket={chartRange.bucket} title={`Transactions by date, last ${chartRange.label}`} />
                ) : (
                  <EmptyState bare compact level="none" title="No transactions in this range" description="Choose a longer range to look further back." />
                )
              ) : historyError ? (
              <EmptyState bare compact level="none" title="The budget periods didn’t load" description="The item’s figures couldn’t be read: see the message above." />
            ) : historyQuery.isLoading ? (
              <PageLoader label="Loading the budget periods…" />
            ) : historyData.length > 0 ? (
              <ChartFigure
                title={`Transactions by budget period, last ${chartRange.label}`}
                summary={historySummary}
                columns={['Budget period', 'Total']}
                rows={historyData.map((row) => [row.name, ledgerMoney(row.total)])}
              >
                <Box height="240px">
                  <ResponsiveBar
                    data={historyData}
                    keys={['total']}
                    indexBy="period"
                    margin={{ top: 12, right: 12, bottom: 44, left: 56 }}
                    padding={0.25}
                    valueScale={{ type: 'linear' }}
                    indexScale={{ type: 'band', round: true }}
                    colors={chart.accent}
                    enableGridY
                    gridYValues={4}
                    layers={[
                      'grid',
                      'axes',
                      'bars',
                      'markers',
                      'legends',
                      'annotations',
                      // The trend across the buckets, dashed.
                      ({ bars, yScale }: BarCustomLayerProps<PeriodTotal>) => {
                        const first = bars[0];
                        const last = bars[bars.length - 1];
                        if (!trend || !first || !last) return null;
                        return (
                          <line
                            x1={first.x + first.width / 2}
                            y1={yScale(trend.start)}
                            x2={last.x + last.width / 2}
                            y2={yScale(trend.end)}
                            stroke={chart.warning}
                            strokeWidth={2}
                            strokeDasharray="5,5"
                            opacity={0.8}
                          />
                        );
                      },
                    ]}
                    axisTop={null}
                    axisRight={null}
                    axisBottom={{
                      tickSize: 0,
                      tickPadding: 8,
                      tickRotation: historyData.length > 5 ? -45 : 0,
                      format: (value) => periodLabels.get(String(value)) ?? '',
                    }}
                    axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
                    enableLabel={false}
                    theme={chart.nivo}
                    tooltip={({ value, indexValue }) => <ChartTooltip value={ledgerMoney(Number(value))} label={periodNames.get(String(indexValue)) ?? ''} />}
                  />
                </Box>
              </ChartFigure>
            ) : (
              <EmptyState bare compact level="none" title="No budget periods in this range" description="Choose a longer range to look further back." />
              )}
            </Flex>
          </SectionCard>

          {merchantTotals.length > 0 && (
            <ChartFigure
              card
              title={kind === 'income' ? 'Received by merchant' : 'Spending by merchant'}
              note={`Last ${chartRange.label}`}
              summary={merchantSummary}
              columns={['Merchant', kind === 'income' ? 'Received' : 'Spent']}
              rows={merchantTotals.map((merchant) => [merchant.name, ledgerMoney(merchant.value)])}
            >
              <AllocationBar legend="list" size="2" label="Spending by merchant" segments={merchantShares(merchantTotals)} />
            </ChartFigure>
          )}

          <RecordDocumentsCard kind="budget_item" recordUuid={budgetItem.uuid} confirmAsync={confirmAsync} />

          <TableCard
            title="Activity"
            note={activityNote}
            minWidth="0"
            toolbar={
              <>
                <FilterBar variant="row" label="Activity shown">
                  <FilterChoice label="Show" shape="square" value={activityView} onValueChange={setActivityView} options={ACTIVITY_VIEWS} />
                </FilterBar>
                {eventsQuery.isError && (
                  <Box px="4" py="3" className="border-b border-[var(--hairline)]">
                    <Notice tone="warn">The budget changes didn’t load, so this list has the transactions only.</Notice>
                  </Box>
                )}
              </>
            }
            empty={activityEmpty}
            footer={
              viewRows.length > 0 && !activityEmpty ? (
                <SharedPagination
                  variant="footer"
                  currentPage={activityPage}
                  totalPages={activityPages}
                  totalItems={viewRows.length}
                  itemsPerPage={activityPerPage}
                  onPageChange={setActivityPage}
                  itemLabel="entries"
                  // The picker whenever the size could change what shows, so a choice can be taken back.
                  {...(viewRows.length > SMALLEST_TRANSACTION_PAGE_SIZE
                    ? { pageSizeOptions: TRANSACTION_PAGE_SIZES, onItemsPerPageChange: setActivityPerPage }
                    : {})}
                />
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell {...FIRST_CELL} className={WIDE_ONLY}>
                  Date
                </Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell {...CELL} pl={{ initial: '4', sm: '4' }}>
                  Description
                </Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell {...CELL} className={WIDE_ONLY}>
                  Event
                </Table.ColumnHeaderCell>
                <MoneyHeaderCell {...CELL}>Amount</MoneyHeaderCell>
                <ActionsHeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>{pageRows.map(activityRow)}</Table.Body>
          </TableCard>

        </DetailLayout>
      </PageStack>

      {rowActions.dialog}
      <ConfirmationDialog {...dialogProps} />

      {currentPeriodUuid && (
        <BudgetTransferModal
          isOpen={transferOpen && !periodItemsQuery.isLoading}
          onClose={() => setTransferOpen(false)}
          budgetPeriodItems={periodItems}
          {...(ownPeriodItem ? { selectedItemId: ownPeriodItem.id } : {})}
          periodUuid={currentPeriodUuid}
          onSuccess={() => void queryClient.invalidateQueries({ queryKey: budgetKeys.all })}
        />
      )}
    </PageContainer>
  );
};

export default ViewBudgetItemPage;
