import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import NotificationSettingsPage from '../NotificationSettingsPage';

const api = vi.hoisted(() => ({ status: vi.fn(), settings: vi.fn(), history: vi.fn() }));
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    getNotificationStatus: () => api.status(),
    getNotificationSettings: () => api.settings(),
    getNotificationHistory: () => api.history(),
  };
});

const HOME = { id: 1, uuid: 'tenant-1', name: 'Home' };
const auth = vi.hoisted(() => ({ isDeploymentAdmin: false, activeTenant: null as unknown }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const renderPage = () => renderWithProviders(<Theme><NotificationSettingsPage /></Theme>, { route: '/settings/notifications' });

describe('NotificationSettingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.isDeploymentAdmin = false;
    auth.activeTenant = HOME;
    api.status.mockResolvedValue({
      configured: true,
      enabled: true,
      scheduler: { running: true, shuttingDown: false, hasRunningOperations: false, settings: {} },
      queue: { pending: 0, processing: 0, sent: 3, failed: 0 },
    });
    api.settings.mockResolvedValue({ settings: {}, passwordConfigured: false });
    api.history.mockResolvedValue({ notifications: [], pagination: { page: 1, totalPages: 1 } });
  });

  /** The status band's figure under `label`. */
  const figure = (label: string) => within(screen.getByRole('group', { name: 'Email delivery status' })).getByText(label).parentElement;

  it("doesn't show or ask for the deployment's email settings unless you're a deployment admin", () => {
    renderPage();
    expect(screen.getByText('Deployment admins only')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'SMTP server' })).not.toBeInTheDocument();
    expect(api.status).not.toHaveBeenCalled();
    expect(api.settings).not.toHaveBeenCalled();
    expect(api.history).not.toHaveBeenCalled();
  });

  it('shows a deployment admin the settings, scheduler and history', async () => {
    auth.isDeploymentAdmin = true;
    renderPage();
    expect(await screen.findByRole('heading', { name: 'SMTP server' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Send a test' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Scheduler' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Recent emails' })).toBeInTheDocument();
    expect(screen.queryByText('Deployment admins only')).not.toBeInTheDocument();
  });

  it('sums up delivery first: whether it is sending, what is queued and what failed', async () => {
    auth.isDeploymentAdmin = true;
    api.status.mockResolvedValue({
      configured: true,
      enabled: true,
      scheduler: { running: true, shuttingDown: false, hasRunningOperations: false, settings: null },
      queue: { pending: 4, processing: 1, sent: 12, failed: 2, total: 19 },
    });
    api.settings.mockResolvedValue({
      settings: { notification_smtp_host: { value: 'smtp.example.com', type: 'string', description: null } },
      passwordConfigured: true,
    });
    renderPage();
    await screen.findByRole('heading', { name: 'SMTP server' });
    expect(figure('Status')).toHaveTextContent('Sending');
    expect(figure('Status')).toHaveTextContent('smtp.example.com');
    expect(figure('Queued')).toHaveTextContent('4');
    expect(figure('Queued')).toHaveTextContent('1 sending now');
    expect(figure('Failed (7 days)')).toHaveTextContent('2');
    expect(figure('Failed (7 days)')).toHaveTextContent('12 sent in the same week');
  });

  it('says when email is not set up, and when the scheduler is stopped', async () => {
    auth.isDeploymentAdmin = true;
    const queue = { pending: 0, processing: 0, sent: 0, failed: 0, total: 0 };
    api.status.mockResolvedValue({ configured: false, enabled: true, scheduler: { running: true, shuttingDown: false, hasRunningOperations: false, settings: null }, queue });
    const { unmount } = renderPage();
    await screen.findByRole('heading', { name: 'SMTP server' });
    expect(figure('Status')).toHaveTextContent('Not set up');
    unmount();

    api.status.mockResolvedValue({ configured: true, enabled: true, scheduler: { running: false, shuttingDown: false, hasRunningOperations: false, settings: null }, queue });
    renderPage();
    await screen.findByRole('heading', { name: 'SMTP server' });
    expect(figure('Status')).toHaveTextContent('Stopped');
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
  });

  // The stored password is never fetched: the field is empty whether one is set or not.
  it('never shows the stored SMTP password', async () => {
    auth.isDeploymentAdmin = true;
    api.settings.mockResolvedValue({ settings: {}, passwordConfigured: true });
    renderPage();
    const password = await screen.findByLabelText('Password');
    expect(password).toHaveValue('');
    expect(password).toHaveAttribute('type', 'password');
    expect(screen.getByText('A password is set. Leave blank to keep it.')).toBeInTheDocument();
  });

  it("opens without a ledger, for a deployment admin who has none, and leaves the ledger's history out", async () => {
    auth.isDeploymentAdmin = true;
    auth.activeTenant = null;
    renderPage();
    expect(await screen.findByRole('heading', { name: 'SMTP server' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Scheduler' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Recent emails' })).not.toBeInTheDocument();
    expect(api.history).not.toHaveBeenCalled();
  });

  it("says why a notification hasn't gone: waiting for email, or why it failed", async () => {
    auth.isDeploymentAdmin = true;
    const row = (id: number, status: string, error_message: string | null) => ({
      id, uuid: `n-${id}`, user_email: 'pat@example.com', user_name: 'Pat', notification_type: 'budget_item',
      status, sent_at: null, failed_at: null, error_message, retry_count: 0, created_at: '2026-11-04T12:00:00.000Z',
    });
    api.history.mockResolvedValue({
      notifications: [
        row(1, 'pending', 'Waiting for email to be set up'),
        row(2, 'failed', "Not sent: email wasn't set up in time"),
        // A sent one's old reason (cleared when it goes, but never shown).
        row(3, 'sent', 'An earlier attempt failed'),
      ],
      pagination: { page: 1, totalPages: 1 },
    });
    renderPage();
    expect(await screen.findByText('Waiting for email to be set up')).toBeInTheDocument();
    expect(screen.getByText("Not sent: email wasn't set up in time")).toBeInTheDocument();
    expect(screen.queryByText('An earlier attempt failed')).not.toBeInTheDocument();
  });
});
