import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { ExpenseAddForm, BillAddForm } from '../AddBudgetItemPage';

/**
 * The expense and bill forms choose a category, top-level or a subcategory, from one searchable
 * list of paths ("Home › Utilities"), and whether the item is essential or optional, a two-way
 * switch: both reach the request.
 */

const mutateAsync = vi.fn().mockResolvedValue({ uuid: 'bi-new' });
const categories = vi.hoisted(() => [
  { id: 3, uuid: 'c-3', name: 'Home', description: null, notes: null, icon: 'Home', parent_uuid: null, budget_item_count: 0, created_at: '2026-01-01T00:00:00.000Z' },
  { id: 4, uuid: 'c-4', name: 'Utilities', description: null, notes: null, icon: 'Zap', parent_uuid: 'c-3', budget_item_count: 0, created_at: '2026-01-01T00:00:00.000Z' },
]);
const emptyArr: never[] = [];
vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  return {
    ...actual,
    useCategoriesQuery: () => ({ data: categories, isLoading: false }),
    useMerchantsQuery: () => ({ data: emptyArr }),
    useCreateBudgetItemMutation: () => ({ mutateAsync, isPending: false }),
    useCreateMerchantMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useTagsQuery: () => ({ data: emptyArr }),
    useBudgetItemTagsQuery: () => ({ data: emptyArr }),
    useAddTagToBudgetItemMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  };
});
vi.mock('react-router-dom', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-router-dom')>()), useNavigate: () => vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });

beforeEach(() => mutateAsync.mockClear());

const chooseCategory = async (path: string) => {
  await userEvent.click(screen.getByRole('button', { name: /^Category/ }));
  await userEvent.type(screen.getByRole('combobox', { name: 'Search categories' }), 'util');
  await userEvent.click(screen.getByRole('option', { name: path }));
};

describe('the expense form', () => {
  it('sends the subcategory chosen by its path, and Essential once chosen', async () => {
    renderWithProviders(<Theme><ExpenseAddForm /></Theme>);
    await userEvent.type(screen.getByPlaceholderText(/Groceries, Entertainment/i), 'Power');
    await chooseCategory('Home › Utilities');
    expect(screen.getByRole('button', { name: /Selected category: Home › Utilities/ })).toBeInTheDocument();
    // Optional by default for an expense; the switch says which.
    const priority = screen.getByRole('radiogroup', { name: 'Essential or optional' });
    expect(priority).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Essential' }));
    await userEvent.click(screen.getByRole('button', { name: /create expense/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0]).toMatchObject({ name: 'Power', category_id: 4, priority: 'Essential' });
  });

  it('starts Optional, and sends no category when none is chosen', async () => {
    renderWithProviders(<Theme><ExpenseAddForm /></Theme>);
    expect(screen.getByRole('radio', { name: 'Optional' })).toBeChecked();
    await userEvent.type(screen.getByPlaceholderText(/Groceries, Entertainment/i), 'Fun');
    await userEvent.click(screen.getByRole('button', { name: /create expense/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0]).toMatchObject({ category_id: null, priority: 'Optional' });
  });
});

describe('the bill form', () => {
  it('shows the Essential or optional choice, and sends it with the category', async () => {
    renderWithProviders(<Theme><BillAddForm /></Theme>);
    expect(screen.getByRole('radio', { name: 'Essential' })).toBeChecked();
    await userEvent.type(screen.getByPlaceholderText(/Electric Bill/i), 'Streaming');
    await chooseCategory('Home › Utilities');
    await userEvent.click(screen.getByRole('radio', { name: 'Optional' }));
    await userEvent.click(screen.getByRole('button', { name: /create bill/i }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0]).toMatchObject({ name: 'Streaming', category_id: 4, priority: 'Optional' });
  });
});
