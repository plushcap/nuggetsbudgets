import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { pinTimeZone } from '../../test/timeZone';
import { pickDate } from '../../test/datePicker';
import { apiError, mockApi, type ApiRequest } from '../../test/apiServer';
import { deletionPreview, deletionResult, type DeletionPreviewWire } from '../../test/fixtures';
import DataDeletionSettingsPage from '../DataDeletionSettingsPage';

/**
 * Deleting transactions by date against the API: preview first, then a
 * confirmed delete of exactly what was previewed. Only `fetch` is stubbed.
 */

vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});
// Only a deployment admin may have a backup made first; the tests below say otherwise.
const auth = vi.hoisted(() => ({ isDeploymentAdmin: true }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

// Mid-October 2026: the ranges below are in the past, so only the page's own rules decide.
pinTimeZone('UTC', '2026-10-15T12:00:00Z');

/** The preview's set: its key, 64 hex digits as the server makes them (`n` repeated). */
const setKey = (n: number) => String(n).repeat(64);

/** POST /data-management/preview-delete-transactions (fixtures.ts, from the shared schemas). */
const found = deletionPreview({
  count: 42,
  affectedAccounts: 3,
  totalIncome: 2500.5,
  totalExpenses: -1234.56,
  earliestDate: '2026-01-02',
  latestDate: '2026-01-30',
  // Names the set the preview found; the delete sends it back.
  selectionKey: setKey(1),
});
/** What the deletion answers for the preview's set. */
const deleted = (preview: DeletionPreviewWire, backup: { backupCreated: boolean; backupFileName?: string }) => {
  const { count, affectedAccounts, totalIncome, totalExpenses, earliestDate, latestDate } = preview;
  return deletionResult({ count, affectedAccounts, totalIncome, totalExpenses, earliestDate, latestDate, ...backup });
};

let api: ReturnType<typeof mockApi>;
const routes = (preview: DeletionPreviewWire = found) => ({
  'POST /data-management/preview-delete-transactions': preview,
  'POST /data-management/delete-transactions': deleted(preview, { backupCreated: true, backupFileName: 'before-delete.dump' }),
});

/** Choose the range in the two date pickers' calendars. */
const setRange = async (from: string, to: string) => {
  await pickDate(screen.getByRole('button', { name: /^Start date/ }), from);
  await pickDate(screen.getByRole('button', { name: /^End date/ }), to);
};

/** The figure the preview shows for `label`. */
const previewFigure = (label: string) =>
  within(screen.getByRole('region', { name: 'Preview' }))
    .getAllByRole('term')
    .find((term) => term.textContent === label)?.nextElementSibling?.textContent;
// "Delete transactions" until a preview has counted them, then "Delete 42 transactions".
const deleteButton = () => screen.getByRole('button', { name: /^Delete( [\d,]+)? transactions?$/ });
/** The last step's field, there once a preview has found something. */
const confirmationField = () => screen.findByLabelText(/^Type DELETE [\d,]+ to confirm$/);

beforeEach(() => {
  vi.clearAllMocks();
  auth.isDeploymentAdmin = true;
});
afterEach(() => vi.unstubAllGlobals());

describe('DataDeletionSettingsPage', () => {
  it('previews the range with the options chosen, and shows what the API found', async () => {
    api = mockApi(routes());
    const user = userEvent.setup();
    renderWithProviders(<Theme><DataDeletionSettingsPage /></Theme>);

    expect(deleteButton()).toBeDisabled();
    await setRange('2026-01-01', '2026-01-31');
    await user.click(screen.getByRole('button', { name: 'Preview' }));

    await waitFor(() => expect(api.calls('POST /data-management/preview-delete-transactions')).toHaveLength(1));
    expect(api.calls('POST /data-management/preview-delete-transactions')[0].body).toEqual({
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
      excludeBudgetPeriod: true,
    });
    await waitFor(() => expect(previewFigure('Transactions')).toBe('42'));
    expect(previewFigure('Accounts affected')).toBe('3');
    expect(previewFigure('Total income')).toBe('$2,500.50');
    expect(previewFigure('Total expenses')).toBe('($1,234.56)');
    expect(previewFigure('Oldest')).toBe('Jan 2, 2026');
    expect(previewFigure('Newest')).toBe('Jan 30, 2026');
    // Previewing deletes nothing.
    expect(api.calls('POST /data-management/delete-transactions')).toHaveLength(0);
  });

  it('takes only the phrase exactly as shown: the word in capitals and the count with its separators', async () => {
    const many = deletionPreview({ ...found, count: 1204, selectionKey: setKey(2) });
    api = mockApi(routes(many));
    const user = userEvent.setup();
    renderWithProviders(<Theme><DataDeletionSettingsPage /></Theme>);

    await setRange('2026-01-01', '2026-01-31');
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    const field = await screen.findByLabelText('Type DELETE 1,204 to confirm');
    const remove = screen.getByRole('button', { name: 'Delete 1,204 transactions' });

    // Near misses leave Delete off: the case, the spaces, the separator, another count.
    for (const typed of ['delete 1,204', 'DELETE 1204', 'DELETE1,204', 'DELETE  1,204', 'DELETE 1.204', 'DELETE 1,205', 'DELETE 1,2045', '1,204']) {
      await user.clear(field);
      await user.type(field, typed);
      expect(remove, typed).toBeDisabled();
    }
    // Spaces around it, as a paste may bring, are let go.
    await user.clear(field);
    await user.type(field, ' DELETE 1,204 ');
    expect(remove).toBeEnabled();
    await user.click(remove);
    await waitFor(() => expect(api.calls('POST /data-management/delete-transactions')).toHaveLength(1));
    expect(api.calls('POST /data-management/delete-transactions')[0].body).toMatchObject({ selectionKey: setKey(2) });
  });

  it('deletes the previewed range only once the member types the word and its count', async () => {
    api = mockApi(routes());
    const user = userEvent.setup();
    renderWithProviders(<Theme><DataDeletionSettingsPage /></Theme>);

    await setRange('2026-01-01', '2026-01-31');
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    const field = await confirmationField();
    const remove = screen.getByRole('button', { name: 'Delete 42 transactions' });
    expect(screen.getByRole('region', { name: 'Delete' })).toHaveTextContent('42 transactions');
    expect(remove).toBeDisabled();

    await user.type(field, 'DELETE 4');
    expect(remove).toBeDisabled();
    await user.type(field, '2');
    expect(remove).toBeEnabled();
    await user.click(remove);

    await waitFor(() => expect(api.calls('POST /data-management/delete-transactions')).toHaveLength(1));
    const [request] = api.calls('POST /data-management/delete-transactions');
    expect(request.headers.get('X-CSRF-Token')).toBeTruthy();
    expect(request.body).toEqual({
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
      excludeBudgetPeriod: true,
      // A backup first, unless the member turned it off.
      createBackup: true,
      // The set the preview found, so the server deletes exactly that.
      selectionKey: setKey(1),
    });
  });

  it('offers nothing to delete when the preview finds nothing', async () => {
    api = mockApi(routes(deletionPreview({ ...found, count: 0, affectedAccounts: 0, totalIncome: 0, totalExpenses: 0 })));
    const user = userEvent.setup();
    renderWithProviders(<Theme><DataDeletionSettingsPage /></Theme>);

    await setRange('2025-01-01', '2025-01-31');
    await user.click(screen.getByRole('button', { name: 'Preview' }));

    expect(await screen.findByText('No transactions found')).toBeInTheDocument();
    expect(deleteButton()).toBeDisabled();
    expect(screen.queryByLabelText(/^Type DELETE/)).toBeNull();
  });

  it('refuses a range that reaches into the future, without asking the API', async () => {
    api = mockApi(routes());
    const user = userEvent.setup();
    renderWithProviders(<Theme><DataDeletionSettingsPage /></Theme>);

    // Tomorrow: the first day the page refuses.
    await setRange('2026-01-01', '2026-10-16');
    await user.click(screen.getByRole('button', { name: 'Preview' }));

    const { default: toast } = await import('react-hot-toast');
    expect(toast.error).toHaveBeenCalledWith('Cannot delete transactions in the future');
    expect(api.requests).toHaveLength(0);
  });

  // Found writing these tests, and fixed: a range changed after the
  // preview used to stay deletable, and the delete sent the new range while the dialog
  // showed the old count. Now a changed range takes the preview away.
  it('takes the preview away when the range changes, so nothing unpreviewed can be deleted', async () => {
    api = mockApi(routes());
    const user = userEvent.setup();
    renderWithProviders(<Theme><DataDeletionSettingsPage /></Theme>);

    await setRange('2026-01-01', '2026-01-31');
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(previewFigure('Transactions')).toBe('42'));
    await user.type(await confirmationField(), 'DELETE 42');
    expect(deleteButton()).toBeEnabled();

    await setRange('2026-01-01', '2026-02-28');

    await waitFor(() => expect(deleteButton()).toBeDisabled());
    expect(screen.queryByRole('region', { name: 'Preview' })).toBeNull();
    expect(screen.queryByLabelText(/^Type DELETE/)).toBeNull();
    expect(api.calls('POST /data-management/delete-transactions')).toHaveLength(0);
  });

  it('deletes nothing when the range changed on the server since the preview, and offers a new preview', async () => {
    const outdated = 'The transactions in this range have changed since the preview, so nothing was deleted.';
    let previews = 0;
    api = mockApi({
      'POST /data-management/preview-delete-transactions': () => ({ ...found, selectionKey: setKey(++previews) }),
      // The first delete finds the range changed on the server; the one after a new preview goes through.
      'POST /data-management/delete-transactions': ({ body }: ApiRequest) =>
        (body as { selectionKey: string }).selectionKey === setKey(1)
          ? apiError(409, outdated, 'PREVIEW_OUTDATED')
          : deleted(found, { backupCreated: true }),
    });
    const user = userEvent.setup();
    renderWithProviders(<Theme><DataDeletionSettingsPage /></Theme>);

    await setRange('2026-01-01', '2026-01-31');
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    await user.type(await confirmationField(), 'DELETE 42');
    await user.click(deleteButton());

    // The old counts go; the reason and a way forward show.
    expect(await screen.findByText(outdated)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Preview' })).toBeNull();
    expect(deleteButton()).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Preview again' }));
    await waitFor(() => expect(previewFigure('Transactions')).toBe('42'));
    expect(api.calls('POST /data-management/preview-delete-transactions')).toHaveLength(2);
    expect(api.calls('POST /data-management/preview-delete-transactions')[1].body).toEqual({
      dateFrom: '2026-01-01',
      dateTo: '2026-01-31',
      excludeBudgetPeriod: true,
    });

    // The next delete is confirmed afresh, and sends the new preview's key, not the refused one.
    const again = await confirmationField();
    expect(again).toHaveValue('');
    expect(deleteButton()).toBeDisabled();
    await user.type(again, 'DELETE 42');
    await user.click(deleteButton());
    await waitFor(() => expect(api.calls('POST /data-management/delete-transactions')).toHaveLength(2));
    expect(api.calls('POST /data-management/delete-transactions').map((c) => (c.body as { selectionKey: string }).selectionKey))
      .toEqual([setKey(1), setKey(2)]);
  });

  // A backup holds every ledger on the server, and a ledger admin could start one from
  // here. Only a deployment admin is offered it now, and the server refuses others.
  describe('the backup first', () => {
    const backupOption = () => screen.queryByRole('checkbox', { name: /Back up first/ });
    /** Preview the range and type the confirmation: the last step, ready to delete. */
    const readyToDelete = async (user: ReturnType<typeof userEvent.setup>) => {
      await setRange('2026-01-01', '2026-01-31');
      await user.click(screen.getByRole('button', { name: 'Preview' }));
      await user.type(await confirmationField(), 'DELETE 42');
      return screen.getByRole('region', { name: 'Delete' });
    };
    const deletePreviewed = async (user: ReturnType<typeof userEvent.setup>) => {
      await readyToDelete(user);
      await user.click(deleteButton());
    };

    it('is offered to a deployment admin, on by default', async () => {
      api = mockApi(routes());
      renderWithProviders(<Theme><DataDeletionSettingsPage /></Theme>);
      expect(backupOption()).toBeChecked();
      expect(screen.queryByText(/only a deployment admin can create one/)).toBeNull();
    });

    it('asks again before it is turned off, and then says no backup will be made', async () => {
      api = mockApi(routes());
      const user = userEvent.setup();
      renderWithProviders(<Theme><DataDeletionSettingsPage /></Theme>);

      // Keeping it leaves it on.
      await user.click(backupOption()!);
      const asked = await screen.findByRole('alertdialog');
      expect(asked).toHaveTextContent('Delete without a backup?');
      await user.click(within(asked).getByRole('button', { name: 'Keep the backup' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(backupOption()).toBeChecked();
      expect(screen.queryByText('No backup will be made')).toBeNull();

      // Skipping it turns it off, with a standing warning, and the delete goes without one.
      await user.click(backupOption()!);
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Skip the backup' }));
      await waitFor(() => expect(backupOption()).not.toBeChecked());
      expect(screen.getByText('No backup will be made')).toBeInTheDocument();

      const step = await readyToDelete(user);
      expect(step).toHaveTextContent('No backup is made first.');
      await user.click(deleteButton());
      await waitFor(() => expect(api.calls('POST /data-management/delete-transactions')).toHaveLength(1));
      expect(api.calls('POST /data-management/delete-transactions')[0].body).toMatchObject({ createBackup: false });
    });

    it('is not offered to a ledger admin, who deletes without one', async () => {
      auth.isDeploymentAdmin = false;
      api = mockApi(routes());
      const user = userEvent.setup();
      renderWithProviders(<Theme><DataDeletionSettingsPage /></Theme>);
      expect(backupOption()).toBeNull();
      expect(screen.getByText(/a backup holds every ledger on this server, so only a deployment admin can create one/)).toBeInTheDocument();

      const step = await readyToDelete(user);
      expect(step).not.toHaveTextContent('A backup is made first');
      expect(step).toHaveTextContent('No backup is made first: only a deployment admin can create one.');
      await user.click(deleteButton());
      await waitFor(() => expect(api.calls('POST /data-management/delete-transactions')).toHaveLength(1));
      expect(api.calls('POST /data-management/delete-transactions')[0].body).toMatchObject({ createBackup: false });
    });

    it("says why when the server refuses the backup, and that nothing was deleted", async () => {
      const refused = 'Only a deployment admin can create a backup: it holds every tenant on this server. Delete without one, or ask a deployment admin to back up first.';
      api = mockApi({
        ...routes(),
        'POST /data-management/delete-transactions': apiError(403, refused, 'BACKUP_REQUIRES_DEPLOYMENT_ADMIN'),
      });
      const user = userEvent.setup();
      renderWithProviders(<Theme><DataDeletionSettingsPage /></Theme>);
      await deletePreviewed(user);

      const { default: toast } = await import('react-hot-toast');
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          'Only a deployment admin can create a backup: it holds every ledger on this server. Delete without one, or ask a deployment admin to back up first.',
          { duration: 6000 },
        ),
      );
      expect(api.calls('POST /data-management/delete-transactions')[0].body).toMatchObject({ createBackup: true });
    });
  });
});
