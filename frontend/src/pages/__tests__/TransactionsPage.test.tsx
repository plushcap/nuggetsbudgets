import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { useLocation } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { accountsResponse, account, budgetItem, budgetPeriod, generalSetting, transaction, transactionsPage, user as userFixture } from '../../test/fixtures';
import TransactionsPage from '../TransactionsPage';
import { transactionListFor } from '../../utils/transactionListContext';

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
/** A tab's label (Radix draws it twice: once shown, once hidden to hold the tab's width). */
const tabLabel = (tab: HTMLElement) => tab.querySelector('.rt-BaseTabListTriggerInner')?.textContent ?? '';
/** A view's tab, by its label; undefined when there is none. */
const tab = (name: string) => screen.queryAllByRole('tab').find((trigger) => tabLabel(trigger) === name) as HTMLElement;
/** The tab, once it is there. */
const tabOnceShown = (name: string) => waitFor(() => {
  const found = tab(name);
  expect(found).toBeDefined();
  return found;
});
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

  it('a view is a tab, and a preset of the filters: Needs review, Transfers, and All again', async () => {
    const user = userEvent.setup();
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');
    const views = screen.getByRole('tablist', { name: 'Views' });
    expect(within(views).getAllByRole('tab').map(tabLabel)).toEqual(['All', 'Needs review', 'Uncategorized', 'Expenses', 'Transfers']);
    expect(tab('All')).toHaveAttribute('aria-selected', 'true');

    await user.click(tab('Needs review'));
    await waitFor(() => expect(lastListQuery().review_status).toBe('needs review'));
    await waitFor(() => expect(urlParams()).toEqual({ reviewStatus: 'needs review' }));
    expect(tab('Needs review')).toHaveAttribute('aria-selected', 'true');

    await user.click(tab('Transfers'));
    await waitFor(() => expect(lastListQuery()).toMatchObject({ type: 'transfer' }));
    expect(lastListQuery().review_status).toBeUndefined();
    await waitFor(() => expect(urlParams()).toEqual({ transactionType: 'transfer' }));
    expect(tab('Transfers')).toHaveAttribute('aria-selected', 'true');

    await user.click(tab('All'));
    await waitFor(() => expect(lastListQuery().type).toBeUndefined());
    await waitFor(() => expect(urlParams()).toEqual({}));
    // The list stayed the tabs' one panel throughout.
    expect(screen.getByRole('tabpanel')).toContainElement(screen.getByRole('searchbox', { name: 'Search transactions' }));
  });

  it("filters that make none of the views leave every tab unselected", async () => {
    renderAt('/transactions?reviewStatus=flagged');
    await screen.findAllByText('Corner Store');
    for (const tab of within(screen.getByRole('tablist', { name: 'Views' })).getAllByRole('tab')) {
      expect(tab).toHaveAttribute('aria-selected', 'false');
    }
    expect(lastListQuery().review_status).toBe('flagged');
  });

  it.each([
    ['/transactions', 'All'],
    ['/transactions?reviewStatus=needs%20review', 'Needs review'],
    ['/transactions?uncategorized=true', 'Uncategorized'],
    ['/transactions?transactionType=expense', 'Expenses'],
    ['/transactions?transactionType=transfer', 'Transfers'],
    // Search, dates, a period's page and the page number are not a view's: the tab stays.
    ['/transactions?reviewStatus=needs%20review&search=rent&dateFrom=2026-10-01&page=2', 'Needs review'],
    ['/transactions?uncategorized=true&amountMin=10&assignee=mine', 'Uncategorized'],
  ])('the address %s is the %s tab', async (route, name) => {
    renderAt(route);
    await screen.findAllByText('Corner Store');
    const selected = within(screen.getByRole('tablist', { name: 'Views' })).getAllByRole('tab').filter((tab) => tab.getAttribute('aria-selected') === 'true');
    expect(selected.map(tabLabel)).toEqual([name]);
  });

  it.each([
    // Two views' filters at once are neither view.
    '/transactions?reviewStatus=needs%20review&uncategorized=true',
    '/transactions?reviewStatus=needs%20review&transactionType=expense',
    '/transactions?transactionType=income',
    '/transactions?reviewStatus=needs%20review&accountId=1',
  ])('the address %s is no tab', async (route) => {
    renderAt(route);
    await screen.findAllByText('Corner Store');
    for (const tab of within(screen.getByRole('tablist', { name: 'Views' })).getAllByRole('tab')) {
      expect(tab).toHaveAttribute('aria-selected', 'false');
    }
  });

  it('Uncategorized asks for what has no budget item, and says so in the address', async () => {
    const user = userEvent.setup();
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');

    await user.click(tab('Uncategorized'));
    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', uncategorized: 'true' }));
    await waitFor(() => expect(urlParams()).toEqual({ uncategorized: 'true' }));

    // The Budget item filter says the same thing, and choosing "All items" there leaves the view.
    await user.click(screen.getByRole('button', { name: /more filters/i }));
    expect(screen.getByRole('combobox', { name: 'Budget item' })).toHaveTextContent('No budget item (uncategorized)');
    await user.click(screen.getByRole('combobox', { name: 'Budget item' }));
    await user.click(await screen.findByRole('option', { name: 'All items' }));
    await waitFor(() => expect(urlParams()).toEqual({}));
    expect(lastListQuery().uncategorized).toBeUndefined();
    expect(tab('All')).toHaveAttribute('aria-selected', 'true');
  });

  it('"No budget item" chosen among the budget items is the Uncategorized tab', async () => {
    const user = userEvent.setup();
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');
    await user.click(screen.getByRole('button', { name: /more filters/i }));
    await user.click(screen.getByRole('combobox', { name: 'Budget item' }));
    await user.click(await screen.findByRole('option', { name: 'No budget item (uncategorized)' }));

    await waitFor(() => expect(lastListQuery().uncategorized).toBe('true'));
    await waitFor(() => expect(tab('Uncategorized')).toHaveAttribute('aria-selected', 'true'));
  });

  it('a tab keeps every other filter, and starts the list at page 1', async () => {
    const user = userEvent.setup();
    renderAt('/transactions?search=rent&dateFrom=2026-10-01&dateTo=2026-10-31&amountMin=10&assignee=mine&page=2');
    await waitFor(() => expect(lastListQuery().page).toBe('2'));
    const others = { search: 'rent', date_from: '2026-10-01', date_to: '2026-10-31', amount_min: '10', assigned_to: '1' };
    const othersInUrl = { search: 'rent', dateFrom: '2026-10-01', dateTo: '2026-10-31', amountMin: '10', assignee: 'mine' };

    await user.click(tab('Needs review'));
    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', ...others, review_status: 'needs review' }));
    await waitFor(() => expect(urlParams()).toEqual({ ...othersInUrl, reviewStatus: 'needs review' }));

    await user.click(tab('Uncategorized'));
    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', ...others, uncategorized: 'true' }));
    await waitFor(() => expect(urlParams()).toEqual({ ...othersInUrl, uncategorized: 'true' }));

    await user.click(tab('All'));
    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', ...others }));
    await waitFor(() => expect(urlParams()).toEqual(othersInUrl));
  });

  it('Uncategorized takes the place of a budget item chosen, which nothing could match with it', async () => {
    const user = userEvent.setup();
    renderAt('/transactions?budgetItemId=5&search=rent');
    await waitFor(() => expect(lastListQuery().budget_item_id).toBe('5'));

    await user.click(tab('Uncategorized'));
    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', search: 'rent', uncategorized: 'true' }));
    await waitFor(() => expect(urlParams()).toEqual({ search: 'rent', uncategorized: 'true' }));
  });

  it('an address that names both a budget item and uncategorized asks for the item', async () => {
    renderAt('/transactions?budgetItemId=5&uncategorized=true');
    await waitFor(() => expect(lastListQuery().budget_item_id).toBe('5'));
    expect(lastListQuery().uncategorized).toBeUndefined();
    await waitFor(() => expect(urlParams()).toEqual({ budgetItemId: '5' }));
    expect(tab('Uncategorized')).toHaveAttribute('aria-selected', 'false');
  });

  // The search is reported 300ms after the last key: a tab chosen before then used to be
  // undone when the search arrived with the filters as they were when it was typed.
  it('a tab chosen while a search is still being typed keeps both', async () => {
    const user = userEvent.setup();
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');

    await user.type(screen.getByRole('searchbox', { name: 'Search transactions' }), 'coffee');
    await user.click(tab('Needs review'));

    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', search: 'coffee', review_status: 'needs review' }));
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(lastListQuery()).toEqual({ page: '1', limit: '50', search: 'coffee', review_status: 'needs review' });
    expect(urlParams()).toEqual({ search: 'coffee', reviewStatus: 'needs review' });
    expect(screen.getByRole('searchbox', { name: 'Search transactions' })).toHaveValue('coffee');
  });

  it('"Clear" clears the filters and leaves the view', async () => {
    const user = userEvent.setup();
    renderAt('/transactions?reviewStatus=needs%20review&search=rent&dateFrom=2026-10-01');
    await screen.findAllByText('Corner Store');

    await user.click(screen.getByRole('button', { name: 'Clear all filters' }));
    await waitFor(() => expect(urlParams()).toEqual({ reviewStatus: 'needs review' }));
    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', review_status: 'needs review' }));
    // The view alone is nothing to clear.
    expect(screen.queryByRole('button', { name: 'Clear all filters' })).not.toBeInTheDocument();
  });

  it('an account the list is filtered to gets a tab of its own, which stays to come back to', async () => {
    const user = userEvent.setup();
    renderAt('/transactions?search=rent');
    await screen.findAllByText('Corner Store');
    const views = screen.getByRole('tablist', { name: 'Views' });
    expect(tab('Everyday checking')).toBeUndefined();

    await user.click(screen.getByRole('combobox', { name: 'Account' }));
    await user.click(await screen.findByRole('option', { name: 'Everyday checking' }));
    const accountTab = await tabOnceShown('Everyday checking');
    await waitFor(() => expect(accountTab).toHaveAttribute('aria-selected', 'true'));
    const allTabs = within(views).getAllByRole('tab');
    expect(allTabs[allTabs.length - 1]).toBe(accountTab);
    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', search: 'rent', account_id: '1' }));

    // Another view is of every account; the account's tab stays.
    await user.click(tab('Needs review'));
    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', search: 'rent', review_status: 'needs review' }));
    await waitFor(() => expect(urlParams()).toEqual({ search: 'rent', reviewStatus: 'needs review' }));

    await user.click(tab('Everyday checking'));
    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', search: 'rent', account_id: '1' }));
    await waitFor(() => expect(urlParams()).toEqual({ search: 'rent', accountId: '1' }));
  });

  it("the account's tab is there on the next visit of the session, and from an address that names the account", async () => {
    const first = renderAt('/transactions?accountId=1');
    expect(await tabOnceShown('Everyday checking')).toHaveAttribute('aria-selected', 'true');
    first.unmount();

    renderAt('/transactions');
    expect(await tabOnceShown('Everyday checking')).toHaveAttribute('aria-selected', 'false');
    expect(tab('All')).toHaveAttribute('aria-selected', 'true');
    expect(lastListQuery().account_id).toBeUndefined();
  });

  it('an account that is not this ledger’s gets no tab', async () => {
    sessionStorage.setItem('nuggets-transactions-account-view', '999');
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');
    expect(within(screen.getByRole('tablist', { name: 'Views' })).getAllByRole('tab')).toHaveLength(5);
  });

  it('records the list it shows, so a transaction opened from it can step through the same list', async () => {
    const user = userEvent.setup();
    renderAt('/transactions?reviewStatus=needs%20review&search=rent&page=2');
    await screen.findAllByText('Corner Store');
    // The list is recorded under the address its rows carry as returnTo.
    const recorded = () => transactionListFor(`/transactions${screen.getByTestId('where').textContent ?? ''}`);
    await waitFor(() => expect(recorded()).toEqual({ review_status: 'needs review', search: 'rent' }));
    expect(urlParams()).toMatchObject({ page: '2' });

    await user.click(tab('Uncategorized'));
    await waitFor(() => expect(urlParams()).toEqual({ search: 'rent', uncategorized: 'true' }));
    await waitFor(() => expect(recorded()).toEqual({ search: 'rent', uncategorized: 'true' }));
    // The list it showed before is no list any more: a transaction page opened from it shows no arrows.
    expect(transactionListFor('/transactions?page=2&reviewStatus=needs+review&search=rent')).toBeNull();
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
    for (const name of ['Mark reviewed', 'Edit selected transactions', 'Assign', 'Tag']) {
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

  it('edits the budget period and budget item of the selected rows together', async () => {
    const user = userEvent.setup();
    const october = budgetPeriod(2026, 10, { name: 'October 2026', closed_at: '2026-11-02T12:00:00.000Z' });
    const november = budgetPeriod(2026, 11, { name: 'November 2026' });
    api = mockApi({
      ...routes(),
      'GET /budgets/periods': [october, november],
      'GET /budgets/items': [budgetItem({ id: 4, name: 'Groceries' })],
      'PUT /transactions/bulk': ({ body }: ApiRequest) => {
        const uuids = (body as { transactionUuids: string[] }).transactionUuids;
        return { updated: uuids.length, transactions: uuids.map((uuid, index) => ({ id: index + 1, uuid, status: 'cleared', review_status: 'needs review' })) };
      },
    });
    renderAt('/transactions');
    await screen.findAllByText('Corner Store');

    await user.click(screen.getByRole('checkbox', { name: 'Select all transactions' }));
    const bar = await screen.findByRole('group', { name: 'Selected transactions' });
    await user.click(within(bar).getByRole('button', { name: 'Edit selected transactions' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit transactions' });

    // The closed period isn't offered.
    await user.click(within(dialog).getByRole('combobox', { name: 'Budget period' }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Keep as is', 'No budget period', 'November 2026']);
    await user.click(screen.getByRole('option', { name: 'November 2026' }));
    await user.click(within(dialog).getByRole('button', { name: /^Budget item/ }));
    await user.click(await screen.findByRole('option', { name: /Groceries/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(api.calls('PUT /transactions/bulk')).toHaveLength(1));
    expect(api.calls('PUT /transactions/bulk')[0].body).toEqual({
      transactionUuids: [first.uuid, second.uuid],
      updates: { budget_period_id: november.id, budget_item_id: 4 },
    });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Selected transactions' })).not.toBeInTheDocument());
  });

  it("the payee is a link to the transaction's page, coming back to this list", async () => {
    renderAt('/transactions?page=2');
    const [link] = await screen.findAllByRole('link', { name: 'Corner Store' });
    expect(link).toHaveAttribute('href', `/transactions/${first.uuid}?returnTo=${encodeURIComponent('/transactions?page=2')}`);
  });
});

