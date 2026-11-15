import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { apiErrorFrom } from '../../services/api/base';
import { uuidFor } from '../../test/fixtures';
import AddLedgerMemberForm from '../AddLedgerMemberForm';

/**
 * Adding someone to the ledger: picked from the organization's members who aren't in it yet,
 * with or without the admin role.
 */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

// jsdom lacks the pointer-capture and scroll APIs Radix Select calls.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const CANDIDATES = [
  { userUuid: uuidFor(5, 1), email: 'pat@example.com', firstName: 'Pat', lastName: 'Smith' },
  { userUuid: uuidFor(5, 2), email: 'lee@example.com', firstName: null, lastName: null },
];

const renderForm = (onAdd: (email: string, isAdmin: boolean) => Promise<void>, { candidates = CANDIDATES, canInvite = true } = {}) => {
  mockApi({ 'GET /tenants/current/member-candidates': candidates });
  renderWithProviders(<Theme><AddLedgerMemberForm organizationName="Family" canInvite={canInvite} onAdd={onAdd} /></Theme>);
};

const pick = async (option: string) => {
  const field = await screen.findByRole('combobox', { name: 'Member of Family' });
  await waitFor(() => expect(field).toBeEnabled());
  await userEvent.click(field);
  await userEvent.click(await screen.findByRole('option', { name: option }));
};

describe('AddLedgerMemberForm', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it('adds the person chosen, by their address, as a member', async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined);
    renderForm(onAdd);
    await pick('Pat Smith (pat@example.com)');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith('pat@example.com', false));
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Pat Smith added');
  });

  it('adds them as an admin when asked, and names someone without a name by their address', async () => {
    const onAdd = vi.fn().mockResolvedValue(undefined);
    renderForm(onAdd);
    await pick('lee@example.com (lee@example.com)');
    await userEvent.click(screen.getByRole('switch', { name: /Admin/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith('lee@example.com', true));
    expect(toast.success).toHaveBeenCalledWith('lee@example.com added');
  });

  it('adds nobody until someone is chosen', async () => {
    const onAdd = vi.fn();
    renderForm(onAdd);
    const add = await screen.findByRole('button', { name: 'Add' });
    await waitFor(() => expect(add).toBeEnabled());
    await userEvent.click(add);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Choose who to add'));
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("shows why they couldn't be added", async () => {
    const reason = 'They are already a member of this ledger';
    renderForm(vi.fn().mockRejectedValue(apiErrorFrom(new Response(null, { status: 409 }), { error: reason, message: reason, code: 'CONFLICT' })));
    await pick('Pat Smith (pat@example.com)');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('They are already a member of this ledger'));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('says so when everyone is in the ledger already, and where to invite someone new', async () => {
    renderForm(vi.fn(), { candidates: [] });
    expect(await screen.findByText('Everyone in Family is already in this ledger.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Invite someone to the organization' })).toHaveAttribute('href', '/settings/organization');
  });

  it("doesn't offer inviting to someone who can't", async () => {
    renderForm(vi.fn(), { candidates: [], canInvite: false });
    expect(await screen.findByText(/An organization admin can invite someone new\./)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Invite someone to the organization' })).not.toBeInTheDocument();
  });
});
