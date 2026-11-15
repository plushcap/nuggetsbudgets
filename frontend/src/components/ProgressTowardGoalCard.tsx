import React from 'react';
import { Flex, Text } from '@radix-ui/themes';
import SectionCard from './SectionCard';
import KeyValueList, { KeyValueRow } from './KeyValueList';
import ProgressBar from './ProgressBar';
import { Money } from './LedgerMoneyFormat';
import type { TextTone } from './displayTones';

interface ProgressTowardGoalCardProps {
  targetAmount: number;
  /** What the envelope holds now. */
  currentSavings: number;
  /** The current period's budget, and what the item's transactions come to there (pre-signed). */
  monthlyBudget?: number | undefined;
  monthlySpent?: number | undefined;
  /** What it spent in the current period, as a positive amount; left out when it spent nothing. */
  previouslySpent?: number | undefined;
  /** What was moved in (positive) or out (negative) in the current period. */
  transfers?: number | undefined;
  /** What it should hold by its next payment at this month's pace, and whether that covers the target. */
  expectedTotal?: {
    amount: number;
    date: string;
    status: 'success' | 'warning' | 'danger';
  } | null;
}

const PACE_TONE: Record<'success' | 'warning' | 'danger', TextTone> = { success: 'green', warning: 'amber', danger: 'red' };

/**
 * An envelope's progress toward its target, beside its edit form: what it has saved, the
 * target, the share reached and a bar of it, then the current period's figures behind it.
 * Every figure is the server's (the budget event log), passed in by the page.
 */
const ProgressTowardGoalCard: React.FC<ProgressTowardGoalCardProps> = ({
  targetAmount,
  currentSavings,
  monthlyBudget,
  monthlySpent,
  previouslySpent = 0,
  transfers = 0,
  expectedTotal = null,
}) => {
  const saved = Math.max(0, currentSavings);
  const share = targetAmount > 0 ? Math.min(100, Math.max(0, (saved / targetAmount) * 100)) : 0;
  const toGo = Math.max(0, targetAmount - saved);
  // The period's own spending: what it spent, else its transactions' total when that isn't spending.
  const spent = previouslySpent > 0 ? -previouslySpent : monthlySpent !== undefined && monthlySpent !== 0 ? monthlySpent : null;

  return (
    <SectionCard label="Progress toward target" padded>
      <Flex direction="column" gap="3">
        <KeyValueList>
          <KeyValueRow label="Saved" value={<Money amount={saved} />} />
          <KeyValueRow label="Target" value={<Money amount={targetAmount} />} />
          {expectedTotal && (
            <KeyValueRow
              label={`Expected by ${expectedTotal.date}`}
              value={<Money amount={expectedTotal.amount} />}
              tone={PACE_TONE[expectedTotal.status]}
            />
          )}
          <KeyValueRow total label="Progress" value={`${share.toFixed(1)}%`} />
        </KeyValueList>

        <ProgressBar size="3" tone="gold" value={saved} max={targetAmount} over={false} label="Progress toward target" />
        <Text as="p" color="gray" className="note-text">
          {toGo > 0 ? <><Money amount={toGo} /> to go</> : 'Target reached'}
        </Text>

        {(monthlyBudget !== undefined || spent !== null || transfers !== 0) && (
          <KeyValueList density="compact">
            {monthlyBudget !== undefined && <KeyValueRow label="Budgeted this period" value={<Money amount={monthlyBudget} />} />}
            {spent !== null && <KeyValueRow label="Spent this period" value={<Money amount={spent} tone="negative" />} />}
            {transfers !== 0 && <KeyValueRow label="Transfers this period" value={<Money amount={transfers} tone="signed" plusSign />} />}
          </KeyValueList>
        )}
      </Flex>
    </SectionCard>
  );
};

export default ProgressTowardGoalCard;
