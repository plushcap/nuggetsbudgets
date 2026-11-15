import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, apiError } from '../../test/apiServer';
import { uuidFor } from '../../test/fixtures';
import OrganizationSettingsPage from '../OrganizationSettingsPage';

/**
 * What the organization page writes, at the network edge: the page, its members table and
 * its invitations run their real hooks, and the test reads the requests they make.
 */

vi.mock('react-hot-toast', () => {
  const toast = { success: vi.fn(), error: vi.fn() };
  return { default: toast, toast };
});

const ORG = uuidFor(1, 1);
const HOME = uuidFor(2, 1);
const SHOP = uuidFor(2, 2);
const PAT = uuidFor(3, 1);
const LEE = uuidFor(3, 2);
const INVITE = uuidFor(4, 1);

const switchTenant = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth.current }));

const member = (uuid: string, userUuid: string, firstName: string, isAdmin = false) => ({
  uuid,
  isAdmin,
  createdAt: '2026-10-01T12:00:00.000Z',
  user: { uuid: userUuid, email: `${firstName.toLowerCase()}@example.com`, firstName, lastName: 'Smith', profileImage: null, isLocked: false, loginDisabled: false },
});

const organization = (name = 'Family') => ({
  uuid: ORG,
  name,
  status: 'active',
  memberCount: 2,
  tenants: [
    { uuid: HOME, name: 'Household', status: 'active', memberCount: 2 },
    { uuid: SHOP, name: 'Shop', status: 'active', memberCount: 1 },
  ],
});

const invitation = {
  uuid: INVITE,
  email: 'new@example.com',
  isAdmin: false,
  status: 'pending',
  createdAt: '2026-10-20T12:00:00.000Z',
  expiresAt: '2026-10-27T12:00:00.000Z',
  invitedBy: { firstName: 'Pat', lastName: 'Smith' },
};

const DONE = { success: true };

function open(routes: Parameters<typeof mockApi>[0] = {}) {
  const api = mockApi({
    'GET /organizations/:uuid': organization(),
    'GET /organizations/:uuid/members': [member(PAT, uuidFor(5, 1), 'Pat', true), member(LEE, uuidFor(5, 2), 'Lee')],
    'GET /organizations/:uuid/invitations': [invitation],
    ...routes,
  });
  renderWithProviders(
    <Theme>
      <OrganizationSettingsPage />
    </Theme>,
    { route: '/settings/organization' }
  );
  return api;
}

/** Open the row menu the button `trigger` names and choose `item`. */
async function choose(trigger: string, item: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: trigger }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
  return user;
}

describe('OrganizationSettingsPage writes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.current = {
      user: { uuid: uuidFor(5, 1) },
      isDeploymentAdmin: false,
      activeOrganization: { uuid: ORG, name: 'Family' },
      activeTenant: { uuid: HOME, name: 'Household' },
      tenants: [{ uuid: HOME }, { uuid: SHOP }],
      switchTenant,
      orgRole: 'admin',
      organizations: [{ uuid: ORG, name: 'Family', status: 'active', role: 'admin' }],
    };
  });
  afterEach(() => vi.unstubAllGlobals());

  it('renames the organization to what was typed, trimmed', async () => {
    const api = open({ 'PATCH /organizations/:uuid': organization('The Smiths') });
    const user = userEvent.setup();
    const name = await screen.findByLabelText('Name');
    await waitFor(() => expect(name).toHaveValue('Family'));
    // Nothing to save until the name differs.
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.clear(name);
    await user.type(name, '  The Smiths ');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Organization renamed'));
    const [request] = api.calls('PATCH /organizations/:uuid');
    expect(request.params.uuid).toBe(ORG);
    expect(request.body).toEqual({ name: 'The Smiths' });
  });

  it("says why a rename was refused, and doesn't say it was renamed", async () => {
    open({ 'PATCH /organizations/:uuid': apiError(409, 'An organization with that name already exists', 'CONFLICT') });
    const user = userEvent.setup();
    const name = await screen.findByLabelText('Name');
    await waitFor(() => expect(name).toHaveValue('Family'));
    await user.type(name, ' two');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('An organization with that name already exists'));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('creates a ledger with the name typed in the dialog, and closes it', async () => {
    const api = open({ 'POST /organizations/:uuid/tenants': { status: 201, body: { uuid: uuidFor(2, 3) } } });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Create ledger' }));
    const dialog = await screen.findByRole('dialog');
    const create = within(dialog).getByRole('button', { name: 'Create ledger' });
    expect(create).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Name'), ' Allowance ');
    await user.click(create);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Ledger created'));
    const [request] = api.calls('POST /organizations/:uuid/tenants');
    expect(request.params.uuid).toBe(ORG);
    expect(request.body).toEqual({ name: 'Allowance' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps the dialog open with what was typed when the ledger is refused', async () => {
    open({ 'POST /organizations/:uuid/tenants': apiError(409, 'A ledger with that name already exists', 'CONFLICT') });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Create ledger' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Shop');
    await user.click(within(dialog).getByRole('button', { name: 'Create ledger' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('A ledger with that name already exists'));
    expect(within(screen.getByRole('dialog')).getByLabelText('Name')).toHaveValue('Shop');
  });

  it('switches to another ledger from its row, and links to the current one', async () => {
    open();
    await choose('Actions for Shop', 'Switch to this ledger');
    expect(switchTenant).toHaveBeenCalledWith(SHOP);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Actions for Household' }));
    expect(await screen.findByRole('menuitem', { name: 'Ledger & members' })).toHaveAttribute('href', '/settings/ledger');
    expect(screen.queryByRole('menuitem', { name: 'Switch to this ledger' })).not.toBeInTheDocument();
  });

  it('removes the member whose row it was, once confirmed, naming the ledgers they leave', async () => {
    const api = open({
      'DELETE /organizations/:uuid/members/:member': DONE,
      'PATCH /organizations/:uuid/members/:member': DONE,
    });
    const user = await choose('Actions for Lee Smith', 'Remove from this organization');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/\(Household and Shop\)/)).toBeInTheDocument();
    expect(api.calls('DELETE /organizations/:uuid/members/:member')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.calls('DELETE /organizations/:uuid/members/:member')).toHaveLength(1));
    expect(api.calls('DELETE /organizations/:uuid/members/:member')[0].params).toEqual({ uuid: ORG, member: LEE });
    // Removing changes nobody's role.
    expect(api.calls('PATCH /organizations/:uuid/members/:member')).toHaveLength(0);
  });

  it('makes a member an admin, and nothing else', async () => {
    const api = open({
      'PATCH /organizations/:uuid/members/:member': DONE,
      'DELETE /organizations/:uuid/members/:member': DONE,
    });
    await choose('Actions for Lee Smith', 'Make an admin');
    await waitFor(() => expect(api.calls('PATCH /organizations/:uuid/members/:member')).toHaveLength(1));
    const [request] = api.calls('PATCH /organizations/:uuid/members/:member');
    expect(request.params).toEqual({ uuid: ORG, member: LEE });
    expect(request.body).toEqual({ isAdmin: true });
    expect(api.calls('DELETE /organizations/:uuid/members/:member')).toHaveLength(0);
  });

  it("locks a member's account, and disables their sign-in, each as its own flag", async () => {
    const api = open({ 'PATCH /organizations/:uuid/members/:member/flags': DONE });
    let user = await choose('Actions for Lee Smith', 'Lock account');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Lock account' }));
    await waitFor(() => expect(api.calls('PATCH /organizations/:uuid/members/:member/flags')).toHaveLength(1));
    expect(api.calls('PATCH /organizations/:uuid/members/:member/flags')[0].params).toEqual({ uuid: ORG, member: LEE });
    expect(api.calls('PATCH /organizations/:uuid/members/:member/flags')[0].body).toEqual({ isLocked: true });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    user = await choose('Actions for Lee Smith', 'Disable sign-in');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Disable sign-in' }));
    await waitFor(() => expect(api.calls('PATCH /organizations/:uuid/members/:member/flags')).toHaveLength(2));
    expect(api.calls('PATCH /organizations/:uuid/members/:member/flags')[1].body).toEqual({ loginDisabled: true });
  });

  it('offers adding an existing user directly to a deployment admin only, and adds who was typed', async () => {
    open();
    await screen.findByRole('button', { name: 'Actions for Lee Smith' });
    expect(screen.queryByText('Add an existing user')).not.toBeInTheDocument();
    vi.unstubAllGlobals();

    auth.current = { ...auth.current, isDeploymentAdmin: true, orgRole: 'member', organizations: [] };
    const added = member(uuidFor(3, 3), uuidFor(5, 3), 'Sky', true);
    const api = open({ 'POST /organizations/:uuid/members': { status: 201, body: added } });
    const user = userEvent.setup();
    const section = (await screen.findAllByText('Add an existing user'))[0].closest('section') ?? document.body;
    await user.type(within(section as HTMLElement).getByLabelText('Email'), 'sky@example.com');
    await user.click(within(section as HTMLElement).getByRole('switch', { name: /Admin/ }));
    await user.click(within(section as HTMLElement).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Member added'));
    const [request] = api.calls('POST /organizations/:uuid/members');
    expect(request.params.uuid).toBe(ORG);
    expect(request.body).toEqual({ email: 'sky@example.com', isAdmin: true });
  });

  it('withdraws an invitation only once confirmed, and that one', async () => {
    const api = open({ 'DELETE /organizations/:uuid/invitations/:invitation': DONE });
    let user = await choose('Actions for the invitation to new@example.com', 'Withdraw invitation');
    let dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('The link sent to new@example.com will stop working.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(api.calls('DELETE /organizations/:uuid/invitations/:invitation')).toHaveLength(0);

    user = await choose('Actions for the invitation to new@example.com', 'Withdraw invitation');
    dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Invitation withdrawn'));
    expect(api.calls('DELETE /organizations/:uuid/invitations/:invitation')).toHaveLength(1);
    expect(api.calls('DELETE /organizations/:uuid/invitations/:invitation')[0].params).toEqual({ uuid: ORG, invitation: INVITE });
  });

  it('says so when an invitation could not be withdrawn', async () => {
    open({ 'DELETE /organizations/:uuid/invitations/:invitation': apiError(404, 'Invitation not found', 'NOT_FOUND') });
    const user = await choose('Actions for the invitation to new@example.com', 'Withdraw invitation');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Invitation not found'));
    expect(toast.success).not.toHaveBeenCalledWith('Invitation withdrawn');
  });
});
