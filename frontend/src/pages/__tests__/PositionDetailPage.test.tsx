import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { todayLocal } from '../../utils/dateUtils';
import PositionDetailPage from '../PositionDetailPage';

const SECURITY = '0190a6f2-7c1e-7b3a-9f00-0000000000a1';
const uuid = (n: number) => `0190a6f2-7c1e-7b3a-9f00-00000000000${n}`;

const state = vi.hoisted(() => ({
  security: undefined as unknown,
  securityQuery: {} as Record<string, unknown>,
  lots: [] as unknown[],
  holdings: [] as unknown[],
  accounts: [] as unknown[],
  events: [] as unknown[],
  eventTotal: undefined as number | undefined,
  eventFilters: [] as Record<string, unknown>[],
  composition: [] as unknown[],
  underlying: [] as unknown[],
  fundQueries: [] as (string | undefined)[],
  methods: {} as Record<string, unknown>,
  setMethod: vi.fn(),
  removeOverride: vi.fn(),
}));

vi.mock('../../hooks/queries/investments', () => ({
  useSecurityQuery: () => ({ data: state.security, isLoading: false, isError: false, ...state.securityQuery }),
  useLotsQuery: () => ({ data: state.lots, isLoading: false, isError: false }),
  useHoldingsQuery: () => ({ data: state.holdings, isLoading: false }),
  useFundCompositionQuery: (id: string | undefined) => {
    state.fundQueries.push(id);
    return { data: id ? state.composition : undefined };
  },
  useUnderlyingHoldingsQuery: (id: string | undefined) => ({ data: id ? state.underlying : undefined }),
  useCostBasisMethodsQuery: (account: string) => ({ data: state.methods[account] ?? { account_uuid: account, method: 'fifo', method_set: false, drip_enabled: false, securities: [] }, isError: false }),
  useSetCostBasisMethodMutation: () => ({ mutateAsync: state.setMethod, isPending: false }),
  useRemoveCostBasisOverrideMutation: () => ({ mutateAsync: state.removeOverride, isPending: false }),
  useHoldingEventsQuery: (filters: Record<string, unknown>) => {
    state.eventFilters.push(filters);
    return { data: { data: state.events, pagination: { page: 1, limit: 100, total: state.eventTotal ?? state.events.length, totalPages: 1 } } };
  },
}));
vi.mock('../../hooks/queries/accounts', () => ({ useAccountsQuery: () => ({ data: state.accounts }) }));

const security = (over: Record<string, unknown> = {}) => ({ uuid: SECURITY, ticker: 'AAA', name: 'Triple A Fund', is_pass_through: false, ...over });
const account = (id: number, name: string) => ({ id, uuid: uuid(id), name });
const holding = (accountId: number, over: Record<string, unknown> = {}) => ({
  security_uuid: SECURITY, ticker: 'AAA', name: 'Triple A Fund', account_id: accountId,
  total_shares: 10, total_cost_basis: 1000, average_cost_per_share: 100, latest_price: 110, market_value: 1100, unrealized_gain_loss: 100,
  ...over,
});
const lot = (n: number, over: Record<string, unknown> = {}) => ({
  uuid: uuid(n), account_id: 1, acquisition_date: '2020-01-15', holding_period_start: '2020-01-15',
  shares_remaining: 10, cost_basis_per_share: 100, total_cost_basis: 1000, acquisition_method: 'purchase', is_open: true, data_quality: 'complete',
  ...over,
});
const event = (n: number, over: Record<string, unknown> = {}) => ({
  uuid: uuid(n), event_type: 'buy', event_date: '2024-05-01', shares: 10, price_per_share: 100, total_amount: 1000, fees: 0, fee_type: null,
  source: 'manual', description: null, ticker: 'AAA', security_uuid: SECURITY, account_name: 'Roth', account_uuid: uuid(1), adjusted_for_splits: false,
  ...over,
});

/** A figure of the summary band, by its label. */
const summary = (label: string) => within(screen.getByRole('group', { name: 'Position' })).getByText(label).nextElementSibling as HTMLElement;
const card = (name: string) => within(screen.getByRole('region', { name }));

const renderPage = () =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/investments/positions/:securityUuid" element={<PositionDetailPage />} />
      </Routes>
    </Theme>,
    { route: `/investments/positions/${SECURITY}` },
  );

/** The latest call's argument. */
const last = <T,>(list: T[]): T | undefined => list[list.length - 1];

beforeEach(() => {
  state.security = security();
  state.securityQuery = {};
  state.lots = [];
  state.holdings = [];
  state.accounts = [account(1, 'Roth'), account(2, 'Taxable')];
  state.events = [];
  state.eventTotal = undefined;
  state.eventFilters = [];
  state.composition = [];
  state.underlying = [];
  state.fundQueries = [];
  state.methods = {};
  state.setMethod.mockReset().mockResolvedValue({ uuid: uuid(9) });
  state.removeOverride.mockReset().mockResolvedValue({ deleted: true });
});

/** An account's lots table, by its name. */
const lotsOf = (accountName: string) => screen.getByRole('table', { name: `Lots of AAA in ${accountName}` });

describe('PositionDetailPage', () => {
  it('names the position and where it is held', () => {
    state.holdings = [holding(1)];
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'AAA · Triple A Fund' })).toBeInTheDocument();
    expect(screen.getByText('Roth · 10 shares')).toBeInTheDocument();
  });

  it('adds the band across the accounts that hold it, in whole cents', () => {
    state.holdings = [
      holding(1, { total_shares: 1.5, total_cost_basis: 100.1, market_value: 110.2, unrealized_gain_loss: 10.1 }),
      holding(2, { total_shares: 2.25, total_cost_basis: 200.2, market_value: 190.1, unrealized_gain_loss: -10.1 }),
    ];
    renderPage();
    expect(summary('Market value')).toHaveTextContent('$300.30');
    expect(summary('Cost basis')).toHaveTextContent('$300.30');
    // +10.10 and -10.10 are nothing, in ink: not a float's red or green $0.00.
    expect(summary('Unrealized')).toHaveTextContent('$0.00');
    expect(summary('Unrealized').className).not.toMatch(/--(red|green)-11/);
    expect(screen.getByText('Roth and Taxable · 3.75 shares')).toBeInTheDocument();
  });

  it('colours a gain green with its share of the cost, and a loss red', () => {
    state.holdings = [holding(1)];
    const { unmount } = renderPage();
    expect(summary('Unrealized')).toHaveTextContent('+$100.00');
    expect(summary('Unrealized').className).toContain('--green-11');
    expect(within(screen.getByRole('group', { name: 'Position' })).getByText('+10.0%')).toBeInTheDocument();
    unmount();
    state.holdings = [holding(1, { market_value: 900, unrealized_gain_loss: -100 })];
    renderPage();
    expect(summary('Unrealized')).toHaveTextContent('($100.00)');
    expect(summary('Unrealized').className).toContain('--red-11');
  });

  it('shows an unpriced position as unavailable, never $0.00', () => {
    state.holdings = [holding(1, { latest_price: null, market_value: null, unrealized_gain_loss: null })];
    renderPage();
    expect(summary('Market value')).toHaveTextContent('Unavailable');
    expect(summary('Unrealized')).toHaveTextContent('—');
    expect(summary('Cost basis')).toHaveTextContent('$1,000.00');
  });

  it('has no band, and says so, when nothing is held', () => {
    renderPage();
    expect(screen.queryByRole('group', { name: 'Position' })).toBeNull();
    expect(screen.getByText('Not held in any account right now.')).toBeInTheDocument();
    expect(screen.getByText('No open lots')).toBeInTheDocument();
  });

  it('lists only the open lots, each with its term, value and gain at the latest price', () => {
    state.holdings = [holding(1)];
    state.lots = [
      lot(1),
      lot(2, { acquisition_date: todayLocal(), holding_period_start: todayLocal(), shares_remaining: 2.5 }),
      lot(3, { is_open: false, acquisition_date: '2019-03-03' }),
    ];
    renderPage();
    const rows = within(lotsOf('Roth')).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    // Newest first.
    expect(within(rows[0]).getByRole('cell', { name: 'Short' })).toBeInTheDocument();
    expect(within(rows[0]).getByRole('cell', { name: '2.5' })).toBeInTheDocument();
    expect(within(rows[1]).getByText('Jan 15, 2020')).toBeInTheDocument();
    expect(within(rows[1]).getByRole('cell', { name: 'Long' })).toBeInTheDocument();
    // 10 shares at $110: worth $1,100.00, $100.00 over their $1,000.00.
    expect(within(rows[1]).getByRole('cell', { name: '$1,100.00' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('cell', { name: '+$100.00' })).toBeInTheDocument();
    expect(screen.getByText(/10 shares · \$1,100\.00 · 1 lot · \+\$100\.00|12\.5 shares · \$1,100\.00 · 2 lots · \+\$100\.00/)).toBeInTheDocument();
  });

  it("says a lot's data quality in words", () => {
    state.holdings = [holding(1)];
    state.lots = [lot(1), lot(2, { acquisition_date: '2021-01-01', data_quality: 'imputed_basis' })];
    renderPage();
    const rows = within(lotsOf('Roth')).getAllByRole('row').slice(1);
    expect(within(rows[0]).getByText('Basis estimated')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Complete')).toBeInTheDocument();
  });

  it('groups the lots by account, each with the cost-basis method in effect there', () => {
    state.holdings = [holding(1), holding(2)];
    state.lots = [lot(1), lot(2, { account_id: 2 })];
    state.methods = {
      [uuid(2)]: { account_uuid: uuid(2), method: 'fifo', method_set: true, drip_enabled: false, securities: [{ security_uuid: SECURITY, ticker: 'AAA', name: 'Triple A Fund', method: 'hifo', drip_enabled: false }] },
    };
    renderPage();
    expect(lotsOf('Roth')).toBeInTheDocument();
    expect(lotsOf('Taxable')).toBeInTheDocument();
    expect(screen.getByText('The account’s default. Applies to future sales.')).toBeInTheDocument();
    expect(screen.getByText('This security’s override. The account’s default is First in, first out (FIFO).')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set an override' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear override' })).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Position' })).getByText('Accounts')).toBeInTheDocument();
  });

  it('sets an override from the account group through the override dialog, and clears one', async () => {
    state.holdings = [holding(1), holding(2)];
    state.lots = [lot(1), lot(2, { account_id: 2 })];
    state.methods = {
      [uuid(2)]: { account_uuid: uuid(2), method: 'fifo', method_set: true, drip_enabled: false, securities: [{ security_uuid: SECURITY, ticker: 'AAA', name: 'Triple A Fund', method: 'hifo', drip_enabled: true }] },
    };
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Set an override' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cost-basis method for AAA in Roth' });
    expect(within(dialog).getByText('Applies to future sales only. Sales already recorded keep the lots they used.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('radio', { name: /Highest cost first/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save override' }));
    expect(state.setMethod).toHaveBeenCalledWith({ account_uuid: uuid(1), security_uuid: SECURITY, method: 'hifo', drip_enabled: false });

    await userEvent.click(screen.getByRole('button', { name: 'Clear override' }));
    expect(state.removeOverride).toHaveBeenCalledWith({ account: uuid(2), security: SECURITY });
  });

  it("asks for this security's events and signs each by its money", () => {
    state.holdings = [holding(1)];
    state.events = [event(1), event(2, { event_type: 'dividend', shares: null, price_per_share: null, total_amount: 12.5 }), event(3, { event_type: 'fee', fee_type: 'advisory', total_amount: 3 })];
    renderPage();
    expect(last(state.eventFilters)).toMatchObject({ security: SECURITY, limit: 100 });
    const rows = card('History').getAllByRole('row').slice(1);
    expect(within(rows[0]).getByText('($1,000.00)')).toBeInTheDocument();
    expect(within(rows[1]).getByText('$12.50')).toBeInTheDocument();
    expect(within(rows[2]).getByText('($3.00)')).toBeInTheDocument();
    expect(within(rows[2]).getAllByText('Fee · Advisory').length).toBeGreaterThan(0);
  });

  it('points to the activity ledger, filtered to this security, when the history is longer than it shows', () => {
    state.holdings = [holding(1)];
    state.events = [event(1)];
    state.eventTotal = 240;
    renderPage();
    expect(card('History').getByText('240 events')).toBeInTheDocument();
    expect(card('History').getByRole('link', { name: 'See them all in Activity' })).toHaveAttribute('href', `/investments/activity?security=${SECURITY}`);
    expect(card('History').getByRole('link', { name: 'All activity' })).toHaveAttribute('href', `/investments/activity?security=${SECURITY}`);
  });

  it('sends Sell and Dividend to their forms with this security, and its account when there is only one', () => {
    state.holdings = [holding(1)];
    renderPage();
    expect(screen.getByRole('link', { name: 'Sell' })).toHaveAttribute('href', `/investments/sell?security=${SECURITY}&account=${uuid(1)}`);
    expect(screen.getByRole('link', { name: 'Dividend' })).toHaveAttribute('href', `/investments/dividend?security=${SECURITY}&account=${uuid(1)}`);
  });

  it('leaves the account to the form when the position is in several', () => {
    state.holdings = [holding(1), holding(2)];
    renderPage();
    expect(screen.getByRole('link', { name: 'Sell' })).toHaveAttribute('href', `/investments/sell?security=${SECURITY}`);
  });

  it('keeps buying, pricing and editing in the More menu', async () => {
    state.holdings = [holding(1)];
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menuitem', { name: 'Buy more' })).toHaveAttribute('href', `/investments/buy?security=${SECURITY}&account=${uuid(1)}`);
    expect(screen.getByRole('menuitem', { name: 'Add price' })).toHaveAttribute('href', `/investments/prices/add?security=${SECURITY}`);
    expect(screen.getByRole('menuitem', { name: 'Edit security' })).toHaveAttribute('href', `/investments/securities/${SECURITY}/edit`);
  });

  it("asks for a fund's composition only, and shows it with a link to exposure", () => {
    state.holdings = [holding(1)];
    renderPage();
    expect(last(state.fundQueries)).toBeUndefined();
    expect(screen.queryByRole('region', { name: 'Fund composition' })).toBeNull();
  });

  it("draws a fund's composition by dimension and its largest holdings, then the holdings table", () => {
    state.security = security({ is_pass_through: true });
    state.holdings = [holding(1)];
    state.composition = [
      { dimension: 'asset_class', dimension_value: 'Cash', weight_percentage: 2, snapshot_date: '2026-03-31' },
      { dimension: 'asset_class', dimension_value: 'Stocks', weight_percentage: 98, snapshot_date: '2026-03-31' },
    ];
    state.underlying = [
      { underlying_uuid: uuid(7), ticker: 'XX', name: 'Xavier Co', weight_percentage: 7.5, shares: 12, snapshot_date: '2026-03-31' },
      { underlying_uuid: uuid(8), ticker: 'YY', name: 'Yonder Inc', weight_percentage: 2.5, shares: null, snapshot_date: '2026-03-31' },
    ];
    renderPage();
    expect(last(state.fundQueries)).toBe(SECURITY);
    const composition = card('Fund composition');
    expect(composition.getByRole('link', { name: /Exposure across funds/ })).toHaveAttribute('href', '/investments/exposure');
    expect(composition.getByText('As of Mar 31, 2026')).toBeInTheDocument();
    // Largest first, each with its weight; the rest of the fund is one share.
    expect(composition.getByRole('img', { name: /^Asset class: Stocks 98\.0%, Cash 2\.0%$/ })).toBeInTheDocument();
    expect(composition.getByRole('img', { name: /^Top holdings: Xavier Co 7\.5%, Yonder Inc 2\.5%, Other 90\.0%$/ })).toBeInTheDocument();
    const holdings = card('Underlying holdings');
    expect(holdings.getByText('2 holdings')).toBeInTheDocument();
    expect(within(holdings.getByRole('row', { name: /XX/ })).getByText('7.50%')).toBeInTheDocument();
  });

  it('offers a retry when the security fails to load', () => {
    state.securityQuery = { data: undefined, isError: true, error: new Error('down'), refetch: vi.fn() };
    state.security = undefined;
    renderPage();
    expect(screen.getByText("This position didn't load")).toBeInTheDocument();
  });

  it('says an unknown security is not found, with the way back, and offers no retry', () => {
    state.securityQuery = { data: undefined, isError: true, error: Object.assign(new Error('Security not found'), { status: 404 }), refetch: vi.fn() };
    state.security = undefined;
    renderPage();
    expect(screen.getByText('Security not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to securities' })).toHaveAttribute('href', '/investments/securities');
    expect(screen.queryByText("This position didn't load")).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
  });
});
