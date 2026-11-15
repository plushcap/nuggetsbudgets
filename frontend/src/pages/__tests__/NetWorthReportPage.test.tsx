import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import type { currentNetWorthAnswerSchema, netWorthSnapshotResponseSchema } from '@nuggets/shared';
import type { z } from 'zod';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest } from '../../test/apiServer';
import NetWorthReportPage from '../NetWorthReportPage';

/**
 * The net worth report: today's figures in the band (GET /net-worth/current, computed when
 * read), the history of the chosen range as a chart and a table, and its CSV. The amounts here
 * are made up.
 */

// The chart needs a laid-out DOM; NetWorthChart has its own tests.
vi.mock('@nivo/line', () => ({ ResponsiveLine: () => null }));
const saved = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }));
vi.mock('../../utils/saveBlob', () => ({ saveBlob: (blob: Blob, name: string) => saved.files.push({ blob, name }) }));

type PointWire = z.input<typeof netWorthSnapshotResponseSchema>;

const point = (snapshot_date: string, assets: string, liabilities: string, netWorth: string): PointWire => ({
  snapshot_date,
  total_assets: assets,
  total_liabilities: liabilities,
  net_worth: netWorth,
  account_count: 4,
  active_account_count: 0,
  id: 0,
  uuid: '',
  snapshot_trigger: 'aggregation',
  aggregation_level: 'monthly',
  source_snapshot_count: 0,
  calculation_method: 'aggregated',
  is_interpolated: false,
  created_at: '2026-03-14T12:00:00.000Z',
  updated_at: '2026-03-14T12:00:00.000Z',
});

const current: z.input<typeof currentNetWorthAnswerSchema> = {
  current_net_worth: {
    snapshot_date: '2026-03-14',
    total_assets: '90500.25',
    total_liabilities: '12000.00',
    net_worth: '78500.25',
    account_count: 6,
    active_account_count: 5,
  },
};

// Newest first, as the API answers.
const months = [
  point('2026-03-01', '90000.00', '12100.00', '77900.00'),
  point('2026-02-01', '88000.00', '12400.00', '75600.00'),
  point('2026-01-01', '87500.50', '12500.00', '75000.50'),
];
// The days the band reads: the last day of February is the one it compares today with.
const days = [
  point('2026-03-14', '90500.25', '12000.00', '78500.25'),
  point('2026-02-28', '88200.00', '12300.00', '75900.00'),
  point('2026-02-27', '88100.00', '12300.00', '75800.00'),
];

const historyRoute = (req: ApiRequest) => {
  const history = req.query.get('period') === 'day' ? days : months;
  return { history, meta: { count: history.length, fill_gaps: true, limit: Number(req.query.get('limit')), period: req.query.get('period') } };
};

const renderPage = (route = '/reports/networth') => renderWithProviders(<Theme><NetWorthReportPage /></Theme>, { route });

afterEach(() => {
  vi.unstubAllGlobals();
  saved.files = [];
});

describe('NetWorthReportPage', () => {
  it("shows today's net worth, assets and liabilities, each with its change since the end of last month", async () => {
    mockApi({ 'GET /net-worth/current': current, 'GET /net-worth/history': historyRoute });
    renderPage();

    const band = await screen.findByRole('group', { name: 'Net worth today' });
    expect(within(band).getByText('$78,500.25')).toBeInTheDocument();
    expect(within(band).getByText('$90,500.25')).toBeInTheDocument();
    // What is owed reads as the ledger writes a negative amount.
    expect(within(band).getByText('($12,000.00)')).toBeInTheDocument();
    await waitFor(() => expect(within(band).getAllByText(/since Feb 28/)).toHaveLength(3));
    expect(within(band).getByText('+$2,600.25')).toBeInTheDocument(); // 78,500.25 - 75,900.00
    expect(within(band).getByText('+$2,300.25')).toBeInTheDocument(); // assets
    // Liabilities went down by 300: shown as owed, ($12,300.00) became ($12,000.00), a change of +300,
    // so the assets' change and this one add up to net worth's (2,300.25 + 300 = 2,600.25).
    expect(within(band).getByText('+$300.00')).toBeInTheDocument();
    expect(within(band).queryByText('($300.00)')).not.toBeInTheDocument();
  });

  it('lists the range newest first, each step with its change from the one before', async () => {
    mockApi({ 'GET /net-worth/current': current, 'GET /net-worth/history': historyRoute });
    renderPage();

    const table = await screen.findByRole('table');
    // The desktop table: what a phone folds into the first and the net worth cells is read below.
    const wideText = (cell: Element) => {
      const copy = cell.cloneNode(true) as Element;
      copy.querySelectorAll('.sm\\:hidden').forEach((folded) => folded.remove());
      return copy.textContent;
    };
    const rows = within(table).getAllByRole('row').map((row) => [...row.querySelectorAll('th, td')].map(wideText));
    expect(rows).toEqual([
      ['Month', 'Assets', 'Liabilities', 'Net worth', 'Change'],
      ['Mar 2026', '$90,000.00', '($12,100.00)', '$77,900.00', '+$2,300.00'],
      ['Feb 2026', '$88,000.00', '($12,400.00)', '$75,600.00', '+$599.50'],
      ['Jan 2026', '$87,500.50', '($12,500.00)', '$75,000.50', '—'],
    ]);
    // A phone shows the step and its net worth, with the other three figures folded into those cells.
    const [header, newest] = within(table).getAllByRole('row');
    expect([...header!.querySelectorAll('th')].filter((cell) => !cell.classList.contains('max-sm:hidden')).map((cell) => cell.textContent)).toEqual(['Month', 'Net worth']);
    const phoneCells = [...newest!.querySelectorAll('th, td')].filter((cell) => !cell.classList.contains('max-sm:hidden'));
    expect(phoneCells.map((cell) => [...cell.querySelectorAll('.sm\\:hidden')].map((folded) => folded.textContent))).toEqual([
      ['Assets $90,000.00', 'Liabilities ($12,100.00)'],
      ['+$2,300.00'],
    ]);
  });

  it('asks for the chosen range, and remembers it in the address', async () => {
    const api = mockApi({ 'GET /net-worth/current': current, 'GET /net-worth/history': historyRoute });
    renderPage();
    await screen.findByRole('table');
    // It opens on a year of months.
    const asked = () => api.calls('GET /net-worth/history').map((req) => `${req.query.get('period')}:${req.query.get('limit')}`);
    expect(asked()).toContain('month:12');

    await userEvent.click(screen.getByRole('button', { name: '3 months' }));
    await waitFor(() => expect(asked()).toContain('week:13'));
    expect(screen.getByRole('button', { name: '3 months' })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByRole('columnheader', { name: 'Week of' })).toBeInTheDocument();
  });

  it('opens on the range its address names', async () => {
    const api = mockApi({ 'GET /net-worth/current': current, 'GET /net-worth/history': historyRoute });
    renderPage('/reports/networth?range=5y');
    await screen.findByRole('table');
    expect(api.calls('GET /net-worth/history').map((req) => `${req.query.get('period')}:${req.query.get('limit')}`)).toContain('month:60');
    expect(screen.getByRole('button', { name: '5 years' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('exports the table as CSV: plain amounts, liabilities as owed', async () => {
    mockApi({ 'GET /net-worth/current': current, 'GET /net-worth/history': historyRoute });
    renderPage();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

    expect(saved.files).toHaveLength(1);
    expect(saved.files[0].name).toBe('net-worth-by-month.csv');
    expect(await saved.files[0].blob.text()).toBe(
      [
        'date,assets,liabilities,net_worth,change',
        '2026-03-01,90000.00,12100.00,77900.00,2300.00',
        '2026-02-01,88000.00,12400.00,75600.00,599.50',
        '2026-01-01,87500.50,12500.00,75000.50,',
      ].join('\n'),
    );
  });

  // The band is today's figure, computed now: it doesn't wait for, or depend on, the history.
  it("still shows today's net worth when there is too little history to chart", async () => {
    mockApi({
      'GET /net-worth/current': current,
      'GET /net-worth/history': (req: ApiRequest) => ({ history: [], meta: { count: 0, fill_gaps: true, limit: Number(req.query.get('limit')), period: req.query.get('period') } }),
    });
    renderPage();

    expect(await screen.findByText('$78,500.25')).toBeInTheDocument();
    expect(await screen.findByText('Not enough history to chart yet.')).toBeInTheDocument();
    expect(screen.getByText('As of Mar 14, 2026')).toBeInTheDocument();
    expect(screen.queryByText(/since/)).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export CSV' })).toBeNull();
  });

  it('says so when net worth does not load, and tries again', async () => {
    let fail = true;
    mockApi({
      'GET /net-worth/current': () => (fail ? apiError(500, 'Internal server error', 'INTERNAL_ERROR') : current),
      'GET /net-worth/history': historyRoute,
    });
    renderPage();

    expect(await screen.findByText("Net worth didn't load")).toBeInTheDocument();
    // The page keeps its heading and its tabs to the other reports.
    expect(screen.getByRole('heading', { level: 1, name: 'Net worth' })).toBeInTheDocument();
    expect(screen.queryByText('$0.00')).toBeNull();

    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('$78,500.25')).toBeInTheDocument();
  });
});
