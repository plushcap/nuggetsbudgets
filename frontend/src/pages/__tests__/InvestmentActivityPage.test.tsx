import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import InvestmentActivityPage from '../InvestmentActivityPage';

const uuid = (n: number) => `0190a6f2-7c1e-7b3a-9f00-00000000000${n}`;
const SECURITY = uuid(1);
const ACCOUNT = uuid(5);

const state = vi.hoisted(() => ({
  events: [] as unknown[],
  total: 0,
  filters: [] as Record<string, unknown>[],
  options: [] as unknown[],
  query: {} as Record<string, unknown>,
}));

vi.mock('../../hooks/queries/investments', () => ({
  useHoldingEventsQuery: (filters: Record<string, unknown>, options: unknown) => {
    state.filters.push(filters);
    state.options.push(options);
    return {
      data: { data: state.events, pagination: { page: filters['page'], limit: filters['limit'], total: state.total, totalPages: Math.ceil(state.total / 50) } },
      isLoading: false,
      isError: false,
      isFetching: false,
      ...state.query,
    };
  },
  useSecuritiesQuery: () => ({ data: [{ uuid: SECURITY, ticker: 'AAA', name: 'Triple A' }, { uuid: uuid(2), ticker: 'BBB', name: 'Bee' }] }),
}));
vi.mock('../../hooks/queries/accounts', () => ({
  useAccountsQuery: () => ({
    data: [
      { id: 1, uuid: ACCOUNT, name: 'Roth', account_type: 'investment', account_group: 'investments' },
      { id: 2, uuid: uuid(6), name: 'Checking', account_type: 'checking', account_group: 'cash' },
    ],
  }),
}));

// jsdom lacks the pointer-capture API Radix Select calls.
Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {} });

const event = (n: number, over: Record<string, unknown> = {}) => ({
  uuid: uuid(n), event_type: 'buy', event_date: '2024-05-01', shares: 10, price_per_share: 100, total_amount: 1000, fees: 0, fee_type: null,
  source: 'manual', description: null, ticker: 'AAA', security_uuid: SECURITY, account_name: 'Roth', account_uuid: ACCOUNT, adjusted_for_splits: false,
  ...over,
});

const renderPage = (route = '/investments/activity') => renderWithProviders(<Theme><InvestmentActivityPage /></Theme>, { route });
const table = () => within(screen.getByRole('region', { name: 'Investment activity' }));

/** The latest call's argument. */
const last = <T,>(list: T[]): T | undefined => list[list.length - 1];

beforeEach(() => {
  state.events = [];
  state.total = 0;
  state.filters = [];
  state.options = [];
  state.query = {};
});

describe('InvestmentActivityPage', () => {
  it('lists the ledger a page at a time, keeping the page shown while the next loads', () => {
    state.events = [event(1)];
    state.total = 1;
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Investment activity' })).toBeInTheDocument();
    expect(last(state.filters)).toEqual({ page: 1, limit: 50 });
    expect(last(state.options)).toEqual({ keepPrevious: true });
  });

  it('links a row to its position and signs its amount by its money', () => {
    state.events = [
      event(1),
      event(2, { event_type: 'sell', total_amount: 250 }),
      event(3, { event_type: 'fee', fee_type: 'advisory', ticker: null, security_uuid: null, shares: null, price_per_share: null, total_amount: 3 }),
    ];
    state.total = 3;
    renderPage();
    const rows = table().getAllByRole('row').slice(1);
    expect(within(rows[0]).getByRole('link', { name: 'AAA' })).toHaveAttribute('href', `/investments/positions/${SECURITY}`);
    expect(within(rows[0]).getByText('($1,000.00)')).toBeInTheDocument();
    expect(within(rows[0]).getByText('May 1, 2024')).toBeInTheDocument();
    expect(within(rows[1]).getByText('$250.00')).toBeInTheDocument();
    // An account-level fee has no security to open.
    expect(within(rows[2]).queryByRole('link')).toBeNull();
    expect(within(rows[2]).getAllByText('Fee · Advisory').length).toBeGreaterThan(0);
    expect(within(rows[2]).getByText('($3.00)')).toBeInTheDocument();
  });

  it('takes its filters from the address', () => {
    renderPage(`/investments/activity?event=dividend&security=${SECURITY}&account=${ACCOUNT}`);
    expect(last(state.filters)).toEqual({ page: 1, limit: 50, event_type: 'dividend', security: SECURITY, account: ACCOUNT });
    expect(screen.getByRole('combobox', { name: 'Event' })).toHaveTextContent('Dividend');
    expect(screen.getByRole('combobox', { name: 'Security' })).toHaveTextContent('AAA');
    expect(screen.getByRole('combobox', { name: 'Account' })).toHaveTextContent('Roth');
  });

  it('ignores a filter the address spells wrongly', () => {
    renderPage('/investments/activity?event=nonsense&security=not-a-uuid');
    expect(last(state.filters)).toEqual({ page: 1, limit: 50 });
  });

  it('filters by event, security and account, and clears them', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('combobox', { name: 'Event' }));
    await user.click(screen.getByRole('option', { name: 'Sell' }));
    expect(last(state.filters)).toMatchObject({ event_type: 'sell', page: 1 });
    await user.click(screen.getByRole('combobox', { name: 'Security' }));
    await user.click(screen.getByRole('option', { name: 'BBB' }));
    expect(last(state.filters)).toMatchObject({ event_type: 'sell', security: uuid(2) });
    await user.click(screen.getByRole('combobox', { name: 'Account' }));
    // Only investment accounts hold events.
    expect(screen.queryByRole('option', { name: 'Checking' })).toBeNull();
    await user.click(screen.getByRole('option', { name: 'Roth' }));
    expect(last(state.filters)).toMatchObject({ event_type: 'sell', security: uuid(2), account: ACCOUNT });

    expect(screen.getByText('No events match these filters')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]);
    expect(last(state.filters)).toEqual({ page: 1, limit: 50 });
    expect(screen.getByText('No investment activity yet')).toBeInTheDocument();
  });

  it('records every kind of event from one menu', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Record event' }));
    const items = screen.getAllByRole('menuitem').map((item) => [item.textContent, item.getAttribute('href')]);
    expect(items).toEqual([
      ['Buy', '/investments/buy'],
      ['Sell', '/investments/sell'],
      ['Dividend', '/investments/dividend'],
      ['Fee', '/investments/fee'],
      ['Price', '/investments/prices/add'],
      ['Corporate action', '/investments/corporate-action'],
    ]);
  });

  it('asks for the next page from the pager', async () => {
    state.events = [event(1)];
    state.total = 120;
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(last(state.filters)).toMatchObject({ page: 2, limit: 50 });
  });

  it('offers a retry when the ledger fails to load', () => {
    state.query = { data: undefined, isError: true, error: new Error('down'), refetch: vi.fn() };
    renderPage();
    expect(screen.getByText("Investment activity didn't load")).toBeInTheDocument();
  });
});
