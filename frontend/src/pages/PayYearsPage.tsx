import React from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Flex, Select, Table, Text } from '@radix-ui/themes';
import { isUuid, type PayYearListItem, plural } from '@nuggets/shared';
import { useHouseholdPeopleQuery, usePayYearsQuery } from '../hooks/queries';
import { EMPTY_LIST } from '../utils/emptyList';
import { closedDay, paySourceWords, payYearPath } from '../utils/payYears';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import FilterBar, { FilterField } from '../components/FilterBar';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import EmptyState from '../components/EmptyState';
import StatusDot from '../components/StatusDot';
import PaycheckTabs from '../components/paychecks/PaycheckTabs';
import PayYearsChart from '../components/paychecks/PayYearsChart';
import { eyebrowText } from '../components/Eyebrow';
import { Money } from '../components/LedgerMoneyFormat';
import { rowClick } from '../components/StretchedLink';
import { cx } from '../components/templateStyles';

const ALL = 'all';
/** Columns a phone's table leaves out; the person moves under the year there. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

/** A closed year whose figures saved at the close couldn't be read, so its row shows today's (as its page says). */
const UNREADABLE = 'Saved figures unreadable: today’s shown';

/** A year's row in words, for its link: "2025, Robin, closed" (and the unreadable saved figures, where they are). */
const rowName = (year: PayYearListItem) =>
  `${year.tax_year}, ${year.person.name}, ${year.status === 'closed' ? 'closed' : 'open'}${year.statement_unreadable ? `; ${UNREADABLE.toLowerCase()}` : ''}`;

/**
 * Open or Closed, with the day it was closed (an instant, shown in the browser's day) or whether it
 * can be; a closed year whose saved figures couldn't be read says its row shows today's.
 */
const StatusCell: React.FC<{ year: PayYearListItem }> = ({ year }) =>
  year.status === 'closed' ? (
    <Flex direction="column">
      <StatusDot tone="blue">Closed</StatusDot>
      {year.closed_at && (
        <Text color="gray" className="note-text">
          {closedDay(year.closed_at)}
        </Text>
      )}
      {year.statement_unreadable && (
        <Text color="amber" weight="medium" className="note-text">
          {UNREADABLE}
        </Text>
      )}
    </Flex>
  ) : (
    <Flex direction="column">
      <StatusDot tone="gray">Open</StatusDot>
      <Text color="gray" className="note-text">
        {year.year_ended ? 'Can be closed' : 'Year not over'}
      </Text>
    </Flex>
  );

/**
 * Pay years: one row per household person and tax year with paychecks, W-2s or a close, newest
 * year first. Each year's pay ("Wages (W-2 box 5)" where a W-2 is on file, else the paystubs' gross
 * pay), the paystubs' own gross pay beside it, how many W-2s and paychecks it has, how many of its
 * checks found something, and whether it is closed. A closed year's figures are the ones saved at
 * its close; where those couldn't be read, its row shows today's and says so, as its page does. A
 * row opens the year. Above them, a chart of each year's pay, by person, the year not over yet
 * hatched. The person filter lives in the address, so a link opens the same view.
 */
const PayYearsPage: React.FC = () => {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const personParam = params.get('person');
  const person = isUuid(personParam) ? personParam : undefined;
  const setPerson = (value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete('person');
    else next.set('person', value);
    setParams(next, { replace: true });
  };

  const { data: peopleData } = useHouseholdPeopleQuery();
  const people = peopleData?.people ?? EMPTY_LIST;
  const listQuery = usePayYearsQuery({ person });
  const years = listQuery.data?.pay_years ?? EMPTY_LIST;

  // The load error replaces the page, as the other lists' do: its own heading in its own PageContainer.
  if (listQuery.isError && !listQuery.data) {
    return (
      <LoadError
        title="Pay years didn't load"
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
        eyebrow={eyebrowText('Ledger', 'Pay years')}
        title="Pay years"
        subtitle="Each person’s pay for a tax year, from their W-2s where they’re on file, compared box by box with their paystubs, and closed once it’s right."
      />
      <PageStack>
        <PaycheckTabs />

        <FilterBar
          label="Filter pay years"
          {...(person
            ? {
                actions: (
                  <Button size="2" variant="ghost" onClick={() => setPerson(null)}>
                    Clear filters
                  </Button>
                ),
              }
            : {})}
        >
          <FilterField label="Person" htmlFor="pay-years-person-filter">
            <Select.Root size="2" value={person ?? ALL} onValueChange={(value) => setPerson(value === ALL ? null : value)}>
              <Select.Trigger id="pay-years-person-filter" />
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
        </FilterBar>

        {years.length > 0 && <PayYearsChart payYears={years} order={people.map((p) => p.uuid)} />}

        {listQuery.isLoading ? (
          <PageLoader label="Loading pay years…" />
        ) : (
          <TableCard
            label="Pay years"
            minWidth="0"
            empty={
              years.length === 0 ? (
                person ? (
                  <EmptyState
                    bare
                    title="No pay years for this person"
                    description="They have no paychecks or W-2s on file yet."
                    action={
                      <Button variant="soft" color="gray" onClick={() => setPerson(null)}>
                        Clear filters
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    bare
                    title="No pay years yet"
                    description="A person’s pay year appears once a paycheck paid in it, or a W-2 for it, is on file."
                    action={
                      <Flex gap="3" wrap="wrap" justify="center">
                        <Button asChild>
                          <Link to="/paychecks/new">Add paycheck</Link>
                        </Button>
                        <Button asChild variant="soft" color="gray">
                          <Link to="/paychecks/w2s/new">Add W-2</Link>
                        </Button>
                      </Flex>
                    }
                  />
                )
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>Year</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Person</Table.ColumnHeaderCell>
                <MoneyHeaderCell>Pay</MoneyHeaderCell>
                <MoneyHeaderCell className={DESKTOP_ONLY}>Paystubs’ gross</MoneyHeaderCell>
                <Table.ColumnHeaderCell justify="end" className={DESKTOP_ONLY}>
                  W-2s
                </Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end" className={DESKTOP_ONLY}>
                  Paychecks
                </Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Issues</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {years.map((year) => {
                const to = payYearPath(year.person.uuid, year.tax_year);
                return (
                  <TableRow key={`${year.person.uuid}-${year.tax_year}`} align="center" onClick={rowClick(() => navigate(to))}>
                    <Table.RowHeaderCell>
                      <Flex direction="column">
                        <Text size="2" className="whitespace-nowrap">
                          <RowLink to={to} aria-label={rowName(year)}>
                            {year.tax_year}
                          </RowLink>
                        </Text>
                        <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                          {year.person.name}
                        </Text>
                      </Flex>
                    </Table.RowHeaderCell>
                    <Table.Cell className={DESKTOP_ONLY}>{year.person.name}</Table.Cell>
                    <MoneyCell>
                      <Flex direction="column" align="end">
                        <Money amount={year.pay} />
                        <Text color="gray" weight="regular" className="note-text">
                          {paySourceWords(year.pay_source)}
                        </Text>
                      </Flex>
                    </MoneyCell>
                    <MoneyCell className={DESKTOP_ONLY}>{year.stub_gross_pay === null ? <Text color="gray">No paystubs</Text> : <Money amount={year.stub_gross_pay} />}</MoneyCell>
                    <Table.Cell justify="end" className={DESKTOP_ONLY}>
                      {year.w2_count}
                    </Table.Cell>
                    <Table.Cell justify="end" className={DESKTOP_ONLY}>
                      {year.paycheck_count}
                    </Table.Cell>
                    <Table.Cell className={DESKTOP_ONLY}>
                      {year.issue_count > 0 ? <StatusDot tone="amber">{plural(year.issue_count, 'issue', 'issues')}</StatusDot> : <Text color="gray">None</Text>}
                    </Table.Cell>
                    <Table.Cell>
                      <StatusCell year={year} />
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

export default PayYearsPage;
