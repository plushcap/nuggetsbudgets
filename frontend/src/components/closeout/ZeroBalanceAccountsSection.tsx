import React from 'react';
import { Link } from 'react-router-dom';
import { Button, Flex, Text } from '@radix-ui/themes';
import { Account, BudgetPeriod, ZeroBalanceAccount, ZeroBalanceSummary } from '../../services/api';
import ZeroBalanceAccountCard from './ZeroBalanceAccountCard';
import InfoPopover from '../InfoPopover';
import SectionCard from '../SectionCard';
import EmptyState from '../EmptyState';
import PageLoader from '../PageLoader';
import { ledgerMoney } from '../LedgerMoneyFormat';

interface ZeroBalanceAccountsSectionProps {
  accounts: ZeroBalanceAccount[];
  summary: ZeroBalanceSummary;
  periodId: string;
  isLoading?: boolean;
  /** The audit didn't load: the card says so, not that no account is set up. */
  failed?: boolean;
  /** Full account rows (for resolving id/type/default-pay-from when building a transfer). */
  fullAccounts: Account[];
  budgetPeriods: BudgetPeriod[];
  /** The period is closed: the rows offer no move or transfer. */
  readOnly?: boolean;
  /** The rows are a closed month's, as they stood at its close. */
  atClose?: boolean;
}

/**
 * The accounts that must net to nothing over the period, as one list in one card: a row each,
 * with what the period left in it and its actions. The card's header, with its rule and its
 * tip, is there in every state (loading, none set up, the list).
 */
const ZeroBalanceAccountsSection: React.FC<ZeroBalanceAccountsSectionProps> = ({
  accounts,
  periodId,
  isLoading = false,
  failed = false,
  fullAccounts,
  budgetPeriods,
  readOnly = false,
  atClose = false,
}) => (
  <SectionCard
    title="Zero-balance accounts"
    headerTone="subtle"
    aside={
      <Flex align="center" gap="2">
        <Text color="gray" className="note-text">
          Each must net to {ledgerMoney(0)} for the period
        </Text>
        <InfoPopover label="About zero-balance accounts">
          Accounts configured to require a zero balance at month-end for reconciliation tracking.
        </InfoPopover>
      </Flex>
    }
  >
    {isLoading ? (
      <PageLoader label="Loading…" minHeight="8rem" />
    ) : failed && accounts.length === 0 ? (
      <EmptyState
        bare
        compact
        level={3}
        title="Zero-balance accounts unavailable"
        description="The close-out data didn't load, so the accounts aren't checked."
      />
    ) : accounts.length === 0 ? (
      <EmptyState
        bare
        compact
        level={3}
        title="No zero-balance accounts"
        description="Mark an account as one that should net to zero each month, a card paid in full for one, and it is checked here."
        action={
          <Button asChild variant="soft" color="gray">
            <Link to="/accounts">Configure accounts</Link>
          </Button>
        }
      />
    ) : (
      <Flex asChild direction="column" m="0" p="0" className="list-none">
        <ul>
          {accounts.map((account) => (
            <ZeroBalanceAccountCard
              key={account.uuid}
              account={account}
              periodId={periodId}
              fullAccounts={fullAccounts}
              budgetPeriods={budgetPeriods}
              readOnly={readOnly}
              atClose={atClose}
            />
          ))}
        </ul>
      </Flex>
    )}
  </SectionCard>
);

export default ZeroBalanceAccountsSection;
