import React from 'react';
import { Link } from 'react-router-dom';
import { Button, Flex, Link as TextLink, SegmentedControl, Select, Table, Text } from '@radix-ui/themes';
import { Upload } from 'lucide-react';
import { ACTIVITY_GROUPS, ACTIVITY_GROUP_LABELS, ACTIVITY_SOURCE_INFO, amountCents, centsAmount, counted, type ActivityGroup, type ActivityReportRow } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import FilterBar, { FilterField } from '../components/FilterBar';
import InvestmentsTabs from '../components/InvestmentsTabs';
import Notice, { NoticeLink } from '../components/Notice';
import StatBand, { Stat } from '../components/StatBand';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import { eyebrowText } from '../components/Eyebrow';
import { Money } from '../components/LedgerMoneyFormat';
import { sharesText } from '../components/investments/LotsTable';
import { useAccountsQuery, useActivityReportQuery } from '../hooks/queries';
import { useUrlParams } from '../hooks/useUrlParams';
import { sumCents } from '../utils/currency';
import { EMPTY_LIST } from '../utils/emptyList';
import { oneOf } from '../utils/vocabularyOptions';

const ALL = 'all';
/** What each table row is: a type, a type and its source, or a type and its account. */
const BREAKDOWNS = ['type', 'source', 'account'] as const;
type Breakdown = (typeof BREAKDOWNS)[number];
const BREAKDOWN_LABELS: Record<Breakdown, string> = { type: 'Type', source: 'Source', account: 'Account' };
/** What each group's table says it holds. */
const GROUP_NOTES: Record<ActivityGroup, string> = {
  money_in: 'New to these accounts',
  money_out: 'Taken out of these accounts',
  earnings: 'Paid or realized. Price changes aren’t here: they are balance adjustments',
  costs: 'Fees and tax taken in the accounts',
  internal: 'Moves inside or between your accounts, and adjustments',
};

/** The groups each year's totals are shown of. */
const TOTALED = ['money_in', 'earnings', 'costs', 'money_out'] as const satisfies readonly ActivityGroup[];

interface Line {
  key: string;
  name: string;
  detail: string | null;
  count: number;
  cents: number;
  /** The rows behind it, in the transaction list; none for what has no transactions. */
  filter: string | null;
}

/** The report's rows added up into one table's lines, by the breakdown chosen, the largest first. */
function linesOf(rows: readonly ActivityReportRow[], by: Breakdown): Line[] {
  const lines = new Map<string, Line>();
  for (const row of rows) {
    const name = row.name ?? 'No type yet';
    const source = row.source ? ACTIVITY_SOURCE_INFO[row.source].label : 'No source';
    const detail = by === 'source' ? source : by === 'account' ? row.account_name : null;
    const key = [row.kind, row.type_uuid, name, by === 'source' ? row.source : by === 'account' ? row.account_uuid : ''].join('|');
    const line = lines.get(key) ?? {
      key,
      name,
      detail: detail === name ? null : detail,
      count: 0,
      cents: 0,
      filter: null,
    };
    if (row.transactions > 0) line.filter = row.type_uuid ?? row.kind ?? 'none';
    line.count += row.count;
    line.cents += amountCents(row.amount);
    lines.set(key, line);
  }
  return [...lines.values()].sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents) || a.name.localeCompare(b.name));
}

const totalOf = (rows: readonly ActivityReportRow[], group: ActivityGroup) => centsAmount(sumCents(rows.filter((row) => row.group === group).map((row) => row.amount)));

/**
 * What went into, came out of and was earned or charged in the investment accounts, by activity
 * type: every account's, or one's, for a year or for all of them. The year, the account and the
 * breakdown are in the address.
 */
const InvestmentActivityReportPage: React.FC = () => {
  const { params, set } = useUrlParams({ replace: true });
  const { data, isLoading, isError, error, refetch, isFetching } = useActivityReportQuery();
  // Hidden accounts too: their transactions are in the report all the same.
  const { data: accounts = EMPTY_LIST } = useAccountsQuery(true);

  const every = data?.rows ?? EMPTY_LIST;
  const years = [...new Set(every.map((row) => String(row.year)))].sort().reverse();
  const accountNames = new Map([...every, ...(data?.shares ?? EMPTY_LIST)].map((row) => [row.account_uuid, row.account_name]));
  const year = oneOf(years, params.get('year')) ?? ALL;
  const account = oneOf([...accountNames.keys()], params.get('account')) ?? ALL;
  const by = oneOf(BREAKDOWNS, params.get('by')) ?? 'type';
  const choose = (name: string, value: string, plain: string) => set({ [name]: value === plain ? null : value });

  const inAccount = every.filter((row) => account === ALL || row.account_uuid === account);
  const rows = inAccount.filter((row) => year === ALL || String(row.year) === year);
  const shares = (data?.shares ?? EMPTY_LIST).filter((row) => account === ALL || row.account_uuid === account);
  const untyped = rows.reduce((sum, row) => sum + (row.kind === null ? row.count : 0), 0);
  const wrongSign = rows.reduce((sum, row) => sum + row.sign_unusual, 0);
  const yearsShown = [...new Set(inAccount.map((row) => row.year))].sort((a, b) => b - a);

  /** The transaction list, on what a line counts. */
  const accountId = accounts.find((one) => one.uuid === account)?.id;
  const transactionsPath = (activity: string) =>
    `/transactions?${new URLSearchParams({
      activity,
      ...(year === ALL ? {} : { dateFrom: `${year}-01-01`, dateTo: `${year}-12-31` }),
      ...(accountId === undefined ? {} : { accountId: String(accountId) }),
    }).toString()}`;

  if (isError) {
    return (
      <PageContainer>
        <LoadError title="The activity report didn't load" message="What your investment accounts' transactions add up to didn't load. Nothing has changed; try again." error={error} onRetry={() => void refetch()} retrying={isFetching} />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Investments', 'Activity')}
        title="Activity report"
        subtitle="Contributions, earnings, fees and moves in your investment accounts, by type."
        actions={
          <Button asChild size="3" variant="soft">
            <Link to="/investments/activity-report/import">
              <Upload size={16} aria-hidden="true" />
              Import
            </Link>
          </Button>
        }
      />
      <PageStack>
        <InvestmentsTabs />
        {isLoading || !data ? (
          <PageLoader label="Adding up the activity…" />
        ) : every.length === 0 && data.shares.length === 0 ? (
          <EmptyState title="No investment activity yet" description="The transactions of your investment accounts are added up here by type, once there are some." />
        ) : (
          <>
            <FilterBar label="Filter the report">
              <FilterField label="Year" htmlFor="activity-report-year">
                <Select.Root size="2" value={year} onValueChange={(value) => choose('year', value, ALL)}>
                  <Select.Trigger id="activity-report-year" />
                  <Select.Content>
                    <Select.Item value={ALL}>All years</Select.Item>
                    {years.map((one) => (
                      <Select.Item key={one} value={one}>
                        {one}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FilterField>
              <FilterField label="Account" htmlFor="activity-report-account">
                <Select.Root size="2" value={account} onValueChange={(value) => choose('account', value, ALL)}>
                  <Select.Trigger id="activity-report-account" />
                  <Select.Content>
                    <Select.Item value={ALL}>All investment accounts</Select.Item>
                    {[...accountNames].map(([uuid, name]) => (
                      <Select.Item key={uuid} value={uuid}>
                        {name}
                      </Select.Item>
                    ))}
                  </Select.Content>
                </Select.Root>
              </FilterField>
              <Flex align="center" gap="2">
                <Text color="gray" className="note-text" id="activity-report-by">
                  Break down by
                </Text>
                <SegmentedControl.Root size="1" value={by} onValueChange={(value) => choose('by', value, 'type')} aria-labelledby="activity-report-by">
                  {BREAKDOWNS.map((one) => (
                    <SegmentedControl.Item key={one} value={one}>
                      {BREAKDOWN_LABELS[one]}
                    </SegmentedControl.Item>
                  ))}
                </SegmentedControl.Root>
              </Flex>
            </FilterBar>

            <StatBand label={`Activity totals for ${year === ALL ? 'every year on record' : year}`}>
              <Stat lead label={ACTIVITY_GROUP_LABELS.money_in} value={<Money amount={totalOf(rows, 'money_in')} />} note="Contributions and rollovers" />
              <Stat label={ACTIVITY_GROUP_LABELS.earnings} value={<Money amount={totalOf(rows, 'earnings')} />} note="Dividends, interest and realized gains" />
              <Stat label={ACTIVITY_GROUP_LABELS.costs} value={<Money amount={totalOf(rows, 'costs')} />} note="Fees and tax withheld" />
              <Stat label={ACTIVITY_GROUP_LABELS.money_out} value={<Money amount={totalOf(rows, 'money_out')} />} note="Withdrawals" />
            </StatBand>

            {untyped > 0 && (
              <Notice tone="warn" title={`${counted(untyped, 'transaction has', 'transactions have')} no type`}>
                The bank’s wording doesn’t say what they are, so no total here counts them. <NoticeLink to={transactionsPath('none')}>Choose their types</NoticeLink>
              </Notice>
            )}
            {wrongSign > 0 && (
              <Notice tone="warn" title={`${counted(wrongSign, 'row goes', 'rows go')} the other way than usual`}>
                A contribution below zero, or a fee above it, may have the wrong sign from the bank. <NoticeLink to={transactionsPath('sign')}>Look at them</NoticeLink>
              </Notice>
            )}

            {ACTIVITY_GROUPS.map((group) => {
              const lines = linesOf(rows.filter((row) => row.group === group), by);
              if (lines.length === 0) return null;
              return (
                <TableCard key={group} title={ACTIVITY_GROUP_LABELS[group]} note={GROUP_NOTES[group]} minWidth="0">
                  <Table.Header>
                    <Table.Row>
                      <Table.ColumnHeaderCell>Type</Table.ColumnHeaderCell>
                      <MoneyHeaderCell>Count</MoneyHeaderCell>
                      <MoneyHeaderCell>Total</MoneyHeaderCell>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {lines.map((line) => (
                      <TableRow key={line.key} align="center">
                        <Table.RowHeaderCell>
                          <Flex direction="column">
                            {line.filter ? <RowLink to={transactionsPath(line.filter)}>{line.name}</RowLink> : <Text weight="medium">{line.name}</Text>}
                            {line.detail && (
                              <Text color="gray" weight="regular" className="note-text">
                                {line.detail}
                              </Text>
                            )}
                          </Flex>
                        </Table.RowHeaderCell>
                        <Table.Cell justify="end" className="tabular-nums">
                          {line.count}
                        </Table.Cell>
                        <MoneyCell>
                          <Money amount={centsAmount(line.cents)} />
                        </MoneyCell>
                      </TableRow>
                    ))}
                  </Table.Body>
                </TableCard>
              );
            })}

            {year === ALL && yearsShown.length > 1 && (
              <TableCard title="Year by year">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Year</Table.ColumnHeaderCell>
                    {TOTALED.map((group) => (
                      <MoneyHeaderCell key={group}>{ACTIVITY_GROUP_LABELS[group]}</MoneyHeaderCell>
                    ))}
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {yearsShown.map((one) => {
                    const ofYear = inAccount.filter((row) => row.year === one);
                    return (
                      <TableRow key={one} align="center">
                        <Table.RowHeaderCell>{one}</Table.RowHeaderCell>
                        {TOTALED.map((group) => (
                          <MoneyCell key={group}>
                            <Money amount={totalOf(ofYear, group)} />
                          </MoneyCell>
                        ))}
                      </TableRow>
                    );
                  })}
                </Table.Body>
              </TableCard>
            )}

            {shares.length > 0 && (
              <TableCard title="Shares by source" note="What the imported rows of every year add up to, to check against your statement" minWidth="0">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Investment</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>Source</Table.ColumnHeaderCell>
                    <MoneyHeaderCell>Shares</MoneyHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {shares.map((row) => (
                    <TableRow key={[row.account_uuid, row.investment, row.source].join('|')} align="center">
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <Text weight="medium">{row.investment}</Text>
                          {account === ALL && (
                            <Text color="gray" weight="regular" className="note-text">
                              {row.account_name}
                            </Text>
                          )}
                        </Flex>
                      </Table.RowHeaderCell>
                      <Table.Cell>{row.source ? ACTIVITY_SOURCE_INFO[row.source].label : 'Not set'}</Table.Cell>
                      <MoneyCell>{sharesText(row.shares)}</MoneyCell>
                    </TableRow>
                  ))}
                </Table.Body>
              </TableCard>
            )}

            <Text as="p" color="gray" className="note-text">
              Rename the types or add your own in <TextLink asChild underline="always"><Link to="/settings/activity-types">Settings</Link></TextLink>. <TextLink asChild underline="always"><Link to="/help#activity-types">Help</Link></TextLink> says what each one means.
            </Text>
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default InvestmentActivityReportPage;
