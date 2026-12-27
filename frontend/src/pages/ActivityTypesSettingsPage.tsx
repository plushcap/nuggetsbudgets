import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { DropdownMenu, Flex, IconButton, Table, Text } from '@radix-ui/themes';
import { MoreHorizontal } from 'lucide-react';
import toast from 'react-hot-toast';
import { ACTIVITY_GROUPS, ACTIVITY_GROUP_LABELS, ACTIVITY_KIND_INFO, CHOOSABLE_ACTIVITY_KINDS, counted, type ActivityKind, type ActivityTypes } from '@nuggets/shared';
import { useActivityTypesQuery, useDeleteActivityTypeMutation, useRenameActivityKindMutation } from '../hooks/queries';
import { useConfirmation } from '../hooks/useConfirmation';
import { apiErrorMessage } from '../utils/errors';
import { logger } from '../utils/logger';
import PageContainer, { PageStack } from '../components/PageContainer';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import Notice from '../components/Notice';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import ConfirmationDialog from '../components/ConfirmationDialog';
import ActivityTypeDialog, { type ActivityTypeTarget } from '../components/investments/ActivityTypeDialog';

type Kind = ActivityTypes['kinds'][number];
type OwnType = Kind['types'][number];

/**
 * Settings → Activity types: what the transactions of investment accounts are called. The built-in
 * types can be renamed, and the ledger adds its own, each under a built-in one it counts as.
 */
const ActivityTypesSettingsPage: React.FC = () => {
  const query = useActivityTypesQuery();
  const renameKind = useRenameActivityKindMutation();
  const remove = useDeleteActivityTypeMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const [target, setTarget] = useState<ActivityTypeTarget | null>(null);

  const resetName = async (kind: ActivityKind) => {
    try {
      await renameKind.mutateAsync({ kind, name: null });
      toast.success(`Back to ${ACTIVITY_KIND_INFO[kind].label}`);
    } catch (error) {
      logger.error({ err: error, kind }, 'Failed to reset the activity type’s name');
      toast.error(apiErrorMessage(error, 'Failed to change the name'));
    }
  };
  const requestDelete = async (kind: Kind, type: OwnType) => {
    const confirmed = await confirmAsync({
      title: `Delete ${type.name}?`,
      message: type.transactions > 0 ? `${counted(type.transactions, 'transaction', 'transactions')} set to it by hand will be ${kind.name} instead. Their amounts don’t change.` : 'No transaction is set to it by hand.',
      confirmText: 'Delete',
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      await remove.mutateAsync(type.uuid);
      toast.success(`${type.name} deleted`);
    } catch (error) {
      logger.error({ err: error, uuid: type.uuid }, 'Failed to delete the activity type');
      toast.error(apiErrorMessage(error, 'Failed to delete the type'));
    }
  };

  if (query.isError && !query.data) {
    return (
      <PageContainer>
        <LoadError title="Couldn’t load the activity types" message="The server didn’t answer, or failed to. Try again in a moment." error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <SettingsPageHeader eyebrow="Settings · This ledger" title="Activity types" subtitle="What a transaction in an investment account is: a contribution, a dividend, a fee. Rename the types, or add your own under them." />
      <PageStack>
        <Notice title="How types are given">
          Nuggets works most of them out from the bank’s wording. To correct one, open the transaction and choose another. <Link to="/help#activity-types">Help</Link> says what each type means.
        </Notice>
        {query.isLoading || !query.data ? (
          <PageLoader label="Loading activity types" />
        ) : (
          ACTIVITY_GROUPS.map((group) => (
            <TableCard key={group} title={ACTIVITY_GROUP_LABELS[group]} minWidth="0">
              <Table.Header>
                <Table.Row>
                  <Table.ColumnHeaderCell>Type</Table.ColumnHeaderCell>
                  <MoneyHeaderCell className="max-sm:hidden">Set by hand</MoneyHeaderCell>
                  <ActionsHeaderCell />
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {query.data.kinds
                  .filter((kind) => kind.group === group)
                  .flatMap((kind) => [
                    <TableRow key={kind.kind} align="center">
                      <Table.RowHeaderCell>
                        <Flex direction="column">
                          <Text weight="medium">{kind.name}</Text>
                          <Text color="gray" weight="regular" className="note-text">
                            {kind.renamed && `Nuggets calls it ${ACTIVITY_KIND_INFO[kind.kind].label}. `}
                            {ACTIVITY_KIND_INFO[kind.kind].help}
                          </Text>
                        </Flex>
                      </Table.RowHeaderCell>
                      <Table.Cell className="max-sm:hidden" />
                      <ActionsCell>
                        <DropdownMenu.Root>
                          <DropdownMenu.Trigger>
                            <IconButton variant="ghost" color="gray" aria-label={`More for ${kind.name}`}>
                              <MoreHorizontal size={16} />
                            </IconButton>
                          </DropdownMenu.Trigger>
                          <DropdownMenu.Content align="end">
                            <DropdownMenu.Item onSelect={() => setTarget({ action: 'rename-kind', kind: kind.kind, kindName: kind.name })}>Rename…</DropdownMenu.Item>
                            {kind.renamed && <DropdownMenu.Item onSelect={() => void resetName(kind.kind)}>Use Nuggets’ name</DropdownMenu.Item>}
                            {CHOOSABLE_ACTIVITY_KINDS.includes(kind.kind) && <DropdownMenu.Item onSelect={() => setTarget({ action: 'add', kind: kind.kind, kindName: kind.name })}>Add a type under it…</DropdownMenu.Item>}
                          </DropdownMenu.Content>
                        </DropdownMenu.Root>
                      </ActionsCell>
                    </TableRow>,
                    ...kind.types.map((type) => (
                      <TableRow key={type.uuid} align="center">
                        <Table.RowHeaderCell>
                          <Flex direction="column" pl="5">
                            <Text weight="medium">{type.name}</Text>
                            <Text color="gray" weight="regular" className="note-text">
                              Yours, counts as {kind.name}
                            </Text>
                          </Flex>
                        </Table.RowHeaderCell>
                        <Table.Cell justify="end" className="max-sm:hidden tabular-nums">
                          {type.transactions}
                        </Table.Cell>
                        <ActionsCell>
                          <DropdownMenu.Root>
                            <DropdownMenu.Trigger>
                              <IconButton variant="ghost" color="gray" aria-label={`More for ${type.name}`}>
                                <MoreHorizontal size={16} />
                              </IconButton>
                            </DropdownMenu.Trigger>
                            <DropdownMenu.Content align="end">
                              <DropdownMenu.Item onSelect={() => setTarget({ action: 'rename', kind: kind.kind, kindName: kind.name, uuid: type.uuid, name: type.name })}>Rename…</DropdownMenu.Item>
                              <DropdownMenu.Separator />
                              <DropdownMenu.Item color="red" onSelect={() => void requestDelete(kind, type)}>
                                Delete…
                              </DropdownMenu.Item>
                            </DropdownMenu.Content>
                          </DropdownMenu.Root>
                        </ActionsCell>
                      </TableRow>
                    )),
                  ])}
              </Table.Body>
            </TableCard>
          ))
        )}
      </PageStack>
      <ActivityTypeDialog target={target} onClose={() => setTarget(null)} />
      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default ActivityTypesSettingsPage;
