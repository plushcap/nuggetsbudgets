import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Button, Flex, Grid, IconButton, Link, Table, Text } from '@radix-ui/themes';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { AccountAllocation, AccountAllocationHolding } from '@nuggets/shared';
import AllocationBar, { type AllocationSegment } from '../AllocationBar';
import EmptyState from '../EmptyState';
import KeyValueList from '../KeyValueList';
import LinkCard from '../LinkCard';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import SectionCard from '../SectionCard';
import SharedPagination from '../SharedPagination';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../TableCard';
import { TONE_TEXT } from '../displayTones';
import LotsTable from '../investments/LotsTable';
import { isTaxAdvantaged } from '@nuggets/shared';
import { methodLabel } from '../investments/costBasisText';
import { TREATMENT_LABELS } from '../retirement/retirementText';
import { useAccountRetirementPlanQuery } from '../../hooks/queries/accounts';
import { useLotsQuery } from '../../hooks/queries/investments';
import { useHouseholdPeopleQuery } from '../../hooks/queries/retirement';
import type { Account } from '../../services/api';
import { centsOf } from '../../utils/currency';
import { calendarDaysBetween, formatCalendarDate } from '../../utils/dateUtils';
import { accountEditPath } from '../../utils/accountPaths';
import { treatmentOf } from './AccountInvestmentsTab';
import { kindLabel } from './AccountTaxesTab';

/** Where a fund's composition and a stale price are fixed. */
const DATA_HEALTH_PATH = '/investments/freshness';
/** Holdings per page of the table. */
const HOLDINGS_PAGE_SIZE = 25;
/** Lots an opened holding shows: the latest ten (four on a phone), then a link to all. */
const LOTS_SHOWN = 10;
const LOTS_SHOWN_PHONE = 4;

const day = (value: string) => formatCalendarDate(value, undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const shortDay = (value: string) => formatCalendarDate(value, undefined, { month: 'short', day: 'numeric' });
const pct = (value: number) => `${Number(value.toFixed(2))}%`;

/** The allocation's source, and its as-of date, in words. */
function allocationSourceText(allocation: Pick<AccountAllocation, 'source' | 'as_of' | 'prices_as_of'>): string {
  if (allocation.source === 'look_through') return `Look-through of holdings${allocation.prices_as_of ? ` · prices as of ${day(allocation.prices_as_of)}` : ''}`;
  if (allocation.source === 'typed') return `Typed from a statement${allocation.as_of ? ` · as of ${day(allocation.as_of)}` : ''}`;
  return 'Not set';
}

/** The account's money as the bar's segments: stock, bonds and cash, and unknown when there is some. */
function segmentsOf(allocation: AccountAllocation): AllocationSegment[] {
  if (!allocation.allocation || !allocation.percent) return [];
  const { allocation: amounts, percent } = allocation;
  return [
    { label: 'Stock', amount: amounts.stock, tone: 'ink' as const, percent: pct(percent.stock) },
    { label: 'Bonds', amount: amounts.bond, tone: 'gold' as const, percent: pct(percent.bond) },
    { label: 'Cash', amount: amounts.cash, tone: 'muted' as const, percent: pct(percent.cash) },
    { label: 'Unknown', amount: amounts.unknown, tone: 'pale' as const, percent: pct(percent.unknown) },
  ].filter((segment) => segment.label !== 'Unknown' || Number(segment.amount) > 0);
}

/** A holding's class in words: its composition's largest class as recorded, else Unknown. */
const classText = (holding: AccountAllocationHolding) => holding.class_label ?? 'Unknown';

/** What a holding lacks, in a sentence. */
function gapText(holding: AccountAllocationHolding, today: string): string {
  if (holding.gaps.includes('no_price')) return `${holding.ticker} has no price, so its value isn’t counted.`;
  const parts: string[] = [];
  if (holding.gaps.includes('no_composition') && holding.market_value !== null) parts.push(`${holding.ticker} has no composition, so its ${ledgerMoney(holding.market_value)} counts as Unknown.`);
  if (holding.gaps.includes('stale_price') && holding.price_date)
    parts.push(`${holding.ticker}’s price is ${calendarDaysBetween(holding.price_date, today)} days old (${shortDay(holding.price_date)}), so its value may be off.`);
  return parts.join(' ');
}

/** The lots of an opened holding: the latest ten (four on a phone), then a link to all of them. */
const OpenedHolding: React.FC<{ account: Account; holding: AccountAllocationHolding; accountMethod: string; phone?: boolean }> = ({ account, holding, accountMethod, phone = false }) => {
  const lots = useLotsQuery(holding.security_uuid, account.uuid);
  const open = (lots.data ?? []).filter((lot) => lot.is_open).sort((a, b) => b.acquisition_date.localeCompare(a.acquisition_date) || b.id - a.id);
  const shown = open.slice(0, phone ? LOTS_SHOWN_PHONE : LOTS_SHOWN);
  const price = holding.market_value !== null && Number(holding.shares) > 0 ? holding.market_value / Number(holding.shares) : null;
  const positionPath = `/investments/positions/${holding.security_uuid}`;
  const sellsBy = holding.method_override
    ? `sells by ${methodLabel(holding.method_override)}, an override (the account uses ${accountMethod})`
    : `sells by ${accountMethod}, the account’s method`;
  if (lots.isLoading) return <PageLoader label="Loading lots..." />;
  if (lots.isError) return <Text size="2" color="gray">The lots didn’t load.</Text>;
  return (
    <Flex direction="column" gap="2">
      <Flex justify="between" gap="3" wrap="wrap">
        <Text size="2">
          <Text weight="bold">
            {open.length} {open.length === 1 ? 'lot' : 'lots'} in this account
          </Text>{' '}
          <Text color="gray">· {sellsBy}</Text>
        </Text>
        {!phone && (
          <Link asChild size="2" weight="medium" underline="always">
            <RouterLink to={positionPath}>Open {holding.ticker} →</RouterLink>
          </Link>
        )}
      </Flex>
      <LotsTable lots={shown} price={price} density="dense" label={`Lots of ${holding.ticker} in ${account.name}`} />
      {(open.length > shown.length || phone) && (
        <Link asChild size="2" weight="medium" underline="always">
          <RouterLink to={positionPath}>
            {open.length > shown.length ? `Showing the latest ${shown.length} · all ${open.length} lots of ${holding.ticker} →` : `All ${open.length} lots of ${holding.ticker} →`}
          </RouterLink>
        </Link>
      )}
    </Flex>
  );
};

const OverrideBadge: React.FC<{ holding: AccountAllocationHolding }> = ({ holding }) =>
  holding.method_override ? (
    <Badge color="amber" variant="soft" radius="full" size="1">
      {methodLabel(holding.method_override).replace(/ \(.*\)$/, '')}
    </Badge>
  ) : null;

interface AccountHoldingsTabProps {
  account: Account;
  allocation: AccountAllocation;
  /** The household's today ('YYYY-MM-DD'): how old a price is. */
  today: string;
}

/**
 * The account page's Holdings tab (an investment account): its allocation as a bar with its
 * source and date and how the holdings and the cash make the balance, the gaps in the holdings,
 * the holdings (each opens in place to its latest lots), and beside them the account's facts,
 * Edit account and "In the retirement plan".
 */
const AccountHoldingsTab: React.FC<AccountHoldingsTabProps> = ({ account, allocation, today }) => {
  const [page, setPage] = useState(1);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (uuid: string) => setOpened((was) => (was.has(uuid) ? new Set([...was].filter((u) => u !== uuid)) : new Set([...was, uuid])));
  const { reconciliation, holdings } = allocation;
  const treatment = treatmentOf(account);
  const accountMethod = methodLabel(allocation.method);
  const gapped = holdings.filter((h) => h.gaps.length > 0);
  const unknownLines = holdings.filter((h) => h.gaps.includes('no_composition') && h.market_value !== null);
  const pages = Math.max(1, Math.ceil(holdings.length / HOLDINGS_PAGE_SIZE));
  const pageRows = holdings.slice((page - 1) * HOLDINGS_PAGE_SIZE, page * HOLDINGS_PAGE_SIZE);
  const empty = allocation.source === 'none' && holdings.length === 0;
  const balance = reconciliation.balance;
  const cashShare = balance !== null && balance > 0 ? (centsOf(reconciliation.cash_beside_holdings) / centsOf(balance)) * 100 : null;

  const allocationCard = (
    <SectionCard title="Allocation" aside={<Text size="2" color="gray">{allocationSourceText(allocation)}</Text>} padded>
      {empty ? (
        <EmptyState
          bare
          compact
          level={3}
          title="No allocation yet"
          description="Nuggets works out the stock, bond and cash split from the account’s holdings, or from a mix you type off a statement. This account has neither."
          action={
            <Flex gap="3" justify="center" wrap="wrap">
              <Button asChild variant="soft" color="gray">
                <RouterLink to={accountEditPath(account.uuid, 'investments')}>Type a mix from a statement</RouterLink>
              </Button>
              <Button asChild>
                <RouterLink to={`/investments/buy?account=${account.uuid}`}>Record a buy</RouterLink>
              </Button>
            </Flex>
          }
        />
      ) : (
        <Flex direction="column" gap="4">
          {allocation.allocation && <AllocationBar segments={segmentsOf(allocation)} legend="stats" label={`${account.name}’s allocation`} />}
          <Flex direction="column" gap="1" pt="3" className="border-t border-[var(--gray-4)]">
            {allocation.source === 'typed' && (
              <Text size="2" color="gray">
                ✎ Typed from the {allocation.as_of ? `${day(allocation.as_of)} ` : ''}statement. Change it on{' '}
                <Link asChild underline="always">
                  <RouterLink to={accountEditPath(account.uuid, 'investments')}>Edit account → Investments</RouterLink>
                </Link>
                .
              </Text>
            )}
            {holdings.length === 0 && allocation.source === 'typed' && <Text size="2" color="gray">No holdings recorded, so there are no lots or cost basis here.</Text>}
            {allocation.source === 'none' && (
              <Text size="2" color="gray">
                No allocation: the look-through is off and no mix is typed. Choose one on{' '}
                <Link asChild underline="always">
                  <RouterLink to={accountEditPath(account.uuid, 'investments')}>Edit account → Investments</RouterLink>
                </Link>
                .
              </Text>
            )}
            {allocation.has_holdings && balance !== null && !reconciliation.holdings_exceed_balance && (
              <Text size="2" className={TONE_TEXT.green}>
                ✓ Holdings <Money amount={reconciliation.holdings_value} /> + cash <Money amount={reconciliation.cash_beside_holdings} /> = balance <Money amount={balance} />. The cash
                is the balance not in a holding.
              </Text>
            )}
            {reconciliation.holdings_exceed_balance && balance !== null && (
              <Text size="2" className={TONE_TEXT.amber}>
                ! Holdings <Money amount={reconciliation.holdings_value} /> are <Money amount={reconciliation.excess} /> more than the balance <Money amount={balance} />. No cash
                is counted.
              </Text>
            )}
            {balance === null && allocation.has_holdings && <Text size="2" color="gray">The balance couldn’t be worked out, so the holdings aren’t compared with it.</Text>}
            {allocation.source === 'look_through' &&
              unknownLines.map((h) => (
                <Text key={h.security_uuid} size="2" className={TONE_TEXT.amber}>
                  ? {h.ticker} has no fund composition, so its <Money amount={h.market_value} /> counts as unknown.
                </Text>
              ))}
          </Flex>
        </Flex>
      )}
    </SectionCard>
  );

  return (
    <Flex direction="column" gap="5">
      {allocationCard}

      {gapped.length > 0 && (
        <Notice tone="warn" title={`${gapped.length === 1 ? '1 holding is' : `${gapped.length} holdings are`} missing data`}>
          {gapped.map((h) => gapText(h, today)).join(' ')}{' '}
          <Link asChild underline="always" weight="medium">
            <RouterLink to={DATA_HEALTH_PATH}>Fix in Data health →</RouterLink>
          </Link>
        </Notice>
      )}

      {reconciliation.holdings_exceed_balance && (
        <Notice tone="warn" title={`Holdings are worth ${ledgerMoney(reconciliation.excess)} more than the balance`}>
          Usually a sale that wasn’t recorded, or a price that’s out of date.{' '}
          <Link asChild underline="always" weight="medium">
            <RouterLink to={`/investments/activity?account=${account.uuid}`}>Check Activity →</RouterLink>
          </Link>{' '}
          <Link asChild underline="always" weight="medium">
            <RouterLink to={DATA_HEALTH_PATH}>Check prices in Data health →</RouterLink>
          </Link>
        </Notice>
      )}

      {holdings.length === 0 ? (
        !empty && (
          <SettingsHoldingsNone account={account} />
        )
      ) : (
        <TableCard
          title="Holdings"
          note={`${allocation.totals.securities} ${allocation.totals.securities === 1 ? 'security' : 'securities'} · ${ledgerMoney(allocation.totals.holdings_value)}`}
          minWidth="0"
          {...(pages > 1
            ? {
                footer: (
                  <SharedPagination
                    variant="footer"
                    currentPage={page}
                    totalPages={pages}
                    totalItems={holdings.length}
                    itemsPerPage={HOLDINGS_PAGE_SIZE}
                    onPageChange={setPage}
                    itemLabel="holdings"
                  />
                ),
              }
            : {})}
        >
          <Table.Header className="max-sm:hidden">
            <Table.Row>
              <Table.ColumnHeaderCell width="40px">
                <span className="sr-only">Lots</span>
              </Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Class</Table.ColumnHeaderCell>
              <MoneyHeaderCell>Value</MoneyHeaderCell>
              <MoneyHeaderCell>Share</MoneyHeaderCell>
              <MoneyHeaderCell>Cost basis</MoneyHeaderCell>
              <MoneyHeaderCell>Unrealized</MoneyHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {pageRows.map((h) => {
              const isOpen = opened.has(h.security_uuid);
              return (
                <React.Fragment key={h.security_uuid}>
                  <TableRow align="center" className="max-sm:hidden">
                    <Table.Cell>
                      <IconButton
                        size="1"
                        variant="soft"
                        color="gray"
                        aria-expanded={isOpen}
                        aria-label={`${isOpen ? 'Hide' : 'Show'} the lots of ${h.ticker}`}
                        onClick={() => toggle(h.security_uuid)}
                      >
                        {isOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                      </IconButton>
                    </Table.Cell>
                    <Table.RowHeaderCell>
                      <Flex direction="column">
                        <Flex gap="2" align="center">
                          <RowLink to={`/investments/positions/${h.security_uuid}`}>{h.ticker}</RowLink>
                          <OverrideBadge holding={h} />
                        </Flex>
                        <Text color="gray" className="note-text">
                          {h.name}
                        </Text>
                      </Flex>
                    </Table.RowHeaderCell>
                    <Table.Cell>{classText(h)}</Table.Cell>
                    <MoneyCell>{h.market_value === null ? 'No price' : <Money amount={h.market_value} />}</MoneyCell>
                    <MoneyCell>{h.share_percent === null ? '—' : `${h.share_percent.toFixed(1)}%`}</MoneyCell>
                    <MoneyCell>
                      <Money amount={h.cost_basis} />
                    </MoneyCell>
                    <MoneyCell>{h.unrealized_gain === null ? '—' : <Money amount={h.unrealized_gain} tone="signed" plusSign />}</MoneyCell>
                  </TableRow>
                  {isOpen && (
                    <Table.Row className="max-sm:hidden bg-[var(--gray-2)]">
                      <Table.Cell colSpan={7}>
                        <OpenedHolding account={account} holding={h} accountMethod={accountMethod} />
                      </Table.Cell>
                    </Table.Row>
                  )}
                  {/* A phone shows each holding as a card; an opened one shows its latest lots. */}
                  <Table.Row className="sm:hidden">
                    <Table.Cell colSpan={7}>
                      <Flex direction="column" gap="2">
                        <Flex justify="between" gap="3" align="start">
                          <Flex gap="2" align="start" minWidth="0">
                            <IconButton
                              size="1"
                              variant="soft"
                              color="gray"
                              aria-expanded={isOpen}
                              aria-label={`${isOpen ? 'Hide' : 'Show'} the lots of ${h.ticker}`}
                              onClick={() => toggle(h.security_uuid)}
                            >
                              {isOpen ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
                            </IconButton>
                            <Flex direction="column" minWidth="0">
                              <Text size="2">
                                <RowLink to={`/investments/positions/${h.security_uuid}`}>{h.ticker}</RowLink> <Text color="gray">{classText(h)}</Text>
                              </Text>
                              <Text size="1" color="gray">
                                {h.share_percent === null ? 'No price' : `${h.share_percent.toFixed(1)}% of the account`}
                              </Text>
                              <OverrideBadge holding={h} />
                            </Flex>
                          </Flex>
                          <Flex direction="column" align="end" className="tabular-nums">
                            <Text size="2" weight="bold">
                              {h.market_value === null ? '—' : <Money amount={h.market_value} />}
                            </Text>
                            {h.unrealized_gain !== null && (
                              <Text size="1">
                                <Money amount={h.unrealized_gain} tone="signed" plusSign />
                              </Text>
                            )}
                          </Flex>
                        </Flex>
                        {isOpen && <OpenedHolding account={account} holding={h} accountMethod={accountMethod} phone />}
                      </Flex>
                    </Table.Cell>
                  </Table.Row>
                </React.Fragment>
              );
            })}
            <TableRow>
              <Table.Cell className="max-sm:hidden" />
              <Table.RowHeaderCell colSpan={2}>
                <Text weight="bold">Cash</Text>{' '}
                <Text color="gray" size="1">
                  ({reconciliation.holdings_exceed_balance ? 'holdings exceed the balance' : 'balance not in a holding'})
                </Text>
              </Table.RowHeaderCell>
              <MoneyCell>{reconciliation.holdings_exceed_balance || balance === null ? '—' : <Money amount={reconciliation.cash_beside_holdings} />}</MoneyCell>
              <MoneyCell className="max-sm:hidden">{cashShare === null || reconciliation.holdings_exceed_balance ? '' : `${cashShare.toFixed(1)}%`}</MoneyCell>
              <Table.Cell className="max-sm:hidden" colSpan={2} />
            </TableRow>
            <TableRow className="bg-[var(--gray-2)]">
              <Table.Cell className="max-sm:hidden" />
              <Table.RowHeaderCell colSpan={2}>
                <Text weight="bold">Balance</Text>
              </Table.RowHeaderCell>
              <MoneyCell>{balance === null ? 'Unavailable' : <Money amount={balance} />}</MoneyCell>
              <MoneyCell className="max-sm:hidden" />
              <MoneyCell className="max-sm:hidden">
                <Money amount={allocation.totals.cost_basis} />
              </MoneyCell>
              <MoneyCell className="max-sm:hidden">
                <Money amount={allocation.totals.unrealized_gain} tone="signed" plusSign />
              </MoneyCell>
            </TableRow>
          </Table.Body>
        </TableCard>
      )}

      <Grid columns={{ initial: '1', md: '2fr 1fr' }} gap="5" align="start">
        <AccountFacts account={account} allocation={allocation} />
        <Flex direction="column" gap="4">
          <LinkCard to={accountEditPath(account.uuid)} title="Edit account" description="Details, connection, investments, taxes" />
          <InRetirementPlan account={account} treatmentLabel={TREATMENT_LABELS[treatment]} />
        </Flex>
      </Grid>
    </Flex>
  );
};

/** A typed-mix account with no holdings: a short card saying none are recorded. */
const SettingsHoldingsNone: React.FC<{ account: Account }> = ({ account }) => (
  <SectionCard title="Holdings" padded>
    <Flex justify="between" align="center" gap="4" wrap="wrap">
      <Text as="p" size="2" color="gray" className="max-w-[60ch]">
        None recorded. The allocation above comes from the mix typed off a statement. Record buys to get a look-through allocation and lots.
      </Text>
      <Button asChild variant="soft" color="gray">
        <RouterLink to={`/investments/buy?account=${account.uuid}`}>Record a buy</RouterLink>
      </Button>
    </Flex>
  </SectionCard>
);

/** The account's facts: institution, kind, taxes, owner, method, allocation source, connection. */
const AccountFacts: React.FC<{ account: Account; allocation: AccountAllocation }> = ({ account, allocation }) => {
  const people = useHouseholdPeopleQuery();
  const treatment = treatmentOf(account);
  const owner = account.owner_person_id === null ? 'No one' : (people.data?.people.find((p) => p.id === account.owner_person_id)?.name ?? '—');
  const items = [
    { label: 'Institution', value: account.institution_name || '—' },
    { label: 'Kind', value: kindLabel(account) },
    { label: 'Taxed as', value: `${TREATMENT_LABELS[treatment]}${account.tax_treatment ? '' : ' (suggested)'}` },
    { label: 'Owner', value: owner },
    { label: 'Cost-basis method', value: !isTaxAdvantaged(account) ? methodLabel(allocation.method) : 'None (not taxed on sale)' },
    {
      label: 'Allocation',
      value: allocation.source === 'look_through' ? 'Look-through' : allocation.source === 'typed' ? `Typed${allocation.as_of ? `, ${day(allocation.as_of)}` : ''}` : 'Not set',
    },
    { label: 'Connection', value: account.import_account_id ? 'Connected via SimpleFin' : 'Not connected' },
  ];
  return <KeyValueList title="Account" items={items} />;
};

/** "In the retirement plan": whether the base plan includes the account, and what goes in a year. */
const InRetirementPlan: React.FC<{ account: Account; treatmentLabel: string }> = ({ account }) => {
  const { data } = useAccountRetirementPlanQuery(account.uuid);
  let text = 'Loading…';
  if (data) {
    if (!data.plan) text = 'No retirement plan yet.';
    else if (!data.included) text = 'Not in the plan.';
    else {
      const yours = data.contribution_percent !== null ? `${Number(data.contribution_percent)}% of salary` : data.annual_contribution > 0 ? `${ledgerMoney(data.annual_contribution)} a year` : null;
      const employer = data.annual_employer_contribution > 0 ? `${ledgerMoney(data.annual_employer_contribution)}` : null;
      const match = data.employer_match_percent !== null && data.employer_match_limit_percent !== null ? `a match of ${Number(data.employer_match_percent)}% up to ${Number(data.employer_match_limit_percent)}%` : null;
      text = ['Included', yours && `you add ${yours}`, employer && `the employer ${employer}`, match].filter(Boolean).join(' · ');
    }
  }
  return <LinkCard to="/retirement?tab=accounts" title="In the retirement plan" description={text} />;
};

export default AccountHoldingsTab;

