import React from 'react';
import { Button, DropdownMenu } from '@radix-ui/themes';

interface MerchantAdminMenuProps {
  /** Opens the merge dialog, which asks for both merchants. */
  onMerge: () => void;
  onRemoveUnused: () => void;
  onExport: () => void;
  /** While an export runs: its item is disabled and says so. */
  exporting: boolean;
}

/**
 * The merchant list's rare, ledger-wide tools, behind one header button: merge two merchants,
 * remove the unused ones, export them all.
 */
const MerchantAdminMenu: React.FC<MerchantAdminMenuProps> = ({ onMerge, onRemoveUnused, onExport, exporting }) => (
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      <Button variant="soft" color="gray" size="3">
        Admin
        <DropdownMenu.TriggerIcon />
      </Button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      <DropdownMenu.Item onSelect={onMerge}>Merge two merchants…</DropdownMenu.Item>
      <DropdownMenu.Item onSelect={onRemoveUnused}>Remove unused merchants…</DropdownMenu.Item>
      <DropdownMenu.Separator />
      <DropdownMenu.Item onSelect={onExport} disabled={exporting}>
        {exporting ? 'Exporting…' : 'Export merchants (CSV)'}
      </DropdownMenu.Item>
    </DropdownMenu.Content>
  </DropdownMenu.Root>
);

export default MerchantAdminMenu;
