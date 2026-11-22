import React, { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Box, Button, Flex, Select, Table, Text } from '@radix-ui/themes';
import { ResponsiveBar } from '@nivo/bar';
import {
  PAYCHECK_LINE_GROUPS,
  PAYCHECK_LINE_GROUP_NAMES,
  amountCents,
  centsAmount,
  type PaycheckCategoryNode,
  type PaycheckCategoryRef,
  type PaycheckLineGroup,
  type PaycheckReport,
} from '@nuggets/shared';
import { useEmployersQuery, useHouseholdPeopleQuery, usePaycheckCategoriesQuery, usePaycheckSummaryQuery } from '../hooks/queries';
import { useChartTheme } from '../hooks/useChartTheme';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { EMPTY_LIST } from '../utils/emptyList';
import { formatCalendarMonth } from '../utils/dateUtils';
import { csvAmount, csvOf, fileNamePart, type CsvColumn } from '../utils/reportCsv';
import { asPrinted, categoryChoice, hoursText } from '../utils/paychecks';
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
 * Reports → Paychecks: what the household's paychecks add up to, by category, month by month for
 * a year or year by year (GET /paychecks/summary), for everyone or one person or employer. Each
 * category's amounts are as the stubs print them (a deduction as a positive figure), earnings with
 * the hours they paid for (overtime hours this year, say), and each period's gross and net pay.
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

/** The chart's parts of gross pay, bottom up: take-home, then what came off it. */
const PARTS = [
  { key: 'Take-home', of: (period: PaycheckReport['periods'][number]) => period.net_pay },
  { key: 'Taxes', of: (period: PaycheckReport['periods'][number]) => asPrinted('taxes', period.totals.taxes) },
  { key: 'Retirement', of: (period: PaycheckReport['periods'][number]) => asPrinted('retirement', period.totals.retirement) },
  { key: 'Health & benefits', of: (period: PaycheckReport['periods'][number]) => asPrinted('health_benefits', period.totals.health_benefits) },
  { key: 'Other deductions', of: (period: PaycheckReport['periods'][number]) => asPrinted('other_deductions', period.totals.other_deductions) },
] as const;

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
 * The summary's rows as the table lists them: one per category, in the tree's order (group, type,
 * its details), its amounts as printed. A category the tree no longer has goes last in its group.
 */
export function categoryRows(report: PaycheckReport, nodes: readonly PaycheckCategoryNode[]): CategoryRow[] {
  const order = new Map(nodes.map((node, at) => [categoryChoice(node) ?? '', at]));
  const rows = new Map<string, CategoryRow>();
  for (const row of report.rows) {
    const id = categoryChoice(row.category) ?? row.category.path;
    const entry = rows.get(id) ?? { id, category: row.category, cells: new Map(), totalCents: 0, hours: null };
    const printed = asPrinted(row.category.line_group, row.amount);
    const cell = entry.cells.get(row.period);
    entry.cells.set(row.period, {
      amount: centsAmount(amountCents(cell?.amount ?? 0) + amountCents(printed)),
      hours: row.hours === null ? (cell?.hours ?? null) : (cell?.hours ?? 0) + row.hours,
    });
    entry.totalCents += amountCents(printed);
    if (row.hours !== null) entry.hours = Math.round(((entry.hours ?? 0) + row.hours) * 100) / 100;
    rows.set(id, entry);
  }
  const groupAt = (group: PaycheckLineGroup) => PAYCHECK_LINE_GROUPS.indexOf(group);
  return [...rows.values()].sort(
    (a, b) =>
      groupAt(a.category.line_group) - groupAt(b.category.line_group) ||
      (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER) ||
      a.category.path.localeCompare(b.category.path),
  );
}

/** A category's name in the table: its category, and its subcategory after it. */
const categoryLabel = (category: PaycheckCategoryRef) => (category.detail_name ? `${category.type_name} › ${category.detail_name}` : category.type_name);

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
  const payRow = (name: string, pick: (period: PaycheckReport['periods'][number]) => number): CsvRow => ({
    group: '',
    name,
    cells: new Map(periods.map((period) => [period.period, { amount: pick(period), hours: null }])),
    total: centsAmount(periods.reduce((cents, period) => cents + amountCents(pick(period)), 0)),
    hours: null,
  });
  return [
    payRow('Gross pay', (period) => period.gross_pay),
    ...rows.map((row) => ({
      group: PAYCHECK_LINE_GROUP_NAMES[row.category.line_group],
      name: categoryLabel(row.category),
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
  const { data: nodes = EMPTY_LIST } = usePaycheckCategoriesQuery({ meta: { suppressErrorToast: true } });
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
  const rows = useMemo(() => (report ? categoryRows(report, nodes) : []), [report, nodes]);
  const periods = report?.periods ?? EMPTY_LIST;

  const scope = [people.find((p) => p.uuid === person)?.name, employers.find((e) => e.uuid === employer)?.name].filter(Boolean).join(' · ');
  const rangeLabel = by === 'month' ? year : 'Every year';
  const sum = (pick: (period: PaycheckReport['periods'][number]) => number) => centsAmount(periods.reduce((cents, period) => cents + amountCents(pick(period)), 0));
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
    const bars = periods.map((period) => ({ period: periodName(period.period), ...Object.fromEntries(PARTS.map((part) => [part.key, part.of(period)])) }));
    const groupsShown = PAYCHECK_LINE_GROUPS.filter((group) => rows.some((row) => row.category.line_group === group));
    body = (
      <>
        <StatBand label={`Paychecks, ${rangeLabel}`}>
          <Stat lead label="Gross pay" value={<Money amount={sum((p) => p.gross_pay)} />} note={`${rangeLabel} · ${count} ${count === 1 ? 'paycheck' : 'paychecks'}`} />
          <Stat label="Taxes" value={<Money amount={asPrinted('taxes', sum((p) => p.totals.taxes))} />} />
          <Stat label="Retirement" value={<Money amount={asPrinted('retirement', sum((p) => p.totals.retirement))} />} />
          <Stat label="Take-home" value={<Money amount={sum((p) => p.net_pay)} />} />
        </StatBand>
        <ChartFigure
          card
          title="Where gross pay went"
          summary={`${ledgerMoney(sum((p) => p.gross_pay))} gross pay in ${periods.length} ${periods.length === 1 ? 'period' : 'periods'}, ${ledgerMoney(sum((p) => p.net_pay))} of it taken home.`}
          columns={['Period', ...PARTS.map((part) => part.key)]}
          rows={periods.map((period) => [periodName(period.period, false), ...PARTS.map((part) => <Money key={part.key} amount={part.of(period)} />)])}
        >
          <Box height={narrow ? '292px' : '260px'}>
            <ResponsiveBar
              data={bars}
              keys={PARTS.map((part) => part.key)}
              indexBy="period"
              groupMode="stacked"
              margin={{ top: 12, right: 12, bottom: narrow ? 60 : 32, left: 64 }}
              padding={0.3}
              colors={[chart.accent, ...chart.series.slice(1, PARTS.length)]}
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
                  {indexValue} · {id}: {ledgerMoney(Number(value))}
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
              <React.Fragment key={group}>
                <Table.Row>
                  <Table.Cell colSpan={periods.length + 2}>
                    <Text color="gray" className="caps-label">
                      {PAYCHECK_LINE_GROUP_NAMES[group]}
                      {group === 'employer_paid' ? ' (not in gross or net pay)' : ''}
                    </Text>
                  </Table.Cell>
                </Table.Row>
                {rows
                  .filter((row) => row.category.line_group === group)
                  .map((row) => (
                    <TableRow key={row.id}>
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <Text weight="regular">{categoryLabel(row.category)}</Text>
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
