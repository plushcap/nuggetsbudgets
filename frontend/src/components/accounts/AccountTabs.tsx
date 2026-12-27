import React from 'react';
import { Flex } from '@radix-ui/themes';
import type { AccountAllocation } from '@nuggets/shared';
import LoadError from '../LoadError';
import { Money } from '../LedgerMoneyFormat';
import DocumentBrowser from '../documents/DocumentBrowser';
import PageLoader from '../PageLoader';
import StatBand, { Stat } from '../StatBand';
import { ParamTabPanel, ParamTabs, type ParamTab } from '../TabNav';
import { useAccountAllocationQuery } from '../../hooks/queries/accounts';
import { useHouseholdToday } from '../../hooks/useHouseholdToday';
import type { Account } from '../../services/api';
import { centsOf } from '../../utils/currency';
import AccountHoldingsTab from './AccountHoldingsTab';

type AccountTab = 'holdings' | 'transactions' | 'documents';

const pct = (value: number) => `${Number(value.toFixed(2))}%`;

/**
 * The account's figures above its tabs: balance, holdings, cash and unrealized; for an account
 * whose allocation is typed from a statement, balance, stock, bonds and cash; with neither, what's
 * missing.
 */
const AccountInvestmentBand: React.FC<{ account: Account; allocation: AccountAllocation }> = ({ account, allocation }) => {
  const { reconciliation, totals } = allocation;
  const balance = reconciliation.balance;
  const balanceStat = (
    <Stat lead label="Balance" value={balance === null ? 'Unavailable' : <Money amount={balance} />} note="From the account’s transactions" {...(balance === null ? { tone: 'gray' as const } : {})} />
  );
  if (allocation.source === 'typed') {
    // Each class is the typed share of the balance: unavailable with the balance.
    const amounts = allocation.allocation;
    const percent = allocation.percent ?? (allocation.plan_percent ? { ...allocation.plan_percent, unknown: 0 } : null);
    const part = (key: 'stock' | 'bond' | 'cash') => (amounts && balance !== null ? <Money amount={amounts[key]} /> : 'Unavailable');
    return (
      <StatBand label={`${account.name}’s figures`}>
        {balanceStat}
        <Stat label="Stock" value={part('stock')} note={percent ? pct(percent.stock) : undefined} />
        <Stat label="Bonds" value={part('bond')} note={percent ? pct(percent.bond) : undefined} />
        <Stat label="Cash" value={part('cash')} note={percent ? pct(percent.cash) : undefined} />
      </StatBand>
    );
  }
  if (!allocation.has_holdings) {
    return (
      <StatBand label={`${account.name}’s figures`}>
        {balanceStat}
        <Stat label="Holdings" value="—" note="None recorded" />
        <Stat label="Cash" value="—" note="Unknown until holdings are recorded" />
        <Stat label="Allocation" value="—" note="Not set" />
      </StatBand>
    );
  }
  const basis = centsOf(totals.cost_basis);
  const onCost = basis > 0 ? (centsOf(totals.unrealized_gain) / basis) * 100 : null;
  return (
    <StatBand label={`${account.name}’s figures`}>
      {balanceStat}
      <Stat label="Holdings" value={<Money amount={totals.holdings_value} />} note={`${totals.securities} ${totals.securities === 1 ? 'security' : 'securities'}`} />
      <Stat
        label="Cash"
        value={reconciliation.holdings_exceed_balance || balance === null ? '—' : <Money amount={reconciliation.cash_beside_holdings} />}
        note={reconciliation.holdings_exceed_balance ? 'Holdings exceed the balance' : 'Balance not invested'}
      />
      <Stat
        label="Unrealized"
        value={<Money amount={totals.unrealized_gain} plusSign />}
        note={onCost === null ? undefined : `${onCost.toFixed(1)}% on cost`}
        tone={centsOf(totals.unrealized_gain) < 0 ? 'red' : 'green'}
      />
    </StatBand>
  );
};

interface AccountTabsProps {
  account: Account;
  /** Whether the account holds investments: it has a band of its own, and a Holdings tab first. */
  investments: boolean;
  /** Another account's figures, above its tabs. */
  band: React.ReactNode;
  /** The account's ledger view (its chart, facts and transactions): the Transactions tab. */
  children: React.ReactNode;
}

/**
 * An account's page under its header: its figures, then tabs (`?tab=`) for its Transactions (the
 * ledger view) and its Documents (those linked to it, in whichever folder), after an investment
 * account's Holdings.
 */
const AccountTabs: React.FC<AccountTabsProps> = ({ account, investments, band, children }) => {
  const allocation = useAccountAllocationQuery(investments ? account.uuid : undefined);
  const { today } = useHouseholdToday({ enabled: investments });
  const tabs: ParamTab<AccountTab>[] = [
    ...(investments ? [{ value: 'holdings' as const, label: 'Holdings' }] : []),
    { value: 'transactions', label: 'Transactions' },
    { value: 'documents', label: 'Documents' },
  ];
  return (
    <Flex direction="column" gap="5">
      {investments ? allocation.data && <AccountInvestmentBand account={account} allocation={allocation.data} /> : band}
      <ParamTabs label={account.name} tabs={tabs}>
        <ParamTabPanel value="holdings">
          {allocation.isError ? (
            <LoadError
              title="The holdings didn’t load"
              message="The account’s holdings and allocation didn’t load. Nothing has changed; try again. Its transactions are on the Transactions tab."
              error={allocation.error}
              onRetry={() => void allocation.refetch()}
              retrying={allocation.isFetching}
            />
          ) : allocation.data ? (
            <AccountHoldingsTab account={account} allocation={allocation.data} today={today} />
          ) : (
            <PageLoader label="Loading holdings..." />
          )}
        </ParamTabPanel>
        <ParamTabPanel value="transactions">
          <Flex direction="column" gap="5">
            {children}
          </Flex>
        </ParamTabPanel>
        <ParamTabPanel value="documents">
          <DocumentBrowser record={{ kind: 'account', uuid: account.uuid }} />
        </ParamTabPanel>
      </ParamTabs>
    </Flex>
  );
};

export default AccountTabs;
