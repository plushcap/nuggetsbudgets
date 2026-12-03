import React, { useState } from 'react';
import { Link as RouterLink, useParams } from 'react-router-dom';
import { Badge, Button, Dialog, DropdownMenu, Flex, IconButton, Table, Text, TextField } from '@radix-ui/themes';
import { MoreHorizontal } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../contexts/AuthContext';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import DetailLayout from '../components/DetailLayout';
import SettingsSection from '../components/SettingsSection';
import FormSection, { FormField } from '../components/FormSection';
import FormActions from '../components/FormActions';
import StatusDot, { statusTone } from '../components/StatusDot';
import TableCard, { ActionsCell, ActionsHeaderCell, MoneyCell, MoneyHeaderCell, TableRow } from '../components/TableCard';
import MembershipManager from '../components/MembershipManager';
import InviteMemberDialog from '../components/InviteMemberDialog';
import ReauthDialog from '../components/ReauthDialog';
import PendingInvitations from '../components/PendingInvitations';
import {
  useOrganizationQuery,
  useOrgMembersQuery,
  useUpdateOrganizationMutation,
  useCreateOrgBudgetMutation,
  useAddOrgMemberMutation,
  useSetOrgMemberAdminMutation,
  useSetOrgMemberFlagsMutation,
  useRemoveOrgMemberMutation,
} from '../hooks/queries/organizations';
import type { MemberDto, OrgTenantSummary } from '@nuggets/shared';
import { useSeededState } from '../hooks/useSeededState';
import { useReauth } from '../hooks/useReauth';
import { EMPTY_LIST } from '../utils/emptyList';
import PageContainer from '../components/PageContainer';
import { errorMessage } from '../utils/errors';

const EYEBROW = 'Settings · Organization';

/** A status as the page writes it: "active" is "Active". */
const statusWord = (status: string): string => status.charAt(0).toUpperCase() + status.slice(1);

/** "A", "A and B", "A, B and C": the ledgers a removal names. */
const listNames = (names: string[]): string =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`;

/**
 * Manage one organization: rename, its ledgers (+ create), and members. Targets the
 * org from the /settings/organizations/:uuid route (deployment-console drill-in) or,
 * with no param, the active ledger's organization. Gated to that org's admins /
 * deployment admins. People join by invitation; only a deployment admin can
 * add an existing user directly.
 */
const OrganizationSettingsPage: React.FC = () => {
  const { user, activeOrganization, activeTenant, tenants, switchTenant, orgRole, isDeploymentAdmin, organizations } = useAuth();
  // A specific org when opened via the console (/settings/organizations/:uuid),
  // else the active ledger's organization.
  const { uuid: routeUuid } = useParams();
  const orgUuid = routeUuid ?? activeOrganization?.uuid;
  // Deployment admins may manage any org; an org admin the active ledger's, or one the
  // address names that they administer (the membership summary has their role in each),
  // as the server allows. The backend re-authorizes every request regardless.
  const canManage =
    isDeploymentAdmin ||
    (!!orgUuid && orgUuid === activeOrganization?.uuid && orgRole === 'admin') ||
    (!!routeUuid && organizations.some((org) => org.uuid === routeUuid && org.role === 'admin'));

  const { data: org, isLoading, error, refetch, isRefetching } = useOrganizationQuery(canManage ? orgUuid : undefined);
  const { data: members = EMPTY_LIST as MemberDto[], isLoading: membersLoading } = useOrgMembersQuery(canManage ? orgUuid : undefined);

  const updateOrg = useUpdateOrganizationMutation();
  const createBudget = useCreateOrgBudgetMutation();
  const addMember = useAddOrgMemberMutation();
  const { withReauth, dialogProps: reauthDialogProps } = useReauth();
  const setAdmin = useSetOrgMemberAdminMutation();
  const setFlags = useSetOrgMemberFlagsMutation();
  const removeMember = useRemoveOrgMemberMutation();

  // The name field, set to the organization's name each time that loads or changes.
  const [name, setName] = useSeededState<string>((current) => org?.name || current || '', [org?.name]);

  const [createOpen, setCreateOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [budgetName, setBudgetName] = useState('');

  // Opened from the Organizations console, which only a deployment admin may open: back goes
  // there. An organization admin who followed the address has the settings menu to go back to.
  const backPath = routeUuid && isDeploymentAdmin ? '/settings/organizations' : '/settings';

  if (!canManage) {
    return (
      <PageContainer>
        <SettingsPageHeader eyebrow={EYEBROW} title="Organization" backPath={backPath} />
        <EmptyState title="Access denied" description="You need organization admin privileges to manage the organization." />
      </PageContainer>
    );
  }

  if (!orgUuid) {
    return (
      <PageContainer>
        <SettingsPageHeader eyebrow={EYEBROW} title="Organization" backPath={backPath} />
        <EmptyState title="No organization selected" description="Choose a ledger from the switcher to manage its organization." />
      </PageContainer>
    );
  }

  if (isLoading) {
    return (
      <PageContainer>
        <SettingsPageHeader eyebrow={EYEBROW} title="Organization" backPath={backPath} />
        <PageLoader label="Loading organization…" />
      </PageContainer>
    );
  }

  if (error && !org) {
    return (
      <LoadError
        title="The organization didn't load"
        message="The server couldn't be reached, or it failed. Nothing was changed."
        error={error}
        onRetry={() => void refetch()}
        retrying={isRefetching}
      />
    );
  }

  const handleRename = async () => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === org?.name) return;
    try {
      await updateOrg.mutateAsync({ uuid: orgUuid, body: { name: trimmed } });
      toast.success('Organization renamed');
    } catch (err) {
      toast.error(errorMessage(err, 'Could not rename organization'));
    }
  };

  const handleCreateBudget = async () => {
    const trimmed = budgetName.trim();
    if (!trimmed) {
      toast.error('Enter a ledger name');
      return;
    }
    try {
      await createBudget.mutateAsync({ uuid: orgUuid, name: trimmed });
      toast.success('Ledger created');
      setBudgetName('');
      setCreateOpen(false);
    } catch (err) {
      toast.error(errorMessage(err, 'Could not create ledger'));
    }
  };

  const ledgers = org?.tenants ?? (EMPTY_LIST as OrgTenantSummary[]);
  // The ledgers this person can open, which the switcher lists too: only those can be switched to.
  const mine = new Set(tenants.map((tenant) => tenant.uuid));
  const ledgerNames = ledgers.map((ledger) => ledger.name);

  return (
    <PageContainer>
      <SettingsPageHeader
        eyebrow={EYEBROW}
        title={org ? `${org.name} organization` : 'Organization'}
        subtitle="Ledgers in this organization and the people who belong to it."
        backPath={backPath}
        primaryAction={{ label: 'Invite member', onClick: () => setInviteOpen(true) }}
      />

      <DetailLayout
        side={
          <>
            <SettingsSection
              title="Organization name"
              headerAction={org && <StatusDot tone={statusTone(org.status)}>{statusWord(org.status)}</StatusDot>}
              actions={
                <Button
                  type="submit"
                  form="organization-name-form"
                  size="3"
                  loading={updateOrg.isPending}
                  disabled={!name.trim() || name.trim() === org?.name}
                >
                  Save
                </Button>
              }
            >
              <form
                id="organization-name-form"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleRename();
                }}
              >
                <FormSection columns={1}>
                  <FormField label="Name" htmlFor="organization-name">
                    <TextField.Root
                      id="organization-name"
                      size="3"
                      value={name}
                      maxLength={100}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </FormField>
                </FormSection>
              </form>
            </SettingsSection>

            <SettingsSection
              title="New ledger"
              description="A separate set of accounts and budgets, for a child or a business. It starts empty."
              actions={
                <Button size="3" variant="soft" color="gray" onClick={() => setCreateOpen(true)}>
                  Create ledger
                </Button>
              }
            />
          </>
        }
      >
        <TableCard
          title="Ledgers"
          note={`${ledgers.length} ${ledgers.length === 1 ? 'ledger' : 'ledgers'}`}
          minWidth="0"
          empty={
            ledgers.length === 0 ? (
              <EmptyState
                bare
                compact
                level="none"
                title="No ledgers yet"
                description="A ledger is one shared set of accounts, budgets and transactions."
                action={
                  <Button variant="soft" color="gray" onClick={() => setCreateOpen(true)}>
                    Create ledger
                  </Button>
                }
              />
            ) : undefined
          }
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>Ledger</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
              <MoneyHeaderCell>Members</MoneyHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {ledgers.map((ledger) => {
              const current = ledger.uuid === activeTenant?.uuid;
              return (
                <TableRow key={ledger.uuid} align="center">
                  <Table.RowHeaderCell>
                    <Flex align="center" gap="2" wrap="wrap">
                      <Text size="2" weight="medium" className="break-words">
                        {ledger.name}
                      </Text>
                      {current && <Badge color="gold">Current</Badge>}
                    </Flex>
                  </Table.RowHeaderCell>
                  <Table.Cell>
                    <StatusDot tone={statusTone(ledger.status)}>{statusWord(ledger.status)}</StatusDot>
                  </Table.Cell>
                  <MoneyCell>{ledger.memberCount}</MoneyCell>
                  <ActionsCell>
                    {(current || mine.has(ledger.uuid)) && (
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          <IconButton variant="ghost" color="gray" aria-label={`Actions for ${ledger.name}`}>
                            <MoreHorizontal size={16} />
                          </IconButton>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          {current ? (
                            <DropdownMenu.Item asChild>
                              <RouterLink to="/settings/ledger">Ledger &amp; members</RouterLink>
                            </DropdownMenu.Item>
                          ) : (
                            // It answers with its own toast, and says so when it can't.
                            <DropdownMenu.Item onSelect={() => void switchTenant(ledger.uuid)}>Switch to this ledger</DropdownMenu.Item>
                          )}
                        </DropdownMenu.Content>
                      </DropdownMenu.Root>
                    )}
                  </ActionsCell>
                </TableRow>
              );
            })}
          </Table.Body>
        </TableCard>

        <MembershipManager
          members={members}
          loading={membersLoading}
          canManage={canManage}
          currentUserUuid={user?.uuid}
          entityLabel="organization"
          onAddMember={
            isDeploymentAdmin
              ? async (email, isAdmin) => {
                  // The server asks for the admin's own password or passkey when they haven't confirmed it lately.
                  await withReauth(() => addMember.mutateAsync({ uuid: orgUuid, input: { email, isAdmin } }));
                }
              : undefined
          }
          addMemberHint="As a deployment admin you can add an existing user directly, without an invitation."
          onToggleAdmin={async (m, isAdmin) => {
            await setAdmin.mutateAsync({ uuid: orgUuid, memberUuid: m.uuid, isAdmin });
          }}
          onRemoveMember={async (m) => {
            await removeMember.mutateAsync({ uuid: orgUuid, memberUuid: m.uuid });
          }}
          // What the server takes with the membership (removeOrgMember).
          removalDetails={[
            ledgerNames.length > 0
              ? `They are removed from each of this organization’s ledgers they belong to (${listNames(ledgerNames)}).`
              : 'They are removed from each of this organization’s ledgers they belong to.',
            'Their MCP tokens for those ledgers stop working, and open invitations to their address are withdrawn.',
          ]}
          canManageUserFlags={canManage}
          onToggleLocked={async (m, locked) => {
            await setFlags.mutateAsync({ uuid: orgUuid, memberUuid: m.uuid, flags: { isLocked: locked } });
          }}
          onToggleLoginDisabled={async (m, disabled) => {
            await setFlags.mutateAsync({ uuid: orgUuid, memberUuid: m.uuid, flags: { loginDisabled: disabled } });
          }}
        />

        <PendingInvitations orgUuid={orgUuid} />
      </DetailLayout>

      <InviteMemberDialog orgUuid={orgUuid} orgName={org?.name} open={inviteOpen} onOpenChange={setInviteOpen} />

      <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
        <Dialog.Content maxWidth="420px">
          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void handleCreateBudget();
            }}
          >
            <Flex direction="column" gap="4">
              <Flex direction="column" gap="1">
                <Dialog.Title mb="0">Create ledger</Dialog.Title>
                <Dialog.Description size="2" color="gray">
                  A new ledger starts empty — set up its accounts and categories after switching to it.
                </Dialog.Description>
              </Flex>
              <FormSection columns={1}>
                <FormField label="Name" htmlFor="new-ledger-name">
                  <TextField.Root
                    id="new-ledger-name"
                    size="3"
                    placeholder="e.g. Household Ledger"
                    value={budgetName}
                    maxLength={100}
                    onChange={(e) => setBudgetName(e.target.value)}
                  />
                </FormField>
              </FormSection>
              <FormActions>
                <Dialog.Close>
                  <Button size="3" type="button" variant="soft" color="gray">
                    Cancel
                  </Button>
                </Dialog.Close>
                <Button size="3" type="submit" loading={createBudget.isPending} disabled={!budgetName.trim()}>
                  Create ledger
                </Button>
              </FormActions>
            </Flex>
          </form>
        </Dialog.Content>
      </Dialog.Root>
      <ReauthDialog {...reauthDialogProps} />
    </PageContainer>
  );
};

export default OrganizationSettingsPage;
