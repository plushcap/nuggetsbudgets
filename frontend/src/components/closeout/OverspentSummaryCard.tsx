import React, { useId } from 'react';
import { Button, Flex, Text } from '@radix-ui/themes';
import type { BudgetPeriodItem } from '../../services/api';
import { centsOf, centsToAmount } from '../../utils/currency';
import SectionCard from '../SectionCard';
import { Money } from '../LedgerMoneyFormat';

interface OverspentSummaryCardProps {
  /** What is counted ("Overspent monthly expenses"). */
  label: string;
  /** The period's items of that kind that are over their budget. */
  items: readonly BudgetPeriodItem[];
  /** Open the list of them. */
  onReview: () => void;
}

/**
 * How many of the period's items of one kind are overspent, and by how much between them
 * (added in whole cents). With any, the card has the red rule along its top and a button that
 * opens their list; with none it says so.
 */
const OverspentSummaryCard: React.FC<OverspentSummaryCardProps> = ({ label, items, onReview }) => {
  const labelId = useId();
  const countId = useId();
  const count = items.length;
  const total = centsToAmount(items.reduce((sum, item) => sum + centsOf(item.calculated_remaining), 0));
  return (
    <SectionCard label={<span id={labelId}>{label}</span>} flush padded {...(count > 0 ? { accent: 'red' as const } : {})}>
      <Flex direction="column" align="start" gap="6px">
        <Flex align="baseline" gap="10px" wrap="wrap">
          <Text id={countId} className="figure-1">
            {count}
          </Text>
          {count > 0 ? (
            <Text size="2" weight="medium" color="red">
              <Money amount={total} />
            </Text>
          ) : (
            <Text color="gray" className="note-text">
              All on track
            </Text>
          )}
        </Flex>
        {count > 0 && (
          <Button variant="ghost" size="2" onClick={onReview} aria-describedby={`${labelId} ${countId}`}>
            <Text weight="medium" className="note-text">
              Review items <span aria-hidden="true">→</span>
            </Text>
          </Button>
        )}
      </Flex>
    </SectionCard>
  );
};

export default OverspentSummaryCard;
