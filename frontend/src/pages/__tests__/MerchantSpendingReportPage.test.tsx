import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { budgetPeriod, spendingByMerchant, uuidFor } from '../../test/fixtures';
import { pinTimeZone } from '../../test/timeZone';
import MerchantSpendingReportPage from '../MerchantSpendingReportPage';

/**
 * Spending by merchant: the ranking of the selected month's days (or days chosen in the address),
 * a page at a time, with the top ten as a chart, and a CSV of every ranked merchant (all its
 * pages). The amounts here are made up.
 */

vi.mock('@nivo/bar', () => ({ ResponsiveBar: () => null }));
const saved = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }));
vi.mock('../../utils/saveBlob', () => ({ saveBlob: (blob: Blob, name: string) => saved.files.push({ blob, name }) }));

const periods = [budgetPeriod(2026, 2), budgetPeriod(2026, 3)];

const line = (n: number, name: string, net: string, count: number, last: string) => ({ merchant_uuid: uuidFor(5, n), name, net, transaction_count: count, last_date: last });
const all = [
  line(1, 'Corner Grocer', '-600.00', 4, '2026-03-12'),
  line(2, '=HYPERLINK("x") Cafe', '-250.50', 3, '2026-03-10'),
  line(3, 'Hardware, Barn', '-149.50', 1, '2026-03-02'),
];

/** The ranking as the route answers it: `limit` lines from `page`, the top ten whatever the page. */
const ranking = (req: ApiRequest) => {
  const page = Number(req.query.get('page') ?? 1);
  const limit = Number(req.query.get('limit') ?? 25);
  return spendingByMerchant({
    start_date: req.query.get('start_date') ?? '',
    end_date: req.query.get('end_date') ?? '',
    total_net: '-1000.00',
    merchant_count: all.length,
    no_merchant: { net: '-12.00', transaction_count: 2 },
    top: all,
    page,
    limit,
    merchants: all.slice((page - 1) * limit, page * limit),
  });
};

let api: ReturnType<typeof mockApi>;
const renderPage = (route = '/reports/spending-by-merchant?period=2026-03', routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({ 'GET /budgets/periods': periods, 'GET /reports/spending-by-merchant': ranking, 'GET /settings/general': [], ...routes });
  return renderWithProviders(<Theme><MerchantSpendingReportPage /></Theme>, { route });
};

const tableRows = async () => {
  const table = within(await screen.findByRole('region', { name: 'By merchant' }));
  return table
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));
};
const asked = () => api.calls('GET /reports/spending-by-merchant').map((req) => Object.fromEntries(req.query));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
  saved.files = [];
});

describe('Spending by merchant', () => {
  pinTimeZone('UTC', '2026-03-14T12:00:00Z');

  it("ranks the selected month's merchants: net, how often, the average and the share", async () => {
    renderPage();
    expect(await tableRows()).toEqual([
      ['1', 'Corner Grocer', '($600.00)', '4', '($150.00)', 'Mar 12, 2026', '60.0%'],
      ['2', '=HYPERLINK("x") Cafe', '($250.50)', '3', '($83.50)', 'Mar 10, 2026', '25.1%'],
      ['3', 'Hardware, Barn', '($149.50)', '1', '($149.50)', 'Mar 2, 2026', '15.0%'],
    ]);
    expect(asked()[0]).toEqual({ start_date: '2026-03-01', end_date: '2026-03-31', page: '1', limit: '25' });
    expect(screen.getByRole('link', { name: 'Corner Grocer' })).toHaveAttribute('href', `/settings/merchants/${uuidFor(5, 1)}/view`);
    const band = within(screen.getByRole('group', { name: 'Spending in March 2026' }));
    expect(band.getByText('($1,000.00)')).toBeInTheDocument();
    expect(band.getByText('3 merchants')).toBeInTheDocument();
    expect(band.getByText('($12.00)')).toBeInTheDocument();
    // The chart, and its numbers as a table behind "Show data", the biggest first.
    expect(screen.getByRole('img', { name: 'Top merchants' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show data' }));
    const data = within(screen.getByRole('table', { name: 'Top merchants' }));
    expect(data.getAllByRole('row').slice(1).map((row) => row.textContent)).toEqual(['Corner Grocer($600.00)', '=HYPERLINK("x") Cafe($250.50)', 'Hardware, Barn($149.50)']);
  });

  it('reads days chosen in the address instead of the month', async () => {
    renderPage('/reports/spending-by-merchant?start_date=2026-01-05&end_date=2026-02-10');
    await tableRows();
    expect(asked()[0]).toMatchObject({ start_date: '2026-01-05', end_date: '2026-02-10' });
    expect(screen.getByText('Insights · Jan 5, 2026 – Feb 10, 2026')).toBeInTheDocument();
  });

  it('says so for a range that ends before it starts, and asks for nothing', async () => {
    renderPage('/reports/spending-by-merchant?start_date=2026-03-10&end_date=2026-03-01');
    expect(await screen.findByText('The range ends before it starts')).toBeInTheDocument();
    expect(asked()).toEqual([]);
  });

  it('exports every ranked merchant, all pages, as the table shows them, each cell escaped', async () => {
    renderPage();
    await tableRows();
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(saved.files).toHaveLength(1));
    expect(saved.files[0].name).toBe('spending-by-merchant-2026-03-01-to-2026-03-31.csv');
    // The CSV asks for the largest pages the route takes.
    expect(asked().slice(1)).toEqual([{ start_date: '2026-03-01', end_date: '2026-03-31', page: '1', limit: '200' }]);
    expect(await saved.files[0].blob.text()).toBe(
      [
        'rank,merchant,net,transactions,average,last_transaction,share_of_spending',
        '1,Corner Grocer,-600.00,4,-150.00,2026-03-12,60.0%',
        `2,"'=HYPERLINK(""x"") Cafe",-250.50,3,-83.50,2026-03-10,25.1%`,
        '3,"Hardware, Barn",-149.50,1,-149.50,2026-03-02,15.0%',
      ].join('\n'),
    );
  });

  it("reads the month's days when the address's days aren't real ones", async () => {
    renderPage('/reports/spending-by-merchant?period=2026-03&start_date=2026-02-30&end_date=2026-03-10');
    await tableRows();
    expect(asked()[0]).toMatchObject({ start_date: '2026-03-01', end_date: '2026-03-31' });
  });

  it('offers the first page when the address names one past the last', async () => {
    renderPage('/reports/spending-by-merchant?period=2026-03&page=9');
    expect(await screen.findByText('No merchants on this page')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Go to the first page' }));
    expect(await tableRows()).toHaveLength(3);
  });

  it('says so when nothing was spent with a merchant', async () => {
    renderPage('/reports/spending-by-merchant?period=2026-03', {
      'GET /reports/spending-by-merchant': (req: ApiRequest) => ({ ...ranking(req), total_net: '0.00', merchant_count: 0, top: [], merchants: [] }),
    });
    expect(await screen.findByText('No spending with a merchant')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export CSV' })).not.toBeInTheDocument();
  });
});
