import React from 'react';
import { Button, Flex, Text } from '@radix-ui/themes';
import type { BudgetItem } from '../../services/api';
import SectionCard from '../SectionCard';

/** The ledger's archived budget items, each with a way to its page and to restore it. */
const ArchivedBudgetItemsCard: React.FC<{
  items: BudgetItem[];
  onView: (item: BudgetItem) => void;
  onRestore: (item: BudgetItem) => void;
}> = ({ items, onView, onRestore }) => (
  <SectionCard
    label="Archived budget items"
    description="Hidden from new periods and the budget-item pickers. Their history stays, and they still show in periods they had activity in."
  >
    {items.map((item) => (
      <Flex key={item.uuid} justify="between" align="center" gap="3" wrap="wrap" px="20px" py="10px" className="border-b border-[var(--hairline-soft)] last:border-b-0">
        <Text size="2" weight="medium">{item.name}</Text>
        <Flex gap="4" align="center">
          <Button size="2" variant="ghost" onClick={() => onView(item)}>View</Button>
          <Button size="2" variant="soft" color="gray" onClick={() => onRestore(item)}>Restore…</Button>
        </Flex>
      </Flex>
    ))}
  </SectionCard>
);

export default ArchivedBudgetItemsCard;
