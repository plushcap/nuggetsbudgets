import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import OrgSimpleFinConnectionCard from '../OrgSimpleFinConnectionCard';

/**
 * The Bank connection page's last section: the organization's one SimpleFin connection.
 * A setup token connects it, a new one replaces the stored credential, and Disconnect
 * (asked twice) removes it. The API functions are stubbed.
 */

const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

const api = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), remove: vi.fn() }));
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    getOrgSimpleFinConnection: (uuid: string) => api.get(uuid),
    saveOrgSimpleFinConnection: (uuid: string, input: unknown) => api.save(uuid, input),
    deleteOrgSimpleFinConnection: (uuid: string) => api.remove(uuid),
  };
});

const ORG = '018f0000-0000-7000-8000-00000000000a';
const CONNECTION = {
  uuid: '018f0000-0000-7000-8000-0000000000c1',
  label: null,
  status: 'active',
  lastSyncedAt: null,
  createdAt: '2026-10-01T12:00:00.000Z',
  mappedAccountCount: 3,
};

const renderCard = () =>
  renderWithProviders(
    <Theme>
      <OrgSimpleFinConnectionCard orgUuid={ORG} extraActions={<button type="button">Test connection</button>} />
    </Theme>,
  );
const section = () => screen.getByRole('region', { name: 'Connection' });
const token = () => screen.getByLabelText('SimpleFin setup token');

beforeEach(() => {
  vi.clearAllMocks();
  api.save.mockResolvedValue(CONNECTION);
  api.remove.mockResolvedValue({ success: true });
});

describe('OrgSimpleFinConnectionCard', () => {
  it('connects with a setup token when there is no connection, and offers nothing to disconnect', async () => {
    api.get.mockResolvedValue(null);
    renderCard();

    const connect = await screen.findByRole('button', { name: 'Connect' });
    expect(connect).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    // The page's own button sits at the section's foot.
    expect(within(section()).getByRole('button', { name: 'Test connection' })).toBeInTheDocument();

    fireEvent.change(token(), { target: { value: '  claim-token  ' } });
    fireEvent.click(connect);
    await waitFor(() => expect(api.save).toHaveBeenCalledWith(ORG, { setupToken: 'claim-token' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('SimpleFin connection saved'));
    expect(token()).toHaveValue('');
  });

  it('shows the connection it has, and replaces its credential with a new token', async () => {
    api.get.mockResolvedValue(CONNECTION);
    renderCard();

    expect(await screen.findByText('Active')).toBeInTheDocument();
    expect(section()).toHaveTextContent('3 across the organization’s ledgers');
    expect(section()).toHaveTextContent('Never');
    expect(section()).toHaveTextContent('Disconnecting stops all imports for this organization.');

    fireEvent.change(token(), { target: { value: 'new-claim-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(api.save).toHaveBeenCalledWith(ORG, { setupToken: 'new-claim-token' }));
    expect(api.remove).not.toHaveBeenCalled();
  });

  it('disconnects only once the admin confirms', async () => {
    api.get.mockResolvedValue(CONNECTION);
    renderCard();

    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    const asked = await screen.findByRole('alertdialog');
    expect(asked).toHaveTextContent('unlinks every account mapped to it across all ledgers');
    fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.remove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(ORG));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('SimpleFin connection removed'));
  });

  it("says the server's reason when a token is refused", async () => {
    api.get.mockResolvedValue(null);
    api.save.mockRejectedValue(new Error('That setup token has already been used.'));
    renderCard();

    fireEvent.change(await screen.findByLabelText('SimpleFin setup token'), { target: { value: 'used-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('That setup token has already been used.'));
    // What was pasted stays, to be corrected.
    expect(token()).toHaveValue('used-token');
  });
});
