import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { UNREADABLE_AMOUNT_MESSAGE } from '../../components/forms/optionalAmount';
import { toast } from 'react-hot-toast';
import EditBillsPage from '../EditBillsPage';

const updateBudgetItem = vi.fn().mockResolvedValue({});
const resolveOccurrence = vi.fn().mockResolvedValue({});
const billItem = {
  id: 3,
  uuid: 'bill-1',
  name: 'Electric',
  isbill: true,
  merchant_id: null,
  recurring_payment_amount: 120,
  recurring_payment_frequency: 1,
  category_id: null,
  recurring_next_payment_date: null,
  icon: 'Receipt',
  color: '#F59E0B',
  default_budget_amount: 120,
  rollover_target_amount: null,
  rollover_starting_balance: null,
  rollover_starting_balance_date: null,
  notes: 'monthly utility',
  instructions: '',
};

// Stable references so the form's `reset` effect (which depends on the tags
// array) doesn't re-fire every render and loop.
const budgetItems: Record<string, unknown>[] = [billItem];
// The current period's figures (GET /budget-items/:uuid/history), none unless a test sets them.
let historyData: unknown;
// The history sidebar's page of transactions (useBudgetItemTransactionsPage). Loading by
// default: the form tests don't need it.
const loadingHistory = { page: 1, setPage: vi.fn(), transactions: [] as unknown[], total: 0, loading: true, error: null };
let historyPage = loadingHistory;
const emptyArr: never[] = [];
// A query that hasn't returned yet has no data (undefined), the same on every render.
let tagsData: never[] | undefined = emptyArr;
let itemTagsData: never[] | undefined = emptyArr;
const resetLoading = () => { tagsData = emptyArr; itemTagsData = emptyArr; };

// The month's bills (GET /bills) and the bill's due dates (GET /bills/:uuid/due-dates).
let billMonthData: unknown;
let dueDatesData: unknown;

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  const noop = () => ({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false });
  return {
    ...actual,
    useBudgetItemsQuery: () => ({ data: budgetItems, isLoading: false }),
    useBudgetItemHistoryQuery: () => ({ data: historyData, isLoading: false, isError: false }),
    useCategoriesQuery: () => ({ data: emptyArr }),
    useMerchantsQuery: () => ({ data: emptyArr }),
    useTagsQuery: () => ({ data: tagsData, isLoading: tagsData === undefined }),
    useBudgetItemTagsQuery: () => ({ data: itemTagsData }),
    // The history panel stays on its loader unless a test gives it a page.
    useBudgetItemTransactionsPage: () => historyPage,
    // The side card of this month's due date: none unless a test sets one.
    useBillMonthQuery: () => ({ data: billMonthData, isLoading: false }),
    useBillDueDatesQuery: () => ({ data: dueDatesData, isLoading: false }),
    useBudgetEventHistoryQuery: () => ({ data: { data: emptyArr }, isLoading: true }),
    useCreateMerchantMutation: noop,
    useResolveBillOccurrenceMutation: () => ({ mutateAsync: resolveOccurrence, isPending: false }),
    useUpdateBudgetItemMutation: () => ({ mutateAsync: updateBudgetItem, isPending: false }),
    useBudgetItemUsageQuery: (uuid: string | null) => ({ data: uuid ? { definition_locked: true, starting_balance_filing: null } : undefined, isLoading: false }),
    useDeleteBudgetItemMutation: noop,
    useAddTagToBudgetItemMutation: noop,
    useRemoveTagFromBudgetItemMutation: noop,
  };
});

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate, useParams: () => ({ uuid: 'bill-1' }) };
});
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// jsdom lacks the pointer-capture API Radix Select calls.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
});

const renderPage = () => renderWithProviders(<Theme><EditBillsPage /></Theme>);

describe('EditBillsPage (react-hook-form)', () => {
  beforeEach(() => { updateBudgetItem.mockClear(); navigate.mockClear(); });

  it('seeds the form from the loaded bill and saves edits', async () => {
    renderPage();
    const nameInput = await screen.findByDisplayValue('Electric');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Power Bill');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
    const arg = updateBudgetItem.mock.calls[0][0];
    expect(arg.uuid).toBe('bill-1');
    expect(arg.data.name).toBe('Power Bill');
    expect(arg.data.isbill).toBe(true);
    expect(arg.data.recurring_payment).toBe(true);
    expect(arg.data.expense_type).toBe('Expense');
    expect(navigate).toHaveBeenCalledWith('/settings/bills');
  });

  // A new schedule leaves an unpaid due date gone by in place: it may be a payment really missed.
  describe('an unpaid due date the new schedule leaves behind', () => {
    const missed = { uuid: 'due-1', due_date: '2026-12-24', expected: 4798.4 };
    const saveWith = async (unpaid_due_dates: object[]) => {
      resolveOccurrence.mockReset().mockResolvedValue({});
      vi.mocked(toast.error).mockClear();
      updateBudgetItem.mockResolvedValueOnce({ name: 'Electric', unpaid_due_dates });
      renderPage();
      await screen.findByDisplayValue('Electric');
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      return screen.findByRole('alertdialog');
    };

    it('is asked about before the page is left, and Skip skips it', async () => {
      const dialog = await saveWith([missed]);
      expect(dialog).toHaveTextContent('Electric still has an unpaid bill due Dec 24, 2026 for $4,798.40');
      expect(navigate).not.toHaveBeenCalled();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Skip' }));
      await waitFor(() => expect(navigate).toHaveBeenCalledWith('/settings/bills'));
      expect(resolveOccurrence.mock.calls).toEqual([[{ occurrenceUuid: 'due-1', body: { resolution: 'skipped' } }]]);
    });

    it('stays when kept', async () => {
      const dialog = await saveWith([missed]);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Keep' }));
      await waitFor(() => expect(navigate).toHaveBeenCalledWith('/settings/bills'));
      expect(resolveOccurrence).not.toHaveBeenCalled();
    });

    it('lists several, and skips each', async () => {
      const dialog = await saveWith([missed, { uuid: 'due-2', due_date: '2026-11-24', expected: 50 }]);
      expect(dialog).toHaveTextContent('Electric still has 2 unpaid bills');
      expect(within(dialog).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['•Dec 24, 2026: $4,798.40', '•Nov 24, 2026: $50.00']);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Skip' }));
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(resolveOccurrence.mock.calls.map(([args]) => args.occurrenceUuid)).toEqual(['due-1', 'due-2']);
    });

    it('says so when it could not be skipped; the bill is saved', async () => {
      const dialog = await saveWith([missed]);
      resolveOccurrence.mockRejectedValueOnce(new Error('offline'));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Skip' }));
      await waitFor(() => expect(navigate).toHaveBeenCalled());
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenCalledWith('Bill updated successfully', undefined);
    });
  });

  // Every save sent `rollover: frequency > 1`, so a monthly bill that rolls over (made
  // through the API or MCP), once it had history, showed the locked note and refused every save.
  it("keeps a bill's kind unless its Frequency changes whether it saves up, so a bill with history saves", async () => {
    const saved = budgetItems[0];
    budgetItems[0] = { ...billItem, rollover: true, type: 'Envelope', definition_locked: true };
    try {
      renderPage();
      const nameInput = await screen.findByDisplayValue('Electric');
      // Its history fixes its kind: the frequency says which way it can't go, and why.
      expect(screen.getByRole('combobox', { name: /frequency/i })).toHaveAccessibleDescription(
        /This bill saves up in an envelope, so it can’t be paid from each month’s budget instead: it has transactions or budget history/,
      );
      // It shows as the monthly envelope it is.
      expect(screen.getByRole('combobox', { name: /frequency/i })).toHaveTextContent('Monthly, saved in an envelope');
      await userEvent.clear(nameInput);
      await userEvent.type(nameInput, 'Power Bill');
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
      expect(updateBudgetItem.mock.calls[0][0].data).toMatchObject({ name: 'Power Bill', rollover: true, type: 'Envelope', recurring_payment_frequency: 1 });
    } finally {
      budgetItems[0] = saved!;
    }
  });

  it('makes a monthly bill an envelope when its Frequency is Monthly, saved in an envelope', async () => {
    budgetItems[0] = { ...billItem, rollover: false, type: 'Monthly', definition_locked: false };
    try {
      renderPage();
      await screen.findByDisplayValue('Electric');
      await pickFrequency('Monthly, saved in an envelope');
      expect(screen.getByLabelText(/envelope starting balance/i)).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
      expect(updateBudgetItem.mock.calls[0][0].data).toMatchObject({ recurring_payment_frequency: 1, type: 'Envelope', rollover: true });
    } finally {
      budgetItems[0] = billItem;
    }
  });

  // Its history fixes whether it saves up: only the frequencies of its own kind are offered.
  it('offers a monthly bill with history no frequency that saves up, and an envelope one no plain Monthly', async () => {
    const options = async () => {
      await userEvent.click(screen.getByRole('combobox', { name: /^frequency/i }));
      const enabled = (await screen.findAllByRole('option')).filter((option) => option.getAttribute('aria-disabled') !== 'true');
      return enabled.map((option) => option.textContent);
    };
    budgetItems[0] = { ...billItem, rollover: false, type: 'Monthly', definition_locked: true };
    try {
      const { unmount } = renderPage();
      await screen.findByDisplayValue('Electric');
      expect(await options()).toEqual(['Monthly']);
      unmount();
      budgetItems[0] = { ...billItem, rollover: true, type: 'Envelope', definition_locked: true };
      renderPage();
      await screen.findByDisplayValue('Electric');
      expect(await options()).toEqual([
        'Monthly, saved in an envelope', 'Every 2 months', 'Quarterly (3 months)', 'Every 6 months', 'Yearly (12 months)', 'Every 2 years',
      ]);
    } finally {
      budgetItems[0] = billItem;
    }
  });

  // A bill made through the API or MCP may pair its kind with any frequency: a save that leaves
  // whether it saves up as it is sends back what it holds.
  it.each([
    { recurring_payment_frequency: 6, rollover: false, type: 'Monthly', definition_locked: false },
    { recurring_payment_frequency: 1, rollover: true, type: 'Fixed', definition_locked: true },
  ])('keeps the type and rollover a bill holds on a rename: %j', async (held) => {
    budgetItems[0] = { ...billItem, ...held };
    try {
      renderPage();
      const nameInput = await screen.findByDisplayValue('Electric');
      await userEvent.clear(nameInput);
      await userEvent.type(nameInput, 'Power Bill');
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
      expect(updateBudgetItem.mock.calls[0][0].data).toMatchObject({
        type: held.type, rollover: held.rollover, recurring_payment_frequency: held.recurring_payment_frequency,
      });
    } finally {
      budgetItems[0] = billItem;
    }
  });

  // The other kind's choices are disabled, but a value can still reach the select's hidden
  // native element (a browser's autofill): the save refuses it, and sends nothing.
  it.each([
    [{ rollover: true, type: 'Envelope', recurring_payment_frequency: 12 }, '1'],
    [{ rollover: false, type: 'Monthly', recurring_payment_frequency: 1 }, '1-envelope'],
  ])('refuses a kind change its history fixes: %j to %s', async (held, value) => {
    vi.mocked(toast.error).mockClear();
    budgetItems[0] = { ...billItem, ...held, definition_locked: true };
    try {
      const { container } = renderPage();
      await screen.findByDisplayValue('Electric');
      const native = Array.from(container.querySelectorAll('select'))
        .find((select) => Array.from(select.options).some((option) => option.value === '1-envelope'));
      fireEvent.change(native!, { target: { value } });
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/has transactions or budget history/)));
      expect(updateBudgetItem).not.toHaveBeenCalled();
    } finally {
      budgetItems[0] = billItem;
    }
  });

  it('blocks save when the name is cleared', async () => {
    renderPage();
    const nameInput = await screen.findByDisplayValue('Electric');
    await userEvent.clear(nameInput);
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    expect(await screen.findByText(/budget item name is required/i)).toBeInTheDocument();
    expect(updateBudgetItem).not.toHaveBeenCalled();
  });

  // Monthly hid the envelope section with "1,00o" still in its starting
  // balance, and Save did nothing: no request, no message, the focus left on the button.
  const quarterly = { ...billItem, recurring_payment_frequency: 3, rollover: true, type: 'Envelope', rollover_target_amount: 360, rollover_starting_balance: 50 };
  const pickFrequency = async (name: string) => {
    await userEvent.click(screen.getByRole('combobox', { name: /^frequency/i }));
    await userEvent.click(await screen.findByRole('option', { name }));
  };

  it('saves once Monthly hides an envelope amount it can\'t read, leaving that amount out', async () => {
    budgetItems[0] = quarterly;
    try {
      renderPage();
      await screen.findByDisplayValue('Electric');
      const starting = screen.getByLabelText(/envelope starting balance/i);
      await userEvent.clear(starting);
      await userEvent.type(starting, '1,00o');
      await pickFrequency('Monthly');
      expect(screen.queryByLabelText(/envelope starting balance/i)).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
      const data = updateBudgetItem.mock.calls[0][0].data;
      expect(data.recurring_payment_frequency).toBe(1);
      // Not sent (NaN would go as null and empty the stored balance); the target as held.
      expect('rollover_starting_balance' in data && data.rollover_starting_balance !== undefined).toBe(false);
      expect(data.rollover_target_amount).toBe(360);
    } finally {
      budgetItems[0] = billItem;
    }
  });

  // Clearing the section when it hid blanked both amounts on Monthly and back,
  // and a default budget worked out on save then took a starting balance of 0.
  it('keeps the envelope amounts through Monthly and back, and a monthly bill sends them as held', async () => {
    budgetItems[0] = quarterly;
    try {
      renderPage();
      await screen.findByDisplayValue('Electric');
      await pickFrequency('Monthly');
      await pickFrequency('Quarterly (3 months)');
      expect(screen.getByLabelText(/envelope target amount/i)).toHaveValue('360.00');
      expect(screen.getByLabelText(/envelope starting balance/i)).toHaveValue('50.00');

      await pickFrequency('Monthly');
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
      expect(updateBudgetItem.mock.calls[0][0].data).toMatchObject({
        recurring_payment_frequency: 1,
        rollover_target_amount: 360,
        rollover_starting_balance: 50,
      });
    } finally {
      budgetItems[0] = billItem;
    }
  });

  // The starting balance is an amount as the others are. One past what can be
  // stored was sent, and the server's refusal came back as a toast.
  it('refuses a starting balance past what can be stored beside the field, and sends nothing', async () => {
    budgetItems[0] = quarterly;
    try {
      renderPage();
      await screen.findByDisplayValue('Electric');
      const starting = screen.getByLabelText(/envelope starting balance/i);
      await userEvent.clear(starting);
      await userEvent.type(starting, '100000000000');
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(starting).toHaveAccessibleDescription('Enter an amount up to 9,999,999,999.99.'));
      expect(starting).toHaveAttribute('aria-invalid', 'true');
      expect(updateBudgetItem).not.toHaveBeenCalled();
    } finally {
      budgetItems[0] = billItem;
    }
  });

  // The API refuses a frequency below 1, which a bill may hold from before. The
  // select showed Monthly for 0 and nothing for -5, which the form then sent back.
  it.each([0, -5])('opens a bill whose frequency is %i as Monthly, and saves Monthly', async (months) => {
    budgetItems[0] = { ...billItem, recurring_payment_frequency: months };
    try {
      renderPage();
      await screen.findByDisplayValue('Electric');
      expect(screen.getByRole('combobox', { name: /^frequency/i })).toHaveTextContent('Monthly');
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      await waitFor(() => expect(updateBudgetItem).toHaveBeenCalledTimes(1));
      expect(updateBudgetItem.mock.calls[0][0].data).toMatchObject({ recurring_payment_frequency: 1 });
    } finally {
      budgetItems[0] = billItem;
    }
  });

  it('refuses a bill amount it can\'t read, beside the field, and sends nothing', async () => {
    renderPage();
    await screen.findByDisplayValue('Electric');
    const box = screen.getByLabelText(/^amount/i);
    await userEvent.clear(box);
    await userEvent.type(box, '12o');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    expect(await screen.findByText(UNREADABLE_AMOUNT_MESSAGE)).toBeInTheDocument();
    await waitFor(() => expect(box).toHaveFocus());
    expect(updateBudgetItem).not.toHaveBeenCalled();
  });
  // An `= []` default on a query's data is a new array each render while the query is
  // loading; an effect that depends on it and sets state looped (React error #185).
  it.each([
    ['the item\'s tags', () => { itemTagsData = undefined; }, () => screen.findByDisplayValue('Electric')],
    ['the tag list', () => { tagsData = undefined; }, () => screen.findByText('Loading bill…')],
  ])('renders without an update loop while %s are loading', async (_what, setLoading, find) => {
    setLoading();
    try {
      renderPage();
      expect(await find()).toBeInTheDocument();
      // Long enough for a looping effect to hit React's update limit and throw.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await find()).toBeInTheDocument();
    } finally {
      resetLoading();
    }
  });
});

// A bill's actual is pre-signed (negative when it was paid), and the progress card
// showed what it spent only for a positive one, so never once the bill had been paid.
describe('EditBillsPage goal progress', () => {
  it('shows what the bill spent this period', async () => {
    budgetItems[0] = { ...billItem, recurring_payment_frequency: 6, rollover_target_amount: 600 };
    historyData = {
      budget_item_uuid: 'bill-1',
      periods: [],
      current: { period_uuid: 'p-1', budget: '100.00', actual: '-120.00', transfers: '0.00', remaining: '300.00' },
    };
    try {
      renderPage();
      expect(await screen.findByText('Progress toward target')).toBeInTheDocument();
      // The card wants the amount spent, positive, and shows it as money out: "($120.00)".
      expect(screen.getByText('Spent this period').closest('.kv-row')).toHaveTextContent('Spent this period($120.00)');
    } finally {
      budgetItems[0] = billItem;
      historyData = undefined;
    }
  });
});

// The bill page had its own history widget (the ten newest, no paging); it
// uses the edit pages' shared panel, paged on the server.
describe('EditBillsPage history', () => {
  it("lists the bill's transactions a page at a time", async () => {
    const setPage = vi.fn();
    historyPage = {
      page: 1,
      setPage,
      total: 14,
      loading: false,
      error: null,
      transactions: Array.from({ length: 10 }, (_, i) => ({
        id: i + 1,
        uuid: `tx-${i + 1}`,
        description: `Electric payment ${i + 1}`,
        amount: -120,
        transaction_date: '2026-10-05',
        account_name: 'Checking',
      })),
    };
    try {
      renderPage();
      expect(await screen.findByText('14 transactions')).toBeInTheDocument();
      expect(screen.getByText('Electric payment 1')).toBeInTheDocument();
      expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
      expect(setPage).toHaveBeenCalledWith(2);
    } finally {
      historyPage = loadingHistory;
    }
  });
});

// returnTo is followed only to a path on this app; anything else is the list.
describe('EditBillsPage returnTo', () => {
  const FALLBACK = '/settings/bills';
  it.each([
    ['//evil.example', FALLBACK],
    ['/\\evil.example', FALLBACK],
    ['/.//evil.example', FALLBACK],
    ['/%2e//evil.example', FALLBACK],
    ['javascript:alert(1)', FALLBACK],
    ['https://evil.example/x', FALLBACK],
    ['/budgets?month=2026-06', '/budgets?month=2026-06'],
  ])('takes returnTo %j to %j', async (returnTo, expected) => {
    renderWithProviders(<Theme><EditBillsPage /></Theme>, { route: `/?returnTo=${encodeURIComponent(returnTo)}` });
    await screen.findByDisplayValue('Electric');
    expect(screen.getByRole('link', { name: /cancel/i })).toHaveAttribute('href', expected);
  });
});

// The side card: the bill's due date this month as the Bills page has it, or, for a bill not
// due this month, its next open due date.
describe('EditBillsPage due date card', () => {
  const occurrence = (over: Record<string, unknown>) => ({
    uuid: 'occ-1',
    bill: { uuid: 'bill-1', name: 'Electric', varies: false },
    due_date: '2026-11-12',
    expected: 120,
    paid: 0,
    status: 'overdue',
    paid_date: null,
    resolution: null,
    note: null,
    payments: [],
    ...over,
  });

  it("shows this month's due date, its status and what is paid", async () => {
    billMonthData = { occurrences: [occurrence({ bill: { uuid: 'other', name: 'Water', varies: false }, status: 'paid' }), occurrence({})] };
    try {
      renderPage();
      expect(await screen.findByText('This month')).toBeInTheDocument();
      expect(screen.getByText('Due').closest('.kv-row')).toHaveTextContent('DueNov 12');
      expect(screen.getByText('Status').closest('.kv-row')).toHaveTextContent('Overdue');
      // Nothing paid is a dash, never $0.00.
      expect(screen.getByText('Paid').closest('.kv-row')).toHaveTextContent('Paid—');
    } finally {
      billMonthData = undefined;
    }
  });

  it('shows what was paid and when once it is', async () => {
    billMonthData = { occurrences: [occurrence({ status: 'paid', paid: 118.4, paid_date: '2026-11-10' })] };
    try {
      renderPage();
      expect(await screen.findByText('This month')).toBeInTheDocument();
      // "Paid" is the status's word too: the row is the one with the day it was paid.
      expect(screen.getByText('On Nov 10').closest('.kv-row')).toHaveTextContent('PaidOn Nov 10$118.40');
    } finally {
      billMonthData = undefined;
    }
  });

  it('shows the next open due date of a bill not due this month', async () => {
    billMonthData = { occurrences: [] };
    dueDatesData = [
      { due_date: '2026-07-20', status: 'paid', expected: 684 },
      { due_date: '2027-01-20', status: 'upcoming', expected: 684 },
    ];
    try {
      renderPage();
      expect(await screen.findByText('Next due')).toBeInTheDocument();
      expect(screen.getByText('Due').closest('.kv-row')).toHaveTextContent('DueJan 20, 2027');
      expect(screen.getByText('Expected').closest('.kv-row')).toHaveTextContent('Expected$684.00');
      expect(screen.queryByText('This month')).not.toBeInTheDocument();
    } finally {
      billMonthData = undefined;
      dueDatesData = undefined;
    }
  });
});

// "More" (icon, colour, tags, notes, the agent's instructions) is folded on this editor, as
// the design has it, unless the bill has something written there.
describe('EditBillsPage More', () => {
  it('starts open for a bill with notes', async () => {
    renderPage();
    await screen.findByDisplayValue('Electric');
    expect(screen.getByRole('button', { name: 'More' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('starts folded for a bill with no notes or instructions, and opens when asked', async () => {
    const notes = billItem.notes;
    billItem.notes = '';
    try {
      renderPage();
      await screen.findByDisplayValue('Electric');
      const more = screen.getByRole('button', { name: 'More' });
      expect(more).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByLabelText('Notes')).not.toBeVisible();
      await userEvent.click(more);
      expect(screen.getByLabelText('Notes')).toBeVisible();
    } finally {
      billItem.notes = notes;
    }
  });
});
