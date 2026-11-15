import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { mockApi, apiError, type ApiRoute } from '../../../test/apiServer';
import { backupStatus, settingsAction } from '../../../test/fixtures';
import BackupScheduleSection from '../BackupScheduleSection';

/**
 * The automatic backups: saving the schedule (only what changed), and the switch that starts
 * and stops the scheduler.
 */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

const setting = (value: string | null) => ({ value, type: 'string', description: null });
const settings = (enabled: 'true' | 'false') => ({
  settings: {
    backup_enabled: setting(enabled),
    backup_time: setting('03:00'),
    backup_frequency_days: setting('7'),
    backup_retention_days: setting(null),
  },
});

const renderSection = (routes: Record<string, ApiRoute> = {}) => {
  const api = mockApi({
    'GET /backup/status': backupStatus(),
    'GET /backup/settings': settings('false'),
    'POST /backup/settings': settingsAction(),
    'POST /backup/scheduler/start': settingsAction('Started'),
    'POST /backup/scheduler/stop': settingsAction('Stopped'),
    ...routes,
  });
  renderWithProviders(<Theme><BackupScheduleSection keyMode="age" /></Theme>);
  return api;
};

describe('BackupScheduleSection', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it('shows the schedule as stored, and the default where nothing is', async () => {
    renderSection();
    expect(await screen.findByLabelText('Backup time')).toHaveValue('03:00');
    expect(screen.getByLabelText('Backup frequency (days)')).toHaveValue(7);
    expect(screen.getByLabelText('Backup retention (days)')).toHaveValue(90);
    expect(await screen.findByText('Stopped')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /Enable automatic backups/ })).not.toBeChecked();
  });

  it('saves only the settings that were changed, then reads them again', async () => {
    const api = renderSection();
    fireEvent.change(await screen.findByLabelText('Backup time'), { target: { value: '04:15' } });
    fireEvent.change(screen.getByLabelText('Backup retention (days)'), { target: { value: '30' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Settings saved successfully'));
    expect(api.calls('POST /backup/settings')).toHaveLength(1);
    expect(api.calls('POST /backup/settings')[0].body).toEqual({ settings: { backup_time: '04:15', backup_retention_days: '30' } });
    await waitFor(() => expect(api.calls('GET /backup/settings').length).toBeGreaterThan(1));
    // Saving the schedule doesn't start or stop anything.
    expect(api.calls('POST /backup/scheduler/start')).toHaveLength(0);
    expect(api.calls('POST /backup/scheduler/stop')).toHaveLength(0);
  });

  it("shows the server's reason when a save is refused", async () => {
    renderSection({ 'POST /backup/settings': apiError(400, 'backup_frequency_days must be between 1 and 365', 'VALIDATION_ERROR') });
    fireEvent.change(await screen.findByLabelText('Backup frequency (days)'), { target: { value: '400' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('backup_frequency_days must be between 1 and 365'));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('turns automatic backups on by starting the scheduler', async () => {
    const api = renderSection();
    await userEvent.click(await screen.findByRole('switch', { name: /Enable automatic backups/ }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Automatic backup enabled and scheduler started'));
    expect(api.calls('POST /backup/scheduler/start')).toHaveLength(1);
    expect(api.calls('POST /backup/scheduler/stop')).toHaveLength(0);
    expect(api.calls('POST /backup/settings')).toHaveLength(0);
  });

  it('turns them off by stopping it', async () => {
    const api = renderSection({
      'GET /backup/status': backupStatus({ enabled: true, running: true }),
      'GET /backup/settings': settings('true'),
    });
    const toggle = await screen.findByRole('switch', { name: /Enable automatic backups/ });
    await waitFor(() => expect(toggle).toBeChecked());
    await userEvent.click(toggle);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Automatic backup disabled and scheduler stopped'));
    expect(api.calls('POST /backup/scheduler/stop')).toHaveLength(1);
    expect(api.calls('POST /backup/scheduler/start')).toHaveLength(0);
  });

  it('says so when the scheduler could not be changed', async () => {
    renderSection({ 'POST /backup/scheduler/start': apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    await userEvent.click(await screen.findByRole('switch', { name: /Enable automatic backups/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to update automatic backup'));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('says when backups are waiting for a key, unless the page already has', async () => {
    renderSection({ 'GET /backup/status': backupStatus({ enabled: true, waitingForBackupKey: true }) });
    expect(await screen.findByText('Waiting for a backup key')).toBeInTheDocument();
    expect(screen.getByText(/there is none\s+yet/)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /Enable automatic backups/ })).toBeChecked();
  });

  it('says when the last automatic backup failed', async () => {
    renderSection({ 'GET /backup/status': backupStatus({ lastRunOutcome: 'failed', lastRunFinishedAt: '2026-10-01T12:00:00.000Z' }) });
    expect(await screen.findByText(/The last automatic backup failed/)).toBeInTheDocument();
  });
});
