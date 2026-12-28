import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import BackupPage from '../BackupPage';
import { SessionExpiredError } from '../../services/api/base';
import { backupKeys, backupRecipient, s3Status } from '../../test/fixtures';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));
vi.mock('../../components/OneDriveSync', () => ({ default: () => null }));
// It reads the restore status too, which these tests feed answer by answer (LastRestoreCallout.test.tsx).
vi.mock('../../components/backup/LastRestoreCallout', () => ({ default: () => null }));

const api = vi.hoisted(() => ({
  schedulerStatus: vi.fn(),
  createStatus: vi.fn(),
  backups: vi.fn(),
  onedriveStatus: vi.fn(),
  s3Status: vi.fn(),
  s3Files: vi.fn(),
  uploadStatus: vi.fn(),
  restoreFromServer: vi.fn(),
  restoreUpload: vi.fn(),
  restoreStatus: vi.fn(),
  reauthStatus: vi.fn(),
  reauthWithPassword: vi.fn(),
}));
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    getBackupSchedulerStatus: () => api.schedulerStatus(),
    getBackupSettings: async () => ({ settings: {} }),
    getDeploymentSettings: async () => ({ settings: { application_timezone: 'UTC' } }),
    getAvailableTimezones: async () => [{ value: 'UTC', label: 'UTC', offset: 'UTC+0' }],
    getBackups: () => api.backups(),
    getOneDriveStatus: () => api.onedriveStatus(),
    getS3Status: () => api.s3Status(),
    getS3Files: () => api.s3Files(),
    checkBackupOneDriveStatus: (fileNames: string[]) => api.uploadStatus(fileNames),
    getBackupKeys: async () => backupKeys({ recipients: [backupRecipient()] }),
    createBackup: async () => ({ success: true, started: true }),
    getBackupCreateStatus: () => api.createStatus(),
    restoreBackupFromServer: (fileName: string, keys: unknown) => api.restoreFromServer(fileName, keys),
    restoreBackup: (formData: FormData) => api.restoreUpload(formData),
    getRestoreStatus: () => api.restoreStatus(),
    getBackupRuns: async () => ({ runs: [], lastVerifiedAt: null, verifyOverdue: false }),
    getReauthStatus: () => api.reauthStatus(),
    reauthenticateWithPassword: (password: string) => api.reauthWithPassword(password),
  };
});

/** The page on one of its tabs: Backups unless named (`?tab=` in the address). */
const renderPage = (tab?: 'schedule' | 'keys' | 'cloud' | 'restore') =>
  renderWithProviders(<Theme><BackupPage /></Theme>, { route: tab ? `/settings/backup?tab=${tab}` : '/settings/backup' });

/** Ask to restore the one backup listed: Restore is in its row's menu. */
async function chooseRestoreInMenu(user: Pick<ReturnType<typeof userEvent.setup>, 'click'> = userEvent) {
  await user.click(await screen.findByRole('button', { name: /^More for / }));
  await user.click(await screen.findByRole('menuitem', { name: 'Restore…' }));
}

const scheduler = (overrides: Record<string, unknown>) => ({
  configured: true,
  enabled: true,
  scheduler: { running: true, nextBackupTime: '2026-01-17T03:00:00.000Z', lastRunOutcome: null, lastRunFinishedAt: null, ...overrides },
});

describe('BackupPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.schedulerStatus.mockResolvedValue(scheduler({}));
    api.backups.mockResolvedValue({ backups: [] });
    api.onedriveStatus.mockResolvedValue({ configured: false, connected: false });
    api.uploadStatus.mockResolvedValue({ status: {} });
    api.s3Status.mockResolvedValue(s3Status());
    api.s3Files.mockResolvedValue([]);
    api.reauthStatus.mockResolvedValue({ reauthenticated: true });
    api.reauthWithPassword.mockResolvedValue({ reauthenticated: true, validForSeconds: 300 });
  });

  it("checks the OneDrive copies of the first page's backups, and of each page it goes to", async () => {
    const names = Array.from({ length: 7 }, (_, i) => `nuggets-backup-${i}.enc`);
    api.backups.mockResolvedValue({
      backups: names.map((fileName) => ({ fileName, size: 1, sizeFormatted: '1 B', created: '2026-01-01T00:00:00.000Z' })),
    });
    api.onedriveStatus.mockResolvedValue({ configured: true, connected: true });
    renderPage();
    await waitFor(() => expect(api.uploadStatus).toHaveBeenCalledWith(names.slice(0, 5)));

    await userEvent.click(await screen.findByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('nuggets-backup-6.enc')).toBeInTheDocument();
    await waitFor(() => expect(api.uploadStatus).toHaveBeenLastCalledWith(names.slice(5)));
    expect(api.onedriveStatus).toHaveBeenCalledTimes(1);
  });

  it('tells the admin when the last automatic backup failed', async () => {
    api.schedulerStatus.mockResolvedValue(scheduler({ lastRunOutcome: 'failed', lastRunFinishedAt: '2026-01-10T12:00:10.000Z' }));
    renderPage('schedule');
    expect(await screen.findByText(/The last automatic backup failed/)).toBeInTheDocument();
  });

  it('says automatic backups wait for a backup key, and keeps their switch on', async () => {
    api.schedulerStatus.mockResolvedValue(scheduler({ running: false, waitingForBackupKey: true, nextBackupTime: undefined }));
    renderPage('schedule');
    expect(await screen.findByText('Waiting for a backup key')).toBeInTheDocument();
    expect(screen.getByText(/They start once you make or add one under Backup keys/)).toBeInTheDocument();
    expect(await screen.findByRole('switch', { name: 'Enable automatic backups' })).toBeChecked();
  });

  it('says nothing about a last run that succeeded', async () => {
    api.schedulerStatus.mockResolvedValue(scheduler({ lastRunOutcome: 'success', lastRunFinishedAt: '2026-01-10T12:00:10.000Z' }));
    renderPage('schedule');
    expect(await screen.findByText(/Next automatic backup/)).toBeInTheDocument();
    expect(screen.queryByText(/The last automatic backup failed/)).not.toBeInTheDocument();
  });

  it('stops waiting for a manual backup once the server has restarted', async () => {
    // The server forgets a manual backup when it restarts, and reports 'idle'.
    api.createStatus.mockResolvedValue({ status: 'idle' });
    renderPage();
    const create = await screen.findByRole('button', { name: 'Create backup' });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);

    await waitFor(
      () => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/server restarted before the backup finished/)),
      { timeout: 6000 }
    );
    expect(api.createStatus).toHaveBeenCalledTimes(1);
  });

  // The file to restore was a raw, hand-styled file input; it is a button the theme
  // draws (FilePickerButton), described by the field's caption, and the file shows below it.
  it('chooses the backup file to restore from a button, and shows it', async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderPage('restore');
    const choose = await screen.findByRole('button', { name: 'Choose backup file' });
    expect(choose).toHaveAccessibleDescription(expect.stringMatching(/^Backup file \(\.tar\.age, or an older \.enc\) Restore and Verify ask for the private key/));
    const input = choose.parentElement!.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input).toHaveAttribute('tabindex', '-1');
    expect(input.accept).toBe('.tar.age,.age,.enc');
    await user.upload(input, new File(['x'], 'notes.txt', { type: 'text/plain' }));
    expect(toast.error).toHaveBeenCalledWith('Please select a backup file (.tar.age, or an older .enc)');
    await user.upload(input, new File(['x'], 'nuggets_backup.tar.age', { type: 'application/octet-stream' }));
    expect(screen.getByText('nuggets_backup.tar.age')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose another backup file' })).toBeInTheDocument();
  });

  describe('restoring a backup on the server', () => {
    // An older .enc backup: the prompt asks for the old key, which may be left empty.
    const listed = { fileName: 'nuggets_backup_20261101_030000_000.enc', size: 1, sizeFormatted: '1 B', created: '2026-11-01T03:00:00.000Z', format: 'legacy' };

    async function restoreListed() {
      api.backups.mockResolvedValue({ backups: [listed] });
      api.restoreFromServer.mockResolvedValue({ success: true, started: true });
      renderPage();
      await chooseRestoreInMenu();
      await userEvent.click(await screen.findByRole('button', { name: 'Continue' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Restore database' }));
    }

    it("follows the restore the server runs, with this server's old key when none is typed", async () => {
      api.restoreStatus
        .mockResolvedValueOnce({ status: 'running', phase: 'migrating' })
        .mockResolvedValue({ status: 'completed', databaseChanged: true });
      const reload = vi.fn();
      vi.stubGlobal('location', { ...window.location, reload });
      try {
        await restoreListed();
        expect(api.restoreFromServer).toHaveBeenCalledWith(listed.fileName, {});
        expect(await screen.findByText(/Bringing it up to this version/)).toBeInTheDocument();
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/Backup restored/)), { timeout: 6000 });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("shows why the server refused it", async () => {
      api.restoreStatus.mockResolvedValue({ status: 'failed', databaseChanged: false, error: "This backup can't be restored here because it is not signed by this server" });
      await restoreListed();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/not signed by this server/)), { timeout: 6000 });
      expect(toast.success).not.toHaveBeenCalled();
    });

    it('says to sign in again when the restored data no longer has this sign-in', async () => {
      api.restoreStatus.mockRejectedValue(new SessionExpiredError());
      await restoreListed();
      // Every restore ends every sign-in: the page says to sign in, and that it then shows how the restore went.
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/^The restore signed everyone out: sign in again/), expect.anything()), { timeout: 6000 });
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  // A restore takes step-up. The page asks before it sends anything: the server checks it
  // before it reads an upload, but a browser may send the whole file before it reads a refusal.
  describe('confirming it is you before a restore', () => {
    const listed = { fileName: 'nuggets_backup_20261101_030000_000.enc', size: 1, sizeFormatted: '1 B', created: '2026-11-01T03:00:00.000Z', format: 'legacy' };
    const reauthRequired = () =>
      Object.assign(new Error('Confirm your password or passkey to continue'), {
        status: 403,
        response: { data: { error: 'Confirm your password or passkey to continue', code: 'REAUTH_REQUIRED' } },
      });

    /**
     * A restore that was sent ends here (its status says it stopped). Awaited in each test that
     * sends one: the page reads the status 2 s later, and a toast after the test ends would
     * land in the next one's.
     */
    const restoreEnded = () =>
      waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to restore backup: stopped here'), { timeout: 6000 });

    beforeEach(() => {
      api.restoreStatus.mockResolvedValue({ status: 'failed', databaseChanged: false, error: 'stopped here' });
      api.restoreFromServer.mockResolvedValue({ success: true, started: true });
      api.restoreUpload.mockResolvedValue({ success: true, started: true });
    });

    /** Choose an older .enc backup on this computer, and ask to restore it. */
    async function restoreUpload() {
      const user = userEvent.setup({ applyAccept: false });
      renderPage('restore');
      const choose = await screen.findByRole('button', { name: 'Choose backup file' });
      const input = choose.parentElement!.querySelector<HTMLInputElement>('input[type="file"]')!;
      await user.upload(input, new File([new Uint8Array([2, 1, 2, 3])], listed.fileName, { type: 'application/octet-stream' }));
      await user.click(screen.getByRole('button', { name: 'Open the backup' }));
      await user.click(await screen.findByRole('button', { name: 'Continue' }));
      await user.click(await screen.findByRole('button', { name: 'Restore database' }));
      return user;
    }

    it('asks for the password before uploading a backup, then uploads it once', async () => {
      api.reauthStatus.mockResolvedValue({ reauthenticated: false });
      const user = await restoreUpload();
      const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
      expect(api.restoreUpload).not.toHaveBeenCalled();
      await user.type(within(prompt).getByLabelText('Password'), 'S3cret!pass');
      await user.click(within(prompt).getByRole('button', { name: 'Confirm' }));
      await waitFor(() => expect(api.restoreUpload).toHaveBeenCalledTimes(1));
      expect(api.reauthWithPassword).toHaveBeenCalledWith('S3cret!pass');
      const form = api.restoreUpload.mock.calls[0][0] as FormData;
      expect((form.get('backup') as File).name).toBe(listed.fileName);
      await restoreEnded();
    });

    it('uploads without asking when the session confirmed in the last few minutes', async () => {
      await restoreUpload();
      await waitFor(() => expect(api.restoreUpload).toHaveBeenCalledTimes(1));
      expect(api.reauthStatus).toHaveBeenCalled();
      expect(screen.queryByRole('dialog', { name: /Confirm it’s you/ })).not.toBeInTheDocument();
      expect(api.reauthWithPassword).not.toHaveBeenCalled();
      await restoreEnded();
    });

    it('sends nothing when the prompt is closed, and says nothing went wrong', async () => {
      api.reauthStatus.mockResolvedValue({ reauthenticated: false });
      const user = await restoreUpload();
      const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
      await user.click(within(prompt).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /Confirm it’s you/ })).not.toBeInTheDocument());
      expect(api.restoreUpload).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('asks before restoring a backup on the server too', async () => {
      api.reauthStatus.mockResolvedValue({ reauthenticated: false });
      api.backups.mockResolvedValue({ backups: [listed] });
      const user = userEvent.setup();
      renderPage();
      await chooseRestoreInMenu(user);
      await user.click(await screen.findByRole('button', { name: 'Continue' }));
      await user.click(await screen.findByRole('button', { name: 'Restore database' }));
      const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
      expect(api.restoreFromServer).not.toHaveBeenCalled();
      await user.type(within(prompt).getByLabelText('Password'), 'S3cret!pass');
      await user.click(within(prompt).getByRole('button', { name: 'Confirm' }));
      await waitFor(() => expect(api.restoreFromServer).toHaveBeenCalledWith(listed.fileName, {}));
      await restoreEnded();
    });

    it('asks again when the confirmation lapsed as the restore was sent, and sends it once more', async () => {
      api.backups.mockResolvedValue({ backups: [listed] });
      api.restoreFromServer.mockRejectedValueOnce(reauthRequired()).mockResolvedValue({ success: true, started: true });
      const user = userEvent.setup();
      renderPage();
      await chooseRestoreInMenu(user);
      await user.click(await screen.findByRole('button', { name: 'Continue' }));
      await user.click(await screen.findByRole('button', { name: 'Restore database' }));
      const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
      expect(api.restoreFromServer).toHaveBeenCalledTimes(1);
      await user.type(within(prompt).getByLabelText('Password'), 'S3cret!pass');
      await user.click(within(prompt).getByRole('button', { name: 'Confirm' }));
      await waitFor(() => expect(api.restoreFromServer).toHaveBeenCalledTimes(2));
      await restoreEnded();
      expect(toast.error).not.toHaveBeenCalledWith(expect.stringMatching(/Confirm your password/));
    });

    it('asks again when the confirmation lapsed as the upload was sent, and uploads it once more', async () => {
      api.restoreUpload.mockRejectedValueOnce(reauthRequired()).mockResolvedValue({ success: true, started: true });
      const user = await restoreUpload();
      const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
      expect(api.restoreUpload).toHaveBeenCalledTimes(1);
      await user.type(within(prompt).getByLabelText('Password'), 'S3cret!pass');
      await user.click(within(prompt).getByRole('button', { name: 'Confirm' }));
      await waitFor(() => expect(api.restoreUpload).toHaveBeenCalledTimes(2));
      expect((api.restoreUpload.mock.calls[1][0] as FormData).get('backup')).toBe(api.restoreUpload.mock.calls[0][0].get('backup'));
      await restoreEnded();
    });

    it('sends nothing more, and says nothing went wrong, when that second prompt is closed', async () => {
      api.restoreUpload.mockRejectedValue(reauthRequired());
      const user = await restoreUpload();
      const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
      await user.click(within(prompt).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Open the backup' })).toBeEnabled());
      expect(api.restoreUpload).toHaveBeenCalledTimes(1);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("says so when it can't check, and sends nothing", async () => {
      api.reauthStatus.mockRejectedValue(new Error('Network down'));
      await restoreUpload();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Couldn’t check that it’s you'));
      expect(api.restoreUpload).not.toHaveBeenCalled();
    });
  });

  // One route, five jobs: each is a tab, named in the address, and only the tab showing is mounted.
  describe('its tabs', () => {
    // Radix draws a tab's label twice (the second copy, hidden by its stylesheet, holds the bold width).
    const labelOf = (trigger: HTMLElement) => (trigger.querySelector('.rt-BaseTabListTriggerInner') ?? trigger).textContent;
    const tabNamed = (name: string) => screen.getAllByRole('tab').find((trigger) => labelOf(trigger) === name)!;

    it('opens on the backups, and keeps the restore on a tab of its own', async () => {
      renderPage();
      expect(await screen.findByRole('button', { name: 'Create backup' })).toBeInTheDocument();
      expect(tabNamed('Backups')).toHaveAttribute('aria-selected', 'true');
      expect(screen.queryByRole('button', { name: 'Choose backup file' })).not.toBeInTheDocument();
      await userEvent.click(tabNamed('Restore'));
      expect(await screen.findByRole('button', { name: 'Choose backup file' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Restore' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Create backup' })).not.toBeInTheDocument();
    });

    it('shows the summary band on every tab', async () => {
      renderPage('schedule');
      const band = await screen.findByRole('group', { name: 'Backups at a glance' });
      expect(within(band).getByText('Last backup')).toBeInTheDocument();
      expect(within(band).getByText('Cloud')).toBeInTheDocument();
      // OneDrive isn't set up, and no backup has been made.
      expect(await within(band).findByText('Not set up')).toBeInTheDocument();
      expect(await within(band).findByText('None yet')).toBeInTheDocument();
    });

    const inS3 = {
      certificate: { expiresAt: '2031-12-27T00:00:00.000Z' },
      connection: { bucket: 'backups-test', folder: 'nuggets/' },
    };

    it('says which backups S3 has, and that new ones are copied', async () => {
      api.s3Status.mockResolvedValue(s3Status(inS3));
      api.s3Files.mockResolvedValue([{ fileName: 'a.tar.age', size: 1 }, { fileName: 'c.tar.age', size: 0 }]);
      api.backups.mockResolvedValue({
        backups: ['a.tar.age', 'b.tar.age', 'c.tar.age'].map((fileName) => ({ fileName, size: 1, sizeFormatted: '1 B', created: '2026-01-01T00:00:00.000Z', format: 'age' })),
      });
      renderPage();
      expect(await screen.findAllByText('Copied to S3')).toHaveLength(1);
      expect(screen.getAllByText('Not in S3 yet')).toHaveLength(1);
      expect(screen.getAllByText('The copy in S3 is a different size')).toHaveLength(1);
      const band = screen.getByRole('group', { name: 'Backups at a glance' });
      expect(within(band).getByText('S3')).toBeInTheDocument();
      expect(within(band).getByText('New backups are copied automatically')).toBeInTheDocument();
    });

    it('says when S3 couldn’t be asked, rather than that the copy is missing', async () => {
      api.s3Status.mockResolvedValue(s3Status(inS3));
      api.s3Files.mockRejectedValue(new Error('down'));
      api.backups.mockResolvedValue({
        backups: [{ fileName: 'a.tar.age', size: 1, sizeFormatted: '1 B', created: '2026-01-01T00:00:00.000Z', format: 'age' }],
      });
      renderPage();
      expect(await screen.findByText('S3 couldn’t be checked', undefined, { timeout: 5000 })).toBeInTheDocument();
      expect(screen.queryByText('Not in S3 yet')).not.toBeInTheDocument();
    });

    it('says when the last copy to S3 failed', async () => {
      api.s3Status.mockResolvedValue(s3Status({ ...inS3, lastCopy: { finishedAt: '2026-01-10T12:00:00.000Z', copied: 0, failed: 1, problem: 'No.' } }));
      renderPage();
      expect(await screen.findByText('The last copy to S3 failed')).toBeInTheDocument();
    });

    it('says when the certificate for S3 has ended', async () => {
      api.s3Status.mockResolvedValue(s3Status({ ...inS3, certificate: { expiresAt: '2026-01-02T00:00:00.000Z' } }));
      renderPage();
      expect(await screen.findByText('The certificate for S3 has ended')).toBeInTheDocument();
    });

    it('doesn’t call the copies fine while one place’s status didn’t load', async () => {
      api.s3Status.mockResolvedValue(s3Status(inS3));
      api.onedriveStatus.mockRejectedValue(new Error('down'));
      renderPage();
      expect(await screen.findByText('OneDrive’s status didn’t load', undefined, { timeout: 5000 })).toBeInTheDocument();
      expect(screen.queryByText('New backups are copied automatically')).not.toBeInTheDocument();
    });

    it("opens the cloud tab for OneDrive's answer to its sign-in", async () => {
      renderWithProviders(<Theme><BackupPage /></Theme>, { route: '/settings/backup?onedrive=success' });
      await waitFor(() => expect(tabNamed('Cloud')).toHaveAttribute('aria-selected', 'true'));
    });

    it('keeps a chosen backup file while another tab is open', async () => {
      const user = userEvent.setup({ applyAccept: false });
      renderPage('restore');
      const choose = await screen.findByRole('button', { name: 'Choose backup file' });
      const input = choose.parentElement!.querySelector<HTMLInputElement>('input[type="file"]')!;
      await user.upload(input, new File(['x'], 'nuggets_backup.tar.age', { type: 'application/octet-stream' }));
      await user.click(tabNamed('Schedule'));
      expect(screen.queryByText('nuggets_backup.tar.age')).not.toBeInTheDocument();
      await user.click(tabNamed('Restore'));
      expect(await screen.findByText('nuggets_backup.tar.age')).toBeInTheDocument();
    });
  });
});
