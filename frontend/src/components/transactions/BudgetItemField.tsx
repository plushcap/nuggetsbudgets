import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Badge, Box, Flex, Link, Text } from '@radix-ui/themes';
import { Check, ExternalLink, Tag as TagIcon } from 'lucide-react';
import type { BudgetItem } from '../../services/api';
import RadixBudgetItemSelector from '../RadixBudgetItemSelector';
import { FieldCaption, FieldStatus, ReadOnlyValue, type FieldSaveStatus } from './TransactionFieldParts';

const CAPTION_ID = 'transaction-budget-item';
const LOCKED_ID = 'transaction-budget-item-locked';

interface BudgetItemFieldProps {
  editing: boolean;
  status: FieldSaveStatus;
  /** A split parent's budget items are its splits': it has none of its own. */
  isSplitParent: boolean;
  /** The budget item the form holds. */
  value: number | null;
  onChange: (budgetItemId: number | null) => void;
  budgetItems: BudgetItem[];
  /** The transaction's budget item, shown while it isn't edited. */
  budgetItemName: string | null;
  budgetItemUuid: string | null;
  /**
   * Why this transaction takes no budget item now (the other side of its savings move counts in
   * the budget): the picker is off, with this line under it.
   */
  lockedReason?: React.ReactNode;
}

/** The transaction's budget item, with a link to the item's rules. */
export const BudgetItemField: React.FC<BudgetItemFieldProps> = ({
  editing,
  status,
  isSplitParent,
  value,
  onChange,
  budgetItems,
  budgetItemName,
  budgetItemUuid,
  lockedReason,
}) => {
  // The chosen item's uuid, once the budget items have loaded: until then there is no link to
  // its rules (it was `/budget-items/undefined/rules`).
  const chosenUuid = value ? budgetItems.find((bi) => bi.id === value)?.uuid : undefined;
  return (
    <Box>
      <FieldCaption id={CAPTION_ID}>
        Budget item
        <FieldStatus {...status} />
        {isSplitParent && (
          <Badge color="gray" size="1" ml="2">
            On each split
          </Badge>
        )}
      </FieldCaption>
      {editing && !isSplitParent ? (
        <Box>
          <RadixBudgetItemSelector
            aria-labelledby={CAPTION_ID}
            value={value}
            onChange={onChange}
            budgetItems={budgetItems}
            placeholder={lockedReason ? 'No budget item' : 'Select a budget item...'}
            disabled={!!lockedReason}
            {...(lockedReason ? { 'aria-describedby': LOCKED_ID } : {})}
          />
          {lockedReason && (
            <Text as="p" id={LOCKED_ID} color="gray" mt="2" className="note-text">
              {lockedReason}
            </Text>
          )}
          {/* The chosen budget item, with a link to its rules */}
          {value ? (
            <Flex align="center" justify="between" mt="2">
              <Text size="1" color="green">
                <Flex as="span" align="center" gap="1">
                  <Check size={12} />
                  Budget item selected
                </Flex>
              </Text>
              {chosenUuid && (
                <Link href={`/budget-items/${chosenUuid}/rules`} target="_blank" rel="noopener noreferrer" size="1" weight="medium">
                  <Flex as="span" align="center" gap="1">
                    View rules
                    <ExternalLink size={12} />
                  </Flex>
                </Link>
              )}
            </Flex>
          ) : null}
        </Box>
      ) : (
        <ReadOnlyValue>
          {isSplitParent ? (
            <Text color="gray">Each split has its own budget item. Use Edit splits, on the Splits card, to change them.</Text>
          ) : budgetItemName ? (
            <Flex align="center" justify="between">
              <Flex align="center" gap="2">
                <TagIcon size={16} className="text-[var(--gray-11)]" />
                <Text weight="medium">{budgetItemName}</Text>
              </Flex>
              {budgetItemUuid && (
                <Link asChild size="2" weight="medium">
                  <RouterLink to={`/budget-items/${budgetItemUuid}/rules`} title="View automatic assignment rules for this budget item">
                    View rules
                  </RouterLink>
                </Link>
              )}
            </Flex>
          ) : (
            <Text color="gray">No budget item</Text>
          )}
        </ReadOnlyValue>
      )}
    </Box>
  );
};
