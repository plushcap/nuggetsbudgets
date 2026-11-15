import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import OrganizationSettingsPage from '../OrganizationSettingsPage';

const org = vi.hoisted(() => ({ uuid: 'org-1', name: 'Family', status: 'active', tenants: [], memberCount: 2 }));
const orgQuery = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/queries/organizations', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useOrganizationQuery: (uuid: string | undefined) => {
      orgQuery(uuid);
      return { data: uuid ? org : undefined, isLoading: false };
    },
    useOrgMembersQuery: () => ({ data: [], isLoading: false }),
    useUpdateOrganizationMutation: mutation,
    useCreateOrgBudgetMutation: mutation,
    useAddOrgMemberMutation: mutation,
    useSetOrgMemberAdminMutation: mutation,
    useSetOrgMemberFlagsMutation: mutation,
    useRemoveOrgMemberMutation: mutation,
  };
});
vi.mock('../../components/MembershipManager', () => ({ default: () => null }));
vi.mock('../../components/InviteMemberDialog', () => ({ default: () => null }));
vi.mock('../../components/PendingInvitations', () => ({ default: () => null }));

const auth = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth.current }));

const renderAt = (route: string) =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/settings/organizations/:uuid" element={<OrganizationSettingsPage />} />
      </Routes>
    </Theme>,
    { route }
  );

/**
 * /settings/organizations/:uuid answers to that organization's admins as well as the
 * deployment's (the server's uuid param handler), whichever ledger is active.
 */
describe('OrganizationSettingsPage by address', () => {
  beforeEach(() => orgQuery.mockClear());

  // The active ledger is in another organization, where they're a member.
  const elsewhere = (role: 'admin' | 'member') => ({
    user: { id: 1 },
    isDeploymentAdmin: false,
    activeOrganization: { uuid: 'org-2', name: 'Work' },
    activeTenant: { uuid: 'ledger-2', name: 'Office', organizationUuid: 'org-2', organizationName: 'Work' },
    tenants: [],
    switchTenant: vi.fn(),
    orgRole: 'member',
    organizations: [
      { uuid: 'org-1', name: 'Family', status: 'active', role },
      { uuid: 'org-2', name: 'Work', status: 'active', role: 'member' },
    ],
  });

  it('lets an admin of the organization in the address manage it', async () => {
    auth.current = elsewhere('admin');
    renderAt('/settings/organizations/org-1');
    expect(await screen.findByRole('heading', { level: 1, name: 'Family organization' })).toBeInTheDocument();
    expect(screen.queryByText('Access denied')).not.toBeInTheDocument();
    expect(orgQuery).toHaveBeenCalledWith('org-1');
  });

  // Back led to the Organizations console, which refuses anyone but a deployment admin.
  it('offers the way back to the Organizations console to a deployment admin only', async () => {
    auth.current = elsewhere('admin');
    const first = renderAt('/settings/organizations/org-1');
    await screen.findByRole('heading', { level: 1, name: 'Family organization' });
    expect(screen.queryByRole('button', { name: 'Go back' })).not.toBeInTheDocument();
    first.unmount();

    auth.current = { ...elsewhere('member'), isDeploymentAdmin: true };
    renderAt('/settings/organizations/org-1');
    await screen.findByRole('heading', { level: 1, name: 'Family organization' });
    expect(screen.getByRole('button', { name: 'Go back' })).toBeInTheDocument();
  });

  it("refuses a member of it, and doesn't ask for it", () => {
    auth.current = elsewhere('member');
    renderAt('/settings/organizations/org-1');
    expect(screen.getByText('Access denied')).toBeInTheDocument();
    expect(orgQuery).not.toHaveBeenCalledWith('org-1');
  });
});
