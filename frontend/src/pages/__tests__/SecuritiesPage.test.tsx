import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import SecuritiesPage from '../SecuritiesPage';

const state = vi.hoisted(() => ({
  page: [] as unknown[],
  total: 0,
  pagedParams: [] as Record<string, unknown>[],
  pagedQuery: {} as Record<string, unknown>,
  whole: [] as unknown[],
  wholeOptions: [] as ({ enabled?: boolean } | undefined)[],
}));

vi.mock('../../hooks/queries/investments', () => ({
  useSecuritiesPaginatedQuery: (params: Record<string, unknown>) => {
    state.pagedParams.push(params);
    return {
      data: { data: state.page, pagination: { page: params['page'], limit: params['limit'], total: state.total, totalPages: 1 } },
      isLoading: false,
      isError: false,
      isFetching: false,
      ...state.pagedQuery,
    };
  },
  useSecuritiesQuery: (_includeInactive: boolean, options?: { enabled?: boolean }) => {
    state.wholeOptions.push(options);
    return { data: options?.enabled ? state.whole : undefined, isLoading: false, isError: false, isFetching: false };
  },
}));

// jsdom lacks the pointer-capture API Radix Select calls.
Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {} });

const security = (n: number, ticker: string, over: Record<string, unknown> = {}) => ({
  uuid: `0190a6f2-7c1e-7b3a-9f00-00000000000${n}`,
  ticker,
  name: `${ticker} name`,
  security_type: 'stock',
  is_active: true,
  is_pass_through: false,
  latest_price: 12.5,
  last_price_update_at: null,
  ...over,
});

const renderPage = () => renderWithProviders(<Theme><SecuritiesPage /></Theme>, { route: '/investments/securities' });
const table = () => within(screen.getByRole('region', { name: 'Securities' }));

/** The latest call's argument. */
const last = <T,>(list: T[]): T | undefined => list[list.length - 1];

beforeEach(() => {
  state.page = [];
  state.total = 0;
  state.pagedParams = [];
  state.pagedQuery = {};
  state.whole = [];
  state.wholeOptions = [];
});

describe('SecuritiesPage', () => {
  it('lists the catalog, each row a link to its edit page, with its type, price and flags', () => {
    state.page = [security(1, 'AAA', { is_pass_through: true, security_type: 'etf' }), security(2, 'BBB', { is_active: false, latest_price: null })];
    state.total = 2;
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Securities' })).toBeInTheDocument();
    const first = table().getByRole('row', { name: /AAA/ });
    expect(within(first).getByRole('link', { name: 'AAA' })).toHaveAttribute('href', `/investments/securities/${(state.page[0] as { uuid: string }).uuid}/edit`);
    expect(within(first).getByText('Fund')).toBeInTheDocument();
    expect(within(first).getByText('ETF')).toBeInTheDocument();
    expect(within(first).getByText('$12.50')).toBeInTheDocument();
    const second = table().getByRole('row', { name: /BBB/ });
    expect(within(second).getByText('Inactive')).toBeInTheDocument();
    // No price is a dash, never $0.00; no price update is "Never".
    expect(within(second).getByText('—')).toBeInTheDocument();
    expect(within(second).getByText('Never')).toBeInTheDocument();
  });

  it('shows how long ago a price was last written', () => {
    state.page = [security(1, 'AAA', { last_price_update_at: new Date().toISOString() })];
    state.total = 1;
    renderPage();
    expect(within(table().getByRole('row', { name: /AAA/ })).getByText('Today')).toBeInTheDocument();
  });

  it('asks the server for the inactive ones too, and searches from two characters on', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(last(state.pagedParams)).toMatchObject({ search: '', page: 1, include_inactive: true });
    const box = screen.getByRole('searchbox', { name: 'Search ticker or name' });
    await user.type(box, 'v');
    expect(last(state.pagedParams)).toMatchObject({ search: '' });
    await user.type(box, 't');
    expect(last(state.pagedParams)).toMatchObject({ search: 'vt', page: 1 });
  });

  it('asks the server for one type once it is chosen, from the first page, and never for the whole list', async () => {
    const user = userEvent.setup();
    state.page = [security(1, 'AAA'), security(2, 'BBB', { security_type: 'bond' })];
    state.total = 2;
    renderPage();
    expect(last(state.pagedParams)).not.toHaveProperty('type');

    await user.click(screen.getByRole('combobox', { name: 'Type' }));
    await user.click(screen.getByRole('option', { name: 'Bond' }));
    expect(last(state.pagedParams)).toMatchObject({ type: 'bond', page: 1, search: '', include_inactive: true });

    // The search narrows the chosen type: both go to the server.
    await user.type(screen.getByRole('searchbox', { name: 'Search ticker or name' }), 'ccc');
    expect(last(state.pagedParams)).toMatchObject({ type: 'bond', search: 'ccc', page: 1 });
    // The whole catalog (the pickers' list) is never asked for.
    expect(state.wholeOptions).toEqual([]);
  });

  it('says so when nothing matches, and clears the filters from there', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(screen.getByText('No securities yet')).toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: 'Search ticker or name' }), 'zz');
    expect(screen.getByText('No securities match')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('searchbox', { name: 'Search ticker or name' })).toHaveValue('');
    expect(screen.getByText('No securities yet')).toBeInTheDocument();
  });

  it('offers adding a price and a security, and a retry when the catalog fails to load', () => {
    state.pagedQuery = { data: undefined, isError: true, error: new Error('down'), refetch: vi.fn() };
    renderPage();
    expect(screen.getByRole('link', { name: 'Add price' })).toHaveAttribute('href', '/investments/prices/add');
    expect(screen.getByRole('link', { name: 'Add security' })).toHaveAttribute('href', '/investments/securities/add');
    expect(screen.getByText("Securities didn't load")).toBeInTheDocument();
  });
});
