import React, { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, Flex, Select, Table, Text, VisuallyHidden } from '@radix-ui/themes';
import { Paperclip } from 'lucide-react';
import { PAYCHECK_PAGE_MAX, amountCents, centsAmount, type PaycheckListItem, type PaycheckReport } from '@nuggets/shared';
import { useEmployersQuery, useHouseholdPeopleQuery, usePaycheckCategoriesQuery, usePaycheckSummaryQuery, usePaychecksQuery } from '../hooks/queries';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { useUrlParams } from '../hooks/useUrlParams';
import { EMPTY_LIST } from '../utils/emptyList';
import { mediumDate, monthDay } from '../utils/dateUtils';
import { asPrinted } from '../utils/paychecks';
import { uuidParam } from '../utils/uuidParam';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import StatBand, { Stat } from '../components/StatBand';
import FilterBar, { FilterField } from '../components/FilterBar';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import EmptyState from '../components/EmptyState';
import PaycheckTabs from '../components/paychecks/PaycheckTabs';
import GrossPayChart, { periodBar, type GrossPayBar } from '../components/paychecks/GrossPayChart';
import { eyebrowText } from '../components/Eyebrow';
import { Money } from '../components/LedgerMoneyFormat';
import { rowClick } from '../components/StretchedLink';
import { cx } from '../components/templateStyles';

const PAGE_SIZE = 50;
const ALL = 'all';
const YEAR = /^\d{4}$/;
/** Columns a phone's table leaves out; the person and employer move under the date there. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

/** A year's or every year's figures from the summary, added up: what the band shows. */
export function yearFigures(report: PaycheckReport | undefined, year: string | null) {
  const periods = (report?.periods ?? []).filter((period) => year === null || period.period === year);
  const sum = (pick: (period: PaycheckReport['periods'][number]) => number) => centsAmount(periods.reduce((cents, period) => cents + amountCents(pick(period)), 0));
  return {
    count: periods.reduce((count, period) => count + period.paycheck_count, 0),
    gross: sum((period) => period.gross_pay),
    takenOff: asPrinted('comes_off_net', sum((period) => period.effect_totals.comes_off_net)),
    onTop: sum((period) => period.effect_totals.no_effect),
    net: sum((period) => period.net_pay),
  };
}

/** A paycheck's row in words, for its link: "Nov 15, 2026, Robin, Acme" (a day may have two checks). */
const rowName = (paycheck: PaycheckListItem) =>
  [mediumDate(paycheck.pay_date), paycheck.sequence > 1 ? `check ${paycheck.sequence}` : null, paycheck.person.name, paycheck.employer.name].filter(Boolean).join(', ');

/** A paycheck's bar in the chart: by its pay date, named in full in the tooltip and the data table. */
const paycheckBar = (paycheck: PaycheckListItem): GrossPayBar => ({
  key: paycheck.uuid,
  label: monthDay(paycheck.pay_date),
  name: rowName(paycheck),
  gross_pay: paycheck.gross_pay,
  net_pay: paycheck.net_pay,
  totals: paycheck.totals,
});

/** What the chart draws: a year's paychecks one by one (by month past PAYCHECK_PAGE_MAX), every year's by year. */
type ChartView = Pick<React.ComponentProps<typeof GrossPayChart>, 'bars' | 'title' | 'unit'>;

/**
 * Paychecks: each paystub's record, newest pay date first, with the year's figures above them
 * (GET /paychecks/summary by year: gross pay, what came off it, take-home, and what the employer
 * paid on top when there was some), and a chart of where the gross pay went: each of the year's
 * paychecks split into take-home and each group that came off it (a year of more than
 * PAYCHECK_PAGE_MAX by month), or every year's by year. The groups are the ledger's own, so the figures go by their
 * effect on pay; a paycheck's page and the report break them down by group. The filters (person,
 * employer, year) live in the address, so a link opens the same view; the year is the household's
 * current one unless the address says another, or `all`.
 */
const PaychecksPage: React.FC = () => {
  const navigate = useNavigate();
  // A filter's new choice takes the list back to its first page (`page: null`).
  const { params, set: setParams, clear, page } = useUrlParams({ replace: true });
  const { today } = useHouseholdToday();
  const thisYear = today.slice(0, 4);
  const person = uuidParam(params, 'person');
  const employer = uuidParam(params, 'employer');
  const yearParam = params.get('year');
  const year = yearParam === ALL ? null : yearParam && YEAR.test(yearParam) ? yearParam : thisYear;
  const filtered = person !== undefined || employer !== undefined || yearParam !== null;
  const clearFilters = () => clear();

  const range = year === null ? {} : { from: `${year}-01-01`, to: `${year}-12-31` };
  const { data: peopleData } = useHouseholdPeopleQuery();
  const people = peopleData?.people ?? EMPTY_LIST;
  // Archived employers too: their paychecks are in the ledger all the same.
  const { data: employers = EMPTY_LIST } = useEmployersQuery(true);
  // The years that have paychecks, for the year filter, whoever they are for.
  const yearsQuery = usePaycheckSummaryQuery({ period: 'year' }, { meta: { suppressErrorToast: true } });
  const bandQuery = usePaycheckSummaryQuery({ period: 'year', person, employer, ...range }, { meta: { suppressErrorToast: true } });
  const listQuery = usePaychecksQuery({ page, limit: PAGE_SIZE, person, employer, ...range });
  const { data: tree } = usePaycheckCategoriesQuery({ meta: { suppressErrorToast: true } });
  const figures = yearFigures(bandQuery.data, year);
  // The chart reads a year's paychecks in one page, oldest first once reversed, or past a page's
  // most its months; the year's count (the band's) decides which, before either is read.
  const byMonth = year !== null && figures.count > PAYCHECK_PAGE_MAX;
  const chartQuery = usePaychecksQuery(
    { page: 1, limit: PAYCHECK_PAGE_MAX, person, employer, ...range },
    { enabled: year !== null && figures.count > 0 && !byMonth, meta: { suppressErrorToast: true } },
  );
  const monthsQuery = usePaycheckSummaryQuery({ period: 'month', person, employer, ...range }, { enabled: byMonth, meta: { suppressErrorToast: true } });

  const years = useMemo(() => {
    const found = new Set((yearsQuery.data?.periods ?? []).map((period) => period.period.slice(0, 4)));
    found.add(thisYear);
    if (year) found.add(year);
    return [...found].sort().reverse();
  }, [yearsQuery.data, thisYear, year]);

  const yearLabel = year === null ? 'All years' : year === thisYear ? `${year} to date` : year;
  const paychecks = listQuery.data?.paychecks ?? EMPTY_LIST;

  const chartView = useMemo((): ChartView | null => {
    if (year === null) return bandQuery.data ? { bars: bandQuery.data.periods.map(periodBar), title: 'Where gross pay went, by year', unit: 'year' } : null;
    if (byMonth) return monthsQuery.data ? { bars: monthsQuery.data.periods.map(periodBar), title: 'Where gross pay went, by month', unit: 'month' } : null;
    // Never the placeholder (the last filters' paychecks, which the list keeps while the next
    // page loads, and keeps while the chart's query is off for a year with none).
    return chartQuery.data && !chartQuery.isPlaceholderData
      ? { bars: [...chartQuery.data.paychecks].reverse().map(paycheckBar), title: 'Where each paycheck went', unit: 'paycheck' }
      : null;
  }, [year, byMonth, bandQuery.data, monthsQuery.data, chartQuery.data, chartQuery.isPlaceholderData]);
  const pagination = listQuery.data?.pagination;

  const header = (
    <PageHeader
      eyebrow={eyebrowText('Ledger', year ?? 'All years')}
      title="Paychecks"
      subtitle="Each paystub from gross pay to take-home: what was earned, the taxes and deductions, and where it was deposited."
      actions={
        <Button size="3" asChild>
          <Link to="/paychecks/new">Add paycheck</Link>
        </Button>
      }
    />
  );

  const filters = (
    <FilterBar
      label="Filter paychecks"
      {...(filtered
        ? {
            actions: (
              <Button size="2" variant="ghost" onClick={clearFilters}>
                Clear filters
              </Button>
            ),
          }
        : {})}
    >
      <FilterField label="Person" htmlFor="paychecks-person-filter">
        <Select.Root size="2" value={person ?? ALL} onValueChange={(value) => setParams({ person: value === ALL ? null : value, page: null })}>
          <Select.Trigger id="paychecks-person-filter" />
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
      <FilterField label="Employer" htmlFor="paychecks-employer-filter">
        <Select.Root size="2" value={employer ?? ALL} onValueChange={(value) => setParams({ employer: value === ALL ? null : value, page: null })}>
          <Select.Trigger id="paychecks-employer-filter" />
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
      <FilterField label="Year" htmlFor="paychecks-year-filter">
        <Select.Root size="2" value={year ?? ALL} onValueChange={(value) => setParams({ year: value === thisYear ? null : value, page: null })}>
          <Select.Trigger id="paychecks-year-filter" />
          <Select.Content>
            {years.map((y) => (
              <Select.Item key={y} value={y}>
                {y}
              </Select.Item>
            ))}
            <Select.Item value={ALL}>All years</Select.Item>
          </Select.Content>
        </Select.Root>
      </FilterField>
    </FilterBar>
  );

  // The load error replaces the page, as the other lists' do: its own heading in its own PageContainer.
  if (listQuery.isError && !listQuery.data) {
    return (
      <LoadError
        title="Paychecks didn't load"
        message="The server didn't answer, or failed to. Nothing has changed; try again."
        error={listQuery.error}
        onRetry={() => void listQuery.refetch()}
        retrying={listQuery.isFetching}
      />
    );
  }

  return (
    <PageContainer>
      {header}
      <PageStack>
        <PaycheckTabs />

        <StatBand label={`Paychecks, ${yearLabel}`}>
          <Stat
            lead
            label="Gross pay"
            value={bandQuery.isError ? 'Unavailable' : <Money amount={bandQuery.data ? figures.gross : null} />}
            note={`${yearLabel} · ${figures.count} ${figures.count === 1 ? 'paycheck' : 'paychecks'}`}
          />
          <Stat label="Taken out" value={bandQuery.isError ? 'Unavailable' : <Money amount={bandQuery.data ? figures.takenOff : null} />} note="Taxes and deductions" />
          <Stat label="Take-home" value={bandQuery.isError ? 'Unavailable' : <Money amount={bandQuery.data ? figures.net : null} />} note="Net pay" />
          {figures.onTop !== 0 && !bandQuery.isError && <Stat label="Paid on top" value={<Money amount={figures.onTop} />} note="Not in gross or net pay" />}
        </StatBand>

        {filters}

        {chartView && chartView.bars.length > 0 && (
          <GrossPayChart {...chartView} tree={tree} />
        )}

        {listQuery.isLoading ? (
          <PageLoader label="Loading paychecks…" />
        ) : (
          <TableCard
            label="Paychecks"
            minWidth="0"
            empty={
              paychecks.length === 0 ? (
                filtered ? (
                  <EmptyState
                    bare
                    title="No paychecks match these filters"
                    description="Nothing recorded matches this person, employer and year."
                    action={
                      <Button variant="soft" color="gray" onClick={clearFilters}>
                        Clear filters
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    bare
                    title="No paychecks yet"
                    description="Add a paystub's gross pay, taxes and deductions, or have an agent import them."
                    action={
                      <Button asChild>
                        <Link to="/paychecks/new">Add paycheck</Link>
                      </Button>
                    }
                  />
                )
              ) : undefined
            }
            footer={
              pagination && pagination.total > pagination.limit ? (
                <SharedPagination
                  variant="footer"
                  className={listQuery.isFetching ? 'opacity-60' : ''}
                  currentPage={pagination.page}
                  totalPages={Math.max(1, Math.ceil(pagination.total / pagination.limit))}
                  totalItems={pagination.total}
                  itemsPerPage={pagination.limit}
                  onPageChange={(next) => setParams({ page: next === 1 ? null : String(next) })}
                  itemLabel="paychecks"
                />
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Pay date</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Person</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Employer</Table.ColumnHeaderCell>
                <MoneyHeaderCell className={DESKTOP_ONLY}>Gross</MoneyHeaderCell>
                <MoneyHeaderCell className={DESKTOP_ONLY}>Taken out</MoneyHeaderCell>
                <MoneyHeaderCell>Net</MoneyHeaderCell>
                <Table.ColumnHeaderCell justify="end" width="1%">
                  <VisuallyHidden>Documents</VisuallyHidden>
                </Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {paychecks.map((paycheck) => {
                const to = `/paychecks/${paycheck.uuid}`;
                const documents = paycheck.attachment_count;
                return (
                  <TableRow key={paycheck.uuid} align="center" onClick={rowClick(() => navigate(to))}>
                    <Table.RowHeaderCell>
                      <Flex direction="column">
                        <Text size="2" className="whitespace-nowrap">
                          <RowLink to={to} aria-label={rowName(paycheck)}>
                            {mediumDate(paycheck.pay_date)}
                          </RowLink>
                          {paycheck.sequence > 1 && (
                            <Text color="gray" weight="regular">
                              {' '}
                              · check {paycheck.sequence}
                            </Text>
                          )}
                        </Text>
                        <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                          {paycheck.person.name} · {paycheck.employer.name}
                        </Text>
                      </Flex>
                    </Table.RowHeaderCell>
                    <Table.Cell className={DESKTOP_ONLY}>{paycheck.person.name}</Table.Cell>
                    <Table.Cell className={DESKTOP_ONLY}>{paycheck.employer.name}</Table.Cell>
                    <MoneyCell className={DESKTOP_ONLY}>
                      <Money amount={paycheck.gross_pay} />
                    </MoneyCell>
                    <Table.Cell justify="end" className={DESKTOP_ONLY}>
                      <Money amount={asPrinted('comes_off_net', paycheck.effect_totals.comes_off_net)} />
                    </Table.Cell>
                    <MoneyCell>
                      <Money amount={paycheck.net_pay} />
                    </MoneyCell>
                    <Table.Cell justify="end">
                      {documents > 0 && (
                        <Text color="gray" aria-label={documents === 1 ? '1 document' : `${documents} documents`} role="img">
                          <Paperclip size={15} aria-hidden="true" />
                        </Text>
                      )}
                    </Table.Cell>
                  </TableRow>
                );
              })}
            </Table.Body>
          </TableCard>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default PaychecksPage;
