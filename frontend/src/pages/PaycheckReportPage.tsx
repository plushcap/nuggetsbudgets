import React, { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Box, Button, Flex, Select, Table, Text } from '@radix-ui/themes';
import { ResponsiveBar } from '@nivo/bar';
import { amountCents, centsAmount, paycheckEffect, type PaycheckCategoryRef, type PaycheckCategoryTree, type PaycheckGroupRef, type PaycheckReport } from '@nuggets/shared';
import { useEmployersQuery, useHouseholdPeopleQuery, usePaycheckCategoriesQuery, usePaycheckSummaryQuery } from '../hooks/queries';
import { useChartTheme } from '../hooks/useChartTheme';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { EMPTY_LIST } from '../utils/emptyList';
import { formatCalendarMonth } from '../utils/dateUtils';
import { csvAmount, csvOf, fileNamePart, type CsvColumn } from '../utils/reportCsv';
import { asPrinted, categoryOrder, groupOrder, groupsInOrder, hoursText } from '../utils/paychecks';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import ReportHeader from '../components/ReportHeader';
import ReportTabs from '../components/ReportTabs';
import ReportFailed from '../components/reports/ReportFailed';
import ExportCsvButton from '../components/reports/ExportCsvButton';
import { ChartTooltipBox } from '../components/reports/TrendChart';
import StatBand, { Stat } from '../components/StatBand';
import FilterBar, { FilterChoice, FilterField } from '../components/FilterBar';
import ChartFigure from '../components/ChartFigure';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import EmptyState from '../components/EmptyState';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { SMALL_TEXT } from '../components/templateStyles';

/**
 * Reports → Paychecks: what the household's paychecks add up to, by the ledger's own groups and
 * categories, month by month for a year or year by year (GET /paychecks/summary), for everyone or
 * one person or employer. Each category's amounts are as the stubs print them (a deduction as a
 * positive figure), with the hours they paid for where the stubs gave them (overtime hours this
 * year, say), and each period's gross and net pay. The chart splits gross pay into take-home and
 * each group that comes off it.
 */

const ALL = 'all';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YEAR = /^\d{4}$/;
const NARROW = '(max-width: 519px)';
type By = 'month' | 'year';
const BY_CHOICES: readonly { value: By; label: string }[] = [
  { value: 'month', label: 'By month' },
  { value: 'year', label: 'By year' },
];

type ReportPeriod = PaycheckReport['periods'][number];

/** A group's total in a period (pre-signed), 0 where the period has none. */
const groupTotal = (period: ReportPeriod, group: PaycheckGroupRef): number => period.totals.find((total) => total.group.uuid === group.uuid)?.amount ?? 0;

/** The chart's key of a period's name, and of take-home pay: neither can be a group's (a uuid), whatever the groups are called. */
const PERIOD_KEY = 'period';
const TAKE_HOME_KEY = 'take_home';

/** One part of the chart: its series key (a group's uuid, or take-home's), its name, and its figure in a period. */
export interface ChartPart {
  key: string;
  label: string;
  of: (period: ReportPeriod) => number;
}

/**
 * The chart's parts of gross pay, bottom up: take-home, then each group that comes off pay and
 * has some in the range, in the tree's order (`order`), as printed. Each group's series is keyed
 * by its uuid and named by its name, so a group called "Take-home" or "period" is a part of its
 * own.
 */
export function chartParts(report: PaycheckReport, order: ReadonlyMap<string, number>): ChartPart[] {
  const groups = groupsInOrder(
    report.periods.flatMap((period) => period.totals.filter((total) => total.amount !== 0).map((total) => total.group)),
    order,
  ).filter((group) => group.effect === paycheckEffect.enum.comes_off_net);
  return [
    { key: TAKE_HOME_KEY, label: 'Take-home', of: (period: ReportPeriod) => period.net_pay },
    ...groups.map((group) => ({ key: group.uuid, label: group.name, of: (period: ReportPeriod) => asPrinted(group.effect, groupTotal(period, group)) })),
  ];
}

/** The chart's rows: each period's name (under PERIOD_KEY) and each part's figure (under its key). */
export const chartBars = (report: PaycheckReport, parts: readonly ChartPart[]): Record<string, string | number>[] =>
  report.periods.map((period) => ({ [PERIOD_KEY]: periodName(period.period), ...Object.fromEntries(parts.map((part) => [part.key, part.of(period)])) }));

/** A period's name: "Jan" in a year's months, "2026" for a year. */
export const periodName = (period: string, short = true): string =>
  /^\d{4}-\d{2}$/.test(period) ? formatCalendarMonth(period, 'en-US', short ? { month: 'short' } : { month: 'long', year: 'numeric' }) : period;

/** One category's row of the table: its amount (as printed) and hours in each period. */
export interface CategoryRow {
  id: string;
  category: PaycheckCategoryRef;
  cells: Map<string, { amount: number; hours: number | null }>;
  totalCents: number;
  hours: number | null;
}

/**
 * The summary's rows as the table lists them: one per category, by group in the tree's order,
 * then the category's place in it, its amounts as printed. A group or category the tree doesn't
 * have (one merged or deleted since) goes after the others, in the order the summary gave it.
 */
export function categoryRows(report: PaycheckReport, tree: PaycheckCategoryTree | undefined): CategoryRow[] {
  const groupsAt = groupOrder(tree);
  const categoriesAt = categoryOrder(tree);
  const rows = new Map<string, CategoryRow>();
  const firstAt = new Map<string, number>();
  report.rows.forEach((row, at) => {
    const id = row.category.uuid;
    if (!firstAt.has(id)) firstAt.set(id, at);
    const entry = rows.get(id) ?? { id, category: row.category, cells: new Map(), totalCents: 0, hours: null };
    const printed = asPrinted(row.category.group.effect, row.amount);
    const cell = entry.cells.get(row.period);
    entry.cells.set(row.period, {
      amount: centsAmount(amountCents(cell?.amount ?? 0) + amountCents(printed)),
      hours: row.hours === null ? (cell?.hours ?? null) : Math.round(((cell?.hours ?? 0) + row.hours) * 100) / 100,
    });
    entry.totalCents += amountCents(printed);
    if (row.hours !== null) entry.hours = Math.round(((entry.hours ?? 0) + row.hours) * 100) / 100;
    rows.set(id, entry);
  });
  const rank = (map: ReadonlyMap<string, number>, uuid: string) => map.get(uuid) ?? Number.MAX_SAFE_INTEGER;
  return [...rows.values()].sort(
    (a, b) =>
      rank(groupsAt, a.category.group.uuid) - rank(groupsAt, b.category.group.uuid) ||
      rank(categoriesAt, a.id) - rank(categoriesAt, b.id) ||
      rank(firstAt, a.id) - rank(firstAt, b.id),
  );
}

/** The groups of the table's rows, each once, in the rows' order. */
export const rowGroups = (rows: readonly CategoryRow[]): PaycheckGroupRef[] => groupsInOrder(rows.map((row) => row.category.group), new Map());

/** A row of the CSV: the table's rows, in its order (gross pay, each group's categories, net pay). */
interface CsvRow {
  group: string;
  name: string;
  cells: CategoryRow['cells'];
  total: number;
  hours: number | null;
}

/**
 * The table as the CSV writes it: gross pay first, each category in its group, net pay last,
 * so the file has the rows the page shows. Gross and net pay name no group, as on the page.
 */
export function csvRows(report: PaycheckReport, rows: readonly CategoryRow[]): CsvRow[] {
  const periods = report.periods;
  const payRow = (name: string, pick: (period: ReportPeriod) => number): CsvRow => ({
    group: '',
    name,
    cells: new Map(periods.map((period) => [period.period, { amount: pick(period), hours: null }])),
    total: centsAmount(periods.reduce((cents, period) => cents + amountCents(pick(period)), 0)),
    hours: null,
  });
  return [
    payRow('Gross pay', (period) => period.gross_pay),
    ...rows.map((row) => ({
      group: row.category.group.name,
      name: row.category.name,
      cells: row.cells,
      total: centsAmount(row.totalCents),
      hours: row.hours,
    })),
    payRow('Net pay', (period) => period.net_pay),
  ];
}

const PaycheckReportPage: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const { today } = useHouseholdToday();
  const thisYear = today.slice(0, 4);
  const by: By = params.get('by') === 'year' ? 'year' : 'month';
  const yearParam = params.get('year');
  const year = yearParam && YEAR.test(yearParam) ? yearParam : thisYear;
  const uuidParam = (name: string) => {
    const value = params.get(name);
    return value && UUID.test(value) ? value : undefined;
  };
  const person = uuidParam('person');
  const employer = uuidParam('employer');
  const setParam = (name: 'by' | 'year' | 'person' | 'employer', value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(name);
    else next.set(name, value);
    setParams(next, { replace: true });
  };

  const { data: peopleData } = useHouseholdPeopleQuery();
  const people = peopleData?.people ?? EMPTY_LIST;
  const { data: employers = EMPTY_LIST } = useEmployersQuery(true);
  const { data: tree } = usePaycheckCategoriesQuery({ meta: { suppressErrorToast: true } });
  const yearsQuery = usePaycheckSummaryQuery({ period: 'year' }, { meta: { suppressErrorToast: true } });
  const reportQuery = usePaycheckSummaryQuery(
    by === 'month' ? { period: 'month', person, employer, from: `${year}-01-01`, to: `${year}-12-31` } : { period: 'year', person, employer },
    { meta: { suppressErrorToast: true } },
  );
  const report = reportQuery.data;
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);

  const years = useMemo(() => {
    const found = new Set((yearsQuery.data?.periods ?? []).map((period) => period.period.slice(0, 4)));
    found.add(thisYear);
    found.add(year);
    return [...found].sort().reverse();
  }, [yearsQuery.data, thisYear, year]);
  const rows = useMemo(() => (report ? categoryRows(report, tree) : []), [report, tree]);
  const periods = report?.periods ?? EMPTY_LIST;

  const scope = [people.find((p) => p.uuid === person)?.name, employers.find((e) => e.uuid === employer)?.name].filter(Boolean).join(' · ');
  const rangeLabel = by === 'month' ? year : 'Every year';
  const sum = (pick: (period: ReportPeriod) => number) => centsAmount(periods.reduce((cents, period) => cents + amountCents(pick(period)), 0));
  const count = periods.reduce((total, period) => total + period.paycheck_count, 0);

  const filters = (
    <FilterBar label="Report options">
      <FilterChoice label="Periods" value={by} onValueChange={(value) => setParam('by', value === 'month' ? null : value)} options={BY_CHOICES} shape="square" />
      {by === 'month' && (
        <FilterField label="Year" htmlFor="paycheck-report-year">
          <Select.Root size="2" value={year} onValueChange={(value) => setParam('year', value === thisYear ? null : value)}>
            <Select.Trigger id="paycheck-report-year" />
            <Select.Content>
              {years.map((y) => (
                <Select.Item key={y} value={y}>
                  {y}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </FilterField>
      )}
      <FilterField label="Person" htmlFor="paycheck-report-person">
        <Select.Root size="2" value={person ?? ALL} onValueChange={(value) => setParam('person', value === ALL ? null : value)}>
          <Select.Trigger id="paycheck-report-person" />
          <Select.Content>
            <Select.Item value={ALL}>Everyone</Select.Item>
            {people.map((p) => (
              <Select.Item key={p.uuid} value={p.uuid}>
                {p.name}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </FilterField>
      <FilterField label="Employer" htmlFor="paycheck-report-employer">
        <Select.Root size="2" value={employer ?? ALL} onValueChange={(value) => setParam('employer', value === ALL ? null : value)}>
          <Select.Trigger id="paycheck-report-employer" />
          <Select.Content>
            <Select.Item value={ALL}>All employers</Select.Item>
            {employers.map((e) => (
              <Select.Item key={e.uuid} value={e.uuid}>
                {e.archived ? `${e.name} (archived)` : e.name}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </FilterField>
    </FilterBar>
  );

  const csvColumns: CsvColumn<CsvRow>[] = [
    { name: 'group', value: (row) => row.group },
    { name: 'category', value: (row) => row.name },
    ...periods.flatMap((period): CsvColumn<CsvRow>[] => [
      { name: period.period, value: (row) => csvAmount(row.cells.get(period.period)?.amount ?? null) },
      { name: `${period.period} hours`, value: (row) => row.cells.get(period.period)?.hours ?? '' },
    ]),
    { name: 'total', value: (row) => csvAmount(row.total) },
    { name: 'total hours', value: (row) => row.hours ?? '' },
  ];

  let body: React.ReactNode;
  if (reportQuery.isError) {
    body = <ReportFailed title="The report didn't load" onRetry={() => void reportQuery.refetch()} retrying={reportQuery.isRefetching} />;
  } else if (!report) {
    body = <PageLoader label="Loading the report…" />;
  } else if (periods.length === 0) {
    body = (
      <EmptyState
        title="No paychecks in this range"
        description="Paychecks recorded for this person, employer and range are counted here, by category."
        action={
          <Button asChild variant="soft" color="gray">
            <Link to="/paychecks">Open paychecks</Link>
          </Button>
        }
      />
    );
  } else {
    const parts = chartParts(report, groupOrder(tree));
    const bars = chartBars(report, parts);
    const labelOf = (key: string | number) => parts.find((part) => part.key === key)?.label ?? String(key);
    const groupsShown = rowGroups(rows);
    const onTop = sum((p) => p.effect_totals.no_effect);
    body = (
      <>
        <StatBand label={`Paychecks, ${rangeLabel}`}>
          <Stat lead label="Gross pay" value={<Money amount={sum((p) => p.gross_pay)} />} note={`${rangeLabel} · ${count} ${count === 1 ? 'paycheck' : 'paychecks'}`} />
          <Stat label="Taken out" value={<Money amount={asPrinted('comes_off_net', sum((p) => p.effect_totals.comes_off_net))} />} note="Taxes and deductions" />
          <Stat label="Take-home" value={<Money amount={sum((p) => p.net_pay)} />} note="Net pay" />
          {onTop !== 0 && <Stat label="Paid on top" value={<Money amount={onTop} />} note="Not in gross or net pay" />}
        </StatBand>
        <ChartFigure
          card
          title="Where gross pay went"
          summary={`${ledgerMoney(sum((p) => p.gross_pay))} gross pay in ${periods.length} ${periods.length === 1 ? 'period' : 'periods'}, ${ledgerMoney(sum((p) => p.net_pay))} of it taken home.`}
          columns={['Period', ...parts.map((part) => part.label)]}
          rows={periods.map((period) => [periodName(period.period, false), ...parts.map((part) => <Money key={part.key} amount={part.of(period)} />)])}
        >
          <Box height={narrow ? '292px' : '260px'}>
            <ResponsiveBar
              data={bars}
              keys={parts.map((part) => part.key)}
              indexBy={PERIOD_KEY}
              groupMode="stacked"
              margin={{ top: 12, right: 12, bottom: narrow ? 60 : 32, left: 64 }}
              padding={0.3}
              colors={parts.map((_, at) => (at === 0 ? chart.accent : (chart.series[at % chart.series.length] ?? chart.accent)))}
              enableGridY
              gridYValues={4}
              axisTop={null}
              axisRight={null}
              axisBottom={{ tickSize: 0, tickPadding: 8, tickRotation: narrow ? -40 : 0 }}
              axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
              enableLabel={false}
              theme={chart.nivo}
              tooltip={({ id, value, indexValue }) => (
                <ChartTooltipBox>
                  {indexValue} · {labelOf(id)}: {ledgerMoney(Number(value))}
                </ChartTooltipBox>
              )}
            />
          </Box>
        </ChartFigure>
        <TableCard title="By category" note="As the stubs print them" minWidth={`${Math.max(560, 220 + (periods.length + 1) * 110)}px`}>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Category</Table.ColumnHeaderCell>
              {periods.map((period) => (
                <MoneyHeaderCell key={period.period}>{periodName(period.period)}</MoneyHeaderCell>
              ))}
              <MoneyHeaderCell>Total</MoneyHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            <TableRow>
              <Table.RowHeaderCell>
                <Text weight="bold">Gross pay</Text>
              </Table.RowHeaderCell>
              {periods.map((period) => (
                <MoneyCell key={period.period}>
                  <Money amount={period.gross_pay} />
                </MoneyCell>
              ))}
              <MoneyCell>
                <Money amount={sum((p) => p.gross_pay)} />
              </MoneyCell>
            </TableRow>
            {groupsShown.map((group) => (
              <React.Fragment key={group.uuid}>
                <Table.Row>
                  <Table.Cell colSpan={periods.length + 2}>
                    <Text color="gray" className="caps-label">
                      {group.name}
                      {group.effect === paycheckEffect.enum.no_effect ? ' (not in gross or net pay)' : ''}
                    </Text>
                  </Table.Cell>
                </Table.Row>
                {rows
                  .filter((row) => row.category.group.uuid === group.uuid)
                  .map((row) => (
                    <TableRow key={row.id}>
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <Text weight="regular">{row.category.name}</Text>
                        </Flex>
                      </Table.RowHeaderCell>
                      {periods.map((period) => {
                        const cell = row.cells.get(period.period);
                        return (
                          <Table.Cell key={period.period} justify="end">
                            {cell ? (
                              <Flex direction="column" align="end">
                                <Money amount={cell.amount} />
                                {cell.hours !== null && (
                                  <Text color="gray" className={SMALL_TEXT}>
                                    {hoursText(cell.hours)}
                                  </Text>
                                )}
                              </Flex>
                            ) : (
                              <Text color="gray">—</Text>
                            )}
                          </Table.Cell>
                        );
                      })}
                      <MoneyCell>
                        <Flex direction="column" align="end">
                          <Money amount={centsAmount(row.totalCents)} />
                          {row.hours !== null && (
                            <Text color="gray" weight="regular" className={SMALL_TEXT}>
                              {hoursText(row.hours)}
                            </Text>
                          )}
                        </Flex>
                      </MoneyCell>
                    </TableRow>
                  ))}
              </React.Fragment>
            ))}
            <TableRow>
              <Table.RowHeaderCell>
                <Text weight="bold">Net pay</Text>
              </Table.RowHeaderCell>
              {periods.map((period) => (
                <MoneyCell key={period.period}>
                  <Money amount={period.net_pay} />
                </MoneyCell>
              ))}
              <MoneyCell>
                <Money amount={sum((p) => p.net_pay)} />
              </MoneyCell>
            </TableRow>
          </Table.Body>
        </TableCard>
      </>
    );
  }

  return (
    <PageContainer>
      <ReportHeader
        eyebrow={eyebrowText('Insights', scope || rangeLabel)}
        title="Paychecks"
        description="What the paychecks add up to by category: earnings with their hours, each tax and deduction, and take-home pay."
        actions={
          report && periods.length > 0 ? (
            <ExportCsvButton
              files={[
                {
                  label: 'By category',
                  fileName: `paychecks-${by === 'month' ? year : 'by-year'}${scope ? `-${fileNamePart(scope)}` : ''}.csv`,
                  build: () => csvOf(csvColumns, csvRows(report, rows)),
                },
              ]}
            />
          ) : undefined
        }
      />
      <PageStack>
        <ReportTabs />
        {filters}
        {body}
      </PageStack>
    </PageContainer>
  );
};

export default PaycheckReportPage;
