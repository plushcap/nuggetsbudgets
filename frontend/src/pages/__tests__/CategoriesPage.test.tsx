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
    useCategoriesQuery: () => ({ data: categories, isLoading: false }),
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
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// Radix menus open on pointer events jsdom doesn't have.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const renderAt = (route: string) =>
  renderWithProviders(<Theme><CategoriesPage /></Theme>, { route });

describe('CategoriesPage forms (react-hook-form)', () => {
  beforeEach(() => { createCategory.mockClear(); updateCategory.mockClear(); deleteCategory.mockClear(); navigate.mockClear(); });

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

  it("doesn't delete a category budget items are in, and says why", async () => {
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'More for Food' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/2 budget items are in "Food", so it can't be deleted/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(deleteCategory).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('deletes an empty category from its menu, once confirmed', async () => {
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'More for Unused' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete…' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteCategory).toHaveBeenCalledWith('cat-2'));
  });

  it('deletes from the edit dialog too', async () => {
    renderAt('/cat-2/edit');
    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('alertdialog');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteCategory).toHaveBeenCalledWith('cat-2'));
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
