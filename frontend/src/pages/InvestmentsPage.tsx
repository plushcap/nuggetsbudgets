import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Box, Button, DropdownMenu, Flex, Link as TextLink, Table, Text } from '@radix-ui/themes';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import toast from 'react-hot-toast';
import type { LookThroughBucket } from '@nuggets/shared';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageHeader from '../components/PageHeader';
import { eyebrowText } from '../components/Eyebrow';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import InvestmentsTabs from '../components/InvestmentsTabs';
import StatBand, { Stat } from '../components/StatBand';
import AllocationBar, { type AllocationSegment } from '../components/AllocationBar';
import SectionCard from '../components/SectionCard';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import MonogramTile from '../components/MonogramTile';
import ProgressBar from '../components/ProgressBar';
import Notice from '../components/Notice';
import StretchedLink, { rowClick } from '../components/StretchedLink';
import { Money } from '../components/LedgerMoneyFormat';
import { type BarTone, type TextTone } from '../components/displayTones';
import { cx } from '../components/templateStyles';
import { settingsPage, mayUseSettingsPage } from '../components/settingsAccess';
import { useAuth } from '../contexts/AuthContext';
import { useHoldingsQuery, useLookthroughQuery, useDataFreshnessQuery } from '../hooks/queries/investments';
import { useAccountsQuery } from '../hooks/queries/accounts';
import { useRunPriceSyncMutation } from '../hooks/queries/organizations';
import { investmentKeys } from '../hooks/queries/keys';
import { downloadCsv } from '../services/api/investments';
import { apiErrorMessage } from '../utils/errors';
import { logger } from '../utils/logger';
import { centsOf, centsToAmount } from '../utils/currency';
import { EMPTY_LIST } from '../utils/emptyList';

/** A gain green, a loss red, by its cents: -0.004 is $0.00, in the surface's own ink. */
const gainTone = (amount: number | null | undefined): TextTone => {
  const cents = centsOf(amount);
  return cents === 0 ? 'ink' : cents > 0 ? 'green' : 'red';
};

/** A total in whole cents: each amount as it shows, to the cent, then added. */
const sumCents = (amounts: Array<number | null | undefined>): number =>
  amounts.reduce<number>((sum, amount) => sum + centsOf(amount), 0);

/** "1 holding", "3 holdings". */
const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** A share of the portfolio to one decimal: 0.5204 is "52.0%". */
const percentText = (share: number): string => `${(share * 100).toFixed(1)}%`;

/** The six kinds of event, as the event pages' own tabs name them. */
const EVENTS = [
  { label: 'Buy', to: '/investments/buy' },
  { label: 'Sell', to: '/investments/sell' },
  { label: 'Dividend', to: '/investments/dividend' },
  { label: 'Fee', to: '/investments/fee' },
  { label: 'Price', to: '/investments/prices/add' },
  { label: 'Corporate action', to: '/investments/corporate-action' },
] as const;

/** A share count as it is held: up to six decimals, thousands grouped. */
const sharesText = (shares: number): string => shares.toLocaleString(undefined, { maximumFractionDigits: 6 });

/**
 * The two cards answer to their own width, not the window's (each sits in an `@container`): the
 * same card is 688px wide in a 1024px window beside the sidebar and 928px in a 960px one without it.
 * Under 896px the holdings table keeps two columns and writes the other five under them; under
 * 768px an account's row drops its bar and writes its share under its name.
 */
const TABLE_WIDE = '@max-4xl:hidden';
const TABLE_NARROW = '@4xl:hidden';
const ROW_WIDE = '@max-3xl:hidden';
const ROW_NARROW = '@3xl:hidden';

/** The bucket the API puts a fund in when it has no composition for the dimension. */
const UNKNOWN = 'unknown';
/** The band's bar on navy: gold first, then blue, as the design draws a portfolio. Muted is kept for what isn't classified. */
const CLASS_TONES: readonly BarTone[] = ['gold', 'blue', 'ink', 'plum', 'green'];

/**
 * The bar's segments: the largest asset classes each in a colour of their own, the ones past what
 * the palette can tell apart as one, and what isn't classified last, in the muted fill.
 */
function classSegments(buckets: readonly LookThroughBucket[]): AllocationSegment[] {
  const unknown = buckets.find((bucket) => bucket.dimensionValue === UNKNOWN);
  const known = buckets.filter((bucket) => bucket.dimensionValue !== UNKNOWN && centsOf(bucket.amount) > 0).sort((a, b) => b.amount - a.amount);
  const own = known.length > CLASS_TONES.length ? known.slice(0, CLASS_TONES.length - 1) : known;
  const rest = known.slice(own.length);
  const tone = (at: number): BarTone => CLASS_TONES[at] ?? 'muted';
  return [
    ...own.map((bucket, at) => ({ label: bucket.dimensionValue, amount: bucket.amount, tone: tone(at) })),
    ...(rest.length > 0
      ? [{ label: `Other classes (${rest.length})`, amount: centsToAmount(sumCents(rest.map((bucket) => bucket.amount))), tone: tone(own.length) }]
      : []),
    ...(unknown && centsOf(unknown.amount) > 0 ? [{ label: 'Unclassified', amount: unknown.amount, tone: 'muted' as const }] : []),
  ];
}

/** What the data-health report counts as out of date, in words: "2 prices and 1 expense ratio". */
function staleText(prices: number, compositions: number, ratios: number): string {
  const parts = [
    prices > 0 && counted(prices, 'price', 'prices'),
    compositions > 0 && counted(compositions, 'fund composition', 'fund compositions'),
    ratios > 0 && counted(ratios, 'expense ratio', 'expense ratios'),
  ].filter((part): part is string => Boolean(part));
  const last = parts.pop() ?? '';
  return parts.length > 0 ? `${parts.join(', ')} and ${last}` : last;
}

const InvestmentsPage: React.FC = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isDeploymentAdmin, tenantRole, orgRole, organizations, activeOrganization } = useAuth();
  const { data: holdings = EMPTY_LIST, isLoading, isError, error, refetch, isFetching } = useHoldingsQuery();
  const { data: allocation } = useLookthroughQuery('asset_class');
  const { data: freshness } = useDataFreshnessQuery();
  // Hidden accounts too: a holding's account is named even when the account list leaves it out.
  const { data: accounts = EMPTY_LIST, isLoading: accountsLoading } = useAccountsQuery(true);
  const priceSync = useRunPriceSyncMutation();

  // The portfolio's value is the server's total where it has loaded (the look-through report's,
  // rounded once from the holdings' unrounded values, as Performance and Allocation show it):
  // the holdings' values rounded one by one can add up a cent off it. Until then, their sum.
  const holdingsValueCents = sumCents(holdings.map((holding) => holding.market_value));
  const totalValueCents = allocation && holdings.length > 0 ? centsOf(allocation.totalValue) : holdingsValueCents;
  const totalValue = centsToAmount(totalValueCents);
  const totalCost = centsToAmount(sumCents(holdings.map((holding) => holding.total_cost_basis)));
  const totalUnrealized = centsToAmount(sumCents(holdings.map((holding) => holding.unrealized_gain_loss)));

  // Each account that holds something: its holdings' market value, to the cent, and how many.
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const held = new Map<number, { cents: number; count: number }>();
  for (const holding of holdings) {
    const entry = held.get(holding.account_id) ?? { cents: 0, count: 0 };
    entry.cents += centsOf(holding.market_value);
    entry.count += 1;
    held.set(holding.account_id, entry);
  }
  const accountRows = [...held.entries()]
    .map(([id, { cents, count }]) => ({ id, cents, count, account: accountById.get(id) }))
    .sort((a, b) => b.cents - a.cents);
  const accountName = (id: number): string => accountById.get(id)?.name ?? 'Account';

  const segments = classSegments(allocation?.buckets ?? EMPTY_LIST);

  const stalePrices = freshness?.summary.stale_price_count ?? 0;
  const staleCompositions = freshness?.summary.stale_composition_count ?? 0;
  const missingRatios = freshness?.summary.missing_expense_ratio_count ?? 0;
  const staleCount = stalePrices + staleCompositions + missingRatios;

  // Price sync is the organization's: whoever may open its settings page may run it from here.
  const orgUuid = activeOrganization?.uuid;
  const mayRefreshPrices =
    Boolean(orgUuid) && mayUseSettingsPage(settingsPage('price-sync'), { isDeploymentAdmin, tenantRole, orgRole, organizations: organizations ?? [] });

  const refreshPrices = async () => {
    if (!orgUuid) return;
    try {
      const result = await priceSync.mutateAsync(orgUuid);
      void queryClient.invalidateQueries({ queryKey: investmentKeys.all });
      if (result.status === 'error') toast.error('Prices could not be refreshed.');
      else if (result.prices_failed > 0)
        toast.success(`${counted(result.prices_updated, 'price', 'prices')} updated; ${result.prices_failed} could not be fetched.`);
      else toast.success(`${counted(result.prices_updated, 'price', 'prices')} updated.`);
    } catch (err) {
      logger.error({ err }, 'Price refresh failed');
      toast.error(apiErrorMessage(err, 'Prices could not be refreshed.'));
    }
  };

  const exportHoldings = async () => {
    try {
      await downloadCsv('/investments/export/holdings.csv', 'holdings.csv');
    } catch (err) {
      logger.error({ err }, 'CSV export failed');
      toast.error('Export failed');
    }
  };

  if (isError) {
    return (
      <PageContainer>
        <LoadError
          title="Investments didn't load"
          message="The portfolio's holdings didn't load. Nothing has changed; try again."
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      </PageContainer>
    );
  }

  // The accounts name both cards' rows: wait for them, so a row never shows "Account" and then its name.
  const loading = isLoading || accountsLoading;
  const subtitle = loading
    ? undefined
    : holdings.length === 0
      ? 'Holdings, prices and gains across your investment accounts.'
      : [
          `${counted(accountRows.length, 'investment account', 'investment accounts')}, ${counted(holdings.length, 'holding', 'holdings')}.`,
          freshness && staleCount === 0 ? 'Prices and fund data are up to date.' : '',
        ]
          .filter(Boolean)
          .join(' ');

  return (
    <PageContainer>
      <PageHeader
        eyebrow={eyebrowText('Ledger', 'Investments', 'Beta')}
        title="Investments"
        subtitle={subtitle}
        actions={
          <>
            {mayRefreshPrices && (
              <Button size="3" variant="soft" color="gray" onClick={() => void refreshPrices()} loading={priceSync.isPending}>
                Refresh prices
              </Button>
            )}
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
          </>
        }
      />
      <PageStack roomy>
        <InvestmentsTabs />

        {staleCount > 0 && (
          <Notice tone="warn" title="Some investment data is out of date">
            {staleText(stalePrices, staleCompositions, missingRatios)} {staleCount === 1 ? 'needs' : 'need'} a refresh, so values and
            allocation may be off. {mayRefreshPrices ? 'Refresh prices here, or your AI agent can over MCP.' : 'Your AI agent can refresh them over MCP.'}{' '}
            <TextLink asChild weight="medium" underline="always">
              <Link to="/investments/freshness">Open data health</Link>
            </TextLink>
          </Notice>
        )}

        {loading ? (
          <PageLoader label="Loading portfolio…" />
        ) : holdings.length === 0 ? (
          <EmptyState
            title="No holdings yet"
            description="Record a buy to start the portfolio. Bulk imports and data refreshes can be left to your AI agent over MCP."
            action={
              <Button size="3" asChild>
                <Link to="/investments/buy">Record your first buy</Link>
              </Button>
            }
          />
        ) : (
          <>
            <StatBand
                leadAlone="narrow"
                label="Portfolio"
                {...(segments.length > 0
                  ? {
                      footer: (
                        <AllocationBar
                          label="Asset classes"
                          heading="By asset class, looking through funds"
                          aside={
                            <TextLink asChild underline="hover">
                              <Link to="/investments/allocation">Full allocation</Link>
                            </TextLink>
                          }
                          segments={segments}
                          showPercent
                        />
                      ),
                    }
                  : {})}
              >
                <Stat lead label="Portfolio value" value={<Money amount={totalValue} />} />
                <Stat label="Cost basis" value={<Money amount={totalCost} />} />
                <Stat
                  label="Unrealized gain/loss"
                  tone={gainTone(totalUnrealized)}
                  value={<Money amount={totalUnrealized} plusSign />}
                />
            </StatBand>

            <Box className="@container">
              <SectionCard label="By account">
                {accountRows.map((row) => {
                  const name = row.account ? eyebrowText(row.account.institution_name, row.account.name) : 'Account';
                  const share = totalValueCents > 0 ? Math.max(0, row.cents) / totalValueCents : 0;
                  return (
                    <Flex
                      key={row.id}
                      align="center"
                      gap="14px"
                      px="20px"
                      py="14px"
                      position="relative"
                      className="row-hover border-b border-[var(--hairline-soft)] last:border-b-0"
                    >
                      <MonogramTile name={row.account?.institution_name ?? row.account?.name ?? 'Account'} />
                      <Flex direction="column" flexGrow="1" minWidth="0">
                        <Text size="2" weight="medium">
                          {row.account ? <StretchedLink to={`/accounts/${row.account.uuid}`}>{name}</StretchedLink> : name}
                        </Text>
                        <Text color="gray" className="note-text">
                          {counted(row.count, 'holding', 'holdings')}
                          <span className={ROW_NARROW}> · {percentText(share)}</span>
                        </Text>
                      </Flex>
                      <Flex align="center" gap="14px" flexShrink="0" className={ROW_WIDE}>
                        <ProgressBar width="180px" size="3" tone="gold" value={share * 100} label={`${name}: share of the portfolio`} />
                        <Box width="56px" className="text-right">
                          <Text size="2" color="gray">
                            {percentText(share)}
                          </Text>
                        </Box>
                      </Flex>
                      <Box flexShrink="0" className="text-right @3xl:min-w-[110px]">
                        <Text size="2" weight="bold">
                          <Money amount={centsToAmount(row.cents)} />
                        </Text>
                      </Box>
                    </Flex>
                  );
                })}
              </SectionCard>
            </Box>

            <Box className="@container">
              <TableCard
                title="Holdings"
                note={counted(holdings.length, 'position', 'positions')}
                actions={
                  <Button size="2" variant="soft" color="gray" onClick={() => void exportHoldings()}>
                    Export CSV
                  </Button>
                }
                minWidth="0"
              >
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell className={TABLE_WIDE}>Account</Table.ColumnHeaderCell>
                    <MoneyHeaderCell className={cx('whitespace-nowrap', TABLE_WIDE)}>Shares</MoneyHeaderCell>
                    <MoneyHeaderCell className={cx('whitespace-nowrap', TABLE_WIDE)}>Avg cost</MoneyHeaderCell>
                    <MoneyHeaderCell className={cx('whitespace-nowrap', TABLE_WIDE)}>Price</MoneyHeaderCell>
                    <MoneyHeaderCell className="whitespace-nowrap">
                      <span className={TABLE_WIDE}>Market&nbsp;</span>value
                    </MoneyHeaderCell>
                    {/* Unrealized, as every figure of a holding is; the band above names the total in full. */}
                    <MoneyHeaderCell className={cx('whitespace-nowrap', TABLE_WIDE)}>Gain/loss</MoneyHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {holdings.map((holding) => {
                    const position = `/investments/positions/${holding.security_uuid}`;
                    return (
                      <TableRow key={`${holding.account_id}-${holding.security_uuid}`} align="center" onClick={rowClick(() => navigate(position))}>
                        <Table.RowHeaderCell>
                          <Flex direction="column">
                            <Text size="2">
                              <RowLink to={position}>{holding.ticker}</RowLink>
                            </Text>
                            <Text color="gray" weight="regular" className="note-text">
                              {holding.name}
                            </Text>
                            {/* A narrow table keeps two columns: the other five are written under them, so nothing is left out. */}
                            <Text color="gray" weight="regular" className={cx('note-text', TABLE_NARROW)}>
                              {accountName(holding.account_id)} · {sharesText(holding.total_shares)} {holding.total_shares === 1 ? 'share' : 'shares'}
                            </Text>
                            <Text color="gray" weight="regular" className={cx('note-text', TABLE_NARROW)}>
                              Price <Money amount={holding.latest_price} /> · Avg cost <Money amount={holding.average_cost_per_share} />
                            </Text>
                          </Flex>
                        </Table.RowHeaderCell>
                        <Table.Cell className={cx('whitespace-nowrap', TABLE_WIDE)}>
                          <Text size="2" color="gray">
                            {accountName(holding.account_id)}
                          </Text>
                        </Table.Cell>
                        <Table.Cell justify="end" className={cx('whitespace-nowrap', TABLE_WIDE)}>
                          {sharesText(holding.total_shares)}
                        </Table.Cell>
                        <Table.Cell justify="end" className={cx('whitespace-nowrap', TABLE_WIDE)}>
                          <Money amount={holding.average_cost_per_share} />
                        </Table.Cell>
                        <Table.Cell justify="end" className={cx('whitespace-nowrap', TABLE_WIDE)}>
                          <Money amount={holding.latest_price} />
                        </Table.Cell>
                        <MoneyCell>
                          <Flex direction="column" align="end">
                            <Money amount={holding.market_value} />
                            <Text weight="regular" className={cx('note-text', TABLE_NARROW)}>
                              <Money amount={holding.unrealized_gain_loss} tone="signed" plusSign />
                            </Text>
                          </Flex>
                        </MoneyCell>
                        <Table.Cell justify="end" className={cx('whitespace-nowrap', TABLE_WIDE)}>
                          <Money amount={holding.unrealized_gain_loss} tone="signed" plusSign />
                        </Table.Cell>
                      </TableRow>
                    );
                  })}
                </Table.Body>
              </TableCard>
            </Box>
          </>
        )}
      </PageStack>
    </PageContainer>
  );
};

export default InvestmentsPage;
