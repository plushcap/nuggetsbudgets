import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { adminUser, adminUserUpdated, type AdminUserWire } from '../../test/fixtures';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi } from '../../test/apiServer';
import UserManagementPage from '../UserManagementPage';

/**
 * Settings → Users against the API (only `fetch` is stubbed). Delete sent the user's
 * numeric id to DELETE /admin/users/:uuid, which answered 404, and every refusal showed
 * "Error deleting user": now it sends the uuid and shows the server's reason, such
 * as LAST_ADMIN naming the places the user is the only admin of.
 */

vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 1 }, isDeploymentAdmin: true }) }));

const person = (id: number, uuid: string, first_name: string, extra: Partial<AdminUserWire> = {}) =>
  adminUser({ created_at: '2026-01-02T03:04:05.000Z', ...extra, id, uuid, first_name });
const me = person(1, '01900000-0000-7000-8000-000000000001', 'Admin', { is_deployment_admin: true });
const sole = person(7, '01900000-0000-7000-8000-000000000007', 'Sole');

// Radix Select calls pointer and scroll methods jsdom doesn't have.
Object.assign(Element.prototype, {
  hasPointerCapture: () => false,
  setPointerCapture: () => undefined,
  releasePointerCapture: () => undefined,
  scrollIntoView: () => undefined,
});

let api: ReturnType<typeof mockApi>;
const routes = (overrides: Record<string, unknown> = {}) => ({
  'GET /admin/users': { users: [me, sole] },
  'DELETE /admin/users/:uuid': { message: 'User deleted successfully', deletedUser: { id: sole.id, email: sole.email } },
  'PUT /admin/users/:uuid': adminUserUpdated(sole),
  ...overrides,
});

const toastMock = async () => (await import('react-hot-toast')).default;

/** Choose an action from a person's "more" menu; the confirmation it opens, if it asks. */
const choose = async (user: ReturnType<typeof userEvent.setup>, name: string, action: string) => {
  await user.click(await screen.findByRole('button', { name: `More for ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: action }));
};

/** Delete Sole from the table, confirming in the dialog. */
const deleteSole = async (user: ReturnType<typeof userEvent.setup>) => {
  await choose(user, 'Sole Doe', 'Delete…');
  const dialog = await screen.findByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: 'Delete user' }));
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('UserManagementPage', () => {
  // users.last_name is nullable; the page named such a person "Mono null".
  it('names a person with no last name by the name they have, and confirms deleting them so', async () => {
    const mono = person(9, '01900000-0000-7000-8000-000000000009', 'Mono', { last_name: null });
    api = mockApi(routes({ 'GET /admin/users': { users: [me, sole, mono] } }));
    const user = userEvent.setup();
    renderWithProviders(<Theme><UserManagementPage /></Theme>);
    await choose(user, 'Mono', 'Delete…');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Are you sure you want to delete Mono?')).toBeInTheDocument();
    expect(screen.queryByText(/null/)).toBeNull();
  });

  it('deletes a user by uuid', async () => {
    api = mockApi(routes());
    const user = userEvent.setup();
    renderWithProviders(<Theme><UserManagementPage /></Theme>);
    await deleteSole(user);

    await waitFor(() => expect(api.calls('DELETE /admin/users/:uuid')).toHaveLength(1));
    expect(api.calls('DELETE /admin/users/:uuid')[0].params.uuid).toBe(sole.uuid);
    expect(api.unhandled).toEqual([]);
    const toast = await toastMock();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('User deleted successfully'));
  });

  it("shows the server's reason when it refuses, naming what the user is the only admin of", async () => {
    api = mockApi(
      routes({
        'DELETE /admin/users/:uuid': apiError(
          409,
          'This user is the only admin of the organization "Doe family" and of the tenant "Household". Make someone else an admin of each first.',
          'LAST_ADMIN'
        ),
      })
    );
    const user = userEvent.setup();
    renderWithProviders(<Theme><UserManagementPage /></Theme>);
    await deleteSole(user);

    const toast = await toastMock();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'This user is the only admin of the organization "Doe family" and of the ledger "Household". Make someone else an admin of each first.'
      )
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  // The page looked for the code in the message, which is the server's text: it never matched.
  it("shows the server's reason when it refuses a lock or sign-in change", async () => {
    api = mockApi(
      routes({
        'PUT /admin/users/:uuid': apiError(400, 'Cannot disable login on your own account', 'CANNOT_DISABLE_OWN_LOGIN'),
      })
    );
    const user = userEvent.setup();
    renderWithProviders(<Theme><UserManagementPage /></Theme>);
    await choose(user, 'Sole Doe', 'Turn off sign-in…');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Turn off sign-in' }));

    await waitFor(() => expect(api.calls('PUT /admin/users/:uuid')).toHaveLength(1));
    expect(api.calls('PUT /admin/users/:uuid')[0]).toMatchObject({ params: { uuid: sole.uuid }, body: { login_disabled: true } });
    const toast = await toastMock();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Cannot disable login on your own account'));
  });

  it('asks before locking, saying the sessions and the tokens end, and locks only once confirmed', async () => {
    api = mockApi(routes({ 'PUT /admin/users/:uuid': adminUserUpdated({ ...sole, is_locked: true }) }));
    const user = userEvent.setup();
    renderWithProviders(<Theme><UserManagementPage /></Theme>);
    await choose(user, 'Sole Doe', 'Lock account…');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Lock Sole Doe’s account?')).toBeInTheDocument();
    expect(within(dialog).getByText(/Every session ends/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Every MCP token is revoked/)).toBeInTheDocument();
    expect(api.calls('PUT /admin/users/:uuid')).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.calls('PUT /admin/users/:uuid')).toHaveLength(0);

    await choose(user, 'Sole Doe', 'Lock account…');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Lock account' }));
    await waitFor(() => expect(api.calls('PUT /admin/users/:uuid')).toHaveLength(1));
    expect(api.calls('PUT /admin/users/:uuid')[0]).toMatchObject({ params: { uuid: sole.uuid }, body: { is_locked: true } });
    const toast = await toastMock();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('User locked successfully'));
  });

  it('says turning sign-in off ends the sessions and keeps the tokens', async () => {
    api = mockApi(routes());
    const user = userEvent.setup();
    renderWithProviders(<Theme><UserManagementPage /></Theme>);
    await choose(user, 'Sole Doe', 'Turn off sign-in…');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Every session ends/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Their MCP tokens keep working/)).toBeInTheDocument();
  });

  it('unlocks and allows sign-in again without asking', async () => {
    const locked = person(8, '01900000-0000-7000-8000-000000000008', 'Shut', { is_locked: true, login_disabled: true });
    api = mockApi(routes({ 'GET /admin/users': { users: [me, locked] }, 'PUT /admin/users/:uuid': adminUserUpdated(locked) }));
    const user = userEvent.setup();
    renderWithProviders(<Theme><UserManagementPage /></Theme>);
    await choose(user, 'Shut Doe', 'Unlock account');
    await waitFor(() => expect(api.calls('PUT /admin/users/:uuid')).toHaveLength(1));
    expect(api.calls('PUT /admin/users/:uuid')[0]).toMatchObject({ params: { uuid: locked.uuid }, body: { is_locked: false } });
    await choose(user, 'Shut Doe', 'Allow sign-in');
    await waitFor(() => expect(api.calls('PUT /admin/users/:uuid')).toHaveLength(2));
    expect(api.calls('PUT /admin/users/:uuid')[1]).toMatchObject({ body: { login_disabled: false } });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('says each role and status in words, and shows an address without its domain', async () => {
    const locked = person(8, '01900000-0000-7000-8000-000000000008', 'Shut', { is_locked: true });
    const agent = person(9, '01900000-0000-7000-8000-000000000009', 'Agent', { login_disabled: true });
    api = mockApi(routes({ 'GET /admin/users': { users: [me, sole, locked, agent] } }));
    renderWithProviders(<Theme><UserManagementPage /></Theme>);

    const row = async (name: string) => (await screen.findByRole('link', { name })).closest('tr') as HTMLElement;
    // The role is in its column, and under the name for a phone, which has no Role column.
    const mine = await row('Admin Doe');
    expect(within(mine).getAllByText('Deployment admin')).not.toHaveLength(0);
    expect(within(mine).getByText('Active')).toBeInTheDocument();
    expect(within(mine).getByText('You')).toBeInTheDocument();
    expect(within(await row('Sole Doe')).getAllByText('Member')).not.toHaveLength(0);
    expect(within(await row('Shut Doe')).getByText('Locked')).toBeInTheDocument();
    const service = await row('Agent Doe');
    expect(within(service).getAllByText('Service account')).not.toHaveLength(0);
    expect(within(service).getByText('Tokens only, no sign-in')).toBeInTheDocument();

    expect(within(mine).getAllByText('admin@…')).not.toHaveLength(0);
    expect(screen.queryByText(/example\.com/)).toBeNull();
  });

  it("offers no lock, sign-in or delete on the admin's own account", async () => {
    api = mockApi(routes());
    const user = userEvent.setup();
    renderWithProviders(<Theme><UserManagementPage /></Theme>);
    await user.click(await screen.findByRole('button', { name: 'More for Admin Doe' }));
    expect(await screen.findByRole('menuitem', { name: 'Edit user' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Lock account…' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Turn off sign-in…' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Delete…' })).toBeNull();
  });

  it('finds a person by name or by their whole address, and by status', async () => {
    const locked = person(8, '01900000-0000-7000-8000-000000000008', 'Shut', { is_locked: true });
    api = mockApi(routes({ 'GET /admin/users': { users: [me, sole, locked] } }));
    const user = userEvent.setup();
    renderWithProviders(<Theme><UserManagementPage /></Theme>);
    const search = await screen.findByRole('searchbox', { name: 'Search users' });
    await screen.findByRole('link', { name: 'Sole Doe' });

    await user.type(search, 'sole@example.com');
    expect(screen.getByRole('link', { name: 'Sole Doe' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Admin Doe' })).toBeNull();

    await user.clear(search);
    await user.type(search, 'nobody');
    expect(await screen.findByText('No users match')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('link', { name: 'Shut Doe' })).toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: 'Status' }));
    await user.click(await screen.findByRole('option', { name: 'Locked' }));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Sole Doe' })).toBeNull());
    expect(screen.getByRole('link', { name: 'Shut Doe' })).toBeInTheDocument();
  });
});
