import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Flex, Link, Tooltip } from '@radix-ui/themes';
import { deriveAccountConnectionHealth, type AccountConnectionHealth, type AccountConnectionStatus } from '@nuggets/shared';
import type { Account } from '../services/api';
import { ABOVE_STRETCHED_LINK } from './StretchedLink';
import StatusDot, { type StatusTone } from './StatusDot';

/** Where a connection is mended: the Bank connection page, which tells a member that an organization admin reconnects it. */
export const BANK_CONNECTION_PATH = '/settings/import-settings';

export const CONNECTION_TONE: Record<AccountConnectionStatus, StatusTone> = {
  connected: 'green',
  delayed: 'amber',
  disconnected: 'red',
};

export const CONNECTION_LABEL: Record<AccountConnectionStatus, string> = {
  connected: 'Connected',
  delayed: 'Delayed',
  disconnected: 'Disconnected',
};

type ConnectionFields = Pick<Account, 'import_provider' | 'import_enabled' | 'import_balance_date' | 'import_last_error_code'>;

/**
 * An account's connection health, or null for one that isn't a sync-enabled SimpleFin import.
 * From cheaply persisted fields (the last sync's v2 error code and how fresh the bank's balance
 * is) through the shared `deriveAccountConnectionHealth`: no live SimpleFIN call.
 */
export function accountConnectionHealth(account: ConnectionFields): AccountConnectionHealth | null {
  if (account.import_provider !== 'simplefin' || !account.import_enabled) return null;
  return deriveAccountConnectionHealth({
    import_provider: account.import_provider,
    import_balance_date: account.import_balance_date ?? null,
    import_last_error_code: account.import_last_error_code ?? null,
  });
}

interface AccountConnectionPillProps {
  account: ConnectionFields;
}

/**
 * An account's connection status in its row: a dot and a word ("● Connected"). One that isn't
 * healthy explains itself under the pointer, and one that needs re-auth (`con.auth`) has a
 * "Reconnect" link to the Bank connection page under it.
 *
 * Renders nothing for accounts that aren't sync-enabled SimpleFin imports.
 */
const AccountConnectionPill: React.FC<AccountConnectionPillProps> = ({ account }) => {
  const health = accountConnectionHealth(account);
  if (!health) return null;

  const status = (
    <StatusDot tone={CONNECTION_TONE[health.status]} weight="regular">
      {CONNECTION_LABEL[health.status]}
    </StatusDot>
  );
  // A healthy row stays one link from edge to edge; a troubled one's status sits above the
  // row's link, so the pointer reaches its reason. Only as wide as its words: the rest of its
  // cell still follows the row's link.
  if (health.status === 'connected') return status;

  return (
    <Flex display="inline-flex" direction="column" align="start" gap="2px" className={ABOVE_STRETCHED_LINK}>
      <Tooltip content={health.reason}>
        <span>{status}</span>
      </Tooltip>
      {health.needsReconnect && (
        <Link asChild size="1" weight="medium" color="red" underline="always">
          <RouterLink to={BANK_CONNECTION_PATH}>Reconnect</RouterLink>
        </Link>
      )}
    </Flex>
  );
};

export default AccountConnectionPill;
