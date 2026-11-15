import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import TenantSettingsPage from '../TenantSettingsPage';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

const tenant = vi.hoisted(() => ({
  uuid: 'ledger-1',
  name: 'Household',
  status: 'active',
  organization: { uuid: 'org-1', name: 'Family' },
  memberCount: 1,
  balanceAdjustmentMerchant: null as { uuid: string; name: string } | null,
}));
const mutations = vi.hoisted(() => ({ rename: vi.fn(), setMerchant: vi.fn() }));
vi.mock('../../hooks/queries/tenants', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useCurrentTenantQuery: () => ({ data: tenant, isLoading: false, error: null }),
    useTenantMembersQuery: () => ({ data: [], isLoading: false }),
    useRenameTenantMutation: () => ({ mutateAsync: mutations.rename, isPending: false }),
    useAddTenantMemberMutation: mutation,
    useSetTenantMemberAdminMutation: mutation,
    useSetTenantMemberFlagsMutation: mutation,
    useRemoveTenantMemberMutation: mutation,
    useSetBalanceAdjustmentMerchantMutation: () => ({ mutateAsync: mutations.setMerchant, isPending: false }),
  };
});
vi.mock('../../hooks/queries/referenceData', () => ({ useMerchantsQuery: () => ({ data: [] }) }));
// Each has its own tests; here they only show what the page hands them.
vi.mock('../../components/MembershipManager', () => ({
  default: ({ canManage, addControl }: { canManage: boolean; addControl: import('react').ReactNode }) => (
    <div>
      <p>Members table</p>
      {canManage && addControl}
    </div>
  ),
}));
vi.mock('../../components/AddLedgerMemberForm', () => ({ default: () => <p>Add a member form</p> }));
vi.mock('../../components/RadixMerchantSelector', () => ({ default: () => 'Merchant picker' }));

const auth = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth.current }));

const signedIn = (tenantRole: 'admin' | 'member') => ({
  user: { uuid: 'user-1' },
  activeTenant: { uuid: 'ledger-1', name: 'Household', organizationUuid: 'org-1', organizationName: 'Family' },
  tenantRole,
  orgRole: 'member',
  isDeploymentAdmin: false,
});

const renderPage = () => renderWithProviders(<Theme><TenantSettingsPage /></Theme>, { route: '/settings/ledger' });

describe('TenantSettingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tenant.balanceAdjustmentMerchant = null;
    mutations.rename.mockResolvedValue({});
  });

  it('names the ledger and its organization under the menu’s title', () => {
    auth.current = signedIn('admin');
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Ledger & members' })).toBeInTheDocument();
    expect(screen.getByText('The Household ledger, in the Family organization.')).toBeInTheDocument();
  });

  it('lets an admin rename the ledger, once the name has changed', async () => {
    auth.current = signedIn('admin');
    const user = userEvent.setup();
    renderPage();
    const name = screen.getByLabelText('Name');
    expect(name).toHaveValue('Household');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    await user.clear(name);
    await user.type(name, '  Home  ');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mutations.rename).toHaveBeenCalledWith('Home'));
    expect(toast.success).toHaveBeenCalledWith('Ledger renamed');
    expect(screen.getByText('Add a member form')).toBeInTheDocument();
    expect(screen.getByText('Merchant picker')).toBeInTheDocument();
  });

  it('shows a member the name and the merchant without a way to change them or add anyone', () => {
    auth.current = signedIn('member');
    tenant.balanceAdjustmentMerchant = { uuid: 'merchant-1', name: 'Adjustments' };
    renderPage();
    expect(screen.getByText('Household')).toBeInTheDocument();
    expect(screen.getByText('Adjustments')).toBeInTheDocument();
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.queryByText('Merchant picker')).not.toBeInTheDocument();
    expect(screen.getByText('Members table')).toBeInTheDocument();
    expect(screen.queryByText('Add a member form')).not.toBeInTheDocument();
  });

  it('says so when no ledger is chosen', () => {
    auth.current = { ...signedIn('admin'), activeTenant: null };
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Ledger & members' })).toBeInTheDocument();
    expect(screen.getByText('No ledger selected')).toBeInTheDocument();
  });
});
