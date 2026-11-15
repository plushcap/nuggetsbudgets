import React from 'react';
import { Button, Dialog, Flex } from '@radix-ui/themes';
import type { BudgetItem } from '../../services/api';
import FormActions from '../FormActions';
import { FormField } from '../FormSection';
import Notice from '../Notice';
import RadixBudgetItemSelector from '../RadixBudgetItemSelector';

interface AssignBudgetItemDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  merchantName: string;
  /** How many transactions the merchant has; unknown until the first page of them loads. */
  transactionCount: number | undefined;
  budgetItems: BudgetItem[];
  value: number | null;
  onChange: (budgetItemId: number | null) => void;
  onConfirm: () => void;
  assigning: boolean;
}

/**
 * Asks before filing every one of a merchant's transactions under one budget item: which item,
 * and how many transactions it rewrites (each one's own budget item is replaced).
 */
const AssignBudgetItemDialog: React.FC<AssignBudgetItemDialogProps> = ({
  open,
  onOpenChange,
  merchantName,
  transactionCount,
  budgetItems,
  value,
  onChange,
  onConfirm,
  assigning,
}) => {
  const counted =
    transactionCount === undefined
      ? 'all transactions'
      : `${transactionCount.toLocaleString()} ${transactionCount === 1 ? 'transaction' : 'transactions'}`;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content maxWidth="500px">
        <Dialog.Title>Assign a budget item to all transactions</Dialog.Title>
        <Dialog.Description size="2" color="gray" mb="4">
          File {transactionCount === undefined || transactionCount === 1 ? counted : `all ${counted}`} for {merchantName} under one budget item.
        </Dialog.Description>

        <Flex direction="column" gap="4">
          <FormField label="Budget item" htmlFor="merchant-assign-budget-item-picker" labelId="merchant-assign-budget-item">
            <RadixBudgetItemSelector
              id="merchant-assign-budget-item-picker"
              aria-labelledby="merchant-assign-budget-item"
              value={value}
              onChange={onChange}
              budgetItems={budgetItems}
              placeholder="Select a budget item..."
            />
          </FormField>

          <Notice tone="warn" title={`This updates ${counted}`}>
            Each one is assigned to the budget item you choose. The budget items they have now are overwritten.
          </Notice>

          <FormActions>
            <Dialog.Close>
              <Button size="3" variant="soft" color="gray">
                Cancel
              </Button>
            </Dialog.Close>
            <Button size="3" onClick={onConfirm} disabled={assigning || value === null} loading={assigning}>
              Assign to all
            </Button>
          </FormActions>
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default AssignBudgetItemDialog;
