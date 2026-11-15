import React from 'react';
import { Button, DropdownMenu, Text } from '@radix-ui/themes';
import { ChevronDown } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import type { TenantSummary } from '@nuggets/shared';

/**
 * The active ledger, labelled "Ledger", at the top of the sidebar (and of the phone's "More"
 * sheet). With several ledgers it is a button that opens them, grouped by organization, each
 * group a set of radio items, so a screen reader hears which one is active ("checked"); the
 * button's name says it too. With one ledger there is nothing to switch to, and it only names
 * the ledger (`hideSingle` leaves it out: the phone's top bar already does).
 */
const TenantSwitcher: React.FC<{ hideSingle?: boolean }> = ({ hideSingle = false }) => {
  const { tenants, activeTenant, switchTenant } = useAuth();

  const label = <span className="shell-ledger-label">Ledger</span>;

  if (tenants.length <= 1) {
    if (hideSingle || !activeTenant) return null;
    return (
      <div className="shell-ledger">
        <span className="shell-ledger-text">
          {label}
          <span className="shell-ledger-name">{activeTenant.name}</span>
        </span>
      </div>
    );
  }

  // Preserve backend ordering (org name, then ledger name) while grouping.
  const groups: { uuid: string; name: string; items: TenantSummary[] }[] = [];
  for (const t of tenants) {
    let group = groups.find((g) => g.uuid === t.organizationUuid);
    if (!group) {
      group = { uuid: t.organizationUuid, name: t.organizationName, items: [] };
      groups.push(group);
    }
    group.items.push(t);
  }

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <Button
          type="button"
          variant="ghost"
          color="gray"
          highContrast
          className="shell-ledger"
          aria-label={activeTenant ? `Switch ledger (current: ${activeTenant.name})` : 'Switch ledger'}
        >
          <span className="shell-ledger-text">
            {label}
            <span className="shell-ledger-name">{activeTenant?.name ?? 'Select ledger'}</span>
          </span>
          <ChevronDown size={14} aria-hidden="true" className="shell-ledger-chevron" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" className="shell-ledger-menu">
        {groups.map((group, idx) => (
          <React.Fragment key={group.uuid}>
            {idx > 0 && <DropdownMenu.Separator />}
            <DropdownMenu.Label>{group.name}</DropdownMenu.Label>
            <DropdownMenu.RadioGroup
              aria-label={group.name}
              value={activeTenant?.uuid ?? ''}
              onValueChange={(uuid) => {
                if (uuid !== activeTenant?.uuid) void switchTenant(uuid);
              }}
            >
              {group.items.map((t) => (
                <DropdownMenu.RadioItem key={t.uuid} value={t.uuid}>
                  <Text truncate>{t.name}</Text>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          </React.Fragment>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
};

export default TenantSwitcher;
