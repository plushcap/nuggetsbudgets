import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { BrowserRouter, Link, useLocation, useSearchParams } from 'react-router-dom';
import { makeTestQueryClient, renderWithProviders } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { accountsResponse, budgetItem, budgetPeriod, budgetPeriodItem, envelopeBalanceFrom } from '../../test/fixtures';
import BudgetPage from '../BudgetPage';

/**
 * The Budget page's search, filters and views: what the list shows, what its group headers and
 * count say, what the address keeps, and the rows a change took out of the filters.
 */

vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});
vi.mock('../../utils/focusOnMount', () => ({ focusOnMount: () => {} }));

const october = budgetPeriod(2026, 10);
const november = budgetPeriod(2026, 11);

const ITEMS = () => [
  budgetPeriodItem(november, { id: 1, budget_item_name: 'Paycheck', expense_type: 'Income', calculated_budget: '3000.00', calculated_actual: '3000.00', calculated_remaining: '0.00' }),
  budgetPeriodItem(november, { id: 2, budget_item_name: 'Groceries', subtype: 'Flexible', calculated_budget: '600.00', calculated_actual: '-480.00', calculated_remaining: '120.00' }),
  budgetPeriodItem(november, { id: 3, budget_item_name: 'Dining out', subtype: 'Flexible', priority: 'Optional', calculated_budget: '100.00', calculated_actual: '-145.00', calculated_remaining: '-45.00' }),
  budgetPeriodItem(november, { id: 4, budget_item_name: 'Phone', isbill: true, calculated_budget: '80.00', calculated_remaining: '80.00' }),
  budgetPeriodItem(november, { id: 5, budget_item_name: 'Internet', isbill: true, calculated_budget: '70.00', calculated_actual: '-70.00', calculated_remaining: '0.00' }),
  budgetPeriodItem(november, { id: 6, budget_item_name: 'Vacation', type: 'Envelope', subtype: 'Flexible', priority: 'Optional', category_name: 'Travel', calculated_budget: '200.00', calculated_remaining: '1850.00' }),
  budgetPeriodItem(november, { id: 7, budget_item_name: 'Gifts', type: 'Envelope', subtype: 'Flexible', calculated_budget: '50.00', calculated_actual: '-70.00', calculated_remaining: '-20.00' }),
  budgetPeriodItem(november, { id: 8, budget_item_name: 'Doctor', type: 'Envelope', subtype: 'Fixed' }),
];

let periodItems = ITEMS();

/**
 * The address the page is at, for the tests to read; a step to October as the period stepper
 * makes it (the address rewritten in place); and a link to the page, as the sidebar's.
 */
const AddressProbe: React.FC = () => {
  const [, setSearchParams] = useSearchParams();
  const stepToOctober = () =>
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set('period', '2026-10');
      return next;
    }, { replace: true });
  return (
    <>
      <output data-testid="address">{useLocation().search}</output>
      <button type="button" onClick={stepToOctober}>Step to October</button>
      {/* As the sidebar's: no query (a link to the address the page is at would replace it). */}
      <Link to="/budgets">Budgets link</Link>
    </>
  );
};
const address = () => new URLSearchParams(screen.getByTestId('address').textContent ?? '');

let ledgerItems = () => ITEMS().map((one) => budgetItem({ id: one.budget_item_id, name: one.budget_item_name }));

const mockBudgetApi = () =>
  mockApi({
    'GET /budgets/periods': [october, november],
    'GET /budgets/items': () => ledgerItems(),
    'GET /settings/general': [],
    'GET /accounts': accountsResponse([]),
    'GET /budgets/periods/:uuid/envelope-balance': envelopeBalanceFrom(accountsResponse([])),
    'GET /budgets/periods/:uuid/items': () => ({ success: true, data: periodItems }),
  });

const renderPage = (query = '') => {
  mockBudgetApi();
  return renderWithProviders(
    <Theme>
      <BudgetPage />
      <AddressProbe />
    </Theme>,
    { route: `/budgets?period=2026-11${query}` },
  );
};

/** The items the wide list shows, by name, in order. (jsdom renders the phone's list too.) */
const listed = () =>
  [...document.querySelectorAll('[data-budget-row]')]
    .filter((row) => row.closest('.hidden'))
    .map((row) => row.querySelector('a')?.textContent);
const count = () => document.querySelector('[data-budget-filter-count]')?.textContent;
const view = (name: string) => within(screen.getByRole('group', { name: 'Views' })).getByRole('button', { name });

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  periodItems = ITEMS();
  ledgerItems = () => ITEMS().map((one) => budgetItem({ id: one.budget_item_id, name: one.budget_item_name }));
});

describe('BudgetPage: search and filters', () => {
  it('finds an item by its name or its category, and keeps the whole period in the side panel', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findAllByRole('link', { name: 'Vacation' })).not.toHaveLength(0);
    expect(count()).toBe('8 items');
    expect(view('All')).toHaveAttribute('aria-pressed', 'true');

    await user.type(screen.getByRole('searchbox', { name: 'Search items and categories' }), 'travel');
    expect(listed()).toEqual(['Vacation']);
    expect(count()).toBe('Showing 1 of 8 items · 1 with $1,850.00 left');
    // Its group says it shows one of its two items, and the other groups are gone.
    const group = document.querySelector('.hidden [data-budget-group="Expense-Envelope-Flexible"]') as HTMLElement;
    expect(within(group).getByText('1 of 2')).toBeInTheDocument();
    expect(document.querySelector('.hidden [data-budget-group="Income"]')).toBeNull();
    // The plan's balance is the period's: income less every expense's budget.
    expect(document.querySelector('[data-figure="plan-balance"]')).toHaveTextContent('$1,900.00');
    // The address follows once typing stops.
    await waitFor(() => expect(address().get('q')).toBe('travel'));
    expect(address().get('period')).toBe('2026-11');
  });

  it('opens on the filters its address names, and a view is a preset of Status that leaves Kind as it is', async () => {
    const user = userEvent.setup();
    renderPage('&status=over');
    expect(await screen.findAllByRole('link', { name: 'Dining out' })).not.toHaveLength(0);
    expect(listed()).toEqual(['Dining out', 'Gifts']);
    expect(view('Over budget')).toHaveAttribute('aria-pressed', 'true');
    expect(count()).toBe('Showing 2 of 8 items · 2 over by $65.00');

    await user.click(view('Move money'));
    expect(listed()).toEqual(['Dining out', 'Groceries', 'Phone', 'Gifts', 'Vacation']);
    expect(address().get('status')).toBe('over,money-left');
    expect(screen.getByRole('button', { name: 'Status: Over budget +1' })).toBeInTheDocument();

    // Without the envelopes: Kind Monthly. The view stays.
    await user.click(screen.getByRole('button', { name: 'Kind: All kinds' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Monthly' }));
    await user.keyboard('{Escape}');
    expect(listed()).toEqual(['Dining out', 'Groceries', 'Phone']);
    expect(view('Move money')).toHaveAttribute('aria-pressed', 'true');
    expect(count()).toBe('Showing 3 of 8 items · 1 over by $45.00 · 2 with $200.00 left');

    // Clear takes the filters, not the view.
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(listed()).toEqual(['Dining out', 'Groceries', 'Phone', 'Gifts', 'Vacation']);
    expect(address().has('kind')).toBe(false);
    expect(address().get('status')).toBe('over,money-left');

    // A mix no view has presses none.
    await user.click(screen.getByRole('button', { name: 'Status: Over budget +1' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Spent or paid' }));
    await user.keyboard('{Escape}');
    for (const name of ['All', 'Over budget', 'Money left', 'Move money', 'Bills to pay', 'Not budgeted']) {
      expect(view(name)).toHaveAttribute('aria-pressed', 'false');
    }
  });

  it('lists the bills still to pay, and what has nothing planned', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByRole('link', { name: 'Phone' });
    await user.click(view('Bills to pay'));
    expect(listed()).toEqual(['Phone']);
    expect(screen.getByRole('combobox', { name: 'Bills' })).toHaveTextContent('Bills only');
    await user.click(view('Not budgeted'));
    expect(listed()).toEqual(['Doctor']);
  });

  it('shows a match in a group folded before, and leaves the fold for the whole list', async () => {
    sessionStorage.setItem('budget-collapsed-subtypes', JSON.stringify({ 'Expense-Envelope-Flexible': true }));
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByRole('link', { name: 'Groceries' });
    expect(listed()).not.toContain('Vacation');

    await user.type(screen.getByRole('searchbox', { name: 'Search items and categories' }), 'vac');
    expect(listed()).toEqual(['Vacation']);

    await user.clear(screen.getByRole('searchbox', { name: 'Search items and categories' }));
    expect(listed()).not.toContain('Vacation');
  });

  it('says when nothing matches, and Show all items brings every item back', async () => {
    const user = userEvent.setup();
    renderPage('&q=zzz&kind=income');
    expect(await screen.findByText('No budget items match these filters')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search items and categories' })).toHaveValue('zzz');

    await user.click(screen.getByRole('button', { name: 'Show all items' }));
    expect(listed()).toHaveLength(8);
    expect(screen.getByRole('searchbox', { name: 'Search items and categories' })).toHaveValue('');
    expect(address().has('q')).toBe(false);
    expect(address().has('kind')).toBe(false);
  });

  it('keeps a row a change took out of the filters where it was, marked, until other filters are chosen', async () => {
    const user = userEvent.setup();
    const { client } = renderPage('&status=over');
    await screen.findAllByRole('link', { name: 'Dining out' });

    // Money moved into Dining out: it isn't over any more.
    periodItems = periodItems.map((one) =>
      one.budget_item_name === 'Dining out' ? { ...one, calculated_budget: '150.00', calculated_remaining: '5.00' } : one,
    );
    await client.invalidateQueries();
    await waitFor(() => expect(document.querySelectorAll('[data-no-longer-matches]')).not.toHaveLength(0));
    expect(listed()).toEqual(['Dining out', 'Gifts']);
    const row = [...document.querySelectorAll('.hidden [data-budget-row]')].find((one) => one.textContent?.includes('Dining out')) as HTMLElement;
    expect(within(row).getByText('No longer matches')).toBeInTheDocument();
    expect(count()).toBe('Showing 2 of 8 items · 1 over by $20.00 · 1 with $5.00 left');

    // Other filters start over: it goes.
    await user.click(view('All'));
    await user.click(view('Over budget'));
    expect(listed()).toEqual(['Gifts']);
    expect(document.querySelector('[data-no-longer-matches]')).toBeNull();
  });

  it('sends an edit page back to the filtered list, a search still being typed included', async () => {
    const user = userEvent.setup();
    renderPage('&status=over');
    await screen.findAllByRole('link', { name: 'Dining out' });
    await user.type(screen.getByRole('searchbox', { name: 'Search items and categories' }), 'gift');
    const href = screen.getByRole('link', { name: 'Add budget item' }).getAttribute('href') ?? '';
    const back = new URLSearchParams(decodeURIComponent(href.split('returnTo=')[1] ?? '').split('?')[1]);
    expect(back.get('q')).toBe('gift');
    expect(back.get('status')).toBe('over');
    expect(back.get('period')).toBe('2026-11');
  });
  it('writes a search into the address as it is when typing stops: a step to another month meanwhile stays', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByRole('link', { name: 'Groceries' });
    await user.type(screen.getByRole('searchbox', { name: 'Search items and categories' }), 'gro');
    // Within the search's wait, the period stepper rewrites the address.
    await user.click(screen.getByRole('button', { name: 'Step to October' }));
    await waitFor(() => expect(address().get('q')).toBe('gro'));
    expect(address().get('period')).toBe('2026-10');
    expect(screen.getByRole('searchbox', { name: 'Search items and categories' })).toHaveValue('gro');
  });

  it('takes a link to the page as a fresh address: the search still being typed is dropped', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByRole('link', { name: 'Groceries' });
    await user.type(screen.getByRole('searchbox', { name: 'Search items and categories' }), 'gro');
    await user.click(screen.getByRole('link', { name: 'Budgets link' }));
    expect(screen.getByRole('searchbox', { name: 'Search items and categories' })).toHaveValue('');
    expect(listed()).toHaveLength(8);
    // Past the search's wait, nothing put it back.
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(address().has('q')).toBe(false);
    expect(screen.getByRole('searchbox', { name: 'Search items and categories' })).toHaveValue('');
  });

  it('offers a kind the address chose that no item of the month has, so it can be taken off', async () => {
    const user = userEvent.setup();
    renderPage('&kind=other');
    expect(await screen.findByText('No budget items match these filters')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Kind: Other' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Other' }));
    await user.keyboard('{Escape}');
    expect(listed()).toHaveLength(8);
    expect(address().has('kind')).toBe(false);
  });

  it('opens every group again when the filters change, a group folded under the last ones included', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByRole('link', { name: 'Groceries' });
    const search = screen.getByRole('searchbox', { name: 'Search items and categories' });
    await user.type(search, 'o');
    expect(listed()).toContain('Dining out');
    const wide = () => document.querySelector('.hidden [data-budget-group="Expense-Monthly-Flexible"]') as HTMLElement;
    await user.click(within(wide()).getByRole('button', { name: 'Monthly · Flexible' }));
    expect(listed()).not.toContain('Dining out');
    await user.type(search, 'u');
    expect(listed()).toContain('Dining out');
  });

  it('says nothing matches only while a filter is set: a month with no line the page lists is an empty list', async () => {
    periodItems = [budgetPeriodItem(november, { id: 9, budget_item_name: 'Unsorted line', expense_type: null })];
    renderPage();
    await waitFor(() => expect(count()).toBe('0 items'));
    expect(screen.queryByText('No budget items match these filters')).toBeNull();
  });

  it('counts the ticked items the filters hide, and not an archived one the Archived card hides', async () => {
    ledgerItems = () => [
      ...ITEMS().map((one) => budgetItem({ id: one.budget_item_id, name: one.budget_item_name })),
      budgetItem({ id: 20, name: 'Old gym', status: 'archived' }),
    ];
    const user = userEvent.setup();
    renderPage('&status=over');
    await screen.findAllByRole('link', { name: 'Dining out' });
    await user.click(screen.getByRole('button', { name: 'Select to delete' }));
    await user.click(screen.getAllByRole('checkbox', { name: 'Select Dining out' })[0] as HTMLElement);
    await user.click(screen.getByRole('button', { name: 'Archived (1)' }));
    await user.click(within(screen.getByRole('region', { name: 'Archived budget items' })).getByRole('checkbox', { name: 'Select Old gym' }));
    await user.click(screen.getByRole('button', { name: 'Hide archived' }));
    expect(screen.getByText('2 items selected.')).toBeInTheDocument();

    await user.click(view('Money left'));
    expect(screen.getByText('2 items selected (1 not shown by the filters).')).toBeInTheDocument();
  });

  it('counts an archived item ticked in its row of the month once the filters hide the row, the Archived card hidden', async () => {
    // An archived item has a row where it has activity this month.
    periodItems = [...ITEMS(), budgetPeriodItem(november, { id: 20, budget_item_name: 'Old gym', status: 'archived', calculated_actual: '-10.00', calculated_remaining: '-10.00' })];
    ledgerItems = () => [
      ...ITEMS().map((one) => budgetItem({ id: one.budget_item_id, name: one.budget_item_name })),
      budgetItem({ id: 20, name: 'Old gym', status: 'archived' }),
    ];
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByRole('link', { name: 'Old gym' });
    await user.click(screen.getByRole('button', { name: 'Select to delete' }));
    await user.click(screen.getAllByRole('checkbox', { name: 'Select Old gym' })[0] as HTMLElement);
    await user.type(screen.getByRole('searchbox', { name: 'Search items and categories' }), 'din');
    expect(screen.getByText('1 item selected (1 not shown by the filters).')).toBeInTheDocument();
  });
  it('writes a search into the browser\'s address as it is, a step the router has yet to render included', async () => {
    // The app's router: the browser's own address, which a navigation changes before the router
    // renders it (in a transition). A write in that moment read the address before the step.
    window.history.replaceState(null, '', '/budgets?period=2026-11');
    try {
      mockBudgetApi();
      const user = userEvent.setup();
      render(
        <QueryClientProvider client={makeTestQueryClient()}>
          <BrowserRouter>
            <Theme>
              <BudgetPage />
            </Theme>
          </BrowserRouter>
        </QueryClientProvider>,
      );
      await screen.findAllByRole('link', { name: 'Groceries' });
      await user.type(screen.getByRole('searchbox', { name: 'Search items and categories' }), 'gro');
      // The step, as far as the browser has it: the router hasn't rendered it.
      window.history.replaceState(window.history.state, '', '/budgets?period=2026-10');
      await waitFor(() => expect(new URLSearchParams(window.location.search).get('q')).toBe('gro'));
      expect(new URLSearchParams(window.location.search).get('period')).toBe('2026-10');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });
});
