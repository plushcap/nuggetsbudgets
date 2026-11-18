import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { pinTimeZone } from '../../test/timeZone';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { account, accountsResponse, noConcentration, noTaxLossHarvest, security, uuidFor } from '../../test/fixtures';
import InvestmentPlanningPage from '../InvestmentPlanningPage';

/**
 * A sell-tax calculation that fails says why: the API's reason when it answered, else
 * the page's own words, never an error's own text (a failed fetch's "Failed to fetch"), as
 * apiErrorMessage gives it.
 */

Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

pinTimeZone('UTC', '2026-10-15T12:00:00Z');

const brokerage = account({ id: 1, name: 'Brokerage', account_type: 'investment', account_group: 'investments' });
const stockFund = security({ id: 1, ticker: 'STKIDX', name: 'Total Stock Market' });
const FALLBACK = 'Could not calculate — check that a price exists.';
/** A line of the result: its label, the note under it, then its figure. */
const resultLine = (label: HTMLElement) => label.closest('dt')?.parentElement?.textContent;

const calculate = async (sellTaxImpact: ApiRoute) => {
  mockApi({
    'GET /accounts': accountsResponse([brokerage]),
    'GET /investments/securities': [stockFund],
    'GET /investments/reports/tax-loss-harvest': noTaxLossHarvest,
    'GET /investments/reports/concentration': noConcentration,
    'GET /investments/reports/sell-tax-impact': sellTaxImpact,
  });
  const user = userEvent.setup();
  renderWithProviders(<Theme><InvestmentPlanningPage /></Theme>);
  await user.click(await screen.findByRole('combobox', { name: 'Account' }));
  await user.click(await screen.findByRole('option', { name: 'Brokerage' }));
  await user.click(screen.getByRole('combobox', { name: 'Security' }));
  await user.click(await screen.findByRole('option', { name: 'STKIDX' }));
  await user.type(screen.getByRole('spinbutton', { name: 'Shares' }), '10');
  // The rates start empty: the page asks for them.
  await user.type(screen.getByRole('spinbutton', { name: 'Short-term rate' }), '0.3');
  await user.type(screen.getByRole('spinbutton', { name: 'Long-term rate' }), '0.2');
  await user.click(screen.getByRole('button', { name: 'Calculate' }));
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('InvestmentPlanningPage', () => {
  it("shows the page's own words, not the error's text, when the request fails", async () => {
    await calculate(() => { throw new TypeError('Failed to fetch'); });
    expect(await screen.findByText(FALLBACK)).toBeInTheDocument();
    expect(screen.queryByText('Failed to fetch')).toBeNull();
  });

  it("shows the API's reason when it refuses the calculation", async () => {
    await calculate(apiError(400, 'Insufficient shares: requested 10, available 4', 'INVALID_REQUEST'));
    expect(await screen.findByText('Insufficient shares: requested 10, available 4')).toBeInTheDocument();
  });

  // On react-hook-form, Calculate stays enabled (it was disabled until the form was
  // complete) and one pressed too soon says what's missing beside each field, focusing the first.
  it('says what is missing beside each field when Calculate is pressed too soon, and asks nothing', async () => {
    const api = mockApi({
      'GET /accounts': accountsResponse([brokerage]),
      'GET /investments/securities': [stockFund],
      'GET /investments/reports/tax-loss-harvest': noTaxLossHarvest,
      'GET /investments/reports/concentration': noConcentration,
    });
    const user = userEvent.setup();
    renderWithProviders(<Theme><InvestmentPlanningPage /></Theme>);
    const calculateButton = await screen.findByRole('button', { name: 'Calculate' });
    expect(calculateButton).toBeEnabled();
    const rate = screen.getByRole('spinbutton', { name: 'Short-term rate' });
    await user.clear(rate);
    await user.type(rate, '24');
    await user.click(calculateButton);

    const accountField = screen.getByRole('combobox', { name: 'Account' });
    await waitFor(() => expect(accountField).toHaveFocus());
    expect(accountField).toHaveAccessibleDescription('Choose an investment account.');
    expect(screen.getByRole('combobox', { name: 'Security' })).toHaveAccessibleDescription('Choose a security.');
    expect(screen.getByRole('spinbutton', { name: 'Shares' })).toHaveAccessibleDescription('Enter a number.');
    expect(rate).toHaveAccessibleDescription('Enter the rate as a fraction from 0 to 1, like 0.25.');
    expect(api.calls('GET /investments/reports/sell-tax-impact')).toHaveLength(0);
  });
  it('shows the estimate beside the calculator: proceeds, basis by the method, the gain with its terms, the tax, what is left', async () => {
    await calculate({
      price_per_share: 110,
      method: 'fifo',
      plan: { consumptions: [], totalProceeds: 1100, totalBasis: 900.5, totalRealized: 199.5, longTermRealized: 150, shortTermRealized: 49.5 },
      tax: { shortTermGain: 49.5, longTermGain: 150, estimatedShortTermTax: 14.85, estimatedLongTermTax: 30, estimatedTotalTax: 44.85, netProceedsAfterTax: 1055.15 },
      estimated: true,
      tax_advantaged: false,
      note: null,
    });
    const result = within(await screen.findByRole('region', { name: 'Estimated result' }));
    expect(resultLine(await result.findByText('Proceeds'))).toBe('Proceeds10 shares at $110.00$1,100.00');
    expect(resultLine(result.getByText('Basis (FIFO)'))).toBe('Basis (FIFO)$900.50');
    expect(resultLine(result.getByText('Gain'))).toBe('GainLong-term $150.00 · short-term $49.50+$199.50');
    expect(resultLine(result.getByText('Estimated tax'))).toBe('Estimated taxLong-term at 20%, short-term at 30%$44.85');
    expect(resultLine(result.getByText('Net after tax'))).toBe('Net after tax$1,055.15');
    // The disclaimer is on the page once.
    expect(screen.getAllByText('Estimates only')).toHaveLength(1);
  });

  it('calls a sale at a loss a loss, with the tax it saves', async () => {
    await calculate({
      price_per_share: 80,
      method: 'fifo',
      plan: { consumptions: [], totalProceeds: 800, totalBasis: 1000, totalRealized: -200, longTermRealized: -200, shortTermRealized: 0 },
      tax: { shortTermGain: 0, longTermGain: -200, estimatedShortTermTax: 0, estimatedLongTermTax: -40, estimatedTotalTax: -40, netProceedsAfterTax: 840 },
      estimated: true,
      tax_advantaged: false,
      note: null,
    });
    const result = within(await screen.findByRole('region', { name: 'Estimated result' }));
    expect(resultLine(await result.findByText('Loss'))).toBe('LossLong-term ($200.00) · short-term $0.00($200.00)');
    expect(resultLine(result.getByText('Estimated tax'))).toContain('($40.00)');
  });

  it('says a sale in a tax-advantaged account owes no capital-gains tax, with no estimate', async () => {
    await calculate({
      price_per_share: 110,
      method: 'fifo',
      plan: { consumptions: [], totalProceeds: 1100, totalBasis: 900.5, totalRealized: 199.5, longTermRealized: 150, shortTermRealized: 49.5 },
      tax: null,
      estimated: true,
      tax_advantaged: true,
      note: 'A tax-advantaged account: a sale inside it owes no capital-gains tax.',
    });
    const result = within(await screen.findByRole('region', { name: 'Estimated result' }));
    expect(resultLine(await result.findByText('Capital-gains tax'))).toBe('Capital-gains taxA tax-advantaged accountNone');
    expect(result.queryByText('Estimated tax')).toBeNull();
    expect(result.queryByText('Net after tax')).toBeNull();
    expect(result.getByText('A tax-advantaged account: a sale inside it owes no capital-gains tax.')).toBeInTheDocument();
  });

  it('says what the chosen method does', async () => {
    mockApi({
      'GET /accounts': accountsResponse([brokerage]),
      'GET /investments/securities': [stockFund],
      'GET /investments/reports/tax-loss-harvest': noTaxLossHarvest,
      'GET /investments/reports/concentration': noConcentration,
    });
    const user = userEvent.setup();
    renderWithProviders(<Theme><InvestmentPlanningPage /></Theme>);
    expect(await screen.findByText('Sells the shares you have held longest first.')).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Method' }));
    await user.click(await screen.findByRole('option', { name: /HIFO/ }));
    expect(screen.getByText('Sells the shares that cost the most first, for the smallest gain.')).toBeInTheDocument();
    expect(screen.getByText('Fill in the sale and press Calculate: its proceeds, gain and estimated tax appear here.')).toBeInTheDocument();
  });
});

describe('the loss-harvest candidates and concentration', () => {
  const bondFund = security({ id: 2, ticker: 'BNDIDX', name: 'Total Bond Market' });
  // The stock fund has an old lot at a loss and a lot bought 12 days ago; the bond fund one old lot.
  const candidate = (security: { id: number; uuid: string; ticker: string }, lot: number, bought: string, figures: { market_value: number; unrealized_loss: number }) => ({
    security_id: security.id,
    security_uuid: security.uuid,
    ticker: security.ticker,
    lot_uuid: uuidFor(9, lot),
    acquisition_date: bought,
    wash_sale: null,
    ...figures,
  });

  const planning = () =>
    mockApi({
      'GET /accounts': accountsResponse([brokerage]),
      'GET /investments/securities': [stockFund, bondFund],
      'GET /investments/reports/tax-loss-harvest': {
        candidates: [
          // The server's warning: more of the stock fund was bought Oct 3, so a loss is a wash sale through Nov 2.
          { ...candidate(stockFund, 1, '2025-03-04', { market_value: 400, unrealized_loss: 100 }), wash_sale: { bought: '2026-10-03', until: '2026-11-02' } },
          candidate(stockFund, 2, '2026-10-03', { market_value: 160, unrealized_loss: 40.1 }),
          candidate(bondFund, 4, '2025-06-01', { market_value: 290, unrealized_loss: 10 }),
          // A security the list of securities doesn't have (an inactive one): the ticker alone.
          candidate(security({ id: 9, ticker: 'GONE', name: 'Gone' }), 5, '2024-01-01', { market_value: 50, unrealized_loss: 1 }),
        ],
        note: 'Check wash-sale risk before harvesting.',
        excluded_tax_advantaged: { accounts: 0, lots: 0, reason: 'r' },
      },
      'GET /investments/reports/concentration': {
        threshold_pct: 10,
        rows: [
          { securityId: 1, ticker: 'STKIDX', marketValue: 1500, portfolioPct: 75, netWorthPct: null, exceedsThreshold: true },
          { securityId: 2, ticker: 'BNDIDX', marketValue: 500, portfolioPct: 25, netWorthPct: null, exceedsThreshold: false },
        ],
      },
    });
  const rowOf = (table: HTMLElement, at: number) => within(within(table).getAllByRole('row')[at + 1]!);

  it('lists each lot at a loss with the day it was bought, its loss and its share of the portfolio', async () => {
    const api = planning();
    renderWithProviders(<Theme><InvestmentPlanningPage /></Theme>);
    const table = await screen.findByRole('region', { name: 'Loss-harvest candidates' });
    await within(table).findByText('Lot bought Mar 4, 2025');

    const first = rowOf(table, 0);
    expect(await first.findByRole('link', { name: 'STKIDX' })).toHaveAttribute('href', `/investments/positions/${stockFund.uuid}`);
    // $400.00 of a $2,000.00 portfolio; the loss shown as one.
    await waitFor(() => expect(first.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['$400.00', '($100.00)of $400.00', '20.0%']));
    expect(rowOf(table, 2).getByText('Lot bought Jun 1, 2025')).toBeInTheDocument();
    // No page for a security that isn't listed; its lot's day all the same.
    expect(rowOf(table, 3).queryByRole('link')).toBeNull();
    expect(rowOf(table, 3).getByText('GONE')).toBeInTheDocument();
    expect(rowOf(table, 3).getByText('Lot bought Jan 1, 2024')).toBeInTheDocument();
    expect(within(table).getByText('Check wash-sale risk before harvesting.')).toBeInTheDocument();
    // The candidates carry all of it: no request for any security's lots, however many there are.
    expect(api.unhandled).toEqual([]);
    expect(api.requests.filter((request) => request.path.includes('/lots'))).toEqual([]);
  });

  it("warns on a lot whose loss would be a wash sale, as the server says: the browser's day and the lots aren't asked", async () => {
    planning();
    renderWithProviders(<Theme><InvestmentPlanningPage /></Theme>);
    const table = await screen.findByRole('region', { name: 'Loss-harvest candidates' });
    await within(table).findByText('Lot bought Mar 4, 2025');

    expect(rowOf(table, 0).getByText('Wash sale until Nov 2: more bought Oct 3')).toBeInTheDocument();
    // The others carry no warning, the lot bought 12 days ago included.
    expect(rowOf(table, 1).getByText('Lot bought Oct 3, 2026')).toBeInTheDocument();
    expect(rowOf(table, 1).queryByText(/Wash sale/)).toBeNull();
    expect(rowOf(table, 2).queryByText(/Wash sale/)).toBeNull();
  });

  it('lists every holding by its share of the portfolio and flags the concentrated ones', async () => {
    planning();
    renderWithProviders(<Theme><InvestmentPlanningPage /></Theme>);
    const card = await screen.findByRole('region', { name: 'Concentration' });
    await within(card).findByText('STKIDX');
    expect(within(card).getByText('More than 10% of the portfolio in one security is flagged.')).toBeInTheDocument();
    expect(within(card).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['STKIDXConcentrated75.0%$1,500.00', 'BNDIDX25.0%$500.00']);
  });

  it('says how many loss lots in tax-advantaged accounts it left out', async () => {
    mockApi({
      'GET /accounts': accountsResponse([brokerage]),
      'GET /investments/securities': [stockFund],
      'GET /investments/reports/tax-loss-harvest': {
        ...noTaxLossHarvest,
        excluded_tax_advantaged: { accounts: 2, lots: 3, reason: 'r' },
      },
      'GET /investments/reports/concentration': noConcentration,
    });
    renderWithProviders(<Theme><InvestmentPlanningPage /></Theme>);
    const table = await screen.findByRole('region', { name: 'Loss-harvest candidates' });
    expect(await within(table).findByText('3 lots at a loss in 2 tax-advantaged accounts are not listed: a loss there saves no tax.')).toBeInTheDocument();
    expect(within(table).getByText('No lots in taxable accounts are at a loss.')).toBeInTheDocument();
  });

  it('says so when no lot is at a loss and nothing is held', async () => {
    mockApi({
      'GET /accounts': accountsResponse([brokerage]),
      'GET /investments/securities': [stockFund],
      'GET /investments/reports/tax-loss-harvest': noTaxLossHarvest,
      'GET /investments/reports/concentration': noConcentration,
    });
    renderWithProviders(<Theme><InvestmentPlanningPage /></Theme>);
    expect(await screen.findByText('No lots are currently at a loss.')).toBeInTheDocument();
    expect(await screen.findByText('No holdings.')).toBeInTheDocument();
  });
});
