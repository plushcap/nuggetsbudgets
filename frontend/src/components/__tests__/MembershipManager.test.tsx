import type React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import type { MemberDto } from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiErrorFrom } from '../../services/api/base';
import MembershipManager from '../MembershipManager';
import { ReauthCancelledError } from '../../hooks/useReauth';

vi.mock('react-hot-toast', () => {
  const toast = { success: vi.fn(), error: vi.fn() };
  return { default: toast, toast };
});

const member: MemberDto = {
  uuid: 'membership-1',
  isAdmin: false,
  createdAt: '2026-10-27T10:00:00.000Z',
  user: { uuid: 'user-1', email: 'pat@example.com', firstName: 'Pat', lastName: 'Smith', profileImage: null, isLocked: false, loginDisabled: false },
};

type ManagerProps = React.ComponentProps<typeof MembershipManager>;

const renderWith = (props: Partial<ManagerProps> = {}) =>
  renderWithProviders(
    <Theme>
      <MembershipManager
        members={[member]}
        loading={false}
        canManage
        entityLabel="organization"
        onToggleAdmin={vi.fn()}
        onRemoveMember={vi.fn()}
        {...props}
      />
    </Theme>
  );

const renderManager = (onRemoveMember: (m: MemberDto) => Promise<void>) => renderWith({ onRemoveMember });

/** Open Pat's row menu and choose `item` in it. */
async function chooseForPat(item: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Actions for Pat Smith' }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
  return user;
}

async function removePat() {
  const user = userEvent.setup();
  // Removing is in the row's menu, then behind a confirmation.
  await user.click(screen.getByRole('button', { name: 'Actions for Pat Smith' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Remove from this organization' }));
  await user.click(await screen.findByRole('button', { name: 'Remove' }));
}

describe('MembershipManager', () => {
  beforeEach(() => vi.clearAllMocks());

  it('says nothing, and keeps the address, when the admin closes the password prompt while adding', async () => {
    const user = userEvent.setup();
    const onAddMember = vi.fn().mockRejectedValue(new ReauthCancelledError());
    renderWith({ onAddMember });
    const email = screen.getByLabelText('Email');
    await user.type(email, 'joiner@example.com');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onAddMember).toHaveBeenCalledWith('joiner@example.com', false));
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(email).toHaveValue('joiner@example.com');
  });

  // Removing the only admin of one of the organization's ledgers is refused: the
  // toast says why, as the server put it, in Ledger wording.
  it("shows the server's reason when a removal is refused", async () => {
    const reason = 'This member is the only admin of the tenant "Household" in this organization. Make someone else an admin of it first.';
    const refusal = apiErrorFrom(new Response(null, { status: 409 }), { error: reason, message: reason, code: 'LAST_ADMIN', tenants: [] });
    renderManager(vi.fn().mockRejectedValue(refusal));
    await removePat();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'This member is the only admin of the ledger "Household" in this organization. Make someone else an admin of it first.'
      )
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("doesn't show the text of an error that isn't the server's answer", async () => {
    renderManager(vi.fn().mockRejectedValue(new TypeError("Cannot read properties of undefined (reading 'uuid')")));
    await removePat();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Something went wrong'));
  });

  it('says in words what each member is and whether their account can be used', () => {
    const agent: MemberDto = {
      ...member,
      uuid: 'membership-2',
      isAdmin: true,
      user: { ...member.user, uuid: 'user-2', email: 'agent@example.com', firstName: 'Ledger', lastName: 'Agent', loginDisabled: true },
    };
    const locked: MemberDto = {
      ...member,
      uuid: 'membership-3',
      user: { ...member.user, uuid: 'user-3', email: 'lee@example.com', firstName: 'Lee', lastName: 'Smith', isLocked: true },
    };
    renderWith({ members: [member, agent, locked], canManage: false });
    const row = (name: string) => within(screen.getByRole('row', { name: new RegExp(`^${name}`) }));
    expect(row('Pat Smith').getByText('Member')).toBeInTheDocument();
    expect(row('Pat Smith').getAllByText('Can sign in').length).toBeGreaterThan(0);
    expect(row('Ledger Agent').getByText('Admin')).toBeInTheDocument();
    expect(row('Ledger Agent').getAllByText('Tokens only').length).toBeGreaterThan(0);
    expect(row('Lee Smith').getAllByText('Locked').length).toBeGreaterThan(0);
    // Someone who may change nothing gets no menu.
    expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
  });

  it("changes a member's role from the row's menu", async () => {
    const onToggleAdmin = vi.fn().mockResolvedValue(undefined);
    renderWith({ onToggleAdmin });
    await chooseForPat('Make an admin');
    expect(onToggleAdmin).toHaveBeenCalledWith(member, true);
  });

  it('lists what a removal takes with it, and removes only once confirmed', async () => {
    const onRemoveMember = vi.fn().mockResolvedValue(undefined);
    renderWith({ onRemoveMember, removalDetails: ['They are removed from each of this organization’s ledgers they belong to (Household).'] });
    const user = await chooseForPat('Remove from this organization');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Remove Pat Smith from this organization?')).toBeInTheDocument();
    expect(within(dialog).getByText(/removed from each of this organization’s ledgers they belong to \(Household\)/)).toBeInTheDocument();
    expect(onRemoveMember).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(onRemoveMember).toHaveBeenCalledWith(member));
    expect(toast.success).toHaveBeenCalledWith('Member removed');
  });

  it('warns someone who is about to remove themselves', async () => {
    const onRemoveMember = vi.fn().mockResolvedValue(undefined);
    renderWith({ onRemoveMember, currentUserUuid: 'user-1', entityLabel: 'ledger' });
    const user = await chooseForPat('Leave this ledger');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Leave this ledger?')).toBeInTheDocument();
    expect(within(dialog).getByText(/You are removing yourself from this ledger/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(onRemoveMember).not.toHaveBeenCalled();
  });

  it('locks an account from the menu after a confirmation that says it reaches everywhere', async () => {
    const onToggleLocked = vi.fn().mockResolvedValue(undefined);
    renderWith({ canManageUserFlags: true, onToggleLocked, onToggleLoginDisabled: vi.fn() });
    const user = await chooseForPat('Lock account');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/affects this person across every ledger and organization/)).toBeInTheDocument();
    expect(onToggleLocked).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Lock account' }));
    await waitFor(() => expect(onToggleLocked).toHaveBeenCalledWith(member, true));
  });

  it("doesn't let someone lock or disable their own account", async () => {
    renderWith({ canManageUserFlags: true, currentUserUuid: 'user-1', onToggleLocked: vi.fn(), onToggleLoginDisabled: vi.fn() });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Pat Smith' }));
    expect(await screen.findByRole('menuitem', { name: 'Lock account' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: 'Disable sign-in' })).toHaveAttribute('aria-disabled', 'true');
  });
});
