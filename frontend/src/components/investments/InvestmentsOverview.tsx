import React from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { Button, Flex, Link, Table, Text } from '@radix-ui/themes';
import type { InvestmentsOverview as Overview } from '@nuggets/shared';
import AllocationBar, { allocationShares, type AllocationSegment } from '../AllocationBar';
import EmptyState from '../EmptyState';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import Notice from '../Notice';
import SectionCard from '../SectionCard';
import StatBand, { Stat } from '../StatBand';
import StatusDot from '../StatusDot';
import { rowClick } from '../StretchedLink';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../TableCard';
import { TREATMENT_LABELS } from '../retirement/retirementText';
import { centsOf, centsToAmount } from '../../utils/currency';
import { formatCalendarDate } from '../../utils/dateUtils';

const pct = (share: number) => `${(share * 100).toFixed(1)}%`;
const shortDay = (day: string) => formatCalendarDate(day, undefined, { month: 'short', day: 'numeric' });

/** Where an account's allocation comes from, in a word or two. */
const sourceText = (row: Overview['accounts'][number]) =>
  row.source === 'look_through' ? 'Look-through' : row.source === 'typed' ? `Typed${row.as_of ? `, ${shortDay(row.as_of)}` : ''}` : 'Not set';

/** The portfolio's money by class as the bar's segments, unknown last when there is some. */
function segmentsOf(allocation: Overview['allocation']): AllocationSegment[] {
  const parts: AllocationSegment[] = [
    { label: 'Stock', amount: allocation.stock, tone: 'ink' },
    { label: 'Bonds', amount: allocation.bond, tone: 'gold' },
    { label: 'Cash', amount: allocation.cash, tone: 'muted' },
    ...(centsOf(allocation.unknown) > 0 ? [{ label: 'Unknown', amount: allocation.unknown, tone: 'pale' as const }] : []),
  ];
  const shares = allocationShares(parts);
  return parts.map((part, at) => ({ ...part, percent: pct(shares[at] ?? 0) }));
}

interface InvestmentsOverviewProps {
  overview: Overview;
  /** Dividends and interest over the last 12 months; undefined while they load. */
  income: number | undefined;
  onExport: () => void;
}

/**
 * Investments' Overview: a band (value, unrealized, income over 12 months, accounts in the
 * retirement plan), the allocation across accounts looked through funds with its gaps named, the
 * accounts (each opens its Holdings), the top holdings (each opens its position) and a note on
 * which accounts Retirement uses.
 */
const InvestmentsOverview: React.FC<InvestmentsOverviewProps> = ({ overview, income, onExport }) => {
  const navigate = useNavigate();
  const valueCents = centsOf(overview.value);
  const share = (amount: number | null) => (amount === null || valueCents <= 0 || !overview.balances_complete ? '—' : pct(Math.max(0, centsOf(amount)) / valueCents));
  const basis = centsOf(overview.cost_basis);
  const onCost = basis > 0 ? (centsOf(overview.unrealized_gain) / basis) * 100 : null;
  const planned = overview.accounts.filter((a) => a.in_retirement_plan === true);
  const leftOut = overview.accounts.filter((a) => a.in_retirement_plan === false);
  const holdingsTotal = centsOf(overview.holdings_value);

  if (overview.accounts.length === 0) {
    return (
      <EmptyState
        title="No investment accounts yet"
        description="Add an investment account, then record a buy to start the portfolio. Bulk imports and data refreshes can be left to your AI agent over MCP."
        action={
          <Button size="3" asChild>
            <RouterLink to="/investments/buy">Record your first buy</RouterLink>
          </Button>
        }
      />
    );
  }

  return (
    <Flex direction="column" gap="5">
      <StatBand label="Portfolio">
        <Stat
          lead
          label="Portfolio value"
          value={overview.balances_complete ? <Money amount={overview.value} /> : 'Unavailable'}
          note={overview.balances_complete ? `${overview.accounts.length} ${overview.accounts.length === 1 ? 'account' : 'accounts'}` : 'The balances couldn’t be worked out'}
          {...(overview.balances_complete ? {} : { tone: 'gray' as const })}
        />
        <Stat
          label="Unrealized"
          value={<Money amount={overview.unrealized_gain} plusSign />}
          tone={centsOf(overview.unrealized_gain) < 0 ? 'red' : centsOf(overview.unrealized_gain) > 0 ? 'green' : 'ink'}
          note={onCost === null ? undefined : `${onCost.toFixed(1)}% on cost`}
        />
        <Stat label="Income, 12 months" value={income === undefined ? '—' : <Money amount={income} />} note="Dividends and interest" />
        <Stat
          label="In the retirement plan"
          value={overview.retirement_plan ? `${planned.length} of ${overview.accounts.length}` : '—'}
          note={
            !overview.retirement_plan
              ? 'No retirement plan yet'
              : leftOut.length === 0
                ? 'Every account'
                : leftOut.length <= 2
                  ? `${leftOut.map((a) => a.name).join(' and ')} ${leftOut.length === 1 ? 'is' : 'are'} left out`
                  : `${leftOut.length} left out`
          }
        />
      </StatBand>

      <SectionCard
        title="Allocation, looked through funds"
        description="Across every investment account. An account with a typed mix counts its typed mix."
        viewTo="/investments/allocation"
        viewLabel="Full allocation"
        padded
      >
        <Flex direction="column" gap="3">
          <AllocationBar segments={segmentsOf(overview.allocation)} legend="stats" label="The portfolio’s allocation" />
          {overview.unknown_holdings.length > 0 && (
            <Text as="p" size="2" color="amber">
              {overview.unknown_holdings
                .slice(0, 3)
                .map((h) => `${h.ticker}`)
                .join(', ')}
              {overview.unknown_holdings.length > 3 ? ` and ${overview.unknown_holdings.length - 3} more` : ''} {overview.unknown_holdings.length === 1 ? 'has' : 'have'} no
              composition, so {ledgerMoney(centsToAmount(overview.unknown_holdings.reduce((sum, h) => sum + centsOf(h.value), 0)))} counts as Unknown.{' '}
              <Link asChild underline="always" weight="medium">
                <RouterLink to="/investments/freshness">Data health →</RouterLink>
              </Link>
            </Text>
          )}
        </Flex>
      </SectionCard>

      <TableCard title="By account" note="Each opens the account’s Holdings." minWidth="640px">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Account</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Taxed as</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Value</MoneyHeaderCell>
            <MoneyHeaderCell>Share</MoneyHeaderCell>
            <Table.ColumnHeaderCell>Allocation from</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {overview.accounts.map((row) => {
            const to = `/accounts/${row.account_uuid}`;
            return (
              <TableRow key={row.account_uuid} align="center" onClick={rowClick(() => navigate(to))}>
                <Table.RowHeaderCell>
                  <Flex direction="column">
                    <RowLink to={to}>{row.name}</RowLink>
                    <Text color="gray" className="note-text">
                      {[row.subtype, row.owner_name].filter(Boolean).join(' · ') || ' '}
                    </Text>
                  </Flex>
                </Table.RowHeaderCell>
                <Table.Cell>{TREATMENT_LABELS[row.tax_treatment]}</Table.Cell>
                <MoneyCell>{row.balance === null ? 'Unavailable' : <Money amount={row.balance} />}</MoneyCell>
                <MoneyCell>{share(row.balance)}</MoneyCell>
                <Table.Cell>
                  <StatusDot tone={row.source === 'typed' ? 'amber' : row.source === 'none' ? 'red' : 'gray'} variant="plain">
                    {sourceText(row)}
                  </StatusDot>
                </Table.Cell>
              </TableRow>
            );
          })}
        </Table.Body>
      </TableCard>

      {overview.top_holdings.length > 0 && (
        <TableCard
          title="Top holdings"
          note="Across every account. Each opens its position."
          minWidth="0"
          actions={
            <Button size="2" variant="soft" color="gray" onClick={onExport}>
              Export CSV
            </Button>
          }
          footer={
            <Flex justify="between" align="center" gap="3">
              <Text size="2" color="gray">
                {overview.securities} {overview.securities === 1 ? 'security' : 'securities'}
              </Text>
              <Link asChild size="2" underline="always" weight="medium">
                <RouterLink to="/investments/securities">All securities →</RouterLink>
              </Link>
            </Flex>
          }
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Security</Table.ColumnHeaderCell>
              <MoneyHeaderCell>Accounts</MoneyHeaderCell>
              <MoneyHeaderCell>Value</MoneyHeaderCell>
              <MoneyHeaderCell>Share</MoneyHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {overview.top_holdings.map((h) => {
              const to = `/investments/positions/${h.security_uuid}`;
              return (
                <TableRow key={h.security_uuid} align="center" onClick={rowClick(() => navigate(to))}>
                  <Table.RowHeaderCell>
                    <Flex direction="column">
                      <RowLink to={to}>{h.ticker}</RowLink>
                      <Text color="gray" className="note-text">
                        {h.name}
                      </Text>
                    </Flex>
                  </Table.RowHeaderCell>
                  <MoneyCell>{h.accounts}</MoneyCell>
                  <MoneyCell>
                    <Money amount={h.value} />
                  </MoneyCell>
                  <MoneyCell>{holdingsTotal > 0 ? share(h.value) : '—'}</MoneyCell>
                </TableRow>
              );
            })}
          </Table.Body>
        </TableCard>
      )}

      <Notice
        tone="info"
        title="Retirement uses these accounts"
        actions={
          <Link asChild underline="always" weight="medium">
            <RouterLink to="/retirement">Open Retirement →</RouterLink>
          </Link>
        }
      >
        {overview.retirement_plan
          ? `Each account’s tax treatment and mix feed ${overview.retirement_plan.name}. Contributions are set per plan.`
          : 'Each account’s tax treatment and mix will feed a retirement plan. Contributions are set per plan.'}
      </Notice>
    </Flex>
  );
};

export default InvestmentsOverview;
