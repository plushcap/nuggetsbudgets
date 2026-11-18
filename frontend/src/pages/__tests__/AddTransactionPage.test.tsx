import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Routes, Route, useLocation } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { pinTimeZone } from '../../test/timeZone';
import AddTransactionPage from '../AddTransactionPage';

const createTransaction = vi.hoisted(() => vi.fn());
const createMerchant = vi.hoisted(() => vi.fn());
const account = { id: 1, uuid: 'a1', name: 'Everyday checking', account_type: 'checking', type: 'Asset' };
const merchants = [{ id: 5, uuid: 'm5', name: 'Corner Store' }];
// The ledger's budget items: none, unless a test adds some.
const items: { id: number; uuid: string; name: string }[] = [];
// The ledger's budget periods: none, unless a test adds some.
const periods: { id: number; uuid: string; name: string; year: number; month_number: number; start_date: string; end_date: string; archived_at: null; closed_at?: string | null }[] = [];

vi.mock('../../hooks/queries', async (importOriginal) => {
  const { useState } = await import('react');
  return {
  ...(await importOriginal<typeof import('../../hooks/queries')>()),
  useAccountQuery: () => ({ data: account, isLoading: false }),
  useBudgetItemsQuery: () => ({ data: items, isLoading: false }),
  useBudgetPeriodsQuery: () => ({ data: periods, isLoading: false }),
  useMerchantsQuery: () => ({ data: merchants, isLoading: false }),
  // Pending while the merchant is being added, as React Query's is.
  useCreateMerchantMutation: () => {
    const [isPending, setPending] = useState(false);
    const mutateAsync = async (...args: unknown[]) => {
      setPending(true);
      try {
        return await createMerchant(...args);
      } finally {
        setPending(false);
      }
    };
    return { mutateAsync, isPending };
  },
  useCreateTransactionMutation: () => ({ mutateAsync: createTransaction, isPending: false }),
  };
});
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
import toast from 'react-hot-toast';
// The form's starting date: today, unless a test starts it empty.
const startingDate = vi.hoisted(() => ({ empty: false }));
vi.mock('../../types/forms', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../types/forms')>();
  return {
    ...actual,
    createDefaultTransactionForm: () => ({ ...actual.createDefaultTransactionForm(), ...(startingDate.empty ? { transaction_date: '' } : {}) }),
  };
});

// jsdom lacks the pointer-capture API Radix Select calls.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
});

/** Stands in for the transfer page: says which account it was opened from. */
const TransferFormStandIn = () => <p>Transfer form from {new URLSearchParams(useLocation().search).get('source')}</p>;

const renderPage = () =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/accounts/:accountUuid/add-transaction" element={<AddTransactionPage />} />
        <Route path="/accounts/:uuid" element={<p>Account page</p>} />
        <Route path="/transfertransaction" element={<TransferFormStandIn />} />
      </Routes>
    </Theme>,
    { route: '/accounts/a1/add-transaction' }
  );

/**
 * Add Transaction is a react-hook-form form. A refused submit names what's
 * missing at each field, ties the message to it, and focuses the first such field;
 * a valid one sends the database's own status values.
 */
describe('AddTransactionPage (react-hook-form)', () => {
  beforeEach(() => {
    createTransaction.mockReset().mockResolvedValue({});
    createMerchant.mockReset();
    account.type = 'Asset';
    vi.mocked(toast.error).mockClear();
  });

  it('names what is missing at each field, tied to it, and focuses the first', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add transaction' }));

    const amount = screen.getByRole('textbox', { name: 'Amount' });
    await waitFor(() => expect(amount).toHaveAttribute('aria-invalid', 'true'));
    expect(amount).toHaveAccessibleDescription('Enter the amount.');
    expect(amount).toHaveFocus();
    expect(screen.getByRole('button', { name: /^Merchant / })).toHaveAccessibleDescription(/^Enter or choose a merchant\./);
    expect(createTransaction).not.toHaveBeenCalled();
  });

  // The date was focused by an aria-labelledby prefix; its trigger takes the field's id,
  // which its error message names, and the focus by it.
  // The merchant was focused by an aria-labelledby prefix; its trigger takes the field's
  // id, and the focus by it.
  it('focuses the merchant when it is the first field missing, by its own id', async () => {
    renderPage();
    await userEvent.type(screen.getByRole('textbox', { name: 'Amount' }), '-12.50');
    await userEvent.click(screen.getByRole('button', { name: 'Add transaction' }));

    const merchant = screen.getByRole('button', { name: /^Merchant / });
    await waitFor(() => expect(merchant).toHaveFocus());
    expect(merchant).toHaveAttribute('id', 'add-tx-merchant-field');
    expect(merchant).toHaveAccessibleDescription(/^Enter or choose a merchant\./);
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it('focuses the date when it is the first field missing, by its own id', async () => {
    startingDate.empty = true;
    try {
      renderPage();
      await userEvent.type(screen.getByRole('textbox', { name: 'Amount' }), '-12.50');
      await userEvent.click(screen.getByRole('button', { name: /^Merchant / }));
      await userEvent.click(within(screen.getByRole('listbox', { name: 'Merchants' })).getByRole('option', { name: /Corner Store/ }));
      await userEvent.click(screen.getByRole('button', { name: 'Add transaction' }));

      const date = screen.getByRole('textbox', { name: /^Date/ });
      await waitFor(() => expect(date).toHaveFocus());
      expect(date).toHaveAttribute('id', 'add-tx-date-field');
      expect(date).toHaveAccessibleDescription('Pick the date.');
      expect(createTransaction).not.toHaveBeenCalled();
    } finally {
      startingDate.empty = false;
    }
  });

  it.each([['an impossible date', '13/45/2026'], ['a year before 1000', '0001-01-01']])(
    'never saves the date the form started with when %s is typed over it',
    async (_which, typed) => {
      renderPage();
      await userEvent.type(screen.getByRole('textbox', { name: 'Amount' }), '-12.50');
      await userEvent.click(screen.getByRole('button', { name: /^Merchant / }));
      await userEvent.click(within(screen.getByRole('listbox', { name: 'Merchants' })).getByRole('option', { name: /Corner Store/ }));
      const date = screen.getByRole('textbox', { name: /^Date/ });
      await userEvent.clear(date);
      await userEvent.type(date, typed);
      await userEvent.click(screen.getByRole('button', { name: 'Add transaction' }));

      await waitFor(() => expect(date).toHaveFocus());
      expect(date).toHaveValue(typed);
      expect(date).toHaveAttribute('aria-invalid', 'true');
      expect(date).toHaveAccessibleDescription(/^Correct the date/);
      expect(createTransaction).not.toHaveBeenCalled();
    },
  );

  // Text the box can't read is NaN in the form (nullableAmountInput), so a reset
  // empties the box; it is refused as no amount is.
  it('refuses an amount it cannot read as no amount', async () => {
    renderPage();
    const amount = screen.getByRole('textbox', { name: 'Amount' });
    await userEvent.type(amount, '-12o');
    await userEvent.click(screen.getByRole('button', { name: 'Add transaction' }));
    await waitFor(() => expect(amount).toHaveAttribute('aria-invalid', 'true'));
    expect(amount).toHaveAccessibleDescription(/^Enter the amount\./);
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it('saves with the status the database takes (pending), not "Pending"', async () => {
    renderPage();
    // The Status field, folded under "More", shows its default.
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveTextContent('Pending');

    await userEvent.type(screen.getByRole('textbox', { name: 'Amount' }), '-12.50');
    await userEvent.click(screen.getByRole('button', { name: /^Merchant / }));
    await userEvent.click(within(screen.getByRole('listbox', { name: 'Merchants' })).getByRole('option', { name: /Corner Store/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Add transaction' }));

    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    expect(createTransaction.mock.calls[0][0]).toMatchObject({
      account_uuid: 'a1',
      merchant_id: 5,
      amount: -12.5,
      type: 'expense',
      status: 'pending',
      review_status: 'needs review',
    });
    expect(await screen.findByText('Account page')).toBeInTheDocument();
  });

  /** The type switch's segments, in order. */
  const switchTypes = () =>
    within(screen.getByRole('radiogroup', { name: 'Type' }))
      .getAllByRole('radio')
      // Radix draws a segment's label twice (one copy holds the bold width): read the shown one.
      .map((radio) => radio.querySelector('.rt-SegmentedControlItemLabelActive')?.textContent);
  /** The types "Other" offers under the switch, in order. */
  const otherTypes = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('radio', { name: 'Other' }));
    await user.click(screen.getByRole('combobox', { name: 'Record as' }));
    return screen.getAllByRole('option').map((option) => option.textContent);
  };

  // A liability account takes no income, which the server refuses.
  it('offers Income on an asset account, and the other types under Other', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(switchTypes()).toEqual(['Expense', 'Income', 'Transfer', 'Other']);
    expect(screen.getByRole('radio', { name: 'Expense' })).toBeChecked();
    expect(await otherTypes(user)).toEqual(['Payment', 'Transfer (this account only)', 'Balance Adjustment']);
  });

  it('offers no Income on a liability account', async () => {
    account.type = 'Liability';
    const user = userEvent.setup();
    renderPage();
    expect(switchTypes()).toEqual(['Expense', 'Payment', 'Transfer', 'Other']);
    expect(screen.queryByRole('radio', { name: 'Income' })).not.toBeInTheDocument();
    expect(await otherTypes(user)).toEqual(['Transfer (this account only)', 'Balance Adjustment']);
  });

  it('saves the type chosen on the switch, and one chosen under Other', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('radio', { name: 'Income' }));
    await user.type(screen.getByRole('textbox', { name: 'Amount' }), '40');
    await user.click(screen.getByRole('button', { name: /^Merchant / }));
    await user.click(within(screen.getByRole('listbox', { name: 'Merchants' })).getByRole('option', { name: /Corner Store/ }));
    await user.click(screen.getByRole('button', { name: 'Add another' }));
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    expect(createTransaction.mock.calls[0][0]).toMatchObject({ type: 'income', amount: 40 });

    // "Add another" stays on the form, emptied for the next one, in the same type.
    expect(screen.queryByText('Account page')).not.toBeInTheDocument();
    const amount = screen.getByRole('textbox', { name: 'Amount' });
    await waitFor(() => expect(amount).toHaveValue(''));
    expect(screen.getByRole('radio', { name: 'Income' })).toBeChecked();

    await user.click(screen.getByRole('radio', { name: 'Other' }));
    await user.click(screen.getByRole('combobox', { name: 'Record as' }));
    await user.click(screen.getByRole('option', { name: 'Balance Adjustment' }));
    await user.type(amount, '-3');
    await user.click(screen.getByRole('button', { name: /^Merchant / }));
    await user.click(within(screen.getByRole('listbox', { name: 'Merchants' })).getByRole('option', { name: /Corner Store/ }));
    await user.click(screen.getByRole('button', { name: 'Add transaction' }));
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(2));
    expect(createTransaction.mock.calls[1][0]).toMatchObject({ type: 'balance adjustment', amount: -3 });
    expect(await screen.findByText('Account page')).toBeInTheDocument();
  });

  // A transfer between two accounts writes both sides: it has a form of its own.
  it('opens the transfer form, from this account, when Transfer is chosen', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('radio', { name: 'Transfer' }));
    expect(await screen.findByText('Transfer form from a1')).toBeInTheDocument();
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it("shows the server's reason when it refuses the transaction", async () => {
    const reason = "Income can't be recorded on a liability account. Record money paid toward it as a payment, or a charge on it as an expense.";
    createTransaction.mockRejectedValue(Object.assign(new Error(reason), { status: 400, code: 'INCOME_ON_LIABILITY' }));
    renderPage();
    await userEvent.type(screen.getByRole('textbox', { name: 'Amount' }), '12.50');
    await userEvent.click(screen.getByRole('button', { name: /^Merchant / }));
    await userEvent.click(within(screen.getByRole('listbox', { name: 'Merchants' })).getByRole('option', { name: /Corner Store/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Add transaction' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
    expect(screen.queryByText('Account page')).not.toBeInTheDocument();
  });
});

// The budget period follows the date until someone picks one.
describe('AddTransactionPage budget period', () => {
  // Mid-October: the form opens on Oct 15, and the calendar on October.
  pinTimeZone('UTC', '2026-10-15T12:00:00Z');

  const period = (id: number, name: string, start_date: string, end_date: string, month_number: number) => ({
    id, uuid: `p${id}`, name, year: 2026, month_number, start_date, end_date, archived_at: null,
  });

  beforeEach(() => {
    createTransaction.mockReset().mockResolvedValue({});
    account.type = 'Asset';
    periods.splice(0, periods.length, period(10, 'October 2026', '2026-10-01', '2026-10-31', 10), period(11, 'November 2026', '2026-11-01', '2026-11-30', 11));
  });
  afterEach(() => {
    periods.splice(0, periods.length);
  });

  const fillAndSave = async () => {
    await userEvent.type(screen.getByRole('textbox', { name: 'Amount' }), '12.50');
    await userEvent.click(screen.getByRole('button', { name: /^Merchant / }));
    await userEvent.click(within(screen.getByRole('listbox', { name: 'Merchants' })).getByRole('option', { name: /Corner Store/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Add transaction' }));
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    return createTransaction.mock.calls[0][0] as { budget_period_id?: number };
  };

  it("starts in the period of the form's date, and saves in it", async () => {
    renderPage();
    expect(screen.getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('October 2026');
    expect((await fillAndSave()).budget_period_id).toBe(10);
  });

  it('moves with the date', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: /^Date / }));
    await userEvent.click(await screen.findByRole('button', { name: 'Go to the Next Month' }));
    await userEvent.click(await screen.findByRole('button', { name: /November 3rd, 2026/ }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('November 2026'));
    expect((await fillAndSave()).budget_period_id).toBe(11);
  });

  it('keeps a period picked by hand when the date moves', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('combobox', { name: 'Budget period' }));
    await userEvent.click(screen.getByRole('option', { name: 'None' }));
    await userEvent.click(screen.getByRole('button', { name: /^Date / }));
    await userEvent.click(await screen.findByRole('button', { name: 'Go to the Next Month' }));
    await userEvent.click(await screen.findByRole('button', { name: /November 3rd, 2026/ }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: /^Date/ })).toHaveValue('Nov 3, 2026'));
    expect(screen.getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('None');
    expect(await fillAndSave()).not.toHaveProperty('budget_period_id');
  });
});

/** The amount and the merchant, typed and chosen with the keyboard; the focus ends on the merchant. */
const typeAmountAndMerchant = async (user: ReturnType<typeof userEvent.setup>, amount = '12.50') => {
  await user.click(screen.getByRole('textbox', { name: 'Amount' }));
  await user.keyboard(amount);
  await user.tab();
  expect(screen.getByRole('button', { name: /^Merchant / })).toHaveFocus();
  await user.keyboard('{Enter}');
  await user.keyboard('Corner');
  await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
};

// Enter in a field submits the form, as the Add transaction button does; in a picker it is the picker's.
describe('AddTransactionPage with the keyboard', () => {
  pinTimeZone('UTC', '2026-10-15T12:00:00Z');

  beforeEach(() => {
    createTransaction.mockReset().mockResolvedValue({});
    createMerchant.mockReset();
    account.type = 'Asset';
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.success).mockClear();
  });

  it('submits on Enter in the amount, and goes back to the account', async () => {
    const user = userEvent.setup();
    renderPage();
    await typeAmountAndMerchant(user);
    await user.click(screen.getByRole('textbox', { name: 'Amount' }));
    await user.keyboard('{Enter}');

    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    expect(createTransaction.mock.calls[0][0]).toMatchObject({ account_uuid: 'a1', merchant_id: 5, amount: 12.5, transaction_date: '2026-10-15' });
    expect(await screen.findByText('Account page')).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('Transaction created successfully');
  });

  it('submits on Enter in the description', async () => {
    const user = userEvent.setup();
    renderPage();
    await typeAmountAndMerchant(user);
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.type(screen.getByRole('textbox', { name: 'Description' }), 'Milk and bread{Enter}');

    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    expect(createTransaction.mock.calls[0][0]).toMatchObject({ description: 'Milk and bread' });
    expect(await screen.findByText('Account page')).toBeInTheDocument();
  });

  it('checks the form on Enter as the button does', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByRole('textbox', { name: 'Amount' }), '12.50{Enter}');

    const merchant = screen.getByRole('button', { name: /^Merchant / });
    await waitFor(() => expect(merchant).toHaveFocus());
    expect(merchant).toHaveAccessibleDescription(/^Enter or choose a merchant\./);
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it('chooses a merchant with Enter without submitting', async () => {
    const user = userEvent.setup();
    renderPage();
    await typeAmountAndMerchant(user);

    await waitFor(() => expect(screen.getByRole('button', { name: /^Merchant / })).toHaveTextContent('Corner Store'));
    expect(screen.queryByRole('listbox', { name: 'Merchants' })).not.toBeInTheDocument();
    expect(createTransaction).not.toHaveBeenCalled();
    expect(screen.queryByText('Account page')).not.toBeInTheDocument();
  });

  it('leaves Enter and Ctrl+Enter in the open merchant list to the list', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByRole('textbox', { name: 'Amount' }), '12.50');
    await user.click(screen.getByRole('button', { name: /^Merchant / }));
    await user.click(within(screen.getByRole('listbox', { name: 'Merchants' })).getByRole('option', { name: /Corner Store/ }));
    // A complete form, and the list open again with nothing highlighted.
    await user.click(screen.getByRole('button', { name: /^Merchant / }));
    const search = screen.getByRole('combobox', { name: 'Search merchants' });
    expect(search).toHaveFocus();
    await user.keyboard('{Enter}');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await user.keyboard('{Meta>}{Enter}{/Meta}');

    expect(screen.getByRole('listbox', { name: 'Merchants' })).toBeInTheDocument();
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it('opens the calendar with Enter on the date, and picks a day with Enter, without submitting', async () => {
    const user = userEvent.setup();
    renderPage();
    await typeAmountAndMerchant(user);
    const date = screen.getByRole('button', { name: /^Date / });
    date.focus();
    await user.keyboard('{Enter}');
    const day = await screen.findByRole('button', { name: /October 20th, 2026/ });
    expect(createTransaction).not.toHaveBeenCalled();
    day.focus();
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(createTransaction).not.toHaveBeenCalled();
    if (day.isConnected) {
      day.focus();
      await user.keyboard('{Enter}');
    }
    await waitFor(() => expect(screen.getByRole('textbox', { name: /^Date/ })).toHaveValue('Oct 20, 2026'));
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it('chooses from a list (the status) with Enter without submitting', async () => {
    const user = userEvent.setup();
    renderPage();
    await typeAmountAndMerchant(user);
    await user.click(screen.getByRole('button', { name: 'More' }));
    const status = screen.getByRole('combobox', { name: 'Status' });
    status.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    expect(status).not.toHaveTextContent('Pending');
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it('does not submit from the type switch, the More heading or Cancel', async () => {
    const user = userEvent.setup();
    renderPage();
    await typeAmountAndMerchant(user);
    screen.getByRole('radio', { name: 'Expense' }).focus();
    await user.keyboard('{Enter}');
    screen.getByRole('button', { name: 'More' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('textbox', { name: 'Description' })).toBeInTheDocument();
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it('saves once however often Enter and the buttons are pressed while it saves', async () => {
    let finish: (value: object) => void = () => {};
    createTransaction.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const user = userEvent.setup();
    renderPage();
    await typeAmountAndMerchant(user);
    const amount = screen.getByRole('textbox', { name: 'Amount' });
    await user.click(amount);
    // Two submits before React has drawn the buttons disabled, then more after.
    const form = amount.closest('form') as HTMLFormElement;
    form.requestSubmit();
    form.requestSubmit();
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    await user.keyboard('{Enter}');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add another' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Add transaction' })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(createTransaction).toHaveBeenCalledTimes(1);

    finish({});
    expect(await screen.findByText('Account page')).toBeInTheDocument();
    expect(createTransaction).toHaveBeenCalledTimes(1);
  });

  it('saves once for an Enter held down', async () => {
    const user = userEvent.setup();
    renderPage();
    await typeAmountAndMerchant(user);
    await user.click(screen.getByRole('textbox', { name: 'Amount' }));
    await user.keyboard('{Control>}{Enter>5/}{/Control}');
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    // The form is the next one's, the amount box included though it had the focus; the
    // repeats didn't submit it empty.
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Amount' })).toHaveValue(''));
    const amount = screen.getByRole('textbox', { name: 'Amount' });
    await waitFor(() => expect(amount).toHaveFocus());
    expect(amount).not.toHaveAttribute('aria-invalid', 'true');
    expect(createTransaction).toHaveBeenCalledTimes(1);

    // Held down in a field with plain Enter: one save.
    await user.keyboard('3');
    await user.tab();
    await user.keyboard('{Enter}Corner{ArrowDown}{ArrowDown}{Enter}');
    await user.click(screen.getByRole('textbox', { name: 'Amount' }));
    await user.keyboard('{Enter>5/}');
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Account page')).toBeInTheDocument();
    expect(createTransaction).toHaveBeenCalledTimes(2);
  });
});

// "Add another" saves and stays for the next one: the same account, date and type; the rest as the page opens.
describe('AddTransactionPage "Add another"', () => {
  pinTimeZone('UTC', '2026-10-15T12:00:00Z');

  const period = (id: number, name: string, start_date: string, end_date: string, month_number: number, closed_at: string | null = null) => ({
    id, uuid: `p${id}`, name, year: 2026, month_number, start_date, end_date, archived_at: null, closed_at,
  });

  beforeEach(() => {
    createTransaction.mockReset().mockResolvedValue({});
    createMerchant.mockReset();
    account.type = 'Asset';
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.success).mockClear();
    periods.splice(0, periods.length, period(10, 'October 2026', '2026-10-01', '2026-10-31', 10), period(11, 'November 2026', '2026-11-01', '2026-11-30', 11));
    items.splice(0, items.length, { id: 7, uuid: 'b7', name: 'Groceries' });
  });
  afterEach(() => {
    periods.splice(0, periods.length);
    items.splice(0, items.length);
  });

  /** Every field filled in, none left at its default: income on Nov 3, in a period picked by hand. */
  const fillEverything = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('radio', { name: 'Income' }));
    await typeAmountAndMerchant(user, '40');
    await user.click(screen.getByRole('button', { name: /^Date / }));
    await user.click(await screen.findByRole('button', { name: 'Go to the Next Month' }));
    await user.click(await screen.findByRole('button', { name: /November 3rd, 2026/ }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('November 2026'));
    await user.click(screen.getByRole('combobox', { name: 'Budget item' }));
    await user.click(screen.getByRole('option', { name: 'Groceries' }));
    await user.click(screen.getByRole('combobox', { name: 'Budget period' }));
    await user.click(screen.getByRole('option', { name: /October 2026/ }));
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.type(screen.getByRole('textbox', { name: 'Description' }), 'Refund');
    await user.click(screen.getByRole('combobox', { name: 'Status' }));
    await user.click(screen.getByRole('option', { name: 'Cleared' }));
    await user.click(screen.getByRole('combobox', { name: 'Review status' }));
    await user.click(screen.getByRole('option', { name: 'Reviewed' }));
  };

  const expectAsFilled = () => {
    expect(screen.getByRole('radio', { name: 'Income' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Amount' })).not.toHaveValue('');
    expect(screen.getByRole('button', { name: /^Merchant / })).toHaveTextContent('Corner Store');
    expect(screen.getByRole('textbox', { name: /^Date/ })).toHaveValue('Nov 3, 2026');
    expect(screen.getByRole('combobox', { name: 'Budget item' })).toHaveTextContent('Groceries');
    expect(screen.getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('October 2026');
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('Refund');
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveTextContent('Cleared');
    expect(screen.getByRole('combobox', { name: 'Review status' })).toHaveTextContent('Reviewed');
  };

  it('keeps the date and the type, empties the rest, puts the period back on the date and focuses the amount', async () => {
    const user = userEvent.setup();
    renderPage();
    await fillEverything(user);
    await user.click(screen.getByRole('button', { name: 'Add another' }));

    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    expect(createTransaction.mock.calls[0][0]).toEqual({
      account_uuid: 'a1',
      merchant_id: 5,
      amount: 40,
      description: 'Refund',
      transaction_date: '2026-11-03',
      type: 'income',
      budget_period_id: 10,
      budget_item_id: 7,
      status: 'cleared',
      review_status: 'reviewed',
    });
    expect(toast.success).toHaveBeenCalledWith('Added income: Corner Store, $40.00');
    expect(screen.queryByText('Account page')).not.toBeInTheDocument();

    const amount = screen.getByRole('textbox', { name: 'Amount' });
    await waitFor(() => expect(amount).toHaveFocus());
    expect(amount).toHaveValue('');
    expect(amount).not.toHaveAttribute('aria-invalid', 'true');
    // Kept.
    expect(screen.getByRole('radio', { name: 'Income' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: /^Date/ })).toHaveValue('Nov 3, 2026');
    // Emptied, or back to how the page opens.
    expect(screen.getByRole('button', { name: /^Merchant / })).not.toHaveTextContent('Corner Store');
    expect(screen.getByRole('combobox', { name: 'Budget item' })).toHaveTextContent('None');
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveTextContent('Pending');
    expect(screen.getByRole('combobox', { name: 'Review status' })).toHaveTextContent('Needs Review');
    // The period of the kept date, not the one picked for the last transaction.
    expect(screen.getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('November 2026');

    // The next one, with only an amount and a merchant: nothing of the last one goes with it.
    await typeAmountAndMerchant(user, '7');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(2));
    expect(createTransaction.mock.calls[1][0]).toEqual({
      account_uuid: 'a1',
      merchant_id: 5,
      amount: 7,
      description: '',
      transaction_date: '2026-11-03',
      type: 'income',
      budget_period_id: 11,
      status: 'pending',
      review_status: 'needs review',
    });
    expect(toast.success).toHaveBeenLastCalledWith('Added income: Corner Store, $7.00');
  });

  it('lets the period follow the date again after a period picked by hand', async () => {
    const user = userEvent.setup();
    renderPage();
    await typeAmountAndMerchant(user);
    await user.click(screen.getByRole('combobox', { name: 'Budget period' }));
    await user.click(screen.getByRole('option', { name: 'None' }));
    await user.click(screen.getByRole('button', { name: 'Add another' }));
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    expect(createTransaction.mock.calls[0][0]).not.toHaveProperty('budget_period_id');

    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('October 2026'));
    await user.click(screen.getByRole('button', { name: /^Date / }));
    await user.click(await screen.findByRole('button', { name: 'Go to the Next Month' }));
    await user.click(await screen.findByRole('button', { name: /November 3rd, 2026/ }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('November 2026'));
  });

  // A month closed while the pile was being entered takes no more transactions.
  it('offers no period for the next one when the kept date falls in one closed meanwhile', async () => {
    let finish: (value: object) => void = () => {};
    createTransaction.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const user = userEvent.setup();
    const view = renderPage();
    await typeAmountAndMerchant(user);
    await user.click(screen.getByRole('button', { name: 'Add another' }));
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    // The periods are read again (closed now) while the save is on its way.
    periods.splice(0, 1, period(10, 'October 2026', '2026-10-01', '2026-10-31', 10, '2026-10-15T11:00:00Z'));
    view.rerender(
      <Theme>
        <Routes>
          <Route path="/accounts/:accountUuid/add-transaction" element={<AddTransactionPage />} />
        </Routes>
      </Theme>,
    );
    finish({});
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Amount' })).toHaveValue(''));
    expect(screen.getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('None');
  });

  it('keeps the form as typed when the save is refused', async () => {
    const reason = 'October 2026 is closed. Reopen it to change its transactions.';
    createTransaction.mockRejectedValue(Object.assign(new Error(reason), { status: 409, code: 'BUDGET_PERIOD_CLOSED' }));
    const user = userEvent.setup();
    renderPage();
    await fillEverything(user);
    await user.click(screen.getByRole('button', { name: 'Add another' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
    expect(toast.success).not.toHaveBeenCalled();
    expectAsFilled();
    expect(screen.getByRole('button', { name: 'Add another' })).toBeEnabled();

    // Tried again with Ctrl+Enter, refused again: still as typed.
    await user.click(screen.getByRole('textbox', { name: 'Description' }));
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add another' })).toBeEnabled());
    expectAsFilled();
  });

  // A new merchant is added when it is chosen ("Add …"), before the transaction is saved: a
  // refused save keeps it, so trying again doesn't add it twice.
  it('adds a new merchant once when the save is refused and tried again', async () => {
    createMerchant.mockResolvedValue({ id: 9, uuid: 'm9', name: 'Night Market' });
    createTransaction.mockRejectedValueOnce(Object.assign(new Error('Refused'), { status: 409, code: 'BUDGET_PERIOD_CLOSED' }));
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByRole('textbox', { name: 'Amount' }), '9');
    await user.click(screen.getByRole('button', { name: /^Merchant / }));
    await user.keyboard('Night Market');
    await user.click(screen.getByRole('option', { name: 'Add "Night Market"' }));
    await waitFor(() => expect(createMerchant).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Add another' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Refused'));
    expect(createMerchant).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Add another' }));
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(2));
    expect(createTransaction.mock.calls[1][0]).toMatchObject({ merchant_id: 9, amount: 9 });
    expect(createMerchant).toHaveBeenCalledTimes(1);
  });

  // The buttons are disabled while it is added; Ctrl+Enter waits too, rather than save with
  // the merchant chosen before and hand the new one to the next transaction.
  it('saves nothing with Ctrl+Enter while a new merchant is still being added', async () => {
    let added: (merchant: object) => void = () => {};
    createMerchant.mockReturnValue(new Promise((resolve) => { added = resolve; }));
    const user = userEvent.setup();
    renderPage();
    await typeAmountAndMerchant(user);
    await user.click(screen.getByRole('button', { name: /^Merchant / }));
    // The search opens on the merchant chosen.
    await user.clear(screen.getByRole('combobox', { name: 'Search merchants' }));
    await user.keyboard('Night Market');
    await user.click(screen.getByRole('option', { name: 'Add "Night Market"' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add another' })).toBeDisabled());
    await user.click(screen.getByRole('textbox', { name: 'Amount' }));
    await user.keyboard('{Control>}{Enter}{/Control}');
    await user.keyboard('{Enter}');
    expect(createTransaction).not.toHaveBeenCalled();

    added({ id: 9, uuid: 'm9', name: 'Night Market' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add another' })).toBeEnabled());
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(createTransaction).toHaveBeenCalledTimes(1));
    expect(createTransaction.mock.calls[0][0]).toMatchObject({ merchant_id: 9, amount: 12.5 });
  });
});
