import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import PriceSyncSettingsPage from '../PriceSyncSettingsPage';

/**
 * Settings → Price sync: the organization's daily price fetch (its switch, its schedule, a run
 * now, the run log) and this ledger's cleanup of unused imported funds.
 */

// jsdom lacks the pointer-capture and scroll APIs Radix Select calls.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

const ORG = '01a1dbe9-0000-7000-8000-000000000001';
const auth = vi.hoisted(() => ({
  orgRole: 'admin' as 'admin' | 'member',
  isDeploymentAdmin: false,
  activeOrganization: { uuid: '01a1dbe9-0000-7000-8000-000000000001', name: 'Family' },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ZONES = [
  { value: 'UTC', label: 'UTC', offset: 'UTC+0' },
  { value: 'America/New_York', label: 'Eastern Time', offset: 'UTC-5/-4' },
  { value: 'Asia/Tokyo', label: 'Tokyo', offset: 'UTC+9' },
];
const SETTINGS = { organization_id: 1, enabled: false, schedule_time: '17:00', timezone: 'America/New_York', provider: 'stooq', last_run_at: null };
const run = (over: Record<string, unknown>) => ({
  id: 1,
  uuid: '01a1dbe9-0000-7000-8000-0000000000a1',
  organization_id: 1,
  run_status: 'success',
  run_trigger: 'scheduler',
  started_at: '2026-11-13T22:00:00.000Z',
  completed_at: '2026-11-13T22:00:09.000Z',
  tenants_synced: 1,
  securities_total: 6,
  prices_updated: 6,
  prices_failed: 0,
  snapshots_written: 1,
  error_message: null,
  user_id: null,
  created_at: '2026-11-13T22:00:00.000Z',
  updated_at: '2026-11-13T22:00:09.000Z',
  ...over,
});

const routes = (over: Record<string, unknown> = {}) => {
  let settings = { ...SETTINGS };
  return {
    'GET /organizations/:uuid/price-sync/settings': () => settings,
    'PUT /organizations/:uuid/price-sync/settings': (req: ApiRequest) => (settings = { ...settings, ...(req.body as object) }),
    'GET /organizations/:uuid/price-sync/runs': { runs: [], total: 0, limit: 20, offset: 0 },
    'GET /settings/timezones': ZONES,
    'GET /investments/securities/cleanup/pass-through-unused': { count: 0, samples: [] },
    ...over,
  };
};

const renderPage = () => renderWithProviders(<Theme><PriceSyncSettingsPage /></Theme>, { route: '/settings/price-sync' });

describe('PriceSyncSettingsPage', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    vi.unstubAllGlobals();
    auth.orgRole = 'admin';
  });

  it("says it is the organization admins' when someone else opens it, and asks the server for nothing", () => {
    auth.orgRole = 'member';
    const api = mockApi(routes());
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Price sync' })).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Organization admins only');
    expect(screen.queryByRole('button', { name: 'Run now' })).not.toBeInTheDocument();
    expect(api.requests).toEqual([]);
  });

  it('shows the saved schedule, turns the sync on at once, and saves a new time and zone', async () => {
    const api = mockApi(routes());
    const user = userEvent.setup();
    renderPage();

    const zone = await screen.findByRole('combobox', { name: 'Time zone' });
    await waitFor(() => expect(zone).toHaveTextContent('Eastern Time (UTC-5/-4)'));
    expect(screen.getByLabelText('Daily run time')).toHaveValue('17:00');

    // The switch saves by itself.
    await user.click(screen.getByRole('switch', { name: /Daily price sync/ }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Price sync enabled'));
    expect(api.calls('PUT /organizations/:uuid/price-sync/settings').map((request) => request.body)).toEqual([{ enabled: true }]);
    expect(api.calls('PUT /organizations/:uuid/price-sync/settings')[0].params.uuid).toBe(ORG);

    await user.click(zone);
    await user.click(await screen.findByRole('option', { name: 'Tokyo (UTC+9)' }));
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Schedule saved'));
    expect(api.calls('PUT /organizations/:uuid/price-sync/settings')[1].body).toEqual({ schedule_time: '17:00', timezone: 'Asia/Tokyo' });
  });

  it('takes a zone the list does not offer, typed by name', async () => {
    const api = mockApi(routes());
    const user = userEvent.setup();
    renderPage();

    const zone = await screen.findByRole('combobox', { name: 'Time zone' });
    await waitFor(() => expect(zone).toHaveTextContent('Eastern Time (UTC-5/-4)'));
    await user.click(zone);
    await user.click(await screen.findByRole('option', { name: 'Another zone…' }));
    const typed = screen.getByRole('textbox', { name: 'Time zone' });
    await user.clear(typed);
    await user.type(typed, 'Europe/Zurich');
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    await waitFor(() =>
      expect(api.calls('PUT /organizations/:uuid/price-sync/settings').map((request) => request.body)).toEqual([
        { schedule_time: '17:00', timezone: 'Europe/Zurich' },
      ]),
    );
    // Back to the list, the typed zone is still the one chosen.
    await user.click(screen.getByRole('button', { name: 'Choose from the list' }));
    expect(screen.getByRole('combobox', { name: 'Time zone' })).toHaveTextContent('Europe/Zurich');
  });

  it('runs now, and lists the runs with what failed', async () => {
    const api = mockApi(
      routes({
        'GET /organizations/:uuid/price-sync/runs': {
          runs: [
            run({}),
            run({ id: 2, uuid: '01a1dbe9-0000-7000-8000-0000000000a2', run_status: 'partial', run_trigger: 'user', prices_updated: 4, prices_failed: 2, error_message: '2 tickers had no price' }),
          ],
          total: 2,
          limit: 20,
          offset: 0,
        },
        'POST /organizations/:uuid/price-sync/run': { run_id: 3, status: 'success', tenants_synced: 1, prices_updated: 6, prices_failed: 0, snapshots_written: 1 },
      }),
    );
    const user = userEvent.setup();
    renderPage();

    const runs = await screen.findByRole('region', { name: 'Recent runs' });
    const rows = await within(runs).findAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent('Success');
    expect(rows[1]).toHaveTextContent('Scheduled');
    expect(rows[2]).toHaveTextContent('Partial');
    expect(rows[2]).toHaveTextContent('Manual');
    expect(rows[2]).toHaveTextContent('4 (2 failed)');
    expect(rows[2]).toHaveTextContent('2 tickers had no price');

    await user.click(screen.getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Sync success: 6 prices updated'));
    expect(api.calls('POST /organizations/:uuid/price-sync/run')).toHaveLength(1);
  });

  it('removes the unused funds after a confirmation that says how many', async () => {
    const api = mockApi(
      routes({
        'GET /investments/securities/cleanup/pass-through-unused': {
          count: 2,
          samples: [
            { uuid: '01a1dbe9-0000-7000-8000-0000000000b1', ticker: 'OLDFND', name: 'Old Fund' },
            { uuid: '01a1dbe9-0000-7000-8000-0000000000b2', ticker: 'GONEX', name: 'Gone Index' },
          ],
        },
        'DELETE /investments/securities/cleanup/pass-through-unused': { deleted: 2 },
      }),
    );
    const user = userEvent.setup();
    renderPage();

    const cleanup = await screen.findByRole('region', { name: 'Clean up imported funds' });
    expect(await within(cleanup).findByText('2 unused')).toBeInTheDocument();
    expect(within(cleanup).getByText(/OLDFND, GONEX/)).toBeInTheDocument();
    await user.click(within(cleanup).getByRole('button', { name: 'Remove unused funds' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('permanently removes 2 pass-through (fund) securities');
    await user.click(within(dialog).getByRole('button', { name: 'Remove 2' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Removed 2 unused funds'));
    expect(api.calls('DELETE /investments/securities/cleanup/pass-through-unused')).toHaveLength(1);
  });

  it('has nothing to remove when no fund is unused, and links to the cost-basis settings', async () => {
    mockApi(routes());
    renderPage();
    const cleanup = await screen.findByRole('region', { name: 'Clean up imported funds' });
    expect(await within(cleanup).findByText('0 unused')).toBeInTheDocument();
    expect(within(cleanup).getByRole('button', { name: 'Remove unused funds' })).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Cost-basis settings' })).toHaveAttribute('href', '/investments/settings');
  });
});
