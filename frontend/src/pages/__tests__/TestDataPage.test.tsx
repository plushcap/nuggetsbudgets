import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import TestDataPage from '../TestDataPage';

/**
 * Settings → Test data (development builds): a checkbox per kind of sample data and one
 * button, then the red section that deletes everything in the ledger, confirmed by name.
 */

const api = vi.hoisted(() => ({
  generateAllTestData: vi.fn(),
  generateTestCategories: vi.fn(),
  generateTestAccountInstitutions: vi.fn(),
  generateTestAccounts: vi.fn(),
  generateTestBudgetPeriods: vi.fn(),
  generateTestBudgetItems: vi.fn(),
  generateTestTransactions: vi.fn(),
  clearAllTestData: vi.fn(),
}));
vi.mock('../../services/api', () => api);
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ activeTenant: { uuid: 'u', name: 'Scratch Ledger' } }) }));
vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});
import { toast } from 'react-hot-toast';

const KINDS = ['Categories', 'Institutions', 'Accounts', 'Budget periods', 'Budget items', 'Transactions'];
const parts = [
  api.generateTestCategories,
  api.generateTestAccountInstitutions,
  api.generateTestAccounts,
  api.generateTestBudgetPeriods,
  api.generateTestBudgetItems,
  api.generateTestTransactions,
];

const renderPage = () => renderWithProviders(<Theme><TestDataPage /></Theme>, { route: '/settings/test-data' });

describe('TestDataPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const fn of Object.values(api)) fn.mockResolvedValue({});
  });

  it('offers every kind of sample data, ticked, and makes the whole set in one request', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Test data' })).toBeInTheDocument();
    const generate = screen.getByRole('region', { name: 'Generate' });
    expect(within(generate).getAllByRole('checkbox').map((box) => box.getAttribute('aria-checked'))).toEqual(KINDS.map(() => 'true'));
    for (const kind of KINDS) expect(within(generate).getByRole('checkbox', { name: kind })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Generate test data' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('All test data generated successfully!'));
    expect(api.generateAllTestData).toHaveBeenCalledTimes(1);
    for (const part of parts) expect(part).not.toHaveBeenCalled();
  });

  it('makes only the ticked kinds, in order, each from its own endpoint', async () => {
    const order: string[] = [];
    api.generateTestAccounts.mockImplementation(async () => void order.push('accounts'));
    api.generateTestBudgetPeriods.mockImplementation(async () => void order.push('periods'));
    api.generateTestTransactions.mockImplementation(async () => void order.push('transactions'));
    const user = userEvent.setup();
    renderPage();
    for (const kind of ['Categories', 'Institutions', 'Budget items']) await user.click(screen.getByRole('checkbox', { name: kind }));
    await user.click(screen.getByRole('button', { name: 'Generate test data' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Generated accounts, budget periods, transactions'));
    expect(order).toEqual(['accounts', 'periods', 'transactions']);
    expect(api.generateTestBudgetPeriods).toHaveBeenCalledWith([
      { year: 2024, monthNumber: 1 },
      { year: 2024, monthNumber: 2 },
      { year: 2024, monthNumber: 3 },
    ]);
    expect(api.generateAllTestData).not.toHaveBeenCalled();
    expect(api.generateTestCategories).not.toHaveBeenCalled();
  });

  it('stops at the kind that fails, and says which', async () => {
    api.generateTestAccounts.mockRejectedValue(new Error('no institutions'));
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('checkbox', { name: 'Categories' }));
    await user.click(screen.getByRole('button', { name: 'Generate test data' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to generate accounts'));
    expect(api.generateTestAccountInstitutions).toHaveBeenCalledTimes(1);
    expect(api.generateTestBudgetPeriods).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Generate test data' })).toBeEnabled());
  });

  it('has nothing to generate with no kind ticked, until they are all ticked again', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Select none' }));
    expect(screen.getByRole('button', { name: 'Generate test data' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByRole('button', { name: 'Generate test data' })).toBeEnabled();
  });

  it("deletes the ledger's data only after a confirmation that names the ledger", async () => {
    const user = userEvent.setup();
    renderPage();
    const clear = screen.getByRole('region', { name: 'Clear' });
    await user.click(within(clear).getByRole('button', { name: "Delete all of this ledger's data" }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent("Delete all of Scratch Ledger's data");
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(api.clearAllTestData).not.toHaveBeenCalled();

    await user.click(within(clear).getByRole('button', { name: "Delete all of this ledger's data" }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete everything' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("All of this ledger's data was deleted"));
    expect(api.clearAllTestData).toHaveBeenCalledTimes(1);
  });
});
