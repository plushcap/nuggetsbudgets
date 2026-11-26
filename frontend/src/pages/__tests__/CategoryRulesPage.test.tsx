import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { account, accountsResponse, budgetItem, category, created, merchantLite, tag, tagRule, tagRuleTestAnswer, uuidFor } from '../../test/fixtures';
import CategoryRulesPage from '../CategoryRulesPage';
import TagRulesPage from '../TagRulesPage';

/**
 * Settings → Category rules: the tag rules that give a transaction its category, in their order
 * (the first that matches gives it), moved among themselves while the tag rules keep their
 * places; and the tag rule editor with a category in place of the tag, for transactions only.
 */

Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });
vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});

let api: ReturnType<typeof mockApi>;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const COSTCO = uuidFor(33, 1);
const cat = (n: number) => uuidFor(35, n);
const categories = [
  category({ id: 1, name: 'Expense' }),
  category({ id: 2, name: 'Food', parent_uuid: cat(1) }),
  category({ id: 3, name: 'Groceries', parent_uuid: cat(2), level: 3 }),
  category({ id: 4, name: 'Income', designation: 'income' }),
];
const givesCategory = (n: number, name: string, path: string, overrides: Parameters<typeof tagRule>[1] = {}) =>
  tagRule(n, { name, tag: null, category: { uuid: cat(3), name: path.split(' › ').pop() ?? path, path }, ...overrides });
const costco = givesCategory(1, 'Costco', 'Expense › Food › Groceries');
const market = givesCategory(2, 'Farmers market', 'Expense › Food › Groceries', { mode: 'one_way', tagged: { transactions: 1, budget_items: 0 } });
const fuel = tagRule(3, { name: 'Fuel tag' });

const Address = () => <p data-testid="address">{useLocation().pathname + useLocation().search}</p>;
const show = (route: string, routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    // Each list as the server filters it by what its rules give; every rule without a filter.
    'GET /tag-rules': (req: ApiRequest) => {
      const gives = req.query.get('gives');
      const all = [costco, fuel, market];
      return { rules: gives === 'category' ? [costco, market] : gives === 'tag' ? [fuel] : all };
    },
    'GET /tags': [tag({ id: 1, name: 'Groceries' })],
    'GET /accounts': accountsResponse([account({ id: 1, name: 'Checking' })]),
    'GET /merchants': [merchantLite({ id: 1, name: 'Costco' })],
    'GET /budgets/items': [budgetItem({ id: 1, name: 'Gas' })],
    'GET /categories': categories,
    'POST /tag-rules/test': tagRuleTestAnswer({ matches: { transactions: 4, budget_items: 0 } }),
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/settings/category-rules/*" element={<><CategoryRulesPage /><Address /></>} />
        <Route path="/settings/tag-rules/*" element={<><TagRulesPage /><Address /></>} />
        <Route path="*" element={<Address />} />
      </Routes>
    </Theme>,
    { route },
  );
};
const rowOf = async (name: string) => (await screen.findByRole('link', { name })).closest('tr') as HTMLElement;

describe('the category rules list', () => {
  it('lists only the rules that give categories, in order, and says how they work', async () => {
    show('/settings/category-rules');
    expect(await screen.findByRole('heading', { level: 1, name: 'Category rules' })).toBeInTheDocument();
    await rowOf('Costco');
    expect(api.calls('GET /tag-rules')[0]?.query.get('gives')).toBe('category');
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('link')[0]?.textContent)).toEqual(['Costco', 'Farmers market']);
    const first = await rowOf('Costco');
    expect(within(first).getByRole('link', { name: 'Costco' })).toHaveAttribute('href', `/settings/category-rules/${costco.uuid}/edit`);
    expect(within(first).getByText('Expense › Food › Groceries')).toBeInTheDocument();
    expect(within(first).getByText('Two-way')).toBeInTheDocument();
    expect(within(first).getByText('3 transactions')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Category' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Given now' })).toBeInTheDocument();
    // The first matching rule gives it; a person's choice wins; with none, the budget item's stands.
    expect(screen.getByText(/the category of the first rule here that matches it/)).toBeInTheDocument();
    expect(screen.getByText('A category a person chooses on a transaction wins over every rule.')).toBeInTheDocument();
    expect(screen.getByText(/With no rule matching, a transaction is in its budget item’s category/)).toBeInTheDocument();
  });

  it('moves a rule among the category rules, sending every rule with the tag rules where they were', async () => {
    const user = userEvent.setup();
    show('/settings/category-rules', { 'PUT /tag-rules/order': { rules: [market, fuel, costco] } });
    await user.click(within(await rowOf('Costco')).getByRole('button', { name: 'Move Costco down' }));
    await waitFor(() => expect(api.calls('PUT /tag-rules/order')).toHaveLength(1));
    // The ledger's order was Costco, Fuel tag, Farmers market: the two category rules swap, Fuel stays second.
    expect(api.calls('PUT /tag-rules/order')[0]?.body).toEqual({ uuids: [market.uuid, fuel.uuid, costco.uuid] });
    // The whole order was asked for first, without a filter.
    expect(api.calls('GET /tag-rules').some((call) => !call.query.has('gives'))).toBe(true);
  });

  it('turns a rule off by sending it back whole, with its category', async () => {
    const user = userEvent.setup();
    show('/settings/category-rules', { 'PUT /tag-rules/:uuid': { ...costco, is_active: false } });
    await user.click(within(await rowOf('Costco')).getByRole('switch', { name: 'Costco: on' }));
    await waitFor(() => expect(api.calls('PUT /tag-rules/:uuid')).toHaveLength(1));
    expect(api.calls('PUT /tag-rules/:uuid')[0]?.body).toEqual({
      name: 'Costco',
      category_uuid: cat(3),
      applies_to: 'transactions',
      mode: 'two_way',
      is_active: false,
      conditions: { field: 'group', not: false, match: 'all', conditions: [{ field: 'merchant', not: false, uuids: [COSTCO], subcategories: true }] },
    });
  });

  it('says what deleting a two-way category rule does', async () => {
    const user = userEvent.setup();
    show('/settings/category-rules');
    await user.click(within(await rowOf('Costco')).getByRole('button', { name: 'Delete Costco' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete “Costco”?' });
    expect(within(dialog).getByText(/go to the next matching rule’s category, or their budget item’s/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  });

  it('keeps the Tag rules page to the rules that give tags', async () => {
    show('/settings/tag-rules');
    await rowOf('Fuel tag');
    expect(api.calls('GET /tag-rules')[0]?.query.get('gives')).toBe('tag');
    expect(screen.queryByRole('link', { name: 'Costco' })).toBeNull();
  });
});

describe('the category rule editor', () => {
  it('gives a category in place of a tag, applies to transactions, and saves the rule', async () => {
    const user = userEvent.setup();
    show(`/settings/category-rules/add?merchant=${COSTCO}`, { 'POST /tag-rules': created(costco) });
    expect(await screen.findByRole('heading', { level: 1, name: 'Add category rule' })).toBeInTheDocument();
    // No tag, and no choice of what it applies to.
    expect(screen.queryByRole('button', { name: /^Tag/ })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Budget items' })).toBeNull();
    expect(screen.getByText('A category a person chooses on a transaction wins over every rule.')).toBeInTheDocument();
    expect(screen.getByText(/A Category condition compares the transaction’s budget item’s category/)).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: /^Name/ }), 'Costco');
    // Saved without a category: it says what is missing.
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(await screen.findByText('Choose the category the rule gives')).toBeInTheDocument();
    expect(api.calls('POST /tag-rules')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: /Choose a category/ }));
    const listed = within(screen.getByRole('listbox', { name: 'Categories' })).getAllByRole('option').map((option) => option.textContent);
    expect(listed).toEqual(['Expense', 'Expense › Food', 'Expense › Food › Groceries', 'Income']);
    await user.click(screen.getByRole('option', { name: 'Expense › Food › Groceries' }));
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    await waitFor(() => expect(api.calls('POST /tag-rules')).toHaveLength(1));
    expect(api.calls('POST /tag-rules')[0]?.body).toEqual({
      name: 'Costco',
      category_uuid: cat(3),
      applies_to: 'transactions',
      mode: 'two_way',
      is_active: true,
      conditions: { field: 'group', not: false, match: 'all', conditions: [{ field: 'merchant', not: false, uuids: [COSTCO], subcategories: true }] },
    });
    expect(toast.success).toHaveBeenCalledWith('Added “Costco”');
    await waitFor(() => expect(screen.getAllByTestId('address')[0]).toHaveTextContent(/^\/settings\/category-rules$/));
  });

  it('edits a saved category rule, sending its category and not a tag', async () => {
    const user = userEvent.setup();
    show(`/settings/category-rules/${market.uuid}/edit`, {
      'GET /tag-rules/:uuid': market,
      'PUT /tag-rules/:uuid': market,
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit Farmers market' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Selected category: Expense › Food › Groceries/ })).toBeInTheDocument();
    expect(screen.getByText(/The rule gives the category once/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PUT /tag-rules/:uuid')).toHaveLength(1));
    const body = api.calls('PUT /tag-rules/:uuid')[0]?.body as Record<string, unknown>;
    expect(body).toMatchObject({ name: 'Farmers market', category_uuid: cat(3), applies_to: 'transactions', mode: 'one_way' });
    expect(body).not.toHaveProperty('tag_uuid');
  });

  it('opens a category rule as one, whichever rules page its address is under', async () => {
    show(`/settings/tag-rules/${costco.uuid}/edit`, { 'GET /tag-rules/:uuid': costco });
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit Costco' })).toBeInTheDocument();
    expect(screen.getByText('Settings · Category rules')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Selected category: Expense › Food › Groceries/ })).toBeInTheDocument();
  });
});
