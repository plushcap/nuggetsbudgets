import React from 'react';
import { Link } from 'react-router-dom';
import { Box, Button, Table, Text } from '@radix-ui/themes';
import { ResponsiveBar } from '@nivo/bar';
import type { MonthlyStatementResponse, StatementLine } from '@nuggets/shared';
import { useBudgetPeriodsQuery, useMonthlyStatementQuery } from '../hooks/queries';
import { useBudgetPeriodSelection, periodLabel } from '../hooks/useBudgetPeriodSelection';
import { useChartTheme } from '../hooks/useChartTheme';
import { useMediaQuery } from '../hooks/useMediaQuery';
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
import StatBand, { Stat } from '../components/StatBand';
import SectionCard from '../components/SectionCard';
import KeyValueList, { KeyValueRow, type KeyValueRowProps } from '../components/KeyValueList';
import ChartFigure from '../components/ChartFigure';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { ChartTooltipBox } from '../components/reports/TrendChart';
import { SMALL_TEXT } from '../components/templateStyles';

/**
 * The Monthly statement: one budget period's income, spending and savings against its plan, for
 * the period the header's stepper selects. Every figure is GET /reports/monthly-statement's,
 * which puts the Budget page's period items together with the Budget page's own code, so the
 * statement agrees with the Budget page, Close-Out and the Reports hub to the cent. A closed
 * month reads the same way, with a note that it is closed.
 */

/** One line of the statement's tables, as the page lists it and its CSV writes it. */
export interface StatementRow {
  section: 'Income' | 'Spending' | 'Goals' | 'Summary' | 'Envelope account';
  /** The expense group ("Monthly · Fixed"), or ''. */
  group: string;
  name: string;
  planned: number | null;
  actual: number | null;
  remaining: number | null;
  /** A subtotal line. */
  total?: boolean;
  budgetItemUuid?: string;
}

/** An expense group's name: its type, then its subtype ("Monthly · Fixed"). */
export const groupName = (type: string, subtype: string): string => [type || 'Other', subtype].filter(Boolean).join(' · ');

const fromLine = (section: StatementRow['section'], group: string) => (line: StatementLine): StatementRow => ({
  section,
  group,
  name: line.name,
  planned: line.budget,
  actual: line.actual,
  remaining: line.remaining,
  budgetItemUuid: line.budget_item_uuid,
});

const totalRow = (section: StatementRow['section'], group: string, name: string, totals: { budget: number; actual: number; remaining: number }): StatementRow => ({
  section,
  group,
  name,
  planned: totals.budget,
  actual: totals.actual,
  remaining: totals.remaining,
  total: true,
});

/** The summary as Close-Out's period statement lists it: what came in, what came off, what is left. */
export function summaryRows(statement: MonthlyStatementResponse): (KeyValueRowProps & { key: string; amount: number })[] {
  const s = statement.summary;
  return [
    { key: 'income', label: 'Actual income', amount: s.actual_income, value: null, plain: true },
    { key: 'monthly', label: 'Less: spent, monthly expenses', amount: s.monthly_actual, value: null },
    { key: 'envelopes', label: 'Less: planned envelopes', amount: -s.envelope_budget || 0, value: null },
    { key: 'goals', label: 'Less: saved to goals', amount: -s.savings_budget || 0, value: null, rule: 'ink' },
    { key: 'remaining', label: 'Actual remaining', amount: s.actual_remaining, value: null, total: true },
    { key: 'bills', label: 'Less: unpaid fixed bills', amount: -s.fixed_remaining || 0, value: null, rule: 'double' },
    { key: 'estimated', label: 'Estimated remaining', amount: s.estimated_remaining, value: null, total: true, large: true },
  ];
}

/** Every line the page's tables show, in their order: income, spending by group, goals. */
export function statementRows(statement: MonthlyStatementResponse): StatementRow[] {
  return [
    ...statement.income.lines.map(fromLine('Income', '')),
    ...(statement.income.lines.length ? [totalRow('Income', '', 'Total income', statement.income.totals)] : []),
    ...statement.spending.groups.flatMap((group) => {
      const name = groupName(group.type, group.subtype);
      return [...group.lines.map(fromLine('Spending', name)), totalRow('Spending', name, `Total ${name}`, group.totals)];
    }),
    ...(statement.spending.groups.length ? [totalRow('Spending', '', 'Total spending', statement.spending.totals)] : []),
    ...statement.goals.lines.map(fromLine('Goals', '')),
    ...(statement.goals.lines.length ? [totalRow('Goals', '', 'Total goals', statement.goals.totals)] : []),
  ];
}

const STATEMENT_COLUMNS: readonly CsvColumn<StatementRow>[] = [
  { name: 'section', value: (row) => row.section },
  { name: 'group', value: (row) => row.group },
  { name: 'line', value: (row) => row.name },
  { name: 'planned', value: (row) => csvAmount(row.planned) },
  { name: 'actual', value: (row) => csvAmount(row.actual) },
  { name: 'remaining', value: (row) => csvAmount(row.remaining) },
];

/** The CSV: the tables' lines, then the summary and the envelope account's transfers, each figure as the page shows it. */
export function statementCsv(statement: MonthlyStatementResponse): string {
  const rows: StatementRow[] = [
    ...statementRows(statement),
    ...summaryRows(statement).map((row) => ({ section: 'Summary' as const, group: '', name: String(row.label), planned: null, actual: row.amount, remaining: null })),
    ...(statement.envelope_transfers
      ? [{ section: 'Envelope account' as const, group: '', name: transfersLabel(statement.envelope_transfers), planned: null, actual: statement.envelope_transfers.net, remaining: null }]
      : []),
  ];
  return csvOf(STATEMENT_COLUMNS, rows);
}

/** What moved to the envelope account: its transfers and savings moves filed under the period, which the server counts together. */
const transfersLabel = (transfers: NonNullable<MonthlyStatementResponse['envelope_transfers']>): string =>
  `Moved to ${transfers.account_name} (${transfers.count} ${transfers.count === 1 ? 'transfer or savings move' : 'transfers or savings moves'})`;

/** The chart's bars: each part's plan and what actually moved, spending as its size. */
function planBars(statement: MonthlyStatementResponse) {
  const size = (amount: number) => Math.abs(centsOf(amount)) / 100;
  return [
    { part: 'Income', Planned: statement.summary.planned_income, Actual: statement.summary.actual_income },
    ...statement.spending.groups.map((group) => ({ part: groupName(group.type, group.subtype), Planned: group.totals.budget, Actual: size(group.totals.actual) })),
  ];
}

/** A phone: the chart's group names don't fit side by side under their bars, so they slant. */
const NARROW = '(max-width: 519px)';

const PlanChart: React.FC<{ statement: MonthlyStatementResponse; periodName: string }> = ({ statement, periodName }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const bars = planBars(statement);
  return (
    <ChartFigure
      card
      title="Plan and actual"
      note="Spending as what it came to"
      summary={`${periodName}: income ${ledgerMoney(statement.summary.actual_income)} of ${ledgerMoney(statement.summary.planned_income)} planned; ${bars.length - 1} spending groups.`}
      columns={['Part', 'Planned', 'Actual']}
      rows={bars.map((bar) => [bar.part, <Money key="planned" amount={bar.Planned} />, <Money key="actual" amount={bar.Actual} />])}
    >
      <Box height={narrow ? '292px' : '240px'}>
        <ResponsiveBar
          data={bars}
          keys={['Planned', 'Actual']}
          indexBy="part"
          groupMode="grouped"
          margin={{ top: 12, right: 12, bottom: narrow ? 84 : 32, left: 64 }}
          padding={0.25}
          innerPadding={2}
          colors={[chart.series[1] ?? chart.warning, chart.accent]}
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
  );
};

/** One table of the statement: its lines under Planned, Actual and Remaining, a subtotal in bold. */
const StatementTable: React.FC<{ title: string; column: string; rows: readonly StatementRow[]; emptyText: string }> = ({ title, column, rows, emptyText }) => (
  <TableCard title={title} minWidth="0px" {...(rows.length === 0 ? { empty: <EmptyState bare compact level="none" title={emptyText} /> } : {})}>
    <Table.Header>
      <Table.Row>
        <Table.ColumnHeaderCell>{column}</Table.ColumnHeaderCell>
        <MoneyHeaderCell className="max-sm:hidden">Planned</MoneyHeaderCell>
        <MoneyHeaderCell>Actual</MoneyHeaderCell>
        <MoneyHeaderCell>Remaining</MoneyHeaderCell>
      </Table.Row>
    </Table.Header>
    <Table.Body>
      {rows.map((row, at) => (
        <TableRow key={`${row.group}-${row.name}-${at}`}>
          <Table.RowHeaderCell>
            {row.total ? (
              <Text weight="bold">{row.name}</Text>
            ) : row.budgetItemUuid ? (
              <RowLink to={`/budget-items/${row.budgetItemUuid}/view`}>{row.name}</RowLink>
            ) : (
              row.name
            )}
          </Table.RowHeaderCell>
          {[row.planned, row.actual, row.remaining].map((amount, cell) => (
            <MoneyCell key={cell} {...(cell === 0 ? { className: 'max-sm:hidden' } : {})}>
              <Text weight={row.total ? 'bold' : 'regular'}>
                <Money amount={amount} tone={cell === 0 ? 'none' : 'negative'} />
              </Text>
            </MoneyCell>
          ))}
        </TableRow>
      ))}
    </Table.Body>
  </TableCard>
);

/** The page: the selected period's statement, as a band, the summary, a chart and the tables. */
const MonthlyStatementReportPage: React.FC = () => {
  const periodsQuery = useBudgetPeriodsQuery();
  const { currentPeriod } = useBudgetPeriodSelection(periodsQuery.data ?? EMPTY_LIST);
  // The page says so itself when the figures don't load.
  const statementQuery = useMonthlyStatementQuery(currentPeriod?.uuid, { meta: { suppressErrorToast: true } });
  const statement = statementQuery.data;
  const periodName = currentPeriod ? periodLabel(currentPeriod) : '';

  let body: React.ReactNode;
  if (periodsQuery.isError || statementQuery.isError) {
    body = (
      <ReportFailed
        title="The statement didn't load"
        onRetry={() => {
          if (periodsQuery.isError) void periodsQuery.refetch();
          if (statementQuery.isError) void statementQuery.refetch();
        }}
        retrying={periodsQuery.isRefetching || statementQuery.isRefetching}
      />
    );
  } else if (periodsQuery.isLoading || (currentPeriod && !statement)) {
    body = <PageLoader label="Loading the statement…" />;
  } else if (!currentPeriod || !statement) {
    body = (
      <EmptyState
        title="No budget period yet"
        description="Once the ledger has a budget month, this report shows its statement."
        action={
          <Button asChild variant="soft" color="gray">
            <Link to="/budgets">Open budget</Link>
          </Button>
        }
      />
    );
  } else {
    const rows = statementRows(statement);
    const s = statement.summary;
    const spendingPlanned = s.planned_monthly;
    body = (
      <>
        {statement.period.closed && (
          <Notice tone="neutral" title={`${periodName} is closed`}>
            Its budget and the transactions filed under it are read-only until an admin reopens it.
          </Notice>
        )}
        <StatBand label={`${periodName} in figures`}>
          <Stat lead label="Actual remaining" value={<Money amount={s.actual_remaining} />} note="Income less spending, envelopes and goals" />
          <Stat label="Income" value={<Money amount={s.actual_income} />} note={<>of <Money amount={s.planned_income} /> planned</>} />
          <Stat label="Monthly spending" value={<Money amount={s.monthly_actual} />} note={<>of <Money amount={spendingPlanned} /> planned</>} />
          <Stat label="Envelopes and goals" value={<Money amount={(centsOf(s.envelope_budget) + centsOf(s.savings_budget)) / 100} />} note="Set aside this month" />
        </StatBand>
        <SectionCard label="Statement" padded>
          <KeyValueList>
            {summaryRows(statement).map(({ key, amount, ...row }) => (
              <KeyValueRow key={key} {...row} value={<Money amount={amount} {...(row.total ? { tone: 'negative' as const } : {})} />} />
            ))}
          </KeyValueList>
          {statement.envelope_transfers && (
            <Text as="p" color="gray" mt="3" className={SMALL_TEXT}>
              {transfersLabel(statement.envelope_transfers)}: <Money amount={statement.envelope_transfers.net} />
            </Text>
          )}
        </SectionCard>
        <PlanChart statement={statement} periodName={periodName} />
        <StatementTable title="Income" column="Income" rows={rows.filter((row) => row.section === 'Income')} emptyText="No income items this month." />
        <StatementTable title="Spending" column="Budget item" rows={rows.filter((row) => row.section === 'Spending')} emptyText="No expense items this month." />
        <StatementTable title="Goals" column="Goal" rows={rows.filter((row) => row.section === 'Goals')} emptyText="No goals this month." />
      </>
    );
  }

  return (
    <PageContainer>
      <ReportHeader
        eyebrow={eyebrowText('Insights', periodName)}
        title="Monthly statement"
        description={periodName ? `Income, spending and savings in ${periodName}, against the plan.` : 'Income, spending and savings for a month, against the plan.'}
        actions={
          statement && currentPeriod ? (
            <ExportCsvButton files={[{ label: 'Statement', fileName: `monthly-statement-${periodKey(currentPeriod)}.csv`, build: () => statementCsv(statement) }]} />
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

export default MonthlyStatementReportPage;
