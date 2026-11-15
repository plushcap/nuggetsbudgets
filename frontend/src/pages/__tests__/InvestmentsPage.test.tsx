import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import InvestmentsPage from '../InvestmentsPage';

const ORG = '0190a6f2-7c1e-7b3a-9f00-0000000000a1';

const state = vi.hoisted(() => ({
  holdings: [] as unknown[],
  holdingsQuery: {} as Record<string, unknown>,
  buckets: [] as unknown[],
  /** The look-through report's total, the server's portfolio value, when a test sets one: else the holdings' sum. */
  totalValue: undefined as number | undefined,
  freshness: undefined as unknown,
  accounts: [] as unknown[],
  accountsQuery: {} as Record<string, unknown>,
  auth: {} as Record<string, unknown>,
  runPriceSync: vi.fn(),
  downloadCsv: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../hooks/queries/investments', () => ({
  useHoldingsQuery: () => ({ data: state.holdings, isLoading: false, isError: false, ...state.holdingsQuery }),
  useLookthroughQuery: () => ({
    data: {
      buckets: state.buckets,
      totalValue: state.totalValue ?? (state.holdings as { market_value: number }[]).reduce((cents, held) => cents + Math.round(held.market_value * 100), 0) / 100,
    },
  }),
  useDataFreshnessQuery: () => ({ data: state.freshness }),
}));
vi.mock('../../hooks/queries/accounts', () => ({ useAccountsQuery: () => ({ data: state.accounts, ...state.accountsQuery }) }));
vi.mock('../../hooks/queries/organizations', () => ({
  useRunPriceSyncMutation: () => ({ mutateAsync: state.runPriceSync, isPending: false }),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => state.auth }));
vi.mock('../../services/api/investments', () => ({ downloadCsv: state.downloadCsv }));
vi.mock('react-hot-toast', () => ({ default: { success: state.toastSuccess, error: state.toastError } }));

const holding = (id: number, ticker: string, gain: number, value = 10) => ({
  account_id: id, security_uuid: `0190a6f2-7c1e-7b3a-9f00-00000000000${id}`, ticker, name: `${ticker} fund`,
  total_shares: 1, average_cost_per_share: 10, latest_price: 10, market_value: value, total_cost_basis: 10,
  unrealized_gain_loss: gain,
});

const account = (id: number, name: string, institution: string | null) => ({
  id, uuid: `0190a6f2-7c1e-7b3a-9f00-0000000000b${id}`, name, institution_name: institution,
});

const freshness = (prices: number, compositions: number, ratios: number) => ({
  summary: { stale_price_count: prices, stale_composition_count: compositions, missing_expense_ratio_count: ratios },
});

const MEMBER = { isDeploymentAdmin: false, tenantRole: 'member', orgRole: 'member', organizations: [], activeOrganization: { uuid: ORG, name: 'Org' } };
const ORG_ADMIN = { ...MEMBER, orgRole: 'admin' };

/** A figure of the summary band, by its label. */
const summary = (label: string) => within(screen.getByRole('group', { name: 'Portfolio' })).getByText(label).nextElementSibling as HTMLElement;

const renderPage = () => renderWithProviders(<Theme><InvestmentsPage /></Theme>, { route: '/investments' });

beforeEach(() => {
  state.holdings = [];
  state.holdingsQuery = {};
  state.buckets = [];
  state.totalValue = undefined;
  state.freshness = undefined;
  state.accounts = [];
  state.accountsQuery = {};
  state.auth = MEMBER;
  state.runPriceSync.mockReset();
  state.downloadCsv.mockReset();
  state.toastSuccess.mockReset();
  state.toastError.mockReset();
});

describe('InvestmentsPage', () => {
  // The totals were float sums, so gains of -0.10, -0.20 and +0.30 came to
  // -5.6e-17, a red $0.00. In whole cents they are $0.00, in ink; a real loss is still red.
  it('adds the totals in whole cents and colours them by their cents', () => {
    state.holdings = [holding(1, 'AAA', -0.1), holding(2, 'BBB', -0.2), holding(3, 'CCC', 0.3)];
    renderPage();
    const total = summary('Unrealized gain/loss');
    expect(total).toHaveTextContent('$0.00');
    expect(total.className).not.toMatch(/--(red|green)-11/);
    expect(total.querySelector('[class*="--red-11"], [class*="--green-11"]')).toBeNull();
    expect(summary('Portfolio value')).toHaveTextContent('$30.00');
    expect(summary('Cost basis')).toHaveTextContent('$30.00');
    // Each holding's own gain keeps its colour.
    for (const loss of screen.getAllByText('($0.20)')) expect(loss.className).toContain('--red-11');
    for (const gain of screen.getAllByText('+$0.30')) expect(gain.className).toContain('--green-11');
  });

  // The server rounds the portfolio's total once; holdings rounded one by one (10.004 + 10.004 + 10.004
  // as 10.00 each) can add up a cent off it, and Performance and Allocation show the server's.
  it('shows the server’s portfolio total once it has loaded, not the sum of the rounded holdings', () => {
    state.holdings = [holding(1, 'AAA', 0), holding(2, 'BBB', 0), holding(3, 'CCC', 0)];
    state.totalValue = 30.01;
    renderPage();
    expect(summary('Portfolio value')).toHaveTextContent('$30.01');
  });

  it('colours a real loss red in the band', () => {
    state.holdings = [holding(1, 'AAA', -5)];
    renderPage();
    expect(summary('Unrealized gain/loss')).toHaveTextContent('($5.00)');
    expect(summary('Unrealized gain/loss').className).toContain('--red-11');
  });

  it('colours a sub-cent gain as none', () => {
    state.holdings = [holding(1, 'AAA', -0.004)];
    renderPage();
    const zeros = screen.getAllByText('$0.00');
    expect(zeros.length).toBeGreaterThan(0);
    for (const zero of zeros) {
      expect(zero.className).not.toMatch(/--(red|green)-11/);
      expect(zero.closest('[class*="--red-11"], [class*="--green-11"]')).toBeNull();
    }
  });

  it('lists each account that holds something, with its value and its share, linked to the account', () => {
    state.holdings = [holding(1, 'AAA', 0, 25), holding(2, 'BBB', 0, 60), holding(2, 'CCC', 0, 15)];
    state.accounts = [account(1, 'Roth', 'First Broker'), account(2, 'Taxable', null)];
    renderPage();
    const card = screen.getByRole('region', { name: 'By account' });
    const links = within(card).getAllByRole('link');
    // Largest first; an account with no institution is named by itself.
    expect(links.map((link) => link.textContent)).toEqual(['Taxable', 'First Broker · Roth']);
    expect(links[0]).toHaveAttribute('href', `/accounts/${(state.accounts[1] as { uuid: string }).uuid}`);
    expect(within(card).getByText('2 holdings')).toBeInTheDocument();
    expect(within(card).getByText('1 holding')).toBeInTheDocument();
    expect(within(card).getByText('$75.00')).toBeInTheDocument();
    expect(within(card).getByText('75.0%')).toBeInTheDocument();
    expect(within(card).getByText('25.0%')).toBeInTheDocument();
    // A narrow card drops the bar and its figure: the share is written under the name too.
    expect(within(card).getByText('· 75.0%')).toBeInTheDocument();
    expect(within(card).getByText('· 25.0%')).toBeInTheDocument();
  });

  it('names a holding whose account the list does not have, without a link', () => {
    state.holdings = [holding(7, 'AAA', 0)];
    renderPage();
    const card = screen.getByRole('region', { name: 'By account' });
    expect(within(card).getByText('Account')).toBeInTheDocument();
    expect(within(card).queryByRole('link')).toBeNull();
  });

  it('links each holding to its position', () => {
    state.holdings = [holding(1, 'AAA', 1)];
    state.accounts = [account(1, 'Roth', 'First Broker')];
    renderPage();
    const table = screen.getByRole('region', { name: 'Holdings' });
    expect(within(table).getByRole('link', { name: 'AAA' })).toHaveAttribute('href', `/investments/positions/${(state.holdings[0] as { security_uuid: string }).security_uuid}`);
    expect(within(table).getByRole('cell', { name: 'Roth' })).toBeInTheDocument();
  });

  it('writes a share count with its thousands grouped and its fraction kept', () => {
    state.holdings = [{ ...holding(1, 'AAA', 0), total_shares: 2400 }, { ...holding(2, 'BBB', 0), total_shares: 783.203603 }];
    renderPage();
    const table = screen.getByRole('region', { name: 'Holdings' });
    expect(within(table).getByRole('cell', { name: '2,400' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: '783.203603' })).toBeInTheDocument();
  });

  // A narrow table shows two columns; what the other five hold is written under them.
  it('keeps the account, shares, price and average cost under the name for a narrow table', () => {
    state.holdings = [{ ...holding(1, 'AAA', 1.5), total_shares: 1, latest_price: 12.34, average_cost_per_share: 10.5 }];
    state.accounts = [account(1, 'Roth', 'First Broker')];
    renderPage();
    const name = within(screen.getByRole('region', { name: 'Holdings' })).getByRole('rowheader');
    expect(name).toHaveTextContent('Roth · 1 share');
    expect(name).not.toHaveTextContent('1 shares');
    expect(name).toHaveTextContent('Price $12.34 · Avg cost $10.50');
  });

  it('waits for the accounts before it names the rows', () => {
    state.holdings = [holding(1, 'AAA', 0)];
    state.accountsQuery = { data: undefined, isLoading: true };
    renderPage();
    expect(screen.getByText('Loading portfolio…')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'By account' })).toBeNull();
  });

  it('draws the asset classes under the figures, with a link to the allocation report', () => {
    state.holdings = [holding(1, 'AAA', 0)];
    state.buckets = [
      { dimensionValue: 'US stocks', amount: 7.5, percentage: 75 },
      { dimensionValue: 'Bonds', amount: 2.5, percentage: 25 },
    ];
    renderPage();
    expect(screen.getByRole('img', { name: 'Asset classes: US stocks 75.0%, Bonds 25.0%' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Full allocation' })).toHaveAttribute('href', '/investments/allocation');
  });

  it('draws what has no composition last, as unclassified, whatever its size', () => {
    state.holdings = [holding(1, 'AAA', 0)];
    state.buckets = [
      { dimensionValue: 'unknown', amount: 6, percentage: 60 },
      { dimensionValue: 'Bonds', amount: 1, percentage: 10 },
      { dimensionValue: 'US stocks', amount: 3, percentage: 30 },
      { dimensionValue: 'Cash', amount: 0, percentage: 0 },
    ];
    renderPage();
    expect(screen.getByRole('img', { name: 'Asset classes: US stocks 30.0%, Bonds 10.0%, Unclassified 60.0%' })).toBeInTheDocument();
    expect(screen.queryByText(/unknown/)).toBeNull();
  });

  it('adds up the classes past the bar’s five colours as one', () => {
    state.holdings = [holding(1, 'AAA', 0)];
    state.buckets = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((name, at) => ({ dimensionValue: name, amount: 7 - at, percentage: 0 }));
    renderPage();
    const bar = screen.getByRole('img', { name: /^Asset classes:/ });
    // 7 + 6 + 5 + 4 of 28, then the three smallest (3 + 2 + 1) together.
    expect(bar).toHaveAccessibleName('Asset classes: A 25.0%, B 21.4%, C 17.9%, D 14.3%, Other classes (3) 21.4%');
    expect(new Set([...bar.children].map((segment) => segment.getAttribute('data-tone'))).size).toBe(5);
  });

  it('offers the six kinds of event from one menu', async () => {
    state.holdings = [holding(1, 'AAA', 0)];
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Record event' }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => [item.textContent, item.getAttribute('href')])).toEqual([
      ['Buy', '/investments/buy'],
      ['Sell', '/investments/sell'],
      ['Dividend', '/investments/dividend'],
      ['Fee', '/investments/fee'],
      ['Price', '/investments/prices/add'],
      ['Corporate action', '/investments/corporate-action'],
    ]);
  });

  it('warns about data health only when something is stale', () => {
    state.holdings = [holding(1, 'AAA', 0)];
    state.freshness = freshness(0, 0, 0);
    const { unmount } = renderPage();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByText(/Prices and fund data are up to date\./)).toBeInTheDocument();
    unmount();

    state.freshness = freshness(2, 0, 1);
    renderPage();
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('2 prices and 1 expense ratio need a refresh');
    expect(within(note).getByRole('link', { name: 'Open data health' })).toHaveAttribute('href', '/investments/freshness');
    expect(screen.queryByText(/up to date/)).toBeNull();
  });

  it('says nothing about data health before its report has loaded', () => {
    state.holdings = [holding(1, 'AAA', 0)];
    renderPage();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.queryByText(/up to date/)).toBeNull();
  });

  it('exports the holdings as CSV, and says so when that fails', async () => {
    state.holdings = [holding(1, 'AAA', 0)];
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(state.downloadCsv).toHaveBeenCalledWith('/investments/export/holdings.csv', 'holdings.csv');
    state.downloadCsv.mockRejectedValueOnce(new Error('no'));
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(state.toastError).toHaveBeenCalledWith('Export failed'));
  });

  it('offers a first buy when there are no holdings', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'No holdings yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Record your first buy' })).toHaveAttribute('href', '/investments/buy');
    expect(screen.queryByText('Portfolio value')).toBeNull();
  });

  it('keeps the header and the tabs while the holdings load', () => {
    state.holdingsQuery = { data: undefined, isLoading: true };
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Investments' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Investments' })).toBeInTheDocument();
    expect(screen.getByText('Loading portfolio…')).toBeInTheDocument();
    expect(screen.queryByText('No holdings yet')).toBeNull();
  });

  it('offers to try again when the holdings do not load', async () => {
    const refetch = vi.fn();
    state.holdingsQuery = { data: undefined, isError: true, error: new Error('down'), refetch, isFetching: false };
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: "Investments didn't load" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(refetch).toHaveBeenCalled();
  });

  describe('Refresh prices', () => {
    it('is not offered to a member, who may not run the organization’s price sync', () => {
      state.holdings = [holding(1, 'AAA', 0)];
      renderPage();
      expect(screen.queryByRole('button', { name: 'Refresh prices' })).toBeNull();
    });

    it('runs the organization’s price sync for its admin, reloads the investment data and says what it did', async () => {
      state.auth = ORG_ADMIN;
      state.holdings = [holding(1, 'AAA', 0)];
      state.runPriceSync.mockResolvedValue({ run_id: 1, status: 'success', tenants_synced: 1, prices_updated: 3, prices_failed: 0, snapshots_written: 1 });
      const { client } = renderPage();
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      await userEvent.click(screen.getByRole('button', { name: 'Refresh prices' }));
      expect(state.runPriceSync).toHaveBeenCalledWith(ORG);
      await waitFor(() => expect(state.toastSuccess).toHaveBeenCalledWith('3 prices updated.'));
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['investments'] });
    });

    it('says how many prices could not be fetched', async () => {
      state.auth = ORG_ADMIN;
      state.runPriceSync.mockResolvedValue({ run_id: 1, status: 'partial', tenants_synced: 1, prices_updated: 1, prices_failed: 2, snapshots_written: 1 });
      renderPage();
      await userEvent.click(screen.getByRole('button', { name: 'Refresh prices' }));
      await waitFor(() => expect(state.toastSuccess).toHaveBeenCalledWith('1 price updated; 2 could not be fetched.'));
    });

    it('reports a run that failed, and a request that did', async () => {
      state.auth = ORG_ADMIN;
      state.runPriceSync.mockResolvedValueOnce({ run_id: 1, status: 'error', tenants_synced: 0, prices_updated: 0, prices_failed: 4, snapshots_written: 0 });
      renderPage();
      await userEvent.click(screen.getByRole('button', { name: 'Refresh prices' }));
      await waitFor(() => expect(state.toastError).toHaveBeenCalledWith('Prices could not be refreshed.'));
      expect(state.toastSuccess).not.toHaveBeenCalled();

      state.toastError.mockReset();
      state.runPriceSync.mockRejectedValueOnce(new Error('offline'));
      await userEvent.click(screen.getByRole('button', { name: 'Refresh prices' }));
      await waitFor(() => expect(state.toastError).toHaveBeenCalledTimes(1));
    });
  });
});
