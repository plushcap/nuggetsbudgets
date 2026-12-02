import React from 'react';
import { Box, Flex, Text } from '@radix-ui/themes';
import type { CloseOutStatement } from '@nuggets/shared';
import type { Account, BudgetPeriodItem } from '../../services/api';
import { calculateActualRemaining } from '../../utils/budgetRemaining';
import { centsOf, centsToAmount, toCents } from '../../utils/currency';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import { Money } from '../LedgerMoneyFormat';
import { planCheck } from '../PlanCheck';
import SectionCard from '../SectionCard';
import { withAccountNumber } from '../../utils/accountNumber';

/**
 * The Budget page's side panel, one card each: what is actually left this month, whether the
 * plan balances, and the envelopes against the envelope accounts. A figure taken off a total
 * shows as the signed amount it adds, in parentheses below zero: a label written "-$X" showed
 * -$0.00 for nothing and --$5.00 for an amount below zero.
 */

/**
 * What actually came in, less what monthly items spent and envelopes put aside:
 * `calculateActualRemaining` (@nuggets/shared), the figure Home and Close-Out show too. It is
 * what is left this month, not unassigned income: the plan's own balance is the card under it.
 * Money moved to savings counts as the line it is filed under (a Savings line, Monthly, counts
 * what was moved); a savings goal isn't in the budget.
 */
export const BudgetActualCard: React.FC<{ items: BudgetPeriodItem[] }> = ({ items }) => {
  const { actualIncome, envelopeBudgetAmount, monthlyActual, remaining } = calculateActualRemaining(items);
  return (
    <SectionCard surface="navy" label="Actual remaining" flush padded>
      <Flex direction="column" gap="14px" pt="1">
        <Text as="p" className="text-[calc(34px*var(--scaling))] font-bold leading-none tracking-[-0.01em]" data-figure="actual-remaining">
          <Money amount={remaining} tone="negative" />
        </Text>
        <Box pt="14px" className="border-t border-[var(--hairline)]">
          <KeyValueList density="compact">
            <KeyValueRow label="Actual income" value={<Money amount={actualIncome} />} />
            <KeyValueRow label="Spent, monthly" value={<Money amount={monthlyActual} />} />
            <KeyValueRow label="Planned envelopes" value={<Money amount={-envelopeBudgetAmount} />} />
          </KeyValueList>
        </Box>
      </Flex>
    </SectionCard>
  );
};

/** What each verdict of the plan check means for the balance shown above it. */
const PLAN_SENTENCE = {
  over: 'Planned expenses exceed planned income.',
  unassigned: 'Planned income that the plan has not given a job yet.',
  balanced: 'Every planned dollar is assigned.',
} as const;

/**
 * The plan: what the Income and Expense groups budget (with any edit not saved yet), taken off
 * in whole cents: as floats, a plan that came to nothing could be -1.1e-13, shown as -$0.00 in
 * red. The balance is planned income less everything the plan assigns.
 */
export const BudgetPlanCard: React.FC<{ income: number; expenses: number }> = ({ income, expenses }) => {
  const assignedCents = toCents(expenses);
  const balance = centsToAmount(toCents(income) - assignedCents);
  const check = planCheck(toCents(income), assignedCents);
  return (
    <SectionCard label="Plan balance" flush padded>
      <Flex direction="column" gap="10px">
        <Text as="p" className="figure-2" data-figure="plan-balance" data-plan-check={check.state}>
          <Money amount={balance} tone="negative" />
        </Text>
        <Text as="p" color="gray" className="note-text">{PLAN_SENTENCE[check.state]}</Text>
        <Box pt="10px" className="border-t border-[var(--hairline-soft)]">
          <KeyValueList density="compact">
            <KeyValueRow label="Income" value={<Money amount={income} />} />
            <KeyValueRow label="Expenses" value={<Money amount={-expenses} />} />
          </KeyValueList>
        </Box>
      </Flex>
    </SectionCard>
  );
};

/**
 * The period's envelopes against the envelope accounts, in whole cents: what the envelopes hold
 * (each one's calculated_remaining, rollover and starting amounts included) and each envelope
 * account's money through the period (`withEnvelopeBalances`: `through` names the period; never
 * its balance today). The accounts holding more than the envelopes is a surplus, less a
 * shortfall. An account whose money is unavailable (null) makes the comparison unavailable.
 * Nothing when there are neither envelopes nor envelope accounts.
 *
 * A closed month with a statement saved at its close (`saved`, its envelope reconciliation)
 * shows the accounts and the envelopes as they stood then, as its Close-out does: the accounts'
 * money moves with what closing doesn't lock (an unfiled transaction dated in the month, an
 * account no longer an envelope account).
 */
export const EnvelopeComparisonCard: React.FC<{
  items: BudgetPeriodItem[];
  accounts: Account[];
  through: string;
  saved?: CloseOutStatement['envelope'] | null;
}> = ({ items, accounts, through, saved = null }) => {
  const envelopeItems = items.filter((item) => item.type === 'Envelope');
  const envelopeAccounts: { uuid: string; name: string; calculated_balance: number | string | null | undefined }[] = saved
    ? saved.accounts.map((account) => ({ uuid: account.uuid, name: account.name, calculated_balance: centsToAmount(account.balance_cents) }))
    : accounts.filter((account) => account.is_envelope_account === true);
  // A saved statement's accounts carry no number: each is today's account's.
  const numberOf = new Map(accounts.map((account) => [account.uuid, account.account_number]));
  const itemCount = saved?.reconciliation ? saved.reconciliation.envelope_items_count : envelopeItems.length;
  if (itemCount === 0 && envelopeAccounts.length === 0) return null;

  const budgetCents = saved?.reconciliation
    ? saved.reconciliation.expected_cents
    : envelopeItems.reduce((sum, item) => sum + centsOf(item.calculated_remaining), 0);
  const accountCents = envelopeAccounts.reduce((sum, account) => sum + centsOf(account.calculated_balance), 0);
  const unavailable = envelopeAccounts.some((account) => account.calculated_balance == null);
  const differenceCents = accountCents - budgetCents;
  const verdict = differenceCents > 0 ? 'Surplus' : differenceCents < 0 ? 'Shortfall' : 'Balanced';

  return (
    <SectionCard label="Envelope account" description={`Account money through ${through}${saved ? ', at its close' : ''}`} flush padded>
      <KeyValueList density="compact">
        <KeyValueRow
          label={`Budgeted (${itemCount} ${itemCount === 1 ? 'item' : 'items'})`}
          value={<Money amount={centsToAmount(budgetCents)} />}
          {...(envelopeAccounts.length === 0 ? { rule: 'soft' as const } : {})}
        />
        {envelopeAccounts.map((account, at) => (
          <KeyValueRow
            key={account.uuid}
            label={withAccountNumber(account.name, numberOf.get(account.uuid))}
            value={account.calculated_balance == null ? 'Unavailable' : <Money amount={account.calculated_balance} />}
            {...(at === envelopeAccounts.length - 1 ? { rule: 'soft' as const } : {})}
          />
        ))}
        {unavailable ? (
          <KeyValueRow total label="Difference" value="Unavailable" />
        ) : (
          <KeyValueRow
            total
            label={verdict}
            tone={differenceCents > 0 ? 'green' : differenceCents < 0 ? 'red' : 'ink'}
            value={<Money amount={centsToAmount(Math.abs(differenceCents))} />}
          />
        )}
      </KeyValueList>
    </SectionCard>
  );
};
