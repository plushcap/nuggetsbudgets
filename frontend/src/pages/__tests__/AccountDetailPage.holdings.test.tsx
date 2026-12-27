import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRoute } from '../../test/apiServer';
import { account, taxLot, transactionsPage, uuidFor, type AccountWire } from '../../test/fixtures';
import AccountDetailPage from '../AccountDetailPage';

/**
 * An investment account's page: its band, then Holdings · Transactions · Documents. The Holdings
 * tab is GET /accounts/:uuid/allocation drawn: the allocation bar with its source and date, how the
 * holdings and cash make the balance, the gaps, the holdings (each opening to its latest lots), and
 * the account's facts beside them with "In the retirement plan".
 */

vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() }, default: { success: vi.fn(), error: vi.fn() } }));
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const FUND = uuidFor(7, 3);
const FNDX = uuidFor(7, 4);
const brokerage = account({ id: 7, name: 'Index brokerage', account_type: 'investment', account_group: 'investments', subtype: 'Stocks', use_look_through: true, calculated_balance: '4000.00' });
const roth = account({ id: 9, name: 'Roth savings', account_type: 'investment', account_group: 'investments', subtype: 'Roth IRA', calculated_balance: '4000.00' });

const holding = (uuid: string, ticker: string, over: Record<string, unknown> = {}) => ({
  security_uuid: uuid,
  ticker,
  name: `${ticker} fund`,
  shares: '100',
  market_value: '3000.00',
  cost_basis: '2500.00',
  unrealized_gain: '500.00',
  share_percent: 100,
  breakdown: { stock: 60, bond: 40, cash: 0 },
  class_label: 'Domestic Stock',
  price_date: '2026-11-17',
  snapshot_date: '2026-09-30',
  gaps: [],
  method_override: null,
  ...over,
});
const allocation = (subject: AccountWire, over: Record<string, unknown> = {}) => ({
  account_uuid: subject.uuid,
  source: 'look_through',
  allocation: { stock: '1800.00', bond: '1200.00', cash: '1000.00', unknown: '0.00' },
  percent: { stock: 45, bond: 30, cash: 25, unknown: 0 },
  plan_percent: { stock: 60, bond: 40, cash: 0 },
  as_of: '2026-09-30',
  prices_as_of: '2026-11-17',
  use_look_through: true,
  has_holdings: true,
  method: 'fifo',
  method_set: false,
  holdings: [holding(FUND, 'VTI')],
  totals: { holdings_value: '3000.00', cost_basis: '2500.00', unrealized_gain: '500.00', securities: 1 },
  reconciliation: { holdings_value: '3000.00', balance: '4000.00', cash_beside_holdings: '1000.00', holdings_exceed_balance: false, excess: '0.00' },
  ...over,
});
const lot = (n: number, day: string) => taxLot({ id: n, acquisition_date: day, shares: 1, account_id: 7, ...(n === 1 ? { data_quality: 'imputed_date' } : {}) });
/** The page's text, as a reader reads it across its elements. */
const pageText = () => document.body.textContent ?? '';

function serve(subject: AccountWire, answer: unknown, extra: Record<string, ApiRoute> = {}) {
  return mockApi({
    'GET /accounts/:uuid': subject,
    'GET /accounts/:uuid/balance': { account_id: subject.id, balance: '4000.00', balance_unavailable: false },
    'GET /accounts/:uuid/balance-history': { account_id: subject.id, balance_history: [] },
    'GET /accounts/:uuid/transactions': transactionsPage([], { limit: 25 }),
    'GET /accounts/:uuid/allocation': answer,
    'GET /accounts/:uuid/retirement-plan': {
      plan: { uuid: uuidFor(40, 1), name: 'Our plan' },
      included: true,
      annual_contribution: '12000.00',
      contribution_percent: null,
      annual_employer_contribution: '0.00',
      annual_after_tax_contribution: '0.00',
      employer_match_percent: null,
      employer_match_limit_percent: null,
    },
    'GET /household-people': { people: [] },
    'GET /budgets/periods': [],
    'GET /budgets/items': [],
    'GET /tenants/current/users': [],
    'GET /tags': [],
    'GET /settings/general': [],
    ...extra,
  });
}

const renderPage = (subject: AccountWire, query = '') =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/accounts/:uuid" element={<AccountDetailPage />} />
      </Routes>
    </Theme>,
    { route: `/accounts/${subject.uuid}${query}` },
  );
const figure = (label: string) => within(screen.getByRole('group', { name: /figures$/ })).getByText(label).nextElementSibling as HTMLElement;
const labelOf = (trigger: HTMLElement) => (trigger.querySelector('.rt-BaseTabListTriggerInner') ?? trigger).textContent;

afterEach(() => vi.unstubAllGlobals());

describe('An investment account’s Holdings', () => {
  it('leads with its band, and draws the allocation with how the holdings and cash make the balance', async () => {
    serve(brokerage, allocation(brokerage));
    renderPage(brokerage);
    await screen.findByRole('group', { name: /figures$/ });
    expect(figure('Balance')).toHaveTextContent('$4,000.00');
    expect(figure('Holdings')).toHaveTextContent('$3,000.00');
    expect(figure('Cash')).toHaveTextContent('$1,000.00');
    expect(figure('Unrealized')).toHaveTextContent('+$500.00');
    expect(screen.getAllByRole('tab').map(labelOf)).toEqual(['Holdings', 'Transactions', 'Documents']);
    expect(screen.getByRole('img', { name: /Stock 45\.0%, Bonds 30\.0%, Cash 25\.0%/ })).toBeInTheDocument();
    expect(screen.getByText('Look-through of holdings · prices as of Nov 17, 2026')).toBeInTheDocument();
    expect(pageText()).toMatch(/Holdings \$3,000\.00 \+ cash \$1,000\.00 = balance \$4,000\.00\./);
  });

  it('opens a holding in place to its latest 10 lots, says how it sells, and links to all of them', async () => {
    serve(brokerage, allocation(brokerage, { holdings: [holding(FUND, 'VTI', { method_override: 'specific_id' })] }), {
      'GET /investments/holdings/:uuid/lots': Array.from({ length: 12 }, (_, at) => lot(at + 1, `2026-${String(at + 1).padStart(2, '0')}-03`)),
    });
    renderPage(brokerage);
    // The override's badge.
    expect(await screen.findAllByText('Specific lots')).not.toHaveLength(0);
    await userEvent.click(screen.getAllByRole('button', { name: 'Show the lots of VTI' })[0]!);
    // The row's and the phone card's (CSS shows one): the first is the table's.
    const [lots] = await screen.findAllByRole('table', { name: 'Lots of VTI in Index brokerage' });
    if (!lots) throw new Error('no lots table');
    expect(within(lots).getAllByRole('row')).toHaveLength(11);
    // The latest first.
    expect(within(lots).getAllByRole('row')[1]).toHaveTextContent('Dec 3, 2026');
    expect(screen.getAllByText(/12 lots in this account/)[0]).toBeInTheDocument();
    expect(screen.getAllByText(/sells by Specific lots, an override \(the account uses First in, first out \(FIFO\)\)/)[0]).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Showing the latest 10 · all 12 lots of VTI →' })[0]).toHaveAttribute('href', `/investments/positions/${FUND}`);
  });

  it('names a fund with no composition as Unknown, and the gaps, with a link to Data health', async () => {
    serve(
      brokerage,
      allocation(brokerage, {
        allocation: { stock: '1800.00', bond: '1200.00', cash: '0.00', unknown: '1000.00' },
        percent: { stock: 45, bond: 30, cash: 0, unknown: 25 },
        holdings: [holding(FUND, 'VTI', { share_percent: 75 }), holding(FNDX, 'FNDX', { market_value: '1000.00', share_percent: 25, breakdown: null, class_label: null, gaps: ['no_composition'] })],
      }),
    );
    renderPage(brokerage);
    expect(await screen.findByRole('img', { name: /Unknown 25\.0%/ })).toBeInTheDocument();
    expect(pageText()).toMatch(/FNDX has no fund composition, so its \$1,000\.00 counts as unknown\./);
    expect(screen.getByText('1 holding is missing data')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Fix in Data health →' })).toHaveAttribute('href', '/investments/freshness');
  });

  it('warns when the holdings are worth more than the balance, naming the likely cause, and shows no cash', async () => {
    serve(
      brokerage,
      allocation(brokerage, {
        reconciliation: { holdings_value: '3000.00', balance: '2000.00', cash_beside_holdings: '0.00', holdings_exceed_balance: true, excess: '1000.00' },
      }),
    );
    renderPage(brokerage);
    expect(await screen.findByText('Holdings are worth $1,000.00 more than the balance')).toBeInTheDocument();
    expect(figure('Cash')).toHaveTextContent('—');
    expect(screen.getByText('Holdings exceed the balance')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Check Activity →' })).toHaveAttribute('href', `/investments/activity?account=${brokerage.uuid}`);
  });

  it('says there is no allocation yet, with a way to type a mix or record a buy', async () => {
    serve(brokerage, allocation(brokerage, { source: 'none', allocation: null, percent: null, plan_percent: null, has_holdings: false, holdings: [], totals: { holdings_value: '0.00', cost_basis: '0.00', unrealized_gain: '0.00', securities: 0 } }));
    renderPage(brokerage);
    expect(await screen.findByRole('heading', { name: 'No allocation yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Type a mix from a statement' })).toHaveAttribute('href', `/accounts/edit/${brokerage.uuid}?tab=investments`);
    expect(screen.getByRole('link', { name: 'Record a buy' })).toHaveAttribute('href', `/investments/buy?account=${brokerage.uuid}`);
    expect(figure('Allocation')).toHaveTextContent('—');
  });

  it('shows a typed mix in the band and says no holdings are recorded', async () => {
    serve(roth, allocation(roth, {
      source: 'typed',
      allocation: { stock: '2800.00', bond: '800.00', cash: '400.00', unknown: '0.00' },
      percent: { stock: 70, bond: 20, cash: 10, unknown: 0 },
      as_of: '2026-09-30',
      has_holdings: false,
      holdings: [],
      totals: { holdings_value: '0.00', cost_basis: '0.00', unrealized_gain: '0.00', securities: 0 },
    }));
    renderPage(roth);
    await screen.findByRole('group', { name: /figures$/ });
    expect(figure('Stock')).toHaveTextContent('$2,800.00');
    expect(figure('Bonds')).toHaveTextContent('$800.00');
    expect(screen.getByText(/None recorded\. The allocation above comes from the mix typed off a statement\./)).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map(labelOf)).toEqual(['Holdings', 'Transactions', 'Documents']);
  });

  it('gives the account’s facts beside the holdings, with Edit account and “In the retirement plan”', async () => {
    serve(brokerage, allocation(brokerage));
    renderPage(brokerage);
    await waitFor(() => expect(screen.getByRole('link', { name: 'In the retirement plan' })).toHaveAccessibleDescription('Included · you add $12,000.00 a year'));
    expect(screen.getByRole('link', { name: /^Edit account/ })).toHaveAttribute('href', `/accounts/edit/${brokerage.uuid}`);
    expect(screen.getByText('Taxable (suggested)')).toBeInTheDocument();
  });

  it('keeps the Transactions tab within reach when the holdings don’t load', async () => {
    serve(brokerage, { status: 500, body: { error: 'down', code: 'INTERNAL_ERROR', requestId: 'r' } });
    renderPage(brokerage);
    expect(await screen.findByRole('heading', { name: 'The holdings didn’t load' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map(labelOf)).toEqual(['Holdings', 'Transactions', 'Documents']);
  });

  it('pages the holdings over 25', async () => {
    const many = Array.from({ length: 30 }, (_, at) => holding(uuidFor(8, at + 1), `T${String(at).padStart(2, '0')}`, { market_value: `${100 - at}.00`, share_percent: 3 }));
    serve(brokerage, allocation(brokerage, { holdings: many, totals: { holdings_value: '3000.00', cost_basis: '2500.00', unrealized_gain: '500.00', securities: 30 } }));
    renderPage(brokerage);
    // Each holding is drawn twice, as a row and as a phone's card (CSS shows one).
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^Show the lots of T/ })).toHaveLength(50));
    expect(pageText()).toMatch(/Showing 1 to 25 of 30 holdings/);
  });
});
