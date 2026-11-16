import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Button, Link, Text } from '@radix-ui/themes';
import { simpleFinConnectionStatus } from '@nuggets/shared';
import { useAuth } from '../../contexts/AuthContext';
import { useOrgSimpleFinConnectionQuery } from '../../hooks/queries/organizations';
import type { Account } from '../../services/api';
import { BANK_CONNECTION_PATH } from '../AccountConnectionPill';
import Notice from '../Notice';
import { SMALL_TEXT } from '../templateStyles';

/** The bank accounts page, with `accountUuid` already chosen in its "Map to…" dialog. */
export const bankMappingPath = (accountUuid: string): string => `/import/simplefin-accounts?account=${encodeURIComponent(accountUuid)}`;

interface ConnectBankOfferProps {
  account: Pick<Account, 'uuid' | 'name' | 'import_account_id' | 'close_account'>;
  /** "Not now": the page stops showing the offer. */
  onDismiss: () => void;
}

/**
 * The step after creating an account: link it to a bank account, so its transactions import.
 *
 * Shown only to someone who can do it. Bank accounts come from the organization's SimpleFin
 * connection, which covers every ledger in it, so only its admins (and deployment admins) map
 * them; anyone else sees nothing, and nothing is asked of the server for them. For an admin it
 * reads the organization's stored connection (no call to the bank): with one that works, the
 * offer leads to the bank accounts page with this account chosen; with none, or one that
 * needs attention, a quieter line leads to the connection's page. While that loads, or if it
 * fails, nothing shows.
 */
const ConnectBankOffer: React.FC<ConnectBankOfferProps> = ({ account, onDismiss }) => {
  const { orgRole, isDeploymentAdmin, activeOrganization } = useAuth();
  const mayConnect = orgRole === 'admin' || isDeploymentAdmin;
  // An account a bank account feeds already has nothing to offer, and a closed one can't be mapped.
  const linkable = !account.import_account_id && !account.close_account;
  const connectionQuery = useOrgSimpleFinConnectionQuery(activeOrganization?.uuid, {
    enabled: mayConnect && linkable && !!activeOrganization?.uuid,
    meta: { suppressErrorToast: true },
  });
  if (!mayConnect || !linkable || !connectionQuery.isSuccess) return null;
  const connection = connectionQuery.data;

  if (connection?.status === simpleFinConnectionStatus.enum.active) {
    return (
      <Notice
        title="Connect this account to your bank"
        actions={
          <>
            <Button size="2" asChild>
              <RouterLink to={bankMappingPath(account.uuid)}>Choose its bank account</RouterLink>
            </Button>
            <Button size="2" variant="soft" color="gray" onClick={onDismiss}>
              Not now
            </Button>
          </>
        }
      >
        {account.name} is created. Map it to the bank account that feeds it, and its transactions and the
        bank’s balance are imported from the next sync.
      </Notice>
    );
  }

  return (
    <Text as="p" color="gray" className={SMALL_TEXT}>
      {connection ? 'The bank connection needs attention before this account can import from a bank. ' : 'To import this account’s transactions from a bank, '}
      <Link asChild underline="always">
        <RouterLink to={BANK_CONNECTION_PATH}>{connection ? 'Check the bank connection' : 'set up a bank connection'}</RouterLink>
      </Link>
      .
    </Text>
  );
};

export default ConnectBankOffer;
