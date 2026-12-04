import React, { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge, Button, Flex, Select, Table, Text, VisuallyHidden } from '@radix-ui/themes';
import { Paperclip } from 'lucide-react';
import { W2_TAX_YEARS, type W2ListItem } from '@nuggets/shared';
import { useEmployersQuery, useHouseholdPeopleQuery, useW2SummaryQuery, useW2sQuery } from '../hooks/queries';
import { useHouseholdToday } from '../hooks/useHouseholdToday';
import { useUrlParams } from '../hooks/useUrlParams';
import { EMPTY_LIST } from '../utils/emptyList';
import { w2Name } from '../utils/w2s';
import { uuidParam } from '../utils/uuidParam';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import FilterBar, { FilterField } from '../components/FilterBar';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import EmptyState from '../components/EmptyState';
import PaycheckTabs from '../components/paychecks/PaycheckTabs';
import WithholdingRateChart, { withholdingRate } from '../components/paychecks/WithholdingRateChart';
import { eyebrowText } from '../components/Eyebrow';
import { Money } from '../components/LedgerMoneyFormat';
import { rowClick } from '../components/StretchedLink';
import { cx } from '../components/templateStyles';

const PAGE_SIZE = 50;
const ALL = 'all';
const YEAR = /^\d{4}$/;
/** How many tax years the year filter offers, back from this one (a year in the address is offered too). */
const YEARS_OFFERED = 10;
/** Columns a phone's table leaves out; the person and employer move under the year there. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

/** A W-2's row in words, for its link: "2025 W-2, Robin, Acme Corp". */
const rowName = (w2: W2ListItem) => [w2Name(w2), w2.person.name, w2.employer.name, w2.corrected ? 'corrected' : null].filter(Boolean).join(', ');

const documentsWords = (count: number) => (count === 1 ? '1 document' : `${count} documents`);

/**
 * W-2s: each employer's statement of a household person's pay and withholding for a tax year,
 * newest year first, with its boxes 1, 2 and 5, under a chart of the federal tax withheld as a
 * share of wages, tax year by tax year (GET /w2s/summary: the person's and employer's, every year,
 * shown once two years have a rate). The filters (person, employer, year) live in the
 * address, so a link opens the same view; every year unless the address names one.
 */
const W2sPage: React.FC = () => {
  const navigate = useNavigate();
  // A filter's new choice takes the list back to its first page (`page: null`).
  const { params, set: setParams, clear, page } = useUrlParams({ replace: true });
  const { today } = useHouseholdToday();
  const thisYear = Number(today.slice(0, 4));
  const person = uuidParam(params, 'person');
  const employer = uuidParam(params, 'employer');
  const yearParam = params.get('year');
  // A year a W-2 can be for: another (an address typed by hand) is no filter, not a request the server refuses.
  const yearNumber = yearParam && YEAR.test(yearParam) ? Number(yearParam) : undefined;
  const year = yearNumber !== undefined && yearNumber >= W2_TAX_YEARS.min && yearNumber <= W2_TAX_YEARS.max ? yearNumber : undefined;
  const filtered = person !== undefined || employer !== undefined || year !== undefined;
  const clearFilters = () => clear();

  const { data: peopleData } = useHouseholdPeopleQuery();
  const people = peopleData?.people ?? EMPTY_LIST;
  // Archived employers too: their W-2s are in the ledger all the same.
  const { data: employers = EMPTY_LIST } = useEmployersQuery(true);
  const listQuery = useW2sQuery({
    page,
    limit: PAGE_SIZE,
    person,
    employer,
    year,
  });
  const w2s = listQuery.data?.w2s ?? EMPTY_LIST;
  const summaryQuery = useW2SummaryQuery({ person, employer }, { meta: { suppressErrorToast: true } });
  const summaryYears = summaryQuery.data?.years ?? EMPTY_LIST;
  const ratedYears = summaryYears.filter((y) => withholdingRate(y) !== null).length;
  const pagination = listQuery.data?.pagination;

  const years = useMemo(() => {
    const offered = new Set(Array.from({ length: YEARS_OFFERED }, (_, back) => thisYear - back));
    if (year !== undefined) offered.add(year);
    return [...offered].sort((a, b) => b - a).map(String);
  }, [thisYear, year]);

  const addLink = `/paychecks/w2s/new${person ? `?person=${person}` : ''}`;

  // The load error replaces the page, as the other lists' do: its own heading in its own PageContainer.
  if (listQuery.isError && !listQuery.data) {
    return (
      <LoadError
        title="W-2s didn't load"
        message="The server didn't answer, or failed to. Nothing has changed; try again."
        error={listQuery.error}
        onRetry={() => void listQuery.refetch()}
        retrying={listQuery.isFetching}
      />
    );
  }

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', year === undefined ? 'All years' : String(year))}
        title="W-2s"
        subtitle="Each employer’s statement of a year’s pay and withholding, box by box as printed, with its PDF."
        actions={
          <Button size="3" asChild>
            <Link to={addLink}>Add W-2</Link>
          </Button>
        }
      />
      <PageStack>
        <PaycheckTabs />

        <FilterBar
          label="Filter W-2s"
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
          <FilterField label="Person" htmlFor="w2s-person-filter">
            <Select.Root size="2" value={person ?? ALL} onValueChange={(value) => setParams({ person: value === ALL ? null : value, page: null })}>
              <Select.Trigger id="w2s-person-filter" />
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
          <FilterField label="Employer" htmlFor="w2s-employer-filter">
            <Select.Root size="2" value={employer ?? ALL} onValueChange={(value) => setParams({ employer: value === ALL ? null : value, page: null })}>
              <Select.Trigger id="w2s-employer-filter" />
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
          <FilterField label="Tax year" htmlFor="w2s-year-filter">
            <Select.Root size="2" value={year === undefined ? ALL : String(year)} onValueChange={(value) => setParams({ year: value === ALL ? null : value, page: null })}>
              <Select.Trigger id="w2s-year-filter" />
              <Select.Content>
                <Select.Item value={ALL}>All years</Select.Item>
                {years.map((y) => (
                  <Select.Item key={y} value={y}>
                    {y}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
        </FilterBar>

        {ratedYears >= 2 && <WithholdingRateChart years={summaryYears} />}

        {listQuery.isLoading ? (
          <PageLoader label="Loading W-2s…" />
        ) : (
          <TableCard
            label="W-2s"
            minWidth="0"
            empty={
              w2s.length === 0 ? (
                filtered ? (
                  <EmptyState
                    bare
                    title="No W-2s match these filters"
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
                    title="No W-2s yet"
                    description="Add each W-2 as it is printed, box by box, and attach its PDF; or have an agent read it in."
                    action={
                      <Button asChild>
                        <Link to={addLink}>Add W-2</Link>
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
                  itemLabel="W-2s"
                />
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Tax year</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Person</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Employer</Table.ColumnHeaderCell>
                <MoneyHeaderCell>Wages (box 1)</MoneyHeaderCell>
                <MoneyHeaderCell className={DESKTOP_ONLY}>Federal tax (box 2)</MoneyHeaderCell>
                <MoneyHeaderCell className={DESKTOP_ONLY}>Medicare wages (box 5)</MoneyHeaderCell>
                <Table.ColumnHeaderCell justify="end" width="1%">
                  <VisuallyHidden>Documents</VisuallyHidden>
                </Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {w2s.map((w2) => {
                const to = `/paychecks/w2s/${w2.uuid}`;
                const documents = w2.attachment_count;
                return (
                  <TableRow key={w2.uuid} align="center" onClick={rowClick(() => navigate(to))}>
                    <Table.RowHeaderCell>
                      <Flex direction="column">
                        <Flex align="center" gap="2" wrap="wrap">
                          <Text size="2" className="whitespace-nowrap">
                            <RowLink to={to} aria-label={rowName(w2)}>
                              {w2.tax_year}
                            </RowLink>
                            {w2.sequence > 1 && (
                              <Text color="gray" weight="regular">
                                {' '}
                                · W-2 {w2.sequence}
                              </Text>
                            )}
                          </Text>
                          {w2.corrected && (
                            <Badge color="amber" variant="soft" size="1" title="Corrected (W-2c)">
                              Corrected
                            </Badge>
                          )}
                        </Flex>
                        <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                          {w2.person.name} · {w2.employer.name}
                        </Text>
                      </Flex>
                    </Table.RowHeaderCell>
                    <Table.Cell className={DESKTOP_ONLY}>{w2.person.name}</Table.Cell>
                    <Table.Cell className={DESKTOP_ONLY}>{w2.employer.name}</Table.Cell>
                    <MoneyCell>
                      <Money amount={w2.wages} />
                    </MoneyCell>
                    <MoneyCell className={DESKTOP_ONLY}>
                      <Money amount={w2.federal_income_tax} />
                    </MoneyCell>
                    <MoneyCell className={DESKTOP_ONLY}>
                      <Money amount={w2.medicare_wages} />
                    </MoneyCell>
                    <Table.Cell justify="end">
                      {documents > 0 && (
                        <Flex align="center" justify="end" gap="1" asChild>
                          <Text color="gray" aria-label={documentsWords(documents)} role="img">
                            <Paperclip size={15} aria-hidden="true" />
                            <span aria-hidden="true">{documents}</span>
                          </Text>
                        </Flex>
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

export default W2sPage;
