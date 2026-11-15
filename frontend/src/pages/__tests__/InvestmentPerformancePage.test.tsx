import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { pinTimeZone } from '../../test/timeZone';
import { apiError, mockApi, labelledLine } from '../../test/apiServer';
import InvestmentPerformancePage from '../InvestmentPerformancePage';

// The chart itself is nivo's; what it is given is read from the figure's own data table.
vi.mock('@nivo/line', () => ({ ResponsiveLine: () => null }));

pinTimeZone('America/Los_Angeles', '2026-10-15T20:00:00Z');
afterEach(() => vi.unstubAllGlobals());

const PERFORMANCE = 'GET /investments/reports/performance';
const VALUES = 'GET /investments/reports/value-series';

const performance = (overrides: Record<string, unknown> = {}) => ({
  account: null,
  start_date: '2025-01-10',
  end_date: '2026-10-15',
  begin_value: 0,
  // 1200.10 - 1000.30 as floats is 199.79999…: the growth is worked out in cents.
  current_value: 1200.1,
  net_invested: 1000.3,
  total_contributed: 1100.3,
  total_distributed: 100,
  total_fees: 12.5,
  unpriced_securities: 0,
  irr: 0.051,
  twr: 0.0988,
  total_return: 0.1997,
  annualized_return: 0.1082,
  timeline: [
    { date: '2025-01-10', net_invested: 600.3 },
    { date: '2025-06-02', net_invested: 1100.3 },
    { date: '2026-02-03', net_invested: 1000.3 },
  ],
  note: 'IRR is money-weighted; TWR is Modified Dietz.',
  ...overrides,
});

const answers = (overrides: Record<string, unknown> = {}) => mockApi({ [PERFORMANCE]: performance(), [VALUES]: { series: [] }, ...overrides });
const renderPage = (route = '/investments/performance') => renderWithProviders(<Theme><InvestmentPerformancePage /></Theme>, { route });
const returns = () => within(screen.getByRole('group', { name: 'Returns' }));
const figures = () => within(screen.getByRole('group', { name: 'The period in figures' }));
/** The chart's data table, opened: one row per point of each line. */
const chartRows = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Show data' }));
  return screen.getAllByRole('row').slice(1).map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));
};

describe('InvestmentPerformancePage', () => {
  it('shows both returns with a line saying what each is, and the growth as value minus money in', async () => {
    answers();
    renderPage();
    const band = within(await screen.findByRole('group', { name: 'Returns' }));

    expect(labelledLine(band.getByText('IRR (money-weighted)'))).toContain('+5.10%Your yearly return, counting when each dollar went in.');
    expect(labelledLine(band.getByText('TWR (time-weighted)'))).toContain("+9.88%The investments' own return, whatever you added or took out.");
    expect(labelledLine(band.getByText('Growth'))).toBe('Growth+$199.80Value minus money in');
  });

  it('defines each return behind its info button', async () => {
    answers();
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'About IRR' }));
    expect(await screen.findByRole('dialog', { name: 'About IRR' })).toHaveTextContent(/internal rate of return/);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'About TWR' }));
    expect(await screen.findByRole('dialog', { name: 'About TWR' })).toHaveTextContent(/Modified Dietz/);
  });

  it('keeps the figures behind the returns: value, money in and out, total return, fees', async () => {
    answers();
    renderPage();
    await screen.findByRole('group', { name: 'Returns' });

    expect(labelledLine(figures().getByText('Current value'))).toBe('Current value$1,200.10On Oct 15, 2026');
    expect(labelledLine(figures().getByText('Money in'))).toBe('Money in$1,000.30$1,100.30 in, $100.00 out');
    expect(labelledLine(figures().getByText('Total return'))).toBe('Total return+19.97%+10.82% a year');
    expect(labelledLine(figures().getByText('Fees'))).toBe('Fees$12.50Standalone fees; the returns are before them');
  });

  it('covers the whole history until a period is chosen, then asks both reports from its first day', async () => {
    const api = answers();
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('group', { name: 'Returns' });
    expect(api.calls(PERFORMANCE).map((call) => call.query.get('start_date'))).toEqual([null]);
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Jan 10, 2025 to Oct 15, 2026')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '1 year' }));
    await waitFor(() => expect(api.calls(PERFORMANCE)).toHaveLength(2));
    // A year before today in the browser's zone (still Oct 15 in Los Angeles).
    expect(api.calls(PERFORMANCE)[1]!.query.get('start_date')).toBe('2025-10-15');
    expect(api.calls(VALUES).map((call) => call.query.get('start_date'))).toEqual([null, '2025-10-15']);
    expect(api.unhandled).toEqual([]);
  });

  it('opens on the period the address names', async () => {
    const api = answers();
    renderPage('/investments/performance?range=3m');
    await screen.findByRole('group', { name: 'Returns' });
    expect(api.calls(PERFORMANCE)[0]!.query.get('start_date')).toBe('2026-07-15');
    expect(screen.getByRole('button', { name: '3 months' })).toHaveAttribute('aria-pressed', 'true');
  });

  it("draws money in as steps and today's value as a level when no daily values are recorded", async () => {
    answers();
    const user = userEvent.setup();
    renderPage();
    const chart = await screen.findByRole('region', { name: 'Invested vs current value' });
    expect(within(chart).getByText('Solid = value today, dashed = money in')).toBeInTheDocument();
    expect(within(chart).getByText('$1,000.30 of money in; worth $1,200.10 on Oct 15, 2026.')).toBeInTheDocument();

    expect(await chartRows(user)).toEqual([
      ['Money in', 'Jan 10, 2025', '$0.00'],
      ['Money in', 'Jan 10, 2025', '$600.30'],
      ['Money in', 'Jun 2, 2025', '$1,100.30'],
      ['Money in', 'Feb 3, 2026', '$1,000.30'],
      ['Money in', 'Oct 15, 2026', '$1,000.30'],
    ]);
  });

  it("draws the recorded daily values as the value line, ending at today's value", async () => {
    answers({
      [VALUES]: {
        series: [
          { snapshot_date: '2024-12-31', total_value: 1, cost_basis: null, stale_securities: 0 },
          { snapshot_date: '2026-10-13', total_value: 1180, cost_basis: 1000.3, stale_securities: 0 },
          { snapshot_date: '2026-10-14', total_value: 1190.55, cost_basis: 1000.3, stale_securities: 0 },
        ],
      },
    });
    const user = userEvent.setup();
    renderPage();
    const chart = await screen.findByRole('region', { name: 'Invested vs current value' });
    expect(await within(chart).findByText('Solid = value, dashed = money in')).toBeInTheDocument();

    // The day before the period isn't drawn.
    expect((await chartRows(user)).filter(([line]) => line === 'Value')).toEqual([
      ['Value', 'Oct 13, 2026', '$1,180.00'],
      ['Value', 'Oct 14, 2026', '$1,190.55'],
      ['Value', 'Oct 15, 2026', '$1,200.10'],
    ]);
  });

  it("says why when the returns can't be worked out, and shows a dash for each", async () => {
    const note = "1 held security has no price for the period's start or end, so the returns can't be computed. Add a price to see them.";
    answers({ [PERFORMANCE]: performance({ unpriced_securities: 1, irr: null, twr: null, total_return: null, annualized_return: null, note }) });
    renderPage();
    expect(await screen.findByText(note)).toBeInTheDocument();
    expect(labelledLine(returns().getByText('IRR (money-weighted)'))).toContain('—');
    expect(labelledLine(returns().getByText('TWR (time-weighted)'))).toContain('—');
    expect(labelledLine(figures().getByText('Total return'))).toBe('Total return—Growth as a share of money in');
  });

  it('colours a loss as one', async () => {
    answers({ [PERFORMANCE]: performance({ irr: -0.02, twr: -0.031, current_value: 900.3, total_return: -0.1 }) });
    renderPage();
    const band = within(await screen.findByRole('group', { name: 'Returns' }));
    expect(labelledLine(band.getByText('IRR (money-weighted)'))).toContain('-2.00%');
    expect(labelledLine(band.getByText('Growth'))).toBe('Growth($100.00)Value minus money in');
  });

  it('says what a period starts from when it starts with a value', async () => {
    answers({ [PERFORMANCE]: performance({ start_date: '2026-07-15', begin_value: 500 }) });
    renderPage('/investments/performance?range=3m');
    await screen.findByRole('group', { name: 'Returns' });
    expect(labelledLine(figures().getByText('Money in'))).toBe('Money in$1,000.30$500.00 at the start, $1,100.30 in, $100.00 out');
  });

  it('offers to try again when the report fails, inside the page', async () => {
    answers({ [PERFORMANCE]: apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: "Performance didn't load" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });
});
