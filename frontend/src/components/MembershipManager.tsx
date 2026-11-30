import React, { useState, useId } from 'react';
import { Badge, Button, DropdownMenu, Flex, IconButton, Table, Text, TextField } from '@radix-ui/themes';
import { MoreHorizontal, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { addMemberSchema, type MemberDto } from '@nuggets/shared';
import { useConfirmation } from '../hooks/useConfirmation';
import { isReauthCancelledError } from '../hooks/useReauth';
import ConfirmationDialog from './ConfirmationDialog';
import EmptyState from './EmptyState';
import FormSection, { FormField, ToggleField } from './FormSection';
import PageLoader from './PageLoader';
import SettingsSection from './SettingsSection';
import StatusDot, { type StatusTone } from './StatusDot';
import TableCard, { ActionsCell, ActionsHeaderCell, TableRow } from './TableCard';
import { SMALL_TEXT, cx } from './templateStyles';
import { apiErrorMessage } from '../utils/errors';

interface MembershipManagerProps {
  members: MemberDto[];
  loading: boolean;
  /** Whether the viewer may add/remove members and toggle admin. */
  canManage: boolean;
  /** Marks the viewer's own row with "You". */
  currentUserUuid?: string | undefined;
  /** Used in copy, e.g. "Remove … from this ledger". */
  entityLabel: string;
  /**
   * Add an existing user by email. When given (and `canManage`), an email form is
   * shown under the table; the org page passes it only to deployment admins, since an
   * org's own admins invite people instead.
   */
  onAddMember?: ((email: string, isAdmin: boolean) => Promise<void>) | undefined;
  /** The line under the email form's heading. */
  addMemberHint?: string | undefined;
  /** Another way to add members (a picker in its own section), shown under the table when `canManage`. */
  addControl?: React.ReactNode;
  onToggleAdmin: (member: MemberDto, isAdmin: boolean) => Promise<void>;
  onRemoveMember: (member: MemberDto) => Promise<void>;
  /** What else a removal takes with it, listed in its confirmation (the ledgers an organization's member loses). */
  removalDetails?: string[] | undefined;
  /**
   * Whether the viewer may toggle the GLOBAL account flags (is_locked /
   * login_disabled) — reserved for org admins and deployment admins. When false,
   * those flags are only shown, in the Access column. Independent of `canManage`.
   */
  canManageUserFlags?: boolean | undefined;
  onToggleLocked?: ((member: MemberDto, locked: boolean) => Promise<void>) | undefined;
  onToggleLoginDisabled?: ((member: MemberDto, loginDisabled: boolean) => Promise<void>) | undefined;
}

// The server's reason (a refusal such as LAST_ADMIN names what to change first), never
// another error's text.
const errorMessage = (err: unknown): string => apiErrorMessage(err, 'Something went wrong');

const fullName = (m: MemberDto) => [m.user.firstName, m.user.lastName].filter(Boolean).join(' ') || m.user.email;

/**
 * How the person's account can be used, from the two flags on it: locked (no sign-in, no
 * tokens), sign-in disabled (a service account, which works through its tokens), or neither.
 */
const access = (m: MemberDto): { tone: StatusTone; words: string } =>
  m.user.isLocked
    ? { tone: 'red', words: 'Locked' }
    : m.user.loginDisabled
      ? { tone: 'amber', words: 'Tokens only' }
      : { tone: 'green', words: 'Can sign in' };

/**
 * The members of an organization or a ledger: a table of who they are, their role and whether
 * their account can sign in, with each row's changes (admin, lock, sign-in, remove) in its
 * menu, each behind a confirmation where it takes something away. Under it, for someone who
 * may add people: the page's own picker (`addControl`) and, when `onAddMember` is given, a
 * form that adds an existing user by email.
 */
const MembershipManager: React.FC<MembershipManagerProps> = ({
  members,
  loading,
  canManage,
  currentUserUuid,
  entityLabel,
  onAddMember,
  addMemberHint = 'The person must already have a Nuggets login. Create them under Users first if needed.',
  addControl,
  onToggleAdmin,
  onRemoveMember,
  removalDetails,
  canManageUserFlags = false,
  onToggleLocked,
  onToggleLoginDisabled,
}) => {
  const fieldId = useId();
  const formId = `${fieldId}-form`;
  const [email, setEmail] = useState('');
  const [makeAdmin, setMakeAdmin] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const { confirmAsync, dialogProps } = useConfirmation();

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onAddMember) return;
    const parsed = addMemberSchema.safeParse({ email, isAdmin: makeAdmin });
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? 'Enter a valid email');
      return;
    }
    setSubmitting(true);
    try {
      await onAddMember(parsed.data.email, parsed.data.isAdmin);
      toast.success('Member added');
      setEmail('');
      setMakeAdmin(false);
    } catch (err) {
      // The admin closed the password prompt (the page asks when the server wants it): nothing added.
      if (isReauthCancelledError(err)) return;
      toast.error(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (member: MemberDto, isAdmin: boolean) => {
    try {
      await onToggleAdmin(member, isAdmin);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handleRemove = async (member: MemberDto) => {
    const isSelf = member.user.uuid === currentUserUuid;
    const confirmed = await confirmAsync({
      title: isSelf ? `Leave this ${entityLabel}?` : 'Remove member',
      message: isSelf
        ? `You are removing yourself from this ${entityLabel}. You lose your access to it as soon as you confirm, and only one of its admins can add you back.`
        : `Remove ${fullName(member)} from this ${entityLabel}?`,
      details: removalDetails,
      variant: 'danger',
      confirmText: 'Remove',
      cancelText: 'Cancel',
      icon: <Trash2 size={24} />,
    });
    if (!confirmed) return;
    try {
      await onRemoveMember(member);
      toast.success('Member removed');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  // These flags live on the global users row, so the change reaches the person
  // everywhere — the confirmation makes that explicit.
  const globalImpact = ['This is a global change — it affects this person across every ledger and organization.'];

  const handleToggleLocked = async (member: MemberDto, locked: boolean) => {
    if (!onToggleLocked) return;
    const confirmed = await confirmAsync({
      title: locked ? 'Lock this account?' : 'Unlock this account?',
      message: locked
        ? `${fullName(member)} will be signed out and blocked from signing in.`
        : `${fullName(member)} will be able to sign in again.`,
      details: locked ? globalImpact : undefined,
      variant: locked ? 'danger' : 'info',
      confirmText: locked ? 'Lock account' : 'Unlock',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    try {
      await onToggleLocked(member, locked);
      toast.success(locked ? 'Account locked' : 'Account unlocked');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const handleToggleLoginDisabled = async (member: MemberDto, disabled: boolean) => {
    if (!onToggleLoginDisabled) return;
    const confirmed = await confirmAsync({
      title: disabled ? 'Disable interactive sign-in?' : 'Enable interactive sign-in?',
      message: disabled
        ? `${fullName(member)} won't be able to sign in, but automation tokens (PAT / MCP) keep working.`
        : `${fullName(member)} will be able to sign in normally again.`,
      details: disabled ? globalImpact : undefined,
      variant: disabled ? 'danger' : 'info',
      confirmText: disabled ? 'Disable sign-in' : 'Enable sign-in',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    try {
      await onToggleLoginDisabled(member, disabled);
      toast.success(disabled ? 'Interactive sign-in disabled' : 'Interactive sign-in enabled');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const hasActions = canManage || canManageUserFlags;

  const rowMenu = (m: MemberDto) => {
    const isSelf = m.user.uuid === currentUserUuid;
    return (
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          <IconButton variant="ghost" color="gray" aria-label={`Actions for ${fullName(m)}`}>
            <MoreHorizontal size={16} />
          </IconButton>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          {canManage && (
            <DropdownMenu.Item onSelect={() => void handleToggle(m, !m.isAdmin)}>
              {m.isAdmin ? 'Make a member' : 'Make an admin'}
            </DropdownMenu.Item>
          )}
          {canManageUserFlags && (
            <>
              {canManage && <DropdownMenu.Separator />}
              {/* Nobody locks themselves out from here. */}
              <DropdownMenu.Item disabled={isSelf} onSelect={() => void handleToggleLocked(m, !m.user.isLocked)}>
                {m.user.isLocked ? 'Unlock account' : 'Lock account'}
              </DropdownMenu.Item>
              <DropdownMenu.Item disabled={isSelf} onSelect={() => void handleToggleLoginDisabled(m, !m.user.loginDisabled)}>
                {m.user.loginDisabled ? 'Enable sign-in' : 'Disable sign-in'}
              </DropdownMenu.Item>
            </>
          )}
          {canManage && (
            <>
              <DropdownMenu.Separator />
              <DropdownMenu.Item color="red" onSelect={() => void handleRemove(m)}>
                {m.user.uuid === currentUserUuid ? `Leave this ${entityLabel}` : `Remove from this ${entityLabel}`}
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    );
  };

  const empty = loading ? (
    <PageLoader label="Loading members…" minHeight="8rem" />
  ) : members.length === 0 ? (
    <EmptyState bare compact title="No members yet" />
  ) : undefined;

  return (
    <>
      <TableCard
        title="Members"
        note={loading ? undefined : `${members.length} ${members.length === 1 ? 'member' : 'members'}`}
        minWidth="0"
        empty={empty}
      >
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell className="sm:w-1/2">Member</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Role</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell className="max-sm:hidden">Access</Table.ColumnHeaderCell>
            {hasActions && <ActionsHeaderCell />}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {members.map((m) => {
            const name = fullName(m);
            const state = access(m);
            return (
              <TableRow key={m.uuid} align="center">
                <Table.RowHeaderCell>
                  <Flex direction="column" minWidth="0">
                    <Text size="2" weight="medium" className="break-words">
                      {name}
                      {m.user.uuid === currentUserUuid && (
                        <Text weight="regular" color="gray">
                          {' '}
                          (You)
                        </Text>
                      )}
                    </Text>
                    {name !== m.user.email && (
                      <Text color="gray" weight="regular" className={cx(SMALL_TEXT, '[overflow-wrap:anywhere]')}>
                        {m.user.email}
                      </Text>
                    )}
                    {/* On a phone the Access column is folded in here. */}
                    <StatusDot tone={state.tone} className="sm:hidden">
                      {state.words}
                    </StatusDot>
                  </Flex>
                </Table.RowHeaderCell>
                <Table.Cell>
                  <Badge color="gray">{m.isAdmin ? 'Admin' : 'Member'}</Badge>
                </Table.Cell>
                <Table.Cell className="max-sm:hidden whitespace-nowrap">
                  <StatusDot tone={state.tone}>{state.words}</StatusDot>
                </Table.Cell>
                {hasActions && <ActionsCell>{rowMenu(m)}</ActionsCell>}
              </TableRow>
            );
          })}
        </Table.Body>
      </TableCard>

      {canManage && addControl}

      {canManage && onAddMember && (
        <SettingsSection
          title="Add an existing user"
          description={addMemberHint}
          actions={
            <Button type="submit" form={formId} size="3" loading={submitting}>
              Add
            </Button>
          }
        >
          <form id={formId} onSubmit={handleAdd} noValidate>
            <FormSection columns={1}>
              <FormField label="Email" htmlFor={`${fieldId}-email`}>
                <TextField.Root
                  id={`${fieldId}-email`}
                  type="email"
                  placeholder="person@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  size="3"
                />
              </FormField>
              <ToggleField
                label="Admin"
                hint={`Admins manage this ${entityLabel} and its members.`}
                checked={makeAdmin}
                onCheckedChange={setMakeAdmin}
              />
            </FormSection>
          </form>
        </SettingsSection>
      )}

      <ConfirmationDialog {...dialogProps} />
    </>
  );
};

export default MembershipManager;
