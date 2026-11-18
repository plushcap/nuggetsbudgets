import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { Box, Button, Flex, Table, Text } from '@radix-ui/themes';
import { ResponsiveBar } from '@nivo/bar';
import { REPORT_PAGE_LIMITS, isCalendarDay, type MerchantSpendingLine, type SpendingByMerchantResponse } from '@nuggets/shared';
import { getSpendingByMerchant } from '../services/api';
import { useBudgetPeriodsQuery, useSpendingByMerchantQuery } from '../hooks/queries';
import { useBudgetPeriodSelection, periodLabel } from '../hooks/useBudgetPeriodSelection';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { useChartTheme } from '../hooks/useChartTheme';
import { EMPTY_LIST } from '../utils/emptyList';
import { centsOf } from '../utils/currency';
import { formatCalendarDate } from '../utils/dateUtils';
import { csvAmount, csvOf, everyPage, type CsvColumn } from '../utils/reportCsv';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import ReportHeader from '../components/ReportHeader';
import ReportTabs from '../components/ReportTabs';
import ReportFailed from '../components/reports/ReportFailed';
import ExportCsvButton from '../components/reports/ExportCsvButton';
import { ChartTooltipBox } from '../components/reports/TrendChart';
import StatBand, { Stat } from '../components/StatBand';
import FilterBar, { FilterChip } from '../components/FilterBar';
import RadixDatePicker from '../components/RadixDatePicker';
import ChartFigure from '../components/ChartFigure';
import SectionCard from '../components/SectionCard';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import EmptyState from '../components/EmptyState';
import { eyebrowText } from '../components/Eyebrow';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { SMALL_TEXT } from '../components/templateStyles';

/**
 * Spending by merchant: the merchants of a range of days ranked by what was spent with them
 * (GET /reports/spending-by-merchant: each merchant's net, as its page counts it, over income and
 * expense rows, so a refund nets out and a transfer isn't spending), the top ten as a chart, and
 * every merchant in a paged table that opens the merchant. The range is the month the header's
 * stepper selects, or days chosen here (`start_date` and `end_date` in the address).
 */

const PAGE_SIZE = REPORT_PAGE_LIMITS.defaultLimit;

/** A merchant's line as the table shows it and the CSV writes it. */
export interface MerchantRow extends MerchantSpendingLine {
  rank: number;
  /** Its net per transaction, from whole cents. */
  average: number;
  /** Its share of every ranked merchant's spending, as text ("12.3%"). */
  share: string;
}

/** A part of a whole as "12.3%", in whole cents, rounded to a tenth. */
const shareOf = (partCents: number, wholeCents: number): string =>
  wholeCents === 0 ? '' : `${(Math.round((partCents * 1000) / wholeCents) / 10).toFixed(1)}%`;

/** The ranking's lines from `from` on (the rank of the first), with what the table works out of each. */
export function merchantRows(lines: readonly MerchantSpendingLine[], totalNet: number, from: number): MerchantRow[] {
  return lines.map((line, at) => {
    const cents = centsOf(line.net);
    return {
      ...line,
      rank: from + at,
      average: line.transaction_count ? Math.round(cents / line.transaction_count) / 100 : 0,
      share: shareOf(cents, centsOf(totalNet)),
    };
  });
}

const MERCHANT_COLUMNS: readonly CsvColumn<MerchantRow>[] = [
  { name: 'rank', value: (row) => row.rank },
  { name: 'merchant', value: (row) => row.name },
  { name: 'net', value: (row) => csvAmount(row.net) },
  { name: 'transactions', value: (row) => row.transaction_count },
  { name: 'average', value: (row) => csvAmount(row.average) },
  { name: 'last_transaction', value: (row) => row.last_date },
  { name: 'share_of_spending', value: (row) => row.share },
];

/** The CSV: every ranked merchant over the range, all pages, as the table shows them. */
export async function merchantCsv(range: { start_date: string; end_date: string }): Promise<string> {
  let totalNet = 0;
  const lines = await everyPage(async (page, limit) => {
    const answer = await getSpendingByMerchant({ ...range, page, limit });
    totalNet = answer.total_net;
    return { rows: answer.merchants, total: answer.merchant_count };
  }, REPORT_PAGE_LIMITS.maxLimit);
  return csvOf(MERCHANT_COLUMNS, merchantRows(lines, totalNet, 1));
}

const day = (value: string) => formatCalendarDate(value, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });

const TopChart: React.FC<{ report: SpendingByMerchantResponse }> = ({ report }) => {
  const chart = useChartTheme();
  // Biggest at the top: nivo draws a horizontal chart's first bar at the bottom.
  const bars = [...report.top].reverse().map((line) => ({ merchant: line.name, Spent: Math.abs(centsOf(line.net)) / 100, uuid: line.merchant_uuid }));
  const longest = Math.max(...report.top.map((line) => line.name.length), 8);
  const [first] = report.top;
  return (
    <ChartFigure
      card
      title="Top merchants"
      note="What was spent, refunds netted out"
      summary={first ? `${first.name} took the most: ${ledgerMoney(Math.abs(first.net))} of ${ledgerMoney(Math.abs(report.total_net))} spent with ${report.merchant_count} merchants.` : 'No spending.'}
      columns={['Merchant', 'Spent']}
      rows={report.top.map((line) => [line.name, <Money key="net" amount={line.net} />])}
    >
      <Box height={`${Math.max(160, bars.length * 32 + 40)}px`}>
        <ResponsiveBar
          data={bars}
          keys={['Spent']}
          indexBy="merchant"
          layout="horizontal"
          margin={{ top: 8, right: 16, bottom: 28, left: Math.min(200, longest * 7 + 16) }}
          padding={0.3}
          colors={[chart.accent]}
          enableGridX
          enableGridY={false}
          axisTop={null}
          axisRight={null}
          axisLeft={{ tickSize: 0, tickPadding: 8, format: (label) => (String(label).length > 26 ? `${String(label).slice(0, 25)}…` : String(label)) }}
          axisBottom={{ tickSize: 0, tickPadding: 8, tickValues: 4, format: (value) => ledgerMoney(Number(value), { compact: true }) }}
          enableLabel={false}
          theme={chart.nivo}
          tooltip={({ value, indexValue }) => (
            <ChartTooltipBox>
              {indexValue}: {ledgerMoney(Number(value))}
            </ChartTooltipBox>
          )}
        />
      </Box>
    </ChartFigure>
  );
};

const MerchantSpendingReportPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const periodsQuery = useBudgetPeriodsQuery();
  const { currentPeriod } = useBudgetPeriodSelection(periodsQuery.data ?? EMPTY_LIST);
  const { today } = useHouseholdToday();

  // Days chosen here win; else the selected month's; else this month so far.
  // A day the address names that isn't one is no choice at all: the month's days stand.
  const customStart = searchParams.get('start_date');
  const customEnd = searchParams.get('end_date');
  const custom = !!customStart && !!customEnd && isCalendarDay(customStart) && isCalendarDay(customEnd);
  const startDate = custom ? customStart : (currentPeriod?.start_date ?? `${today.slice(0, 7)}-01`);
  const endDate = custom ? customEnd : (currentPeriod?.end_date ?? today);
  const page = Math.max(1, Number.parseInt(searchParams.get('page') ?? '1', 10) || 1);
  const waiting = !custom && periodsQuery.isLoading;

  const setParams = (values: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(values)) {
      if (value === null || value === '') next.delete(key);
      else next.set(key, value);
    }
    setSearchParams(next, { replace: true });
  };

  const backwards = startDate > endDate;
  const reportQuery = useSpendingByMerchantQuery(
    waiting || backwards ? {} : { start_date: startDate, end_date: endDate, page, limit: PAGE_SIZE },
    { meta: { suppressErrorToast: true } },
  );
  const report = reportQuery.data;
  const rangeName = !custom && currentPeriod ? periodLabel(currentPeriod) : `${day(startDate)} – ${day(endDate)}`;

  const filters = (
    <FilterBar label="Report options">
      <Flex align="center" gap="2">
        <Text as="span" id="merchant-start" color="gray" className={SMALL_TEXT}>
          From
        </Text>
        <RadixDatePicker size="2" whileInvalid="keep" aria-labelledby="merchant-start" value={startDate} onChange={(value) => setParams({ start_date: value, end_date: endDate, page: null })} />
      </Flex>
      <Flex align="center" gap="2">
        <Text as="span" id="merchant-end" color="gray" className={SMALL_TEXT}>
          To
        </Text>
        <RadixDatePicker size="2" whileInvalid="keep" aria-labelledby="merchant-end" value={endDate} onChange={(value) => setParams({ start_date: startDate, end_date: value, page: null })} />
      </Flex>
      {currentPeriod && (
        <FilterChip pressed={!custom} onPressedChange={(pressed) => (pressed ? setParams({ start_date: null, end_date: null, page: null }) : setParams({ start_date: startDate, end_date: endDate }))}>
          {periodLabel(currentPeriod)}
        </FilterChip>
      )}
    </FilterBar>
  );

  let body: React.ReactNode;
  if (backwards) {
    body = <EmptyState title="The range ends before it starts" description="Choose a To date on or after the From date." />;
  } else if (reportQuery.isError) {
    body = <ReportFailed title="The ranking didn't load" onRetry={() => void reportQuery.refetch()} retrying={reportQuery.isRefetching} />;
  } else if (!report) {
    body = <PageLoader label="Loading the ranking…" />;
  } else if (report.merchant_count === 0) {
    body = <EmptyState title="No spending with a merchant" description={`Nothing was spent with a merchant in ${rangeName}.`} />;
  } else if (report.merchants.length === 0) {
    // A page past the last (an old link): the ranking is shorter now.
    body = (
      <EmptyState
        title="No merchants on this page"
        description={`The ranking has ${report.merchant_count} ${report.merchant_count === 1 ? 'merchant' : 'merchants'}.`}
        action={
          <Button variant="soft" color="gray" onClick={() => setParams({ page: null })}>
            Go to the first page
          </Button>
        }
      />
    );
  } else {
    const rows = merchantRows(report.merchants, report.total_net, (report.page - 1) * report.limit + 1);
    const [top] = report.top;
    body = (
      <>
        <StatBand label={`Spending in ${rangeName}`}>
          <Stat lead label="Spent with merchants" value={<Money amount={report.total_net} />} note={`${report.merchant_count} ${report.merchant_count === 1 ? 'merchant' : 'merchants'}`} />
          {top && <Stat label="Most spent with" value={<Money amount={top.net} />} note={top.name} />}
          <Stat
            label="No merchant"
            value={<Money amount={report.no_merchant.net} />}
            note={`${report.no_merchant.transaction_count} ${report.no_merchant.transaction_count === 1 ? 'expense' : 'expenses'}`}
          />
        </StatBand>
        {report.top.length > 0 ? (
          <TopChart report={report} />
        ) : (
          <SectionCard label="Top merchants" flush padded>
            <EmptyState bare compact level="none" title="Nothing to chart." />
          </SectionCard>
        )}
        <TableCard
          title="By merchant"
          note="Net of refunds; transfers and card payments left out"
          minWidth="0px"
          footer={
            <SharedPagination
              variant="footer"
              currentPage={report.page}
              totalPages={Math.max(1, Math.ceil(report.merchant_count / report.limit))}
              totalItems={report.merchant_count}
              itemsPerPage={report.limit}
              onPageChange={(next) => setParams({ page: next === 1 ? null : String(next) })}
              itemLabel="merchants"
            />
          }
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>#</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Merchant</Table.ColumnHeaderCell>
              <MoneyHeaderCell>Net</MoneyHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">Transactions</MoneyHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">Average</MoneyHeaderCell>
              <Table.ColumnHeaderCell className="max-sm:hidden">Last</Table.ColumnHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">Share</MoneyHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((row) => (
              <TableRow key={row.merchant_uuid}>
                <Table.Cell>
                  <Text color="gray">{row.rank}</Text>
                </Table.Cell>
                <Table.RowHeaderCell>
                  <RowLink to={`/settings/merchants/${row.merchant_uuid}/view`}>{row.name}</RowLink>
                </Table.RowHeaderCell>
                <MoneyCell>
                  <Money amount={row.net} tone="negative" />
                </MoneyCell>
                <Table.Cell justify="end" className="max-sm:hidden">
                  {row.transaction_count}
                </Table.Cell>
                <Table.Cell justify="end" className="max-sm:hidden">
                  <Money amount={row.average} />
                </Table.Cell>
                <Table.Cell className="max-sm:hidden whitespace-nowrap">{day(row.last_date)}</Table.Cell>
                <Table.Cell justify="end" className="max-sm:hidden">
                  <Text color="gray">{row.share}</Text>
                </Table.Cell>
              </TableRow>
            ))}
          </Table.Body>
        </TableCard>
      </>
    );
  }

  return (
    <PageContainer>
      <ReportHeader
        eyebrow={eyebrowText('Insights', rangeName)}
        title="Spending by merchant"
        description="Where the money went, merchant by merchant, and how often."
        actions={
          report && report.merchant_count > 0 ? (
            <ExportCsvButton
              files={[{ label: 'By merchant', fileName: `spending-by-merchant-${startDate}-to-${endDate}.csv`, build: () => merchantCsv({ start_date: startDate, end_date: endDate }) }]}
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

export default MerchantSpendingReportPage;
