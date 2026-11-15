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
const none: never[] = [];
// The ledger's budget periods: none, unless a test adds some.
const periods: { id: number; uuid: string; name: string; year: number; month_number: number; start_date: string; end_date: string; archived_at: null }[] = [];

vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/queries')>()),
  useAccountQuery: () => ({ data: account, isLoading: false }),
  useBudgetItemsQuery: () => ({ data: none, isLoading: false }),
  useBudgetPeriodsQuery: () => ({ data: periods, isLoading: false }),
  useMerchantsQuery: () => ({ data: merchants, isLoading: false }),
  useCreateMerchantMutation: () => ({ mutateAsync: createMerchant, isPending: false }),
  useCreateTransactionMutation: () => ({ mutateAsync: createTransaction, isPending: false }),
}));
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

      const date = screen.getByRole('button', { name: /^Date / });
      await waitFor(() => expect(date).toHaveFocus());
      expect(date).toHaveAttribute('id', 'add-tx-date-field');
      expect(date).toHaveAccessibleDescription('Pick the date.');
      expect(createTransaction).not.toHaveBeenCalled();
    } finally {
      startingDate.empty = false;
    }
  });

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
    await waitFor(() => expect(screen.getByRole('button', { name: /^Date / })).toHaveTextContent('Nov 3, 2026'));
    expect(screen.getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('None');
    expect(await fillAndSave()).not.toHaveProperty('budget_period_id');
  });
});
