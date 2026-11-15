import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { Badge, Box, Button, DropdownMenu, Flex, Grid, Link as TextLink, Table, Text, Tooltip } from '@radix-ui/themes';
import { ChevronDown } from 'lucide-react';
import { dataQuality, type AcquisitionMethod, type DataQuality } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import StatBand, { Stat } from '../components/StatBand';
import SectionCard from '../components/SectionCard';
import AllocationBar, { type AllocationSegment } from '../components/AllocationBar';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import { Money } from '../components/LedgerMoneyFormat';
import { TONE_TEXT, type BarTone, type TextTone } from '../components/displayTones';
import { cx } from '../components/templateStyles';
import {
  useFundCompositionQuery,
  useHoldingEventsQuery,
  useHoldingsQuery,
  useLotsQuery,
  useSecurityQuery,
  useUnderlyingHoldingsQuery,
} from '../hooks/queries/investments';
import { useAccountsQuery } from '../hooks/queries/accounts';
import type { FundCompositionRow, UnderlyingHoldingRow } from '../services/api/investments';
import { centsOf, centsToAmount } from '../utils/currency';
import { DateUtils } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { errorStatus } from '../utils/errors';
import { holdingEventLabel, isLongTermOn, signedEventAmount } from '../utils/investmentText';

/** The history shows a position's latest events; the activity ledger has them all. */
const HISTORY_LIMIT = 100;
/** Funds can have tens of thousands of holdings: the table shows only the largest by weight. */
const UNDERLYING_DISPLAY_LIMIT = 200;
/** The shares of a bar that get a colour of their own; the rest share the muted one. */
const BAR_SHARES = 5;
const SHARE_TONES: readonly BarTone[] = ['ink', 'gold', 'blue', 'plum', 'green'];

/** Columns a phone's table leaves out, and the lines under a row's first cell that stand in for them. */
const DESKTOP_ONLY = 'max-sm:hidden';
const PHONE_ONLY = 'sm:hidden';

/** How a lot was acquired, in words (tax_lots.acquisition_method). */
const ACQUISITION_LABELS: Record<AcquisitionMethod, string> = {
  purchase: 'Purchase',
  dividend_reinvest: 'Reinvested dividend',
  split_adjustment: 'Split adjustment',
  spinoff: 'Spinoff',
  transfer_in: 'Transfer in',
  inheritance: 'Inheritance',
  gift_received: 'Gift',
  employer_match: 'Employer match',
  espp: 'ESPP',
  manual_adjustment: 'Manual adjustment',
  historical_balance_plant: 'Opening balance',
  merger: 'Merger',
};

/** What is uncertain about a lot that isn't complete, and what that affects (tax_lots.data_quality). */
const QUALITY_WARNINGS: Record<Exclude<DataQuality, 'complete'>, string> = {
  imputed_date: 'Acquisition date estimated: the term shown here may be off.',
  imputed_basis: 'Cost basis estimated: the gain on this lot is approximate.',
  aggregate_only: 'One lot standing in for several purchases: it is left out of wash-sale checks.',
  unknown_provenance: 'How this lot was acquired isn’t recorded: it is left out of wash-sale checks.',
};

const labelOf = <Key extends string>(labels: Record<Key, string>, value: string): string | undefined =>
  Object.prototype.hasOwnProperty.call(labels, value) ? labels[value as Key] : undefined;

/** "asset_class" as "Asset class". */
const dimensionLabel = (dimension: string): string => {
  const words = dimension.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** A share count as it is held: up to six decimals, thousands grouped. */
const sharesText = (shares: number | null | undefined): string =>
  shares === null || shares === undefined ? '—' : shares.toLocaleString(undefined, { maximumFractionDigits: 6 });

const percentText = (weight: number): string => `${weight.toFixed(1)}%`;

/** A gain green, a loss red, by its cents: under half a cent either way is the surface's own ink. */
const gainTone = (cents: number): TextTone => (cents === 0 ? 'ink' : cents > 0 ? 'green' : 'red');

/** "1 lot", "3 lots". */
const counted = (count: number, one: string, many: string): string => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** A weight bar's shares: the largest get a colour each, the rest the muted one; every share is listed with its weight. */
const weightSegments = (rows: readonly { label: string; weight: number }[]): AllocationSegment[] =>
  rows.map((row, at) => ({
    label: row.label,
    amount: row.weight,
    display: percentText(row.weight),
    tone: at < BAR_SHARES ? (SHARE_TONES[at] ?? 'muted') : 'muted',
  }));

/** A fund's composition rows by dimension, each dimension's values largest first. */
function byDimension(rows: readonly FundCompositionRow[]): { dimension: string; asOf: string; rows: FundCompositionRow[] }[] {
  const groups = new Map<string, FundCompositionRow[]>();
  for (const row of rows) groups.set(row.dimension, [...(groups.get(row.dimension) ?? []), row]);
  return [...groups.entries()].map(([dimension, group]) => ({
    dimension,
    asOf: group.reduce((latest, row) => (row.snapshot_date > latest ? row.snapshot_date : latest), ''),
    rows: [...group].sort((a, b) => b.weight_percentage - a.weight_percentage),
  }));
}

/** The fund's largest holdings as a bar: the top few by weight, and the rest of the fund as one share. */
function topHoldingSegments(underlying: readonly UnderlyingHoldingRow[]): AllocationSegment[] {
  const top = underlying.slice(0, BAR_SHARES - 1);
  const rest = Math.max(0, 100 - top.reduce((sum, holding) => sum + holding.weight_percentage, 0));
  const others = underlying.length - top.length;
  return [
    ...top.map((holding, at) => ({
      label: holding.name || holding.ticker,
      amount: holding.weight_percentage,
      display: percentText(holding.weight_percentage),
      tone: SHARE_TONES[at] ?? 'muted',
    })),
    ...(rest > 0 ? [{ label: others > 0 ? `Other (${others.toLocaleString()} more)` : 'Other', amount: rest, display: percentText(rest), tone: 'muted' as const }] : []),
  ];
}

const PositionDetailPage: React.FC = () => {
  const { securityUuid } = useParams<{ securityUuid: string }>();
  const securityQuery = useSecurityQuery(securityUuid);
  const security = securityQuery.data;
  const lotsQuery = useLotsQuery(securityUuid);
  const lots = lotsQuery.data ?? EMPTY_LIST;
  const { data: allHoldings = EMPTY_LIST, isLoading: holdingsLoading } = useHoldingsQuery();
  // Hidden accounts too: a lot's account is named even when the account list leaves it out.
  const { data: accounts = EMPTY_LIST } = useAccountsQuery(true);
  const isFund = security?.is_pass_through === true;
  const { data: composition = EMPTY_LIST } = useFundCompositionQuery(isFund ? securityUuid : undefined);
  const { data: underlying = EMPTY_LIST } = useUnderlyingHoldingsQuery(isFund ? securityUuid : undefined);
  const { data: eventsPage } = useHoldingEventsQuery({ ...(securityUuid ? { security: securityUuid } : {}), limit: HISTORY_LIMIT });
  const events = eventsPage?.data ?? EMPTY_LIST;
  const eventTotal = eventsPage?.pagination.total ?? events.length;

  const openLots = lots.filter((lot) => lot.is_open);
  // The position across accounts: one holding per account that has open lots of it.
  const holdings = allHoldings.filter((holding) => holding.security_uuid === securityUuid);
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const accountName = (id: number): string => accountById.get(id)?.name ?? 'Account';
  const heldIn = [...new Set(holdings.map((holding) => holding.account_id))];
  const severalAccounts = new Set(openLots.map((lot) => lot.account_id)).size > 1;
  const [firstAccountId] = heldIn;
  const soleAccount = heldIn.length === 1 && firstAccountId !== undefined ? accountById.get(firstAccountId) : undefined;

  // The band's figures, from the holdings as the server values them, to the cent.
  const totalShares = Math.round(holdings.reduce((sum, holding) => sum + holding.total_shares, 0) * 1e6) / 1e6;
  const costCents = holdings.reduce((sum, holding) => sum + centsOf(holding.total_cost_basis), 0);
  const latestPrice = holdings[0]?.latest_price ?? null;
  // A holding with no price has no market value: the position's is then unknown, not $0.
  const priced = holdings.length > 0 && holdings.every((holding) => holding.market_value !== null);
  const valueCents = holdings.reduce((sum, holding) => sum + centsOf(holding.market_value), 0);
  const unrealizedCents = holdings.reduce((sum, holding) => sum + centsOf(holding.unrealized_gain_loss), 0);
  const averageCost = totalShares > 0 ? centsToAmount(costCents) / totalShares : null;
  const unrealizedPercent = costCents > 0 ? (unrealizedCents / costCents) * 100 : null;

  // What a link to an event form carries: this security, and its account when there is only one.
  const eventQuery = `?security=${securityUuid ?? ''}${soleAccount ? `&account=${soleAccount.uuid}` : ''}`;

  const dimensions = byDimension(composition);
  const hasComposition = isFund && (underlying.length > 0 || dimensions.length > 0);
  const underlyingAsOf = underlying[0]?.snapshot_date;
  // One date for the whole card when every part was taken on the same day; else each bar says its own.
  const asOfDates = [...new Set([underlyingAsOf, ...dimensions.map((group) => group.asOf)].filter((day): day is string => Boolean(day)))];
  const sharedAsOf = asOfDates.length === 1 ? asOfDates[0] : undefined;
  const barHeading = (name: string, asOf: string | undefined): React.ReactNode => (
    <>
      <strong>{name}</strong>
      {!sharedAsOf && asOf ? `, as of ${DateUtils.formatForDisplay(asOf)}` : null}
    </>
  );

  // An address for no security (a 404, or a 400 for one that isn't a uuid) is not a failed load:
  // trying again can't find it, so the page says so and leads back to the list.
  const missing = [securityQuery, lotsQuery].some((query) => query.isError && [400, 404].includes(errorStatus(query.error) ?? 0));
  if (missing) {
    return (
      <PageContainer>
        <PageHeader eyebrow={eyebrowText('Investments', 'Position')} title="Position" backPath="/investments" backLabel="Back to investments" />
        <EmptyState
          title="Security not found"
          description="It may have been deleted, or the address is for another ledger."
          action={
            <Button asChild>
              <Link to="/investments/securities">Back to securities</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }

  if (lotsQuery.isError || securityQuery.isError) {
    const failed = securityQuery.isError ? securityQuery : lotsQuery;
    return (
      <PageContainer>
        <LoadError
          title="This position didn't load"
          message="The security or its lots didn't load. Nothing has changed; try again."
          error={failed.error}
          onRetry={() => {
            void securityQuery.refetch();
            void lotsQuery.refetch();
          }}
          retrying={securityQuery.isFetching || lotsQuery.isFetching}
        />
      </PageContainer>
    );
  }

  const loading = lotsQuery.isLoading || securityQuery.isLoading || holdingsLoading;
  const subtitle = loading
    ? undefined
    : holdings.length === 0
      ? 'Not held in any account right now.'
      : eyebrowText(
          heldIn.length <= 2 ? heldIn.map(accountName).join(' and ') : counted(heldIn.length, 'account', 'accounts'),
          `${sharesText(totalShares)} ${totalShares === 1 ? 'share' : 'shares'}`,
        );

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Investments', 'Position')}
        title={security ? `${security.ticker} · ${security.name}` : 'Position'}
        subtitle={subtitle}
        backPath="/investments"
        backLabel="Back to investments"
        actions={
          <>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                <Button size="3" variant="soft" color="gray">
                  More
                  <ChevronDown size={16} aria-hidden="true" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                <DropdownMenu.Item asChild>
                  <Link to={`/investments/buy${eventQuery}`}>Buy more</Link>
                </DropdownMenu.Item>
                <DropdownMenu.Item asChild>
                  <Link to={`/investments/prices/add?security=${securityUuid ?? ''}`}>Add price</Link>
                </DropdownMenu.Item>
                <DropdownMenu.Item asChild>
                  <Link to={`/investments/securities/${securityUuid ?? ''}/edit`}>Edit security</Link>
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
            <Button size="3" variant="soft" color="gray" asChild>
              <Link to={`/investments/dividend${eventQuery}`}>Dividend</Link>
            </Button>
            <Button size="3" asChild>
              <Link to={`/investments/sell${eventQuery}`}>Sell</Link>
            </Button>
          </>
        }
      />
      <PageStack>
        <InvestmentsTabs />

        {loading ? (
          <PageLoader label="Loading position…" />
        ) : (
          <>
            {holdings.length > 0 && (
              <StatBand label="Position">
                <Stat
                  lead
                  label="Market value"
                  value={priced ? <Money amount={centsToAmount(valueCents)} /> : 'Unavailable'}
                  note={
                    priced ? (
                      <>
                        {sharesText(totalShares)} sh at <Money amount={latestPrice} />
                      </>
                    ) : (
                      'No price recorded for this security.'
                    )
                  }
                />
                <Stat
                  label="Cost basis"
                  value={<Money amount={centsToAmount(costCents)} />}
                  note={
                    averageCost !== null ? (
                      <>
                        Avg <Money amount={averageCost} />
                        /sh
                      </>
                    ) : undefined
                  }
                />
                <Stat
                  label="Unrealized"
                  tone={priced ? gainTone(unrealizedCents) : 'ink'}
                  value={priced ? <Money amount={centsToAmount(unrealizedCents)} plusSign /> : '—'}
                  note={
                    priced && unrealizedPercent !== null
                      ? `${unrealizedPercent > 0 ? '+' : ''}${unrealizedPercent.toFixed(1)}%`
                      : undefined
                  }
                />
              </StatBand>
            )}

            <TableCard
              title="Open lots"
              {...(openLots.length > 0 ? { note: counted(openLots.length, 'lot', 'lots') } : {})}
              minWidth="0"
              empty={
                openLots.length === 0 ? (
                  <EmptyState
                    bare
                    compact
                    level={3}
                    title="No open lots"
                    description="Every share of this security has been sold or moved out, or none was ever bought."
                    action={
                      <Button variant="soft" color="gray" asChild>
                        <Link to={`/investments/buy${eventQuery}`}>Record a buy</Link>
                      </Button>
                    }
                  />
                ) : undefined
              }
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Acquired</Table.ColumnHeaderCell>
                  {severalAccounts && <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Account</Table.ColumnHeaderCell>}
                  <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Method</Table.ColumnHeaderCell>
                  <MoneyHeaderCell>Shares</MoneyHeaderCell>
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Cost/share</MoneyHeaderCell>
                  <MoneyHeaderCell>Basis</MoneyHeaderCell>
                  <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Term</Table.ColumnHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {openLots.map((lot) => {
                  const longTerm = isLongTermOn(lot.holding_period_start);
                  const term = longTerm === null ? undefined : longTerm ? 'Long' : 'Short';
                  const warning = lot.data_quality === dataQuality.enum.complete ? undefined : (labelOf(QUALITY_WARNINGS, lot.data_quality) ?? lot.data_quality);
                  const method = labelOf(ACQUISITION_LABELS, lot.acquisition_method) ?? lot.acquisition_method;
                  return (
                    <TableRow key={lot.uuid} align="center">
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <Text size="2" weight="medium" className="whitespace-nowrap">
                            {DateUtils.formatForDisplay(lot.acquisition_date)}
                          </Text>
                          {/* A phone's table keeps the date, the shares and the basis: the rest moves under the date. */}
                          <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                            {eyebrowText(term && `${term} term`, method)}
                          </Text>
                          {severalAccounts && (
                            <Text color="gray" weight="regular" className={cx('note-text', PHONE_ONLY)}>
                              {accountName(lot.account_id)}
                            </Text>
                          )}
                          {warning && (
                            <Text weight="regular" className={cx('note-text', TONE_TEXT.amber)}>
                              {warning}
                            </Text>
                          )}
                        </Flex>
                      </Table.RowHeaderCell>
                      {severalAccounts && (
                        <Table.Cell className={DESKTOP_ONLY}>
                          <Text size="2" color="gray">
                            {accountName(lot.account_id)}
                          </Text>
                        </Table.Cell>
                      )}
                      <Table.Cell className={DESKTOP_ONLY}>
                        <Text size="2" color="gray">
                          {method}
                        </Text>
                      </Table.Cell>
                      <MoneyCell>{sharesText(lot.shares_remaining)}</MoneyCell>
                      <MoneyCell className={DESKTOP_ONLY}>
                        <Money amount={lot.cost_basis_per_share} />
                      </MoneyCell>
                      <MoneyCell>
                        <Money amount={lot.total_cost_basis} />
                      </MoneyCell>
                      <Table.Cell className={cx('whitespace-nowrap', DESKTOP_ONLY)}>{term ?? '—'}</Table.Cell>
                    </TableRow>
                  );
                })}
              </Table.Body>
            </TableCard>

            <TableCard
              title="History"
              {...(events.length > 0 ? { note: counted(eventTotal, 'event', 'events') } : {})}
              actions={
                <Button size="2" variant="ghost" asChild>
                  <Link to={`/investments/activity?security=${securityUuid ?? ''}`}>All activity</Link>
                </Button>
              }
              minWidth="0"
              empty={
                events.length === 0 ? (
                  <EmptyState bare compact level={3} title="No events yet" description="Buys, sales, dividends and fees on this security appear here." />
                ) : undefined
              }
              {...(eventTotal > events.length
                ? {
                    footer: (
                      <Text color="gray" className="note-text">
                        Showing the latest {events.length.toLocaleString()} of {eventTotal.toLocaleString()} events.{' '}
                        <TextLink asChild underline="always">
                          <Link to={`/investments/activity?security=${securityUuid ?? ''}`}>See them all in Activity</Link>
                        </TextLink>
                      </Text>
                    ),
                  }
                : {})}
            >
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Date</Table.ColumnHeaderCell>
                  <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Event</Table.ColumnHeaderCell>
                  {severalAccounts && <Table.ColumnHeaderCell className={DESKTOP_ONLY}>Account</Table.ColumnHeaderCell>}
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Shares</MoneyHeaderCell>
                  <MoneyHeaderCell className={DESKTOP_ONLY}>Price</MoneyHeaderCell>
                  <MoneyHeaderCell>Amount</MoneyHeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {events.map((event) => {
                  const label = holdingEventLabel(event);
                  return (
                    <TableRow key={event.uuid} align="center">
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <Text size="2" weight="medium" className="whitespace-nowrap">
                            {DateUtils.formatForDisplay(event.event_date)}
                          </Text>
                          {/* A phone's table keeps the date and the amount: the event, shares and price move under the date. */}
                          <Text weight="regular" className={cx('note-text', PHONE_ONLY)}>
                            {severalAccounts ? eyebrowText(label, event.account_name) : label}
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
                        {/* Where the event came from (manual, an import, an agent) shows on hover; a phone has it under the date. */}
                        <Tooltip content={`Source: ${event.source}`}>
                          <Badge color="gray">{label}</Badge>
                        </Tooltip>
                      </Table.Cell>
                      {severalAccounts && (
                        <Table.Cell className={DESKTOP_ONLY}>
                          <Text size="2" color="gray">
                            {event.account_name}
                          </Text>
                        </Table.Cell>
                      )}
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

            {hasComposition && (
              <SectionCard
                label="Fund composition"
                {...(sharedAsOf ? { aside: <Text color="gray" className="note-text">As of {DateUtils.formatForDisplay(sharedAsOf)}</Text> } : {})}
                viewTo="/investments/exposure"
                viewLabel="Exposure across funds"
                padded
              >
                <Flex direction="column" gap="5">
                  {underlying.length > 0 && (
                    <AllocationBar
                      legend="list"
                      showPercent={false}
                      label="Top holdings"
                      heading={barHeading('Top holdings', underlyingAsOf)}
                      segments={topHoldingSegments(underlying)}
                    />
                  )}
                  {dimensions.length > 0 && (
                    <Grid columns={{ initial: '1', md: dimensions.length >= 3 ? '3' : String(dimensions.length) }} gapX="6" gapY="5">
                      {dimensions.map((group) => (
                        <Box key={group.dimension} minWidth="0">
                          <AllocationBar
                            legend="list"
                            showPercent={false}
                            label={dimensionLabel(group.dimension)}
                            heading={barHeading(dimensionLabel(group.dimension), group.asOf)}
                            segments={weightSegments(group.rows.map((row) => ({ label: row.dimension_value, weight: row.weight_percentage })))}
                          />
                        </Box>
                      ))}
                    </Grid>
                  )}
                </Flex>
              </SectionCard>
            )}

            {isFund && underlying.length > 0 && (
              <TableCard
                title="Underlying holdings"
                note={
                  underlying.length > UNDERLYING_DISPLAY_LIMIT
                    ? `Top ${UNDERLYING_DISPLAY_LIMIT} of ${underlying.length.toLocaleString()} by weight`
                    : counted(underlying.length, 'holding', 'holdings')
                }
                minWidth="0"
              >
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
                    <MoneyHeaderCell>Weight</MoneyHeaderCell>
                    <MoneyHeaderCell>Shares</MoneyHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {underlying.slice(0, UNDERLYING_DISPLAY_LIMIT).map((holding) => (
                    <TableRow key={holding.underlying_uuid} align="center">
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <Text size="2" weight="medium">
                            {holding.ticker}
                          </Text>
                          <Text color="gray" weight="regular" className="note-text">
                            {holding.name}
                          </Text>
                        </Flex>
                      </Table.RowHeaderCell>
                      <MoneyCell>{holding.weight_percentage.toFixed(2)}%</MoneyCell>
                      <Table.Cell justify="end" className="whitespace-nowrap">
                        {sharesText(holding.shares)}
                      </Table.Cell>
                    </TableRow>
                  ))}
                </Table.Body>
              </TableCard>
            )}
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default PositionDetailPage;
