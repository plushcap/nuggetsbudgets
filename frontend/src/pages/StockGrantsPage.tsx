import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, Flex, Table, Text } from '@radix-ui/themes';
import { calendarDaysBetween, mediumDate } from '../utils/dateUtils';
import { useStockGrantsQuery } from '../hooks/queries';
import { EMPTY_LIST } from '../utils/emptyList';
import { addUp, grantName, sharesKept, vestsOf, type GrantVest } from '../utils/stockGrants';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import StatBand, { Stat } from '../components/StatBand';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import PaycheckTabs from '../components/paychecks/PaycheckTabs';
import LastDayDialog from '../components/stockGrants/LastDayDialog';
import PricesCard from '../components/stockGrants/PricesCard';
import { sharesText } from '../components/investments/LotsTable';
import { eyebrowText } from '../components/Eyebrow';
import { Money } from '../components/LedgerMoneyFormat';
import { rowClick } from '../components/StretchedLink';

/** Columns a phone's tables leave out. */
const DESKTOP_ONLY = 'max-sm:hidden';
/** The past vests shown before "Show all". */
const PAST_SHOWN = 8;

const inDays = (days: number) => (days === 1 ? 'tomorrow' : `in ${days} days`);
const vestPath = ({ vest }: GrantVest) => `/paychecks/stock-vests/${vest.uuid}`;

/** What a vest is of, under its day: the grant, and the person when several have grants. */
const VestOf: React.FC<{ of: GrantVest; people: boolean }> = ({ of: { grant }, people }) => (
  <Text as="span" color="gray" weight="regular" className="note-text">
    {people ? `${grant.person.name} · ` : ''}
    {grantName(grant)}
  </Text>
);

/**
 * Stock grants: the shares an employer has promised a household person, and when they become
 * theirs. First what is still to come, valued at the latest price and marked as not the
 * household's yet (nothing here is in net worth); then each grant; then the vests that happened,
 * where the ones without a price or withheld shares ask for them.
 */
const StockGrantsPage: React.FC = () => {
  const navigate = useNavigate();
  const query = useStockGrantsQuery({ meta: { suppressErrorToast: true } });
  const [lastDayOpen, setLastDayOpen] = useState(false);
  const [allPast, setAllPast] = useState(false);

  if (query.isError && !query.data) {
    return (
      <LoadError
        title="Stock grants didn't load"
        message="The server didn't answer, or failed to. Nothing has changed; try again."
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }

  const grants = query.data?.grants ?? EMPTY_LIST;
  const upcoming = vestsOf(grants, 'upcoming');
  const past = vestsOf(grants, 'vested');
  const people = new Set(grants.map((grant) => grant.person.uuid)).size > 1;
  const next = upcoming[0];
  const total = addUp(upcoming, 'value');
  const after = addUp(upcoming, 'value_after_withholding');
  const estimated = query.data?.withholding.some((w) => !w.from_past_vests) ?? false;
  const stocks = [...new Map(grants.map((grant) => [grant.security.uuid, grant.security])).values()];
  const pastShown = allPast ? past : past.slice(0, PAST_SHOWN);

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Pay & Taxes')}
        title="Stock grants"
        subtitle="RSUs: what you’ve been granted, when it vests, and what it may be worth. None of it is yours until it vests, so none of it is in your net worth."
        actions={
          <>
            {grants.length > 0 && (
              <Button size="3" variant="soft" color="gray" onClick={() => setLastDayOpen(true)}>
                Last day at a job
              </Button>
            )}
            <Button size="3" asChild>
              <Link to="/paychecks/stock-grants/new">Add stock grant</Link>
            </Button>
          </>
        }
      />
      <PageStack>
        <PaycheckTabs />
        {query.isLoading || !query.data ? (
          <PageLoader label="Loading stock grants…" />
        ) : grants.length === 0 ? (
          <EmptyState
            title="No stock grants yet"
            description="Add each grant with its vesting schedule, or have an agent read the statement in. Then the retirement plan can count the shares still to come."
            action={
              <Button asChild>
                <Link to="/paychecks/stock-grants/new">Add stock grant</Link>
              </Button>
            }
          />
        ) : (
          <>
            <StatBand label="Stock still to vest" leadAlone="narrow">
              <Stat
                lead
                labelTone="gold"
                label="Not yours yet"
                value={upcoming.length === 0 ? <Money amount={0} /> : <Money amount={total} fallback="Unavailable" />}
                note={total === null ? 'A stock has no price yet' : 'Before tax, at the latest price'}
              />
              <Stat
                label="After withholding"
                value={upcoming.length === 0 ? <Money amount={0} /> : <Money amount={after} fallback="Unavailable" />}
                note={estimated ? 'Estimated at 22% federal and 1.45% Medicare' : 'At the rate withheld from past vests'}
              />
              <Stat
                label="Next vest"
                value={next ? mediumDate(next.vest.vest_date) : 'None'}
                {...(next ? { note: `${sharesText(next.vest.shares)} ${next.grant.security.ticker} ${inDays(calendarDaysBetween(query.data.today, next.vest.vest_date))}` } : {})}
              />
            </StatBand>

            {upcoming.length > 0 && (
              <TableCard title="Upcoming vests" note="Estimates" minWidth="0">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Vests on</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell justify="end">Shares</Table.ColumnHeaderCell>
                    <MoneyHeaderCell>Before tax</MoneyHeaderCell>
                    <MoneyHeaderCell className={DESKTOP_ONLY}>After withholding</MoneyHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {upcoming.map((row) => (
                    <TableRow key={row.vest.uuid} align="center" onClick={rowClick(() => navigate(vestPath(row)))}>
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <RowLink to={vestPath(row)} aria-label={`${mediumDate(row.vest.vest_date)}, ${grantName(row.grant)}`}>
                            {mediumDate(row.vest.vest_date)}
                          </RowLink>
                          <VestOf of={row} people={people} />
                        </Flex>
                      </Table.RowHeaderCell>
                      <Table.Cell justify="end">{sharesText(row.vest.shares)}</Table.Cell>
                      <MoneyCell>
                        <Money amount={row.vest.value} />
                      </MoneyCell>
                      <MoneyCell className={DESKTOP_ONLY}>
                        <Money amount={row.vest.value_after_withholding} />
                      </MoneyCell>
                    </TableRow>
                  ))}
                </Table.Body>
              </TableCard>
            )}

            <TableCard title="Grants" minWidth="0">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Grant</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="end">Shares</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="end">Vested</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell justify="end">Still to vest</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {grants.map((grant) => {
                  const to = `/paychecks/stock-grants/${grant.uuid}`;
                  return (
                    <TableRow key={grant.uuid} align="center" onClick={rowClick(() => navigate(to))}>
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <RowLink to={to}>{grantName(grant)}</RowLink>
                          <Text as="span" color="gray" weight="regular" className="note-text">
                            {[grant.person.name, grant.employer.name, grant.grant_number].filter(Boolean).join(' · ')}
                          </Text>
                          {grant.forfeited_shares > 0 && (
                            <Text as="span" color="red" weight="regular" className="note-text">
                              {sharesText(grant.forfeited_shares)} forfeited
                            </Text>
                          )}
                          {grant.unscheduled_shares > 0 && (
                            <Text as="span" color="amber" weight="regular" className="note-text">
                              {sharesText(grant.unscheduled_shares)} without a vest date
                            </Text>
                          )}
                        </Flex>
                      </Table.RowHeaderCell>
                      <Table.Cell justify="end">{sharesText(grant.shares)}</Table.Cell>
                      <Table.Cell justify="end">{sharesText(grant.vested_shares)}</Table.Cell>
                      <Table.Cell justify="end">{sharesText(grant.upcoming_shares)}</Table.Cell>
                    </TableRow>
                  );
                })}
              </Table.Body>
            </TableCard>

            {past.length > 0 && (
              <TableCard
                title="Past vests"
                minWidth="0"
                {...(past.length > PAST_SHOWN
                  ? {
                      footer: (
                        <Flex p="3" justify="center">
                          <Button variant="ghost" onClick={() => setAllPast((was) => !was)}>
                            {allPast ? 'Show fewer' : `Show all ${past.length}`}
                          </Button>
                        </Flex>
                      ),
                    }
                  : {})}
              >
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Vested on</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell justify="end">Shares</Table.ColumnHeaderCell>
                    <MoneyHeaderCell className={DESKTOP_ONLY}>Price</MoneyHeaderCell>
                    <MoneyHeaderCell>Value</MoneyHeaderCell>
                    <Table.ColumnHeaderCell justify="end" className={DESKTOP_ONLY}>
                      Shares kept
                    </Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {pastShown.map((row) => (
                    <TableRow key={row.vest.uuid} align="center" onClick={rowClick(() => navigate(vestPath(row)))}>
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <RowLink to={vestPath(row)} aria-label={`${mediumDate(row.vest.vest_date)}, ${grantName(row.grant)}`}>
                            {mediumDate(row.vest.vest_date)}
                          </RowLink>
                          <VestOf of={row} people={people} />
                        </Flex>
                      </Table.RowHeaderCell>
                      <Table.Cell justify="end">{sharesText(row.vest.shares)}</Table.Cell>
                      <MoneyCell className={DESKTOP_ONLY}>
                        <Money amount={row.vest.price_per_share} />
                      </MoneyCell>
                      <MoneyCell>{row.vest.value === null ? <Text color="amber">Add the price</Text> : <Money amount={row.vest.value} />}</MoneyCell>
                      <Table.Cell justify="end" className={DESKTOP_ONLY}>
                        {sharesKept(row.vest) === null ? <Text color="gray">—</Text> : sharesText(sharesKept(row.vest) as number)}
                      </Table.Cell>
                    </TableRow>
                  ))}
                </Table.Body>
              </TableCard>
            )}

            {stocks.map((stock) => (
              <PricesCard key={stock.uuid} ticker={stock.ticker} price={query.data.prices.find((p) => p.security.uuid === stock.uuid) ?? null} />
            ))}
          </>
        )}
      </PageStack>
      <LastDayDialog grants={grants} open={lastDayOpen} onOpenChange={setLastDayOpen} />
    </PageContainer>
  );
};

export default StockGrantsPage;
