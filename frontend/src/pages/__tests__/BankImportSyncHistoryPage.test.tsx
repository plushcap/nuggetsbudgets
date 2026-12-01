import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Link, useLocation } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest } from '../../test/apiServer';
import { IMPORT_SETTING_KEYS } from '@nuggets/shared';
import BankImportSyncHistoryPage, { SYNC_SEARCH_DEBOUNCE_MS } from '../BankImportSyncHistoryPage';

const uuidOf = (n: number) => `0193a1c0-0000-7000-8000-${String(n).padStart(12, '0')}`;
const CHECKING = uuidOf(900);

const log = (over: Record<string, unknown>) => ({
  id: 1, uuid: uuidOf(1), sync_type: 'automatic', sync_status: 'completed', sync_trigger: 'schedule', import_provider: 'simplefin',
  institution_id: null, account_id: null, sync_start_time: '2026-11-10T06:00:00.000Z', sync_end_time: '2026-11-10T06:00:02.500Z',
  records_processed: 4, accounts_synced: 3, transactions_imported: 2, transactions_updated: 1, balance_adjustments_created: 0,
  error_message: null, api_response_time_ms: 800, user_id: null, created_at: '2026-11-10T06:00:00.000Z', ...over,
});
const LOGS = [
  log({}),
  log({ id: 2, uuid: uuidOf(2), sync_status: 'failed', sync_trigger: 'user', account_id: 7, accounts_synced: 0, transactions_imported: 0, transactions_updated: 0, error_message: 'The bank did not answer in time.', sync_start_time: '2026-11-09T06:00:00.000Z', sync_end_time: '2026-11-09T06:01:30.000Z' }),
  log({ id: 3, uuid: uuidOf(3), accounts_synced: 0, transactions_imported: 0, transactions_updated: 0, sync_start_time: '2026-11-08T06:00:00.000Z', sync_end_time: null, sync_status: 'started' }),
];

/**
 * The sync-log route as the server answers it: the filters, the page and the counts are its
 * work. The page under test only sends them and shows what comes back.
 */
const syncLogRoute = (logs = LOGS) => (req: ApiRequest) => {
  const { status, trigger, account, search } = Object.fromEntries(req.query);
  const limit = Number(req.query.get('limit'));
  const offset = Number(req.query.get('offset'));
  const matching = logs.filter(
    (entry) =>
      (!status || entry.sync_status === status)
      && (!trigger || entry.sync_trigger === trigger)
      && (!account || (account === CHECKING && entry.account_id === 7))
      && (!search || [entry.sync_type, entry.sync_status, entry.sync_trigger, entry.error_message].some((text) => text?.toLowerCase().includes(search.toLowerCase()))),
  );
  return {
    success: true,
    syncLogs: matching.slice(offset, offset + limit),
    pagination: { limit, offset, total: matching.length },
    counts: {
      total: logs.length,
      completed: logs.filter((entry) => entry.sync_status === 'completed').length,
      failed: logs.filter((entry) => entry.sync_status === 'failed').length,
    },
    statuses: [...new Set(logs.map((entry) => entry.sync_status))].sort(),
    triggers: [...new Set(logs.map((entry) => entry.sync_trigger))].sort(),
  };
};

vi.mock('../../hooks/queries', () => ({
  useAccountsQuery: () => ({
    data: [
      { id: 7, uuid: '0193a1c0-0000-7000-8000-000000000900', name: 'Everyday Checking', import_account_id: 'ACT-1' },
      { id: 8, uuid: '0193a1c0-0000-7000-8000-000000000901', name: 'Cash', import_account_id: null },
    ],
  }),
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));
vi.mock('../../hooks/queries/referenceData', () => ({ useInstitutionsQuery: () => ({ data: [] }) }));
vi.mock('../../components/BankConnectionTabs', () => ({ default: () => 'Bank connection tabs' }));

// Radix selects open on pointer events jsdom doesn't have.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const Address = () => <output data-testid="address">{useLocation().search}</output>;
/** A link to the list as the Bank connection tabs and the settings menu link to it: no filters. */
const BareLink = () => <Link to="/import/sync-history">The whole history</Link>;
const KEY = 'GET /import/sync-log';

/** The ledger's import settings as GET /import/settings answers them: whether a member may sync now. */
const importSettings = (manual: boolean) => ({
  settings: Object.fromEntries(
    IMPORT_SETTING_KEYS.map((key) => [key, { value: key === 'import_manual_sync_enabled' ? String(manual) : null, type: 'string', description: key }]),
  ),
});

/** Opens the page at `route`; resolves once the first page of syncs (or the empty state) is drawn. */
async function open(route = '/import/sync-history', logs = LOGS, routes: Record<string, unknown> = {}) {
  const api = mockApi({ [KEY]: syncLogRoute(logs), 'GET /import/settings': importSettings(true), ...routes });
  renderWithProviders(<Theme><BankImportSyncHistoryPage /><Address /><BareLink /></Theme>, { route });
  await screen.findByRole('region', { name: 'Sync history' });
  await waitFor(() => expect(screen.queryByText('Loading sync history')).not.toBeInTheDocument());
  return api;
}
const statusesShown = () => screen.getAllByRole('rowheader').map((cell) => cell.textContent);
const rowOf = (status: string) => within(screen.getAllByRole('row').find((row) => within(row).queryByText(status))!);
/** The table's own requests: the page also asks for the newest sync alone (limit 1), to know whether one is running. */
const listCalls = (api: ReturnType<typeof mockApi>) => api.calls(KEY).filter((call) => call.query.get('limit') !== '1');
const lastQuery = (api: ReturnType<typeof mockApi>) => Object.fromEntries(listCalls(api).slice(-1)[0].query);
const address = () => screen.getByTestId('address').textContent;
const choose = async (filter: string, option: string) => {
  await userEvent.click(screen.getByRole('combobox', { name: filter }));
  await userEvent.click(await screen.findByRole('option', { name: option }));
};

afterEach(() => {
  vi.unstubAllGlobals();
  toast.mockClear();
  toast.success.mockClear();
  toast.error.mockClear();
});

describe('BankImportSyncHistoryPage', () => {
  it('asks for one page of the log and says each sync, newest first, with its status and what it did', async () => {
    const api = await open();
    expect(lastQuery(api)).toEqual({ limit: '25', offset: '0' });
    expect(statusesShown()).toEqual(['Completed', 'Failed', 'Running']);
    expect(rowOf('Completed').getAllByText('3 accounts · 2 imported · 1 updated').length).toBeGreaterThan(0);
    expect(rowOf('Completed').getByText('Scheduled')).toBeInTheDocument();
    expect(rowOf('Completed').getByText('2.5 s')).toBeInTheDocument();
    expect(rowOf('Failed').getAllByText('Nothing was imported').length).toBeGreaterThan(0);
    expect(rowOf('Failed').getByText('Manual')).toBeInTheDocument();
    expect(rowOf('Running').getByText('In progress…')).toBeInTheDocument();
    expect(api.unhandled).toEqual([]);
  });

  it("shows the server's counts of the whole log, and how many match while filtering", async () => {
    const api = await open();
    expect(screen.getByText('3 syncs · 1 completed · 1 failed')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search sync logs' }), 'schedule');
    expect(await screen.findByText('3 syncs · 1 completed · 1 failed · 2 matching')).toBeInTheDocument();
    expect(lastQuery(api)).toEqual({ limit: '25', offset: '0', search: 'schedule' });
    expect(address()).toBe('?q=schedule');
  });

  it("says why a sync failed in its row, in the phone's line too, before it is opened", async () => {
    await open();
    // Once in the Results column and once under the start time, which is all a phone shows.
    expect(rowOf('Failed').getAllByText('The bank did not answer in time.')).toHaveLength(2);
  });

  it('opens a failed sync to show which account and why', async () => {
    await open();
    expect(screen.queryByText('What went wrong')).not.toBeInTheDocument();
    await userEvent.click(rowOf('Failed').getByRole('button', { name: /Show details of the failed sync/ }));
    expect(screen.getByText('What went wrong')).toBeInTheDocument();
    expect(screen.getAllByText('The bank did not answer in time.').length).toBeGreaterThan(0);
    expect(screen.getByText('Everyday Checking')).toBeInTheDocument();
    expect(screen.getByText('Bank answered in')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Hide details of the failed sync/ }));
    expect(screen.queryByText('What went wrong')).not.toBeInTheDocument();
  });

  it('sends the status, the trigger and the search to the server, and keeps them in the address', async () => {
    const api = await open();
    await choose('Status', 'Failed');
    await waitFor(() => expect(statusesShown()).toEqual(['Failed']));
    expect(lastQuery(api)).toEqual({ limit: '25', offset: '0', status: 'failed' });
    expect(address()).toBe('?status=failed');

    await choose('Trigger', 'Scheduled');
    expect(await screen.findByText('No syncs match')).toBeInTheDocument();
    expect(lastQuery(api)).toEqual({ limit: '25', offset: '0', status: 'failed', trigger: 'schedule' });
    expect(address()).toBe('?status=failed&trigger=schedule');

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(screen.getAllByRole('rowheader')).toHaveLength(3));
    expect(address()).toBe('');

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search sync logs' }), 'did not answer');
    await waitFor(() => expect(statusesShown()).toEqual(['Failed']));
    expect(lastQuery(api)).toEqual({ limit: '25', offset: '0', search: 'did not answer' });
  });

  it('filters by an account linked to the bank, by its uuid', async () => {
    const api = await open();
    await userEvent.click(screen.getByRole('combobox', { name: 'Account' }));
    // Only the linked account is offered: no sync is for one that isn't.
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['All', 'Everyday Checking']);
    await userEvent.click(screen.getByRole('option', { name: 'Everyday Checking' }));
    await waitFor(() => expect(statusesShown()).toEqual(['Failed']));
    expect(lastQuery(api)).toEqual({ limit: '25', offset: '0', account: CHECKING });
    expect(address()).toBe(`?account=${CHECKING}`);
  });

  // The box wrote the address's search back when a link took it away (the page's own tab, the
  // settings menu): the other filters went and the search stayed.
  it('follows a link to the list without its search: the box empties, and the search is not put back', async () => {
    const api = await open('/import/sync-history?q=bank&status=failed&page=1');
    expect(screen.getByRole('searchbox', { name: 'Search sync logs' })).toHaveValue('bank');
    expect(statusesShown()).toEqual(['Failed']);

    await userEvent.click(screen.getByRole('link', { name: 'The whole history' }));
    await waitFor(() => expect(statusesShown()).toEqual(['Completed', 'Failed', 'Running']));
    expect(screen.getByRole('searchbox', { name: 'Search sync logs' })).toHaveValue('');
    // Past the debounce: nothing writes the old search back.
    await new Promise((resolve) => setTimeout(resolve, SYNC_SEARCH_DEBOUNCE_MS + 150));
    expect(address()).toBe('');
    expect(lastQuery(api)).toEqual({ limit: '25', offset: '0' });

    // The box still searches after it.
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search sync logs' }), 'bank');
    await waitFor(() => expect(address()).toBe('?q=bank'));
    // The request follows the address, from the list query's effect: on a busy machine, a moment later.
    await waitFor(() => expect(lastQuery(api)).toEqual({ limit: '25', offset: '0', search: 'bank' }));
  });

  it('opens on the filters and the page its address names', async () => {
    const api = await open('/import/sync-history?status=failed&trigger=user&q=answer');
    expect(lastQuery(api)).toEqual({ limit: '25', offset: '0', status: 'failed', trigger: 'user', search: 'answer' });
    expect(statusesShown()).toEqual(['Failed']);
    expect(screen.getByRole('searchbox', { name: 'Search sync logs' })).toHaveValue('answer');
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveTextContent('Failed');
    expect(screen.getByRole('combobox', { name: 'Trigger' })).toHaveTextContent('Manual');
  });

  describe('a log longer than a page', () => {
    const many = Array.from({ length: 60 }, (_, index) =>
      log({ id: index + 1, uuid: uuidOf(index + 1), sync_status: index === 0 ? 'failed' : 'completed' }));

    it('asks the server for each page, keeps the page in the address, and goes back to the first on a new filter', async () => {
      const api = await open('/import/sync-history', many);
      expect(screen.getByText('60 syncs · 59 completed · 1 failed')).toBeInTheDocument();
      expect(screen.getByText('Showing 1 to 25 of 60 syncs')).toBeInTheDocument();
      expect(screen.getAllByRole('rowheader')).toHaveLength(25);

      await userEvent.click(screen.getByRole('button', { name: 'Page 3' }));
      expect(await screen.findByText('Showing 51 to 60 of 60 syncs')).toBeInTheDocument();
      expect(lastQuery(api)).toEqual({ limit: '25', offset: '50' });
      expect(address()).toBe('?page=3');
      await waitFor(() => expect(screen.getAllByRole('rowheader')).toHaveLength(10));

      await choose('Status', 'Completed');
      expect(await screen.findByText('Showing 1 to 25 of 59 syncs')).toBeInTheDocument();
      expect(lastQuery(api)).toEqual({ limit: '25', offset: '0', status: 'completed' });
      expect(address()).toBe('?status=completed');
    });

    it('lets the rows per page be chosen, staying on the rows in view', async () => {
      const api = await open('/import/sync-history?page=2', many);
      expect(lastQuery(api)).toEqual({ limit: '25', offset: '25' });
      await choose('Rows per page', '50');
      // Row 26 was first in view: with 50 to a page it is on the first.
      expect(await screen.findByText('Showing 1 to 50 of 60 syncs')).toBeInTheDocument();
      expect(lastQuery(api)).toEqual({ limit: '50', offset: '0' });
      expect(address()).toBe('');
    });

    it('opens the last page there is when the address names one past it', async () => {
      const api = await open('/import/sync-history?page=9', many);
      await waitFor(() => expect(screen.getAllByRole('rowheader')).toHaveLength(10));
      expect(screen.getByText('Showing 51 to 60 of 60 syncs')).toBeInTheDocument();
      expect(screen.queryByText('No sync history yet')).not.toBeInTheDocument();
      expect(lastQuery(api)).toEqual({ limit: '25', offset: '50' });
      expect(address()).toBe('?page=3');
    });
  });

  it('says there is no history yet for a ledger that never synced, with no pager', async () => {
    await open('/import/sync-history', []);
    expect(screen.getByText('No sync history yet')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Pagination' })).not.toBeInTheDocument();
    expect(screen.queryByText(/syncs ·/)).not.toBeInTheDocument();
  });

  it("says the history didn't load when the server fails, and tries again", async () => {
    let fail = true;
    const answer = syncLogRoute();
    mockApi({ [KEY]: (req: ApiRequest) => (fail ? { status: 500, body: { error: 'Internal server error', code: 'INTERNAL_ERROR', requestId: 'req-500' } } : answer(req)) });
    renderWithProviders(<Theme><BankImportSyncHistoryPage /></Theme>, { route: '/import/sync-history' });
    expect(await screen.findByText("The sync history didn't load")).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /again|retry/i }));
    await waitFor(() => expect(statusesShown()).toEqual(['Completed', 'Failed', 'Running']));
  });

  describe('Retry on a failed sync', () => {
    const WHOLE = log({ id: 4, uuid: uuidOf(4), sync_status: 'failed', sync_trigger: 'schedule', accounts_synced: 0, transactions_imported: 0, transactions_updated: 0, error_message: 'SimpleFin could not be reached.', sync_start_time: '2026-11-07T06:00:00.000Z' });
    const retryOf = (status: string) => rowOf(status).getByRole('button', { name: /^Retry the sync/ });

    it('is offered on failed syncs only', async () => {
      await open();
      expect(screen.getAllByRole('button', { name: /^Retry the sync/ })).toHaveLength(1);
      expect(rowOf('Completed').queryByRole('button', { name: /^Retry/ })).toBeNull();
      expect(rowOf('Running').queryByRole('button', { name: /^Retry/ })).toBeNull();
    });

    it("syncs again the one account a failed account sync was for, says how it went, and reads the list again", async () => {
      const api = await open('/import/sync-history', LOGS, {
        'POST /import/sync/:accountUuid': {
          success: true,
          status: 'completed',
          message: 'Account sync completed successfully',
          result: { success: true, status: 'completed', transactionsImported: 1, transactionsUpdated: 0, balanceAdjustments: 0, message: 'done' },
        },
      });
      const before = listCalls(api).length;
      await userEvent.click(retryOf('Failed'));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Account sync completed successfully'));
      expect(api.calls('POST /import/sync/:accountUuid').map((call) => call.params.accountUuid)).toEqual([CHECKING]);
      expect(api.calls('POST /import/sync')).toHaveLength(0);
      await waitFor(() => expect(listCalls(api).length).toBeGreaterThan(before));
    });

    it('stays off while its own sync runs: a second click sends nothing', async () => {
      let answer!: (reply: unknown) => void;
      const held = new Promise((resolve) => (answer = resolve));
      const api = await open('/import/sync-history', LOGS, { 'POST /import/sync/:accountUuid': () => held });
      await userEvent.click(retryOf('Failed'));
      await waitFor(() => expect(retryOf('Failed')).toBeDisabled());
      await userEvent.click(retryOf('Failed'), { pointerEventsCheck: 0 });
      expect(api.calls('POST /import/sync/:accountUuid')).toHaveLength(1);
      answer({
        success: true,
        status: 'completed',
        message: 'Account sync completed successfully',
        result: { success: true, status: 'completed', transactionsImported: 0, transactionsUpdated: 0, balanceAdjustments: 0, message: 'done' },
      });
      await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
      expect(api.calls('POST /import/sync/:accountUuid')).toHaveLength(1);
    });

    it('syncs the whole ledger again for a failed sync of the whole ledger', async () => {
      const api = await open('/import/sync-history', [LOGS[0], WHOLE], {
        'POST /import/sync': { success: false, status: 'failed', message: 'Sync failed: SimpleFin could not be reached.' },
      });
      await userEvent.click(retryOf('Failed'));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Sync failed: SimpleFin could not be reached.'));
      expect(api.calls('POST /import/sync')).toHaveLength(1);
      expect(api.calls('POST /import/sync/:accountUuid')).toHaveLength(0);
    });

    it("says the server's refusal (another sync started meanwhile) and reads the list again", async () => {
      const api = await open('/import/sync-history', [LOGS[0], WHOLE], {
        'POST /import/sync': apiError(409, 'A sync of this tenant is already running. Try again when it finishes.', 'SYNC_IN_PROGRESS'),
      });
      const before = listCalls(api).length;
      await userEvent.click(retryOf('Failed'));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/already running/)));
      await waitFor(() => expect(listCalls(api).length).toBeGreaterThan(before));
    });

    it("is off, saying why, while the ledger doesn't allow a manual sync", async () => {
      const api = await open('/import/sync-history', LOGS, { 'GET /import/settings': importSettings(false) });
      await waitFor(() => expect(retryOf('Failed')).toHaveAccessibleDescription('Manual sync is turned off for this ledger'));
      expect(retryOf('Failed')).toBeDisabled();
      await userEvent.click(retryOf('Failed'), { pointerEventsCheck: 0 });
      expect(api.calls('POST /import/sync/:accountUuid')).toHaveLength(0);
    });

    it('is off, saying why, while another sync of the ledger is running', async () => {
      const running = log({ id: 9, uuid: uuidOf(9), sync_status: 'started', sync_end_time: null, sync_start_time: new Date(Date.now() - 60_000).toISOString() });
      await open('/import/sync-history', [running, ...LOGS]);
      await waitFor(() => expect(retryOf('Failed')).toHaveAccessibleDescription('A sync is running: try again when it ends'));
      expect(retryOf('Failed')).toBeDisabled();
    });

    it('is not held off by a sync a stopped server left running hours ago', async () => {
      const stale = log({ id: 9, uuid: uuidOf(9), sync_status: 'started', sync_end_time: null, sync_start_time: new Date(Date.now() - 3 * 3_600_000).toISOString() });
      await open('/import/sync-history', [stale, ...LOGS]);
      await waitFor(() => expect(retryOf('Failed')).toBeEnabled());
    });

    it('comes back on its own once a running sync is older than any sync takes, with no new answer', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
      try {
        // Began 59 minutes 55 seconds ago, and the log keeps saying so.
        const running = log({ id: 9, uuid: uuidOf(9), sync_status: 'started', sync_end_time: null, sync_start_time: new Date(Date.now() - 3_595_000).toISOString() });
        await open('/import/sync-history', [running, ...LOGS]);
        await waitFor(() => expect(retryOf('Failed')).toBeDisabled());
        await vi.advanceTimersByTimeAsync(15_000);
        await waitFor(() => expect(retryOf('Failed')).toBeEnabled());
      } finally {
        vi.useRealTimers();
      }
    });

    it('is off, saying why, for an account no longer linked to the bank', async () => {
      const unlinked = log({ ...LOGS[1], account_id: 8 });
      await open('/import/sync-history', [LOGS[0], unlinked]);
      await waitFor(() => expect(retryOf('Failed')).toHaveAccessibleDescription('This account is no longer linked to the bank'));
      expect(retryOf('Failed')).toBeDisabled();
    });
  });
});
