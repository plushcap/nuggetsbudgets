import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { useLocation } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { accountsResponse, account, budgetPeriod, generalSetting, transaction, transactionsPage, user as userFixture } from '../../test/fixtures';
import TransactionsPage from '../TransactionsPage';

// The page reads who is signed in (the "Me" of its assignee filter).
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 1 } }) }));

/**
 * Transactions against the API: the filters in the page URL are the
 * filters the list request sends, a filter chosen on the page goes into both, and
 * the page shown is the page asked for.
 */

// jsdom lacks the pointer-capture APIs Radix Select calls.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
});

const checking = account({ id: 1, name: 'Everyday checking', calculated_balance: '1234.56' });
const rows = [
  transaction({ id: 1, description: 'Corner Store', amount: '-12.34', account_id: 1, account_name: 'Everyday checking' }),
  transaction({ id: 2, description: 'Paycheck deposit', amount: '2500.00', type: 'income', account_id: 1, account_name: 'Everyday checking' }),
];

let api: ReturnType<typeof mockApi>;

const routes = () => ({
  'GET /budgets/periods': [],
  'GET /budgets/items': [],
  'GET /tags': [],
  'GET /tenants/current/users': [userFixture({ id: 1, first_name: 'Ada' })],
  'GET /accounts': accountsResponse([checking]),
  'GET /settings/general': [generalSetting()],
  'GET /annotations/threads': { threads: [] },
  // 125 matches: three pages of 50, the default size.
  'GET /transactions/paginated': ({ query }: ApiRequest) =>
    transactionsPage(rows, { page: Number(query.get('page')), limit: Number(query.get('limit')), total: 125 }),
});

const Where = () => {
  const { search } = useLocation();
  return <output data-testid="where">{search}</output>;
};

const renderAt = (route: string) =>
  renderWithProviders(<Theme><TransactionsPage /><Where /></Theme>, { route });

/** The query of the newest list request, as an object. */
const lastListQuery = () => {
  const calls = api.calls('GET /transactions/paginated');
  return Object.fromEntries(calls[calls.length - 1].query);
};
const urlParams = () => Object.fromEntries(new URLSearchParams(screen.getByTestId('where').textContent ?? ''));

beforeEach(() => {
  // The header's period is kept for the session.
  sessionStorage.clear();
  api = mockApi(routes());
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem('transaction-page-size');
});

describe('TransactionsPage', () => {
  it('lists what the API answers, an expense in parentheses', async () => {
    renderAt('/transactions');
    expect((await screen.findAllByText('Corner Store')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Paycheck deposit').length).toBeGreaterThan(0);
    expect(screen.getAllByText('($12.34)').length).toBeGreaterThan(0);
    // Income comes in green, with its plus.
    expect(screen.getAllByText('+$2,500.00').length).toBeGreaterThan(0);
    expect(api.unhandled).toEqual([]);
  });

  it("sends the URL's filters and page to the API under the API's names", async () => {
    renderAt('/transactions?search=rent&reviewStatus=flagged&transactionType=expense&dateFrom=2026-10-01&dateTo=2026-10-31&amountMin=10&page=2');

    await waitFor(() => expect(api.calls('GET /transactions/paginated').length).toBeGreaterThan(0));
    expect(lastListQuery()).toEqual({
      page: '2',
      limit: '50',
      search: 'rent',
      review_status: 'flagged',
      type: 'expense',
      date_from: '2026-10-01',
      date_to: '2026-10-31',
      amount_min: '10',
    });
    // The URL keeps them (it isn't reset to page 1 or stripped on load).
    await waitFor(() => expect(urlParams()).toMatchObject({ search: 'rent', reviewStatus: 'flagged', page: '2' }));
  });

  it('a search typed on the page goes into the request and the URL, from page 1', async () => {
    const user = userEvent.setup();
    renderAt('/transactions?page=3');
    await waitFor(() => expect(lastListQuery().page).toBe('3'));

    await user.type(screen.getByRole('searchbox', { name: 'Search transactions' }), 'coffee');

    await waitFor(() => expect(lastListQuery()).toMatchObject({ search: 'coffee', page: '1' }));
    await waitFor(() => expect(urlParams()).toEqual({ search: 'coffee' }));
  });

  it('a review status chosen under More filters filters the request by it', async () => {
    const user = userEvent.setup();
    renderAt('/transactions');
    await waitFor(() => expect(api.calls('GET /transactions/paginated').length).toBeGreaterThan(0));
    expect(lastListQuery().review_status).toBeUndefined();

    await user.click(screen.getByRole('button', { name: /more filters/i }));
    await user.click(screen.getByRole('combobox', { name: 'Review status' }));
    await user.click(await screen.findByRole('option', { name: 'Reviewed' }));

    await waitFor(() => expect(lastListQuery().review_status).toBe('reviewed'));
    await waitFor(() => expect(urlParams()).toEqual({ reviewStatus: 'reviewed' }));
  });

  it('a view is a preset of the filters: Needs review, Transfers, and All again', async () => {
    const user = userEvent.setup();
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');
    const views = screen.getByRole('group', { name: 'View' });
    expect(within(views).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(within(views).getByRole('button', { name: 'Needs review' }));
    await waitFor(() => expect(lastListQuery().review_status).toBe('needs review'));
    await waitFor(() => expect(urlParams()).toEqual({ reviewStatus: 'needs review' }));

    await user.click(within(views).getByRole('button', { name: 'Transfers' }));
    await waitFor(() => expect(lastListQuery()).toMatchObject({ type: 'transfer' }));
    expect(lastListQuery().review_status).toBeUndefined();
    await waitFor(() => expect(urlParams()).toEqual({ transactionType: 'transfer' }));
    expect(within(views).getByRole('button', { name: 'Transfers' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(within(views).getByRole('button', { name: 'All' }));
    await waitFor(() => expect(lastListQuery().type).toBeUndefined());
    await waitFor(() => expect(urlParams()).toEqual({}));
  });

  it("filters that make none of the views leave every view unpressed", async () => {
    renderAt('/transactions?reviewStatus=flagged');
    await screen.findAllByText('Corner Store');
    for (const view of within(screen.getByRole('group', { name: 'View' })).getAllByRole('button')) {
      expect(view).toHaveAttribute('aria-pressed', 'false');
    }
  });

  it('an account chosen on the page filters the request by it', async () => {
    const user = userEvent.setup();
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');

    await user.click(screen.getByRole('combobox', { name: 'Account' }));
    await user.click(await screen.findByRole('option', { name: 'Everyday checking' }));

    await waitFor(() => expect(lastListQuery().account_id).toBe('1'));
    await waitFor(() => expect(urlParams()).toEqual({ accountId: '1' }));
  });

  // The size is this browser's choice for every transaction table, so the address doesn't name it.
  it('the rows per page chosen is the limit asked for, and the URL names only the page it moved to', async () => {
    const user = userEvent.setup();
    renderAt('/transactions?page=2');
    await screen.findAllByText('Corner Store');
    expect(lastListQuery()).toMatchObject({ page: '2', limit: '50' });

    // Page 2 of 50 starts at row 51, which is on page 3 of 25.
    await user.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    await user.click(await screen.findByRole('option', { name: '25' }));

    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: '3', limit: '25' }));
    await waitFor(() => expect(urlParams()).toEqual({ page: '3' }));
  });

  it('asks for the next page, and the URL says which page is shown', async () => {
    const user = userEvent.setup();
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');

    await user.click(screen.getByRole('button', { name: 'Next page' }));

    await waitFor(() => expect(lastListQuery().page).toBe('2'));
    await waitFor(() => expect(urlParams()).toEqual({ page: '2' }));
  });

  it('asks for pages of the size chosen in the footer, keeps the first row shown in view, and remembers it', async () => {
    const user = userEvent.setup();
    const { unmount } = renderAt('/transactions?page=3');
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: '3', limit: '50' }));
    const picker = await screen.findByRole('combobox', { name: 'Rows per page' });
    expect(picker).toHaveTextContent('50');

    // Page 3 of 50 starts at row 101, which is on page 2 of 100.
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: '100' }));
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: '2', limit: '100' }));
    await waitFor(() => expect(urlParams()).toEqual({ page: '2' }));
    expect(screen.getByText('Showing 101 to 125 of 125 transactions')).toBeInTheDocument();
    expect(localStorage.getItem('transaction-page-size')).toBe('100');

    // The next visit starts at the size chosen.
    unmount();
    renderAt('/transactions');
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: '1', limit: '100' }));
    expect(await screen.findByRole('combobox', { name: 'Rows per page' })).toHaveTextContent('100');
  });

  it('asks for the default 50 when the stored size is not one it offers', async () => {
    localStorage.setItem('transaction-page-size', '1000');
    renderAt('/transactions');
    await waitFor(() => expect(lastListQuery()).toMatchObject({ limit: '50' }));
  });

  // A page past the end (after deletes, or a link to a page that no longer
  // exists) showed "No transactions found" with no pagination to get back.
  it('goes back to the last page when the one in the URL is past the end', async () => {
    api = mockApi({
      ...routes(),
      // 80 matches: two pages of 50.
      'GET /transactions/paginated': ({ query }: ApiRequest) =>
        transactionsPage(Number(query.get('page')) <= 2 ? rows : [], { page: Number(query.get('page')), limit: Number(query.get('limit')), total: 80 }),
    });
    renderAt('/transactions?page=3');
    await waitFor(() => expect(lastListQuery().page).toBe('2'));
    await waitFor(() => expect(urlParams()).toEqual({ page: '2' }));
    expect((await screen.findAllByText('Corner Store')).length).toBeGreaterThan(0);
  });

  // A cached answer for a page (from before the list grew) brought the page
  // back while its refetch was still on the way.
  it('stays on a page that exists again, while its cached answer is refreshed', async () => {
    let total = 80; // two pages of 50
    api = mockApi({
      ...routes(),
      'GET /transactions/paginated': async ({ query }: ApiRequest) => {
        const page = Number(query.get('page'));
        const limit = Number(query.get('limit'));
        await new Promise((resolve) => setTimeout(resolve, 50));
        return transactionsPage(page <= Math.ceil(total / limit) ? rows : [], { page, limit, total });
      },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, gcTime: 300_000, refetchOnWindowFocus: false } } });
    renderWithProviders(<Theme><TransactionsPage /><Where /></Theme>, { route: '/transactions?page=3', client });
    await waitFor(() => expect(urlParams()).toEqual({ page: '2' }));
    // The list grows back to three pages; a write invalidates the lists.
    total = 140;
    await act(() => client.invalidateQueries({ queryKey: ['transactions'] }));
    await userEvent.click(await screen.findByRole('button', { name: 'Page 3' }));
    await waitFor(() => expect(lastListQuery().page).toBe('3'));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(urlParams()).toEqual({ page: '3' });
  });
});

describe('TransactionsPage states', () => {
  it('says the list could not be loaded, keeps its filters, and asks again', async () => {
    const user = userEvent.setup();
    let fail = true;
    api = mockApi({
      ...routes(),
      'GET /transactions/paginated': () =>
        fail ? { status: 500, body: { error: 'Internal server error', code: 'INTERNAL_ERROR', requestId: 'req-500' } } : transactionsPage(rows, { page: 1, limit: 25, total: 2 }),
    });
    renderAt('/transactions');
    expect(await screen.findByText('The transactions couldn’t be loaded')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search transactions' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Transactions' })).toBeInTheDocument();

    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect((await screen.findAllByText('Corner Store')).length).toBeGreaterThan(0);
  });

  it('says nothing matches the filters, and clears them', async () => {
    const user = userEvent.setup();
    api = mockApi({
      ...routes(),
      'GET /transactions/paginated': ({ query }: ApiRequest) =>
        transactionsPage(query.get('search') ? [] : rows, { page: 1, limit: 25, total: query.get('search') ? 0 : 2 }),
    });
    renderAt('/transactions?search=nothing');
    expect(await screen.findByText('No transactions match these filters')).toBeInTheDocument();
    expect(screen.getByText('Ledger · 0 matching')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect((await screen.findAllByText('Corner Store')).length).toBeGreaterThan(0);
    await waitFor(() => expect(urlParams()).toEqual({}));
    expect(screen.getByText('Ledger · 2 transactions')).toBeInTheDocument();
  });
});

describe('TransactionsPage and the header period', () => {
  const october = budgetPeriod(2026, 10, { name: 'October 2026' });
  const november = budgetPeriod(2026, 11, { name: 'November 2026' });
  const withPeriods = () => ({ ...routes(), 'GET /budgets/periods': [october, november] });

  it('lists every period until one is chosen, and leaves the header its own', async () => {
    api = mockApi(withPeriods());
    renderAt('/transactions?period=2026-11');
    await screen.findAllByText('Corner Store');
    expect(lastListQuery().budget_period_id).toBeUndefined();
    expect(screen.getByRole('combobox', { name: 'Period' })).toHaveTextContent('All periods');
    expect(urlParams()).toEqual({ period: '2026-11' });
  });

  it('a period chosen in the filters filters by it and becomes the header period', async () => {
    const user = userEvent.setup();
    api = mockApi(withPeriods());
    renderAt('/transactions?period=2026-11');
    await screen.findAllByText('Corner Store');

    await user.click(screen.getByRole('combobox', { name: 'Period' }));
    await user.click(await screen.findByRole('option', { name: 'October 2026' }));

    await waitFor(() => expect(lastListQuery().budget_period_id).toBe(String(october.id)));
    await waitFor(() => expect(urlParams()).toEqual({ budgetPeriodId: String(october.id), period: '2026-10' }));

    // "All periods" filters by none again; the header keeps the period it has.
    await user.click(screen.getByRole('combobox', { name: 'Period' }));
    await user.click(await screen.findByRole('option', { name: 'All periods' }));
    await waitFor(() => expect(lastListQuery().budget_period_id).toBeUndefined());
    await waitFor(() => expect(urlParams()).toEqual({ period: '2026-10' }));
  });

  it("a link's budgetPeriodId filters by that period and moves the header to it", async () => {
    api = mockApi(withPeriods());
    renderAt(`/transactions?budgetPeriodId=${october.id}&period=2026-11`);
    await waitFor(() => expect(lastListQuery().budget_period_id).toBe(String(october.id)));
    await waitFor(() => expect(urlParams()).toEqual({ budgetPeriodId: String(october.id), period: '2026-10' }));
    expect(screen.getByRole('combobox', { name: 'Period' })).toHaveTextContent('October 2026');
  });
});

describe('TransactionsPage row and bulk actions', () => {
  const [first, second] = rows;

  it('the review circle marks a transaction reviewed in one click', async () => {
    const user = userEvent.setup();
    api = mockApi({ ...routes(), 'PUT /transactions/:uuid': () => ({ status: 500, body: { error: 'Not in this test', code: 'INTERNAL', requestId: 'r' } }) });
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');

    const [circle] = screen.getAllByRole('button', { name: /^Needs review\. Mark reviewed: Corner Store/ });
    await user.click(circle);

    await waitFor(() => expect(api.calls('PUT /transactions/:uuid')).toHaveLength(1));
    const [call] = api.calls('PUT /transactions/:uuid');
    expect(call.params.uuid).toBe(first.uuid);
    expect(call.body).toEqual({ review_status: 'reviewed' });
  });

  it('shows the bulk actions once rows are selected, and marks them reviewed together', async () => {
    const user = userEvent.setup();
    api = mockApi({
      ...routes(),
      'PUT /transactions/bulk': ({ body }: ApiRequest) => {
        const uuids = (body as { transactionUuids: string[] }).transactionUuids;
        return { updated: uuids.length, transactions: uuids.map((uuid, index) => ({ id: index + 1, uuid, status: 'cleared', review_status: 'reviewed' })) };
      },
    });
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');
    expect(screen.queryByRole('group', { name: 'Selected transactions' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Select all transactions' }));
    const bar = await screen.findByRole('group', { name: 'Selected transactions' });
    expect(bar).toHaveTextContent('2 selected');
    for (const name of ['Mark reviewed', 'Set budget item', 'Assign', 'Tag']) {
      expect(within(bar).getByRole('button', { name })).toBeInTheDocument();
    }

    await user.click(within(bar).getByRole('button', { name: 'Mark reviewed' }));

    await waitFor(() => expect(api.calls('PUT /transactions/bulk')).toHaveLength(1));
    expect(api.calls('PUT /transactions/bulk')[0].body).toEqual({
      transactionUuids: [first.uuid, second.uuid],
      updates: { review_status: 'reviewed' },
    });
    // Done, the selection is cleared and the bar goes.
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Selected transactions' })).not.toBeInTheDocument());
  });

  it('assigns the selected rows to a member', async () => {
    const user = userEvent.setup();
    api = mockApi({
      ...routes(),
      'PUT /transactions/bulk': () => ({ updated: 1, transactions: [{ id: 1, uuid: first.uuid, status: 'cleared', review_status: 'needs review' }] }),
    });
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');

    await user.click(screen.getAllByRole('checkbox', { name: /^Select Corner Store/ })[0]);
    const bar = await screen.findByRole('group', { name: 'Selected transactions' });
    expect(bar).toHaveTextContent('1 selected');
    await user.click(within(bar).getByRole('button', { name: 'Assign' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Ada Example' }));

    await waitFor(() => expect(api.calls('PUT /transactions/bulk')).toHaveLength(1));
    expect(api.calls('PUT /transactions/bulk')[0].body).toEqual({ transactionUuids: [first.uuid], updates: { assigned_to: 1 } });
  });

  it("the payee is a link to the transaction's page, coming back to this list", async () => {
    renderAt('/transactions?page=2');
    const [link] = await screen.findAllByRole('link', { name: 'Corner Store' });
    expect(link).toHaveAttribute('href', `/transactions/${first.uuid}?returnTo=${encodeURIComponent('/transactions?page=2')}`);
  });
});

