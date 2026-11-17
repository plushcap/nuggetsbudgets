import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { UNREADABLE_AMOUNT_MESSAGE } from '../../components/forms/optionalAmount';
import EditExpensePage from '../EditExpensePage';

const updateBudgetItem = vi.fn().mockResolvedValue({});
const expenseItem = {
  id: 7,
  uuid: 'expense-1',
  name: 'Groceries',
  description: 'food',
  expense_type: 'Expense',
  priority: 'Optional',
  type: 'Monthly',
  subtype: 'Flexible',
  rollover: false,
  default_budget_amount: 600,
  rollover_target_amount: null,
  rollover_starting_balance: null,
  rollover_starting_balance_date: null,
  notes: 'weekly shop',
  instructions: '',
  color: '#3B82F6',
  icon: 'CreditCard',
  category_id: null,
  transaction_auto_tag_id: null,
};

// Stable references so the form's `reset` effect (which depends on the tags
// array) doesn't re-fire every render and loop.
const budgetItems: Record<string, unknown>[] = [expenseItem];
// The current period's figures (GET /budget-items/:uuid/history), none unless a test sets them.
let historyData: unknown;
const emptyArr: never[] = [];
// A query that hasn't returned yet has no data (undefined), the same on every render.
let tagsData: never[] | undefined = emptyArr;
let itemTagsData: never[] | undefined = emptyArr;
// What GET /budgets/items/:uuid/usage says of where a starting-balance change is filed.
let startingBalanceFiling: { closed_period_name: string; filed_in_period_name: string | null } | null = null;
// And which changes of the starting balance date it allows.
let startingBalanceDate: { can_set: boolean; can_clear: boolean; earliest: string | null; latest: string | null; closed_period_name: string | null } | null = null;

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  const noop = () => ({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false });
  return {
    ...actual,
    useBudgetItemsQuery: () => ({ data: budgetItems, isLoading: false }),
    useBudgetItemHistoryQuery: () => ({ data: historyData, isLoading: false, isError: false }),
    useCategoriesQuery: () => ({ data: emptyArr, isLoading: false }),
    useTagsQuery: () => ({ data: tagsData, isLoading: tagsData === undefined }),
    useBudgetItemTagsQuery: () => ({ data: itemTagsData }),
    // The side panels stay on their loaders: the form is what these tests are about.
    useBudgetEventHistoryQuery: () => ({ data: undefined, isLoading: true }),
    useBudgetItemTransactionsPage: () => ({ page: 1, setPage: vi.fn(), transactions: emptyArr, total: 0, loading: true, error: null }),
    useUpdateBudgetItemMutation: () => ({ mutateAsync: updateBudgetItem, isPending: false }),
    useBudgetItemUsageQuery: (uuid: string | null) => ({ data: uuid ? { definition_locked: true, starting_balance_filing: startingBalanceFiling, starting_balance_date: startingBalanceDate } : undefined, isLoading: false }),
    useDeleteBudgetItemMutation: noop,
    useAddTagToBudgetItemMutation: noop,
    useRemoveTagFromBudgetItemMutation: noop,
  };
});

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate, useParams: () => ({ uuid: 'expense-1' }) };
});
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { toast } from 'react-hot-toast';

const renderPage = () => renderWithProviders(<Theme><EditExpensePage /></Theme>);

describe('EditExpensePage (react-hook-form)', () => {
  beforeEach(() => {
    updateBudgetItem.mockReset().mockResolvedValue({});
    navigate.mockClear();
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
    startingBalanceFiling = null;
    startingBalanceDate = null;
  });

  it('seeds the form from the loaded expense and saves edits', async () => {
    renderPage();
    const nameInput = await screen.findByDisplayValue('Groceries');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Food');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
    const arg = updateBudgetItem.mock.calls[0][0];
    expect(arg.uuid).toBe('expense-1');
    expect(arg.data.name).toBe('Food');
    expect(arg.data.isbill).toBe(false);
    expect(arg.data.recurring_payment).toBe(false);
    expect(navigate).toHaveBeenCalledWith('/settings/expenses');
  });

  // An `= []` default on a query's data is a new array each render while the query is
  // loading; an effect that depends on it and sets state looped (React error #185).
  it.each([
    // The form shows while only the item's tags are loading...
    ['the item\'s tags', () => { itemTagsData = undefined; }, () => screen.findByDisplayValue('Groceries')],
    // ...and the page's loader while the tag list is (the form's reset effect still runs).
    ['the tag list', () => { tagsData = undefined; }, () => screen.findByText('Loading expense…')],
  ])('renders without an update loop while %s are loading', async (_what, setLoading, find) => {
    setLoading();
    try {
      renderPage();
      expect(await find()).toBeInTheDocument();
      // Long enough for a looping effect to hit React's update limit and throw.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await find()).toBeInTheDocument();
    } finally {
      tagsData = emptyArr;
      itemTagsData = emptyArr;
    }
  });

  // A tag added or removed on this page is saved at once and reloads the tag list; the form
  // was reset on that reload, so an amount or name typed but not yet saved was lost.
  it('keeps what was typed when the tag list reloads', async () => {
    const { rerender } = renderPage();
    const nameInput = await screen.findByDisplayValue('Groceries');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Food');
    try {
      tagsData = [];
      rerender(<Theme><EditExpensePage /></Theme>);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.getByDisplayValue('Food')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
      expect(updateBudgetItem.mock.calls[0][0].data.name).toBe('Food');
    } finally {
      tagsData = emptyArr;
    }
  });

  // Once the item has history (the server's `definition_locked`), its kind is fixed: the
  // envelope switch is disabled, with the reason, and a save sends the kind the item holds.
  it('disables the envelope switch of an item with history, says why, and still saves its other fields', async () => {
    budgetItems[0] = { ...expenseItem, definition_locked: true };
    try {
      renderPage();
      const nameInput = await screen.findByDisplayValue('Groceries');
      const envelope = screen.getByRole('switch', { name: /save in an envelope/i });
      expect(envelope).toBeDisabled();
      expect(envelope).toHaveAccessibleDescription(/has transactions or budget history/);
      await userEvent.click(envelope);
      expect(envelope).not.toBeChecked();
      await userEvent.clear(nameInput);
      await userEvent.type(nameInput, 'Food');
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
      expect(updateBudgetItem.mock.calls[0][0].data).toMatchObject({ name: 'Food', expense_type: 'Expense', type: 'Monthly', rollover: false });
    } finally {
      budgetItems[0] = expenseItem;
    }
  });

  it('leaves the switch alone for an item without history', async () => {
    budgetItems[0] = { ...expenseItem, definition_locked: false };
    try {
      renderPage();
      await screen.findByDisplayValue('Groceries');
      const envelope = screen.getByRole('switch', { name: /save in an envelope/i });
      expect(envelope).toBeEnabled();
      expect(envelope).not.toHaveAccessibleDescription(/has transactions or budget history/);
      await userEvent.click(envelope);
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
      expect(updateBudgetItem.mock.calls[0][0].data).toMatchObject({ type: 'Envelope', rollover: true });
    } finally {
      budgetItems[0] = expenseItem;
    }
  });

  // The server refuses a change of kind whatever the page did (a stale page, another tab).
  it("shows the server's refusal when it says the kind is fixed, and stays on the page", async () => {
    updateBudgetItem.mockRejectedValueOnce(Object.assign(new Error('Groceries has transactions or budget history, so its type can’t change.'), {
      status: 409, code: 'BUDGET_ITEM_DEFINITION_LOCKED',
    }));
    renderPage();
    await screen.findByDisplayValue('Groceries');
    await userEvent.click(screen.getByRole('switch', { name: /save in an envelope/i }));
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Groceries has transactions or budget history, so its type can’t change.'));
    expect(navigate).not.toHaveBeenCalled();
  });

  // The starting balance's month is closed: the page says, by the field, where a change will
  // be filed, and after saving, where the correction went.
  it('says by the starting balance where a change is filed when its month is closed, and in the toast where it went', async () => {
    budgetItems[0] = { ...expenseItem, type: 'Envelope', rollover: true, rollover_target_amount: 900, rollover_starting_balance: 100, definition_locked: true };
    startingBalanceFiling = { closed_period_name: 'June 2031', filed_in_period_name: 'December 2031' };
    updateBudgetItem.mockResolvedValueOnce({
      starting_balance_correction: { amount: 150, closed_period_name: 'June 2031', closed_period_uuid: 'p-6', filed_in_period_name: 'December 2031', filed_in_period_uuid: 'p-12' },
    });
    try {
      renderPage();
      await screen.findByDisplayValue('Groceries');
      const box = screen.getByLabelText(/^starting balance$/i);
      expect(box).toHaveAccessibleDescription(/June 2031 is closed, so a change here is filed in December 2031 as a correction/);
      await userEvent.clear(box);
      await userEvent.type(box, '250');
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
      expect(updateBudgetItem.mock.calls[0][0].data).toMatchObject({ rollover_starting_balance: 250, rollover: true, type: 'Envelope' });
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(
        'Expense updated. June 2031 is closed, so the correction of $150.00 was filed in December 2031.',
        { duration: 8000 },
      ));
    } finally {
      budgetItems[0] = expenseItem;
    }
  });

  // The server refuses to move a starting balance while its month is closed (there is no
  // difference to file elsewhere), so the date is off, with the reason, and saves as it was;
  // clearing it leaves the starting balance where it is, which the server allows, so that stays.
  it('disables the starting balance date, with the reason, when its month is closed, and still lets it be cleared', async () => {
    budgetItems[0] = {
      ...expenseItem, type: 'Envelope', rollover: true, rollover_target_amount: 900, rollover_starting_balance: 100,
      rollover_starting_balance_date: '2031-06-10', definition_locked: true,
    };
    startingBalanceFiling = { closed_period_name: 'June 2031', filed_in_period_name: 'December 2031' };
    startingBalanceDate = { can_set: false, can_clear: true, earliest: null, latest: null, closed_period_name: 'June 2031' };
    updateBudgetItem.mockResolvedValue({});
    try {
      renderPage();
      await screen.findByDisplayValue('Groceries');
      const date = screen.getByRole('button', { name: /^starting balance date/i });
      const dateField = screen.getByRole('textbox', { name: /^starting balance date/i });
      expect(date).toBeDisabled();
      expect(dateField).toBeDisabled();
      expect(dateField).toHaveAccessibleDescription(/can’t change while June 2031 is closed.*can still be cleared/);
      // The amount beside it still changes (filed as a correction), and the date is sent back as it was.
      expect(screen.getByLabelText(/^starting balance$/i)).toBeEnabled();
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
      expect(updateBudgetItem.mock.calls[0][0].data).toMatchObject({ rollover_starting_balance_date: '2031-06-10' });
      // Cleared, it is sent as none (null), so the server clears it.
      await userEvent.click(screen.getByRole('button', { name: /clear the starting balance date/i }));
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(2));
      expect(updateBudgetItem.mock.calls[1][0].data).toMatchObject({ rollover_starting_balance_date: null });
    } finally {
      budgetItems[0] = expenseItem;
    }
  });

  it('offers no way to clear it where the server would refuse that too', async () => {
    budgetItems[0] = {
      ...expenseItem, type: 'Envelope', rollover: true, rollover_target_amount: 900, rollover_starting_balance: 100,
      rollover_starting_balance_date: '2031-06-10', definition_locked: true,
    };
    startingBalanceDate = { can_set: false, can_clear: false, earliest: null, latest: null, closed_period_name: 'June 2031' };
    try {
      renderPage();
      await screen.findByDisplayValue('Groceries');
      expect(screen.getByRole('button', { name: /^starting balance date/i })).toBeDisabled();
      expect(screen.queryByRole('button', { name: /clear the starting balance date/i })).not.toBeInTheDocument();
    } finally {
      budgetItems[0] = expenseItem;
    }
  });

  // The starting balance is in an open month after the closed ones: a date after them may be
  // chosen, and the calendar offers only those days.
  it('offers only the days the server allows, and says why', async () => {
    budgetItems[0] = {
      ...expenseItem, type: 'Envelope', rollover: true, rollover_target_amount: 900, rollover_starting_balance: 100,
      rollover_starting_balance_date: '2031-07-10', definition_locked: true,
    };
    startingBalanceDate = { can_set: true, can_clear: true, earliest: '2031-07-01', latest: null, closed_period_name: 'June 2031' };
    try {
      renderPage();
      await screen.findByDisplayValue('Groceries');
      const date = screen.getByRole('button', { name: /^starting balance date/i });
      expect(date).toBeEnabled();
      expect(screen.getByRole('textbox', { name: /^starting balance date/i })).toHaveAccessibleDescription(
        'June 2031 is closed, so a new date can be from Jul 1, 2031 on: the starting balance can’t move across a closed month.',
      );
      await userEvent.click(date);
      const days = await screen.findAllByRole('gridcell');
      const day = (n: number) => days.find((cell) => cell.textContent === String(n) && !cell.hasAttribute('data-outside'));
      // July's calendar: every day from the 1st is offered; June's last days (shown outside the month) aren't.
      expect(day(1)?.querySelector('button')).toBeEnabled();
      await userEvent.click(screen.getByRole('button', { name: /previous month/i }));
      const june = await screen.findAllByRole('gridcell');
      const juneDay = june.find((cell) => cell.textContent === '30' && !cell.hasAttribute('data-outside'));
      expect(juneDay?.querySelector('button')).toBeDisabled();
    } finally {
      budgetItems[0] = expenseItem;
    }
  });

  it('leaves the starting balance date to change, and to clear, while no closed month holds it', async () => {
    budgetItems[0] = {
      ...expenseItem, type: 'Envelope', rollover: true, rollover_target_amount: 900, rollover_starting_balance: 100, rollover_starting_balance_date: '2031-06-10',
    };
    try {
      renderPage();
      await screen.findByDisplayValue('Groceries');
      const date = screen.getByRole('button', { name: /^starting balance date/i });
      expect(date).toBeEnabled();
      expect(date).not.toHaveAccessibleDescription(/is closed/);
      expect(screen.getByRole('button', { name: /clear the starting balance date/i })).toBeInTheDocument();
    } finally {
      budgetItems[0] = expenseItem;
    }
  });

  it('says nothing by the starting balance while a change goes where it is', async () => {
    budgetItems[0] = { ...expenseItem, type: 'Envelope', rollover: true, rollover_target_amount: 900, rollover_starting_balance: 100 };
    try {
      renderPage();
      await screen.findByDisplayValue('Groceries');
      expect(screen.getByLabelText(/^starting balance$/i)).not.toHaveAccessibleDescription(/is closed/);
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Expense updated successfully!', undefined));
    } finally {
      budgetItems[0] = expenseItem;
    }
  });

  it('blocks save when the name is cleared', async () => {
    renderPage();
    const nameInput = await screen.findByDisplayValue('Groceries');
    await userEvent.clear(nameInput);
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    expect(await screen.findByText(/budget item name is required/i)).toBeInTheDocument();
    expect(updateBudgetItem).not.toHaveBeenCalled();
  });

  // "15o" for 150 was read as 0 (unreadable is null, and the field mapped null to 0),
  // and Update saved a budget of 0 with a success toast.
  it('refuses a default budget it can\'t read, beside the field, and sends nothing', async () => {
    renderPage();
    await screen.findByDisplayValue('Groceries');
    const box = screen.getByLabelText(/^monthly amount/i);
    await userEvent.clear(box);
    await userEvent.type(box, '15o');
    const update = screen.getByRole('button', { name: /^save$/i });
    await userEvent.click(update);
    expect(await screen.findByText(UNREADABLE_AMOUNT_MESSAGE)).toBeInTheDocument();
    expect(box).toHaveAttribute('aria-invalid', 'true');
    // One message for the field: CurrencyInput's own hint is left out.
    expect(box).toHaveAccessibleDescription(UNREADABLE_AMOUNT_MESSAGE);
    expect(screen.queryByText(/with at most two decimals/)).not.toBeInTheDocument();
    await waitFor(() => expect(box).toHaveFocus());
    expect(update).toBeEnabled();
    expect(updateBudgetItem).not.toHaveBeenCalled();

    // Read, it saves; the message goes.
    await userEvent.clear(box);
    await userEvent.type(box, '150');
    await userEvent.click(update);
    await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
    expect(updateBudgetItem.mock.calls[0][0].data.default_budget_amount).toBe(150);
    expect(screen.queryByText(UNREADABLE_AMOUNT_MESSAGE)).not.toBeInTheDocument();
  });

  // The starting balance is an amount as the others are. One past what can be
  // stored was sent, and the server's refusal came back as a toast.
  it('refuses a starting balance past what can be stored beside the field, and sends nothing', async () => {
    budgetItems[0] = { ...expenseItem, type: 'Envelope', rollover: true, rollover_target_amount: 900, rollover_starting_balance: 50 };
    try {
      renderPage();
      await screen.findByDisplayValue('Groceries');
      const box = screen.getByLabelText(/^starting balance$/i);
      await userEvent.clear(box);
      await userEvent.type(box, '-100000000000');
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(box).toHaveAccessibleDescription('Enter an amount between -9,999,999,999.99 and 9,999,999,999.99.'));
      expect(box).toHaveAttribute('aria-invalid', 'true');
      expect(updateBudgetItem).not.toHaveBeenCalled();
    } finally {
      budgetItems[0] = expenseItem;
    }
  });
});

// An expense's actual is pre-signed (negative when it spent), and the progress card
// showed what it spent only for a positive one, so never for an expense that had spent.
describe('EditExpensePage goal progress', () => {
  it('shows what the envelope spent this period', async () => {
    budgetItems[0] = { ...expenseItem, type: 'Envelope', rollover: true, rollover_target_amount: 900 };
    historyData = {
      budget_item_uuid: 'expense-1',
      periods: [],
      current: { period_uuid: 'p-1', budget: '100.00', actual: '-45.50', transfers: '0.00', remaining: '250.00' },
    };
    try {
      renderPage();
      expect(await screen.findByText('Progress toward target')).toBeInTheDocument();
      expect(screen.getByText('Spent this period').closest('.kv-row')).toHaveTextContent('Spent this period($45.50)');
    } finally {
      budgetItems[0] = expenseItem;
      historyData = undefined;
    }
  });
});

// returnTo is followed only to a path on this app; anything else is the list.
describe('EditExpensePage returnTo', () => {
  const FALLBACK = '/settings/expenses';
  it.each([
    ['//evil.example', FALLBACK],
    ['/\\evil.example', FALLBACK],
    ['/.//evil.example', FALLBACK],
    ['/%2e//evil.example', FALLBACK],
    ['javascript:alert(1)', FALLBACK],
    ['https://evil.example/x', FALLBACK],
    ['/budgets?month=2026-06', '/budgets?month=2026-06'],
  ])('takes returnTo %j to %j', async (returnTo, expected) => {
    renderWithProviders(<Theme><EditExpensePage /></Theme>, { route: `/?returnTo=${encodeURIComponent(returnTo)}` });
    await screen.findByDisplayValue('Groceries');
    expect(screen.getByRole('link', { name: /cancel/i })).toHaveAttribute('href', expected);
  });
});
