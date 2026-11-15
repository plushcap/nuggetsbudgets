import React from 'react';
import { Dialog } from '@radix-ui/themes';
import type { BudgetPeriodItem } from '../services/api';
import BudgetTransferForm, { useBudgetTransferSurface } from './budget/BudgetTransferForm';

export { budgetTransferSchema } from './budget/BudgetTransferForm';

interface BudgetTransferModalProps {
  isOpen: boolean;
  onClose: () => void;
  budgetPeriodItems: BudgetPeriodItem[];
  selectedItemId?: number; // Pre-selected budget period item
  /** The period's uuid, which the transfer route is named by. */
  periodUuid: string;
  onSuccess: () => void; // Callback after successful transfer
}

/**
 * Budget Transfer Modal
 *
 * The move-money form (BudgetTransferForm) in a dialog: where there is no row to anchor a
 * popover to (the phone list's row menu, a budget item's own page). The wide Budget list's
 * rows hold the same form in a popover (BudgetTransferPopover).
 */
const BudgetTransferModal: React.FC<BudgetTransferModalProps> = ({
  isOpen,
  onClose,
  budgetPeriodItems,
  selectedItemId,
  periodUuid,
  onSuccess
}) => {
  const target = { open: isOpen, budgetPeriodItems: Array.isArray(budgetPeriodItems) ? budgetPeriodItems : [], selectedItemId };
  const surface = useBudgetTransferSurface(target);

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content maxWidth="500px" maxHeight="90vh" onOpenAutoFocus={surface.focusFirstEmptyField}>
        <Dialog.Title>{surface.title}</Dialog.Title>

        <Dialog.Description size="2" color="gray" mb="4">
          {surface.description}
        </Dialog.Description>

        <BudgetTransferForm {...target} fieldId={surface.fieldId} periodUuid={periodUuid} onSuccess={onSuccess} onClose={onClose} />
      </Dialog.Content>
    </Dialog.Root>
  );
};

export default BudgetTransferModal;
