import React, { useMemo, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router-dom';
import { useForm, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { Badge, Box, Button, Dialog, Flex, Heading, Link, Select, Table, Text } from '@radix-ui/themes';
import { ResponsiveBar } from '@nivo/bar';
import toast from 'react-hot-toast';
import { TAG_DEEPEST_LEVEL, tagWriteSchema } from '@nuggets/shared';
import {
  tagKeys,
  useCreateTagMutation,
  useTagBreakdownQuery,
  useTagQuery,
  useTagSummaryQuery,
  useTagTimeseriesQuery,
  useTagTransactionsQuery,
  useTagsQuery,
} from '../hooks/queries';
import type { Tag } from '../services/api/types';
import { getIconByName } from '../utils/iconCatalog';
import { centsOf, centsToAmount } from '../utils/currency';
import { useChartTheme } from '../hooks/useChartTheme';
import { useOpenTransactionEdit } from '../hooks/useOpenTransactionEdit';
import { useTransactionListContext } from '../hooks/useTransactionListContext';
import { useFormReset } from '../hooks/useFormReset';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { usePageInRange } from '../hooks/usePageInRange';
import { SMALLEST_TRANSACTION_PAGE_SIZE, TRANSACTION_PAGE_SIZES, useTransactionPageSize } from '../hooks/useTransactionPageSize';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { CHART_RANGE_OPTIONS, getBucketAxisLegend, getChartRangeOption, getStartOfWeek, type ChartRangeOption } from '../utils/chartRanges';
import { formatCalendarDate, formatInstantDate, parseCalendarDate, toCalendarDateString } from '../utils/dateUtils';
import { apiErrorMessage, errorStatus } from '../utils/errors';
import { logger } from '../utils/logger';
import { EMPTY_LIST } from '../utils/emptyList';
import { createDefaultTagForm, type TagFormData } from '../types/forms';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import StatBand, { Stat } from '../components/StatBand';
import DetailLayout from '../components/DetailLayout';
import SectionCard from '../components/SectionCard';
import ChartFigure from '../components/ChartFigure';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import KeyValueList from '../components/KeyValueList';
import Notice from '../components/Notice';
import NuggetSpinner from '../components/NuggetSpinner';
import RadixTransactionTable from '../components/RadixTransactionTable';
import SharedPagination from '../components/SharedPagination';
import TagFormFields from '../components/forms/TagFormFields';
import FormActions from '../components/FormActions';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { useBreadcrumb } from '../components/shell/pageChrome';
import { rowClick } from '../components/StretchedLink';
import { SMALL_TEXT, scaled } from '../components/templateStyles';

/** The chart opens on a year of months, as the design draws it. */
const DEFAULT_RANGE_KEY = '12m';
/** The chart's height beside a breakdown, and where it is the main column's only block. */
const CHART_HEIGHT = { withBreakdown: '200px', alone: '300px' } as const;

/** The Add child tag dialog's check: POST /api/tags' own schema, on the values as typed. */
const tagFormResolver = zodResolver(tagWriteSchema, undefined, { raw: true }) as unknown as Resolver<TagFormData>;

/** One bar of the chart: a day, a week or a month of the tag's transactions. */
interface ChartBar {
  /** The bucket's first day ('YYYY-MM-DD'): the bar's key. */
  key: string;
  /** Its name in the tooltip and the data table ("Nov 2026", "Nov 9"). */
  label: string;
  /** Its name under the axis ("Nov"). */
  tick: string;
  spent: number;
  received: number;
  [key: string]: string | number; // nivo's datum
}

/** The local calendar day `days` after `date`. */
const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

/**
 * The first day of each bar a range draws, oldest first, ending with the bar today falls in.
 * Months are whole calendar months (12 months is this month and the 11 before it), weeks start
 * on Sunday as the server's do, and a day range ends today.
 */
export function chartBucketStarts(range: ChartRangeOption, today: string): string[] {
  const now = parseCalendarDate(today);
  if (Number.isNaN(now.getTime())) return [];
  const starts: Date[] = [];
  if (range.bucket === 'month') {
    const months = range.months ?? 12;
    for (let back = months - 1; back >= 0; back--) starts.push(new Date(now.getFullYear(), now.getMonth() - back, 1));
  } else if (range.bucket === 'week') {
    const from = getStartOfWeek(new Date(now.getFullYear(), now.getMonth() - (range.months ?? 3), now.getDate()));
    for (let day = from; day <= now; day = addDays(day, 7)) starts.push(day);
  } else {
    const days = range.days ?? 30;
    for (let back = days - 1; back >= 0; back--) starts.push(addDays(now, -back));
  }
  return starts.map(toCalendarDateString);
}

/**
 * Each part's share of the whole in tenths of a percent, adding up to exactly 1000 (100.0%):
 * the shares are rounded down and the tenths left over go to the parts that lost the most, the
 * earlier part first on a tie. All zero when there is nothing to share.
 */
export function sharesOfWhole(parts: readonly number[]): number[] {
  const total = parts.reduce((sum, part) => sum + part, 0);
  if (total <= 0) return parts.map(() => 0);
  const exact = parts.map((part) => (part * 1000) / total);
  const shares = exact.map(Math.floor);
  const left = 1000 - shares.reduce((sum, share) => sum + share, 0);
  exact
    .map((value, at) => ({ at, lost: value - Math.floor(value) }))
    .sort((a, b) => b.lost - a.lost || a.at - b.at)
    .slice(0, left)
    .forEach(({ at }) => {
      shares[at] = (shares[at] ?? 0) + 1;
    });
  return shares;
}

/** Tenths of a percent as text: 875 is "87.5%". */
const percentText = (tenths: number) => `${(tenths / 10).toFixed(1)}%`;

/** The tag's ancestors, top-level first, read from the ledger's tags. */
function ancestorsOf(tag: Tag, tags: readonly Tag[]): Tag[] {
  const byId = new Map(tags.map((each) => [each.id, each]));
  const chain: Tag[] = [];
  for (let parent = tag.parent_id === null ? undefined : byId.get(tag.parent_id); parent && chain.length < 8; ) {
    chain.unshift(parent);
    parent = parent.parent_id === null ? undefined : byId.get(parent.parent_id);
  }
  return chain;
}

const ViewTagPage: React.FC = () => {
  const { tagUuid } = useParams<{ tagUuid: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const chart = useChartTheme();
  const narrow = useMediaQuery('(max-width: 519px)');
  const openTransactionEdit = useOpenTransactionEdit();

  // The chart's and the breakdown's range: 12 months of monthly bars unless another is picked.
  const [chartRangeKey, setChartRangeKey] = useState<string>(DEFAULT_RANGE_KEY);
  const chartRange = getChartRangeOption(chartRangeKey);
  // "This year" and "this month" are the household's, as the server's app_today() reads them
  // (the browser's day while the setting loads).
  const { today } = useHouseholdToday();
  const bucketStarts = useMemo(() => chartBucketStarts(chartRange, today), [chartRange, today]);
  const rangeStartDate = bucketStarts[0] ?? today;

  // The rows ticked for the table's bulk actions: those of the page shown, of this tag.
  const [selection, setSelection] = useState<{ tag: string | undefined; rows: Set<string> }>(() => ({ tag: tagUuid, rows: new Set() }));
  const selected = useMemo(() => (selection.tag === tagUuid ? selection.rows : new Set<string>()), [selection, tagUuid]);
  const clearSelection = () => setSelection({ tag: tagUuid, rows: new Set() });

  // The transactions' page. It starts over when the route moves to another tag.
  const [paging, setPaging] = useState<{ tag: string | undefined; page: number }>({ tag: tagUuid, page: 1 });
  const currentPage = paging.tag === tagUuid ? paging.page : 1;
  const setCurrentPage = (page: number) => {
    setPaging({ tag: tagUuid, page });
    clearSelection();
  };

  const [addChildOpen, setAddChildOpen] = useState(false);

  // The tag, its place among the ledger's tags, and its all-time totals.
  const { data: tag = null, isLoading, isError, error, refetch, isFetching } = useTagQuery(tagUuid);
  const { data: tags = EMPTY_LIST } = useTagsQuery();
  const { data: summary } = useTagSummaryQuery(tagUuid);

  // The band: this calendar year and this calendar month, split by direct sub-tag.
  const year = today.slice(0, 4);
  const monthStart = `${today.slice(0, 7)}-01`;
  const monthEnd = useMemo(() => {
    const first = parseCalendarDate(monthStart);
    return Number.isNaN(first.getTime()) ? today : toCalendarDateString(new Date(first.getFullYear(), first.getMonth() + 1, 0));
  }, [monthStart, today]);
  const quiet = { meta: { suppressErrorToast: true } };
  const yearQuery = useTagBreakdownQuery(tagUuid, { start_date: `${year}-01-01`, end_date: `${year}-12-31` }, quiet);
  const monthQuery = useTagBreakdownQuery(tagUuid, { start_date: monthStart, end_date: monthEnd }, quiet);

  // Spent and received per bar, summed in the database for the range shown.
  const chartSeriesQuery = useTagTimeseriesQuery(tagUuid, { start_date: rangeStartDate, bucket: chartRange.bucket });
  const isChartLoading = chartSeriesQuery.isLoading;
  const bars = useMemo<ChartBar[]>(() => {
    const byStart = new Map((chartSeriesQuery.data?.series ?? []).map((row) => [row.bucket_date, row]));
    const monthly = chartRange.bucket === 'month';
    const withYear = monthly && bucketStarts.length > 12;
    return bucketStarts.map((start) => {
      const row = byStart.get(start);
      return {
        key: start,
        label: formatCalendarDate(start, 'en-US', monthly ? { month: 'short', year: 'numeric' } : { month: 'short', day: 'numeric' }),
        tick: formatCalendarDate(
          start,
          'en-US',
          monthly ? (withYear ? { month: 'short', year: '2-digit' } : { month: 'short' }) : { month: 'short', day: 'numeric' },
        ),
        spent: row?.expenses ?? 0,
        received: row?.income ?? 0,
      };
    });
  }, [chartSeriesQuery.data, chartRange, bucketStarts]);
  const spent = centsToAmount(bars.reduce((sum, bar) => sum + centsOf(bar.spent), 0));
  const received = centsToAmount(bars.reduce((sum, bar) => sum + centsOf(bar.received), 0));
  const hasReceived = received > 0;
  const hasActivity = spent > 0 || hasReceived;
  const bucketWord = getBucketAxisLegend(chartRange.bucket).toLowerCase();
  const chartTitle = hasReceived ? `Spent and received by ${bucketWord}` : `Spending by ${bucketWord}`;
  const chartSummary = !hasActivity
    ? `No transactions in the last ${chartRange.label}.`
    : hasReceived
      ? `${ledgerMoney(spent)} spent and ${ledgerMoney(received)} received in the last ${chartRange.label}.`
      : `${ledgerMoney(spent)} spent in the last ${chartRange.label}.`;
  // A dozen names fit under the bars (half that on a phone); a longer range names every few.
  const tickEvery = Math.max(1, Math.ceil(bars.length / (narrow ? 6 : 12)));
  const tickKeys = bars.filter((_, at) => (bars.length - 1 - at) % tickEvery === 0).map((bar) => bar.key);
  const barByKey = useMemo(() => new Map(bars.map((bar) => [bar.key, bar])), [bars]);
  /** The bars are named by month alone ("Nov"), which fits under any of them. */
  const plainMonths = chartRange.bucket === 'month' && bucketStarts.length <= 12;

  // The breakdown over the chart's range: every direct sub-tag, then the tag's own transactions.
  const breakdownQuery = useTagBreakdownQuery(tagUuid, { start_date: rangeStartDate }, quiet);
  const children = useMemo(
    () =>
      tag
        ? tags
            .filter((each) => each.parent_id === tag.id)
            .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name))
        : [],
    [tag, tags],
  );
  const breakdown = useMemo(() => {
    const slices = breakdownQuery.data?.breakdown ?? [];
    const sliceOf = new Map(slices.filter((slice) => !slice.is_parent).map((slice) => [slice.uuid, slice]));
    const own = slices.find((slice) => slice.is_parent);
    // A sub-tag the list doesn't have yet (just added elsewhere) still shows, from its slice.
    const listed = new Set(children.map((child) => child.uuid));
    const rows = [
      ...children.map((child) => ({ uuid: child.uuid, name: child.name, color: child.color, to: `/tags/${child.uuid}`, slice: sliceOf.get(child.uuid) })),
      ...slices
        .filter((slice) => !slice.is_parent && !listed.has(slice.uuid))
        .map((slice) => ({ uuid: slice.uuid, name: slice.name, color: slice.color, to: `/tags/${slice.uuid}`, slice })),
      ...(own ? [{ uuid: own.uuid, name: `${own.name} (direct)`, color: own.color, to: null, slice: own }] : []),
    ].map((row) => ({
      ...row,
      // Whole cents: nets of -0.10, -0.20 and +0.30 are 0, not -5.6e-17.
      netCents: centsOf(row.slice?.net ?? 0),
      count: row.slice?.count ?? 0,
    }));
    // A share is of the amounts' sizes, so a sub-tag that is net received still has one.
    const shares = sharesOfWhole(rows.map((row) => Math.abs(row.netCents)));
    return {
      rows: rows.map((row, at) => ({ ...row, share: shares[at] ?? 0 })),
      totalCents: rows.reduce((sum, row) => sum + row.netCents, 0),
      shared: shares.some((share) => share > 0),
    };
  }, [breakdownQuery.data, children]);

  // One page of the tag's transactions, of the rows per page this browser chose.
  const [transactionsPerPage, setTransactionsPerPage] = useTransactionPageSize();
  const txListQuery = useTagTransactionsQuery(tagUuid, { limit: transactionsPerPage, offset: (currentPage - 1) * transactionsPerPage });
  const transactions = txListQuery.data?.transactions ?? EMPTY_LIST;
  const totalTransactions = txListQuery.data?.total ?? 0;
  const totalPages = Math.ceil(totalTransactions / transactionsPerPage);
  usePageInRange(currentPage, txListQuery.data && !txListQuery.isFetching ? totalPages : undefined, setCurrentPage);
  // A transaction opened from this list steps to its neighbours among the tag's (its whole
  // list: the page asks for no range). The page isn't in the address, so Back opens it at its first.
  useTransactionListContext(useMemo(() => (tagUuid ? {} : null), [tagUuid]), { tagUuid });

  // The breadcrumb: … / Tags / the tag's parents / this tag.
  const ancestors = useMemo(() => (tag ? ancestorsOf(tag, tags) : []), [tag, tags]);
  const parentCrumbs =
    ancestors.length > 0
      ? ancestors.map((each) => ({ label: each.name, to: `/tags/${each.uuid}` }))
      : tag?.parent_uuid && tag.parent_name
        ? [{ label: tag.parent_name, to: `/tags/${tag.parent_uuid}` }]
        : [];
  useBreadcrumb(parentCrumbs);

  // Add child tag: the Tags page's own fields, starting under this tag.
  const createTagMutation = useCreateTagMutation();
  const {
    control,
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<TagFormData>({ defaultValues: createDefaultTagForm(tag?.id ?? null), resolver: tagFormResolver });
  useFormReset(reset, createDefaultTagForm(tag?.id ?? null), [addChildOpen, tag?.id]);
  const addChild = async (form: TagFormData) => {
    try {
      await createTagMutation.mutateAsync(form);
      toast.success('Tag added');
      setAddChildOpen(false);
    } catch (err) {
      logger.error({ err }, 'Failed to create tag');
      toast.error(apiErrorMessage(err, "The tag wasn't added."));
    }
  };

  if (isLoading) {
    return (
      <PageContainer>
        <PageLoader label="Loading tag…" />
      </PageContainer>
    );
  }

  if (isError && errorStatus(error) !== 404) {
    return (
      <PageContainer>
        <LoadError
          title="This tag didn't load"
          message="Its details didn't arrive. Try again, or go back to Tags."
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      </PageContainer>
    );
  }

  if (isError || !tag) {
    return (
      <PageContainer>
        <PageHeader eyebrow="Ledger · Tag" title="Tag not found" backPath="/tags" backLabel="Back to tags" />
        <EmptyState
          title="Tag not found"
          description="It may have been deleted, or it belongs to another ledger."
          action={
            <Button asChild variant="soft" color="gray">
              <RouterLink to="/tags">Back to tags</RouterLink>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  // The band's figures, in whole cents.
  const totalsOf = (slices: readonly { net: number; count: number }[] | undefined) =>
    slices
      ? { net: centsToAmount(slices.reduce((sum, slice) => sum + centsOf(slice.net), 0)), count: slices.reduce((sum, slice) => sum + slice.count, 0) }
      : null;
  const yearTotals = totalsOf(yearQuery.data?.breakdown);
  const monthTotals = totalsOf(monthQuery.data?.breakdown);
  const largest = (yearQuery.data?.breakdown ?? [])
    .filter((slice) => !slice.is_parent)
    .reduce<{ name: string; net: number; value: number } | null>((most, slice) => (most === null || slice.value > most.value ? slice : most), null);
  const childCount = tag.child_count ?? children.length;
  const countNote = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'transaction' : 'transactions'}`;

  const root = ancestors[0] ?? tag;
  const directParent = ancestors[ancestors.length - 1];
  const icon = getIconByName(tag.icon);
  const TagIcon = icon?.component;
  const mayAddChild = tag.level < TAG_DEEPEST_LEVEL;
  const hasBreakdown = childCount > 0 || children.length > 0;

  const chartHeight = hasBreakdown ? CHART_HEIGHT.withBreakdown : CHART_HEIGHT.alone;
  // Where the tag shows in the money-flow report. Beside the breakdown, or under the chart of a
  // tag that has none, so the two columns end near each other.
  const namespaceNotice = (
    <Notice>
      {root.is_report_root ? (
        <>
          {root.id === tag.id ? 'Use this tag as a namespace in ' : `This tag is in the ${root.name} namespace. Open `}
          <Link asChild underline="always">
            <RouterLink to={`/reports/sankey/${root.uuid}`}>Reports → Money flow</RouterLink>
          </Link>{' '}
          to see where its money went.
        </>
      ) : (
        <>
          {root.id === tag.id ? 'Make this tag' : `Make ${root.name}`} a report namespace (Edit tag) to follow its money in Reports → Money
          flow.
        </>
      )}
    </Notice>
  );

  const refreshFigures = () => void queryClient.invalidateQueries({ queryKey: tagKeys.detail(tag.uuid) });
  const toggleSelected = (transactionUuid: string) => {
    const rows = new Set(selected);
    if (!rows.delete(transactionUuid)) rows.add(transactionUuid);
    setSelection({ tag: tagUuid, rows });
  };
  // The heading's box: every row of the page shown, or none when they all are already.
  const toggleAll = () =>
    setSelection({
      tag: tagUuid,
      rows: transactions.length > 0 && transactions.every((each) => selected.has(each.uuid)) ? new Set() : new Set(transactions.map((each) => each.uuid)),
    });

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Ledger · Tag"
        title={tag.name}
        subtitle={tag.description || (tag.is_report_root ? 'A report namespace. Child tags roll up into it.' : undefined)}
        backPath="/tags"
        backLabel="Back to tags"
        {...(tag.is_active === false ? { badge: <Badge color="gray">Inactive</Badge> } : {})}
        actions={
          <>
            <Button size="3" variant="soft" color="gray" onClick={() => navigate(`/tags?edit=${tag.uuid}`)}>
              Edit tag
            </Button>
            <Button
              size="3"
              onClick={() => setAddChildOpen(true)}
              disabled={!mayAddChild}
              {...(mayAddChild ? {} : { title: 'Tags go four levels deep: this one takes no child.' })}
            >
              Add child tag
            </Button>
          </>
        }
      />
      <PageStack>
        <StatBand label={`${tag.name} at a glance`}>
          <Stat
            lead
            label="This year"
            value={<Money amount={yearTotals?.net} />}
            note={yearTotals ? (childCount > 0 ? `Across ${childCount} child ${childCount === 1 ? 'tag' : 'tags'}` : countNote(yearTotals.count)) : undefined}
          />
          <Stat label="This month" value={<Money amount={monthTotals?.net} />} note={monthTotals ? countNote(monthTotals.count) : undefined} />
          {largest ? (
            <Stat label="Largest" labelTone="gold" tone="gold" value={largest.name} note={<><Money amount={largest.net} /> this year</>} />
          ) : (
            <Stat
              label="All time"
              labelTone="gold"
              tone="gold"
              value={<Money amount={summary?.total_amount} />}
              note={summary ? countNote(summary.transaction_count) : undefined}
            />
          )}
        </StatBand>

        <DetailLayout
          side={
            <>
              <KeyValueList
                title="About this tag"
                items={[
                  {
                    label: 'Parent',
                    value: directParent ? (
                      <Link asChild underline="always">
                        <RouterLink to={`/tags/${directParent.uuid}`}>{directParent.name}</RouterLink>
                      </Link>
                    ) : tag.parent_uuid && tag.parent_name ? (
                      <Link asChild underline="always">
                        <RouterLink to={`/tags/${tag.parent_uuid}`}>{tag.parent_name}</RouterLink>
                      </Link>
                    ) : (
                      '—'
                    ),
                  },
                  {
                    label: 'Report namespace',
                    value: tag.is_report_root ? 'Yes' : root.id !== tag.id && root.is_report_root ? `In ${root.name}` : 'No',
                  },
                  { label: 'Active', value: tag.is_active === false ? 'No' : 'Yes' },
                  ...(TagIcon
                    ? [
                        {
                          label: 'Icon',
                          value: (
                            <Flex asChild align="center" justify="end">
                              <span>
                                {/* The tag's own colour, as its rows and pickers show it. */}
                                {tag.color ? (
                                  <TagIcon size={18} aria-label={icon?.name ?? 'Tag icon'} style={{ /* lint:guard colour: the tag's own colour */ color: tag.color }} />
                                ) : (
                                  <TagIcon size={18} aria-label={icon?.name ?? 'Tag icon'} />
                                )}
                              </span>
                            </Flex>
                          ),
                        },
                      ]
                    : []),
                  { label: 'Created', value: formatInstantDate(tag.created_at, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' }) || '—' },
                ]}
              />
              <KeyValueList
                title="All time"
                items={[
                  { label: 'Transactions', value: summary ? summary.transaction_count.toLocaleString() : '—' },
                  { label: 'Received', value: <Money amount={summary?.income_amount} />, ...(summary && summary.income_amount > 0 ? { tone: 'green' as const } : {}) },
                  { label: 'Spent', value: <Money amount={summary ? -Math.abs(summary.expense_amount) : undefined} tone="negative" /> },
                  { label: 'Net', value: <Money amount={summary?.total_amount} tone="negative" />, total: true },
                ]}
              />
              {hasBreakdown && namespaceNotice}
            </>
          }
        >
          <SectionCard
            label={chartTitle}
            flush
            padded
            aside={
              <Select.Root value={chartRange.key} onValueChange={setChartRangeKey} size="1">
                <Select.Trigger variant="ghost" color="gray" aria-label="Chart range" />
                <Select.Content position="popper" align="end">
                  {CHART_RANGE_OPTIONS.map((option) => (
                    <Select.Item key={option.key} value={option.key}>
                      Last {option.label}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select.Root>
            }
          >
            {isChartLoading ? (
              <Flex align="center" justify="center" height={chartHeight}>
                <NuggetSpinner size={40} />
              </Flex>
            ) : (
              <ChartFigure
                title={`${chartTitle}, last ${chartRange.label}`}
                summary={chartSummary}
                columns={[getBucketAxisLegend(chartRange.bucket), 'Spent', ...(hasReceived ? ['Received'] : [])]}
                rows={
                  hasActivity
                    ? bars.map((bar) => [
                        bar.label,
                        <Money key="spent" amount={bar.spent} />,
                        ...(hasReceived ? [<Money key="received" amount={bar.received} />] : []),
                      ])
                    : []
                }
              >
                <Box height={chartHeight}>
                  <ResponsiveBar
                    data={bars}
                    keys={hasReceived ? ['spent', 'received'] : ['spent']}
                    indexBy="key"
                    groupMode="grouped"
                    // A day's or a dated month's name is wider than its bar: room for the last one.
                    margin={{ top: 8, right: plainMonths ? 0 : 18, bottom: 28, left: 52 }}
                    padding={bars.length > 16 ? 0.2 : 0.1}
                    innerPadding={1}
                    valueScale={{ type: 'linear' }}
                    // Navy bars (gold on navy), the bar today is in picked out; money in is green.
                    colors={(bar) =>
                      bar.id === 'received' ? chart.positive : bar.index === bars.length - 1 ? (chart.series[1] ?? chart.accent) : chart.accent
                    }
                    borderRadius={2}
                    enableLabel={false}
                    enableGridY
                    gridYValues={4}
                    axisLeft={{ tickSize: 0, tickPadding: 8, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
                    axisBottom={{ tickSize: 0, tickPadding: 8, tickValues: tickKeys, format: (key) => barByKey.get(String(key))?.tick ?? '' }}
                    theme={chart.nivo}
                    tooltip={({ id, value, indexValue }) => (
                      <Box px="3" py="2" className="whitespace-nowrap rounded-[var(--radius-3)] bg-[var(--color-panel-solid)] border border-[var(--gray-6)] text-[var(--gray-12)]">
                        <Text as="div" size="1" weight="bold">
                          {barByKey.get(String(indexValue))?.label ?? indexValue}
                        </Text>
                        <Text as="div" size="1">
                          {id === 'received' ? 'Received' : 'Spent'}: {ledgerMoney(value)}
                        </Text>
                      </Box>
                    )}
                  />
                </Box>
              </ChartFigure>
            )}
          </SectionCard>

          {!hasBreakdown && namespaceNotice}
          {hasBreakdown && (
            <TableCard
              title="Breakdown"
              note={`Net by child tag, last ${chartRange.label}`}
              minWidth="320px"
              empty={
                breakdown.rows.length === 0 ? (
                  <EmptyState bare compact level="none" title="No child tags yet" description="Add a child tag to split this tag's money." />
                ) : undefined
              }
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Child tag</Table.ColumnHeaderCell>
                  <MoneyHeaderCell>Amount</MoneyHeaderCell>
                  <MoneyHeaderCell>% of total</MoneyHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {breakdown.rows.map((row) => (
                  <TableRow key={row.uuid} {...(row.to ? { onClick: rowClick(() => navigate(row.to)), className: 'cursor-pointer' } : {})}>
                    <Table.RowHeaderCell>
                      <Flex align="center" gap="2">
                        {row.color && (
                          <Box
                            width="10px"
                            height="10px"
                            flexShrink="0"
                            className="rounded-[2px]"
                            aria-hidden="true"
                            style={{ /* lint:guard colour: the tag's own colour */ backgroundColor: row.color }}
                          />
                        )}
                        {row.to ? (
                          <RowLink to={row.to}>{row.name}</RowLink>
                        ) : (
                          <Text weight="medium">{row.name}</Text>
                        )}
                      </Flex>
                    </Table.RowHeaderCell>
                    <MoneyCell>{row.count > 0 ? <Money amount={centsToAmount(row.netCents)} tone="negative" /> : <Text color="gray">—</Text>}</MoneyCell>
                    <Table.Cell justify="end">
                      <Text color="gray">{row.count > 0 ? percentText(row.share) : '—'}</Text>
                    </Table.Cell>
                  </TableRow>
                ))}
                <Table.Row>
                  <Table.RowHeaderCell>
                    <Text weight="bold">Total</Text>
                  </Table.RowHeaderCell>
                  <MoneyCell>
                    <Text weight="bold">
                      <Money amount={centsToAmount(breakdown.totalCents)} tone="negative" />
                    </Text>
                  </MoneyCell>
                  <Table.Cell justify="end">
                    <Text weight="bold">{breakdown.shared ? '100%' : '—'}</Text>
                  </Table.Cell>
                </Table.Row>
              </Table.Body>
            </TableCard>
          )}

        </DetailLayout>

        {/* Under both columns: the shared table has more columns than the main one holds. */}
        <RadixTransactionTable
          label={`Transactions tagged ${tag.name}`}
          transactions={transactions}
          loading={txListQuery.isLoading}
          onTransactionClick={openTransactionEdit}
          showCheckboxes={true}
          selectedTransactions={selected}
          onTransactionSelect={toggleSelected}
          onSelectAll={toggleAll}
          onClearSelection={clearSelection}
          // A quick action can change what the tag holds: its figures, chart and list reload in place.
          onTransactionUpdated={refreshFigures}
          // The card's title bar, as a TableCard draws one.
          toolbar={
            <Flex
              align="center"
              justify="between"
              gap="3"
              wrap="wrap"
              px={scaled(18)}
              py={scaled(14)}
              className="bg-[var(--surface-subtle)] border-b border-[var(--hairline)]"
            >
              <Heading as="h2" color="gray" className="caps-label">
                Transactions
              </Heading>
              <Text color="gray" className={SMALL_TEXT}>
                {totalTransactions.toLocaleString()} total
              </Text>
            </Flex>
          }
          emptyState={
            <EmptyState
              bare
              compact
              level="none"
              title="No transactions carry this tag"
              description="Tag a transaction, or a budget item whose transactions should carry it."
            />
          }
          footer={
            // Whenever the size could change what shows, so a choice can be taken back.
            totalTransactions > SMALLEST_TRANSACTION_PAGE_SIZE ? (
              <SharedPagination
                variant="footer"
                currentPage={currentPage}
                totalPages={totalPages}
                totalItems={totalTransactions}
                itemsPerPage={transactionsPerPage}
                onPageChange={setCurrentPage}
                itemLabel="transactions"
                pageSizeOptions={TRANSACTION_PAGE_SIZES}
                onItemsPerPageChange={setTransactionsPerPage}
              />
            ) : undefined
          }
        />
      </PageStack>

      <Dialog.Root open={addChildOpen} onOpenChange={setAddChildOpen}>
        <Dialog.Content maxWidth="500px">
          <Dialog.Title>Add child tag</Dialog.Title>
          <Dialog.Description size="2" color="gray" mb="4">
            A new tag under {tag.name}. Its transactions count toward {tag.name} too.
          </Dialog.Description>
          <form noValidate onSubmit={handleSubmit(addChild)}>
            <TagFormFields
              idPrefix="add-child-tag"
              control={control}
              register={register}
              errors={errors}
              // Tags go four levels deep: none below the deepest.
              parents={tags.filter((each) => each.level < TAG_DEEPEST_LEVEL)}
              offerTop
            />
            <Box mt="4">
              <FormActions>
                <Dialog.Close>
                  <Button type="button" size="3" variant="soft" color="gray">
                    Cancel
                  </Button>
                </Dialog.Close>
                <Button type="submit" size="3" disabled={createTagMutation.isPending}>
                  {createTagMutation.isPending ? 'Adding…' : 'Add tag'}
                </Button>
              </FormActions>
            </Box>
          </form>
        </Dialog.Content>
      </Dialog.Root>
    </PageContainer>
  );
};

export default ViewTagPage;
