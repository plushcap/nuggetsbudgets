import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import OrganizationsConsolePage from '../OrganizationsConsolePage';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

const auth = vi.hoisted(() => ({ isDeploymentAdmin: true }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const query = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const mutations = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn() }));
vi.mock('../../hooks/queries/organizations', () => ({
  useAllOrganizationsQuery: () => query.current,
  useCreateOrganizationMutation: () => ({ mutateAsync: mutations.create, isPending: false }),
  useUpdateOrganizationAdminMutation: () => ({ mutateAsync: mutations.update, isPending: false }),
}));

const home = { uuid: 'org-1', name: 'Home', status: 'active', tenantCount: 2, memberCount: 3 };
const paused = { uuid: 'org-2', name: 'Workshop', status: 'suspended', tenantCount: 1, memberCount: 1 };

const renderPage = () => renderWithProviders(<Theme><OrganizationsConsolePage /></Theme>, { route: '/settings/organizations' });
const row = (name: string) => within(screen.getByRole('row', { name: new RegExp(`^${name}`) }));

describe('OrganizationsConsolePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.isDeploymentAdmin = true;
    query.current = { data: [home, paused], isLoading: false, error: null, refetch: vi.fn(), isRefetching: false };
    mutations.create.mockResolvedValue({});
    mutations.update.mockResolvedValue({});
  });

  it('lists each organization with its status in words, its counts and a link to manage it', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Organizations' })).toBeInTheDocument();
    expect(row('Home').getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/settings/organizations/org-1');
    expect(row('Home').getByText('Active')).toBeInTheDocument();
    expect(row('Home').getByText('2')).toBeInTheDocument();
    expect(row('Home').getByText('3')).toBeInTheDocument();
    expect(row('Workshop').getByText('Suspended')).toBeInTheDocument();
    expect(row('Workshop').getByRole('link', { name: 'Edit Workshop' })).toHaveAttribute('href', '/settings/organizations/org-2');
  });

  it('suspends an organization from its menu only after a confirmation', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Actions for Home' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Suspend' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Suspend organization' });
    expect(mutations.update).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Suspend' }));
    await waitFor(() => expect(mutations.update).toHaveBeenCalledWith({ uuid: 'org-1', body: { status: 'suspended' } }));
    expect(toast.success).toHaveBeenCalledWith('Organization suspended');
  });

  it('restores a suspended one, and offers to delete either', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Actions for Workshop' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Restore' }));
    await waitFor(() => expect(mutations.update).toHaveBeenCalledWith({ uuid: 'org-2', body: { status: 'active' } }));
  });

  it('creates an organization from the dialog, the admin address optional', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Create organization' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create organization' });
    await user.type(within(dialog).getByLabelText('Name'), '  Cabin  ');
    await user.click(within(dialog).getByRole('button', { name: 'Create organization' }));
    await waitFor(() => expect(mutations.create).toHaveBeenCalledWith({ name: 'Cabin', adminEmail: undefined }));
    expect(toast.success).toHaveBeenCalledWith('Organization created');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create organization' })).not.toBeInTheDocument());
  });

  it('says so when there are none', () => {
    query.current = { ...query.current, data: [] };
    renderPage();
    expect(screen.getByRole('heading', { name: 'No organizations yet' })).toBeInTheDocument();
    expect(screen.getByText(/Most households need only one/)).toBeInTheDocument();
  });

  it('refuses someone who is not a deployment admin', () => {
    auth.isDeploymentAdmin = false;
    renderPage();
    expect(screen.getByText('Access denied')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
