import React from 'react';
import { DropdownMenu, IconButton } from '@radix-ui/themes';
import { Activity, Archive, ArrowRightLeft, Eye, MoreHorizontal, Pencil } from 'lucide-react';

export interface BudgetItemRowMenuProps {
  onView: () => void;
  onEdit: () => void;
  /** Archive, merge or delete it. Left out for a row that can't (a closed month's, which is read-only). */
  onRetire?: (() => void) | undefined;
  /** Move budget to or from it: in the menu where the row has no button for it (the phone list). */
  onTransfer?: (() => void) | undefined;
  /** Show its budget changes and transactions: likewise. */
  onActivity?: (() => void) | undefined;
}

/**
 * A budget row's "⋯" menu, in the wide list and the phone's. It stops the click from reaching
 * the row, so opening it never follows the row's link.
 */
const BudgetItemRowMenu: React.FC<BudgetItemRowMenuProps> = ({ onView, onEdit, onRetire, onTransfer, onActivity }) => (
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      <IconButton
        variant="ghost"
        color="gray"
        size="2"
        aria-label="Budget item actions"
        title="Actions"
        onClick={(e) => e.stopPropagation()}
      >
        <MoreHorizontal size={16} />
      </IconButton>
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      {onTransfer && (
        <DropdownMenu.Item onSelect={onTransfer}>
          <ArrowRightLeft size={15} /> Move money
        </DropdownMenu.Item>
      )}
      {onActivity && (
        <DropdownMenu.Item onSelect={onActivity}>
          <Activity size={15} /> Activity
        </DropdownMenu.Item>
      )}
      {(onTransfer || onActivity) && <DropdownMenu.Separator />}
      <DropdownMenu.Item onSelect={onView}>
        <Eye size={15} /> View
      </DropdownMenu.Item>
      <DropdownMenu.Item onSelect={onEdit}>
        <Pencil size={15} /> Edit
      </DropdownMenu.Item>
      {onRetire && (
        <>
          <DropdownMenu.Separator />
          <DropdownMenu.Item onSelect={onRetire}>
            <Archive size={15} /> Archive or delete…
          </DropdownMenu.Item>
        </>
      )}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
);

export default BudgetItemRowMenu;
