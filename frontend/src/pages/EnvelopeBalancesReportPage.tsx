import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Select, Table, Text } from '@radix-ui/themes';
import type { EnvelopeBalancesResponse, ReportPeriod } from '@nuggets/shared';
import { useBudgetPeriodsQuery, useEnvelopeBalancesQuery } from '../hooks/queries';
import { useBudgetPeriodSelection, periodLabel } from '../hooks/useBudgetPeriodSelection';
import { EMPTY_LIST } from '../utils/emptyList';
import { centsOf } from '../utils/currency';
import { csvAmount, csvOf, type CsvColumn } from '../utils/reportCsv';
import { periodKey } from '../utils/budgetPeriods';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import ReportHeader from '../components/ReportHeader';
import ReportTabs from '../components/ReportTabs';
import ReportFailed from '../components/reports/ReportFailed';
import ExportCsvButton from '../components/reports/ExportCsvButton';
import TrendChart from '../components/reports/TrendChart';
import StatBand, { Stat } from '../components/StatBand';
import FilterBar, { FilterChoice, FilterField } from '../components/FilterBar';
import ChartFigure from '../components/ChartFigure';
import SectionCard from '../components/SectionCard';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import EmptyState from '../components/EmptyState';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';

/**
 * Envelope balances: each envelope's balance at the end of each month of a range ending at the
 * month the header's stepper selects (GET /reports/envelope-balances: its period item's
 * remaining, the Budget page's figure for that month), as a chart of one envelope or all of them
 * together, a table of what each envelope started with, was given, spent and holds now, and a
 * month-by-month table of every balance.
 */

/** The ranges, in months up to the selected one. */
const RANGES = [
  { value: '6', label: '6 months' },
  { value: '12', label: '1 year' },
  { value: '24', label: '2 years' },
  { value: '120', label: 'All' },
] as const;
type RangeValue = (typeof RANGES)[number]['value'];
const DEFAULT_RANGE: RangeValue = '12';
const RANGE_PARAM = 'range';
/** `?envelope=<budget item uuid>`: the chart's one envelope; all of them together without it. */
const ENVELOPE_PARAM = 'envelope';
const ALL = 'all';

const shortName = (period: Pick<ReportPeriod, 'year' | 'month_number'>) => periodLabel(period, 'short');

/** One envelope's line of the "By envelope" table, as the page shows it and the CSV writes it. */
export interface EnvelopeRow {
  uuid: string | null;
  name: string;
  start: number | null;
  budgeted: number;
  spent: number;
  end: number | null;
  total?: boolean;
}

/** Each envelope's row, then the total; `end` is its balance at the end of the last month. */
export function envelopeRows(report: EnvelopeBalancesResponse): EnvelopeRow[] {
  const last = report.periods.length - 1;
  return [
    ...report.envelopes.map((envelope) => ({
      uuid: envelope.budget_item_uuid,
      name: envelope.name,
      start: envelope.start_balance,
      budgeted: envelope.budgeted,
      spent: envelope.spent,
      end: envelope.balances[last] ?? null,
    })),
    {
      uuid: null,
      name: 'All envelopes',
      start: report.totals.start_balance,
      budgeted: report.totals.budgeted,
      spent: report.totals.spent,
      end: report.totals.balances[last] ?? 0,
      total: true,
    },
  ];
}

const BY_ENVELOPE: readonly CsvColumn<EnvelopeRow>[] = [
  { name: 'envelope', value: (row) => row.name },
  { name: 'start_balance', value: (row) => csvAmount(row.start) },
  { name: 'budgeted', value: (row) => csvAmount(row.budgeted) },
  { name: 'spent', value: (row) => csvAmount(row.spent) },
  { name: 'end_balance', value: (row) => csvAmount(row.end) },
];

/** One balance of the month-by-month table. */
interface MonthBalance {
  period: string;
  periodEnd: string;
  envelope: string;
  balance: number | null;
}

/** Every balance of the month-by-month table, a row per month and envelope, then each month's total. */
export function monthBalances(report: EnvelopeBalancesResponse): MonthBalance[] {
  return report.periods.flatMap((period, at) => [
    ...report.envelopes.map((envelope) => ({ period: period.name, periodEnd: period.end_date, envelope: envelope.name, balance: envelope.balances[at] ?? null })),
    { period: period.name, periodEnd: period.end_date, envelope: 'All envelopes', balance: report.totals.balances[at] ?? 0 },
  ]);
}

const BY_MONTH: readonly CsvColumn<MonthBalance>[] = [
  { name: 'period', value: (row) => row.period },
  { name: 'period_end', value: (row) => row.periodEnd },
  { name: 'envelope', value: (row) => row.envelope },
  { name: 'balance', value: (row) => csvAmount(row.balance) },
];

export const envelopeCsv = (report: EnvelopeBalancesResponse): string => csvOf(BY_ENVELOPE, envelopeRows(report));
export const monthBalancesCsv = (report: EnvelopeBalancesResponse): string => csvOf(BY_MONTH, monthBalances(report));

const EnvelopeBalancesReportPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const range = RANGES.find((option) => option.value === searchParams.get(RANGE_PARAM))?.value ?? DEFAULT_RANGE;
  const setParam = (name: string, value: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (value === null) next.delete(name);
    else next.set(name, value);
    setSearchParams(next, { replace: true });
  };

  const periodsQuery = useBudgetPeriodsQuery();
  const { currentPeriod } = useBudgetPeriodSelection(periodsQuery.data ?? EMPTY_LIST);
  const reportQuery = useEnvelopeBalancesQuery(currentPeriod?.uuid, Number(range), { meta: { suppressErrorToast: true } });
  const report = reportQuery.data;
  const periodName = currentPeriod ? periodLabel(currentPeriod) : '';

  const chosen = report?.envelopes.find((envelope) => envelope.budget_item_uuid === searchParams.get(ENVELOPE_PARAM));

  let body: React.ReactNode;
  if (periodsQuery.isError || reportQuery.isError) {
    body = (
      <ReportFailed
        title="The envelope balances didn't load"
        onRetry={() => {
          if (periodsQuery.isError) void periodsQuery.refetch();
          if (reportQuery.isError) void reportQuery.refetch();
        }}
        retrying={periodsQuery.isRefetching || reportQuery.isRefetching}
      />
    );
  } else if (periodsQuery.isLoading || (currentPeriod && !report)) {
    body = <PageLoader label="Loading the envelopes…" />;
  } else if (!currentPeriod || !report) {
    body = (
      <EmptyState
        title="No budget period yet"
        description="Once the ledger has a budget month, this report shows its envelopes' balances."
        action={
          <Button asChild variant="soft" color="gray">
            <Link to="/budgets">Open budget</Link>
          </Button>
        }
      />
    );
  } else if (report.envelopes.length === 0) {
    body = <EmptyState title="No envelopes" description="An envelope is a budget item that keeps what it doesn't spend. None is in these months." />;
  } else {
    const rows = envelopeRows(report);
    const total = rows[rows.length - 1];
    const endCents = centsOf(total?.end ?? 0);
    const change = (endCents - centsOf(report.totals.start_balance)) / 100;
    const overspent = report.envelopes.filter((envelope) => centsOf(envelope.balances[report.periods.length - 1] ?? 0) < 0).length;
    const series = chosen ? chosen.balances : report.totals.balances;
    const seriesName = chosen ? chosen.name : 'All envelopes';
    const points = report.periods.flatMap((period, at) => {
      const balance = series[at];
      return balance === null || balance === undefined ? [] : [{ x: shortName(period), y: balance }];
    });
    const [firstPeriod] = report.periods;
    body = (
      <>
        <StatBand label={`Envelopes at the end of ${periodName}`}>
          <Stat
            lead
            label="In envelopes"
            value={<Money amount={total?.end ?? 0} />}
            note={
              <>
                <Money amount={change} plusSign /> since {report.before ? `the end of ${report.before.name}` : firstPeriod ? `${firstPeriod.name} began` : 'the start'}
              </>
            }
          />
          <Stat label="Envelopes" value={String(report.envelopes.length)} />
          <Stat label="Overdrawn" value={String(overspent)} {...(overspent > 0 ? { tone: 'red' as const } : {})} note="Below zero at the end" />
          <Stat label="Budgeted" value={<Money amount={report.totals.budgeted} />} note={`Over ${report.periods.length} ${report.periods.length === 1 ? 'month' : 'months'}`} />
        </StatBand>

        <FilterBar label="Report options">
          <FilterChoice label="Range" value={range} onValueChange={(value) => setParam(RANGE_PARAM, value === DEFAULT_RANGE ? null : value)} options={RANGES} />
          <FilterField label="Show" htmlFor="envelope-show">
            <Select.Root size="2" value={chosen?.budget_item_uuid ?? ALL} onValueChange={(value) => setParam(ENVELOPE_PARAM, value === ALL ? null : value)}>
              <Select.Trigger id="envelope-show" />
              <Select.Content>
                <Select.Item value={ALL}>All envelopes</Select.Item>
                {report.envelopes.map((envelope) => (
                  <Select.Item key={envelope.budget_item_uuid} value={envelope.budget_item_uuid}>
                    {envelope.name}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
        </FilterBar>

        {points.length >= 2 ? (
          <ChartFigure
            card
            title={`${seriesName} over time`}
            note="At each month's end"
            summary={`${seriesName}: ${ledgerMoney(points[0]?.y ?? 0)} at the end of ${points[0]?.x ?? ''}, ${ledgerMoney(points[points.length - 1]?.y ?? 0)} at the end of ${points[points.length - 1]?.x ?? ''}.`}
            columns={['Month', 'Balance']}
            rows={points.map((point) => [point.x, <Money key="balance" amount={point.y} tone="negative" />])}
          >
            <TrendChart key={chosen?.budget_item_uuid ?? ALL} series={[{ id: seriesName, data: points }]} />
          </ChartFigure>
        ) : (
          <SectionCard label={`${seriesName} over time`} flush padded>
            <EmptyState bare compact level="none" title="Not enough months to chart yet." description="This chart needs balances from at least two months." />
          </SectionCard>
        )}

        <TableCard
          title="By envelope"
          note={`${report.periods.length} ${report.periods.length === 1 ? 'month' : 'months'} to ${periodName}. Budgeted is the budget and money moved; a starting balance set in these months shows in the balance only`}
          minWidth="0px"
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Envelope</Table.ColumnHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">{report.before ? `End of ${shortName(report.before)}` : 'Start'}</MoneyHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">Budgeted</MoneyHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">Spent</MoneyHeaderCell>
              <MoneyHeaderCell>Balance</MoneyHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((row) => (
              <TableRow key={row.uuid ?? 'total'}>
                <Table.RowHeaderCell>
                  {row.uuid ? <RowLink to={`/budget-items/${row.uuid}/view`}>{row.name}</RowLink> : <Text weight="bold">{row.name}</Text>}
                </Table.RowHeaderCell>
                {[row.start, row.budgeted, row.spent].map((amount, cell) => (
                  <Table.Cell key={cell} justify="end" className="max-sm:hidden">
                    <Text weight={row.total ? 'bold' : 'regular'}>
                      <Money amount={amount} tone={cell === 1 ? 'none' : 'negative'} />
                    </Text>
                  </Table.Cell>
                ))}
                <MoneyCell>
                  <Text weight={row.total ? 'bold' : 'regular'}>
                    <Money amount={row.end} tone="negative" />
                  </Text>
                </MoneyCell>
              </TableRow>
            ))}
          </Table.Body>
        </TableCard>

        <TableCard title="Month by month" note="Each envelope's balance at the month's end" minWidth={`${Math.max(480, 160 + report.envelopes.length * 120)}px`}>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Month</Table.ColumnHeaderCell>
              {report.envelopes.map((envelope) => (
                <MoneyHeaderCell key={envelope.budget_item_uuid}>{envelope.name}</MoneyHeaderCell>
              ))}
              <MoneyHeaderCell>All envelopes</MoneyHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {[...report.periods.keys()].reverse().map((at) => {
              const period = report.periods[at];
              if (!period) return null;
              return (
                <TableRow key={period.uuid}>
                  <Table.RowHeaderCell className="whitespace-nowrap">{shortName(period)}</Table.RowHeaderCell>
                  {report.envelopes.map((envelope) => (
                    <MoneyCell key={envelope.budget_item_uuid}>
                      {envelope.balances[at] === null || envelope.balances[at] === undefined ? <Text color="gray">—</Text> : <Money amount={envelope.balances[at]} tone="negative" />}
                    </MoneyCell>
                  ))}
                  <MoneyCell>
                    <Text weight="bold">
                      <Money amount={report.totals.balances[at] ?? 0} tone="negative" />
                    </Text>
                  </MoneyCell>
                </TableRow>
              );
            })}
          </Table.Body>
        </TableCard>
      </>
    );
  }

  return (
    <PageContainer>
      <ReportHeader
        eyebrow={eyebrowText('Insights', periodName)}
        title="Envelope balances"
        description="What each envelope held at the end of every month."
        actions={
          report && currentPeriod && report.envelopes.length > 0 ? (
            <ExportCsvButton
              files={[
                { label: 'By envelope', fileName: `envelope-balances-${periodKey(currentPeriod)}.csv`, build: () => envelopeCsv(report) },
                { label: 'Month by month', fileName: `envelope-balances-by-month-${periodKey(currentPeriod)}.csv`, build: () => monthBalancesCsv(report) },
              ]}
            />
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

export default EnvelopeBalancesReportPage;
