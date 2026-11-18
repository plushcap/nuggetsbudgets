import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import InvestmentsPage from '../InvestmentsPage';

const ORG = '0190a6f2-7c1e-7b3a-9f00-0000000000a1';
const uuid = (n: number) => `0190a6f2-7c1e-7b3a-9f00-00000000000${n}`;

const state = vi.hoisted(() => ({
  overview: undefined as unknown,
  overviewQuery: {} as Record<string, unknown>,
  dividends: undefined as unknown,
  freshness: undefined as unknown,
  auth: {} as Record<string, unknown>,
  runPriceSync: vi.fn(),
  downloadCsv: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../hooks/queries/investments', () => ({
  useInvestmentsOverviewQuery: () => ({ data: state.overview, isLoading: false, isError: false, ...state.overviewQuery }),
  useDividendHistoryQuery: () => ({ data: state.dividends }),
  useDataFreshnessQuery: () => ({ data: state.freshness }),
}));
vi.mock('../../hooks/useHouseholdToday', () => ({ useHouseholdToday: () => ({ today: '2026-11-18', known: true }) }));
vi.mock('../../hooks/queries/organizations', () => ({
  useRunPriceSyncMutation: () => ({ mutateAsync: state.runPriceSync, isPending: false }),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => state.auth }));
vi.mock('../../services/api/investments', () => ({ downloadCsv: state.downloadCsv }));
vi.mock('react-hot-toast', () => ({ default: { success: state.toastSuccess, error: state.toastError } }));

type Row = { account_uuid: string; name: string; subtype: string | null; owner_name: string | null; tax_treatment: string; balance: number | null; source: string; as_of: string | null; in_retirement_plan: boolean | null };
const row = (n: number, name: string, over: Partial<Row> = {}): Row => ({
  account_uuid: uuid(n), name, subtype: 'Brokerage', owner_name: 'Morgan', tax_treatment: 'taxable', balance: 1000, source: 'look_through', as_of: '2026-11-17', in_retirement_plan: true, ...over,
});
/** The Overview's answer: two accounts, by default both in the plan. */
const overview = (over: Record<string, unknown> = {}) => ({
  value: 3000,
  balances_complete: true,
  holdings_value: 2500,
  cost_basis: 2000,
  unrealized_gain: 500,
  allocation: { stock: 2000, bond: 500, cash: 300, unknown: 200 },
  unknown_holdings: [{ security_uuid: uuid(7), ticker: 'FNDF', value: 200 }],
  accounts: [row(1, 'Index brokerage', { balance: 2000 }), row(2, 'Work plan', { subtype: '401(k)', tax_treatment: 'mixed', source: 'typed', as_of: '2026-09-30', in_retirement_plan: false })],
  top_holdings: [
    { security_uuid: uuid(5), ticker: 'VTI', name: 'Total stock', accounts: 2, value: 1500 },
    { security_uuid: uuid(6), ticker: 'BND', name: 'Total bond', accounts: 1, value: 500 },
  ],
  securities: 3,
  retirement_plan: { uuid: uuid(9), name: 'Our plan' },
  ...over,
});

const freshness = (prices: number, compositions: number, ratios: number) => ({
  summary: { stale_price_count: prices, stale_composition_count: compositions, missing_expense_ratio_count: ratios },
});

const MEMBER = { isDeploymentAdmin: false, tenantRole: 'member', orgRole: 'member', organizations: [], activeOrganization: { uuid: ORG, name: 'Org' } };
const ORG_ADMIN = { ...MEMBER, orgRole: 'admin' };

/** A figure of the summary band, by its label. */
const summary = (label: string) => within(screen.getByRole('group', { name: 'Portfolio' })).getByText(label).nextElementSibling as HTMLElement;
const card = (name: string) => within(screen.getByRole('region', { name }));

const renderPage = () => renderWithProviders(<Theme><InvestmentsPage /></Theme>, { route: '/investments' });

beforeEach(() => {
  state.overview = overview();
  state.overviewQuery = {};
  state.dividends = { records: [], total: 184.12, qualified: 100, ordinary: 84.12 };
  state.freshness = undefined;
  state.auth = MEMBER;
  state.runPriceSync.mockReset();
  state.downloadCsv.mockReset();
  state.toastSuccess.mockReset();
  state.toastError.mockReset();
});

describe('InvestmentsPage', () => {
  it('leads with the portfolio: value, unrealized on cost, income over 12 months, and the accounts in the retirement plan', () => {
    renderPage();
    expect(summary('Portfolio value')).toHaveTextContent('$3,000.00');
    expect(summary('Unrealized')).toHaveTextContent('+$500.00');
    expect(screen.getByText('25.0% on cost')).toBeInTheDocument();
    expect(summary('Income, 12 months')).toHaveTextContent('$184.12');
    expect(summary('In the retirement plan')).toHaveTextContent('1 of 2');
    expect(screen.getByText('Work plan is left out')).toBeInTheDocument();
  });

  it('shows the portfolio value as unavailable, never $0.00, when the balances couldn’t be worked out', () => {
    state.overview = overview({ value: 0, balances_complete: false });
    renderPage();
    expect(summary('Portfolio value')).toHaveTextContent('Unavailable');
  });

  it('draws the allocation looked through funds, with Unknown named and linked to Data health', () => {
    renderPage();
    const allocation = card('Allocation, looked through funds');
    expect(allocation.getByRole('img', { name: /Stock 66\.7%, Bonds 16\.7%, Cash 10\.0%, Unknown 6\.7%/ })).toBeInTheDocument();
    expect(allocation.getByText(/FNDF has no composition, so \$200\.00 counts as Unknown\./)).toBeInTheDocument();
    expect(allocation.getByRole('link', { name: 'Data health →' })).toHaveAttribute('href', '/investments/freshness');
  });

  it('lists the accounts by how they’re taxed and where their allocation comes from, each opening its Holdings', () => {
    renderPage();
    const table = card('By account');
    const rows = table.getAllByRole('row').slice(1);
    expect(within(rows[0]!).getByRole('link', { name: 'Index brokerage' })).toHaveAttribute('href', `/accounts/${uuid(1)}`);
    expect(rows[0]).toHaveTextContent(/Taxable\$2,000\.00\s*66\.7%Look-through/);
    expect(rows[1]).toHaveTextContent(/Mixed \(several sources\)\$1,000\.00\s*33\.3%Typed, Sep 30/);
  });

  it('lists the top holdings, each opening its position, with every security a link away', () => {
    renderPage();
    const table = card('Top holdings');
    expect(table.getByRole('link', { name: 'VTI' })).toHaveAttribute('href', `/investments/positions/${uuid(5)}`);
    expect(table.getByText('3 securities')).toBeInTheDocument();
    expect(table.getByRole('link', { name: 'All securities →' })).toHaveAttribute('href', '/investments/securities');
  });

  it('notes which plan reads these accounts, with a link to Retirement', () => {
    renderPage();
    expect(screen.getByText('Each account’s tax treatment and mix feed Our plan. Contributions are set per plan.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Retirement →' })).toHaveAttribute('href', '/retirement');
  });

  it('offers the six kinds of event from one menu', async () => {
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
    state.freshness = freshness(0, 0, 0);
    const { unmount } = renderPage();
    expect(screen.queryByText('Some investment data is out of date')).toBeNull();
    expect(screen.getByText(/Prices and fund data are up to date\./)).toBeInTheDocument();
    unmount();

    state.freshness = freshness(2, 0, 1);
    renderPage();
    const note = screen.getByText('Some investment data is out of date').closest('[role="note"]') as HTMLElement;
    expect(note).toHaveTextContent('2 prices and 1 expense ratio need a refresh');
    expect(within(note).getByRole('link', { name: 'Open data health' })).toHaveAttribute('href', '/investments/freshness');
    expect(screen.queryByText(/up to date/)).toBeNull();
  });

  it('says nothing about data health before its report has loaded', () => {
    renderPage();
    expect(screen.queryByText('Some investment data is out of date')).toBeNull();
    expect(screen.queryByText(/up to date/)).toBeNull();
  });

  it('exports the holdings as CSV, and says so when that fails', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(state.downloadCsv).toHaveBeenCalledWith('/investments/export/holdings.csv', 'holdings.csv');
    state.downloadCsv.mockRejectedValueOnce(new Error('no'));
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(state.toastError).toHaveBeenCalledWith('Export failed'));
  });

  it('offers a first buy when there are no investment accounts', () => {
    state.overview = overview({ accounts: [], top_holdings: [], securities: 0 });
    renderPage();
    expect(screen.getByRole('heading', { name: 'No investment accounts yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Record your first buy' })).toHaveAttribute('href', '/investments/buy');
    expect(screen.queryByText('Portfolio value')).toBeNull();
  });

  it('keeps the header and the tabs while the holdings load', () => {
    state.overviewQuery = { data: undefined, isLoading: true };
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Investments' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Investments' })).toBeInTheDocument();
    expect(screen.getByText('Loading portfolio…')).toBeInTheDocument();
    expect(screen.queryByText('No investment accounts yet')).toBeNull();
  });

  it('offers to try again when the holdings do not load', async () => {
    const refetch = vi.fn();
    state.overviewQuery = { data: undefined, isError: true, error: new Error('down'), refetch, isFetching: false };
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: "Investments didn't load" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(refetch).toHaveBeenCalled();
  });

  describe('Refresh prices', () => {
    it('is not offered to a member, who may not run the organization’s price sync', () => {
        renderPage();
      expect(screen.queryByRole('button', { name: 'Refresh prices' })).toBeNull();
    });

    it('runs the organization’s price sync for its admin, reloads the investment data and says what it did', async () => {
      state.auth = ORG_ADMIN;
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
