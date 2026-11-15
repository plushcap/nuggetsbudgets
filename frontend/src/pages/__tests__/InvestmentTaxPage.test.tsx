import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, labelledLine } from '../../test/apiServer';
import { todayLocal } from '../../utils/dateUtils';
import InvestmentTaxPage from '../InvestmentTaxPage';

// The exports are downloads: what the page asks for is checked, not the browser's save.
const downloadCsv = vi.hoisted(() => vi.fn());
vi.mock('../../services/api/investments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api/investments')>()),
  downloadCsv,
}));

beforeEach(() => downloadCsv.mockReset());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sale = (ticker: string, gain: number, longTerm: boolean, washSale = false) => ({
  security_id: 1,
  ticker,
  sell_date: '2024-03-04',
  shares_consumed: 2,
  basis_consumed: 100,
  proceeds: 100 + gain,
  realized_gain_loss: gain,
  is_long_term: longTerm,
  is_wash_sale: washSale,
});

const dividends = {
  records: [
    { ticker: 'AAA', pay_date: '2024-06-28', total_amount: 12.5, is_qualified: true, is_reinvested: true },
    { ticker: 'BBB', pay_date: '2024-03-29', total_amount: 4.25, is_qualified: false, is_reinvested: false },
  ],
  total: 16.75,
  qualified: 12.5,
  ordinary: 4.25,
};

const REALIZED = 'GET /investments/reports/realized-gain-loss';
const DIVIDENDS = 'GET /investments/reports/dividend-history';
const WASH_SALES = 'GET /investments/reports/wash-sales';

const answers = (overrides: Record<string, unknown> = {}) =>
  mockApi({
    // Gains of 0.10 and 0.20 and a loss of 0.30: a float sum of them isn't zero.
    [REALIZED]: [sale('AAA', 0.1, false), sale('BBB', 0.2, false), sale('CCC', -0.3, true, true)],
    [DIVIDENDS]: dividends,
    [WASH_SALES]: [{ ticker: 'CCC', detection_date: '2024-03-20', disallowed_loss: 0.3, sell_date: '2024-03-04' }],
    ...overrides,
  });

const renderPage = (route = '/investments/tax?year=2024') => renderWithProviders(<Theme><InvestmentTaxPage /></Theme>, { route });
const stat = (label: string) => labelledLine(screen.getByText(label));
const tableOf = (title: string) => screen.getByRole('region', { name: title });
const dates = (query: URLSearchParams) => [query.get('start_date'), query.get('end_date')];

describe('InvestmentTaxPage', () => {
  it('asks for the tax year the address names, in all three reports', async () => {
    const api = answers();
    renderPage();
    await screen.findByRole('region', { name: 'Realized gain/loss' });

    for (const route of [REALIZED, DIVIDENDS, WASH_SALES]) {
      expect(api.calls(route).map((call) => dates(call.query))).toEqual([['2024-01-01', '2024-12-31']]);
    }
    expect(screen.getByText('Schedule D / Form 8949 inputs for 2024.')).toBeInTheDocument();
    expect(api.unhandled).toEqual([]);
  });

  it('opens on this year when the address names none', async () => {
    const api = answers();
    renderPage('/investments/tax');
    await screen.findByRole('region', { name: 'Realized gain/loss' });

    const year = todayLocal().slice(0, 4);
    expect(dates(api.calls(REALIZED)[0].query)).toEqual([`${year}-01-01`, `${year}-12-31`]);
    expect(screen.getByRole('combobox', { name: 'Tax year' })).toHaveTextContent(year);
  });

  // What the page showed before it had a year: everything on record.
  it('shows every year on record for ?year=all, with no dates in the requests', async () => {
    const api = answers();
    renderPage('/investments/tax?year=all');
    await screen.findByRole('region', { name: 'Realized gain/loss' });

    for (const route of [REALIZED, DIVIDENDS, WASH_SALES]) {
      expect(dates(api.calls(route)[0].query)).toEqual([null, null]);
    }
    expect(screen.getByText('Schedule D / Form 8949 inputs for every year on record.')).toBeInTheDocument();
  });

  it('sums the band in whole cents: net realized with its terms, dividends, and the disallowed losses', async () => {
    answers();
    renderPage();
    await screen.findByRole('region', { name: 'Realized gain/loss' });

    const band = within(screen.getByRole('group', { name: 'Tax totals for 2024' }));
    expect(labelledLine(band.getByText('Net realized'))).toBe('Net realized$0.00Short +$0.30 · Long ($0.30)');
    expect(labelledLine(band.getByText('Dividends'))).toBe('Dividends$16.75Qualified $12.50 · Ordinary $4.25');
    expect(labelledLine(band.getByText('Wash sales'))).toBe('Wash sales$0.30Disallowed across 1 loss');
  });

  it('says there are no disallowed losses when there are none', async () => {
    answers({ [WASH_SALES]: [] });
    renderPage();
    await screen.findByRole('region', { name: 'Realized gain/loss' });
    expect(stat('Wash sales')).toBe('Wash sales$0.00No disallowed losses');
    expect(screen.queryByRole('region', { name: 'Wash sales' })).not.toBeInTheDocument();
  });

  // Form 8949 takes short-term and long-term sales apart: each term's proceeds, basis and gain.
  it('totals each term under the sales', async () => {
    answers();
    renderPage();
    const table = within(await screen.findByRole('region', { name: 'Realized gain/loss' }));

    const cells = (name: string) =>
      within(table.getByRole('rowheader', { name: new RegExp(`^${name}`) }).closest('tr') as HTMLElement)
        .getAllByRole('cell')
        .map((cell) => cell.textContent);
    // Sold, shares, proceeds (with the basis a phone shows under it), basis, gain, term.
    expect(cells('Short-term total')).toEqual(['2 sales', '', '$200.30Basis $200.00', '$200.00', '+$0.30', '']);
    expect(cells('Long-term total')).toEqual(['1 sale', '', '$99.70Basis $100.00', '$100.00', '($0.30)', '']);
    expect(cells('CCC')).toEqual(['Mar 4, 2024', '2', '$99.70Basis $100.00', '$100.00', '($0.30)', 'LongWash sale']);
  });

  it('lists the dividends with their class, and explains each wash sale by its replacement purchase', async () => {
    answers({
      [WASH_SALES]: [
        // Recorded under the sale's day, though the replacement was bought after it.
        { ticker: 'CCC', detection_date: '2024-03-04', disallowed_loss: 0.3, sell_date: '2024-03-04', replacement_date: '2024-03-20' },
        { ticker: 'DDD', detection_date: '2024-05-06', disallowed_loss: 1, sell_date: '2024-05-06', replacement_date: '2024-04-22' },
        // No replacement lot on record: the page doesn't say which side of the sale it was.
        { ticker: 'EEE', detection_date: '2024-06-03', disallowed_loss: 2, sell_date: '2024-06-03', replacement_date: null },
      ],
    });
    renderPage();
    await screen.findByRole('region', { name: 'Realized gain/loss' });

    const paid = within(tableOf('Dividend income')).getAllByRole('row').slice(1).map((row) => row.textContent);
    expect(paid[0]).toContain('Jun 28, 2024');
    expect(paid[0]).toContain('$12.50');
    expect(paid[0]).toContain('QualifiedReinvested');
    expect(paid[1]).toContain('Ordinary');
    expect(paid[1]).not.toContain('einvested');

    const washRow = (ticker: string) =>
      within(within(tableOf('Wash sales')).getByRole('rowheader', { name: new RegExp(`^${ticker}`) }).closest('tr') as HTMLElement)
        .getAllByRole('cell')
        .map((cell) => cell.textContent);
    expect(washRow('CCC')).toEqual(['Mar 4, 2024', 'Bought Mar 20, 2024', '$0.30']);
    expect(washRow('DDD')).toEqual(['May 6, 2024', 'Bought Apr 22, 2024', '$1.00']);
    // A phone's line under the ticker says the same, the month still capitalized.
    expect(within(tableOf('Wash sales')).getByRole('rowheader', { name: /^CCC/ }).textContent).toContain('Sold Mar 4, 2024. Replacement: bought Mar 20, 2024.');
    expect(washRow('EEE')).toEqual(['Jun 3, 2024', 'Bought within 30 days of the sale', '$2.00']);
  });

  it('exports each table on its own, for the year on screen', async () => {
    answers();
    renderPage();
    await userEvent.click(within(await screen.findByRole('region', { name: 'Realized gain/loss' })).getByRole('button', { name: 'Export CSV' }));
    expect(downloadCsv).toHaveBeenLastCalledWith(
      '/investments/export/realized-gain-loss.csv?start_date=2024-01-01&end_date=2024-12-31',
      'realized-gain-loss-2024.csv',
    );
    await userEvent.click(within(tableOf('Dividend income')).getByRole('button', { name: 'Export CSV' }));
    expect(downloadCsv).toHaveBeenLastCalledWith('/investments/export/dividends.csv?start_date=2024-01-01&end_date=2024-12-31', 'dividends-2024.csv');
  });

  it('exports everything on record, under the old file names, for every year', async () => {
    answers();
    renderPage('/investments/tax?year=all');
    await userEvent.click(within(await screen.findByRole('region', { name: 'Realized gain/loss' })).getByRole('button', { name: 'Export CSV' }));
    expect(downloadCsv).toHaveBeenLastCalledWith('/investments/export/realized-gain-loss.csv', 'realized-gain-loss.csv');
  });

  it('keeps both tables, each saying it is empty, in a year with nothing to report, and the disclaimer once', async () => {
    answers({ [REALIZED]: [], [DIVIDENDS]: { records: [], total: 0, qualified: 0, ordinary: 0 }, [WASH_SALES]: [] });
    renderPage();
    expect(await screen.findByText('No sales to report')).toBeInTheDocument();
    expect(screen.getByText('No dividends to report')).toBeInTheDocument();
    expect(stat('Net realized')).toBe('Net realized$0.00Short $0.00 · Long $0.00');
    expect(screen.getAllByText('Estimates only')).toHaveLength(1);
  });

  it('says so when a report does not load, with a way to try again', async () => {
    answers({ [DIVIDENDS]: { status: 500, body: { error: 'Internal server error', code: 'INTERNAL_ERROR', requestId: 'req-500' } } });
    renderPage();
    expect(await screen.findByRole('heading', { name: "The tax figures didn't load" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });
});
