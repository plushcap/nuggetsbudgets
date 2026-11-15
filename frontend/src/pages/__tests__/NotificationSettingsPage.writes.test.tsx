import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiErrorFrom } from '../../services/api/base';
import NotificationSettingsPage from '../NotificationSettingsPage';

/**
 * What the email-delivery page writes: the SMTP settings (only what changed, and the password
 * only when one was typed), the scheduler's start, stop and restart, a test email, and
 * clearing the ledger's history behind a confirmation, and sending a failed email again.
 */

const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

const api = vi.hoisted(() => ({
  status: vi.fn(),
  settings: vi.fn(),
  history: vi.fn(),
  update: vi.fn(),
  scheduler: vi.fn(),
  clear: vi.fn(),
  test: vi.fn(),
  retry: vi.fn(),
}));
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    getNotificationStatus: () => api.status(),
    getNotificationSettings: () => api.settings(),
    getNotificationHistory: () => api.history(),
    updateNotificationSettings: (settings: unknown) => api.update(settings),
    notificationSchedulerAction: (action: unknown) => api.scheduler(action),
    clearNotificationHistory: () => api.clear(),
    sendTestNotification: (body: unknown) => api.test(body),
    retryNotification: (uuid: unknown) => api.retry(uuid),
  };
});

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ isDeploymentAdmin: true, activeTenant: { id: 1, uuid: 'tenant-1', name: 'Home' } }),
}));

/** A refusal as the API helpers throw it: the server's answer, with its reason. */
const refusal = (status: number, reason: string, code: string) =>
  apiErrorFrom(new Response(null, { status }), { error: reason, message: reason, code });

const setting = (value: string) => ({ value, type: 'string', description: null });
const status = (running: boolean) => ({
  configured: true,
  enabled: true,
  scheduler: { running, shuttingDown: false, hasRunningOperations: false, settings: null },
  queue: { pending: 0, processing: 0, sent: 3, failed: 0, total: 3 },
});

const renderPage = async () => {
  renderWithProviders(<Theme><NotificationSettingsPage /></Theme>, { route: '/settings/notifications' });
  await screen.findByRole('heading', { name: 'SMTP server' });
  return userEvent.setup();
};

/** The button `name` in the section headed `heading`. */
const sectionButton = (heading: string, name: string) => {
  let node: HTMLElement | null = screen.getByRole('heading', { name: heading });
  while (node && !within(node).queryByRole('button', { name })) node = node.parentElement;
  if (!node) throw new Error(`no ${name} button under ${heading}`);
  return within(node).getByRole('button', { name });
};

describe('NotificationSettingsPage writes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.status.mockResolvedValue(status(true));
    api.settings.mockResolvedValue({
      settings: {
        notification_smtp_host: setting('smtp.example.com'),
        notification_smtp_port: setting('587'),
        notification_smtp_username: setting('mailer'),
        notification_email_from_address: setting('nuggets@example.com'),
        notification_email_from_name: setting('Nuggets'),
      },
      passwordConfigured: true,
    });
    api.history.mockResolvedValue({ notifications: [], pagination: { page: 1, limit: 20, totalPages: 1, totalCount: 0 } });
    api.update.mockResolvedValue({ success: true, message: 'saved' });
    api.scheduler.mockResolvedValue({ success: true, message: 'ok' });
    api.clear.mockResolvedValue({ success: true, message: 'History cleared' });
    api.test.mockResolvedValue({ success: true, message: 'sent' });
  });
  afterEach(() => vi.restoreAllMocks());

  it('saves only the settings that were changed, and never an empty password', async () => {
    const user = await renderPage();
    const host = screen.getByLabelText('Host');
    expect(host).toHaveValue('smtp.example.com');
    await user.clear(host);
    await user.type(host, 'mail.example.org');
    // The stored password isn't shown, and an empty field keeps it.
    expect(screen.getByLabelText('Password')).toHaveValue('');
    await user.click(sectionButton('SMTP server', 'Save'));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Settings saved successfully'));
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(api.update).toHaveBeenCalledWith({ notification_smtp_host: 'mail.example.org' });
  });

  it('sends a new password only when one was typed, then empties the field', async () => {
    const user = await renderPage();
    const password = screen.getByLabelText('Password');
    await user.type(password, 'a new one');
    await user.click(sectionButton('SMTP server', 'Save'));

    await waitFor(() => expect(api.update).toHaveBeenCalledWith({ notification_smtp_password: 'a new one' }));
    await waitFor(() => expect(password).toHaveValue(''));
  });

  it('sends a setting that was emptied as empty', async () => {
    const user = await renderPage();
    await user.clear(screen.getByLabelText('From name'));
    await user.click(sectionButton('SMTP server', 'Save'));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith({ notification_email_from_name: '' }));
  });

  it("shows the server's reason when a save is refused, and keeps the typed password", async () => {
    api.update.mockRejectedValue(refusal(400, 'notification_smtp_port: must be a whole number', 'VALIDATION_ERROR'));
    const user = await renderPage();
    await user.type(screen.getByLabelText('Password'), 'kept');
    await user.click(sectionButton('SMTP server', 'Save'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('notification_smtp_port: must be a whole number'));
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Password')).toHaveValue('kept');
  });

  it('stops and restarts a running scheduler, each as itself, and offers no start', async () => {
    const user = await renderPage();
    expect(sectionButton('Scheduler', 'Start')).toBeDisabled();
    await user.click(sectionButton('Scheduler', 'Stop'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Notification scheduler stopped successfully'));
    expect(api.scheduler.mock.calls).toEqual([['stop']]);
    await user.click(sectionButton('Scheduler', 'Restart'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Notification scheduler restarted successfully'));
    expect(api.scheduler.mock.calls).toEqual([['stop'], ['restart']]);
  });

  it('starts a stopped scheduler, and offers no stop', async () => {
    api.status.mockResolvedValue(status(false));
    const user = await renderPage();
    expect(sectionButton('Scheduler', 'Stop')).toBeDisabled();
    await user.click(sectionButton('Scheduler', 'Start'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Notification scheduler started successfully'));
    expect(api.scheduler.mock.calls).toEqual([['start']]);
  });

  it('says so when the scheduler could not be changed', async () => {
    api.scheduler.mockRejectedValue(new Error('nope'));
    const user = await renderPage();
    await user.click(sectionButton('Scheduler', 'Restart'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to restart scheduler'));
  });

  it('sends a test of the chosen template to the address typed, then empties it', async () => {
    const user = await renderPage();
    const send = sectionButton('Send a test', 'Send test');
    expect(send).toBeDisabled();
    const recipient = screen.getByLabelText('Recipient');
    await user.type(recipient, 'pat@example.com');
    await user.click(screen.getByRole('radio', { name: 'Budget alert' }));
    await user.click(send);
    await waitFor(() => expect(api.test).toHaveBeenCalledWith({ recipient: 'pat@example.com', templateType: 'budget-overspending' }));
    expect(toast.success).toHaveBeenCalledWith('Test email sent to pat@example.com');
    await waitFor(() => expect(recipient).toHaveValue(''));
  });

  it('previews the chosen template in a new tab', async () => {
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
    const user = await renderPage();
    await user.click(sectionButton('Send a test', 'Preview'));
    expect(opened).toHaveBeenCalledWith('/api/admin/notifications/preview/transaction-review', '_blank');
  });

  it("shows why a test email wasn't sent, and keeps the address", async () => {
    api.test.mockRejectedValue(refusal(409, 'Email is not set up', 'EMAIL_NOT_CONFIGURED'));
    const user = await renderPage();
    await user.type(screen.getByLabelText('Recipient'), 'pat@example.com');
    await user.click(sectionButton('Send a test', 'Send test'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Email is not set up'));
    expect(screen.getByLabelText('Recipient')).toHaveValue('pat@example.com');
  });

  it("clears the ledger's history only once confirmed", async () => {
    api.history.mockResolvedValue({
      notifications: [
        { id: 1, user_name: 'Pat Smith', user_email: 'pat@example.com', notification_type: 'transaction_review', status: 'sent', error_message: null, created_at: '2026-10-01T12:00:00.000Z', retry_count: 0 },
      ],
      pagination: { page: 1, limit: 20, totalPages: 1, totalCount: 1 },
    });
    const user = await renderPage();
    const clear = await screen.findByRole('button', { name: 'Clear all' });
    await waitFor(() => expect(clear).toBeEnabled());
    await user.click(clear);
    let dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(api.clear).not.toHaveBeenCalled();

    await user.click(clear);
    dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Clear All' }));
    await waitFor(() => expect(api.clear).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith('History cleared');
  });

  describe('Retry from a failed email\'s menu', () => {
    const FAILED = '0193a1c0-0000-7000-8000-000000000002';
    const email = (over: Record<string, unknown>) => ({
      id: 1, uuid: '0193a1c0-0000-7000-8000-000000000001', user_name: 'Pat Smith', user_email: 'pat@example.com',
      notification_type: 'budget_item', status: 'sent', error_message: null, created_at: '2026-10-01T12:00:00.000Z', retry_count: 0, ...over,
    });
    beforeEach(() => {
      api.history.mockResolvedValue({
        notifications: [
          email({}),
          email({ id: 2, uuid: FAILED, user_name: 'Sam Lee', user_email: 'sam@example.com', status: 'failed', error_message: 'The mail server could not be reached', retry_count: 3 }),
        ],
        pagination: { page: 1, limit: 20, totalPages: 1, totalCount: 2 },
      });
    });
    const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole('button', { name: 'More for the email to Sam Lee' }));
      return screen.findByRole('menuitem', { name: 'Retry' });
    };

    it('is on failed rows only', async () => {
      await renderPage();
      expect(await screen.findByRole('button', { name: 'More for the email to Sam Lee' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'More for the email to Pat Smith' })).toBeNull();
    });

    it('sends that email again, says so, and reads the history again', async () => {
      api.retry.mockResolvedValue({ success: true, status: 'sent', sent: true, message: 'Sent' });
      const user = await renderPage();
      const asked = api.history.mock.calls.length;
      await user.click(await openMenu(user));
      await waitFor(() => expect(api.retry).toHaveBeenCalledWith(FAILED));
      expect(api.retry).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Sent again'));
      await waitFor(() => expect(api.history.mock.calls.length).toBeGreaterThan(asked));
    });

    it("says why it failed again, in the server's words", async () => {
      api.retry.mockResolvedValue({ success: true, status: 'failed', sent: false, message: 'Not sent: The mail server refused the recipient address' });
      const user = await renderPage();
      await user.click(await openMenu(user));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Not sent: The mail server refused the recipient address'));
    });

    it("shows the server's refusal (it was retried already) and reads the history again", async () => {
      api.retry.mockRejectedValue(refusal(400, 'Only a failed notification can be retried', 'NOTIFICATION_NOT_FAILED'));
      const user = await renderPage();
      const asked = api.history.mock.calls.length;
      await user.click(await openMenu(user));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Only a failed notification can be retried'));
      await waitFor(() => expect(api.history.mock.calls.length).toBeGreaterThan(asked));
    });

    it("is off, saying why, while the deployment's notifications are off", async () => {
      api.status.mockResolvedValue({ ...status(true), enabled: false });
      const user = await renderPage();
      const item = await openMenu(user);
      expect(item).toHaveAttribute('data-disabled');
      expect(screen.getByText('Notifications are off for this deployment')).toBeInTheDocument();
      await user.click(item);
      expect(api.retry).not.toHaveBeenCalled();
    });
  });
});
