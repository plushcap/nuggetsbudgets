import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { account, accountsResponse, budgetItem, category, created, merchantLite, tag, tagRule, tagRuleTestAnswer, uuidFor } from '../../test/fixtures';
import TagRulesPage from '../TagRulesPage';

/**
 * A tag rule's editor: a new rule (from a merchant or a budget item, `?merchant=` / `?budget_item=`)
 * and a saved one; the condition tree built (conditions and groups added, "is not", removed), the
 * kind switched (what a budget items rule can't compare flagged and removed), the checks before
 * a save, and what the conditions match now, asked of the server as they change.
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
const GAS = uuidFor(3, 1);
const groceries = tag({ id: 1, name: 'Groceries' });
const spending = tag({ id: 9, name: 'Spending', is_report_root: true });
const car = tag({ id: 2, name: 'Car', parent_id: 9, level: 1, hierarchy_path: 'Spending › Car' });

const sample = {
  uuid: uuidFor(5, 1),
  transaction_date: '2026-11-20',
  description: 'COSTCO WHSE 0123',
  amount: '-84.12',
  account_name: 'Checking',
  merchant_name: 'Costco',
  budget_item_name: 'Groceries',
};

const Address = () => {
  const location = useLocation();
  return <p data-testid="address">{location.pathname + location.search}</p>;
};

const show = (route: string, routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /tags': [groceries, spending, car],
    'GET /accounts': accountsResponse([account({ id: 1, name: 'Checking' })]),
    'GET /merchants': [merchantLite({ id: 1, name: 'Costco' }), merchantLite({ id: 2, name: 'Target' })],
    'GET /budgets/items': [budgetItem({ id: 1, name: 'Gas' }), budgetItem({ id: 2, name: 'Groceries' })],
    'GET /categories': [category({ id: 1, name: 'Home' })],
    'POST /tag-rules/test': (req: ApiRequest) =>
      tagRuleTestAnswer({
        matches: { transactions: 7, budget_items: (req.body as { applies_to: string }).applies_to === 'budget_items' ? 1 : 0 },
        sample: [sample],
        budget_items: (req.body as { applies_to: string }).applies_to === 'budget_items' ? [{ uuid: GAS, name: 'Gas' }] : [],
      }),
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/settings/tag-rules/*" element={<><TagRulesPage /><Address /></>} />
        <Route path="*" element={<Address />} />
      </Routes>
    </Theme>,
    { route },
  );
};

const condition = (name: string | RegExp) => screen.findByRole('group', { name });
const lastTest = () => api.calls('POST /tag-rules/test').slice(-1)[0]?.body as { applies_to: string; conditions: unknown } | undefined;
const chooseTag = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  await user.click(screen.getByRole('button', { name: /^Tag/ }));
  await user.click(await screen.findByRole('option', { name }));
};

describe('a new tag rule', () => {
  it('starts from the merchant named, previews what it matches, and saves the rule', async () => {
    const user = userEvent.setup();
    show(`/settings/tag-rules/add?merchant=${COSTCO}`, { 'POST /tag-rules': created(tagRule(1, { name: 'Costco runs' })), 'GET /tag-rules': { rules: [] } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Add tag rule' })).toBeInTheDocument();
    const merchantCondition = await condition('Condition 1: Merchant');
    expect(await within(merchantCondition).findByText('Costco')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Transactions' })).toBeChecked();

    // The preview asks once the conditions rest, and shows the counts and the latest matches.
    await waitFor(() => expect(lastTest()).toEqual({
      applies_to: 'transactions',
      conditions: { field: 'group', not: false, match: 'all', conditions: [{ field: 'merchant', not: false, uuids: [COSTCO], subcategories: true }] },
    }));
    const preview = await screen.findByRole('region', { name: 'What it matches now' });
    expect(await within(preview).findByText('7')).toBeInTheDocument();
    const latest = await screen.findByRole('region', { name: 'Latest matching transactions' });
    expect(within(latest).getByText('Costco')).toBeInTheDocument();
    expect(within(latest).getByText(/Nov 20, 2026 · Checking · Groceries/)).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: /^Name/ }), 'Costco runs');
    await chooseTag(user, /Groceries/);
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    await waitFor(() => expect(api.calls('POST /tag-rules')).toHaveLength(1));
    expect(api.calls('POST /tag-rules')[0]?.body).toEqual({
      name: 'Costco runs',
      tag_uuid: groceries.uuid,
      applies_to: 'transactions',
      mode: 'two_way',
      is_active: true,
      conditions: { field: 'group', not: false, match: 'all', conditions: [{ field: 'merchant', not: false, uuids: [COSTCO], subcategories: true }] },
    });
    expect(toast.success).toHaveBeenCalledWith('Added “Costco runs”');
    await waitFor(() => expect(screen.getAllByTestId('address')[0]).toHaveTextContent(/^\/settings\/tag-rules$/));
  });

  it('starts a budget items rule from the budget item named, and lists the items it matches', async () => {
    show(`/settings/tag-rules/add?budget_item=${GAS}`);
    expect(await within(await condition('Condition 1: Budget item')).findByText('Gas')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Budget items' })).toBeChecked();
    await waitFor(() => expect(lastTest()?.applies_to).toBe('budget_items'));
    const items = await screen.findByRole('list', { name: 'Matching budget items' });
    expect(within(items).getByText('Gas')).toBeInTheDocument();
  });

  it('builds the tree: conditions, a nested group, "is not", and a removal', async () => {
    const user = userEvent.setup();
    show('/settings/tag-rules/add');
    await screen.findByRole('heading', { level: 1, name: 'Add tag rule' });
    expect(screen.getByText('Add a condition to see what it matches.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add a condition to the rule' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Description' }));
    const description = await condition('Condition 1: Description');
    await user.type(within(description).getByRole('textbox', { name: 'Condition 1: Description: text' }), 'coffee');

    await user.click(screen.getByRole('button', { name: 'Add a group to the rule' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Amount' }));
    const group = await screen.findByRole('group', { name: 'Group 2' });
    const amountCondition = within(group).getByRole('group', { name: 'Condition 2.1: Amount' });
    await user.type(within(amountCondition).getByRole('textbox', { name: 'Condition 2.1: Amount: at least' }), '5');
    await user.click(within(amountCondition).getByRole('combobox', { name: 'Condition 2.1: Amount: is or is not' }));
    await user.click(await screen.findByRole('option', { name: 'is not' }));
    await user.click(within(group).getByRole('combobox', { name: 'How group 2 combines' }));
    await user.click(await screen.findByRole('option', { name: 'Any of these' }));

    await waitFor(() =>
      expect(lastTest()?.conditions).toEqual({
        field: 'group',
        not: false,
        match: 'all',
        conditions: [
          { field: 'description', not: false, method: 'contains', text: 'coffee' },
          { field: 'group', not: false, match: 'any', conditions: [{ field: 'amount', not: true, direction: 'spending', min: '5.00', max: null }] },
        ],
      }),
    );

    // A group nested in a nested group is the deepest: it offers no group of its own.
    await user.click(within(group).getByRole('button', { name: 'Add a group to group 2' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Account' }));
    const deepest = await screen.findByRole('group', { name: 'Group 2.2' });
    expect(within(deepest).queryByRole('button', { name: 'Add a group to group 2.2' })).toBeNull();
    expect(within(deepest).getByRole('button', { name: 'Add a condition to group 2.2' })).toBeInTheDocument();

    // Taking out the group's last condition takes the group out too.
    await user.click(within(deepest).getByRole('button', { name: 'Remove condition 2.2.1 (account)' }));
    expect(screen.queryByRole('group', { name: 'Group 2.2' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Remove condition 1 (description)' }));
    expect(screen.queryByRole('group', { name: /Description/ })).toBeNull();
    expect(screen.getByRole('group', { name: 'Group 1' })).toBeInTheDocument();
  });

  it('flags what a budget items rule can’t compare, and removes it when asked', async () => {
    const user = userEvent.setup();
    show(`/settings/tag-rules/add?merchant=${COSTCO}`);
    await condition('Condition 1: Merchant');
    await user.click(screen.getByRole('radio', { name: 'Budget items' }));
    const merchantCondition = await condition('Condition 1: Merchant');
    expect(within(merchantCondition).getByText(/A rule for budget items compares only budget items and categories/)).toBeInTheDocument();
    const preview = screen.getByRole('region', { name: 'What it matches now' });
    expect(within(preview).getByText('Finish the conditions to see what they match: A rule for budget items compares only budget items and categories.')).toBeInTheDocument();
    // Only what a budget items rule compares is offered.
    await user.click(screen.getByRole('button', { name: 'Add a condition to the rule' }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Budget item', 'Budget item’s category']);
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: 'Remove it' }));
    expect(screen.queryByRole('group', { name: 'Condition 1: Merchant' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove it' })).toBeNull();
  });

  it('checks the rule before saving: a name, a tag, a finished condition', async () => {
    const user = userEvent.setup();
    show('/settings/tag-rules/add');
    await screen.findByRole('heading', { level: 1, name: 'Add tag rule' });
    await user.click(screen.getByRole('button', { name: 'Add rule' }));
    expect(await screen.findByText('Name is required')).toBeInTheDocument();
    expect(screen.getByText('Choose the tag the rule gives')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Add a condition');

    await user.click(screen.getByRole('button', { name: 'Add a condition to the rule' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Merchant' }));
    expect(await screen.findByText('Choose at least one merchant')).toBeInTheDocument();
    expect(api.calls('POST /tag-rules')).toHaveLength(0);
    expect(api.calls('POST /tag-rules/test')).toHaveLength(0);
    expect(toast.error).toHaveBeenCalledWith('The rule can’t be saved yet: see what is marked.');
  });

  it('says the order counts for a tag inside a report root', async () => {
    const user = userEvent.setup();
    show('/settings/tag-rules/add');
    await screen.findByRole('heading', { level: 1, name: 'Add tag rule' });
    await chooseTag(user, /Car/);
    expect(await screen.findByText('In the report root Spending: the order of the rules counts.')).toBeInTheDocument();
  });
});

describe('a saved tag rule', () => {
  const stale = tagRule(4, {
    name: 'Stores',
    is_active: false,
    problem: 'merchant_deleted',
    conditions: {
      field: 'group',
      not: false,
      match: 'any',
      conditions: [
        {
          field: 'merchant',
          not: false,
          uuids: [COSTCO],
          references: [{ uuid: COSTCO, name: 'Costco' }, { uuid: null, name: null }],
          subcategories: true,
        },
      ],
    },
  });

  it('shows a deleted row as a chip that must be removed before it saves', async () => {
    const user = userEvent.setup();
    show(`/settings/tag-rules/${stale.uuid}/edit?returnTo=%2Fsettings%2Fmerchants%2Fm-1%2Fview`, {
      'GET /tag-rules/:uuid': stale,
      'PUT /tag-rules/:uuid': { ...stale, problem: null, is_active: true },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit Stores' })).toBeInTheDocument();
    expect(screen.getByText(/A merchant this rule named was deleted, so it was turned off\./)).toBeInTheDocument();
    const merchantCondition = await condition('Condition 1: Merchant');
    expect(within(merchantCondition).getByText('Deleted merchant')).toBeInTheDocument();
    expect(within(merchantCondition).getByText('Remove the deleted merchant first')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Cancel' })).toHaveAttribute('href', '/settings/merchants/m-1/view');
    // A tag rule has no category to put its matches in.
    expect(screen.queryByRole('button', { name: 'Review matches…' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(api.calls('PUT /tag-rules/:uuid')).toHaveLength(0);

    await user.click(within(merchantCondition).getByRole('button', { name: 'Remove the deleted merchant from Condition 1: Merchant' }));
    await user.click(screen.getByRole('switch', { name: /^On/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PUT /tag-rules/:uuid')).toHaveLength(1));
    expect(api.calls('PUT /tag-rules/:uuid')[0]?.body).toMatchObject({
      name: 'Stores',
      is_active: true,
      conditions: { field: 'group', not: false, match: 'any', conditions: [{ field: 'merchant', not: false, uuids: [COSTCO], subcategories: true }] },
    });
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/settings/merchants/m-1/view'));
  });

  it('adds and removes a merchant from a condition with the merchant picker', async () => {
    const user = userEvent.setup();
    const named = tagRule(4, {
      name: 'Stores',
      conditions: {
        field: 'group',
        not: false,
        match: 'any',
        conditions: [{ field: 'merchant', not: false, uuids: [COSTCO], references: [{ uuid: COSTCO, name: 'Costco' }], subcategories: true }],
      },
    });
    show(`/settings/tag-rules/${named.uuid}/edit`, { 'GET /tag-rules/:uuid': named });
    const merchantCondition = await condition('Condition 1: Merchant');
    await user.click(within(merchantCondition).getByRole('button', { name: /^Condition 1: Merchant/ }));
    await user.click(await screen.findByRole('option', { name: /Target/ }));
    expect(within(merchantCondition).getByText('Target')).toBeInTheDocument();
    await user.click(within(merchantCondition).getByRole('button', { name: 'Remove Costco from Condition 1: Merchant' }));
    await waitFor(() => expect((lastTest()?.conditions as { conditions: { uuids: string[] }[] }).conditions[0]?.uuids).toEqual([uuidFor(33, 2)]));
  });

  it('says so when the rule is gone', async () => {
    show(`/settings/tag-rules/${stale.uuid}/edit`, { 'GET /tag-rules/:uuid': apiError(404, 'Tag rule not found', 'TAG_RULE_NOT_FOUND') });
    expect(await screen.findByRole('heading', { level: 1, name: 'Rule not found' })).toBeInTheDocument();
  });
});
