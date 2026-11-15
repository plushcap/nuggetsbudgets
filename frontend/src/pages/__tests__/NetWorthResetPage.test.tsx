import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi } from '../../test/apiServer';
import NetWorthResetPage from '../NetWorthResetPage';

/**
 * Settings → Net worth rebuild: one button, confirmed, that clears the snapshots and then
 * rebuilds the history, shown as three steps; the last is the person's, with a link to the
 * report.
 */

vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});

const REBUILT = {
  message: 'Successfully rebuilt net worth history from earliest transaction',
  snapshots_created: 400,
  weekly_aggregates: 58,
  monthly_aggregates: 14,
  earliest_date: '2025-10-11',
  latest_date: '2026-11-14',
  total_days: 400,
};

const renderPage = () => renderWithProviders(<Theme><NetWorthResetPage /></Theme>, { route: '/settings/net-worth-reset' });
const step = (name: RegExp) => screen.getAllByRole('listitem').find((item) => name.test(item.textContent ?? ''))!;

const start = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Rebuild net worth history' }));
  await user.click(await screen.findByRole('button', { name: 'Rebuild net worth' }));
};

describe('NetWorthResetPage', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it('says when to use it, and shows the three steps before anything runs', () => {
    const api = mockApi({});
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Net worth rebuild' })).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('When to use this');
    expect(screen.getByRole('note')).toHaveTextContent('it changes no transactions');
    const steps = within(screen.getByRole('list', { name: 'Rebuild steps' })).getAllByRole('listitem');
    expect(steps.map((item) => item.textContent)).toEqual(['1Clear snapshots (To do)', '2Rebuild history (To do)', '3Check results (To do)']);
    expect(api.requests).toEqual([]);
  });

  it('does nothing when the confirmation is cancelled', async () => {
    const api = mockApi({});
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Rebuild net worth history' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(api.requests).toEqual([]);
  });

  it('clears, then rebuilds, and says what each step did', async () => {
    const api = mockApi({
      'DELETE /net-worth/clear': { message: 'Successfully deleted 472 net worth snapshots (all aggregation levels)', deleted_count: 472 },
      'POST /net-worth/rebuild': REBUILT,
    });
    const user = userEvent.setup();
    renderPage();
    await start(user);

    expect(await screen.findByText('472 removed')).toBeInTheDocument();
    expect(await screen.findByText(/Created 400 daily snapshots, 58 weekly aggregates, 14 monthly aggregates, from .*2025.* to .*2026/)).toBeInTheDocument();
    expect(api.requests.map((request) => `${request.method} ${request.path}`)).toEqual(['DELETE /net-worth/clear', 'POST /net-worth/rebuild']);
    expect(step(/Clear snapshots/)).toHaveTextContent('(Done)');
    expect(step(/Rebuild history/)).toHaveTextContent('400 days');
    // The last step is the person's: it stays on the page and points at the report.
    expect(within(step(/Check results/)).getByRole('link', { name: 'Open the net worth report' })).toHaveAttribute('href', '/reports/networth');
    const { default: toast } = await import('react-hot-toast');
    expect(toast.success).toHaveBeenCalledWith('Net worth history was rebuilt');
    expect(screen.getByRole('button', { name: 'Rebuild net worth history' })).toBeEnabled();
  });

  it('says the snapshots are gone when the rebuild fails after clearing', async () => {
    mockApi({
      'DELETE /net-worth/clear': { message: 'Successfully deleted 12 net worth snapshots (all aggregation levels)', deleted_count: 12 },
      'POST /net-worth/rebuild': apiError(500, 'Failed to rebuild net worth history', 'INTERNAL_ERROR'),
    });
    const user = userEvent.setup();
    renderPage();
    await start(user);

    expect(await screen.findByRole('alert')).toHaveTextContent('The old snapshots were deleted, but the history was not rebuilt. Run it again.');
    expect(step(/Clear snapshots/)).toHaveTextContent('12 removed');
    expect(step(/Rebuild history/)).toHaveTextContent("Didn't finish");
    const { default: toast } = await import('react-hot-toast');
    expect(toast.error).toHaveBeenCalledWith('Failed to rebuild net worth history');
  });

  it('rebuilds nothing when clearing fails', async () => {
    const api = mockApi({ 'DELETE /net-worth/clear': apiError(500, 'Failed to clear', 'INTERNAL_ERROR') });
    const user = userEvent.setup();
    renderPage();
    await start(user);

    expect(await screen.findByRole('alert')).toHaveTextContent("The snapshots weren't cleared, so nothing was rebuilt. Try again.");
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rebuild net worth history' })).toBeEnabled());
    expect(api.calls('POST /net-worth/rebuild')).toEqual([]);
  });
});
