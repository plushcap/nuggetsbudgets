import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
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
// In the server's order: depth first, each category by name. Two budget items in Food, none in
// Unused, one in Home › Utilities. Income is the income side; its Interest goes to Food.
const category = {
  id: 1,
  uuid: 'cat-1',
  name: 'Food',
  description: 'groceries',
  notes: 'weekly',
  icon: 'Tag',
  parent_uuid: null,
  level: 1,
  designation: 'expense',
  side: 'expense',
  goes_to_uuid: null,
  budget_item_count: 2,
};
const top = (fields: { id: number; uuid: string; name: string; designation?: string; icon?: string }) => ({
  description: null, notes: null, icon: 'Tag', parent_uuid: null, level: 1, designation: 'expense', side: fields.designation ?? 'expense', goes_to_uuid: null, budget_item_count: 0, ...fields,
});
const under = (fields: { id: number; uuid: string; name: string; parent_uuid: string; level?: number; side?: string; goes_to_uuid?: string | null; description?: string | null; icon?: string; budget_item_count?: number }) => ({
  description: null, notes: null, icon: 'Tag', level: 2, designation: null, side: 'expense', goes_to_uuid: null, budget_item_count: 0, ...fields,
});
const home = top({ id: 3, uuid: 'cat-3', name: 'Home', icon: 'Home' });
const utilities = under({ id: 4, uuid: 'cat-4', name: 'Utilities', description: 'power, water', icon: 'Zap', parent_uuid: 'cat-3', budget_item_count: 1 });
const income = top({ id: 5, uuid: 'cat-5', name: 'Income', designation: 'income' });
const interest = under({ id: 6, uuid: 'cat-6', name: 'Interest', parent_uuid: 'cat-5', side: 'income', goes_to_uuid: 'cat-1' });
const empty = top({ id: 2, uuid: 'cat-2', name: 'Unused' });
let categories: unknown[] = [category, home, utilities, income, interest, empty];

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  return {
    ...actual,
    useCategoriesQuery: () => ({ data: categories, isLoading: false, refetch: refetchCategories }),
    useCreateCategoryMutation: () => ({ mutateAsync: createCategory, isPending: false }),
    useUpdateCategoryMutation: () => ({ mutateAsync: updateCategory, isPending: false }),
    useDeleteCategoryMutation: () => ({ mutateAsync: deleteCategory, isPending: false }),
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

/** A category's row, by its link (named by its path below the top level). */
const categoryRow = async (name: string) => (await screen.findByRole('link', { name })).closest('tr') as HTMLElement;
const rowOf = categoryRow;

const renderAt = (route: string) =>
  renderWithProviders(<Theme><CategoriesPage /></Theme>, { route });

describe('CategoriesPage forms (react-hook-form)', () => {
  beforeEach(() => {
    categories = [category, home, utilities, income, interest, empty];
    createCategory.mockClear(); updateCategory.mockClear(); deleteCategory.mockClear(); navigate.mockClear(); refetchCategories.mockClear(); toastError.mockClear();
  });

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
    expect(screen.getByRole('heading', { level: 1, hidden: true, name: 'Categories' })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(navigate).toHaveBeenCalledWith('/categories');
  });

  it('counts the budget items in each category', async () => {
    renderAt('/');
    expect(within(await categoryRow('Food')).getByLabelText('2 budget items')).toHaveTextContent('2');
    expect(within(await categoryRow('Unused')).getByLabelText('0 budget items')).toHaveTextContent('0');
    expect(within(await categoryRow('Home › Utilities')).getByLabelText('1 budget item')).toHaveTextContent('1');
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
    expect(options.map((option) => option.textContent)).toEqual(['Home', 'Home › Utilities', 'Income', 'Income › Interest', 'Unused']);
    await userEvent.click(screen.getByRole('option', { name: 'Unused' }));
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
    await userEvent.click(await screen.findByRole('option', { name: 'Unused' }));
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

  describe('subcategories', () => {
    it('lists each category under its parent, named by its path', async () => {
      renderAt('/');
      const table = await screen.findByRole('region', { name: 'Categories' });
      // Each row's own link (its edit icon is named "Edit …"), in the server's order.
      const names = within(table)
        .getAllByRole('link')
        .map((link) => link.getAttribute('aria-label') ?? link.textContent)
        .filter((name) => !name?.startsWith('Edit '));
      expect(names).toEqual(['Food', 'Home', 'Home › Utilities', 'Income', 'Income › Interest', 'Unused']);
      expect(within(await categoryRow('Home')).getByText('1 subcategory')).toBeInTheDocument();
    });

    it('keeps a matching subcategory under its parent when searching', async () => {
      renderAt('/');
      await userEvent.type(await screen.findByRole('searchbox', { name: 'Search categories' }), 'water');
      expect(screen.getByRole('link', { name: 'Home' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Home › Utilities' })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Food' })).toBeNull();
    });

    it('offers Add subcategory down to the third level, and not on the fourth', async () => {
      const water = under({ id: 7, uuid: 'cat-7', name: 'Water', parent_uuid: 'cat-4', level: 3 });
      const bottled = under({ id: 8, uuid: 'cat-8', name: 'Bottled', parent_uuid: 'cat-7', level: 4 });
      categories = [category, home, utilities, water, bottled, empty];
      renderAt('/');
      await userEvent.click(await screen.findByRole('button', { name: 'More for Home' }));
      expect(await screen.findByRole('menuitem', { name: 'Add subcategory' })).toHaveAttribute('href', '/categories/add?parent=cat-3');
      await userEvent.keyboard('{Escape}');
      await userEvent.click(await screen.findByRole('button', { name: 'More for Home › Utilities › Water' }));
      expect(await screen.findByRole('menuitem', { name: 'Add subcategory' })).toHaveAttribute('href', '/categories/add?parent=cat-7');
      await userEvent.keyboard('{Escape}');
      await userEvent.click(await screen.findByRole('button', { name: 'More for Home › Utilities › Water › Bottled' }));
      await screen.findByRole('menuitem', { name: 'Move to…' });
      expect(screen.queryByRole('menuitem', { name: 'Add subcategory' })).toBeNull();
    });

    it('adds a subcategory under the parent the address names, with no designation of its own', async () => {
      renderAt('/add?parent=cat-4');
      const dialog = await screen.findByRole('dialog', { name: 'Add a subcategory of Home › Utilities' });
      // Below the top it shares its top-level category's side: no designation to choose.
      expect(within(dialog).queryByRole('radio', { name: 'Income' })).toBeNull();
      expect(within(dialog).getByText(/Under Home › Utilities: it is Expense/)).toBeInTheDocument();
      await userEvent.type(within(dialog).getByPlaceholderText(/enter category name/i), 'Water');
      await userEvent.click(within(dialog).getByRole('button', { name: /create category/i }));
      await waitFor(() => expect(createCategory).toHaveBeenCalledTimes(1));
      expect(createCategory.mock.calls[0][0]).toMatchObject({ name: 'Water', parent_uuid: 'cat-4', goes_to_uuid: null });
      expect(createCategory.mock.calls[0][0]).not.toHaveProperty('designation');
    });

    it('creates a top-level category with the designation chosen', async () => {
      renderAt('/add');
      const dialog = await screen.findByRole('dialog', { name: 'Add category' });
      await userEvent.type(within(dialog).getByPlaceholderText(/enter category name/i), 'Transfers');
      await userEvent.click(within(dialog).getByRole('radio', { name: 'Other' }));
      expect(within(dialog).getByText(/Left out of the money flow/)).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: /create category/i }));
      await waitFor(() => expect(createCategory).toHaveBeenCalledTimes(1));
      expect(createCategory.mock.calls[0][0]).toMatchObject({ name: 'Transfers', parent_uuid: null, designation: 'other', goes_to_uuid: null });
    });

    it('creates a top-level category as Expense unless another is chosen', async () => {
      renderAt('/add');
      await userEvent.type(await screen.findByPlaceholderText(/enter category name/i), 'Travel');
      await userEvent.click(screen.getAllByRole('button', { name: /create category/i })[0]);
      await waitFor(() => expect(createCategory).toHaveBeenCalledTimes(1));
      expect(createCategory.mock.calls[0][0]).toMatchObject({ name: 'Travel', parent_uuid: null, designation: 'expense' });
    });

    it('shows each top-level category’s designation, and where an income one’s money goes', async () => {
      renderAt('/');
      expect(within(await categoryRow('Food')).getByText('Expense')).toBeInTheDocument();
      expect(within(await categoryRow('Income')).getAllByText('Income')).toHaveLength(2);
      expect(within(await categoryRow('Income › Interest')).getByText('Money goes to Food')).toBeInTheDocument();
      // A subcategory shares its top-level category's: no badge of its own.
      expect(within(await categoryRow('Home › Utilities')).queryByText('Expense')).toBeNull();
    });

    it("offers an income category's money only to expense categories, and saves it", async () => {
      renderAt('/cat-6/edit');
      const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
      expect(within(dialog).getByRole('button', { name: /Selected category: Food/ })).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: /Selected category: Food/ }));
      const listed = within(screen.getByRole('listbox', { name: 'Categories' })).getAllByRole('option').map((option) => option.textContent);
      expect(listed).toEqual(['Nowhere else', 'Food', 'Home', 'Home › Utilities', 'Unused']);
      await userEvent.click(screen.getByRole('option', { name: 'Home › Utilities' }));
      await userEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
      await waitFor(() => expect(updateCategory).toHaveBeenCalledTimes(1));
      expect(updateCategory.mock.calls[0][0]).toMatchObject({ uuid: 'cat-6', data: { parent_uuid: 'cat-5', goes_to_uuid: 'cat-4' } });
      expect(updateCategory.mock.calls[0][0].data).not.toHaveProperty('designation');
    });

    it('offers no new "Money goes to" on a category with others under it: it counts only its own money', async () => {
      // Home has Utilities under it.
      renderAt('/cat-3/edit');
      const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
      await userEvent.click(within(dialog).getByRole('radio', { name: 'Income' }));
      expect(within(dialog).queryByText('Money goes to')).toBeNull();
    });

    it('keeps the "Money goes to" a category had before others went under it, which can only be cleared', async () => {
      categories = [category, home, utilities, { ...income, goes_to_uuid: 'cat-1' }, interest, empty];
      renderAt('/cat-5/edit');
      const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
      expect(within(dialog).getByText(/Only this category’s own transactions go there, not the ones under it/)).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: /Selected category: Food/ }));
      const listed = within(screen.getByRole('listbox', { name: 'Categories' })).getAllByRole('option').map((option) => option.textContent);
      expect(listed).toEqual(['Nowhere else', 'Food']);
      await userEvent.click(screen.getByRole('option', { name: 'Nowhere else' }));
      await userEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
      await waitFor(() => expect(updateCategory).toHaveBeenCalledTimes(1));
      expect(updateCategory.mock.calls[0][0]).toMatchObject({ uuid: 'cat-5', data: { goes_to_uuid: null } });
    });

    it('offers no "Money goes to" on an expense category', async () => {
      renderAt('/cat-1/edit');
      const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
      expect(within(dialog).queryByText('Money goes to')).toBeNull();
      await userEvent.click(within(dialog).getByRole('radio', { name: 'Income' }));
      expect(within(dialog).getByText('Money goes to')).toBeInTheDocument();
    });

    it('offers as parents the places it may go, by path, not the category itself', async () => {
      renderAt('/cat-1/edit');
      const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
      await userEvent.click(within(dialog).getByRole('combobox', { name: 'Under' }));
      const options = await screen.findAllByRole('option');
      expect(options.map((option) => option.textContent)).toEqual(['Top level (no parent)', 'Home', 'Home › Utilities', 'Income', 'Income › Interest', 'Unused']);
      await userEvent.click(screen.getByRole('option', { name: 'Home › Utilities' }));
      await userEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
      await waitFor(() => expect(updateCategory).toHaveBeenCalledTimes(1));
      expect(updateCategory.mock.calls[0][0]).toMatchObject({ uuid: 'cat-1', data: { name: 'Food', parent_uuid: 'cat-4' } });
      expect(updateCategory.mock.calls[0][0].data).not.toHaveProperty('designation');
    });

    it('asks before an edit puts the category on another side, and saves nothing when told not to', async () => {
      renderAt('/cat-2/edit');
      const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
      await userEvent.click(within(dialog).getByRole('combobox', { name: 'Under' }));
      await userEvent.click(await screen.findByRole('option', { name: 'Income' }));
      await userEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
      const confirm = await screen.findByRole('alertdialog', { name: 'Make “Unused” Income?' });
      expect(within(confirm).getByText(/Under “Income”, “Unused” becomes Income rather than Expense: money in, on the left of the money flow/)).toBeInTheDocument();
      await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
      expect(updateCategory).not.toHaveBeenCalled();
      await userEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
      await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Make it Income' }));
      await waitFor(() => expect(updateCategory).toHaveBeenCalledTimes(1));
      expect(updateCategory.mock.calls[0][0]).toMatchObject({ uuid: 'cat-2', data: { parent_uuid: 'cat-5' } });
    });

    it('moves a subcategory to the top level from Move to…, sending its other fields as they are', async () => {
      renderAt('/');
      await userEvent.click(await screen.findByRole('button', { name: 'More for Home › Utilities' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Move to…' }));
      const dialog = await screen.findByRole('dialog', { name: 'Move “Utilities”' });
      await userEvent.click(within(dialog).getByRole('combobox', { name: 'Under' }));
      await userEvent.click(await screen.findByRole('option', { name: 'Top level (no parent)' }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Move category' }));
      await waitFor(() => expect(updateCategory).toHaveBeenCalledTimes(1));
      expect(updateCategory.mock.calls[0][0]).toEqual({
        uuid: 'cat-4',
        data: { name: 'Utilities', icon: 'Zap', description: 'power, water', notes: null, parent_uuid: null },
      });
    });

    it('offers Move to… only the places a branch may go, and moves it whole', async () => {
      const water = under({ id: 7, uuid: 'cat-7', name: 'Water', parent_uuid: 'cat-4', level: 3 });
      categories = [category, home, utilities, water, income, interest, empty];
      renderAt('/');
      await userEvent.click(await screen.findByRole('button', { name: 'Move Home › Utilities' }));
      const dialog = await screen.findByRole('dialog', { name: 'Move “Utilities”' });
      expect(within(dialog).getByText(/The 1 category below it move with it/)).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('combobox', { name: 'Under' }));
      // Not itself or Water below it; two levels with Water, so nothing below the top level but its own parent's.
      const options = (await screen.findAllByRole('option')).map((option) => option.textContent);
      expect(options).toEqual(['Top level (no parent)', 'Food', 'Home', 'Income', 'Income › Interest', 'Unused']);
      await userEvent.click(screen.getByRole('option', { name: 'Food' }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Move category' }));
      await waitFor(() => expect(updateCategory).toHaveBeenCalledWith({ uuid: 'cat-4', data: expect.objectContaining({ parent_uuid: 'cat-1' }) }));
    });

    it('says in Move to… when the move changes its side, and moves it on the one click', async () => {
      renderAt('/');
      await userEvent.click(await screen.findByRole('button', { name: 'Move Home' }));
      const dialog = await screen.findByRole('dialog', { name: 'Move “Home”' });
      await userEvent.click(within(dialog).getByRole('combobox', { name: 'Under' }));
      await userEvent.click(await screen.findByRole('option', { name: 'Income' }));
      expect(within(dialog).getByText(/Under “Income” it and the 1 category below it become Income rather than Expense/)).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Move and make it Income' }));
      await waitFor(() => expect(updateCategory).toHaveBeenCalledWith({ uuid: 'cat-3', data: expect.objectContaining({ parent_uuid: 'cat-5' }) }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it("shows the server's reason when it refuses a move, and fetches the categories again", async () => {
      updateCategory.mockRejectedValueOnce(
        Object.assign(new Error('Categories go 4 levels deep, and this one would go deeper there.'), { status: 409, code: 'CATEGORY_TOO_DEEP' }),
      );
      renderAt('/');
      await userEvent.click(await screen.findByRole('button', { name: 'Move Unused' }));
      const dialog = await screen.findByRole('dialog', { name: 'Move “Unused”' });
      await userEvent.click(within(dialog).getByRole('combobox', { name: 'Under' }));
      await userEvent.click(await screen.findByRole('option', { name: 'Food' }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Move category' }));
      await waitFor(() => expect(toastError).toHaveBeenCalledWith('Categories go 4 levels deep, and this one would go deeper there.'));
      expect(refetchCategories).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('dialog', { name: 'Move “Unused”' })).toBeInTheDocument();
    });

    it("won't delete a category with subcategories: it says to move or delete them first", async () => {
      renderAt('/');
      await userEvent.click(await screen.findByRole('button', { name: 'More for Home' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
      const dialog = await screen.findByRole('alertdialog', { name: '“Home” has subcategories' });
      expect(within(dialog).getByText(/can’t be deleted/)).toBeInTheDocument();
      expect(within(dialog).getByText('Utilities')).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
      expect(deleteCategory).not.toHaveBeenCalled();
    });

    it('offers the subcategory by its path where a deleted category’s items may go', async () => {
      renderAt('/');
      const dialog = await openDeleteFor('Food');
      await userEvent.click(within(dialog).getByRole('combobox', { name: 'Category to move them to' }));
      await userEvent.click(await screen.findByRole('option', { name: 'Home › Utilities' }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Move 2 budget items to Home › Utilities and delete' }));
      await waitFor(() => expect(deleteCategory).toHaveBeenCalledWith({ uuid: 'cat-1', moveTo: 'cat-4' }));
    });
  });

  describe('drag and drop', () => {
    const dataTransfer = () => ({ effectAllowed: '', dropEffect: '', setData: vi.fn() });

    it('puts a category dropped on another under it, with no question on the same side', async () => {
      renderAt('/');
      const drag = dataTransfer();
      fireEvent.dragStart(await rowOf('Unused'), { dataTransfer: drag });
      fireEvent.dragOver(await rowOf('Home'), { dataTransfer: drag });
      fireEvent.drop(await rowOf('Home'), { dataTransfer: drag });
      await waitFor(() => expect(updateCategory).toHaveBeenCalledWith({ uuid: 'cat-2', data: expect.objectContaining({ parent_uuid: 'cat-3' }) }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('takes a drag over only where the category may go', async () => {
      renderAt('/');
      const drag = dataTransfer();
      fireEvent.dragStart(await rowOf('Home'), { dataTransfer: drag });
      // fireEvent answers false when the handler took the event (preventDefault): a drop is allowed there.
      expect(fireEvent.dragOver(await rowOf('Unused'), { dataTransfer: drag })).toBe(false);
      expect(drag.dropEffect).toBe('move');
      expect(fireEvent.dragOver(await rowOf('Home › Utilities'), { dataTransfer: drag })).toBe(true);
      expect(drag.dropEffect).toBe('none');
      // Already top-level: the headings take no drop.
      expect(fireEvent.dragOver(screen.getAllByRole('row')[0] as HTMLElement, { dataTransfer: drag })).toBe(true);
    });

    it('makes a category dropped on the column headings top-level', async () => {
      renderAt('/');
      const drag = dataTransfer();
      fireEvent.dragStart(await rowOf('Home › Utilities'), { dataTransfer: drag });
      const zone = await screen.findByText('Drop here to make “Utilities” top-level, or on a category to put it under that one');
      fireEvent.drop(zone, { dataTransfer: drag });
      await waitFor(() => expect(updateCategory).toHaveBeenCalledWith({ uuid: 'cat-4', data: expect.objectContaining({ parent_uuid: null }) }));
    });

    it('refuses a drop under itself or below itself, saying why, and sends nothing', async () => {
      renderAt('/');
      const drag = dataTransfer();
      fireEvent.dragStart(await rowOf('Home'), { dataTransfer: drag });
      fireEvent.dragOver(await rowOf('Home › Utilities'), { dataTransfer: drag });
      // The headings say why while it is over the row it can't go under.
      expect(screen.getByText('A category can’t go under one of the categories below it.')).toBeInTheDocument();
      fireEvent.drop(await rowOf('Home › Utilities'), { dataTransfer: drag });
      await waitFor(() => expect(toastError).toHaveBeenCalledWith('A category can’t go under one of the categories below it.'));
      expect(updateCategory).not.toHaveBeenCalled();
    });

    it('refuses a drop that would go past four levels', async () => {
      const water = under({ id: 7, uuid: 'cat-7', name: 'Water', parent_uuid: 'cat-4', level: 3 });
      const bottled = under({ id: 8, uuid: 'cat-8', name: 'Bottled', parent_uuid: 'cat-7', level: 4 });
      categories = [category, home, utilities, water, bottled, empty];
      renderAt('/');
      const drag = dataTransfer();
      fireEvent.dragStart(await rowOf('Unused'), { dataTransfer: drag });
      fireEvent.drop(await rowOf('Home › Utilities › Water › Bottled'), { dataTransfer: drag });
      await waitFor(() => expect(toastError).toHaveBeenCalledWith('Categories go 4 levels deep, and “Unused” would go deeper under “Bottled”.'));
      expect(updateCategory).not.toHaveBeenCalled();
    });

    it('asks before a drop puts a branch on another side, saying what it clears', async () => {
      renderAt('/');
      const drag = dataTransfer();
      // Food is where Interest's money goes: under Income it stops being an expense category.
      fireEvent.dragStart(await rowOf('Food'), { dataTransfer: drag });
      fireEvent.drop(await rowOf('Income'), { dataTransfer: drag });
      const confirm = await screen.findByRole('alertdialog', { name: 'Make “Food” Income?' });
      expect(within(confirm).getByText('Income › Interest stops going to Food.')).toBeInTheDocument();
      expect(updateCategory).not.toHaveBeenCalled();
      await userEvent.click(within(confirm).getByRole('button', { name: 'Make it Income' }));
      await waitFor(() => expect(updateCategory).toHaveBeenCalledWith({ uuid: 'cat-1', data: expect.objectContaining({ parent_uuid: 'cat-5' }) }));
    });

    it('does nothing for a drop where it already is', async () => {
      renderAt('/');
      const drag = dataTransfer();
      fireEvent.dragStart(await rowOf('Home › Utilities'), { dataTransfer: drag });
      fireEvent.drop(await rowOf('Home'), { dataTransfer: drag });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(updateCategory).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
    });
  });
});
