import React, { useId, useState } from 'react';
import { Flex, Heading, Popover, Text } from '@radix-ui/themes';
import type { BudgetPeriodItem } from '../../services/api';
import BudgetTransferForm, { useBudgetTransferSurface } from './BudgetTransferForm';

interface BudgetTransferPopoverProps {
  /** The row's item: money moves out of it, or into it when it is overspent. */
  item: BudgetPeriodItem;
  /** The period's items, which the form's pickers offer. */
  budgetPeriodItems: BudgetPeriodItem[];
  /** The period's uuid, which the transfer route is named by. */
  periodUuid: string;
  /** After a move is saved: refresh the list's figures. */
  onSuccess: () => void;
  /** The row's move-money button, which opens the popover and anchors it. */
  children: React.ReactElement;
}

/**
 * A wide budget row's move money: the form in a small popover under the row's ⇄ button, so the
 * list (the figures the move is decided from) stays in view around it. It is the dialog's
 * form (BudgetTransferForm) with smaller controls. Never wider than the screen less the
 * page's gutters; the phone's list, which has no button to anchor it to and an on-screen
 * keyboard over half the screen, keeps the dialog.
 */
const BudgetTransferPopover: React.FC<BudgetTransferPopoverProps> = ({ item, budgetPeriodItems, periodUuid, onSuccess, children }) => {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const target = { open, budgetPeriodItems, selectedItemId: item.id };
  const surface = useBudgetTransferSurface(target);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger>{children}</Popover.Trigger>
      <Popover.Content
        align="end"
        sideOffset={6}
        width="360px"
        maxWidth="calc(100vw - 32px)"
        aria-labelledby={titleId}
        aria-describedby={`${titleId}-description`}
        onOpenAutoFocus={surface.focusFirstEmptyField}
      >
        <Flex direction="column" gap="1" mb="3">
          <Heading as="h2" size="3" id={titleId}>{surface.title}</Heading>
          <Text as="p" size="2" color="gray" id={`${titleId}-description`}>{surface.description}</Text>
        </Flex>
        <BudgetTransferForm
          {...target}
          fieldId={surface.fieldId}
          periodUuid={periodUuid}
          onSuccess={onSuccess}
          onClose={() => setOpen(false)}
          compact
        />
      </Popover.Content>
    </Popover.Root>
  );
};

export default BudgetTransferPopover;
