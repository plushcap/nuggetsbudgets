import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, DropdownMenu, Flex, Select, Table, Text } from '@radix-ui/themes';
import { ChevronDown } from 'lucide-react';
import toast from 'react-hot-toast';
import { investmentRangeQuery, queryString, counted } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import StatBand, { Stat } from '../components/StatBand';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import AdvisoryDisclaimer from '../components/AdvisoryDisclaimer';
import { Money } from '../components/LedgerMoneyFormat';
import { cx } from '../components/templateStyles';
import { lossTone, DESKTOP_ONLY, PHONE_ONLY } from '../components/investments/reportFigures';
import { sharesText } from '../components/investments/LotsTable';
import DividendYearCards from '../components/investments/DividendYearCards';
import { useDividendYearQuery } from '../hooks/queries';
import { useRealizedGainLossQuery, useWashSalesQuery, useDividendHistoryQuery } from '../hooks/queries/investments';
import { downloadCsv, type InvestmentDateRange } from '../services/api/investments';
import { centsToAmount, sumCents } from '../utils/currency';
import { MEDIUM_DATE, formatCalendarDate, todayLocal } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { logger } from '../utils/logger';

/** The `?year=` that shows every year on record. */
const ALL_YEARS = 'all';
/** How many years back the picker lists, this year first. */
const YEARS_LISTED = 10;

/** The tax year the address names: a year, every year, or (unnamed or unreadable) this year. */
function chosenYear(param: string | null, thisYear: string): string {
  if (param === ALL_YEARS) return ALL_YEARS;
  return param && /^(19|20)\d{2}$/.test(param) ? param : thisYear;
}

/** A tax year's days: the calendar year. Every year is no range at all. */
const yearRange = (year: string): InvestmentDateRange => (year === ALL_YEARS ? {} : { start_date: `${year}-01-01`, end_date: `${year}-12-31` });

/** How a dividend is taxed: at the lower rates, as other income, or some of each (a fund's qualified share). */
const dividendClassOf = ({ total_amount, qualified_amount }: { total_amount: number; qualified_amount: number }): string =>
  qualified_amount === 0 ? 'Ordinary' : qualified_amount >= total_amount ? 'Qualified' : 'Part qualified';

const InvestmentTaxPage: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const thisYear = todayLocal().slice(0, 4);
  const year = chosenYear(params.get('year'), thisYear);
  const range = yearRange(year);

  const realizedQuery = useRealizedGainLossQuery(undefined, range);
  const washSalesQuery = useWashSalesQuery(range);
  const dividendsQuery = useDividendHistoryQuery(undefined, range);
  const realized = realizedQuery.data ?? EMPTY_LIST;
  const washSales = washSalesQuery.data ?? EMPTY_LIST;
  const dividends = dividendsQuery.data;
  // What the tax estimate counts, which is a year's: every year on record has only the list.
  const dividendYearQuery = useDividendYearQuery(year === ALL_YEARS ? undefined : Number(year));
  const dividendYear = dividendYearQuery.data;
  const queries = [realizedQuery, washSalesQuery, dividendsQuery, dividendYearQuery];
  const isLoading = queries.some((query) => query.isLoading);
  const failed = queries.find((query) => query.isError);

  // This year and the nine before it, and a year the address names from further back.
  const years = Array.from({ length: YEARS_LISTED }, (_, back) => String(Number(thisYear) - back));
  if (year !== ALL_YEARS && !years.includes(year)) years.push(year);

  const chooseYear = (next: string) => {
    const nextParams = new URLSearchParams(params);
    if (next === thisYear) nextParams.delete('year');
    else nextParams.set('year', next);
    setParams(nextParams, { replace: true });
  };

  // Each export covers the year on screen, and is named for it.
  // (The whole path is written at each call, where the backend's API contract test reads it.)
  const rangeQuery = queryString(investmentRangeQuery, range);
  const exportCsv = async (endpoint: string, name: string) => {
    const file = year === ALL_YEARS ? `${name}.csv` : `${name}-${year}.csv`;
    try {
      await downloadCsv(endpoint, file);
    } catch (err) {
      logger.error({ err }, 'CSV export failed');
      toast.error('Export failed');
    }
  };
  const exportRealized = () => void exportCsv(`/investments/export/realized-gain-loss.csv${rangeQuery}`, 'realized-gain-loss');
  const exportDividends = () => void exportCsv(`/investments/export/dividends.csv${rangeQuery}`, 'dividends');

  // Form 8949 reports short-term and long-term sales apart: each term's proceeds, basis and gain.
  const termTotals = (longTerm: boolean) => {
    const rows = realized.filter((row) => row.is_long_term === longTerm);
    return {
      count: rows.length,
      proceeds: centsToAmount(sumCents(rows.map((row) => row.proceeds))),
      basis: centsToAmount(sumCents(rows.map((row) => row.basis_consumed))),
      gain: centsToAmount(sumCents(rows.map((row) => row.realized_gain_loss))),
    };
  };
  const shortTerm = termTotals(false);
  const longTerm = termTotals(true);
  const netRealized = centsToAmount(sumCents([shortTerm.gain, longTerm.gain]));
  const disallowedCents = sumCents(washSales.map((sale) => sale.disallowed_loss));
  const dividendCount = dividends?.records.length ?? 0;

  const period = year === ALL_YEARS ? 'every year on record' : year;

  if (failed) {
    return (
      <PageContainer>
        <LoadError
          title="The tax figures didn't load"
          message="The realized gains, dividends and wash sales didn't all load. Nothing has changed; try again."
          error={failed.error}
          onRetry={() => queries.forEach((query) => void query.refetch())}
          retrying={queries.some((query) => query.isFetching)}
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        eyebrow="Investments · Tax"
        title="Realized gains & wash sales"
        subtitle={`Schedule D / Form 8949 inputs for ${period}.`}
        actions={
          <>
            <Flex align="center" gap="2">
              <Text as="label" htmlFor="tax-year" color="gray" weight="medium" className="note-text">
                Tax year
              </Text>
              <Select.Root size="3" value={year} onValueChange={chooseYear}>
                <Select.Trigger id="tax-year" />
                <Select.Content position="popper" align="end">
                  {years.map((option) => (
                    <Select.Item key={option} value={option}>
                      {option}
                    </Select.Item>
                  ))}
                  <Select.Separator />
                  <Select.Item value={ALL_YEARS}>All years</Select.Item>
                </Select.Content>
              </Select.Root>
            </Flex>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                <Button size="3" variant="soft" color="gray">
                  Export CSV
                  <ChevronDown size={16} aria-hidden="true" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                <DropdownMenu.Item onSelect={exportRealized}>Realized gain/loss</DropdownMenu.Item>
                <DropdownMenu.Item onSelect={exportDividends}>Dividend income</DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          </>
        }
      />
      <PageStack>
        <InvestmentsTabs />
        {isLoading ? (
          <PageLoader label="Loading realized gains…" />
        ) : (
          <>
            <StatBand label={`Tax totals for ${period}`}>
              <Stat
                lead
                label="Net realized"
                tone={lossTone(netRealized)}
                value={<Money amount={netRealized} plusSign />}
                note={
                  <>
                    Short <Money amount={shortTerm.gain} plusSign /> · Long <Money amount={longTerm.gain} plusSign />
                  </>
                }
              />
              <Stat
                label="Dividends"
                value={<Money amount={dividendYear?.counted.ordinary_dividends ?? dividends?.total ?? 0} />}
                note={
                  <>
                    Qualified <Money amount={dividendYear?.counted.qualified_dividends ?? dividends?.qualified ?? 0} />
                    {dividendYear && ' · Taxable accounts'}
                  </>
                }
              />
              <Stat
                label="Wash sales"
                tone={disallowedCents > 0 ? 'amber' : 'green'}
                value={<Money amount={centsToAmount(disallowedCents)} />}
                note={disallowedCents > 0 ? `Disallowed across ${counted(washSales.length, 'loss', 'losses')}` : 'No disallowed losses'}
              />
            </StatBand>

            <TableCard
              title="Realized gain/loss"
              note={realized.length > 0 ? counted(realized.length, 'sale', 'sales') : undefined}
              actions={
                <Button size="2" variant="soft" color="gray" onClick={exportRealized}>
                  Export CSV
                </Button>
              }
              minWidth="0"
              empty={
                realized.length === 0 ? (
                  <EmptyState bare compact level={3} title="No sales to report" description={`Nothing was sold in ${period}.`} />
                ) : undefined
              }
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Sold</Table.ColumnHeaderCell>
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Shares</MoneyHeaderCell>
                  <MoneyHeaderCell>Proceeds</MoneyHeaderCell>
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Basis</MoneyHeaderCell>
                  <MoneyHeaderCell>Gain/loss</MoneyHeaderCell>
                  <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Term</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {realized.map((row, at) => {
                  const sold = formatCalendarDate(row.sell_date, undefined, MEDIUM_DATE);
                  const term = row.is_long_term ? 'Long' : 'Short';
                  return (
                    <TableRow key={`${row.security_id}-${row.sell_date}-${at}`} align="center">
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <Text weight="medium">{row.ticker}</Text>
                          {/* A phone's table keeps three columns: the day, the term and the basis move under their neighbours. */}
                          <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                            {sold} · {term}
                            {row.is_wash_sale && ' · wash sale'}
                          </Text>
                        </Flex>
                      </Table.RowHeaderCell>
                      <Table.Cell className={cx('whitespace-nowrap', DESKTOP_ONLY)}>{sold}</Table.Cell>
                      <Table.Cell justify="end" className={DESKTOP_ONLY}>
                        {sharesText(row.shares_consumed)}
                      </Table.Cell>
                      <MoneyCell>
                        <Flex direction="column" align="end">
                          <Money amount={row.proceeds} />
                          <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                            Basis <Money amount={row.basis_consumed} />
                          </Text>
                        </Flex>
                      </MoneyCell>
                      <MoneyCell className={DESKTOP_ONLY}>
                        <Money amount={row.basis_consumed} />
                      </MoneyCell>
                      <MoneyCell>
                        <Money amount={row.realized_gain_loss} tone="signed" plusSign />
                      </MoneyCell>
                      <Table.Cell className={DESKTOP_ONLY}>
                        <Flex align="center" gap="2" className="whitespace-nowrap">
                          {term}
                          {row.is_wash_sale && <Badge color="amber">Wash sale</Badge>}
                        </Flex>
                      </Table.Cell>
                    </TableRow>
                  );
                })}
                {[
                  { label: 'Short-term total', totals: shortTerm },
                  { label: 'Long-term total', totals: longTerm },
                ]
                  .filter(({ totals }) => totals.count > 0)
                  .map(({ label, totals }) => (
                    <Table.Row key={label} align="center" className="bg-[var(--surface-subtle)]">
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <Text weight="bold">{label}</Text>
                          <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                            {counted(totals.count, 'sale', 'sales')}
                          </Text>
                        </Flex>
                      </Table.RowHeaderCell>
                      <Table.Cell className={DESKTOP_ONLY}>
                        <Text color="gray" className="note-text">
                          {counted(totals.count, 'sale', 'sales')}
                        </Text>
                      </Table.Cell>
                      <Table.Cell className={DESKTOP_ONLY} />
                      <MoneyCell className="font-bold">
                        <Flex direction="column" align="end">
                          <Money amount={totals.proceeds} />
                          <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                            Basis <Money amount={totals.basis} />
                          </Text>
                        </Flex>
                      </MoneyCell>
                      <MoneyCell className={cx('font-bold', DESKTOP_ONLY)}>
                        <Money amount={totals.basis} />
                      </MoneyCell>
                      <MoneyCell className="font-bold">
                        <Money amount={totals.gain} tone="signed" plusSign />
                      </MoneyCell>
                      <Table.Cell className={DESKTOP_ONLY} />
                    </Table.Row>
                  ))}
              </Table.Body>
            </TableCard>

            {dividendYear && <DividendYearCards year={dividendYear} />}

            <TableCard
              title="Dividend income"
              note={dividendCount > 0 ? counted(dividendCount, 'payment', 'payments') : undefined}
              actions={
                <Button size="2" variant="soft" color="gray" onClick={exportDividends}>
                  Export CSV
                </Button>
              }
              minWidth="0"
              empty={
                dividendCount === 0 ? (
                  <EmptyState bare compact level={3} title="No dividends to report" description={`No dividend was paid in ${period}.`} />
                ) : undefined
              }
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Paid</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
                  <MoneyHeaderCell>Amount</MoneyHeaderCell>
                  <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Class</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {(dividends?.records ?? []).map((record, at) => {
                  const dividendClass = dividendClassOf(record);
                  return (
                    <TableRow key={`${record.ticker}-${record.pay_date}-${at}`} align="center">
                      <Table.Cell className="whitespace-nowrap">{record.pay_date ? formatCalendarDate(record.pay_date, undefined, MEDIUM_DATE) : '—'}</Table.Cell>
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          {record.transaction_uuid ? (
                            <RowLink to={`/transactions/${record.transaction_uuid}`}>{record.ticker ?? 'Unnamed'}</RowLink>
                          ) : (
                            <Text weight="medium">{record.ticker ?? 'Unnamed'}</Text>
                          )}
                          <Text color="gray" weight="regular" className="note-text">
                            {record.account_name}
                          </Text>
                          <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                            {dividendClass}
                            {record.is_reinvested && ' · reinvested'}
                          </Text>
                        </Flex>
                      </Table.RowHeaderCell>
                      <MoneyCell>
                        <Money amount={record.total_amount} />
                      </MoneyCell>
                      <Table.Cell className={DESKTOP_ONLY}>
                        <Flex align="center" gap="2" className="whitespace-nowrap">
                          {dividendClass}
                          {record.is_reinvested && <Badge color="gray">Reinvested</Badge>}
                        </Flex>
                      </Table.Cell>
                    </TableRow>
                  );
                })}
              </Table.Body>
            </TableCard>

            {washSales.length > 0 && (
              <TableCard title="Wash sales" note="Losses the 30-day rule disallows" minWidth="0">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Sold</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Replacement purchase</Table.ColumnHeaderCell>
                    <MoneyHeaderCell>Disallowed loss</MoneyHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {washSales.map((sale, at) => {
                    const sold = formatCalendarDate(sale.sell_date, undefined, MEDIUM_DATE);
                    // The replacement lot's own day: before the sale or after it. The day the match was
                    // recorded under (detection_date) is the sale's for either, so it can't say which.
                    const replacement = sale.replacement_date
                      ? `Bought ${formatCalendarDate(sale.replacement_date, undefined, MEDIUM_DATE)}`
                      : 'Bought within 30 days of the sale';
                    return (
                      <TableRow key={`${sale.ticker}-${sale.sell_date}-${at}`} align="center">
                        <Table.RowHeaderCell>
                          <Flex direction="column">
                            <Text weight="medium">{sale.ticker}</Text>
                            <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                              Sold {sold}. Replacement: {replacement.charAt(0).toLowerCase() + replacement.slice(1)}.
                            </Text>
                          </Flex>
                        </Table.RowHeaderCell>
                        <Table.Cell className={cx('whitespace-nowrap', DESKTOP_ONLY)}>{sold}</Table.Cell>
                        <Table.Cell className={DESKTOP_ONLY}>{replacement}</Table.Cell>
                        <MoneyCell>
                          <Money amount={sale.disallowed_loss} />
                        </MoneyCell>
                      </TableRow>
                    );
                  })}
                </Table.Body>
              </TableCard>
            )}

            <AdvisoryDisclaimer />
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default InvestmentTaxPage;
