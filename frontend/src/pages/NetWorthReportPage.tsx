import React, { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Flex, Table, Text } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { rowsToCsv } from '@nuggets/shared';
import { useCurrentNetWorthQuery, useNetWorthHistoryQuery } from '../hooks/queries';
import NetWorthChart, { netWorthSteps, type NetWorthPeriod, type NetWorthStep } from '../components/NetWorthChart';
import ReportHeader from '../components/ReportHeader';
import ReportTabs from '../components/ReportTabs';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import Notice from '../components/Notice';
import StatBand, { Stat } from '../components/StatBand';
import FilterBar, { FilterChip, FilterChoice } from '../components/FilterBar';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import { SMALL_TEXT, cx } from '../components/templateStyles';
import { Money } from '../components/LedgerMoneyFormat';
import type { TextTone } from '../components/displayTones';
import { centsOf, centsToAmount } from '../utils/currency';
import { calendarDatePart, formatCalendarDate, parseCalendarDate, toCalendarDateString } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { logger } from '../utils/logger';
import { saveBlob } from '../utils/saveBlob';

interface Range {
  value: string;
  label: string;
  /** What GET /net-worth/history is asked for: steps of `period`, `limit` of them. */
  period: NetWorthPeriod;
  limit: number;
}

/** The ranges, shortest first: a month of days, a quarter of weeks, then months. */
const RANGES = [
  { value: '1m', label: '1 month', period: 'day', limit: 30 },
  { value: '3m', label: '3 months', period: 'week', limit: 13 },
  { value: '1y', label: '1 year', period: 'month', limit: 12 },
  { value: '3y', label: '3 years', period: 'month', limit: 36 },
  { value: '5y', label: '5 years', period: 'month', limit: 60 },
  // Every month there is: more than the history can hold.
  { value: 'all', label: 'All', period: 'month', limit: 1000 },
] as const satisfies readonly Range[];

type RangeValue = (typeof RANGES)[number]['value'];

/** The range the report opens on, and the one its plain address means. */
const DEFAULT_RANGE: RangeValue = '1y';
/** The query parameter that names the range (`/reports/networth?range=3y`), so a view can be linked to. */
const RANGE_PARAM = 'range';
/** `?assets=on` or `?assets=off`: the assets line, chosen by hand. */
const ASSETS_PARAM = 'assets';

/**
 * Whether the chart opens with the assets line: when assets and net worth are near enough to
 * share an axis (assets at most half as much again). With a mortgage or a loan between them,
 * the assets line would press net worth flat along the foot of the chart.
 */
const assetsLineFits = (assets: number, netWorth: number): boolean => netWorth > 0 && assets <= netWorth * 1.5;

/** On a phone the table is the step and its net worth; the other figures fold into those two cells. */
const NOT_PHONE = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

/** What each period's table calls itself, its first column, and what a row's figures are. */
const TABLE = {
  day: { title: 'By day', column: 'Day', note: undefined, file: 'net-worth-by-day.csv' },
  week: { title: 'By week', column: 'Week of', note: "Each week is the average of its days' figures", file: 'net-worth-by-week.csv' },
  month: { title: 'By month', column: 'Month', note: "Each month is the average of its days' figures", file: 'net-worth-by-month.csv' },
  year: { title: 'By year', column: 'Year', note: "Each year is the average of its days' figures", file: 'net-worth-by-year.csv' },
} as const;

/** Days of history that always reach back past the end of last month (a month has 31 at most). */
const RECENT_DAYS = 32;

/** The last day of the month before `day`'s, or null when `day` isn't one. */
const previousMonthEnd = (day: string): string | null => {
  const part = calendarDatePart(day);
  if (!part) return null;
  const date = parseCalendarDate(`${part.slice(0, 7)}-01`);
  date.setDate(0);
  return toCalendarDateString(date);
};

/** A change in whole cents, as an amount: `now` less `then`. */
const changeOf = (now: number, then: number): number => centsToAmount(centsOf(now) - centsOf(then));

/** A change's colour: up green, down red, none muted. `downIsGood` for what is owed. */
const changeTone = (change: number, downIsGood = false): TextTone => {
  const cents = centsOf(change);
  if (cents === 0) return 'gray';
  return cents > 0 !== downIsGood ? 'green' : 'red';
};

/** What is owed, as the ledger writes it: below zero, so in parentheses and red. Nothing owed is a plain zero. */
const owed = (liabilities: number): number => -liabilities || 0;

/**
 * The net worth report: today's net worth, assets and liabilities in a band (computed when they
 * are read, GET /net-worth/current, never a stored figure), then the history over a chosen range
 * as a chart and as a table, which also exports as CSV.
 */
const NetWorthReportPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const range: Range = RANGES.find((option) => option.value === searchParams.get(RANGE_PARAM)) ?? RANGES.find((option) => option.value === DEFAULT_RANGE) ?? RANGES[0];
  const setParam = (name: string, value: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (value === null) next.delete(name);
    else next.set(name, value);
    setSearchParams(next, { replace: true });
  };

  // The page says so itself when a figure doesn't load, so neither failure needs the global toast.
  const quiet = { meta: { suppressErrorToast: true } };
  const currentQuery = useCurrentNetWorthQuery(quiet);
  const historyQuery = useNetWorthHistoryQuery(range.period, range.limit, true, quiet);
  // The last month of days, for what changed since the end of last month. The band does without it.
  const recentQuery = useNetWorthHistoryQuery('day', RECENT_DAYS, true, quiet);

  const current = currentQuery.data?.current_net_worth;
  const assetsChoice = searchParams.get(ASSETS_PARAM);
  const assetsByDefault = current ? assetsLineFits(current.total_assets, current.net_worth) : false;
  const showAssets = assetsChoice === 'on' || (assetsChoice !== 'off' && assetsByDefault);
  const history = historyQuery.data?.history ?? EMPTY_LIST;
  const steps = useMemo(() => netWorthSteps(history, range.period, range.limit), [history, range.period, range.limit]);
  // Newest first, each with its change from the step before it.
  const rows = useMemo(
    () =>
      steps
        .map((step, at) => {
          const before: NetWorthStep | undefined = steps[at - 1];
          return { ...step, change: before ? changeOf(step.netWorth, before.netWorth) : null };
        })
        .reverse(),
    [steps],
  );

  const monthEnd = current ? previousMonthEnd(current.snapshot_date) : null;
  const atMonthEnd = monthEnd ? recentQuery.data?.history.find((point) => calendarDatePart(point.snapshot_date) === monthEnd) : undefined;
  const since = monthEnd && atMonthEnd ? formatCalendarDate(monthEnd, 'en-US', { month: 'short', day: 'numeric' }) : null;
  const sinceNote = (change: number) => (
    <>
      <Money amount={change} plusSign /> since {since}
    </>
  );

  const table = TABLE[range.period];
  const exportCsv = () => {
    try {
      const csv = rowsToCsv(
        rows.map((row) => ({
          date: calendarDatePart(row.date) ?? row.date,
          assets: row.assets.toFixed(2),
          liabilities: row.liabilities.toFixed(2),
          net_worth: row.netWorth.toFixed(2),
          change: row.change === null ? '' : row.change.toFixed(2),
        })),
        ['date', 'assets', 'liabilities', 'net_worth', 'change'],
      );
      saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), table.file);
    } catch (err) {
      logger.error({ err }, 'CSV export failed');
      toast.error('Export failed');
    }
  };

  const failed = currentQuery.isError || historyQuery.isError;
  const retry = () => {
    if (currentQuery.isError) void currentQuery.refetch();
    if (historyQuery.isError) void historyQuery.refetch();
  };

  let body: React.ReactNode;
  if (failed) {
    body = (
      <Flex direction="column" align="start" gap="3">
        <Notice tone="danger" title="Net worth didn't load">
          The figures couldn&apos;t be read just now. Try again in a moment.
        </Notice>
        <Button size="2" variant="soft" color="gray" onClick={retry} loading={currentQuery.isRefetching || historyQuery.isRefetching}>
          Try again
        </Button>
      </Flex>
    );
  } else if (!current) {
    body = <PageLoader label="Loading net worth…" />;
  } else {
    const netWorthChange = atMonthEnd ? changeOf(current.net_worth, atMonthEnd.net_worth) : null;
    const assetsChange = atMonthEnd ? changeOf(current.total_assets, atMonthEnd.total_assets) : null;
    // In the sign the figure is shown in (what is owed, below zero): more owed is a change below
    // zero, so the assets' change and this one add up to net worth's.
    const liabilitiesChange = atMonthEnd ? changeOf(owed(current.total_liabilities), owed(atMonthEnd.total_liabilities)) : null;
    body = (
      <>
        <StatBand label="Net worth today" leadAlone="narrow">
          <Stat
            lead
            label="Net worth"
            value={<Money amount={current.net_worth} />}
            {...(netWorthChange !== null
              ? { note: sinceNote(netWorthChange), noteTone: changeTone(netWorthChange) }
              : { note: `As of ${formatCalendarDate(current.snapshot_date, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` })}
          />
          <Stat
            label="Assets"
            value={<Money amount={current.total_assets} />}
            {...(assetsChange !== null ? { note: sinceNote(assetsChange) } : {})}
          />
          <Stat
            label="Liabilities"
            value={<Money amount={owed(current.total_liabilities)} />}
            {...(centsOf(current.total_liabilities) > 0 ? { tone: 'red' as const } : {})}
            {...(liabilitiesChange !== null ? { note: sinceNote(liabilitiesChange) } : {})}
          />
        </StatBand>

        <FilterBar label="Range">
          <FilterChoice
            label="Range"
            value={range.value}
            onValueChange={(value) => setParam(RANGE_PARAM, value === DEFAULT_RANGE ? null : value)}
            options={RANGES}
          />
          <Flex ml="auto">
            <FilterChip pressed={showAssets} onPressedChange={(pressed) => setParam(ASSETS_PARAM, pressed === assetsByDefault ? null : pressed ? 'on' : 'off')}>
              Assets line
            </FilterChip>
          </Flex>
        </FilterBar>

        {historyQuery.isLoading ? (
          <PageLoader label="Loading history…" minHeight="12rem" />
        ) : (
          <>
            <NetWorthChart history={history} period={range.period} limit={range.limit} showAssets={showAssets} />
            {rows.length > 0 && (
              <TableCard title={table.title} minWidth="0px" {...(table.note ? { note: table.note } : {})}>
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>{table.column}</Table.ColumnHeaderCell>
                    <MoneyHeaderCell className={NOT_PHONE}>Assets</MoneyHeaderCell>
                    <MoneyHeaderCell className={NOT_PHONE}>Liabilities</MoneyHeaderCell>
                    <MoneyHeaderCell>Net worth</MoneyHeaderCell>
                    <MoneyHeaderCell className={NOT_PHONE}>Change</MoneyHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {rows.map((row) => (
                    <TableRow key={row.date}>
                      <Table.RowHeaderCell className="whitespace-nowrap">
                        {row.label}
                        {/* On a phone the assets and liabilities fold in here, so net worth stays in view. */}
                        <Text as="div" color="gray" weight="regular" className={cx(SMALL_TEXT, PHONE_ONLY)}>
                          Assets <Money amount={row.assets} />
                        </Text>
                        <Text as="div" color="gray" weight="regular" className={cx(SMALL_TEXT, PHONE_ONLY)}>
                          Liabilities <Money amount={owed(row.liabilities)} />
                        </Text>
                      </Table.RowHeaderCell>
                      <Table.Cell justify="end" className={NOT_PHONE}>
                        <Money amount={row.assets} />
                      </Table.Cell>
                      <Table.Cell justify="end" className={NOT_PHONE}>
                        <Money amount={owed(row.liabilities)} tone="negative" />
                      </Table.Cell>
                      <MoneyCell>
                        <Money amount={row.netWorth} tone="negative" />
                        <Text as="div" weight="regular" className={cx(SMALL_TEXT, PHONE_ONLY)}>
                          <Money amount={row.change} tone="signed" plusSign />
                        </Text>
                      </MoneyCell>
                      <Table.Cell justify="end" className={NOT_PHONE}>
                        <Money amount={row.change} tone="signed" plusSign />
                      </Table.Cell>
                    </TableRow>
                  ))}
                </Table.Body>
              </TableCard>
            )}
          </>
        )}
      </>
    );
  }

  return (
    <PageContainer>
      <ReportHeader
        eyebrow="Insights · Net worth"
        title="Net worth"
        description="Assets minus liabilities, month by month."
        actions={
          rows.length > 0 && !failed ? (
            <Button size="3" variant="soft" color="gray" onClick={exportCsv}>
              Export CSV
            </Button>
          ) : undefined
        }
      />
      <PageStack>
        <ReportTabs />
        {body}
      </PageStack>
    </PageContainer>
  );
};

export default NetWorthReportPage;
