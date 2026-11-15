import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest } from '../../test/apiServer';
import InvestmentAllocationPage from '../InvestmentAllocationPage';

Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

afterEach(() => vi.unstubAllGlobals());

const LOOKTHROUGH = 'GET /investments/reports/lookthrough';
const bucket = (dimensionValue: string, amount: number, percentage: number) => ({ dimensionValue, amount, percentage });

const BY_CLASS = {
  dimension: 'asset_class',
  totalValue: 1000,
  unknownValue: 0,
  buckets: [bucket('Stocks', 621.6, 62.16), bucket('Bonds', 250, 25), bucket('Cash', 128.4, 12.84)],
};
const BY_SECTOR = {
  dimension: 'sector',
  totalValue: 1000,
  unknownValue: 150,
  buckets: [
    bucket('Technology', 300, 30),
    bucket('unknown', 150, 15),
    bucket('Consumer', 140, 14),
    bucket('Financials', 130, 13),
    bucket('Energy', 110, 11),
    bucket('Industrials', 90, 9),
    bucket('Health care', 50.1, 5.01),
    bucket('Utilities', 29.9, 2.99),
  ],
};
const ALL_UNKNOWN = { dimension: 'country', totalValue: 1000, unknownValue: 1000, buckets: [bucket('unknown', 1000, 100)] };

const byDimension = (request: ApiRequest) => {
  const dimension = request.query.get('dimension');
  return dimension === 'sector' ? BY_SECTOR : dimension === 'country' ? ALL_UNKNOWN : BY_CLASS;
};
const renderPage = (route = '/investments/allocation') => renderWithProviders(<Theme><InvestmentAllocationPage /></Theme>, { route });
const dimensions = (api: ReturnType<typeof mockApi>) => api.calls(LOOKTHROUGH).map((call) => call.query.get('dimension'));
const tableRows = (name: string) =>
  within(screen.getByRole('region', { name })).getAllByRole('row').slice(1).map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));

describe('InvestmentAllocationPage', () => {
  it('divides the portfolio by asset class: a proportion bar with its shares, then every class in a table', async () => {
    const api = mockApi({ [LOOKTHROUGH]: byDimension });
    renderPage();
    const card = await screen.findByRole('region', { name: 'Asset class' });
    expect(dimensions(api)).toEqual(['asset_class']);

    expect(within(card).getByRole('img')).toHaveAccessibleName('Asset class: Stocks 62.2%, Bonds 25.0%, Cash 12.8%');
    expect(within(card).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Stocks$621.60 · 62.2%',
      'Bonds$250.00 · 25.0%',
      'Cash$128.40 · 12.8%',
    ]);
    expect(tableRows('Allocation by asset class')).toEqual([
      ['Stocks', '$621.60', '62.16%'],
      ['Bonds', '$250.00', '25.00%'],
      ['Cash', '$128.40', '12.84%'],
    ]);
    expect(screen.getByText('Total: $1,000.00')).toBeInTheDocument();
    // Nothing is unclassified: no warning.
    expect(screen.queryByText('Some fund data is missing')).toBeNull();
    expect(api.unhandled).toEqual([]);
  });

  it('asks for the dimension chosen in the picker, and keeps it in the address', async () => {
    const api = mockApi({ [LOOKTHROUGH]: byDimension });
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('region', { name: 'Asset class' });

    await user.click(screen.getByRole('combobox', { name: 'View by' }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Asset class', 'Sector', 'Region', 'Country', 'Market cap', 'Style', 'Credit quality', 'Rate sensitivity',
    ]);
    await user.click(screen.getByRole('option', { name: 'Sector' }));
    expect(await screen.findByRole('region', { name: 'Sector' })).toBeInTheDocument();
    await waitFor(() => expect(dimensions(api)).toEqual(['asset_class', 'sector']));
  });

  it('opens on the dimension the address names', async () => {
    const api = mockApi({ [LOOKTHROUGH]: byDimension });
    renderPage('/investments/allocation?dimension=sector');
    await screen.findByRole('region', { name: 'Sector' });
    expect(dimensions(api)).toEqual(['sector']);
    expect(screen.getByRole('combobox', { name: 'View by' })).toHaveTextContent('Sector');
  });

  it('says what is in funds without data, links to data health, and keeps it apart on the bar', async () => {
    mockApi({ [LOOKTHROUGH]: byDimension });
    renderPage('/investments/allocation?dimension=sector');
    const card = await screen.findByRole('region', { name: 'Sector' });

    const notice = screen.getByText('Some fund data is missing').closest('[role="note"]') as HTMLElement;
    expect(notice).toHaveTextContent('$150.00 (15.0%) is in funds without composition data for this view');
    expect(within(notice).getByRole('link', { name: 'Open data health' })).toHaveAttribute('href', '/investments/freshness');

    // Four sectors of their own, the three smallest as one, and what isn't classified last.
    expect(within(card).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Technology$300.00 · 30.0%',
      'Consumer$140.00 · 14.0%',
      'Financials$130.00 · 13.0%',
      'Energy$110.00 · 11.0%',
      'Smaller ones (3)$170.00 · 17.0%',
      'Unclassified$150.00 · 15.0%',
    ]);
    // The table lists every one, as the API orders them.
    expect(tableRows('Allocation by sector').map((row) => row[0])).toEqual([
      'Technology', 'Unclassified', 'Consumer', 'Financials', 'Energy', 'Industrials', 'Health care', 'Utilities',
    ]);
  });

  it('says so when nothing is classified for the view, with the way to data health', async () => {
    mockApi({ [LOOKTHROUGH]: byDimension });
    renderPage('/investments/allocation?dimension=country');
    expect(await screen.findByText('Nothing is classified by country yet')).toBeInTheDocument();
    expect(screen.getByText(/\$1,000\.00 is in holdings and funds without composition data/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open data health' })).toHaveAttribute('href', '/investments/freshness');
    // The picker stays, to choose another view.
    expect(screen.getByRole('combobox', { name: 'View by' })).toHaveTextContent('Country');
  });

  it('says there is nothing to divide when the portfolio is empty', async () => {
    mockApi({ [LOOKTHROUGH]: { dimension: 'asset_class', totalValue: 0, unknownValue: 0, buckets: [] } });
    renderPage();
    expect(await screen.findByText('No allocation data for this view yet')).toBeInTheDocument();
  });

  it('offers to try again when the report fails, inside the page', async () => {
    mockApi({ [LOOKTHROUGH]: apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: "Allocation didn't load" })).toBeInTheDocument();
  });
});
