import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { category, categoryAt, defaultTree, group, groupOf, withCategories } from '../../test/paycheckFixtures';
import PaycheckCategoriesPage from '../PaycheckCategoriesPage';

/**
 * Settings → Paycheck categories: the ledger's own tree, Group › Category. Each group with its
 * effect on pay, each category with what it counts as and its tax treatment. Ledger admins add,
 * edit, move, reorder, merge and delete groups and categories and restore the defaults; members
 * see it read-only.
 */

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() }, toast: { success: vi.fn(), error: vi.fn() } }));
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const role = vi.hoisted(() => ({ tenantRole: 'admin' as 'admin' | 'member', orgRole: 'member', isDeploymentAdmin: false }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => role }));

const base = defaultTree();
const health = groupOf(base, 'Health & benefits');
// A category of the ledger's own, with line items, and the default tree with it.
const anthem = category(1, health, 'Anthem PPO', { counts_as: 'health_premium', tax_treatment: 'pre_tax', line_count: 12, rule_count: 2 });
const categories = withCategories(base, anthem);
const medical = categoryAt('Health & benefits › Medical', categories);

let api: ReturnType<typeof mockApi>;
const show = (routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({ 'GET /settings/general': [], 'GET /paycheck-categories': categories, ...routes });
  return renderWithProviders(
    <Theme>
      <PaycheckCategoriesPage />
    </Theme>,
  );
};
const regionOf = (name: string) => screen.getByRole('region', { name });
// The row whose name starts with `name`, compared as text: a pattern built from it had to escape it.
const rowOf = (groupName: string, name: string) =>
  within(regionOf(groupName)).getByRole('row', { name: (accessibleName) => accessibleName.startsWith(name) });
const openMenu = async (user: UserEvent, label: string) => {
  await user.click(screen.getByRole('button', { name: label }));
  return screen.findByRole('menu');
};
const choose = async (user: UserEvent, scope: HTMLElement, label: RegExp, option: string | RegExp) => {
  await user.click(within(scope).getByRole('combobox', { name: label }));
  await user.click(await screen.findByRole('option', { name: option }));
};

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.success).mockClear();
  role.tenantRole = 'admin';
});

describe('Paycheck categories', () => {
  it('lists each group with its effect on pay, and its categories with what they count as and their treatment', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Paycheck categories' })).toBeInTheDocument();
    await screen.findByRole('region', { name: 'Earnings' });
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(base.groups.map((g) => g.name));
    expect(regionOf('Earnings')).toHaveTextContent('Adds to gross pay · 6 categories · 0 line items');
    expect(regionOf('Health & benefits')).toHaveTextContent('Comes off pay · 9 categories · 12 line items');
    expect(regionOf('Employer-paid')).toHaveTextContent('Not in gross or net pay');

    expect(rowOf('Health & benefits', 'Anthem PPO')).toHaveTextContent('Health premium');
    expect(within(rowOf('Health & benefits', 'Anthem PPO')).getByLabelText('12 line items')).toHaveTextContent('12');
    // A treatment its counts-as fixes says so; only groups that come off pay have the column.
    expect(rowOf('Retirement', 'Roth 401')).toHaveTextContent('After-tax (fixed)');
    expect(rowOf('Taxes', 'Federal income tax')).toHaveTextContent('None (fixed)');
    expect(rowOf('Other deductions', 'Union dues')).toHaveTextContent('After-tax');
    expect(within(regionOf('Earnings')).queryByRole('columnheader', { name: 'Tax treatment' })).toBeNull();
    expect(within(regionOf('Taxes')).getByRole('columnheader', { name: 'Tax treatment' })).toBeInTheDocument();
    expect(rowOf('Earnings', 'Overtime')).toHaveTextContent('Regular pay');
  });

  it('is read-only for a member, and says who can change it', async () => {
    role.tenantRole = 'member';
    show();
    await screen.findByRole('region', { name: 'Taxes' });
    for (const name of ['Add group', 'Restore defaults', /^Add a category to/, /^More for/]) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.getByText(/Only ledger admins can change them\./)).toBeInTheDocument();
  });

  it('adds a group with its effect on pay', async () => {
    const user = userEvent.setup();
    show({ 'POST /paycheck-categories': { status: 201, body: group(9, 'Reimbursements', 'adds_to_gross') } });
    await screen.findByRole('region', { name: 'Taxes' });
    await user.click(screen.getByRole('button', { name: 'Add group' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a group' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Reimbursements');
    await user.click(within(dialog).getByRole('button', { name: 'Add group' }));
    expect(await within(dialog).findByText('Choose how its line items count.')).toBeInTheDocument();
    await choose(user, dialog, /^Effect on pay/, /^Adds to gross pay/);
    await user.click(within(dialog).getByRole('button', { name: 'Add group' }));
    await waitFor(() => expect(api.calls('POST /paycheck-categories')).toHaveLength(1));
    expect(api.calls('POST /paycheck-categories')[0]?.body).toEqual({ name: 'Reimbursements', effect: 'adds_to_gross' });
  });

  it('adds a category to a group, offering only what fits its effect, and a treatment its counts-as fixes as fixed', async () => {
    const user = userEvent.setup();
    show({ 'POST /paycheck-categories': { status: 201, body: anthem } });
    await screen.findByRole('region', { name: 'Retirement' });
    await user.click(screen.getByRole('button', { name: 'Add a category to Retirement' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a category to Retirement' });
    await user.type(within(dialog).getByLabelText(/^Name/), '457(b)');

    // What a category coming off pay can count as: no pay, no employer match.
    await user.click(within(dialog).getByRole('combobox', { name: /^Counts as/ }));
    const offered = screen.getAllByRole('option').map((option) => option.textContent);
    expect(offered).toContain('Pre-tax retirement deferral');
    expect(offered).toContain('Health premium');
    expect(offered).not.toContain('Regular pay');
    expect(offered).not.toContain('Employer retirement match');
    await user.click(screen.getByRole('option', { name: 'Pre-tax retirement deferral' }));
    // It fixes the treatment: shown, not chosen.
    expect(within(dialog).getByText('A pre-tax retirement deferral is always pre-tax.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: /^Tax treatment/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }));
    await waitFor(() => expect(api.calls('POST /paycheck-categories')).toHaveLength(1));
    // The server sets the fixed treatment.
    expect(api.calls('POST /paycheck-categories')[0]?.body).toEqual({ name: '457(b)', group_uuid: groupOf(categories, 'Retirement').uuid, counts_as: 'pretax_retirement_deferral' });
  });

  it('adds a category that counts as nothing with a treatment of its own, and none where its group adds to gross pay', async () => {
    const user = userEvent.setup();
    show({ 'POST /paycheck-categories': { status: 201, body: anthem } });
    await screen.findByRole('region', { name: 'Other deductions' });
    await user.click(screen.getByRole('button', { name: 'Add a category to Other deductions' }));
    let dialog = await screen.findByRole('dialog', { name: 'Add a category to Other deductions' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Parking');
    await choose(user, dialog, /^Tax treatment/, /^Pre-tax/);
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }));
    await waitFor(() => expect(api.calls('POST /paycheck-categories')).toHaveLength(1));
    expect(api.calls('POST /paycheck-categories')[0]?.body).toEqual({ name: 'Parking', group_uuid: groupOf(categories, 'Other deductions').uuid, tax_treatment: 'pre_tax' });

    await user.click(screen.getByRole('button', { name: 'Add a category to Earnings' }));
    dialog = await screen.findByRole('dialog', { name: 'Add a category to Earnings' });
    expect(within(dialog).queryByRole('combobox', { name: /^Tax treatment/ })).toBeNull();
  });

  it('moves a category to another group, fitting what it counts as to the new effect', async () => {
    const user = userEvent.setup();
    const parking = category(2, groupOf(base, 'Other deductions'), 'Parking', { tax_treatment: 'after_tax' });
    show({ 'GET /paycheck-categories': withCategories(categories, parking), 'PUT /paycheck-categories/:uuid': parking });
    await screen.findByRole('region', { name: 'Other deductions' });
    await openMenu(user, 'More for Other deductions › Parking');
    await user.click(screen.getByRole('menuitem', { name: 'Edit…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Parking' });
    await choose(user, dialog, /^Group/, /^Employer-paid/);
    // No treatment where the group doesn't come off pay.
    expect(within(dialog).queryByRole('combobox', { name: /^Tax treatment/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.calls('PUT /paycheck-categories/:uuid')).toHaveLength(1));
    expect(api.calls('PUT /paycheck-categories/:uuid')[0]).toMatchObject({
      params: { uuid: parking.uuid },
      // Only what changed: its group, and the treatment the new group can't have.
      body: { group_uuid: groupOf(categories, 'Employer-paid').uuid, tax_treatment: null },
    });
  });

  it('sends only what changed: a rename sends the name, and a save of nothing changed sends nothing', async () => {
    const user = userEvent.setup();
    show({ 'PUT /paycheck-categories/:uuid': categoryAt('Other deductions › Union dues') });
    await screen.findByRole('region', { name: 'Other deductions' });
    await openMenu(user, 'More for Other deductions › Union dues');
    await user.click(screen.getByRole('menuitem', { name: 'Edit…' }));
    let dialog = await screen.findByRole('dialog', { name: 'Edit Union dues' });
    await user.clear(within(dialog).getByLabelText(/^Name/));
    await user.type(within(dialog).getByLabelText(/^Name/), 'Union fees');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.calls('PUT /paycheck-categories/:uuid')).toHaveLength(1));
    // Not its treatment or counts-as: another admin may have changed them meanwhile.
    expect(api.calls('PUT /paycheck-categories/:uuid')[0]?.body).toEqual({ name: 'Union fees' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await openMenu(user, 'More for Other deductions › Charity');
    await user.click(screen.getByRole('menuitem', { name: 'Edit…' }));
    dialog = await screen.findByRole('dialog', { name: 'Edit Charity' });
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls('PUT /paycheck-categories/:uuid')).toHaveLength(1);

    // A group the same way.
    await openMenu(user, 'More for the group Taxes');
    await user.click(screen.getByRole('menuitem', { name: 'Edit group…' }));
    dialog = await screen.findByRole('dialog', { name: 'Edit Taxes' });
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls('PUT /paycheck-categories/:uuid')).toHaveLength(1);
  });

  it('names the group a new category goes to, as chosen, and says a fixed treatment in words', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('region', { name: 'Taxes' });
    await user.click(screen.getByRole('button', { name: 'Add a category to Taxes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a category to Taxes' });
    await choose(user, dialog, /^Group/, 'Health & benefits');
    expect(screen.getByRole('dialog', { name: 'Add a category to Health & benefits' })).toBe(dialog);
    // The trigger holds the group's name only; its effect is the field's hint.
    expect(within(dialog).getByRole('combobox', { name: /^Group/ })).toHaveTextContent(/^Health & benefits$/);
    await choose(user, dialog, /^Counts as/, 'HSA contribution');
    expect(within(dialog).getByText('An HSA contribution is always pre-tax.')).toBeInTheDocument();
  });

  it('moves a category with line items only to a group with the same effect', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('region', { name: 'Health & benefits' });
    await openMenu(user, 'More for Health & benefits › Anthem PPO');
    await user.click(screen.getByRole('menuitem', { name: 'Edit…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Anthem PPO' });
    expect(within(dialog).getByText(/12 line items are filed under it: it moves only to a group with the same effect on pay\./)).toBeInTheDocument();
    expect(within(dialog).getByText(/^Comes off pay: its line items are taken from gross pay to make net pay\./)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('combobox', { name: /^Group/ }));
    expect(screen.getByRole('option', { name: /^Earnings/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('option', { name: /^Taxes/ })).not.toHaveAttribute('aria-disabled');
  });

  it('says why a rename or a move was refused, under the field', async () => {
    const user = userEvent.setup();
    let reply: { status: number; body: Record<string, unknown> } = apiError(409, 'Another group, or another category of the group, already has that name.', 'CATEGORY_NAME_TAKEN');
    show({ 'PUT /paycheck-categories/:uuid': () => reply });
    await screen.findByRole('region', { name: 'Taxes' });
    await openMenu(user, 'More for Taxes › Medicare');
    await user.click(screen.getByRole('menuitem', { name: 'Edit…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Medicare' });
    await user.clear(within(dialog).getByLabelText(/^Name/));
    await user.type(within(dialog).getByLabelText(/^Name/), 'Social Security');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('Another category of this group has this name.')).toBeInTheDocument();
    expect(api.calls('PUT /paycheck-categories/:uuid')[0]?.body).toEqual({ name: 'Social Security' });

    reply = { status: 409, body: { error: 'locked', code: 'CATEGORY_EFFECT_LOCKED', requestId: 'req-409', line_count: 3, field: 'group_uuid' } };
    await choose(user, dialog, /^Group/, /^Retirement/);
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(
      await within(dialog).findByText('3 line items are filed under it, and their saved totals count by its group’s effect on pay: it moves only to a group with the same effect.'),
    ).toBeInTheDocument();
  });

  it('keeps a group’s effect while line items are filed under it, and says why when the server refuses one', async () => {
    const user = userEvent.setup();
    show({
      'PUT /paycheck-categories/:uuid': { status: 409, body: { error: 'locked', code: 'CATEGORY_EFFECT_LOCKED', requestId: 'req-409', line_count: 1, field: 'effect' } },
    });
    await screen.findByRole('region', { name: 'Health & benefits' });
    await openMenu(user, 'More for the group Health & benefits');
    await user.click(screen.getByRole('menuitem', { name: 'Edit group…' }));
    let dialog = await screen.findByRole('dialog', { name: 'Edit Health & benefits' });
    expect(within(dialog).getByRole('combobox', { name: /^Effect on pay/ })).toBeDisabled();
    expect(within(dialog).getByText(/12 line items are filed under it, and their saved totals count by this effect: it stays as it is\./)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    // One with none filed, as the page saw it: the server's refusal says the same.
    await openMenu(user, 'More for the group Other deductions');
    await user.click(screen.getByRole('menuitem', { name: 'Edit group…' }));
    dialog = await screen.findByRole('dialog', { name: 'Edit Other deductions' });
    await choose(user, dialog, /^Effect on pay/, /^Not in gross or net pay/);
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('1 line item is filed under it, and their saved totals count by this effect on pay: it stays as it is.')).toBeInTheDocument();
    expect(api.calls('PUT /paycheck-categories/:uuid')[0]?.body).toEqual({ effect: 'no_effect' });
  });

  it('reorders categories within their group, and the groups', async () => {
    const user = userEvent.setup();
    show({ 'PUT /paycheck-categories/order': categories });
    await screen.findByRole('region', { name: 'Taxes' });
    const taxes = groupOf(categories, 'Taxes').categories.map((c) => c.uuid);
    let menu = await openMenu(user, 'More for Taxes › Federal income tax');
    expect(within(menu).getByRole('menuitem', { name: 'Move up' })).toHaveAttribute('data-disabled');
    await user.click(within(menu).getByRole('menuitem', { name: 'Move down' }));
    await waitFor(() => expect(api.calls('PUT /paycheck-categories/order')).toHaveLength(1));
    expect(api.calls('PUT /paycheck-categories/order')[0]?.body).toEqual({ uuids: [taxes[1], taxes[0], ...taxes.slice(2)] });

    menu = await openMenu(user, 'More for the group Taxes');
    await user.click(within(menu).getByRole('menuitem', { name: 'Move up' }));
    await waitFor(() => expect(api.calls('PUT /paycheck-categories/order')).toHaveLength(2));
    const groups = categories.groups.map((g) => g.uuid);
    expect(api.calls('PUT /paycheck-categories/order')[1]?.body).toEqual({ uuids: [groups[1], groups[0], ...groups.slice(2)] });
  });

  it('merges a category only into one of a group with the same effect, saying what moves', async () => {
    const user = userEvent.setup();
    show({ 'POST /paycheck-categories/:uuid/merge': { merged: true, line_items_moved: 12, rules_moved: 2, categories_moved: 0 } });
    await screen.findByRole('region', { name: 'Health & benefits' });
    await openMenu(user, 'More for Health & benefits › Anthem PPO');
    await user.click(screen.getByRole('menuitem', { name: 'Merge into…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Merge “Anthem PPO”' });
    expect(within(dialog).getByText(/^Its 12 line items and its 2 category rules move to the category you choose, and “Anthem PPO” is deleted\./)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /^Into/ }));
    // Under their groups' headings: those that come off pay, not earnings or employer-paid.
    const list = screen.getByRole('listbox', { name: 'Paycheck categories' });
    expect(within(list).getAllByRole('group').map((g) => g.getAttribute('aria-labelledby') && document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent)).toEqual([
      'Taxes',
      'Retirement',
      'Health & benefits',
      'Other deductions',
    ]);
    expect(within(list).queryByRole('option', { name: 'Anthem PPO' })).toBeNull();
    await user.click(within(within(list).getByRole('group', { name: 'Health & benefits' })).getByRole('option', { name: 'Medical' }));
    await user.click(within(dialog).getByRole('button', { name: 'Merge and delete' }));
    await waitFor(() => expect(api.calls('POST /paycheck-categories/:uuid/merge')).toHaveLength(1));
    expect(api.calls('POST /paycheck-categories/:uuid/merge')[0]).toMatchObject({ params: { uuid: anthem.uuid }, body: { into_uuid: medical.uuid } });
    expect(toast.success).toHaveBeenCalledWith('Anthem PPO merged into Health & benefits › Medical: 12 line items moved');
  });

  it('merges a group into another with the same effect: its categories move under it', async () => {
    const user = userEvent.setup();
    show({ 'POST /paycheck-categories/:uuid/merge': { merged: true, line_items_moved: 0, rules_moved: 0, categories_moved: 4 } });
    await screen.findByRole('region', { name: 'Other deductions' });
    await openMenu(user, 'More for the group Other deductions');
    await user.click(screen.getByRole('menuitem', { name: 'Merge into…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Merge “Other deductions”' });
    expect(within(dialog).getByText(/^Its 4 categories move under the group you choose, each into its category of the same name if it has one, and “Other deductions” is deleted\./)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('combobox', { name: 'Into' }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['Taxes', 'Retirement', 'Health & benefits']);
    await user.click(screen.getByRole('option', { name: 'Health & benefits' }));
    await user.click(within(dialog).getByRole('button', { name: 'Merge and delete' }));
    await waitFor(() => expect(api.calls('POST /paycheck-categories/:uuid/merge')).toHaveLength(1));
    expect(api.calls('POST /paycheck-categories/:uuid/merge')[0]).toMatchObject({ params: { uuid: groupOf(categories, 'Other deductions').uuid }, body: { into_uuid: health.uuid } });
  });

  it('won’t delete a category line items are filed under, or a group with categories, and says what to do instead', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('region', { name: 'Health & benefits' });
    await openMenu(user, 'More for Health & benefits › Anthem PPO');
    await user.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    let dialog = await screen.findByRole('alertdialog', { name: '“Anthem PPO” can’t be deleted yet' });
    expect(within(dialog).getByText('12 line items are filed under it. Merge it into another category instead: they move there.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'OK' }));

    await openMenu(user, 'More for the group Employer-paid');
    await user.click(screen.getByRole('menuitem', { name: 'Delete group…' }));
    dialog = await screen.findByRole('alertdialog', { name: '“Employer-paid” can’t be deleted yet' });
    expect(within(dialog).getByText(/It has categories: move, merge or delete them first/)).toBeInTheDocument();
    expect(within(dialog).getByText('401(k) match')).toBeInTheDocument();
    expect(api.calls('DELETE /paycheck-categories/:uuid')).toHaveLength(0);
  });

  it('deletes a category nothing is filed under after asking, and words the server’s refusal', async () => {
    const user = userEvent.setup();
    let reply: unknown = { deleted: true };
    show({ 'DELETE /paycheck-categories/:uuid': () => reply });
    await screen.findByRole('region', { name: 'Other deductions' });
    await openMenu(user, 'More for Other deductions › Charity');
    await user.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    let dialog = await screen.findByRole('alertdialog', { name: 'Delete category' });
    expect(within(dialog).getByText('Delete “Other deductions › Charity”? Nothing is filed under it.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.calls('DELETE /paycheck-categories/:uuid')).toHaveLength(1));
    expect(api.calls('DELETE /paycheck-categories/:uuid')[0]?.params.uuid).toBe(categoryAt('Other deductions › Charity').uuid);

    // Filed under since the page loaded: the server refuses, and the page says what to do.
    reply = { status: 409, body: { error: 'in use', code: 'CATEGORY_IN_USE', requestId: 'req-409', line_count: 1, category_count: 0 } };
    await openMenu(user, 'More for Other deductions › Garnishment');
    await user.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    dialog = await screen.findByRole('alertdialog', { name: 'Delete category' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('1 line item is filed under it now. Merge it into another category instead: they move there.'));
  });

  it('restores the defaults after asking, and says what it added and what it left out, and why', async () => {
    const user = userEvent.setup();
    show({
      'POST /paycheck-categories/restore-defaults': {
        groups_added: 1,
        categories_added: 3,
        skipped: [
          { default_key: 'medical', name: 'Medical', reason: 'name_taken' },
          { default_key: 'hsa', name: 'HSA', reason: 'effect_differs' },
        ],
      },
    });
    await screen.findByRole('region', { name: 'Taxes' });
    await user.click(screen.getByRole('button', { name: 'Restore defaults' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Restore the default categories?' });
    expect(within(dialog).getByText(/Nothing here changes/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Restore defaults' }));
    await waitFor(() => expect(api.calls('POST /paycheck-categories/restore-defaults')).toHaveLength(1));
    const notice = (await screen.findByText('Defaults restored')).closest('[role="note"]') as HTMLElement;
    expect(notice).toHaveTextContent('Added 1 group and 3 categories.');
    expect(notice).toHaveTextContent('“Medical”: another of that name is there already.');
    expect(notice).toHaveTextContent('“HSA”: its group’s effect on pay isn’t the default’s any more.');
    expect(toast.success).toHaveBeenCalledWith('Added 1 group and 3 categories.');
  });
});
