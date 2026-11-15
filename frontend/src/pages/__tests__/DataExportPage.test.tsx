import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { pinTimeZone } from '../../test/timeZone';
import { pickDate } from '../../test/datePicker';
import { account, budgetItem, budgetPeriod, budgetPeriodItem } from '../../test/fixtures';
import DataExportPage from '../DataExportPage';

/**
 * The export builder: one form that chooses what to export, its range and its account or
 * period, and one Download button that calls the export it chose. The API functions are
 * stubbed; what each is asked for, and the file saved, are what the tests read.
 */

const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

const saved = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }));
vi.mock('../../utils/saveBlob', () => ({ saveBlob: (blob: Blob, name: string) => void saved.files.push({ blob, name }) }));

const api = vi.hoisted(() => ({
  exportTransactions: vi.fn(),
  exportAccountTransactions: vi.fn(),
  exportBudgetItems: vi.fn(),
  exportAccounts: vi.fn(),
  getAccounts: vi.fn(),
  getBudgetPeriods: vi.fn(),
  getBudgetPeriodItems: vi.fn(),
  getBudgetItems: vi.fn(),
  getPaginatedTransactionsWithFilters: vi.fn(),
}));
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    exportTransactions: (...args: unknown[]) => api.exportTransactions(...args),
    exportAccountTransactions: (...args: unknown[]) => api.exportAccountTransactions(...args),
    exportBudgetItems: () => api.exportBudgetItems(),
    exportAccounts: () => api.exportAccounts(),
    getAccounts: (...args: unknown[]) => api.getAccounts(...args),
    getBudgetPeriods: () => api.getBudgetPeriods(),
    getBudgetPeriodItems: (...args: unknown[]) => api.getBudgetPeriodItems(...args),
    getBudgetItems: () => api.getBudgetItems(),
    getPaginatedTransactionsWithFilters: (...args: unknown[]) => api.getPaginatedTransactionsWithFilters(...args),
  };
});

pinTimeZone('UTC', '2026-10-15T12:00:00Z');
// Radix's Select asks for these, which jsdom's elements don't have.
Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {} });

const CHECKING = account({ id: 1, name: 'Everyday Checking' });
const SAVINGS = account({ id: 2, name: 'Rainy Day' });
const CLOSED = account({ id: 3, name: 'Old Card', close_account: true });
const HIDDEN = account({ id: 4, name: 'Tucked Away', hide_account: true });
const SEPTEMBER = budgetPeriod(2026, 9);
const OCTOBER = budgetPeriod(2026, 10);

const renderPage = () => renderWithProviders(<Theme><DataExportPage /></Theme>, { route: '/settings/export' });
/** Choose what to export, on the desktop's segmented control. */
const choose = (label: string) => fireEvent.click(screen.getByRole('radio', { name: label }));
const download = () => screen.getByRole('button', { name: 'Download CSV' });
/** What the "This export includes" card says for `label`. */
const included = (label: string) =>
  within(screen.getByRole('region', { name: 'This export includes' }))
    .getAllByRole('term')
    .find((term) => term.firstElementChild?.textContent === label)?.nextElementSibling?.textContent;
/** The From and To date pickers' buttons: each is named by its label, then the date it shows. */
const fromPicker = () => screen.getByRole('button', { name: /^From / });
const toPicker = () => screen.getByRole('button', { name: /^To / });
/** Choose the range in the two calendars; an empty end is left alone. */
const setRange = async (from: string, to: string) => {
  if (from) await pickDate(fromPicker(), from);
  if (to) await pickDate(toPicker(), to);
};

beforeEach(() => {
  vi.clearAllMocks();
  saved.files = [];
  const file = new Blob(['a,b'], { type: 'text/csv' });
  api.exportTransactions.mockResolvedValue(file);
  api.exportAccountTransactions.mockResolvedValue(file);
  api.exportBudgetItems.mockResolvedValue(file);
  api.exportAccounts.mockResolvedValue(file);
  // The account list without hidden accounts, and with them (the accounts export's count).
  api.getAccounts.mockImplementation(async (includeHidden?: boolean) => (includeHidden ? [CHECKING, SAVINGS, CLOSED, HIDDEN] : [CHECKING, SAVINGS, CLOSED]));
  api.getBudgetPeriods.mockResolvedValue([SEPTEMBER, OCTOBER]);
  api.getBudgetItems.mockResolvedValue([budgetItem({ id: 1, name: 'Groceries' }), budgetItem({ id: 2, name: 'Rent' })]);
  api.getBudgetPeriodItems.mockResolvedValue({
    success: true,
    data: [
      budgetPeriodItem(OCTOBER, { id: 2, budget_item_name: 'Rent', calculated_budget: '1500.00', calculated_actual: '1500.00', calculated_remaining: '0.00' }),
      budgetPeriodItem(OCTOBER, { id: 1, budget_item_name: 'Groceries, etc.', calculated_budget: '400.00', calculated_actual: '100.00', calculated_remaining: '300.00' }),
    ],
  });
  api.getPaginatedTransactionsWithFilters.mockResolvedValue({ transactions: [], pagination: { page: 1, limit: 1, total: 1234, totalPages: 1234 } });
});

describe('DataExportPage', () => {
  it('opens on every transaction, and says how much that is', async () => {
    renderPage();
    expect(screen.getByRole('radio', { name: 'Transactions' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Account' })).toHaveTextContent('All accounts');
    await waitFor(() => expect(included('Rows')).toBe('1,234 transactions'));
    expect(included('Range')).toBe('All dates');
    expect(included('Columns')).toBe('23');
    expect(included('Format')).toBe('CSV, UTF-8');
    // The count asked for the whole ledger: no dates, no account.
    expect(api.getPaginatedTransactionsWithFilters).toHaveBeenLastCalledWith(1, 1, {});

    fireEvent.click(download());
    await waitFor(() => expect(api.exportTransactions).toHaveBeenCalledWith({}));
    await waitFor(() => expect(saved.files.map((file) => file.name)).toEqual(['transactions_all_2026-10-15.csv']));
    expect(toast.success).toHaveBeenCalledWith('Transaction export completed successfully');
  });

  it('exports the range chosen, and counts it', async () => {
    const user = userEvent.setup();
    renderPage();
    await setRange('2026-01-01', '2026-06-30');
    expect(fromPicker()).toHaveAccessibleName('From Jan 1, 2026');
    expect(toPicker()).toHaveAccessibleName('To Jun 30, 2026');
    await waitFor(() =>
      expect(api.getPaginatedTransactionsWithFilters).toHaveBeenLastCalledWith(1, 1, { date_from: '2026-01-01', date_to: '2026-06-30' }),
    );
    expect(included('Range')).toBe('Jan 1, 2026 to Jun 30, 2026');

    fireEvent.click(download());
    await waitFor(() => expect(api.exportTransactions).toHaveBeenCalledWith({ start_date: '2026-01-01', end_date: '2026-06-30' }));
    await waitFor(() => expect(saved.files[0]?.name).toBe('transactions_2026-01-01_to_2026-06-30_2026-10-15.csv'));

    // One date is cleared from its own calendar: the export then runs from the start.
    await user.click(fromPicker());
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear' }));
    expect(fromPicker()).toHaveAccessibleName('From Any date');
    expect(included('Range')).toBe('The beginning to Jun 30, 2026');
    await waitFor(() => expect(api.getPaginatedTransactionsWithFilters).toHaveBeenLastCalledWith(1, 1, { date_to: '2026-06-30' }));

    // Clear dates goes back to everything.
    fireEvent.click(screen.getByRole('button', { name: 'Clear dates' }));
    expect(fromPicker()).toHaveAccessibleName('From Any date');
    expect(toPicker()).toHaveAccessibleName('To Any date');
    expect(included('Range')).toBe('All dates');
  });

  it('refuses a range that ends before it starts', async () => {
    renderPage();
    await setRange('2026-06-30', '2026-01-01');
    expect(screen.getByText('The end date is before the start date.')).toBeInTheDocument();
    // The message is read with the To picker, before its hint.
    expect(toPicker()).toHaveAccessibleDescription('The end date is before the start date. Optional: leave empty to go up to the latest.');
    expect(included('Rows')).toBe('The range ends before it starts');

    fireEvent.click(download());
    expect(toast.error).toHaveBeenCalledWith('Start date must be before or equal to end date');
    expect(api.exportTransactions).not.toHaveBeenCalled();
  });

  it("exports one account's transactions once an account is chosen", async () => {
    const user = userEvent.setup();
    renderPage();
    choose('One account');
    expect(download()).toBeDisabled();
    expect(included('Rows')).toBe('Choose an account');
    expect(included('Columns')).toBe('23');

    await user.click(screen.getByRole('combobox', { name: 'Account' }));
    // The accounts the ledger shows: not a hidden or a closed one.
    expect(screen.queryByRole('option', { name: 'Old Card' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Tucked Away' })).toBeNull();
    await user.click(screen.getByRole('option', { name: 'Rainy Day' }));
    await setRange('2026-01-01', '');
    await waitFor(() =>
      expect(api.getPaginatedTransactionsWithFilters).toHaveBeenLastCalledWith(1, 1, { date_from: '2026-01-01', account_uuid: SAVINGS.uuid }),
    );

    await user.click(download());
    await waitFor(() => expect(api.exportAccountTransactions).toHaveBeenCalledWith(SAVINGS.uuid, { start_date: '2026-01-01' }));
    await waitFor(() => expect(saved.files[0]?.name).toBe('Rainy_Day_transactions_2026-01-01_to_all_2026-10-15.csv'));
    expect(api.exportTransactions).not.toHaveBeenCalled();
  });

  it('keeps the account picker and the choice of export in step', async () => {
    const user = userEvent.setup();
    renderPage();
    // Choosing an account under Transactions is the one-account export.
    await user.click(screen.getByRole('combobox', { name: 'Account' }));
    await user.click(screen.getByRole('option', { name: 'Everyday Checking' }));
    expect(screen.getByRole('radio', { name: 'One account' })).toBeChecked();

    // All accounts is the Transactions export again.
    await user.click(screen.getByRole('combobox', { name: 'Account' }));
    await user.click(screen.getByRole('option', { name: 'All accounts' }));
    expect(screen.getByRole('radio', { name: 'Transactions' })).toBeChecked();

    await user.click(download());
    await waitFor(() => expect(api.exportTransactions).toHaveBeenCalledWith({}));
    expect(api.exportAccountTransactions).not.toHaveBeenCalled();
  });

  it("builds a budget period's file from its items, by name", async () => {
    const user = userEvent.setup();
    renderPage();
    choose('Budget period');
    expect(screen.queryByLabelText('From')).toBeNull();
    expect(download()).toBeDisabled();
    expect(included('Rows')).toBe('Choose a budget period');

    await user.click(screen.getByRole('combobox', { name: 'Budget period' }));
    await user.click(screen.getByRole('option', { name: 'October 2026 (active)' }));
    await waitFor(() => expect(included('Rows')).toBe('2 budget items'));
    expect(included('Columns')).toBe('11');

    await user.click(download());
    await waitFor(() => expect(saved.files[0]?.name).toBe('budget_2026-10_2026-10-15.csv'));
    expect(api.getBudgetPeriodItems).toHaveBeenCalledWith(OCTOBER.uuid);
    expect(await saved.files[0]!.blob.text()).toBe(
      [
        'Budget Item,Type,Subtype,Priority,Expense Type,Starting,Budget,Actual,Transfers,Remaining,Percentage',
        '"Groceries, etc.",Monthly,Fixed,Essential,Expense,0.00,400.00,100.00,0.00,300.00,25.0%',
        'Rent,Monthly,Fixed,Essential,Expense,0.00,1500.00,1500.00,0.00,0.00,100.0%',
      ].join('\n'),
    );
    expect(toast.success).toHaveBeenCalledWith('Budget export completed successfully');
  });

  it('exports the budget items list and the accounts list', async () => {
    renderPage();
    choose('Budget items');
    await waitFor(() => expect(included('Rows')).toBe('2 budget items'));
    fireEvent.click(download());
    await waitFor(() => expect(api.exportBudgetItems).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(saved.files.map((file) => file.name)).toEqual(['budget_items_2026-10-15.csv']));

    choose('Accounts');
    // Every account, hidden and closed ones too.
    await waitFor(() => expect(included('Rows')).toBe('4 accounts'));
    fireEvent.click(download());
    await waitFor(() => expect(api.exportAccounts).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(saved.files.map((file) => file.name)).toEqual(['budget_items_2026-10-15.csv', 'accounts_2026-10-15.csv']));
  });

  it('says so when an export fails', async () => {
    api.exportTransactions.mockRejectedValue(new Error('The server went away'));
    renderPage();
    fireEvent.click(download());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to export transactions'));
    expect(saved.files).toEqual([]);
    await waitFor(() => expect(download()).toBeEnabled());
  });
});
