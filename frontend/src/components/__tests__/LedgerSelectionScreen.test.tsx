import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, apiError } from '../../test/apiServer';
import { uuidFor } from '../../test/fixtures';
import LedgerSelectionScreen from '../LedgerSelectionScreen';

/**
 * The screen someone with no active ledger gets: it opens their only ledger, lets them pick
 * among several, lets an organization admin create the first one, and otherwise says who can.
 */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

const switchTenant = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth.current }));

const ORG = uuidFor(1, 1);
const NEW_LEDGER = uuidFor(2, 9);
const ledger = (uuid: string, name: string, organizationName = 'Family', organizationUuid = ORG) => ({ uuid, name, organizationUuid, organizationName });
const as = (current: Record<string, unknown>) => {
  auth.current = { tenants: [], organizations: [], isDeploymentAdmin: false, switchTenant, ...current };
  renderWithProviders(<Theme><LedgerSelectionScreen /></Theme>);
};

describe('LedgerSelectionScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    switchTenant.mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('opens the only ledger someone has, without asking', async () => {
    as({ tenants: [ledger('ledger-1', 'Household')] });
    expect(screen.getByText('Opening your ledger…')).toBeInTheDocument();
    await waitFor(() => expect(switchTenant).toHaveBeenCalledWith('ledger-1'));
    expect(switchTenant).toHaveBeenCalledTimes(1);
  });

  it('lists several ledgers under their organizations and opens the one chosen', async () => {
    as({ tenants: [ledger('ledger-1', 'Household'), ledger('ledger-2', 'Shop', 'Work', 'org-2'), ledger('ledger-3', 'Allowance')] });
    expect(screen.getByRole('heading', { level: 1, name: 'Choose a ledger' })).toBeInTheDocument();
    expect(screen.getByText('Family')).toBeInTheDocument();
    expect(screen.getByText('Work')).toBeInTheDocument();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Household', 'Allowance', 'Shop']);
    expect(switchTenant).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Shop' }));
    expect(switchTenant).toHaveBeenCalledWith('ledger-2');
    expect(switchTenant).toHaveBeenCalledTimes(1);
  });

  it("creates an organization admin's first ledger with the name typed, then opens it", async () => {
    const api = mockApi({ 'POST /organizations/:uuid/tenants': { status: 201, body: { uuid: NEW_LEDGER } } });
    as({ organizations: [{ uuid: ORG, name: 'Family', role: 'admin' }] });
    await userEvent.type(screen.getByLabelText('Ledger name'), ' Household ');
    await userEvent.click(screen.getByRole('button', { name: 'Create ledger' }));
    await waitFor(() => expect(switchTenant).toHaveBeenCalledWith(NEW_LEDGER));
    const [request] = api.calls('POST /organizations/:uuid/tenants');
    expect(request.params.uuid).toBe(ORG);
    expect(request.body).toEqual({ name: 'Household' });
  });

  it('asks for a name before creating anything', async () => {
    const api = mockApi({ 'POST /organizations/:uuid/tenants': { status: 201, body: { uuid: NEW_LEDGER } } });
    as({ organizations: [{ uuid: ORG, name: 'Family', role: 'admin' }] });
    await userEvent.click(screen.getByRole('button', { name: 'Create ledger' }));
    expect(toast.error).toHaveBeenCalledWith('Enter a name for the ledger');
    expect(api.requests).toHaveLength(0);
    expect(switchTenant).not.toHaveBeenCalled();
  });

  it("shows the server's reason when the ledger is refused, and lets them try again", async () => {
    mockApi({ 'POST /organizations/:uuid/tenants': apiError(409, 'A ledger with that name already exists', 'CONFLICT') });
    as({ organizations: [{ uuid: ORG, name: 'Family', role: 'admin' }] });
    await userEvent.type(screen.getByLabelText('Ledger name'), 'Household');
    await userEvent.click(screen.getByRole('button', { name: 'Create ledger' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('A ledger with that name already exists'));
    expect(switchTenant).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create ledger' })).toBeEnabled());
  });

  it('sends a deployment admin with no organization to the Organizations console', () => {
    as({ isDeploymentAdmin: true });
    expect(screen.getByRole('link', { name: /Open Organizations console/ })).toHaveAttribute('href', '/settings/organizations');
    expect(screen.queryByLabelText('Ledger name')).not.toBeInTheDocument();
  });

  it('tells a member of no ledger to ask an administrator', () => {
    as({ organizations: [{ uuid: ORG, name: 'Family', role: 'member' }] });
    expect(screen.getByRole('heading', { level: 1, name: 'No ledger yet' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create ledger' })).not.toBeInTheDocument();
  });
});
