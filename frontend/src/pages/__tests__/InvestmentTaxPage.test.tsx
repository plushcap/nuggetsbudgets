import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, labelledLine } from '../../test/apiServer';
import { security, uuidFor } from '../../test/fixtures';
import { todayLocal } from '../../utils/dateUtils';
import type { DividendYear } from '@nuggets/shared';
import InvestmentTaxPage from '../InvestmentTaxPage';

Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });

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

const PAYMENT = uuidFor(140, 1);
const BROKERAGE = uuidFor(140, 2);
const FUND = uuidFor(140, 3);
const boxes = (ordinary: number, qualified: number, gains = 0) => ({ ordinary_dividends: ordinary, qualified_dividends: qualified, capital_gain_distributions: gains });
const fundRef = { uuid: FUND, ticker: 'AAA', name: 'Made-up Market ETF' };
const NOTHING_FOUND: DividendYear = { tax_year: 2024, counted: boxes(0, 0), accounts: [], funds: [], questions: [] };
const dividendYear: DividendYear = {
  tax_year: 2024,
  counted: boxes(16.75, 12.5),
  accounts: [
    { uuid: BROKERAGE, name: 'Brokerage', taxable: true, payments: 2, found: { ordinary_dividends: 16.75, qualified_dividends: 12.5, reinvested: 12.5 }, statement: null },
    { uuid: uuidFor(140, 4), name: 'Roth', taxable: false, payments: 1, found: { ordinary_dividends: 90, qualified_dividends: 0, reinvested: 90 }, statement: null },
  ],
  funds: [
    { security: fundRef, ordinary_dividends: 12.5, qualified_dividends: 12.5, qualified_percent: 100, counted_percent: 100 },
    { security: null, ordinary_dividends: 4.25, qualified_dividends: 0, qualified_percent: null, counted_percent: 0 },
  ],
  questions: [
    { kind: 'dividend', transaction_uuid: PAYMENT, account_uuid: BROKERAGE, account_name: 'Brokerage', name: 'MADE-UP BOND ETF', date: '2024-05-01', amount: 14, count: 3, security: null },
    { kind: 'security', transaction_uuid: uuidFor(140, 5), account_uuid: BROKERAGE, account_name: 'Brokerage', name: 'SOME OTHER FUND', date: '2024-05-02', amount: 7, count: 1, security: null },
  ],
};

const dividends = {
  records: [
    { ticker: 'AAA', account_name: 'Brokerage', pay_date: '2024-06-28', total_amount: 12.5, qualified_amount: 12.5, is_reinvested: true, transaction_uuid: PAYMENT },
    { ticker: null, account_name: 'Brokerage', pay_date: '2024-03-29', total_amount: 4.25, qualified_amount: 0, is_reinvested: false, transaction_uuid: null },
  ],
  total: 16.75,
  qualified: 12.5,
  ordinary: 4.25,
};

const REALIZED = 'GET /investments/reports/realized-gain-loss';
const DIVIDENDS = 'GET /investments/reports/dividend-history';
const YEAR = 'GET /dividends/:year';
const WASH_SALES = 'GET /investments/reports/wash-sales';

const answers = (overrides: Record<string, unknown> = {}) =>
  mockApi({
    // Gains of 0.10 and 0.20 and a loss of 0.30: a float sum of them isn't zero.
    [REALIZED]: [sale('AAA', 0.1, false), sale('BBB', 0.2, false), sale('CCC', -0.3, true, true)],
    [DIVIDENDS]: dividends,
    [YEAR]: dividendYear,
    'GET /investments/securities': [security({ id: 1, uuid: FUND, ticker: 'AAA', name: 'Made-up Market ETF' })],
    [WASH_SALES]: [{ ticker: 'CCC', detection_date: '2024-03-20', disallowed_loss: 0.3, sell_date: '2024-03-04' }],
    ...overrides,
  });

const renderPage = (route = '/investments/tax?year=2024') => renderWithProviders(<Theme><InvestmentTaxPage /></Theme>, { route });
const stat = (label: string) => labelledLine(within(screen.getByRole('group', { name: /^Tax totals for/ })).getByText(label));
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
    // What the tax estimate counts is a year's.
    expect(api.calls(YEAR)).toEqual([]);
    expect(stat('Dividends')).toBe('Dividends$16.75Qualified $12.50');
  });

  it('sums the band in whole cents: net realized with its terms, dividends, and the disallowed losses', async () => {
    answers();
    renderPage();
    await screen.findByRole('region', { name: 'Realized gain/loss' });

    const band = within(screen.getByRole('group', { name: 'Tax totals for 2024' }));
    expect(labelledLine(band.getByText('Net realized'))).toBe('Net realized$0.00Short +$0.30 · Long ($0.30)');
    expect(labelledLine(band.getByText('Dividends'))).toBe('Dividends$16.75Qualified $12.50 · Taxable accounts');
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
    answers({ [REALIZED]: [], [DIVIDENDS]: { records: [], total: 0, qualified: 0, ordinary: 0 }, [YEAR]: NOTHING_FOUND, [WASH_SALES]: [] });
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

  it('shows each account’s and each fund’s dividends, a retirement account’s as not taxed', async () => {
    answers();
    renderPage();
    const rows = (name: string) => within(tableOf(name)).getAllByRole('row').slice(1).map((row) => row.textContent);
    await screen.findByRole('region', { name: 'Dividends by account' });
    expect(rows('Dividends by account')).toEqual(['Brokerage2 payments found$16.75Qualified $12.50Enter', 'RothRetirement account: not taxed as it’s paid$90.00']);
    expect(rows('Dividends by fund')).toEqual(['AAAMade-up Market ETF$12.50100%Set', 'UnnamedNo fund known for these payments$4.25']);
    // The list links each payment to its transaction, but one entered by hand.
    expect(within(tableOf('Dividend income')).getByRole('link', { name: 'AAA' })).toHaveAttribute('href', `/transactions/${PAYMENT}`);
    expect(within(tableOf('Dividend income')).queryByRole('link', { name: 'Unnamed' })).toBeNull();
  });

  it('asks what it isn’t sure of, and sends the answers', async () => {
    const answer = { tax_type: 'dividend', tax_type_source: 'manual', tax_type_unsure: false, dividend_pair_uuid: null, dividend_ticker: null, dividend_security_uuid: null, tax_type_options: ['dividend', 'interest', 'none'] };
    const api = answers({ 'PUT /transactions/:uuid/tax-type': answer });
    renderPage();
    const asked = within(await screen.findByRole('group', { name: 'Is “MADE-UP BOND ETF” a dividend?' }));
    expect(asked.getByText(/the largest of 3 payments/)).toBeInTheDocument();
    await userEvent.click(asked.getByRole('button', { name: 'Not a dividend' }));
    await waitFor(() => expect(api.calls('PUT /transactions/:uuid/tax-type').map((call) => [call.path, call.body])).toEqual([[`/transactions/${PAYMENT}/tax-type`, { tax_type: 'none' }]]));
    // The answer may settle others, so the year is asked for again.
    await waitFor(() => expect(api.calls(YEAR).length).toBeGreaterThan(1));

    await userEvent.click(within(screen.getByRole('group', { name: 'Which fund is “SOME OTHER FUND”?' })).getByRole('button'));
    await userEvent.click(await screen.findByRole('option', { name: 'AAA · Made-up Market ETF' }));
    await waitFor(() => expect(api.calls('PUT /transactions/:uuid/tax-type')[1]?.body).toEqual({ tax_type: 'dividend', security_uuid: FUND }));
  });

  it('records a 1099-DIV in place of what was found, and takes it off', async () => {
    const [found, roth] = dividendYear.accounts;
    const withForm: DividendYear = { ...dividendYear, counted: boxes(20, 15, 2), accounts: [{ ...found!, statement: boxes(20, 15, 2) }, roth!] };
    const path = '/dividends/:year/statements/:account';
    const api = answers({ [`PUT ${path}`]: withForm, [`DELETE ${path}`]: dividendYear });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Enter the 1099-DIV of Brokerage' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Brokerage 1099-DIV for 2024' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('Enter box 1a, or 0.')).toBeInTheDocument();
    await userEvent.type(dialog.getByLabelText('Total ordinary dividends'), '20');
    await userEvent.type(dialog.getByLabelText('Qualified dividends'), '25');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(await dialog.findByText('Box 1b is part of box 1a, so it can’t be more.')).toBeInTheDocument();
    expect(api.calls(`PUT ${path}`)).toEqual([]);
    await userEvent.clear(dialog.getByLabelText('Qualified dividends'));
    await userEvent.type(dialog.getByLabelText('Qualified dividends'), '15');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls(`PUT ${path}`).map((call) => [call.path, call.body])).toEqual([[`/dividends/2024/statements/${BROKERAGE}`, boxes(20, 15)]]));
    await waitFor(() => expect(stat('Dividends')).toBe('Dividends$20.00Qualified $15.00 · Taxable accounts'));
    expect(screen.getByText('From its 1099-DIV')).toBeInTheDocument();

    await userEvent.click(await screen.findByRole('button', { name: 'Edit the 1099-DIV of Brokerage' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(stat('Dividends')).toBe('Dividends$16.75Qualified $12.50 · Taxable accounts'));
  });

  it('sets a fund’s qualified share', async () => {
    const api = answers({ 'PUT /investments/securities/:uuid': security({ id: 1, uuid: FUND, ticker: 'AAA' }) });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Set the qualified share of AAA' }));
    const box = await screen.findByLabelText('Qualified share');
    expect(box).toHaveValue('100');
    for (const [typed, sent] of [['101', undefined], ['92.5', 92.5]] as const) {
      await userEvent.clear(box);
      await userEvent.type(box, typed);
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      if (sent === undefined) expect(await screen.findByText(/Enter a percent from 0 to 100/)).toBeInTheDocument();
      else await waitFor(() => expect(api.calls('PUT /investments/securities/:uuid')[0]?.body).toEqual({ qualified_dividend_percent: sent }));
    }
    expect(api.calls('PUT /investments/securities/:uuid')).toHaveLength(1);
  });
});
