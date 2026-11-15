import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Badge, Button, DropdownMenu, Flex, IconButton, Link as TextLink, Select, Table, Text } from '@radix-ui/themes';
import { useAuth } from '../contexts/AuthContext';
import { useConfirmation } from '../hooks/useConfirmation';
import { useAdminUsersQuery, useDeleteUserMutation, useUpdateUserMutation } from '../hooks/queries/settings';
import { type AdminUser } from '../services/api';
import { apiErrorMessage } from '../utils/errors';
import { formatInstantDate } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { personName } from '../utils/personName';
import { profileImageUrl } from '../utils/profileImage';
import ConfirmationDialog from '../components/ConfirmationDialog';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PageContainer, { PageStack } from '../components/PageContainer';
import PageLoader from '../components/PageLoader';
import LoadError from '../components/LoadError';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import FilterBar, { FilterField, FilterSearch } from '../components/FilterBar';
import TableCard, { ActionsCell, ActionsHeaderCell, RowLink, TableRow } from '../components/TableCard';
import StatusDot, { statusTone } from '../components/StatusDot';
import { rowClick } from '../components/StretchedLink';
import { useHideGlobalSearch } from '../components/shell/pageChrome';
import { SMALL_TEXT, cx } from '../components/templateStyles';
import PersonAvatar from '../components/users/PersonAvatar';
import { lockConfirmation, signInOffConfirmation } from '../components/users/accessConfirmations';

const ADD_PATH = '/settings/users/add';
const editPath = (person: Pick<AdminUser, 'uuid'>) => `/settings/users/edit/${person.uuid}`;

/** The Status filter's choices (the filter's own words: an account has no status column). */
const STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'unlocked', label: 'Active' },
  { value: 'locked', label: 'Locked' },
  { value: 'service', label: 'Service accounts' },
] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number]['value'];
const isStatusFilter = (value: string): value is StatusFilter => STATUS_FILTERS.some((filter) => filter.value === value);

/**
 * An address as a list shows it: the part before the @, so a screen left open doesn't show
 * every address in the deployment. The edit page has the whole address.
 */
const maskedEmail = (email: string): string => {
  const at = email.lastIndexOf('@');
  return at > 0 ? `${email.slice(0, at)}@…` : email;
};

/** What the account may do, in words. An account that only works through tokens is a service account. */
const roleWords = (person: AdminUser): string[] => [
  ...(person.is_deployment_admin ? ['Deployment admin'] : []),
  ...(person.login_disabled ? ['Service account'] : []),
  ...(!person.is_deployment_admin && !person.login_disabled ? ['Member'] : []),
];

/** Whether the account works: a locked one is refused everywhere. */
const statusWord = (person: AdminUser): string => (person.is_locked ? 'Locked' : 'Active');

const UserManagementPage: React.FC = () => {
  const { user, isDeploymentAdmin } = useAuth();
  const navigate = useNavigate();
  useHideGlobalSearch();
  // The page shows its own error panel, so the global error toast is suppressed.
  const {
    data: users = EMPTY_LIST as AdminUser[],
    isLoading: loading,
    error,
    refetch,
    isRefetching,
  } = useAdminUsersQuery({ meta: { suppressErrorToast: true } });
  const deleteUserMutation = useDeleteUserMutation();
  const updateUserMutation = useUpdateUserMutation();
  const [searchTerm, setSearchTerm] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const { confirmAsync, dialogProps } = useConfirmation();

  const handleDeleteUser = async (userToDelete: AdminUser) => {
    const confirmed = await confirmAsync({
      title: 'Delete user',
      message: `Are you sure you want to delete ${personName(userToDelete, userToDelete.email)}?`,
      variant: 'danger',
      confirmText: 'Delete user',
      cancelText: 'Cancel',
      icon: <Trash2 size={20} />,
      details: ['This can’t be undone', 'They lose access to Nuggets at once'],
    });

    if (!confirmed) return;

    try {
      await deleteUserMutation.mutateAsync(userToDelete.uuid);
      toast.success('User deleted successfully');
    } catch (deleteError) {
      // The server's reason: LAST_ADMIN names what the user is the only admin of.
      toast.error(apiErrorMessage(deleteError, 'Error deleting user'));
    }
  };

  // Locking ends the person's sessions and tokens, so it asks first; unlocking doesn't.
  const handleSetLocked = async (person: AdminUser, isLocked: boolean) => {
    if (isLocked && !(await confirmAsync(lockConfirmation(personName(person, person.email))))) return;
    try {
      await updateUserMutation.mutateAsync([person.uuid, { is_locked: isLocked }]);
      toast.success(`User ${isLocked ? 'locked' : 'unlocked'} successfully`);
    } catch (updateError) {
      toast.error(apiErrorMessage(updateError, 'Error updating user status'));
    }
  };

  // Turning sign-in off ends the person's sessions (their tokens keep working), so it asks first.
  const handleSetLoginDisabled = async (person: AdminUser, loginDisabled: boolean) => {
    if (loginDisabled && !(await confirmAsync(signInOffConfirmation(personName(person, person.email))))) return;
    try {
      await updateUserMutation.mutateAsync([person.uuid, { login_disabled: loginDisabled }]);
      toast.success(loginDisabled ? 'Interactive sign-in disabled' : 'Interactive sign-in enabled');
    } catch (updateError) {
      // The server's reason (CANNOT_DISABLE_OWN_LOGIN, say).
      toast.error(apiErrorMessage(updateError, 'Error updating user sign-in'));
    }
  };

  // The search reads the name and the whole address; the Status filter narrows what it finds.
  const filteredUsers = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return users.filter((person) => {
      if (status === 'unlocked' && person.is_locked) return false;
      if (status === 'locked' && !person.is_locked) return false;
      if (status === 'service' && !person.login_disabled) return false;
      if (!term) return true;
      return (
        personName(person, '').toLowerCase().includes(term) ||
        (person.first_name ?? '').toLowerCase().includes(term) ||
        (person.last_name ?? '').toLowerCase().includes(term) ||
        person.email.toLowerCase().includes(term)
      );
    });
  }, [users, searchTerm, status]);

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · Deployment"
      title="Users"
      subtitle="Everyone who can sign in to this Nuggets."
      {...(isDeploymentAdmin ? { primaryAction: { label: 'Add user', onClick: () => navigate(ADD_PATH) } } : {})}
    />
  );

  // The settings menu already keeps anyone else out; this is what a direct mount would show.
  if (!isDeploymentAdmin) {
    return (
      <PageContainer>
        {header}
        <Notice tone="warn" title="Deployment admins only">
          You need to be a deployment administrator to manage users.
        </Notice>
      </PageContainer>
    );
  }

  if (error) {
    return (
      <LoadError
        title="Users didn't load"
        message="The server couldn't be reached, or it failed. No account has changed."
        error={error}
        onRetry={() => void refetch()}
        retrying={isRefetching}
      />
    );
  }

  if (loading) {
    return (
      <PageContainer>
        {header}
        <PageLoader label="Loading users…" />
      </PageContainer>
    );
  }

  const filtering = searchTerm.trim() !== '' || status !== 'all';
  const clearFilters = () => {
    setSearchTerm('');
    setStatus('all');
  };

  const empty =
    filteredUsers.length > 0 ? undefined : filtering ? (
      <EmptyState
        bare
        title="No users match"
        description="Try another name or address, or clear the filters to see everyone."
        action={
          <Button variant="soft" color="gray" onClick={clearFilters}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState
        bare
        title="No users yet"
        description="Add an account here, or invite people from Organization settings."
        action={
          <Button asChild>
            <Link to={ADD_PATH}>Add user</Link>
          </Button>
        }
      />
    );

  return (
    <PageContainer>
      {header}
      <PageStack>
        <FilterBar label="Filter users">
          <FilterSearch label="Search users" value={searchTerm} onChange={setSearchTerm} />
          <FilterField label="Status" htmlFor="users-status">
            <Select.Root size="2" value={status} onValueChange={(value) => isStatusFilter(value) && setStatus(value)}>
              <Select.Trigger id="users-status" />
              <Select.Content>
                {STATUS_FILTERS.map((filter) => (
                  <Select.Item key={filter.value} value={filter.value}>
                    {filter.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
          </FilterField>
        </FilterBar>

        <TableCard
          label="Users"
          minWidth="0"
          empty={empty}
          footer={
            <Text as="p" color="gray" className={SMALL_TEXT}>
              {filteredUsers.length === users.length
                ? `${users.length} ${users.length === 1 ? 'user' : 'users'}`
                : `${filteredUsers.length} of ${users.length} users`}
              {' · People usually join by invitation, from '}
              <TextLink asChild underline="always">
                <Link to="/settings/organization">Organization</Link>
              </TextLink>
              ; an account is added directly only here.
            </Text>
          }
        >
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>User</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className="max-md:hidden">Email</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className="max-sm:hidden">Role</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell className="max-md:hidden">Added</Table.ColumnHeaderCell>
              <ActionsHeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {filteredUsers.map((person) => {
              const fullName = personName(person, person.email);
              const shownName = personName(person, maskedEmail(person.email));
              const isSelf = person.id === user?.id;
              const roles = roleWords(person);
              const word = statusWord(person);
              return (
                <TableRow key={person.uuid} align="center" onClick={rowClick(() => navigate(editPath(person)))}>
                  <Table.RowHeaderCell>
                    <Flex align="center" gap="3" minWidth="0">
                      <PersonAvatar image={profileImageUrl(person.profile_image)} icon={person.icon} color={person.default_color} />
                      {/* A name (or the email shown for one) longer than its column breaks, so the row's actions stay in the card. */}
                      <Flex direction="column" minWidth="0" className="[overflow-wrap:anywhere]">
                        <Flex align="center" gap="2" wrap="wrap">
                          <RowLink to={editPath(person)}>{shownName}</RowLink>
                          {isSelf && (
                            <Text color="gray" weight="regular" className={SMALL_TEXT}>
                              You
                            </Text>
                          )}
                        </Flex>
                        {/* A phone has no Email or Role column: both are said under the name. */}
                        <Text color="gray" weight="regular" className={cx(SMALL_TEXT, 'md:hidden')}>
                          {maskedEmail(person.email)}
                        </Text>
                        <Text color="gray" weight="regular" className={cx(SMALL_TEXT, 'sm:hidden')}>
                          {roles.join(', ')}
                        </Text>
                      </Flex>
                    </Flex>
                  </Table.RowHeaderCell>
                  <Table.Cell className="max-md:hidden">
                    <Text color="gray">{maskedEmail(person.email)}</Text>
                  </Table.Cell>
                  <Table.Cell className="max-sm:hidden">
                    <Flex gap="1" wrap="wrap">
                      {roles.map((role) => (
                        <Badge key={role} color="gray">
                          {role}
                        </Badge>
                      ))}
                    </Flex>
                  </Table.Cell>
                  <Table.Cell>
                    <Flex direction="column" gap="1" align="start">
                      <StatusDot tone={statusTone(word)}>{word}</StatusDot>
                      {person.login_disabled && !person.is_locked && (
                        <Text color="gray" className={cx(SMALL_TEXT, 'whitespace-nowrap')}>
                          Tokens only, no sign-in
                        </Text>
                      )}
                    </Flex>
                  </Table.Cell>
                  <Table.Cell className="max-md:hidden whitespace-nowrap">
                    <Text color="gray">
                      {formatInstantDate(person.created_at, undefined, { year: 'numeric', month: 'short', day: 'numeric' })}
                    </Text>
                  </Table.Cell>
                  <ActionsCell>
                    <IconButton asChild variant="ghost" color="gray">
                      <Link to={editPath(person)} aria-label={`Edit user ${fullName}`}>
                        <Pencil size={15} />
                      </Link>
                    </IconButton>
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger>
                        <IconButton variant="ghost" color="gray" aria-label={`More for ${fullName}`}>
                          <MoreHorizontal size={16} />
                        </IconButton>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Content align="end">
                        <DropdownMenu.Item asChild>
                          <Link to={editPath(person)}>Edit user</Link>
                        </DropdownMenu.Item>
                        {/* The server refuses each of these on your own account, so they aren't offered there. */}
                        {!isSelf && (
                          <>
                            <DropdownMenu.Separator />
                            {person.is_locked ? (
                              <DropdownMenu.Item onSelect={() => void handleSetLocked(person, false)}>Unlock account</DropdownMenu.Item>
                            ) : (
                              <DropdownMenu.Item onSelect={() => void handleSetLocked(person, true)}>Lock account…</DropdownMenu.Item>
                            )}
                            {person.login_disabled ? (
                              <DropdownMenu.Item onSelect={() => void handleSetLoginDisabled(person, false)}>Allow sign-in</DropdownMenu.Item>
                            ) : (
                              <DropdownMenu.Item onSelect={() => void handleSetLoginDisabled(person, true)}>Turn off sign-in…</DropdownMenu.Item>
                            )}
                            <DropdownMenu.Separator />
                            <DropdownMenu.Item color="red" onSelect={() => void handleDeleteUser(person)}>
                              Delete…
                            </DropdownMenu.Item>
                          </>
                        )}
                      </DropdownMenu.Content>
                    </DropdownMenu.Root>
                  </ActionsCell>
                </TableRow>
              );
            })}
          </Table.Body>
        </TableCard>
      </PageStack>

      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default UserManagementPage;
