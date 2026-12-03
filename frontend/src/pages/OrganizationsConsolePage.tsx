import React, { useState } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { Button, Dialog, DropdownMenu, Flex, IconButton, Table, Text, TextField } from '@radix-ui/themes';
import { MoreHorizontal, PauseCircle, Pencil, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../contexts/AuthContext';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import FormActions from '../components/FormActions';
import FormSection, { FormField } from '../components/FormSection';
import StatusDot, { statusTone } from '../components/StatusDot';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import { rowClick } from '../components/StretchedLink';
import { SMALL_TEXT, cx } from '../components/templateStyles';
import { useConfirmation } from '../hooks/useConfirmation';
import ConfirmationDialog from '../components/ConfirmationDialog';
import {
  useAllOrganizationsQuery,
  useCreateOrganizationMutation,
  useUpdateOrganizationAdminMutation,
} from '../hooks/queries/organizations';
import type { OrganizationListItem, OrganizationStatus } from '@nuggets/shared';
import { EMPTY_LIST } from '../utils/emptyList';
import PageContainer, { PageStack } from '../components/PageContainer';
import { errorMessage } from '../utils/errors';

const EYEBROW = 'Settings · Deployment';
const TITLE = 'Organizations';
const SUBTITLE = 'Every organization on this deployment.';

/** A status as the page writes it: "suspended" is "Suspended". */
const statusWord = (status: OrganizationStatus): string => status.charAt(0).toUpperCase() + status.slice(1);

const orgPath = (org: Pick<OrganizationListItem, 'uuid'>) => `/settings/organizations/${org.uuid}`;

/**
 * Deployment-admin console: every organization in the deployment, with create
 * and suspend/restore/delete (soft) actions. Gated to deployment admins.
 */
const OrganizationsConsolePage: React.FC = () => {
  const { isDeploymentAdmin } = useAuth();
  const navigate = useNavigate();
  const {
    data: orgs = EMPTY_LIST as OrganizationListItem[],
    isLoading,
    error,
    refetch,
    isRefetching,
  } = useAllOrganizationsQuery({ enabled: isDeploymentAdmin });
  const createOrg = useCreateOrganizationMutation();
  const updateOrg = useUpdateOrganizationAdminMutation();
  const { confirmAsync, dialogProps } = useConfirmation();

  const [createOpen, setCreateOpen] = useState(false);
  const [orgName, setOrgName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');

  if (!isDeploymentAdmin) {
    return (
      <PageContainer>
        <SettingsPageHeader eyebrow={EYEBROW} title={TITLE} />
        <EmptyState title="Access denied" description="You need deployment admin privileges to manage organizations." />
      </PageContainer>
    );
  }

  if (isLoading) {
    return (
      <PageContainer>
        <SettingsPageHeader eyebrow={EYEBROW} title={TITLE} subtitle={SUBTITLE} />
        <PageLoader label="Loading organizations…" />
      </PageContainer>
    );
  }

  if (error) {
    return (
      <LoadError
        title="Organizations didn't load"
        message="The server couldn't be reached, or it failed. Nothing was changed."
        error={error}
        onRetry={() => void refetch()}
        retrying={isRefetching}
      />
    );
  }

  const handleCreate = async () => {
    const name = orgName.trim();
    if (!name) {
      toast.error('Enter an organization name');
      return;
    }
    try {
      await createOrg.mutateAsync({ name, adminEmail: adminEmail.trim() || undefined });
      toast.success('Organization created');
      setOrgName('');
      setAdminEmail('');
      setCreateOpen(false);
    } catch (err) {
      toast.error(errorMessage(err, 'Could not create organization'));
    }
  };

  const setStatus = async (org: OrganizationListItem, status: OrganizationStatus) => {
    try {
      await updateOrg.mutateAsync({ uuid: org.uuid, body: { status } });
      toast.success(
        status === 'active' ? 'Organization restored' : status === 'suspended' ? 'Organization suspended' : 'Organization deleted',
      );
    } catch (err) {
      toast.error(errorMessage(err, 'Could not update organization'));
    }
  };

  const confirmSuspend = async (org: OrganizationListItem) => {
    const ok = await confirmAsync({
      title: 'Suspend organization',
      message: `Suspend ${org.name}? Its ledgers become inaccessible to all members until restored.`,
      variant: 'warning',
      confirmText: 'Suspend',
      icon: <PauseCircle size={24} />,
    });
    if (ok) await setStatus(org, 'suspended');
  };

  const confirmDelete = async (org: OrganizationListItem) => {
    const ok = await confirmAsync({
      title: 'Delete organization',
      message: `Delete ${org.name}? It will be hidden and its ledgers become inaccessible.`,
      variant: 'danger',
      confirmText: 'Delete',
      icon: <Trash2 size={24} />,
      details: ['This is a soft delete (status = deleted)', 'Ledgers and their data are retained but hidden'],
    });
    if (ok) await setStatus(org, 'deleted');
  };

  const rowActions = (org: OrganizationListItem) => (
    <>
      <IconButton asChild variant="ghost" color="gray">
        <RouterLink to={orgPath(org)} aria-label={`Edit ${org.name}`}>
          <Pencil size={15} />
        </RouterLink>
      </IconButton>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          <IconButton variant="ghost" color="gray" aria-label={`Actions for ${org.name}`}>
            <MoreHorizontal size={16} />
          </IconButton>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          <DropdownMenu.Item onSelect={() => navigate(orgPath(org))}>Manage ledgers & members</DropdownMenu.Item>
          <DropdownMenu.Separator />
          {org.status === 'active' ? (
            <DropdownMenu.Item onSelect={() => void confirmSuspend(org)}>Suspend</DropdownMenu.Item>
          ) : (
            <DropdownMenu.Item onSelect={() => void setStatus(org, 'active')}>Restore</DropdownMenu.Item>
          )}
          <DropdownMenu.Separator />
          <DropdownMenu.Item color="red" onSelect={() => void confirmDelete(org)}>
            Delete
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </>
  );

  return (
    <PageContainer>
      <SettingsPageHeader
        eyebrow={EYEBROW}
        title={TITLE}
        subtitle={SUBTITLE}
        primaryAction={{ label: 'Create organization', onClick: () => setCreateOpen(true) }}
      />

      <PageStack>
        <TableCard
          label="Organizations"
          minWidth="0"
          empty={
            orgs.length === 0 ? (
              <EmptyState
                bare
                title="No organizations yet"
                description="An organization is a family: it holds their ledgers and the people who share them. Most households need only one."
                action={
                  <Button variant="soft" color="gray" onClick={() => setCreateOpen(true)}>
                    Create organization
                  </Button>
                }
              />
            ) : undefined
          }
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Organization</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">Ledgers</MoneyHeaderCell>
              <MoneyHeaderCell className="max-sm:hidden">Members</MoneyHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {orgs.map((org) => (
              <TableRow key={org.uuid} align="center" onClick={rowClick(() => navigate(orgPath(org)))}>
                <Table.RowHeaderCell>
                  <Flex direction="column" minWidth="0">
                    <RowLink to={orgPath(org)}>{org.name}</RowLink>
                    {/* On a phone the two counts are folded in here. */}
                    <Text color="gray" weight="regular" className={cx(SMALL_TEXT, 'sm:hidden')}>
                      {org.tenantCount} ledger{org.tenantCount === 1 ? '' : 's'} · {org.memberCount} member{org.memberCount === 1 ? '' : 's'}
                    </Text>
                  </Flex>
                </Table.RowHeaderCell>
                <Table.Cell>
                  <StatusDot tone={statusTone(org.status)}>{statusWord(org.status)}</StatusDot>
                </Table.Cell>
                <MoneyCell className="max-sm:hidden">{org.tenantCount}</MoneyCell>
                <MoneyCell className="max-sm:hidden">{org.memberCount}</MoneyCell>
                <ActionsCell>{rowActions(org)}</ActionsCell>
              </TableRow>
            ))}
          </Table.Body>
        </TableCard>
      </PageStack>

      <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
        <Dialog.Content maxWidth="440px">
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void handleCreate();
            }}
          >
            <Flex direction="column" gap="4">
              <Flex direction="column" gap="1">
                <Dialog.Title mb="0">Create organization</Dialog.Title>
                <Dialog.Description size="2" color="gray">
                  Optionally name an existing user as the first org admin; otherwise that's you.
                </Dialog.Description>
              </Flex>
              <FormSection columns={1}>
                <FormField label="Name" htmlFor="new-organization-name">
                  <TextField.Root
                    id="new-organization-name"
                    size="3"
                    placeholder="e.g. Smith Family"
                    value={orgName}
                    maxLength={100}
                    onChange={(e) => setOrgName(e.target.value)}
                  />
                </FormField>
                <FormField label="Admin email (optional)" htmlFor="new-organization-admin-email">
                  <TextField.Root
                    id="new-organization-admin-email"
                    size="3"
                    type="email"
                    placeholder="person@example.com"
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                  />
                </FormField>
              </FormSection>
              <FormActions>
                <Dialog.Close>
                  <Button size="3" type="button" variant="soft" color="gray">
                    Cancel
                  </Button>
                </Dialog.Close>
                <Button size="3" type="submit" loading={createOrg.isPending} disabled={!orgName.trim()}>
                  Create organization
                </Button>
              </FormActions>
            </Flex>
          </form>
        </Dialog.Content>
      </Dialog.Root>

      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default OrganizationsConsolePage;
