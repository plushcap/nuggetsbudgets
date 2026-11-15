import type React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, apiError, type ApiRoute } from '../../test/apiServer';
import { importSettings, settingsAction } from '../../test/fixtures';
import ImportSettingsPage from '../ImportSettingsPage';

/**
 * What the bank-connection page writes, at the network edge: saving the ledger's import
 * settings (only what changed), turning automatic import on and off, a manual sync and the
 * connection test. The page runs its real hooks; the test reads its requests.
 */

const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ orgRole: 'admin', isDeploymentAdmin: false, activeOrganization: { uuid: 'org-1', name: 'Family' } }),
}));
vi.mock('../../components/OrgSimpleFinConnectionCard', () => ({
  CONNECTION_SECTION_ID: 'simplefin-connection',
  default: ({ extraActions }: { extraActions?: React.ReactNode }) => <div>{extraActions}</div>,
}));

const STORED = {
  import_enabled: 'false',
  import_manual_sync_enabled: 'true',
  import_sync_time: '02:00',
  import_sync_frequency: 'daily',
  import_days_back: '30',
  import_user_id: '7',
} as const;

const status = (enabled = false) => ({
  configured: true,
  connected: true,
  provider: 'simplefin',
  settings: {},
  scheduler: { enabled, running: enabled, nextSyncTime: null, lastAutomaticSync: null },
});

function open(routes: Record<string, ApiRoute> = {}) {
  const api = mockApi({
    'GET /import/settings': importSettings(STORED),
    'GET /import/status': status(),
    'GET /import/users': { success: true, users: [{ id: 7, first_name: 'Pat', last_name: 'Smith', email: 'pat@example.com' }] },
    'GET /import/sync-log': { success: true, syncLogs: [], pagination: { limit: 1, offset: 0, total: 0 }, counts: { total: 0, completed: 0, failed: 0 }, statuses: [], triggers: [] },
    ...routes,
  });
  renderWithProviders(<Theme><ImportSettingsPage /></Theme>, { route: '/settings/import-settings' });
  return api;
}

const save = async () => userEvent.click(screen.getByRole('button', { name: 'Save' }));

describe('ImportSettingsPage writes', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it('saves only the settings that were changed, with what was entered', async () => {
    const api = open({ 'POST /import/settings': settingsAction() });
    const time = await screen.findByLabelText('Sync time');
    expect(time).toHaveValue('02:00');
    fireEvent.change(time, { target: { value: '06:30' } });
    const days = screen.getByLabelText('History to import (days)');
    expect(days).toHaveValue(30);
    fireEvent.change(days, { target: { value: '90' } });
    await userEvent.click(screen.getByRole('switch', { name: /Allow manual sync/ }));
    await save();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Settings saved successfully'));
    expect(api.calls('POST /import/settings')).toHaveLength(1);
    // The frequency, the import user and automatic import weren't touched: they aren't sent.
    expect(api.calls('POST /import/settings')[0].body).toEqual({
      settings: { import_sync_time: '06:30', import_days_back: '90', import_manual_sync_enabled: 'false' },
    });
    // The page reads the settings and the status again afterwards.
    await waitFor(() => expect(api.calls('GET /import/settings').length).toBeGreaterThan(1));
  });

  it('sends an emptied history as empty, and nothing else when nothing else changed', async () => {
    const api = open({ 'POST /import/settings': settingsAction() });
    fireEvent.change(await screen.findByLabelText('History to import (days)'), { target: { value: '' } });
    await save();
    await waitFor(() => expect(api.calls('POST /import/settings')).toHaveLength(1));
    expect(api.calls('POST /import/settings')[0].body).toEqual({ settings: { import_days_back: '' } });
  });

  it('keeps a history outside 1 to 180 days out of the field', async () => {
    const api = open({ 'POST /import/settings': settingsAction() });
    const days = await screen.findByLabelText('History to import (days)');
    fireEvent.change(days, { target: { value: '181' } });
    expect(days).toHaveValue(30);
    await save();
    await waitFor(() => expect(api.calls('POST /import/settings')).toHaveLength(1));
    expect(api.calls('POST /import/settings')[0].body).toEqual({ settings: {} });
  });

  it("shows the server's reason when a save is refused", async () => {
    open({ 'POST /import/settings': apiError(400, 'import_sync_time: Must be a time of day (HH:MM)', 'VALIDATION_ERROR') });
    fireEvent.change(await screen.findByLabelText('Sync time'), { target: { value: '06:30' } });
    await save();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('import_sync_time: Must be a time of day (HH:MM)'));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('turns automatic import on at once, through the scheduler and not a save', async () => {
    const api = open({
      'POST /import/scheduler/start': { success: true, running: true, message: 'Started' },
      'POST /import/scheduler/stop': { success: true, running: false, message: 'Stopped' },
      'POST /import/settings': settingsAction(),
    });
    await userEvent.click(await screen.findByRole('switch', { name: /Automatic import/ }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Automatic import enabled and scheduler started'));
    expect(api.calls('POST /import/scheduler/start')).toHaveLength(1);
    expect(api.calls('POST /import/scheduler/stop')).toHaveLength(0);
    expect(api.calls('POST /import/settings')).toHaveLength(0);
  });

  it('turns automatic import off by stopping the scheduler', async () => {
    const api = open({
      'GET /import/settings': importSettings({ ...STORED, import_enabled: 'true' }),
      'GET /import/status': status(true),
      'POST /import/scheduler/start': { success: true, running: true, message: 'Started' },
      'POST /import/scheduler/stop': { success: true, running: false, message: 'Stopped' },
    });
    const toggle = await screen.findByRole('switch', { name: /Automatic import/ });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Automatic import disabled and scheduler stopped'));
    expect(api.calls('POST /import/scheduler/stop')).toHaveLength(1);
    expect(api.calls('POST /import/scheduler/start')).toHaveLength(0);
  });

  it('says so when automatic import could not be changed', async () => {
    open({ 'POST /import/scheduler/start': apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    await userEvent.click(await screen.findByRole('switch', { name: /Automatic import/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to update automatic import'));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('runs a manual sync and reads the status again', async () => {
    const api = open({ 'POST /import/sync': { success: true, status: 'completed', message: 'Sync completed' } });
    const button = await screen.findByRole('button', { name: 'Sync now' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(api.calls('POST /import/sync')).toHaveLength(1);
    await waitFor(() => expect(api.calls('GET /import/status').length).toBeGreaterThan(1));
  });

  it('tests the connection and says what it found', async () => {
    const api = open({
      'POST /import/test-sync': {
        success: true,
        message: 'ok',
        preview: {
          accountCount: 2,
          accounts: [
            { id: 'a', name: 'Checking', balance: '10.00', currency: 'USD', transactionCount: 4 },
            { id: 'b', name: 'Savings', balance: '20.00', currency: 'USD', transactionCount: 3 },
          ],
          errors: [],
        },
      },
    });
    const button = await screen.findByRole('button', { name: 'Test connection' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Connection test successful! Found 2 accounts with 7 transactions.')
    );
    expect(api.calls('POST /import/test-sync')).toHaveLength(1);
  });

  it('says so when the connection test fails', async () => {
    open({ 'POST /import/test-sync': apiError(502, 'SimpleFin did not answer', 'BAD_GATEWAY') });
    const button = await screen.findByRole('button', { name: 'Test connection' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Connection test failed'));
  });
});
