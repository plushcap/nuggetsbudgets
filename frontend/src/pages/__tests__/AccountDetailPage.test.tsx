import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Navigate, Routes, Route, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { account, transaction, transactionsPage, uuidFor, type AccountWire } from '../../test/fixtures';
import { usePageChrome } from '../../components/shell/pageChrome';
import type { Account } from '../../services/api';
import AccountDetailPage, { accountUpdateBody } from '../AccountDetailPage';

// The offer has its own tests (who sees it, and what); here, when the page shows it.
vi.mock('../../components/accounts/ConnectBankOffer', () => ({
  default: ({ account: one, onDismiss }: { account: { name: string }; onDismiss: () => void }) => (
    <button type="button" onClick={onDismiss}>Offer to connect {one.name}</button>
  ),
}));

// The chart needs a laid-out DOM: it draws nothing here, and what it was given is kept.
const line = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
/** What the page gives the chart, as far as these tests read it. */
type ChartProps = {
  data: { data: { x: string; y: number }[] }[];
  colors: string[];
  yScale: { min: number; max: number };
  defs: { colors: { color: string }[] }[];
};
/** The colours of the wash under the line. */
const washColors = (props: ChartProps) => props.defs.flatMap((def) => def.colors.map((stop) => stop.color));
vi.mock('@nivo/line', () => ({
  ResponsiveLine: (props: Record<string, unknown>) => {
    line.props = props;
    return null;
  },
}));
vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});

// Radix Select uses pointer capture and scrollIntoView, which jsdom doesn't implement.
Object.assign(Element.prototype, {
  hasPointerCapture: () => false,
  setPointerCapture: () => {},
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

/** A checking account a sync has reported a balance for. */
const connected = (overrides: Partial<AccountWire> = {}) =>
  account({
    id: 7,
    name: 'Everyday',
    institution_name: 'Harbor Bank',
    calculated_balance: '900.00',
    import_provider: 'simplefin',
    import_enabled: true,
    import_account_id: 'ACT-7',
    import_balance: '1000.25',
    import_available_balance: '950.00',
    import_balance_date: new Date().toISOString(),
    import_last_sync: new Date().toISOString(),
    custom_sort: 3,
    subtype: null,
    ...overrides,
  });

const api = (one: AccountWire, balance: string | null = '900.00', more: Parameters<typeof mockApi>[0] = {}) =>
  mockApi({
    'GET /accounts/:uuid': one,
    'GET /accounts/:uuid/balance': { account_id: one.id, balance, balance_unavailable: balance === null },
    'GET /accounts/:uuid/balance-history': {
      account_id: one.id,
      balance_history: [
        { account_id: one.id, balance_date: '2026-11-14', balance: 900 },
        { account_id: one.id, balance_date: '2026-10-31', balance: 640.5 },
      ],
    },
    'GET /accounts/:uuid/transactions': transactionsPage([transaction({ id: 1, description: 'Corner shop' })], { limit: 25 }),
    'GET /budgets/periods': [],
    'GET /budgets/items': [],
    'GET /tenants/current/users': [],
    'GET /tags': [],
    'PUT /accounts/:uuid': { status: 500, body: { error: 'not under test', code: 'INTERNAL_ERROR', requestId: 'req-500' } },
    'POST /accounts/:uuid/disconnect-bank': { success: true },
    ...more,
  });

/** The address the page is at, and what it asks of the header. */
const Probe = () => {
  const location = useLocation();
  const chrome = usePageChrome();
  return (
    <>
      <output data-testid="search">{location.search}</output>
      <output data-testid="hides-search">{String(chrome.hidesSearch)}</output>
    </>
  );
};

const renderPage = (one: AccountWire, query = '') =>
  renderWithProviders(
    <Theme>
      <Probe />
      <Routes>
        <Route path="/accounts/:uuid" element={<AccountDetailPage />} />
        <Route path="/accounts/edit/:uuid" element={<p>The edit page</p>} />
        {/* As Add account arrives: on the new account's page, marked as just created. */}
        <Route path="/created" element={<Navigate to={`/accounts/${one.uuid}`} state={{ created: true }} replace />} />
      </Routes>
    </Theme>,
    { route: query === CREATED ? '/created' : `/accounts/${one.uuid}${query}` },
  );
const CREATED = 'just created';

/** An investment account's allocation, as GET /accounts/:uuid/allocation answers it: no holdings, no mix. */
const noAllocation = (one: AccountWire) => ({
  account_uuid: one.uuid,
  source: 'none',
  allocation: null,
  percent: null,
  plan_percent: null,
  as_of: null,
  prices_as_of: null,
  use_look_through: false,
  has_holdings: false,
  method: 'fifo',
  method_set: false,
  holdings: [],
  totals: { holdings_value: '0.00', cost_basis: '0.00', unrealized_gain: '0.00', securities: 0 },
  reconciliation: { holdings_value: '0.00', balance: '900.00', cash_beside_holdings: '0.00', holdings_exceed_balance: false, excess: '0.00' },
});
/** An investment account's page on its Transactions tab, which is the ledger view every account has. */
const TRANSACTIONS_TAB = '?tab=transactions';

const band = async () => within(await screen.findByRole('group', { name: /against the bank$/ }));
const openMenu = async () => userEvent.click(await screen.findByRole('button', { name: 'More account actions' }));

afterEach(() => {
  vi.unstubAllGlobals();
  line.props = null;
});

describe('AccountDetailPage', () => {
  it("sets Nuggets' balance beside the bank's, and says in words how they differ", async () => {
    const server = api(connected());
    renderPage(connected());
    const figures = await band();
    expect(await figures.findByText('$900.00')).toBeInTheDocument();
    expect(figures.getByText('$1,000.25')).toBeInTheDocument();
    expect(figures.getByText('$950.00')).toBeInTheDocument(); // available
    expect(figures.getByText('$100.25')).toBeInTheDocument();
    expect(figures.getByText('Nuggets is below the bank')).toBeInTheDocument();
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Balances don’t match');
    expect(note).toHaveTextContent(/Nuggets is \$100\.25 below the bank’s balance of/);
    expect(screen.getByRole('heading', { level: 1, name: 'Harbor Bank · Everyday' })).toBeInTheDocument();
    expect(screen.getByText(/connected via SimpleFin · last synced/)).toBeInTheDocument();
    // No number stored: nothing where it would go.
    expect(screen.queryByText(/••/)).not.toBeInTheDocument();
    expect(server.calls('GET /accounts/:uuid/balance-history')[0].query.get('limit')).toBe('12');
  });

  it("has a button to the bank's statements page, or a menu entry to add one", async () => {
    const linked = connected({ statements_url: 'https://bank.example/statements' });
    api(linked);
    const { unmount } = renderPage(linked);
    expect(await screen.findByRole('link', { name: 'Everyday: statements (opens in a new tab)' })).toHaveAttribute('href', 'https://bank.example/statements');
    await openMenu();
    expect(screen.queryByRole('menuitem', { name: 'Add a statements link' })).not.toBeInTheDocument();
    unmount();

    api(connected());
    renderPage(connected());
    await openMenu();
    expect(screen.getByRole('menuitem', { name: 'Add a statements link' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /statements/ })).not.toBeInTheDocument();
  });

  it('shows how to download statements, a long text folded until asked', async () => {
    const steps = Array.from({ length: 9 }, (_, i) => `Step ${i + 1}`).join('\n');
    const account = connected({ statement_instructions: steps });
    api(account);
    renderPage(account);
    const card = within(await screen.findByRole('region', { name: 'How to download statements' }));
    const text = card.getByText(/Step 9/);
    expect(text).toHaveClass('line-clamp-6');
    await userEvent.click(card.getByRole('button', { name: 'Show all' }));
    expect(text).not.toHaveClass('line-clamp-6');
    expect(card.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('says the balances match when they do, with no warning', async () => {
    api(connected({ import_balance: '900.00' }));
    renderPage(connected({ import_balance: '900.00' }));
    const figures = await band();
    expect(await figures.findByText('The balances match')).toBeInTheDocument();
    expect(figures.getByText('$0.00')).toBeInTheDocument();
    expect(screen.queryByText('Balances don’t match')).not.toBeInTheDocument();
  });

  // The broker's total is securities plus cash and the balance in Nuggets the cash alone: a "mismatch"
  // of the holdings' value, with advice to adjust the balance by it, would be wrong.
  it('does not compare an investment account’s cash with the broker’s total, and points at the reconciliation', async () => {
    const brokerage = connected({ account_type: 'investment', account_group: 'investments', import_account_rebalance: false });
    api(brokerage, '900.00', { 'GET /accounts/:uuid/allocation': noAllocation(brokerage) });
    renderPage(brokerage, TRANSACTIONS_TAB);
    // An investment account's band is its holdings', not the bank comparison.
    expect(await screen.findByRole('group', { name: /figures$/ })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /against the bank$/ })).toBeNull();
    expect(await screen.findByText('The broker’s balance includes holdings')).toBeInTheDocument();
    expect(screen.queryByText('Balances don’t match')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Reconciliation compares/ })).toHaveAttribute('href', '/investments/reconciliation');
  });

  // An account that rebalances to the imported balance holds the broker's total, so the two do compare.
  it('still compares an investment account that rebalances to the imported balance', async () => {
    const brokerage = connected({ account_type: 'investment', account_group: 'investments', import_account_rebalance: true });
    api(brokerage, '900.00', { 'GET /accounts/:uuid/allocation': noAllocation(brokerage) });
    renderPage(brokerage, TRANSACTIONS_TAB);
    expect(await screen.findByText('Balances don’t match')).toBeInTheDocument();
  });

  // Two cards of one bank read alike: the number's last four tell them apart, never the whole of it.
  it("says the last four of the account's number under its name and in its facts", async () => {
    const card = connected({ account_number: '4111 1111 1111 1009' });
    api(card);
    renderPage(card);
    expect(await screen.findByText(/Checking Account · ••1009 · connected via SimpleFin/)).toBeInTheDocument();
    const facts = within(screen.getByRole('region', { name: 'Account' }));
    expect(facts.getByText('••1009')).toBeInTheDocument();
    expect(screen.queryByText(/4111/)).not.toBeInTheDocument();
  });

  it('words a debt the way it reads: the bank shows more owed, or less', async () => {
    const loan = connected({ type: 'Liability', account_type: 'loan', account_group: 'loans', import_balance: '-1200.00', import_available_balance: null });
    api(loan, '-1000.00');
    renderPage(loan);
    const figures = await band();
    expect(await figures.findByText('The bank shows more owed')).toBeInTheDocument();
    expect(figures.getByText('$200.00')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent(/Nuggets shows \$200\.00 less owed than the bank/);
  });

  // A debt's balance is below zero, so charted as it is, paying it down climbed toward zero.
  it("charts a debt as what's owed, in a colour of its own, and words it so", async () => {
    const card = connected({ type: 'Liability', account_type: 'credit_card', account_group: 'credit cards', import_balance: '-141.65', import_available_balance: null });
    api(card, '-141.65', {
      'GET /accounts/:uuid/balance-history': {
        account_id: card.id,
        balance_history: [
          { account_id: card.id, balance_date: '2026-12-02', balance: -141.65 },
          { account_id: card.id, balance_date: '2026-11-30', balance: 0 },
          { account_id: card.id, balance_date: '2026-10-31', balance: 20 },
          { account_id: card.id, balance_date: '2026-09-30', balance: -9167.69 },
        ],
      },
    });
    renderPage(card);
    expect(await screen.findByText('Owed, last 12 months')).toBeInTheDocument();
    expect(screen.getByText('Owed in Nuggets at month end')).toBeInTheDocument();
    expect(screen.getByText('$141.65 owed today, from $9,167.69 owed at the end of September 2026.')).toBeInTheDocument();
    await waitFor(() => expect(line.props).not.toBeNull());
    const props = line.props as ChartProps & { tooltip: (arg: unknown) => React.ReactElement };
    // Oldest first, above zero while owed: paid down, the line comes down. A credit is below zero,
    // and nothing owed is 0, never -0.
    expect(props.data[0]?.data).toEqual([
      { x: '2026-09-30', y: 9167.69 },
      { x: '2026-10-31', y: -20 },
      { x: '2026-11-30', y: 0 },
      { x: '2026-12-02', y: 141.65 },
    ]);
    expect(Object.is(props.data[0]?.data[2]?.y, 0)).toBe(true);
    // Not the accent every other account draws in, line and wash (jsdom has no theme: the
    // variables' names).
    expect(props.colors).toEqual(['var(--plum-9)']);
    expect(washColors(props)).toEqual(['var(--plum-9)', 'var(--plum-9)']);
    // Room under the lowest point: here the credit, below zero.
    expect(props.yScale.min).toBeLessThan(-20);
    // The data table says it in the same words.
    await userEvent.click(screen.getByRole('button', { name: 'Show data' }));
    const table = within(screen.getByRole('table', { name: 'Owed, last 12 months' }));
    expect(table.getByRole('columnheader', { name: 'Owed' })).toBeInTheDocument();
    expect(table.getByRole('cell', { name: '$9,167.69 owed' })).toBeInTheDocument();
    expect(table.getByRole('cell', { name: '$20.00 credit' })).toBeInTheDocument();
    expect(table.getByRole('cell', { name: '$0.00 owed' })).toBeInTheDocument();
    // And the tooltip.
    renderWithProviders(props.tooltip({ point: { data: { x: '2026-10-31', y: -20 } } }));
    expect(screen.getAllByText('$20.00 credit')).toHaveLength(2);
  });

  it("starts a debt that's always owed at zero owed, never below", async () => {
    const card = connected({ type: 'Liability', account_type: 'credit_card', account_group: 'credit cards', import_balance: '-5.00', import_available_balance: null });
    api(card, '-5.00', {
      'GET /accounts/:uuid/balance-history': {
        account_id: card.id,
        balance_history: [
          { account_id: card.id, balance_date: '2026-11-30', balance: -5 },
          { account_id: card.id, balance_date: '2026-10-31', balance: -200 },
        ],
      },
    });
    renderPage(card);
    expect(await screen.findByText('$5.00 owed today, from $200.00 owed at the end of October 2026.')).toBeInTheDocument();
    await waitFor(() => expect(line.props).not.toBeNull());
    expect((line.props as ChartProps).yScale.min).toBe(0);
  });

  it('charts any other account as its balance, in the accent', async () => {
    api(connected());
    renderPage(connected());
    expect(await screen.findByText('Balance, last 12 months')).toBeInTheDocument();
    expect(screen.getByText('$900.00 today, from $640.50 at the end of October 2026.')).toBeInTheDocument();
    await waitFor(() => expect(line.props).not.toBeNull());
    const props = line.props as ChartProps;
    expect(props.data[0]?.data).toEqual([
      { x: '2026-10-31', y: 640.5 },
      { x: '2026-11-14', y: 900 },
    ]);
    expect(props.colors).toEqual(['var(--accent-9)']);
    expect(washColors(props)).toEqual(['var(--accent-9)', 'var(--accent-9)']);
  });

  it('has nothing to compare for an account no bank reports on, and never shows an unavailable balance as zero', async () => {
    const manual = account({ id: 8, name: 'Cash tin', calculated_balance: null, balance_unavailable: true });
    api(manual, null);
    renderPage(manual);
    const figures = await band();
    expect(await figures.findByText('Unavailable')).toBeInTheDocument();
    expect(figures.getByText('Not connected to a bank')).toBeInTheDocument();
    expect(figures.getByText('Nothing to compare with')).toBeInTheDocument();
    expect(figures.queryByText('$0.00')).not.toBeInTheDocument();
    await openMenu();
    expect(await screen.findByRole('menuitem', { name: 'Hide account' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Disconnect from bank' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Sync transactions' })).not.toBeInTheDocument();
  });

  it('has its documents on a tab of their own, whose choices stay in the address beside the register’s', async () => {
    const receipts = { uuid: uuidFor(60, 1), name: 'Receipts', parent_uuid: null, default_key: null, document_count: 0 };
    const server = api(connected(), '900.00', {
      'GET /documents/folders': { folders: [receipts], unfiled: 0, total: 0, upload_folder: { folder_uuid: null, new_folder_name: null } },
      'GET /documents': { documents: [], total: 0, page: 1, limit: 50 },
    });
    renderPage(connected(), `?tab=documents&doc-folder=${receipts.uuid}&search=shop`);
    expect(await screen.findByText('No documents here yet')).toBeInTheDocument();
    // The account's figures stay above the tabs; its register is on the other one.
    expect((await band()).getByText('At the bank')).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((tab) => (tab.querySelector('.rt-BaseTabListTriggerInner') ?? tab).textContent)).toEqual(['Transactions', 'Documents']);
    expect(server.calls('GET /documents')[0]!.query.get('record')).toBe(connected().uuid);
    expect(server.calls('GET /documents')[0]!.query.get('search')).toBeNull();
    const address = new URLSearchParams(screen.getByTestId('search').textContent ?? '');
    expect(Object.fromEntries(address)).toEqual({ tab: 'documents', 'doc-folder': receipts.uuid, search: 'shop' });
    await userEvent.click(screen.getByRole('tab', { name: /Transactions/ }));
    expect(await screen.findByRole('searchbox', { name: 'Search this account' })).toHaveValue('shop');
  });

  it('opens another account from a document’s link on its own page, with none of this one’s filters', async () => {
    const other = connected({ id: 9, uuid: uuidFor(61, 9), name: 'Second account' });
    const statement = {
      uuid: uuidFor(62, 1), name: 'both.pdf', original_filename: 'both.pdf', file_extension: 'pdf', file_size: 10, mime_type: 'application/pdf',
      date_uploaded: '2026-12-01T12:00:00.000Z', notes: null, created_at: '2026-12-01T12:00:00.000Z', folder_uuid: null,
      links: [{ kind: 'account', record_uuid: connected().uuid, label: 'Everyday' }, { kind: 'account', record_uuid: other.uuid, label: other.name }],
    };
    api(connected(), '900.00', {
      'GET /accounts/:uuid': ({ params }: ApiRequest) => (params.uuid === other.uuid ? other : connected()),
      'GET /documents/folders': { folders: [], unfiled: 1, total: 1, upload_folder: { folder_uuid: null, new_folder_name: null } },
      'GET /documents': { documents: [statement], total: 1, page: 1, limit: 50 },
    });
    renderPage(connected(), '?tab=documents&search=shop');
    await userEvent.click(await screen.findByRole('link', { name: 'Account: Second account' }));
    expect(await screen.findByRole('heading', { level: 1, name: /Second account/ })).toBeInTheDocument();
    expect(await screen.findByRole('searchbox', { name: 'Search this account' })).toHaveValue('');
    expect(screen.getByTestId('search')).toBeEmptyDOMElement();
  });

  it("reads the register's filters from the address, sends them to the API and writes changes back", async () => {
    const server = api(connected());
    renderPage(connected(), '?search=shop&reviewStatus=flagged&dateFrom=2026-10-01&page=2');
    expect(await screen.findByRole('searchbox', { name: 'Search this account' })).toHaveValue('shop');
    await waitFor(() => expect(server.calls('GET /accounts/:uuid/transactions').length).toBeGreaterThan(0));
    const first = server.calls('GET /accounts/:uuid/transactions')[0].query;
    expect(Object.fromEntries(first)).toEqual({ page: '2', limit: '50', search: 'shop', review_status: 'flagged', date_from: '2026-10-01' });

    await userEvent.click(screen.getByRole('combobox', { name: 'Type' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Income' }));
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent('transactionType=income'));
    // A new filter starts from the first page.
    expect(screen.getByTestId('search')).not.toHaveTextContent('page=');
    await waitFor(() => {
      const calls = server.calls('GET /accounts/:uuid/transactions');
      const last = calls[calls.length - 1].query;
      expect(last.get('type')).toBe('income');
      expect(last.get('page')).toBe('1');
    });

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^$/));
    expect(screen.getByRole('searchbox', { name: 'Search this account' })).toHaveValue('');
  });

  it('keeps the budget and amount filters behind More filters, open when the address has one', async () => {
    api(connected());
    const { unmount } = renderPage(connected());
    await band();
    expect(screen.queryByRole('combobox', { name: 'Budget period' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'More filters' }));
    expect(screen.getByRole('combobox', { name: 'Budget period' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Budget item' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Minimum amount' })).toBeInTheDocument();
    unmount();

    renderPage(connected(), '?amountMin=12.5');
    expect(await screen.findByRole('textbox', { name: 'Minimum amount' })).toHaveValue('12.50');
  });

  it('hides the header search: the register has its own', async () => {
    api(connected());
    renderPage(connected());
    await band();
    expect(screen.getByTestId('hides-search')).toHaveTextContent('true');
  });

  it('hides the account from its menu, after asking, sending the account as it is with that one flag changed', async () => {
    const server = api(connected());
    renderPage(connected());
    await openMenu();
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Hide account' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('Hide Everyday?')).toBeInTheDocument();
    expect(server.calls('PUT /accounts/:uuid')).toHaveLength(0);
    await userEvent.click(dialog.getByRole('button', { name: 'Hide account' }));
    await waitFor(() => expect(server.calls('PUT /accounts/:uuid')).toHaveLength(1));
    const sent = Object.fromEntries((server.calls('PUT /accounts/:uuid')[0].body as FormData).entries());
    expect(sent).toMatchObject({ name: 'Everyday', account_type: 'checking', hide_account: 'true', is_active: 'true', custom_sort: '3' });
  });

  it('offers to show a hidden account and reopen a closed one, and marks both beside the title', async () => {
    const shut = connected({ hide_account: true, close_account: true });
    const server = api(shut);
    renderPage(shut);
    expect(await screen.findByText('Hidden')).toBeInTheDocument();
    expect(screen.getByText('Closed')).toBeInTheDocument();
    await openMenu();
    expect(await screen.findByRole('menuitem', { name: 'Show account' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Reopen account' }));
    await waitFor(() => expect(server.calls('PUT /accounts/:uuid')).toHaveLength(1));
    const sent = Object.fromEntries((server.calls('PUT /accounts/:uuid')[0].body as FormData).entries());
    expect(sent).toMatchObject({ is_active: 'true', hide_account: 'true' });
  });

  it('disconnects the account from the bank, after asking', async () => {
    const server = api(connected());
    renderPage(connected());
    await openMenu();
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Disconnect from bank' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    await userEvent.click(dialog.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(server.calls('POST /accounts/:uuid/disconnect-bank')).toHaveLength(1));
  });

  it('leads to the edit page from its menu and its side card', async () => {
    api(connected());
    renderPage(connected());
    expect(await screen.findByRole('link', { name: 'Edit account' })).toHaveAttribute('href', `/accounts/edit/${connected().uuid}`);
    expect(screen.getByRole('link', { name: 'Add transaction' })).toHaveAttribute('href', `/accounts/${connected().uuid}/add-transaction`);
    await openMenu();
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit account' }));
    expect(await screen.findByText('The edit page')).toBeInTheDocument();
  });

  it("opens Adjust balance on the bank's balance, so confirming records the exact difference", async () => {
    const server = api(connected({ import_balance_date: '2026-11-13T15:00:00.000Z' }), '900.00', {
      'POST /accounts/:uuid/adjust-balance': { adjusted: true, account_id: 7, adjustment: 100.25, balance: 1000.25 },
    });
    renderPage(connected({ import_balance_date: '2026-11-13T15:00:00.000Z' }));
    await band();
    await userEvent.click(screen.getByRole('button', { name: 'Adjust balance' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Adjust balance' }));
    expect(dialog.getByText('$900.00')).toBeInTheDocument();
    // Filled in, with where the figure is from and as of when; nothing to click.
    expect(dialog.getByRole('textbox', { name: 'New balance' })).toHaveDisplayValue(/^1,?000\.25$/);
    expect(dialog.getByText('+$100.25')).toBeInTheDocument();
    expect(dialog.getByText(/Filled in from the bank’s balance as of Nov 13, 2026/)).toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Use the bank’s balance' })).not.toBeInTheDocument();

    await userEvent.click(dialog.getByRole('button', { name: 'Adjust balance' }));
    await waitFor(() => expect(server.calls('POST /accounts/:uuid/adjust-balance')).toHaveLength(1));
    expect(server.calls('POST /accounts/:uuid/adjust-balance')[0]!.body).toEqual({ targetBalance: 1000.25 });
  });

  it("starts Adjust balance empty for a broker's total, which the account's cash isn't set against", async () => {
    const brokerage = connected({ account_type: 'investment', account_group: 'investments', import_account_rebalance: false });
    api(brokerage, '900.00', { 'GET /accounts/:uuid/allocation': noAllocation(brokerage) });
    renderPage(brokerage, TRANSACTIONS_TAB);
    await screen.findByRole('group', { name: /figures$/ });
    await userEvent.click(screen.getByRole('button', { name: 'Adjust balance' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Adjust balance' }));
    expect(dialog.getByRole('textbox', { name: 'New balance' })).toHaveValue('');
    expect(dialog.queryByText(/Filled in from the bank/)).not.toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Use the bank’s balance' })).not.toBeInTheDocument();
  });

  it("offers the bank's balance again in one click once another figure is typed", async () => {
    api(connected());
    renderPage(connected());
    await band();
    await userEvent.click(screen.getByRole('button', { name: 'Adjust balance' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Adjust balance' }));
    const box = dialog.getByRole('textbox', { name: 'New balance' });
    await userEvent.clear(box);
    await userEvent.type(box, '950');
    expect(dialog.getByText('+$50.00')).toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Use the bank’s balance' }));
    expect(box).toHaveValue('1,000.25');
    expect(dialog.getByText('+$100.25')).toBeInTheDocument();
    expect(dialog.getByText(/Filled in from the bank’s balance/)).toBeInTheDocument();
  });

  it('offers the next step to someone arriving from Add account, until they put it off; never otherwise', async () => {
    api(connected({ import_account_id: null, import_balance_date: null }), '900.00', {
      'GET /documents/folders': { folders: [], unfiled: 0, total: 0, upload_folder: { folder_uuid: null, new_folder_name: null } },
      'GET /documents': { documents: [], total: 0, page: 1, limit: 50 },
    });
    const { unmount } = renderPage(connected());
    await band();
    expect(screen.queryByRole('button', { name: /Offer to connect/ })).not.toBeInTheDocument();
    unmount();

    renderPage(connected(), CREATED);
    await band();
    // A look at its documents puts nothing off.
    await userEvent.click(screen.getByRole('tab', { name: /Documents/ }));
    await screen.findByText('No documents here yet');
    await userEvent.click(screen.getByRole('tab', { name: /Transactions/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Offer to connect Everyday' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Offer to connect/ })).not.toBeInTheDocument());
    // Still the account's page.
    expect(screen.getByRole('heading', { level: 1, name: 'Harbor Bank · Everyday' })).toBeInTheDocument();
  });

  it("says when the account didn't load, and offers to try again", async () => {
    mockApi({ 'GET /accounts/:uuid': { status: 500, body: { error: 'Something went wrong', code: 'INTERNAL_ERROR', requestId: 'req-500' } } });
    renderPage(connected());
    expect(await screen.findByRole('heading', { level: 1, name: "This account didn't load" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });
});

describe('accountUpdateBody', () => {
  const stored = {
    name: 'Card', type: 'Liability', account_type: 'credit_card', account_group: 'credit cards', icon: 'CreditCard',
    close_account: false, hide_transactions: true, hide_account: false, exclude_account_balance: true,
    is_envelope_account: false, require_zero_balance: true, default_pay_from_account_id: 4, custom_sort: null, subtype: 'rewards',
    notes: 'kept', instructions: 'kept', institution_id: 9, account_number: '1234',
  } as unknown as Account;

  it('sends every field the route would otherwise reset, as stored, with the change applied', () => {
    expect(Object.fromEntries(accountUpdateBody(stored, { close_account: true }).entries())).toEqual({
      name: 'Card', type: 'Liability', account_type: 'credit_card', account_group: 'credit cards', icon: 'CreditCard',
      is_active: 'false', hide_transactions: 'true', hide_account: 'false', exclude_account_balance: 'true',
      is_envelope_account: 'false', require_zero_balance: 'true', default_pay_from_account_id: '4', subtype: 'rewards',
    });
  });

  it('sends an empty pay-from account for none, which the route reads as none', () => {
    const body = accountUpdateBody({ ...stored, default_pay_from_account_id: null }, { hide_account: true });
    expect(body.get('default_pay_from_account_id')).toBe('');
    expect(body.get('hide_account')).toBe('true');
  });
});
