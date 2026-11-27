import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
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

  it('moves a rule among the category rules, sending only them (the tag rules keep their places)', async () => {
    const user = userEvent.setup();
    show('/settings/category-rules', { 'PUT /tag-rules/order': { rules: [market, costco] } });
    await user.click(within(await rowOf('Costco')).getByRole('button', { name: 'Move Costco down' }));
    await waitFor(() => expect(api.calls('PUT /tag-rules/order')).toHaveLength(1));
    expect(api.calls('PUT /tag-rules/order')[0]?.body).toEqual({ uuids: [market.uuid, costco.uuid], gives: 'category' });
    // No list of every rule was asked for.
    expect(api.calls('GET /tag-rules').every((call) => call.query.get('gives') === 'category')).toBe(true);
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

  const match = (n: number, fields: Record<string, unknown>) => ({
    uuid: uuidFor(5, n),
    transaction_date: `2026-11-${String(20 - n).padStart(2, '0')}`,
    description: `COSTCO ${n}`,
    amount: '-10.00',
    account_name: 'Checking',
    merchant_name: null,
    category_uuid: null,
    category_name: null,
    category_source: null,
    category_rule_name: null,
    ...fields,
  });
  const review = {
    category: { uuid: cat(3), path: 'Expense › Food › Groceries' },
    matches: 255,
    in_category: 5,
    elsewhere: 250,
    transactions: [
      match(1, { merchant_name: 'Costco', category_uuid: cat(4), category_name: 'Income', category_source: 'manual' }),
      match(2, { category_uuid: cat(2), category_name: 'Expense › Food', category_source: 'rule', category_rule_name: 'Food first' }),
      match(3, {}),
    ],
  };
  const matchesList = () => within(screen.getByRole('list', { name: 'Matches in other categories' })).getAllByRole('listitem');

  it('reviews a saved rule’s matches in other categories, and puts the ones checked in its category', async () => {
    const user = userEvent.setup();
    show(`/settings/category-rules/${costco.uuid}/edit`, {
      'GET /tag-rules/:uuid': costco,
      'GET /tag-rules/:uuid/category-review': review,
      'POST /tag-rules/:uuid/assign-category': { assigned: 1, skipped: 1 },
    });
    expect(await screen.findByText(/The rule never moves a category chosen by hand/)).toBeInTheDocument();
    // Nothing is asked until it is opened.
    expect(api.calls('GET /tag-rules/:uuid/category-review')).toHaveLength(0);
    await user.click(await screen.findByRole('button', { name: 'Review matches…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Put matches in Groceries' });
    expect(await within(dialog).findByText(/It matches 255 transactions: 5 in Expense › Food › Groceries already, 250 elsewhere/)).toBeInTheDocument();
    expect(within(dialog).getByText(/The latest 3 of 250 are listed/)).toBeInTheDocument();
    expect(api.calls('GET /tag-rules/:uuid/category-review')[0]?.params.uuid).toBe(costco.uuid);

    const [first, second, third] = matchesList();
    expect(within(first!).getByText('Costco')).toBeInTheDocument();
    expect(within(first!).getByText('Now: Income · Chosen by hand')).toBeInTheDocument();
    expect(within(second!).getByText('COSTCO 2')).toBeInTheDocument();
    expect(within(second!).getByText('Now: Expense › Food · From the rule “Food first”')).toBeInTheDocument();
    expect(within(third!).getByText('Now: no category')).toBeInTheDocument();

    // Every one starts checked; All takes them off and puts them back.
    expect(within(dialog).getByRole('button', { name: 'Put 3 transactions in Groceries' })).toBeEnabled();
    await user.click(within(dialog).getByRole('checkbox', { name: 'All 3' }));
    expect(within(dialog).getByRole('button', { name: 'Put 0 transactions in Groceries' })).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: 'All 3' }));
    await user.click(within(second!).getByRole('checkbox'));
    expect(within(dialog).getByRole('checkbox', { name: 'All 3' })).toHaveAttribute('data-state', 'indeterminate');
    await user.click(within(dialog).getByRole('button', { name: 'Put 2 transactions in Groceries' }));

    await waitFor(() => expect(api.calls('POST /tag-rules/:uuid/assign-category')).toHaveLength(1));
    const [post] = api.calls('POST /tag-rules/:uuid/assign-category');
    expect(post?.params.uuid).toBe(costco.uuid);
    expect(post?.body).toEqual({ uuids: [uuidFor(5, 1), uuidFor(5, 3)] });
    expect(toast.success).toHaveBeenCalledWith('Put 1 transaction in Groceries. 1 had changed meanwhile and was left as it was. Review again for the rest.');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Opened again, it asks again, every match checked.
    await user.click(screen.getByRole('button', { name: 'Review matches…' }));
    await waitFor(() => expect(api.calls('GET /tag-rules/:uuid/category-review')).toHaveLength(2));
    expect(await screen.findByRole('button', { name: 'Put 3 transactions in Groceries' })).toBeEnabled();
  });

  it('says when every match is in its category already, and when the review is refused', async () => {
    const user = userEvent.setup();
    show(`/settings/category-rules/${costco.uuid}/edit`, {
      'GET /tag-rules/:uuid': costco,
      'GET /tag-rules/:uuid/category-review': { ...review, matches: 5, elsewhere: 0, transactions: [] },
    });
    await user.click(await screen.findByRole('button', { name: 'Review matches…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Put matches in Groceries' });
    expect(await within(dialog).findByText('It matches 5 transactions, and every one is in Expense › Food › Groceries already.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /^Put / })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));

    show(`/settings/category-rules/${costco.uuid}/edit`, {
      'GET /tag-rules/:uuid': costco,
      'GET /tag-rules/:uuid/category-review': apiError(409, 'This rule names something that was deleted', 'TAG_RULE_HAS_PROBLEM'),
    });
    await user.click((await screen.findAllByRole('button', { name: 'Review matches…' })).slice(-1)[0]!);
    expect(await screen.findByText('This rule names something that was deleted')).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says a rule that is off gives its matches nothing', async () => {
    const user = userEvent.setup();
    show(`/settings/category-rules/${costco.uuid}/edit`, {
      'GET /tag-rules/:uuid': { ...costco, is_active: false },
      'GET /tag-rules/:uuid/category-review': review,
    });
    await user.click(await screen.findByRole('button', { name: 'Review matches…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Put matches in Groceries' });
    expect(await within(dialog).findByText(/250 elsewhere\. The rule is off, so it gives them nothing\./)).toBeInTheDocument();
    expect(within(dialog).queryByText(/chosen by hand, one a one-way rule gave once/)).toBeNull();
  });

  it('waits for the rule to be saved, and for a deleted row it names to be removed', async () => {
    const user = userEvent.setup();
    show(`/settings/category-rules/${costco.uuid}/edit`, { 'GET /tag-rules/:uuid': costco });
    const button = await screen.findByRole('button', { name: 'Review matches…' });
    expect(button).toBeEnabled();
    await user.click(await screen.findByRole('button', { name: /Selected category: Expense › Food › Groceries/ }));
    await user.click(screen.getByRole('option', { name: 'Expense › Food' }));
    expect(screen.getByRole('button', { name: 'Review matches…' })).toBeDisabled();
    expect(screen.getByText('Save your changes first: this looks at the saved rule.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Selected category: Expense › Food/ }));
    await user.click(screen.getByRole('option', { name: 'Expense › Food › Groceries' }));
    expect(screen.getByRole('button', { name: 'Review matches…' })).toBeEnabled();

    show(`/settings/category-rules/${market.uuid}/edit`, { 'GET /tag-rules/:uuid': { ...market, problem: 'merchant_deleted', is_active: false } });
    expect(await screen.findByText('Fix what was deleted and save the rule first.')).toBeInTheDocument();
  });

  it('opens a category rule as one, whichever rules page its address is under', async () => {
    show(`/settings/tag-rules/${costco.uuid}/edit`, { 'GET /tag-rules/:uuid': costco });
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit Costco' })).toBeInTheDocument();
    expect(screen.getByText('Settings · Category rules')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Selected category: Expense › Food › Groceries/ })).toBeInTheDocument();
  });
});
