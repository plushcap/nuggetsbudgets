import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { detailNode, ownTypeNode, tree } from '../../test/paycheckFixtures';
import PaycheckCategoriesPage from '../PaycheckCategoriesPage';

/**
 * Settings → Paycheck categories: the tree by group, built-in types marked and kept as they are,
 * details under their types. Ledger admins change it (add, edit, move, merge, delete within the
 * tree's rules); members see it read-only.
 */

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() }, toast: { success: vi.fn(), error: vi.fn() } }));
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const role = vi.hoisted(() => ({ tenantRole: 'admin' as 'admin' | 'member', orgRole: 'member', isDeploymentAdmin: false }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => role }));

const anthem = detailNode(1, 'medical', 'Anthem PPO', { line_count: 12 });
const ohio = detailNode(2, 'state_income_tax', 'Ohio');
const tuition = ownTypeNode(3, 'other_deductions', 'Tuition plan', { tax_treatment: 'after_tax', effective_treatment: 'after_tax' });
const categories = tree(anthem, ohio, tuition);

let api: ReturnType<typeof mockApi>;
const show = (routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({ 'GET /settings/general': [], 'GET /paycheck-categories': categories, ...routes });
  return renderWithProviders(<Theme><PaycheckCategoriesPage /></Theme>);
};
const rowOf = (group: string, name: string) => within(screen.getByRole('region', { name: group })).getByRole('row', { name: new RegExp(name) });
const menuFor = async (path: string) => {
  await userEvent.click(screen.getByRole('button', { name: `More for ${path}` }));
  return screen.findByRole('menu');
};

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
  role.tenantRole = 'admin';
});

describe('Paycheck categories', () => {
  it('lists the tree by group, built-in types marked, details under their types with their treatment', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Paycheck categories' })).toBeInTheDocument();
    await screen.findByRole('region', { name: 'Earnings' });
    for (const group of ['Earnings', 'Taxes', 'Retirement', 'Health & benefits', 'Other deductions', 'Employer-paid']) {
      expect(screen.getByRole('region', { name: group })).toBeInTheDocument();
    }
    expect(within(rowOf('Retirement', 'Roth 401')).getByText('Built-in')).toBeInTheDocument();
    expect(rowOf('Retirement', 'Roth 401')).toHaveTextContent('After-tax, fixed');
    // A detail takes its type's treatment unless it sets its own.
    expect(rowOf('Health & benefits', 'Anthem PPO')).toHaveTextContent('Pre-tax (its category’s)');
    expect(within(rowOf('Health & benefits', 'Anthem PPO')).getByLabelText('12 lines')).toHaveTextContent('12');
    // Taxes have no treatment.
    expect(rowOf('Taxes', 'Ohio')).toHaveTextContent('—');
  });

  it('offers a built-in type only a detail under it, and the ledger’s own the rest', async () => {
    show();
    await screen.findByRole('region', { name: 'Taxes' });
    let menu = await menuFor('Taxes › Federal income tax');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Add subcategory']);
    await userEvent.keyboard('{Escape}');
    menu = await menuFor('Other deductions › Tuition plan');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Add subcategory', 'Edit…', 'Merge into…', 'Delete…']);
    await userEvent.keyboard('{Escape}');
    menu = await menuFor('Taxes › State income tax › Ohio');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Edit…', 'Move to…', 'Merge into…', 'Delete…']);
  });

  it('adds a detail under a built-in type, inheriting its treatment unless one is chosen', async () => {
    const user = userEvent.setup();
    show({ 'POST /paycheck-categories': { status: 201, body: {} } });
    await screen.findByRole('region', { name: 'Health & benefits' });
    await menuFor('Health & benefits › Dental');
    await user.click(screen.getByRole('menuitem', { name: 'Add subcategory' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a subcategory under Dental' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Delta Dental');
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }));
    await waitFor(() => expect(api.calls('POST /paycheck-categories')).toHaveLength(1));
    expect(api.calls('POST /paycheck-categories')[0]?.body).toEqual({ name: 'Delta Dental', parent_type_key: 'dental', tax_treatment: null });
  });

  it('adds a type of its own, which needs a treatment in a deduction group', async () => {
    const user = userEvent.setup();
    show({ 'POST /paycheck-categories': { status: 201, body: {} } });
    await screen.findByRole('region', { name: 'Taxes' });
    await user.click(screen.getByRole('button', { name: 'Add category' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a paycheck category' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Parking');
    await user.click(within(dialog).getByRole('combobox', { name: /^Group/ }));
    await user.click(await screen.findByRole('option', { name: 'Other deductions' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }));
    expect(await within(dialog).findByText('Choose whether it comes off before income tax or after.')).toBeInTheDocument();
    expect(api.calls('POST /paycheck-categories')).toHaveLength(0);
    await user.click(within(dialog).getByRole('combobox', { name: /^Treatment/ }));
    await user.click(await screen.findByRole('option', { name: /^Pre-tax/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }));
    await waitFor(() => expect(api.calls('POST /paycheck-categories')).toHaveLength(1));
    expect(api.calls('POST /paycheck-categories')[0]?.body).toEqual({ name: 'Parking', line_group: 'other_deductions', tax_treatment: 'pre_tax' });
  });

  it('won’t delete a category lines are filed under, and points to merging it', async () => {
    show();
    await screen.findByRole('region', { name: 'Health & benefits' });
    await menuFor('Health & benefits › Medical › Anthem PPO');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    const dialog = await screen.findByRole('alertdialog', { name: '“Anthem PPO” can’t be deleted yet' });
    expect(within(dialog).getByText(/12 lines are filed under it\. Merge it into another category of its group instead/)).toBeInTheDocument();
  });

  it('merges a category into another of its group only', async () => {
    const user = userEvent.setup();
    show({ 'POST /paycheck-categories/:uuid/merge': { status: 200, body: {} } });
    await screen.findByRole('region', { name: 'Health & benefits' });
    await menuFor('Health & benefits › Medical › Anthem PPO');
    await user.click(screen.getByRole('menuitem', { name: 'Merge into…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Merge “Anthem PPO”' });
    await user.click(within(dialog).getByRole('button', { name: /^Into/ }));
    const options = screen.getAllByRole('option').map((option) => option.textContent);
    expect(options.every((option) => option?.startsWith('Health & benefits'))).toBe(true);
    expect(options).not.toContain('Health & benefits › Medical › Anthem PPO');
    await user.click(screen.getByRole('option', { name: 'Health & benefits › Medical' }));
    await user.click(within(dialog).getByRole('button', { name: 'Merge and delete' }));
    await waitFor(() => expect(api.calls('POST /paycheck-categories/:uuid/merge')).toHaveLength(1));
    expect(api.calls('POST /paycheck-categories/:uuid/merge')[0]).toMatchObject({ params: { uuid: anthem.uuid }, body: { type_key: 'medical' } });
  });

  it('says so plainly when the category merged has no lines', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('region', { name: 'Taxes' });
    await menuFor('Taxes › State income tax › Ohio');
    await user.click(screen.getByRole('menuitem', { name: 'Merge into…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Merge “Ohio”' });
    expect(within(dialog).getByText(/^It has no lines filed under it\. Its category rules move to the category you choose/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/0 lines/)).toBeNull();
  });

  it('won’t merge a category that has subcategories, and names them', async () => {
    const user = userEvent.setup();
    const spring = { ...ownTypeNode(4, 'other_deductions', 'Spring term'), level: 'detail' as const, parent: { key: null, uuid: tuition.uuid }, path: 'Other deductions › Tuition plan › Spring term' };
    show({ 'GET /paycheck-categories': tree(anthem, ohio, tuition, spring) });
    await screen.findByRole('region', { name: 'Other deductions' });
    await menuFor('Other deductions › Tuition plan');
    await user.click(screen.getByRole('menuitem', { name: 'Merge into…' }));
    const refusal = await screen.findByRole('alertdialog', { name: '“Tuition plan” can’t be merged yet' });
    expect(within(refusal).getByText(/It has subcategories/)).toBeInTheDocument();
    expect(within(refusal).getByText('Spring term')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Merge “Tuition plan”' })).toBeNull();
  });

  it('words the server’s refusals of a move in the page’s own terms', async () => {
    const user = userEvent.setup();
    show({ 'PUT /paycheck-categories/:uuid': { status: 400, body: { error: 'A detail goes under a type', code: 'CATEGORY_TREATMENT_FIXED', requestId: 'req-400' } } });
    await screen.findByRole('region', { name: 'Taxes' });
    await menuFor('Taxes › State income tax › Ohio');
    await user.click(screen.getByRole('menuitem', { name: 'Move to…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move “Ohio”' });
    expect(within(dialog).getByText(/^Choose the category to put it under, in Taxes\./)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('combobox', { name: 'Under' }));
    await user.click(await screen.findByRole('option', { name: 'Local income tax' }));
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Its category fixes the treatment: a subcategory under it can’t set another.'));
  });

  it('says why a rename was refused', async () => {
    const user = userEvent.setup();
    show({ 'PUT /paycheck-categories/:uuid': apiError(409, 'A category here has that name', 'CATEGORY_NAME_TAKEN') });
    await screen.findByRole('region', { name: 'Taxes' });
    await menuFor('Taxes › State income tax › Ohio');
    await user.click(screen.getByRole('menuitem', { name: 'Edit…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Ohio' });
    await user.clear(within(dialog).getByLabelText(/^Name/));
    await user.type(within(dialog).getByLabelText(/^Name/), 'Indiana');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('Another category here has this name.')).toBeInTheDocument();
    expect(api.calls('PUT /paycheck-categories/:uuid')[0]?.body).toEqual({ name: 'Indiana' });
  });

  it('is read-only for a member', async () => {
    role.tenantRole = 'member';
    show();
    await screen.findByRole('region', { name: 'Taxes' });
    expect(screen.queryByRole('button', { name: 'Add category' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^More for/ })).toBeNull();
    expect(screen.getByText(/Only ledger admins can change the categories\./)).toBeInTheDocument();
  });
});
