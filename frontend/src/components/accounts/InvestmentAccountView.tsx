import React from 'react';
import { Flex } from '@radix-ui/themes';
import type { AccountAllocation } from '@nuggets/shared';
import LoadError from '../LoadError';
import { Money } from '../LedgerMoneyFormat';
import PageLoader from '../PageLoader';
import StatBand, { Stat } from '../StatBand';
import { ParamTabPanel, ParamTabs, type ParamTab } from '../TabNav';
import { useAccountAllocationQuery } from '../../hooks/queries/accounts';
import { useRetirementBasisQuery } from '../../hooks/queries/retirementBasis';
import { useHouseholdToday } from '../../hooks/useHouseholdToday';
import type { Account } from '../../services/api';
import { centsOf } from '../../utils/currency';
import AccountHoldingsTab from './AccountHoldingsTab';
import AccountRothBasisTab from './AccountRothBasisTab';
import { treatmentOf } from './AccountInvestmentsTab';
import { holdsRoth } from './AccountTaxesTab';

type AccountTab = 'holdings' | 'transactions' | 'roth';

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

interface InvestmentAccountViewProps {
  account: Account;
  /** Whether the account holds investments; otherwise the page is its children, as it always was. */
  enabled: boolean;
  /** The account's ledger view (its chart, facts and transactions): the Transactions tab. */
  children: React.ReactNode;
}

/**
 * An investment account's page: its band, then tabs (`?tab=`) for its Holdings, its Transactions
 * (the ledger view every account has) and, for a Roth or mixed account, its Roth basis.
 */
const InvestmentAccountView: React.FC<InvestmentAccountViewProps> = ({ account, enabled, children }) => {
  const allocation = useAccountAllocationQuery(enabled ? account.uuid : undefined);
  const { today } = useHouseholdToday({ enabled });
  const roth = enabled && holdsRoth(treatmentOf(account));
  // The Roth basis tab says how many deposits wait to be tagged.
  const basis = useRetirementBasisQuery(account.uuid, roth);
  if (!enabled) return <>{children}</>;
  const untagged = basis.data?.layers.untagged.count ?? 0;
  const tabs: ParamTab<AccountTab>[] = [
    { value: 'holdings', label: 'Holdings' },
    { value: 'transactions', label: 'Transactions' },
    ...(roth ? [{ value: 'roth' as const, label: 'Roth basis', ...(untagged > 0 ? { badge: `${untagged} untagged` } : {}) }] : []),
  ];
  return (
    <Flex direction="column" gap="5">
      {allocation.data && <AccountInvestmentBand account={account} allocation={allocation.data} />}
      <ParamTabs label={`${account.name}`} tabs={tabs}>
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
        {roth && (
          <ParamTabPanel value="roth">
            <AccountRothBasisTab account={account} accountBalance={allocation.data?.reconciliation.balance ?? null} />
          </ParamTabPanel>
        )}
      </ParamTabs>
    </Flex>
  );
};

export default InvestmentAccountView;
