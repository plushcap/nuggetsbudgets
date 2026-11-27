import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { tagRule, uuidFor } from '../../test/fixtures';
import TagRulesPage from '../TagRulesPage';

/**
 * Settings → Tag rules: the rules in their order, each with its tag, kind, mode, counts and
 * problem; turned on and off (the whole rule sent back), moved up and down (the whole order), and
 * deleted after a confirmation.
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

const costco = tagRule(1, { name: 'Costco runs' });
const fuel = tagRule(2, {
  name: 'Fuel',
  applies_to: 'budget_items',
  mode: 'one_way',
  tag: { uuid: uuidFor(34, 2), name: 'Car', color: null, hierarchy_path: 'Spending › Car', report_root: { uuid: uuidFor(34, 9), name: 'Spending' } },
  conditions: {
    field: 'group',
    not: false,
    match: 'any',
    conditions: [
      { field: 'budget_item', not: false, uuids: [uuidFor(36, 1)], references: [{ uuid: uuidFor(36, 1), name: 'Gas' }], subcategories: true },
      { field: 'category', not: true, uuids: [], references: [{ uuid: null, name: null }], subcategories: false },
    ],
  },
  tagged: { transactions: 1, budget_items: 2 },
});
const broken = tagRule(3, { name: 'Old store', is_active: false, problem: 'merchant_deleted', conditions: {
  field: 'group', not: false, match: 'all',
  conditions: [{ field: 'merchant', not: false, uuids: [], references: [{ uuid: null, name: null }], subcategories: true }],
} });

const Address = () => <p data-testid="address">{useLocation().pathname + useLocation().search}</p>;
const show = (routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({ 'GET /tag-rules': { rules: [costco, fuel, broken] }, ...routes });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/settings/tag-rules" element={<><TagRulesPage /><Address /></>} />
        <Route path="/settings/tag-rules/*" element={<Address />} />
      </Routes>
    </Theme>,
    { route: '/settings/tag-rules' },
  );
};
const rowOf = async (name: string) => (await screen.findByRole('link', { name })).closest('tr') as HTMLElement;

describe('the tag rules list', () => {
  it('lists the rules in order with their tag, kind, mode, counts and conditions', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Tag rules' })).toBeInTheDocument();
    const rows = (await screen.findAllByRole('row')).slice(1);
    expect(rows.map((row) => within(row).getAllByRole('link')[0]?.textContent)).toEqual(['Costco runs', 'Fuel', 'Old store']);

    const first = await rowOf('Costco runs');
    expect(within(first).getByRole('link', { name: 'Costco runs' })).toHaveAttribute('href', `/settings/tag-rules/${costco.uuid}/edit`);
    expect(within(first).getByText('Merchant is Costco')).toBeInTheDocument();
    expect(within(first).getByText('Groceries')).toBeInTheDocument();
    expect(within(first).getByText('Two-way')).toBeInTheDocument();
    expect(within(first).getByText('3 transactions')).toBeInTheDocument();
    expect(within(first).getByRole('switch', { name: 'Costco runs: on' })).toBeChecked();

    const second = await rowOf('Fuel');
    expect(within(second).getByText('Spending › Car')).toBeInTheDocument();
    expect(within(second).getByText('In the report root Spending: order counts')).toBeInTheDocument();
    expect(within(second).getByText('Budget items')).toBeInTheDocument();
    expect(within(second).getByText('One-way')).toBeInTheDocument();
    expect(within(second).getByText('1 transaction, 2 budget items')).toBeInTheDocument();
    expect(within(second).getByText('Budget item is Gas or Budget item’s category is not a deleted category (not its subcategories)')).toBeInTheDocument();

    // The page says what the modes do and when the order counts.
    expect(screen.getByText(/The tag follows the rule/)).toBeInTheDocument();
    expect(screen.getByText(/Order matters only for tags inside a report root/)).toBeInTheDocument();
    expect(screen.getByText(/A tag you take off stays off/)).toBeInTheDocument();
  });

  it('says why a rule was turned off, and leaves it off until it is edited', async () => {
    show();
    const row = await rowOf('Old store');
    expect(within(row).getByText(/A merchant this rule named was deleted, so it was turned off\./)).toBeInTheDocument();
    const toggle = within(row).getByRole('switch', { name: 'Old store: on' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
    // A rule that names a deleted row can't go back on from the list: the editor removes it first.
    expect(within(await rowOf('Fuel')).getByRole('switch', { name: 'Fuel: on' })).toBeDisabled();
  });

  it('turns a rule off by sending the whole rule back', async () => {
    const user = userEvent.setup();
    show({ 'PUT /tag-rules/:uuid': { ...costco, is_active: false } });
    await user.click(within(await rowOf('Costco runs')).getByRole('switch', { name: 'Costco runs: on' }));
    await waitFor(() => expect(api.calls('PUT /tag-rules/:uuid')).toHaveLength(1));
    const [put] = api.calls('PUT /tag-rules/:uuid');
    expect(put?.params.uuid).toBe(costco.uuid);
    expect(put?.body).toEqual({
      name: 'Costco runs',
      tag_uuid: costco.tag?.uuid,
      applies_to: 'transactions',
      mode: 'two_way',
      is_active: false,
      conditions: { field: 'group', not: false, match: 'all', conditions: [{ field: 'merchant', not: false, uuids: [uuidFor(33, 1)], subcategories: true }] },
    });
    expect(toast.success).toHaveBeenCalledWith('“Costco runs” is off');
  });

  it('moves a rule down with the tag rules’ order, and the ends can’t move further', async () => {
    const user = userEvent.setup();
    show({ 'PUT /tag-rules/order': { rules: [fuel, costco, broken] } });
    const first = await rowOf('Costco runs');
    expect(within(first).getByRole('button', { name: 'Move Costco runs up' })).toBeDisabled();
    expect(within(await rowOf('Old store')).getByRole('button', { name: 'Move Old store down' })).toBeDisabled();
    await user.click(within(first).getByRole('button', { name: 'Move Costco runs down' }));
    await waitFor(() => expect(api.calls('PUT /tag-rules/order')).toHaveLength(1));
    expect(api.calls('PUT /tag-rules/order')[0]?.body).toEqual({ uuids: [fuel.uuid, costco.uuid, broken.uuid], gives: 'tag' });
  });

  it('fetches the rules again when they changed meanwhile, and says why another refusal came', async () => {
    const user = userEvent.setup();
    show({ 'PUT /tag-rules/order': apiError(400, 'Name every rule of the ledger once', 'TAG_RULE_ORDER_MISMATCH') });
    await user.click(within(await rowOf('Fuel')).getByRole('button', { name: 'Move Fuel up' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The rules changed meanwhile: look at their order again.'));
    await waitFor(() => expect(api.calls('GET /tag-rules').length).toBeGreaterThan(1));

    vi.mocked(toast.error).mockClear();
    show({ 'PUT /tag-rules/order': apiError(409, 'The rules are being changed', 'TAG_RULES_BUSY') });
    await user.click(within(await rowOf('Fuel')).getByRole('button', { name: 'Move Fuel up' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The rules are being changed'));
  });

  it('deletes a rule once it is confirmed, saying what comes off', async () => {
    const user = userEvent.setup();
    show({ 'DELETE /tag-rules/:uuid': { success: true, message: 'Tag rule deleted' } });
    await user.click(within(await rowOf('Costco runs')).getByRole('button', { name: 'Delete Costco runs' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete “Costco runs”?' });
    expect(within(dialog).getByText(/Its tag comes off everything it tagged \(3 transactions\)/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(api.calls('DELETE /tag-rules/:uuid')).toHaveLength(0);

    await user.click(within(await rowOf('Costco runs')).getByRole('button', { name: 'Delete Costco runs' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete rule' }));
    await waitFor(() => expect(api.calls('DELETE /tag-rules/:uuid')[0]?.params.uuid).toBe(costco.uuid));
  });

  it('offers the first rule when there are none, and Add rule opens the editor', async () => {
    const user = userEvent.setup();
    show({ 'GET /tag-rules': { rules: [] } });
    expect(await screen.findByText('No tag rules yet')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Add rule' })[0]!);
    expect(screen.getByTestId('address')).toHaveTextContent('/settings/tag-rules/add');
  });

  it('says so when the rules don’t load', async () => {
    show({ 'GET /tag-rules': apiError(500, 'Internal error', 'INTERNAL_ERROR') });
    expect(await screen.findByText('The tag rules didn’t load.')).toBeInTheDocument();
  });
});
