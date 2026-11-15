import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import DataFreshnessPage from '../DataFreshnessPage';

const state = vi.hoisted(() => ({ query: {} as Record<string, unknown> }));

vi.mock('../../hooks/queries/investments', () => ({
  useDataFreshnessQuery: () => ({ isLoading: false, isError: false, isFetching: false, ...state.query }),
}));

const uuid = (n: number) => `0190a6f2-7c1e-7b3a-9f00-00000000000${n}`;

const report = {
  stale_prices: [
    { security_uuid: uuid(1), ticker: 'AAA', is_held: true, market_value: 1250.5, price_age_days: 4, never_recorded: false },
    { security_uuid: uuid(2), ticker: 'BBB', is_held: true, market_value: 0, price_age_days: null, never_recorded: true },
    { security_uuid: uuid(3), ticker: 'CCC', is_held: false, market_value: 0, price_age_days: 41, never_recorded: false },
  ],
  stale_compositions: [{ security_uuid: uuid(4), ticker: 'DDD', composition_age_days: 120, never_recorded: false }],
  missing_expense_ratios: [{ security_uuid: uuid(5), ticker: 'EEE' }],
  summary: { stale_price_count: 3, stale_composition_count: 1, missing_expense_ratio_count: 1 },
};

const fresh = {
  stale_prices: [],
  stale_compositions: [],
  missing_expense_ratios: [],
  summary: { stale_price_count: 0, stale_composition_count: 0, missing_expense_ratio_count: 0 },
};

const renderPage = () => renderWithProviders(<Theme><DataFreshnessPage /></Theme>, { route: '/investments/freshness' });
const card = (name: string) => within(screen.getByRole('region', { name }));

beforeEach(() => {
  state.query = { data: report };
});

describe('DataFreshnessPage', () => {
  it('has one table for each kind of data, with its count', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Data health' })).toBeInTheDocument();
    expect(card('Prices').getByText('3 securities')).toBeInTheDocument();
    expect(card('Fund composition').getByText('1 fund')).toBeInTheDocument();
    expect(card('Expense ratios').getByText('1 fund')).toBeInTheDocument();
  });

  it('says in words whether a price is stale or was never recorded, with its age and holding value', () => {
    renderPage();
    const stale = card('Prices').getByRole('row', { name: /AAA/ });
    expect(within(stale).getByText('Stale')).toBeInTheDocument();
    expect(within(stale).getByText('4 days')).toBeInTheDocument();
    expect(within(stale).getByText('$1,250.50')).toBeInTheDocument();
    // Held but never priced: its value is unknown, not $0.00.
    const missing = card('Prices').getByRole('row', { name: /BBB/ });
    expect(within(missing).getByText('Missing')).toBeInTheDocument();
    expect(within(missing).queryByText('$0.00')).toBeNull();
    expect(within(card('Prices').getByRole('row', { name: /CCC/ })).getByText('Not held')).toBeInTheDocument();
  });

  it('keeps the order the server sent: held first, then by value', () => {
    renderPage();
    const tickers = card('Prices').getAllByRole('rowheader').map((cell) => within(cell).getAllByRole('link')[0]?.textContent);
    expect(tickers).toEqual(['AAA', 'BBB', 'CCC']);
  });

  it('links a holding to its position, anything else to its security, and each price row to the price form', () => {
    renderPage();
    expect(card('Prices').getByRole('link', { name: 'AAA' })).toHaveAttribute('href', `/investments/positions/${uuid(1)}`);
    expect(card('Prices').getByRole('link', { name: 'CCC' })).toHaveAttribute('href', `/investments/securities/${uuid(3)}/edit`);
    expect(card('Prices').getByRole('link', { name: 'Add a price for AAA' })).toHaveAttribute('href', `/investments/prices/add?security=${uuid(1)}`);
    expect(card('Fund composition').getByRole('link', { name: 'DDD' })).toHaveAttribute('href', `/investments/securities/${uuid(4)}/edit`);
    expect(card('Expense ratios').getByRole('link', { name: 'EEE' })).toHaveAttribute('href', `/investments/securities/${uuid(5)}/edit`);
  });

  it('leaves out the table of a kind with nothing stale', () => {
    state.query = { data: { ...report, stale_compositions: [], summary: { ...report.summary, stale_composition_count: 0 } } };
    renderPage();
    expect(screen.queryByRole('region', { name: 'Fund composition' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Prices' })).toBeInTheDocument();
  });

  it('shows the prompt for an agent and copies it', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPage();
    const prompt = ['Please refresh stale Nuggets investment data via the MCP tools:', '- Prices (3): AAA, BBB, CCC', '- Fund composition (1): DDD', '- Expense ratios (1): EEE'].join('\n');
    expect(screen.getByText((_, element) => element?.tagName === 'PRE' && element.textContent === prompt)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy Refresh prompt' }));
    expect(writeText).toHaveBeenCalledWith(prompt);
  });

  it('says everything is up to date when nothing is stale, with no tables and no prompt', () => {
    state.query = { data: fresh };
    renderPage();
    expect(screen.getByText('Everything is up to date')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: /Copy/ })).toBeNull();
  });

  it('offers a retry when the check fails to load', async () => {
    const refetch = vi.fn();
    state.query = { data: undefined, isError: true, error: new Error('down'), refetch };
    renderPage();
    expect(screen.getByText("Data health didn't load")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(refetch).toHaveBeenCalled();
  });
});
