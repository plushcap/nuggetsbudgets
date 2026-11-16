import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { Route, Routes } from 'react-router-dom';
import CategoriesPage from '../CategoriesPage';

const createCategory = vi.fn().mockResolvedValue({});
const updateCategory = vi.fn().mockResolvedValue({});
const deleteCategory = vi.fn().mockResolvedValue({});
const refetchCategories = vi.fn();

// Stable reference so EditCategoryPage's seed effect (deps include the derived
// category) doesn't re-fire every render and loop.
const category = {
  id: 1,
  uuid: 'cat-1',
  name: 'Food',
  description: 'groceries',
  priority: 'Essential',
  notes: 'weekly',
  icon: 'Tag',
};
const empty = { id: 2, uuid: 'cat-2', name: 'Unused', description: null, priority: 'Undefined', notes: null, icon: 'Tag' };
const categories = [category, empty];
// The ledger's budget items: two in Food, none in Unused, one in no category.
const budgetItems = [{ id: 10, category_id: 1 }, { id: 11, category_id: 1 }, { id: 12, category_id: null }];

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  return {
    ...actual,
    useCategoriesQuery: () => ({ data: categories, isLoading: false, refetch: refetchCategories }),
    useCreateCategoryMutation: () => ({ mutateAsync: createCategory, isPending: false }),
    useUpdateCategoryMutation: () => ({ mutateAsync: updateCategory, isPending: false }),
    useDeleteCategoryMutation: () => ({ mutateAsync: deleteCategory, isPending: false }),
    useBudgetItemsQuery: () => ({ data: budgetItems }),
  };
});

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});
const toastError = vi.hoisted(() => vi.fn());
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: toastError } }));

// Radix menus open on pointer events jsdom doesn't have.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const renderAt = (route: string) =>
  renderWithProviders(<Theme><CategoriesPage /></Theme>, { route });

describe('CategoriesPage forms (react-hook-form)', () => {
  beforeEach(() => { createCategory.mockClear(); updateCategory.mockClear(); deleteCategory.mockClear(); navigate.mockClear(); refetchCategories.mockClear(); toastError.mockClear(); });

  it('creates a category from the add form', async () => {
    renderAt('/add');
    await userEvent.type(screen.getByPlaceholderText(/enter category name/i), 'Utilities');
    await userEvent.click(screen.getAllByRole('button', { name: /create category/i })[0]);
    await waitFor(() => expect(createCategory).toHaveBeenCalledTimes(1));
    expect(createCategory.mock.calls[0][0].name).toBe('Utilities');
    expect(navigate).toHaveBeenCalledWith('/categories');
  });

  it('opens a category from a link in its row, which the keyboard reaches', async () => {
    renderAt('/');
    const link = await screen.findByRole('link', { name: 'Food' });
    expect(link).toHaveAttribute('href', '/categories/cat-1/edit');
    expect(screen.getByRole('link', { name: 'Edit Food' })).toHaveAttribute('href', '/categories/cat-1/edit');
  });

  it('shows the add and edit forms as dialogs over the list', async () => {
    renderAt('/add');
    const dialog = await screen.findByRole('dialog', { name: 'Add category' });
    expect(within(dialog).getByPlaceholderText(/enter category name/i)).toBeInTheDocument();
    // The list is still the page behind it.
    expect(screen.getByRole('heading', { level: 1, hidden: true, name: 'Budget categories' })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(navigate).toHaveBeenCalledWith('/categories');
  });

  it('counts the budget items in each category', async () => {
    renderAt('/');
    expect(within(await screen.findByRole('row', { name: /Food/ })).getByLabelText('2 budget items')).toHaveTextContent('2');
    expect(within(screen.getByRole('row', { name: /Unused/ })).getByLabelText('0 budget items')).toHaveTextContent('0');
  });

  const openDeleteFor = async (name: string) => {
    await userEvent.click(await screen.findByRole('button', { name: `More for ${name}` }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    return screen.findByRole('alertdialog', { name: `Delete “${name}”?` });
  };

  it('asks where the items of a category in use go, and says how many move', async () => {
    renderAt('/');
    const dialog = await openDeleteFor('Food');
    expect(within(dialog).getByText(/2 budget items are in “Food”/)).toBeInTheDocument();
    // Nothing is chosen yet: the delete waits for a category.
    expect(within(dialog).getByRole('radio', { name: 'Another category' })).toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Move 2 budget items and delete' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(deleteCategory).not.toHaveBeenCalled();
  });

  it('moves the items to the category chosen, from the others only, in the delete itself', async () => {
    renderAt('/');
    const dialog = await openDeleteFor('Food');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Category to move them to' }));
    // The category being deleted isn't offered.
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Unused']);
    await userEvent.click(options[0]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move 2 budget items to Unused and delete' }));
    await waitFor(() => expect(deleteCategory).toHaveBeenCalledWith({ uuid: 'cat-1', moveTo: 'cat-2' }));
    expect(deleteCategory).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(navigate).toHaveBeenCalledWith('/categories');
  });

  it('leaves the items without a category when that is chosen', async () => {
    renderAt('/');
    const dialog = await openDeleteFor('Food');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'No category' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete and leave 2 budget items without a category' }));
    await waitFor(() => expect(deleteCategory).toHaveBeenCalledWith({ uuid: 'cat-1', moveTo: 'none' }));
  });

  it('keeps the dialog open, with nothing deleted, when the server refuses the move', async () => {
    deleteCategory.mockRejectedValueOnce(new Error('refused'));
    renderAt('/');
    const dialog = await openDeleteFor('Food');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'No category' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete and leave 2 budget items without a category' }));
    await waitFor(() => expect(deleteCategory).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('alertdialog', { name: 'Delete “Food”?' })).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('says so, and fetches the categories again, when the category chosen was deleted meanwhile', async () => {
    const reason = "The category chosen to move them to isn't there any more: choose another category, or none.";
    deleteCategory.mockRejectedValueOnce(Object.assign(new Error(reason), { status: 400, code: 'INVALID_REFERENCE' }));
    renderAt('/');
    const dialog = await openDeleteFor('Food');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Category to move them to' }));
    await userEvent.click((await screen.findAllByRole('option'))[0]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move 2 budget items to Unused and delete' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(reason));
    expect(refetchCategories).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alertdialog', { name: 'Delete “Food”?' })).toBeInTheDocument();
  });

  it('says a category is in use when the server refuses an unconfirmed delete with 409', async () => {
    deleteCategory.mockRejectedValueOnce(Object.assign(new Error('Cannot delete category that is assigned to budget items'), { status: 409, code: 'CONFLICT' }));
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'More for Unused' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('This category is in use and cannot be deleted.'));
  });

  it('deletes an empty category from its menu, once confirmed', async () => {
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'More for Unused' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteCategory).toHaveBeenCalledWith({ uuid: 'cat-2' }));
  });

  it('deletes from the edit dialog too', async () => {
    renderAt('/cat-2/edit');
    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('alertdialog');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteCategory).toHaveBeenCalledWith({ uuid: 'cat-2' }));
    expect(navigate).toHaveBeenCalledWith('/categories');
  });

  it('keeps its links under Settings when it is opened there', async () => {
    renderWithProviders(
      <Theme>
        <Routes>
          <Route path="/settings/categories/*" element={<CategoriesPage />} />
        </Routes>
      </Theme>,
      { route: '/settings/categories' },
    );
    expect(await screen.findByRole('link', { name: 'Food' })).toHaveAttribute('href', '/settings/categories/cat-1/edit');
  });

  it('blocks the add form when the name is empty', async () => {
    renderAt('/add');
    await userEvent.click(screen.getAllByRole('button', { name: /create category/i })[0]);
    expect(await screen.findByText(/name and icon are required/i)).toBeInTheDocument();
    expect(createCategory).not.toHaveBeenCalled();
  });

  it('seeds the edit form from the loaded category and saves edits', async () => {
    renderAt('/cat-1/edit');
    const nameInput = await screen.findByDisplayValue('Food');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Dining');
    await userEvent.click(screen.getAllByRole('button', { name: /save changes/i })[0]);
    await waitFor(() => expect(updateCategory).toHaveBeenCalledTimes(1));
    const arg = updateCategory.mock.calls[0][0];
    expect(arg.uuid).toBe('cat-1');
    expect(arg.data.name).toBe('Dining');
    expect(navigate).toHaveBeenCalledWith('/categories');
  });
});
