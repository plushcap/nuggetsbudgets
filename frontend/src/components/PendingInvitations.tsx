import React, { useState } from 'react';
import { toast } from 'react-hot-toast';
import { Badge, DropdownMenu, Flex, IconButton, Table, Text } from '@radix-ui/themes';
import { MoreHorizontal } from 'lucide-react';
import type { InvitationDto } from '@nuggets/shared';
import { useOrgInvitationsQuery, useRevokeOrgInvitationMutation } from '../hooks/queries/organizations';
import { useConfirmation } from '../hooks/useConfirmation';
import { formatInstantDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import ConfirmationDialog from './ConfirmationDialog';
import EmptyState from './EmptyState';
import PageLoader from './PageLoader';
import StatusDot from './StatusDot';
import TableCard, { ActionsCell, ActionsHeaderCell, TableRow } from './TableCard';
import { SMALL_TEXT, cx } from './templateStyles';
import { errorMessage } from '../utils/errors';

/** The local day of an instant: "Nov 14", with the year when it isn't this one. */
const formatDate = (iso: string, thisYear: number) =>
  formatInstantDate(iso, undefined, {
    month: 'short',
    day: 'numeric',
    ...(new Date(iso).getFullYear() === thisYear ? {} : { year: 'numeric' as const }),
  });

const inviterName = (i: InvitationDto) =>
  i.invitedBy ? [i.invitedBy.firstName, i.invitedBy.lastName].filter(Boolean).join(' ') : null;

/**
 * An organization's invitations that haven't been accepted or revoked: who was invited, when,
 * and until when the link works, with a way to withdraw each. Expired ones stay listed until
 * revoked or replaced by inviting the address again.
 */
const PendingInvitations: React.FC<{ orgUuid: string }> = ({ orgUuid }) => {
  const { data: invitations = EMPTY_LIST as InvitationDto[], isLoading } = useOrgInvitationsQuery(orgUuid);
  const revoke = useRevokeOrgInvitationMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  // The year the page opened in: dates in it are written without it.
  const [thisYear] = useState(() => new Date().getFullYear());

  const handleRevoke = async (invitation: InvitationDto) => {
    const confirmed = await confirmAsync({
      title: 'Withdraw invitation',
      message: `The link sent to ${invitation.email} will stop working.`,
      variant: 'danger',
      confirmText: 'Withdraw',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    try {
      await revoke.mutateAsync({ uuid: orgUuid, invitationUuid: invitation.uuid });
      toast.success('Invitation withdrawn');
    } catch (err) {
      toast.error(errorMessage(err, 'Couldn’t withdraw the invitation'));
    }
  };

  const empty = isLoading ? (
    <PageLoader label="Loading invitations…" minHeight="6rem" />
  ) : invitations.length === 0 ? (
    <EmptyState
      bare
      compact
      level="none"
      title="No open invitations"
      description="People join only by accepting an invitation. One you send is listed here until it is accepted or withdrawn."
    />
  ) : undefined;

  return (
    <>
      <TableCard title="Open invitations" minWidth="0" empty={empty}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell className="sm:w-[45%]">Email</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell className="max-sm:hidden">Sent</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
            <ActionsHeaderCell />
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {invitations.map((invitation) => {
            const by = inviterName(invitation);
            const expired = invitation.status === 'expired';
            return (
              <TableRow key={invitation.uuid} align="center">
                <Table.RowHeaderCell>
                  <Flex direction="column" minWidth="0">
                    <Flex align="center" gap="2" wrap="wrap">
                      <Text size="2" weight="medium" className="[overflow-wrap:anywhere]">
                        {invitation.email}
                      </Text>
                      {invitation.isAdmin && <Badge color="gray">Admin</Badge>}
                    </Flex>
                    {by && (
                      <Text color="gray" weight="regular" className={SMALL_TEXT}>
                        Invited by {by}
                      </Text>
                    )}
                    <Text color="gray" weight="regular" className={cx(SMALL_TEXT, 'sm:hidden')}>
                      Sent {formatDate(invitation.createdAt, thisYear)}
                    </Text>
                  </Flex>
                </Table.RowHeaderCell>
                <Table.Cell className="max-sm:hidden whitespace-nowrap">{formatDate(invitation.createdAt, thisYear)}</Table.Cell>
                <Table.Cell>
                  <Flex direction="column">
                    <StatusDot tone={expired ? 'red' : 'amber'}>{expired ? 'Expired' : 'Invited'}</StatusDot>
                    <Text color="gray" className={cx(SMALL_TEXT, 'whitespace-nowrap')}>
                      {expired ? `Expired ${formatDate(invitation.expiresAt, thisYear)}` : `Expires ${formatDate(invitation.expiresAt, thisYear)}`}
                    </Text>
                  </Flex>
                </Table.Cell>
                <ActionsCell>
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger>
                      <IconButton variant="ghost" color="gray" aria-label={`Actions for the invitation to ${invitation.email}`}>
                        <MoreHorizontal size={16} />
                      </IconButton>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content align="end">
                      <DropdownMenu.Item color="red" onSelect={() => void handleRevoke(invitation)}>
                        Withdraw invitation
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                </ActionsCell>
              </TableRow>
            );
          })}
        </Table.Body>
      </TableCard>
      <ConfirmationDialog {...dialogProps} />
    </>
  );
};

export default PendingInvitations;
