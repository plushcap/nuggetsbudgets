import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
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
  exportGoals: vi.fn(),
  exportAccounts: vi.fn(),
  getAccounts: vi.fn(),
  getGoals: vi.fn(),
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
    exportBudgetItems: (...args: unknown[]) => api.exportBudgetItems(...args),
    exportGoals: (...args: unknown[]) => api.exportGoals(...args),
    exportAccounts: (...args: unknown[]) => api.exportAccounts(...args),
    getGoals: () => api.getGoals(),
    getAccounts: (...args: unknown[]) => api.getAccounts(...args),
    getBudgetPeriods: () => api.getBudgetPeriods(),
    getBudgetPeriodItems: (...args: unknown[]) => api.getBudgetPeriodItems(...args),
    getBudgetItems: () => api.getBudgetItems(),
    getPaginatedTransactionsWithFilters: (...args: unknown[]) => api.getPaginatedTransactionsWithFilters(...args),
  };
});

const auth = vi.hoisted(() => ({
  activeTenant: { uuid: '01900000-0000-7000-8000-0000000000a1', name: 'Home', organizationUuid: '01900000-0000-7000-8000-0000000000b1', organizationName: 'Family' },
  user: { uuid: '01900000-0000-7000-8000-0000000000c1', first_name: 'Sam', last_name: 'Example' } as { uuid: string; first_name: string | null; last_name: string | null },
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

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
/** The From and To date pickers' calendar buttons, each named by its label ("From calendar"). */
const fromPicker = () => screen.getByRole('button', { name: /^From / });
const toPicker = () => screen.getByRole('button', { name: /^To / });
/** Their text fields, which show the date chosen. */
const fromField = () => screen.getByRole('textbox', { name: /^From/ });
const toField = () => screen.getByRole('textbox', { name: /^To/ });
/** Choose the range in the two calendars; an empty end is left alone. */
const setRange = async (from: string, to: string) => {
  if (from) await pickDate(fromPicker(), from);
  if (to) await pickDate(toPicker(), to);
};

/** What the page passes the export call: a signal to cancel it with, and a progress listener. */
const downloadOptions = expect.objectContaining({ signal: expect.any(AbortSignal), onProgress: expect.any(Function) });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  auth.user = { uuid: '01900000-0000-7000-8000-0000000000c1', first_name: 'Sam', last_name: 'Example' };
  saved.files = [];
  const file = new Blob(['a,b'], { type: 'text/csv' });
  api.exportTransactions.mockResolvedValue(file);
  api.exportAccountTransactions.mockResolvedValue(file);
  api.exportBudgetItems.mockResolvedValue(file);
  api.exportGoals.mockResolvedValue(file);
  api.exportAccounts.mockResolvedValue(file);
  // The goals list, as GET /goals answers it: the goals that aren't archived.
  api.getGoals.mockResolvedValue({ goals: [{ uuid: '0190a000-0008-7000-8000-000000000001', name: 'House', status: 'active' }, { uuid: '0190a000-0008-7000-8000-000000000002', name: 'Trip', status: 'paused' }] });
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
    await waitFor(() => expect(api.exportTransactions).toHaveBeenCalledWith({}, downloadOptions));
    await waitFor(() => expect(saved.files.map((file) => file.name)).toEqual(['transactions_all_2026-10-15.csv']));
    expect(toast.success).toHaveBeenCalledWith('Transaction export completed successfully');
  });

  it('exports the range chosen, and counts it', async () => {
    const user = userEvent.setup();
    renderPage();
    await setRange('2026-01-01', '2026-06-30');
    expect(fromField()).toHaveValue('Jan 1, 2026');
    expect(toField()).toHaveValue('Jun 30, 2026');
    await waitFor(() =>
      expect(api.getPaginatedTransactionsWithFilters).toHaveBeenLastCalledWith(1, 1, { date_from: '2026-01-01', date_to: '2026-06-30' }),
    );
    expect(included('Range')).toBe('Jan 1, 2026 to Jun 30, 2026');

    fireEvent.click(download());
    await waitFor(() => expect(api.exportTransactions).toHaveBeenCalledWith({ start_date: '2026-01-01', end_date: '2026-06-30' }, downloadOptions));
    await waitFor(() => expect(saved.files[0]?.name).toBe('transactions_2026-01-01_to_2026-06-30_2026-10-15.csv'));

    // One date is cleared from its own calendar: the export then runs from the start.
    await user.click(fromPicker());
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear' }));
    expect(fromField()).toHaveValue('');
    expect(included('Range')).toBe('The beginning to Jun 30, 2026');
    await waitFor(() => expect(api.getPaginatedTransactionsWithFilters).toHaveBeenLastCalledWith(1, 1, { date_to: '2026-06-30' }));

    // Clear dates goes back to everything.
    fireEvent.click(screen.getByRole('button', { name: 'Clear dates' }));
    expect(fromField()).toHaveValue('');
    expect(toField()).toHaveValue('');
    expect(included('Range')).toBe('All dates');
  });

  it('refuses a range that ends before it starts', async () => {
    renderPage();
    await setRange('2026-06-30', '2026-01-01');
    expect(screen.getByText('The end date is before the start date.')).toBeInTheDocument();
    // The message is read with the To picker, before its hint.
    expect(toField()).toHaveAccessibleDescription('The end date is before the start date. Optional: leave empty to go up to the latest.');
    expect(included('Rows')).toBe('The range ends before it starts');

    fireEvent.click(download());
    expect(toast.error).toHaveBeenCalledWith('Start date must be before or equal to end date');
    expect(api.exportTransactions).not.toHaveBeenCalled();
  });

  it('refuses a date it couldn’t read, and never shows or sends the picker’s placeholder', async () => {
    const user = userEvent.setup();
    renderPage();
    await setRange('', '2026-01-01');
    await user.type(fromField(), 'garbage');
    await user.tab();
    expect(document.body).not.toHaveTextContent('invalid-date');
    expect(screen.queryByText('The end date is before the start date.')).not.toBeInTheDocument();
    expect(included('Rows')).toBe('Correct the date');

    fireEvent.click(download());
    expect(toast.error).toHaveBeenCalledWith('Correct the date');
    expect(api.exportTransactions).not.toHaveBeenCalled();
    expect(included('Range')).toBe('Correct the date');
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
    await waitFor(() => expect(api.exportAccountTransactions).toHaveBeenCalledWith(SAVINGS.uuid, { start_date: '2026-01-01' }, downloadOptions));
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
    await waitFor(() => expect(api.exportTransactions).toHaveBeenCalledWith({}, downloadOptions));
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
    await waitFor(() => expect(api.exportBudgetItems).toHaveBeenCalledWith(downloadOptions));
    await waitFor(() => expect(saved.files.map((file) => file.name)).toEqual(['budget_items_2026-10-15.csv']));

    choose('Accounts');
    // Every account, hidden and closed ones too.
    await waitFor(() => expect(included('Rows')).toBe('4 accounts'));
    fireEvent.click(download());
    await waitFor(() => expect(api.exportAccounts).toHaveBeenCalledWith(downloadOptions));
    await waitFor(() => expect(saved.files.map((file) => file.name)).toEqual(['budget_items_2026-10-15.csv', 'accounts_2026-10-15.csv']));
  });

  // A savings goal isn't a budget item: the budget items file names no goal column, and the
  // goals have a file of their own.
  it('exports the goals, archived ones too, from their own file, and no goal columns with the budget items', async () => {
    renderPage();
    const includes = () => screen.getByRole('region', { name: 'This export includes' });
    choose('Budget items');
    expect(within(includes()).getByText(/^UUID, Name, Expense type/).textContent).not.toMatch(/goal/i);
    choose('Goals');
    // The list leaves archived goals out and the file has them: the count says so, never that it is the file's.
    await waitFor(() => expect(included('Rows')).toBe('2 goals, plus any archived'));
    expect(screen.getByText('Archived goals too.')).toBeInTheDocument();
    expect(within(includes()).getByText('UUID, Name, Description, Status, Target amount, Target date, Monthly amount, Accounts, Created at, Updated at')).toBeInTheDocument();
    expect(included('Columns')).toBe('10');
    fireEvent.click(download());
    await waitFor(() => expect(api.exportGoals).toHaveBeenCalledWith(downloadOptions));
    await waitFor(() => expect(saved.files.map((file) => file.name)).toEqual(['goals_2026-10-15.csv']));
    expect(toast.success).toHaveBeenCalledWith('Goals export completed successfully');
    expect(api.exportBudgetItems).not.toHaveBeenCalled();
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

/** A download the test lets through piece by piece: its progress, then the file or a failure. */
function streamedDownload() {
  let options!: { signal: AbortSignal; onProgress: (progress: { rows: number; bytes: number; total: number | null }) => void };
  let finish!: (blob: Blob) => void;
  let fail!: (error: unknown) => void;
  const started = new Promise<void>((resolve) => {
    api.exportTransactions.mockImplementation((_params: unknown, given: typeof options) => {
      options = given;
      resolve();
      return new Promise<Blob>((res, rej) => {
        finish = res;
        fail = rej;
        // As fetch does: a cancel rejects what is being read with an AbortError.
        given.signal.addEventListener('abort', () => rej(new DOMException('The operation was aborted.', 'AbortError')));
      });
    });
  });
  return {
    started,
    progress: (rows: number, bytes: number, total: number | null) => options.onProgress({ rows, bytes, total }),
    finish: (text: string) => finish(new Blob([text], { type: 'text/csv' })),
    fail: (error: unknown) => fail(error),
    signal: () => options.signal,
  };
}

/** Let the page's progress line, redrawn at most every 100 ms, take the next one. */
const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 120));

describe('DataExportPage: a streamed download', () => {
  it('shows the rows received of the rows expected, and saves the file once it has all arrived', async () => {
    const stream = streamedDownload();
    renderPage();
    fireEvent.click(download());
    await stream.started;
    expect(screen.getByRole('status')).toHaveTextContent('Starting the download…');

    act(() => stream.progress(0, 0, 5000));
    await nextFrame();
    act(() => stream.progress(1234, 2.5 * 1024 * 1024, 5000));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1,234 of 5,000 rows received · 2.5 MB'));
    expect(screen.getByRole('progressbar', { name: 'Export progress' })).toHaveAttribute('aria-valuenow', String((1234 / 5000) * 100));
    // Nothing is saved while it streams.
    expect(saved.files).toEqual([]);
    expect(download()).toBeDisabled();

    await nextFrame();
    act(() => stream.progress(5000, 10 * 1024 * 1024, 5000));
    stream.finish('uuid\nrow');
    await waitFor(() => expect(saved.files.map((file) => file.name)).toEqual(['transactions_all_2026-10-15.csv']));
    expect(await saved.files[0]!.blob.text()).toBe('uuid\nrow');
    expect(toast.success).toHaveBeenCalledWith('Transaction export completed successfully');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('counts rows without a total when the server names none', async () => {
    const stream = streamedDownload();
    renderPage();
    fireEvent.click(download());
    await stream.started;
    act(() => stream.progress(42, 900, null));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('42 rows received · 900 B'));
    // No total: a bar that doesn't claim how far it is.
    expect(screen.getByRole('progressbar', { name: 'Export progress' })).not.toHaveAttribute('aria-valuenow');
    stream.finish('x');
    await waitFor(() => expect(saved.files).toHaveLength(1));
  });

  it('cancels: the download is aborted and nothing is saved or remembered', async () => {
    const stream = streamedDownload();
    renderPage();
    fireEvent.click(download());
    await stream.started;
    act(() => stream.progress(10, 2048, 100));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(stream.signal().aborted).toBe(true);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Export cancelled. Nothing was saved.'));
    // A late answer after the cancel isn't saved either.
    stream.finish('uuid\nrow');
    await waitFor(() => expect(download()).toBeEnabled());
    expect(saved.files).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('region', { name: 'What to export' })).not.toHaveTextContent('Last export');
    expect(localStorage.length).toBe(0);
  });

  it('a download that breaks off part-way says so, saves nothing, and can be tried again', async () => {
    const stream = streamedDownload();
    renderPage();
    fireEvent.click(download());
    await stream.started;
    act(() => stream.progress(600, 4096, 2345));
    stream.fail(new TypeError('network error'));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to export transactions'));
    expect(saved.files).toEqual([]);
    expect(screen.getByRole('alert')).toHaveTextContent('The download stopped before it finished. Nothing was saved: try again.');
    expect(localStorage.length).toBe(0);

    // Tried again, and it works: the message goes.
    const again = streamedDownload();
    fireEvent.click(download());
    await again.started;
    expect(screen.queryByRole('alert')).toBeNull();
    again.finish('uuid');
    await waitFor(() => expect(saved.files).toHaveLength(1));
  });

  it('leaving the page stops the download, and saves nothing', async () => {
    const stream = streamedDownload();
    const { unmount } = renderPage();
    fireEvent.click(download());
    await stream.started;
    unmount();
    expect(stream.signal().aborted).toBe(true);
    stream.finish('uuid');
    await nextFrame();
    expect(saved.files).toEqual([]);
    expect(localStorage.length).toBe(0);
    // Nothing said on the page gone to: the person chose to leave.
    expect(toast).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('keeps Cancel for the download under way when another kind is chosen meanwhile', async () => {
    const stream = streamedDownload();
    renderPage();
    fireEvent.click(download());
    await stream.started;
    choose('Budget period');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(stream.signal().aborted).toBe(true);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Export cancelled. Nothing was saved.'));
    expect(saved.files).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  });
});

describe("DataExportPage: a budget period's file", () => {
  /** The period's items, held until the test lets them through. */
  const heldItems = () => {
    let release!: () => void;
    api.getBudgetPeriodItems.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({ success: true, data: [budgetPeriodItem(OCTOBER, { id: 2, budget_item_name: 'Rent', calculated_budget: '1500.00' })] });
        }),
    );
    return () => release();
  };

  const startBudgetExport = async () => {
    const user = userEvent.setup();
    choose('Budget period');
    await user.click(screen.getByRole('combobox', { name: 'Budget period' }));
    await user.click(screen.getByRole('option', { name: 'October 2026 (active)' }));
    await user.click(download());
    expect(screen.getByRole('status')).toHaveTextContent('Building the file…');
  };

  it('can be cancelled while its items are read: nothing saved or remembered', async () => {
    const release = heldItems();
    renderPage();
    await startBudgetExport();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    release();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Export cancelled. Nothing was saved.'));
    await waitFor(() => expect(download()).toBeEnabled());
    expect(saved.files).toEqual([]);
    expect(localStorage.length).toBe(0);
  });

  it('saves nothing when the page is left while its items are read', async () => {
    const release = heldItems();
    const { unmount } = renderPage();
    await startBudgetExport();
    unmount();
    release();
    await nextFrame();
    expect(saved.files).toEqual([]);
    expect(localStorage.length).toBe(0);
    expect(toast).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('DataExportPage: the last export', () => {
  const LAST_KEY = `export-last:${auth.activeTenant.uuid}`;

  it('remembers what was exported, when and by whom, and starts from it next time', async () => {
    const user = userEvent.setup();
    const stream = streamedDownload();
    const first = renderPage();
    expect(screen.getByRole('region', { name: 'What to export' })).not.toHaveTextContent('Last export');
    await user.click(screen.getByRole('combobox', { name: 'Account' }));
    await user.click(screen.getByRole('option', { name: 'Rainy Day' }));
    await setRange('2026-01-01', '');
    api.exportAccountTransactions.mockImplementation((_uuid: unknown, params: unknown, options: unknown) => api.exportTransactions(params, options));
    await user.click(download());
    await stream.started;
    act(() => stream.progress(321, 1000, 321));
    stream.finish('x');
    await waitFor(() => expect(saved.files).toHaveLength(1));

    const lastLine = 'Last export: Oct 15, 2026, 12:00 PM: One account, Rainy Day · Jan 1, 2026 to the present · 321 rows · CSV, by you.';
    await waitFor(() => expect(screen.getByRole('region', { name: 'What to export' })).toHaveTextContent(lastLine));
    // What is kept: the choices, when, the count and who; never the file.
    expect(JSON.parse(localStorage.getItem(LAST_KEY)!)).toEqual({
      at: '2026-10-15T12:00:00.000Z',
      kind: 'one-account',
      start: '2026-01-01',
      end: null,
      account: SAVINGS.uuid,
      period: null,
      rows: 321,
      by: { uuid: auth.user.uuid, name: 'Sam Example' },
    });
    first.unmount();

    // Opened again by someone else on this browser: the form starts from it, and names who.
    auth.user = { uuid: '01900000-0000-7000-8000-0000000000c2', first_name: 'Alex', last_name: null };
    renderPage();
    expect(screen.getByRole('radio', { name: 'One account' })).toBeChecked();
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Account' })).toHaveTextContent('Rainy Day'));
    expect(fromField()).toHaveValue('Jan 1, 2026');
    expect(toField()).toHaveValue('');
    expect(screen.getByRole('region', { name: 'What to export' })).toHaveTextContent('· CSV, by Sam Example.');
  });

  it('starts afresh from a remembered account that is gone, and ignores what it can’t read', async () => {
    localStorage.setItem(
      LAST_KEY,
      JSON.stringify({ at: '2026-10-01T08:00:00.000Z', kind: 'one-account', start: null, end: null, account: CLOSED.uuid, period: null, rows: 3, by: { uuid: auth.user.uuid, name: 'Sam Example' } }),
    );
    const first = renderPage();
    expect(screen.getByRole('radio', { name: 'One account' })).toBeChecked();
    // Closed since: not one the picker offers, so not chosen.
    await waitFor(() => expect(included('Rows')).toBe('Choose an account'));
    expect(download()).toBeDisabled();
    expect(screen.getByRole('region', { name: 'What to export' })).toHaveTextContent('Last export: Oct 1, 2026, 8:00 AM: One account, Old Card · All dates · 3 rows · CSV, by you.');
    first.unmount();

    localStorage.setItem(LAST_KEY, JSON.stringify({ kind: 'nonsense', at: 'yesterday' }));
    renderPage();
    expect(screen.getByRole('radio', { name: 'Transactions' })).toBeChecked();
    expect(screen.getByRole('region', { name: 'What to export' })).not.toHaveTextContent('Last export');
  });

  it("keeps each ledger's last export apart", async () => {
    localStorage.setItem(
      'export-last:01900000-0000-7000-8000-0000000000ff',
      JSON.stringify({ at: '2026-10-01T08:00:00.000Z', kind: 'accounts', start: null, end: null, account: null, period: null, rows: 3, by: { uuid: auth.user.uuid, name: 'Sam Example' } }),
    );
    renderPage();
    expect(screen.getByRole('radio', { name: 'Transactions' })).toBeChecked();
    expect(screen.getByRole('region', { name: 'What to export' })).not.toHaveTextContent('Last export');
  });
});
