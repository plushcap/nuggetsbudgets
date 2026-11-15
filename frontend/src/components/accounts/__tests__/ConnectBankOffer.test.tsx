import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import ConnectBankOffer from '../ConnectBankOffer';

/**
 * The step offered after creating an account. It shows only to someone who can take it, and
 * asks the server nothing for anyone else.
 */

const auth = vi.hoisted(() => ({
  current: {
    orgRole: 'admin' as string | null,
    isDeploymentAdmin: false,
    activeOrganization: { uuid: 'org-1', name: 'An organization' } as { uuid: string; name: string } | null,
  },
}));
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => auth.current }));

type Answer = { isSuccess: boolean; data?: unknown };
const connectionQuery = vi.hoisted(() => vi.fn());
vi.mock('../../../hooks/queries/organizations', () => ({
  useOrgSimpleFinConnectionQuery: (uuid: string | undefined, options: unknown) => connectionQuery(uuid, options) as Answer,
}));

const connection = (status: string) => ({
  uuid: '0193a1b2-0000-7000-8000-000000000001', label: null, status, lastSyncedAt: null, createdAt: '2026-11-01T00:00:00.000Z', mappedAccountCount: 0,
});
const account = { uuid: 'acc-9', name: 'Rainy day', import_account_id: null as string | null, close_account: false };
const onDismiss = vi.fn();
const renderOffer = (over: Partial<typeof account> = {}) =>
  renderWithProviders(<Theme><ConnectBankOffer account={{ ...account, ...over }} onDismiss={onDismiss} /></Theme>);

beforeEach(() => {
  auth.current = { orgRole: 'admin', isDeploymentAdmin: false, activeOrganization: { uuid: 'org-1', name: 'An organization' } };
  onDismiss.mockReset();
  connectionQuery.mockReset().mockReturnValue({ isSuccess: true, data: connection('active') });
});

const asked = () => (connectionQuery.mock.lastCall![1] as { enabled: boolean }).enabled;

describe('ConnectBankOffer', () => {
  it('offers an organization admin the bank accounts page, with the account chosen', async () => {
    renderOffer();
    expect(screen.getByRole('note')).toHaveTextContent('Connect this account to your bank');
    expect(screen.getByRole('link', { name: 'Choose its bank account' })).toHaveAttribute('href', '/import/simplefin-accounts?account=acc-9');
    expect(connectionQuery).toHaveBeenLastCalledWith('org-1', expect.objectContaining({ enabled: true, meta: { suppressErrorToast: true } }));
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('offers a deployment admin the same', () => {
    auth.current = { ...auth.current, orgRole: null, isDeploymentAdmin: true };
    renderOffer();
    expect(screen.getByRole('link', { name: 'Choose its bank account' })).toBeInTheDocument();
  });

  it.each([['member'], ['viewer'], [null]])('shows a %s nothing, and asks the server nothing', (orgRole) => {
    auth.current = { ...auth.current, orgRole };
    renderOffer();
    expect(screen.queryByText(/bank/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(asked()).toBe(false);
  });

  it('with no connection, points an admin to setting one up, quietly', () => {
    connectionQuery.mockReturnValue({ isSuccess: true, data: null });
    renderOffer();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'set up a bank connection' })).toHaveAttribute('href', '/settings/import-settings');
  });

  it.each([['error'], ['disconnected']])('with a connection in %s, points to the connection, not to mapping', (status) => {
    connectionQuery.mockReturnValue({ isSuccess: true, data: connection(status) });
    renderOffer();
    expect(screen.queryByRole('link', { name: 'Choose its bank account' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Check the bank connection' })).toHaveAttribute('href', '/settings/import-settings');
  });

  it('shows nothing while the connection loads, or when it could not be read', () => {
    connectionQuery.mockReturnValue({ isSuccess: false });
    renderOffer();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it.each([
    ['a bank account feeds already', { import_account_id: 'ACT-1' }],
    ['is closed', { close_account: true }],
  ])('shows nothing for an account that %s', (_why, over) => {
    renderOffer(over);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(asked()).toBe(false);
  });

  it('shows nothing without an active organization', () => {
    auth.current = { ...auth.current, activeOrganization: null };
    connectionQuery.mockReturnValue({ isSuccess: false });
    renderOffer();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(asked()).toBe(false);
  });
});
