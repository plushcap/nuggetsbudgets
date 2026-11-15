import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { pinTimeZone } from '../../test/timeZone';
import { apiError, mockApi, type ApiRequest } from '../../test/apiServer';
import InvestmentValueSeriesPage from '../InvestmentValueSeriesPage';

// The chart itself is nivo's; what it is given is read from the figure's own data table.
vi.mock('@nivo/line', () => ({ ResponsiveLine: () => null }));

pinTimeZone('America/Los_Angeles', '2026-10-15T20:00:00Z');
afterEach(() => vi.unstubAllGlobals());

const VALUES = 'GET /investments/reports/value-series';
const day = (snapshot_date: string, total_value: number, cost_basis: number | null = null, stale_securities = 0) => ({
  snapshot_date,
  total_value,
  cost_basis,
  stale_securities,
});
const RECENT = [day('2026-10-12', 1000, 900), day('2026-10-13', 1010.5, 900), day('2026-10-14', 1025.25, null)];

const renderPage = (route = '/investments/value-series') => renderWithProviders(<Theme><InvestmentValueSeriesPage /></Theme>, { route });
const starts = (api: ReturnType<typeof mockApi>) => api.calls(VALUES).map((call) => call.query.get('start_date'));
const dataRows = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Show data' }));
  return screen.getAllByRole('row').slice(1).map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));
};

describe('InvestmentValueSeriesPage', () => {
  it('opens on the last three months, and asks from a range\'s first day when another is chosen', async () => {
    const api = mockApi({ [VALUES]: { series: RECENT } });
    const user = userEvent.setup();
    renderPage();
    const chart = await screen.findByRole('region', { name: 'Portfolio value' });
    // Three months before today in the browser's zone (Oct 15 in Los Angeles).
    expect(starts(api)).toEqual(['2026-07-15']);
    expect(screen.getByRole('button', { name: '3 months' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(chart).getByText('$1,000.00 on Oct 12, 2026, $1,025.25 on Oct 14, 2026; 3 days.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '3 years' }));
    await waitFor(() => expect(starts(api)).toEqual(['2026-07-15', '2023-10-15']));
    await user.click(screen.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(starts(api)).toEqual(['2026-07-15', '2023-10-15', null]));
    expect(api.unhandled).toEqual([]);
  });

  it('opens on the range the address names', async () => {
    const api = mockApi({ [VALUES]: { series: RECENT } });
    renderPage('/investments/value-series?range=1y');
    await screen.findByRole('region', { name: 'Portfolio value' });
    expect(starts(api)).toEqual(['2025-10-15']);
  });

  it("lists each day's value and basis, with no basis where none was recorded", async () => {
    mockApi({ [VALUES]: { series: RECENT } });
    const user = userEvent.setup();
    renderPage();
    const chart = await screen.findByRole('region', { name: 'Portfolio value' });
    expect(within(chart).getByText('Daily close · solid = value, dashed = cost basis')).toBeInTheDocument();
    expect(await dataRows(user)).toEqual([
      ['Oct 12, 2026', '$1,000.00', '$900.00', '—'],
      ['Oct 13, 2026', '$1,010.50', '$900.00', '—'],
      ['Oct 14, 2026', '$1,025.25', '—', '—'],
    ]);
  });

  it('says how many days are estimates, and which, when holdings were valued on an earlier close', async () => {
    mockApi({ [VALUES]: { series: [day('2026-10-10', 990, 900, 2), day('2026-10-11', 995, 900, 1), ...RECENT] } });
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText(/2 days include positions valued on a carried-forward \(stale\) close/)).toBeInTheDocument();
    expect((await dataRows(user)).map((row) => row[3])).toEqual(['2 holdings', '1 holding', '—', '—', '—']);
  });

  it('says where no value was recorded instead of drawing across it', async () => {
    mockApi({ [VALUES]: { series: [day('2026-08-01', 900), day('2026-08-02', 905), day('2026-08-20', 950), ...RECENT] } });
    renderPage();
    // Two stretches (Aug 2 to Aug 20, Aug 20 to Oct 12): the longest is named.
    expect(await screen.findByText(/2 stretches of more than 5 days have no recorded value, the longest between Aug 20, 2026 and Oct 12, 2026\./)).toBeInTheDocument();
    expect(screen.queryByText(/carried-forward/)).toBeNull();
  });

  it('names the one stretch when there is only one', async () => {
    mockApi({ [VALUES]: { series: [day('2026-09-20', 950), ...RECENT] } });
    renderPage();
    expect(await screen.findByText(/No value was recorded between Sep 20, 2026 and Oct 12, 2026\./)).toBeInTheDocument();
  });

  it('offers the whole history when the range has no values but earlier days do', async () => {
    const api = mockApi({
      [VALUES]: (request: ApiRequest) => ({ series: request.query.get('start_date') ? [] : [day('2025-03-01', 800), day('2025-03-02', 810)] }),
    });
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('No values recorded in this range')).toBeInTheDocument();
    expect(starts(api)).toEqual(['2026-07-15', null]);

    await user.click(screen.getByRole('button', { name: 'Show all' }));
    expect(await screen.findByRole('region', { name: 'Portfolio value' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('says how the history starts when there is none at all, with the way to price sync', async () => {
    mockApi({ [VALUES]: { series: [] } });
    renderPage();
    expect(await screen.findByText('No value history yet')).toBeInTheDocument();
    expect(screen.getByText(/Enable scheduled price sync/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open price sync' })).toHaveAttribute('href', '/settings/price-sync');
    // The range can still be changed.
    expect(screen.getByRole('button', { name: '1 year' })).toBeInTheDocument();
  });

  it('offers to try again when the history fails to load, inside the page', async () => {
    mockApi({ [VALUES]: apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: "Value history didn't load" })).toBeInTheDocument();
  });
});
