import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Badge, Button, DropdownMenu, Flex, Select, Table, Text, Tooltip } from '@radix-ui/themes';
import { ChevronDown } from 'lucide-react';
import { HOLDING_EVENT_TYPES, HOLDING_EVENT_TYPE_LABELS, accountGroup, accountType, type HoldingEventType } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import FilterBar, { FilterField } from '../components/FilterBar';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import { Money } from '../components/LedgerMoneyFormat';
import { rowClick } from '../components/StretchedLink';
import { cx } from '../components/templateStyles';
import { useHoldingEventsQuery, useSecuritiesQuery } from '../hooks/queries/investments';
import { useAccountsQuery } from '../hooks/queries/accounts';
import { DateUtils } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { holdingEventLabel, signedEventAmount } from '../utils/investmentText';
import { oneOf } from '../utils/vocabularyOptions';

const DEFAULT_PAGE_SIZE = 50;
/** The smallest page size the pager offers: a ledger no longer than it has no size to choose. */
const SMALLEST_PAGE = 25;
const ALL = 'all';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The filter's choices: every event type (the server's values), or all. */
const EVENT_TYPE_FILTERS: readonly (HoldingEventType | typeof ALL)[] = [ALL, ...HOLDING_EVENT_TYPES];

/** The six kinds of event to record, as the event pages' own tabs name them. */
const EVENTS = [
  { label: 'Buy', to: '/investments/buy' },
  { label: 'Sell', to: '/investments/sell' },
  { label: 'Dividend', to: '/investments/dividend' },
  { label: 'Fee', to: '/investments/fee' },
  { label: 'Price', to: '/investments/prices/add' },
  { label: 'Corporate action', to: '/investments/corporate-action' },
] as const;

/** Columns a phone's table leaves out; the account, shares and price move under the security there. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

/** A share count as recorded: up to six decimals, thousands grouped. */
const sharesText = (shares: number | null): string => (shares === null ? '—' : shares.toLocaleString(undefined, { maximumFractionDigits: 6 }));

const InvestmentActivityPage: React.FC = () => {
  const navigate = useNavigate();
  // The filters live in the address (?event=buy&security=<uuid>&account=<uuid>), so a position's
  // "All activity" link and a shared link open the same view.
  const [params, setParams] = useSearchParams();
  const eventType = oneOf(EVENT_TYPE_FILTERS, params.get('event')) ?? ALL;
  const uuidParam = (name: string): string => {
    const value = params.get(name);
    return value && UUID.test(value) ? value : ALL;
  };
  const security = uuidParam('security');
  const account = uuidParam('account');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const setFilter = (name: 'event' | 'security' | 'account', value: string) => {
    const next = new URLSearchParams(params);
    if (value === ALL) next.delete(name);
    else next.set(name, value);
    setParams(next, { replace: true });
    setPage(1);
  };
  const filtered = eventType !== ALL || security !== ALL || account !== ALL;
  const clearFilters = () => {
    const next = new URLSearchParams(params);
    for (const name of ['event', 'security', 'account']) next.delete(name);
    setParams(next, { replace: true });
    setPage(1);
  };

  const { data: securities = EMPTY_LIST } = useSecuritiesQuery(true);
  // Hidden accounts too: their events are in the ledger all the same.
  const { data: accounts = EMPTY_LIST } = useAccountsQuery(true);
  const investmentAccounts = accounts.filter(
    (a) => a.account_type === accountType.enum.investment || a.account_group === accountGroup.enum.investments || a.uuid === account,
  );

  const { data, isLoading, isError, error, refetch, isFetching } = useHoldingEventsQuery({
    page,
    limit: pageSize,
    ...(eventType === ALL ? {} : { event_type: eventType }),
    ...(security === ALL ? {} : { security }),
    ...(account === ALL ? {} : { account }),
  }, { keepPrevious: true });

  const events = data?.data ?? EMPTY_LIST;
  const pagination = data?.pagination;

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Investments', 'Activity')}
        title="Investment activity"
        subtitle="Every buy, sell, dividend, fee and corporate action."
        actions={
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              <Button size="3">
                Record event
                <ChevronDown size={16} aria-hidden="true" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              {EVENTS.map((event) => (
                <DropdownMenu.Item key={event.to} asChild>
                  <Link to={event.to}>{event.label}</Link>
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        }
      />
      <PageStack>
        <InvestmentsTabs />

        <FilterBar
          label="Filter activity"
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
          <FilterField label="Event" htmlFor="activity-event-filter">
            <Select.Root size="2" value={eventType} onValueChange={(value) => setFilter('event', oneOf(EVENT_TYPE_FILTERS, value) ?? ALL)}>
              <Select.Trigger id="activity-event-filter" />
              <Select.Content>
                {EVENT_TYPE_FILTERS.map((type) => (
                  <Select.Item key={type} value={type}>
                    {type === ALL ? 'All' : HOLDING_EVENT_TYPE_LABELS[type]}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
          <FilterField label="Security" htmlFor="activity-security-filter">
            <Select.Root size="2" value={security} onValueChange={(value) => setFilter('security', value)}>
              <Select.Trigger id="activity-security-filter" />
              <Select.Content>
                <Select.Item value={ALL}>All</Select.Item>
                {securities.map((s) => (
                  <Select.Item key={s.uuid} value={s.uuid}>
                    {s.ticker}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
          <FilterField label="Account" htmlFor="activity-account-filter">
            <Select.Root size="2" value={account} onValueChange={(value) => setFilter('account', value)}>
              <Select.Trigger id="activity-account-filter" />
              <Select.Content>
                <Select.Item value={ALL}>All</Select.Item>
                {investmentAccounts.map((a) => (
                  <Select.Item key={a.uuid} value={a.uuid}>
                    {a.name}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
        </FilterBar>

        {isError ? (
          <LoadError
            title="Investment activity didn't load"
            message="The ledger of investment events didn't load. Nothing has changed; try again."
            error={error}
            onRetry={() => void refetch()}
            retrying={isFetching}
          />
        ) : isLoading ? (
          <PageLoader label="Loading activity…" />
        ) : (
          <TableCard
            label="Investment activity"
            minWidth="0"
            empty={
              events.length === 0 ? (
                filtered ? (
                  <EmptyState
                    bare
                    title="No events match these filters"
                    description="Nothing in the investment ledger matches this event, security and account."
                    action={
                      <Button variant="soft" color="gray" onClick={clearFilters}>
                        Clear filters
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    bare
                    title="No investment activity yet"
                    description="Buys, sales, dividends, fees and corporate actions are listed here as they are recorded."
                    action={
                      <Button asChild>
                        <Link to="/investments/buy">Record a buy</Link>
                      </Button>
                    }
                  />
                )
              ) : undefined
            }
            footer={
              pagination && pagination.total > 0 ? (
                <SharedPagination
                  variant="footer"
                  className={isFetching ? 'opacity-60' : ''}
                  currentPage={pagination.page}
                  totalPages={Math.max(1, pagination.totalPages)}
                  totalItems={pagination.total}
                  itemsPerPage={pagination.limit}
                  onPageChange={setPage}
                  {...(pagination.total > SMALLEST_PAGE
                    ? {
                        onItemsPerPageChange: (size: number) => {
                          setPageSize(size);
                          setPage(1);
                        },
                      }
                    : {})}
                  itemLabel="events"
                />
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Date</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Event</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Account</Table.ColumnHeaderCell>
                <MoneyHeaderCell className={DESKTOP_ONLY}>Shares</MoneyHeaderCell>
                <MoneyHeaderCell className={DESKTOP_ONLY}>Price</MoneyHeaderCell>
                <MoneyHeaderCell>Amount</MoneyHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {events.map((event) => {
                const position = event.security_uuid ? `/investments/positions/${event.security_uuid}` : null;
                const date = DateUtils.formatForDisplay(event.event_date);
                const label = holdingEventLabel(event);
                return (
                  <TableRow key={event.uuid} align="center" {...(position ? { onClick: rowClick(() => navigate(position)) } : {})}>
                    <Table.Cell className={cx('whitespace-nowrap font-semibold', DESKTOP_ONLY)}>{date}</Table.Cell>
                    <Table.Cell className={DESKTOP_ONLY}>
                      {/* Where the event came from (manual, an import, an agent) shows on hover; a phone has it under the security. */}
                      <Tooltip content={`Source: ${event.source}`}>
                        <Badge color="gray">{label}</Badge>
                      </Tooltip>
                    </Table.Cell>
                    <Table.RowHeaderCell>
                      <Flex direction="column">
                        <Text size="2">{position && event.ticker ? <RowLink to={position}>{event.ticker}</RowLink> : (event.ticker ?? '—')}</Text>
                        {/* A phone's table keeps the security and the amount: everything else moves under the ticker. */}
                        <Text weight="regular" className={cx('note-text', PHONE_ONLY)}>
                          {label} · {date}
                        </Text>
                        <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                          {event.account_name}
                        </Text>
                        <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                          {event.shares !== null && (
                            <>
                              {sharesText(event.shares)} sh
                              {event.price_per_share !== null && (
                                <>
                                  {' '}
                                  at <Money amount={event.price_per_share} />
                                </>
                              )}
                              {' · '}
                            </>
                          )}
                          Source: {event.source}
                        </Text>
                      </Flex>
                    </Table.RowHeaderCell>
                    <Table.Cell className={DESKTOP_ONLY}>
                      <Text size="2" color="gray">
                        {event.account_name}
                      </Text>
                    </Table.Cell>
                    <MoneyCell className={DESKTOP_ONLY}>{sharesText(event.shares)}</MoneyCell>
                    <MoneyCell className={DESKTOP_ONLY}>
                      <Money amount={event.price_per_share} />
                    </MoneyCell>
                    <MoneyCell>
                      <Money amount={signedEventAmount(event)} tone="negative" />
                    </MoneyCell>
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

export default InvestmentActivityPage;
