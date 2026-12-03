import React, { useState, useId } from 'react';
import { Box, Button, Flex, Grid, Link, Text, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import ConfirmationDialog from './ConfirmationDialog';
import SettingsSection from './SettingsSection';
import { FormField } from './FormSection';
import KeyValueList, { KeyValueRow } from './KeyValueList';
import StatusDot, { type StatusTone } from './StatusDot';
import { SMALL_TEXT } from './templateStyles';
import { useConfirmation } from '../hooks/useConfirmation';
import {
  useOrgSimpleFinConnectionQuery,
  useSaveOrgSimpleFinConnectionMutation,
  useDeleteOrgSimpleFinConnectionMutation,
} from '../hooks/queries/organizations';
import { formatInstantDate } from '../utils/dateUtils';
import type { SimpleFinConnectionStatus } from '@nuggets/shared';
import { errorMessage } from '../utils/errors';

/** The connection's status in a word, and its colour. */
const STATUS: Record<SimpleFinConnectionStatus, { word: string; tone: StatusTone }> = {
  active: { word: 'Active', tone: 'green' },
  error: { word: 'Error', tone: 'red' },
  disconnected: { word: 'Disconnected', tone: 'amber' },
};

/** The section's id, so the page can lead someone to it ("Go to Connection"). */
export const CONNECTION_SECTION_ID = 'simplefin-connection';

interface OrgSimpleFinConnectionCardProps {
  orgUuid: string;
  /** More buttons for the section's foot, before Disconnect: the page's "Test connection". */
  extraActions?: React.ReactNode;
}

/**
 * Org-admin management of the organization's single SimpleFin bank connection: the last
 * section of the Bank connection page. The paid connection is shared by accounts across all
 * the org's ledgers. The access credential never reaches the client — only status/metadata.
 *
 * A setup token connects it, and a new one replaces the stored credential (the accounts stay
 * mapped). With a connection to remove, the section is the page's danger zone.
 */
const OrgSimpleFinConnectionCard: React.FC<OrgSimpleFinConnectionCardProps> = ({ orgUuid, extraActions }) => {
  const fieldId = useId();
  const tokenId = `${fieldId}-setup-token`;
  const confirmation = useConfirmation();
  const { data: connection, isLoading } = useOrgSimpleFinConnectionQuery(orgUuid);
  const save = useSaveOrgSimpleFinConnectionMutation();
  const remove = useDeleteOrgSimpleFinConnectionMutation();

  const [setupToken, setSetupToken] = useState('');

  const handleConnect = async () => {
    const token = setupToken.trim();
    if (!token) {
      toast.error('Paste a SimpleFin setup token');
      return;
    }
    try {
      await save.mutateAsync({ uuid: orgUuid, input: { setupToken: token } });
      toast.success('SimpleFin connection saved');
      setSetupToken('');
    } catch (err) {
      toast.error(errorMessage(err, 'Could not save SimpleFin connection'));
    }
  };

  const handleDisconnect = async () => {
    const confirmed = await confirmation.confirmAsync({
      title: 'Disconnect SimpleFin',
      message:
        'This removes the organization’s SimpleFin connection and unlinks every account mapped to it across all ledgers. You can reconnect later with a new setup token.',
      confirmText: 'Disconnect',
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(orgUuid);
      toast.success('SimpleFin connection removed');
    } catch (err) {
      toast.error(errorMessage(err, 'Could not remove SimpleFin connection'));
    }
  };

  const connected = !!connection;
  const status = connection ? STATUS[connection.status] : null;

  return (
    <>
      <SettingsSection
        id={CONNECTION_SECTION_ID}
        title="Connection"
        danger={connected}
        description={
          connected
            ? 'Disconnecting stops all imports for this organization.'
            : 'One paid SimpleFin connection is shared by accounts across all of this organization’s ledgers.'
        }
        headerAction={status && <StatusDot tone={status.tone}>{status.word}</StatusDot>}
        actions={
          extraActions || connected ? (
            <>
              {extraActions}
              {connected && (
                <Button size="3" color="red" onClick={() => void handleDisconnect()} disabled={remove.isPending}>
                  Disconnect
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        {connected && (
          <Text as="p" color="gray" className={SMALL_TEXT}>
            One paid SimpleFin connection is shared by accounts across all of this organization&apos;s
            ledgers. Map each ledger&apos;s accounts to it on that ledger&apos;s Accounts tab.
          </Text>
        )}

        {isLoading ? (
          <Text as="p" color="gray" className={SMALL_TEXT}>Loading connection…</Text>
        ) : (
          <>
            {connection && (
              <KeyValueList>
                <KeyValueRow
                  label="Mapped accounts"
                  value={`${connection.mappedAccountCount} across the organization’s ledgers`}
                />
                <KeyValueRow
                  label="Last synced"
                  value={
                    connection.lastSyncedAt
                      ? formatInstantDate(connection.lastSyncedAt, undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
                      : 'Never'
                  }
                />
              </KeyValueList>
            )}

            <Flex direction="column" gap="2">
              <Grid columns={{ initial: '1', sm: '2' }} gapX="4" gapY="2" align="end">
                <FormField label="SimpleFin setup token" htmlFor={tokenId}>
                  <TextField.Root
                    id={tokenId}
                    size="3"
                    placeholder={connected ? 'Paste a new token to reconnect' : 'Paste the token from SimpleFin'}
                    value={setupToken}
                    onChange={(e) => setSetupToken(e.target.value)}
                  />
                </FormField>
                <Box>
                  <Button
                    size="3"
                    {...(connected ? { variant: 'soft' as const, color: 'gray' as const } : {})}
                    onClick={() => void handleConnect()}
                    disabled={save.isPending || !setupToken.trim()}
                    loading={save.isPending}
                  >
                    {connected ? 'Reconnect' : 'Connect'}
                  </Button>
                </Box>
              </Grid>
              <Text as="p" size="1" color="gray">
                Get a setup token from{' '}
                <Link href="https://bridge.simplefin.org" target="_blank" rel="noreferrer">
                  bridge.simplefin.org
                </Link>
                . It&apos;s exchanged on the server and stored encrypted: the token and access URL never leave the server.
                {connected && ' A new token replaces the stored credential; accounts keep their mapping.'}
              </Text>
            </Flex>
          </>
        )}
      </SettingsSection>
      <ConfirmationDialog {...confirmation.dialogProps} />
    </>
  );
};

export default OrgSimpleFinConnectionCard;
