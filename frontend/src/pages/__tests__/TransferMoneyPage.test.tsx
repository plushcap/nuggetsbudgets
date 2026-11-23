import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Toaster } from 'react-hot-toast';
import { Route, Routes } from 'react-router-dom';
import { transferCreateSchema } from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import { pinTimeZone } from '../../test/timeZone';
import { apiError, mockApi } from '../../test/apiServer';
import { account, accountsResponse, budgetItem, budgetPeriod, uuidFor } from '../../test/fixtures';
import TransferMoneyPage from '../TransferMoneyPage';
import TransferForm from '../../components/transfer/TransferForm';

/**
 * Transfer Money against the API: the transfer it sends is one POST /transfer
 * takes (transferCreateSchema), between the accounts chosen, in today's budget period;
 * and a refusal is shown, not swallowed.
 */

Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
});

// Mid-October, so October's period is today's.
pinTimeZone('UTC', '2026-10-15T12:00:00Z');

const checking = account({ id: 1, name: 'Everyday checking', calculated_balance: '2000.00' });
const savings = account({ id: 2, name: 'Rainy day savings', account_type: 'savings', calculated_balance: '500.00' });
const card = account({ id: 3, name: 'Travel card', type: 'Liability', account_type: 'credit_card', account_group: 'credit cards', calculated_balance: '-300.00' });
const closed = account({ id: 4, name: 'Old checking', close_account: true });
const periods = [budgetPeriod(2026, 9), budgetPeriod(2026, 10), budgetPeriod(2026, 11)];
// What a savings move's side may be filed under: money set aside, and money drawn back.
const saving = budgetItem({ id: 7, name: 'Savings', expense_type: 'Expense' });
const fromSavings = budgetItem({ id: 8, name: 'From savings', expense_type: 'Income' });
// Transfer lines, whose actual counts in no budget total: not offered to a savings move.
const moves = budgetItem({ id: 9, name: 'Moves', expense_type: 'Transfer' });
const cardPayment = budgetItem({ id: 10, name: 'Card payment', expense_type: 'Transfer: Payment' });
// An envelope: "Left this month" counts its budget, not its actual.
const carFund = budgetItem({ id: 11, name: 'Car fund', expense_type: 'Expense', type: 'Envelope', subtype: null, rollover: true });
/** Which side a savings move usually counts on, as every warning says it. */
const USUAL =
  'A savings move usually counts on your spending account’s side: money leaving it under an expense line (saving), or money arriving in it under an income line (drawing on savings).';

let api: ReturnType<typeof mockApi>;
const routes = (overrides: Parameters<typeof mockApi>[0] = {}) => ({
  'GET /accounts': accountsResponse([checking, savings, card, closed]),
  'GET /budgets/periods': periods,
  'GET /budgets/items': [saving, fromSavings, moves, cardPayment, carFund],
  // What POST /transfer answers (transferResponseSchema): the two sides written, and the side
  // filed under a budget item (a savings move's), none here.
  'POST /transfer': { success: true, source_transaction_uuid: uuidFor(5, 1), destination_transaction_uuid: uuidFor(5, 2), budget_item_side: null },
  ...overrides,
});

const renderPage = (route = '/transfertransaction') =>
  renderWithProviders(
    <Theme>
      <Toaster />
      <Routes>
        <Route path="/transfertransaction" element={<TransferMoneyPage />} />
        <Route path="/transactions" element={<p>Transactions list</p>} />
      </Routes>
    </Theme>,
    { route },
  );

const choose = async (user: ReturnType<typeof userEvent.setup>, field: RegExp, option: string) => {
  await user.click(await screen.findByRole('combobox', { name: field }));
  await user.click(await screen.findByRole('option', { name: option }));
};

afterEach(() => vi.unstubAllGlobals());

describe('TransferMoneyPage', () => {
  beforeEach(() => {
    api = mockApi(routes());
  });

  it('sends the transfer POST /transfer takes, and goes back to the list', async () => {
    const user = userEvent.setup();
    renderPage();

    await choose(user, /^From/, 'Everyday checking');
    await choose(user, /^To/, 'Rainy day savings');
    await user.type(screen.getByRole('textbox', { name: /Amount/ }), '1,250.75');
    await user.click(screen.getByRole('button', { name: 'Transfer' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Transfer $1,250.75 from Everyday checking to Rainy day savings?');
    await user.click(within(dialog).getByRole('button', { name: 'Transfer' }));

    await waitFor(() => expect(api.calls('POST /transfer')).toHaveLength(1));
    const body = api.calls('POST /transfer')[0].body as Record<string, unknown>;
    expect(transferCreateSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({
      source_account_id: checking.id,
      destination_account_id: savings.id,
      amount: 1250.75,
      type: 'transfer',
      transaction_date: '2026-10-15',
      // Today's period, not the newest one.
      budget_period_id: periods[1].id,
    });
    expect(await screen.findByText('Transactions list')).toBeInTheDocument();
  });

  it('offers neither a closed account nor the source account as the destination', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('combobox', { name: /^From/ }));
    expect(screen.queryByRole('option', { name: 'Old checking' })).toBeNull();
    await user.click(screen.getByRole('option', { name: 'Everyday checking' }));

    await user.click(screen.getByRole('combobox', { name: /^To/ }));
    const offered = screen.getAllByRole('option').map((option) => option.textContent);
    expect(offered).toContain('Rainy day savings');
    expect(offered).not.toContain('Everyday checking');
    expect(offered).not.toContain('Old checking');
  });

  it('sends nothing until the form is complete, and says what is missing', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Transfer' }));

    expect(await screen.findByText('Source account is required')).toBeInTheDocument();
    expect(screen.getByText('Destination account is required')).toBeInTheDocument();
    expect(screen.getByText('Amount must be greater than zero')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.calls('POST /transfer')).toHaveLength(0);
  });

  it("shows the server's reason when it refuses the transfer, and stays on the form", async () => {
    api = mockApi(routes({ 'POST /transfer': apiError(400, 'Destination account is closed', 'VALIDATION_ERROR') }));
    const user = userEvent.setup();
    renderPage();

    await choose(user, /^From/, 'Everyday checking');
    await choose(user, /^To/, 'Travel card');
    await user.type(screen.getByRole('textbox', { name: /Amount/ }), '300');
    await user.click(screen.getByRole('button', { name: 'Transfer' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Transfer' }));

    expect(await screen.findByText('Destination account is closed')).toBeInTheDocument();
    expect(screen.queryByText('Transactions list')).toBeNull();
    expect(screen.getByRole('button', { name: 'Transfer' })).toBeEnabled();
  });

  // From and To share a row, with a button between them that swaps the two.
  it('swaps From and To', async () => {
    const user = userEvent.setup();
    renderPage();

    await choose(user, /^From/, 'Everyday checking');
    await choose(user, /^To/, 'Travel card');
    await user.click(screen.getByRole('button', { name: 'Swap From and To' }));
    expect(screen.getByRole('combobox', { name: /^From/ })).toHaveTextContent('Travel card');
    expect(screen.getByRole('combobox', { name: /^To/ })).toHaveTextContent('Everyday checking');

    await user.type(screen.getByRole('textbox', { name: /Amount/ }), '75');
    await user.click(screen.getByRole('button', { name: 'Transfer' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Transfer $75.00 from Travel card to Everyday checking?');
    await user.click(within(dialog).getByRole('button', { name: 'Transfer' }));
    await waitFor(() => expect(api.calls('POST /transfer')).toHaveLength(1));
    expect(api.calls('POST /transfer')[0].body).toMatchObject({ source_account_id: card.id, destination_account_id: checking.id });
  });

  // The kind is a switch that says what it records: the server names the merchant after the destination.
  it('sends the kind chosen, and says what each records', async () => {
    const user = userEvent.setup();
    renderPage();

    await choose(user, /^From/, 'Everyday checking');
    await choose(user, /^To/, 'Travel card');
    const kind = screen.getByRole('radiogroup', { name: 'Kind' });
    expect(within(kind).getByRole('radio', { name: 'Transfer' })).toBeChecked();
    expect(kind).toHaveAccessibleDescription(/recorded as transfers, under the merchant “Transfer: Travel card”/);
    await user.click(within(kind).getByRole('radio', { name: 'Payment' }));
    expect(kind).toHaveAccessibleDescription(/recorded as payments, under the merchant “Payment: Travel card”/);

    await user.type(screen.getByRole('textbox', { name: /Amount/ }), '300');
    await user.click(screen.getByRole('button', { name: 'Transfer' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Transfer' }));
    await waitFor(() => expect(api.calls('POST /transfer')).toHaveLength(1));
    expect(api.calls('POST /transfer')[0].body).toMatchObject({ type: 'payment' });
  });

  it('starts from the account a link names as the source', async () => {
    const user = userEvent.setup();
    renderPage(`/transfertransaction?source=${savings.uuid}`);

    await choose(user, /^To/, 'Everyday checking');
    await user.type(screen.getByRole('textbox', { name: /Amount/ }), '20');
    await user.click(screen.getByRole('button', { name: 'Transfer' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Transfer' }));

    await waitFor(() => expect(api.calls('POST /transfer')).toHaveLength(1));
    expect(api.calls('POST /transfer')[0].body).toMatchObject({ source_account_id: savings.id, destination_account_id: checking.id });
  });

  describe('a savings move', () => {
    /** The two sides' budget item pickers, by their labels. */
    const fromItem = () => screen.getByRole('button', { name: /^From side’s budget item/ });
    const toItem = () => screen.getByRole('button', { name: /^To side’s budget item/ });
    const pickItem = async (user: ReturnType<typeof userEvent.setup>, picker: () => HTMLElement, name: string) => {
      await user.click(picker());
      await user.click(await screen.findByRole('option', { name: new RegExp(name) }));
    };
    /** Fill in the accounts and the amount, and choose Savings move. */
    const start = async (user: ReturnType<typeof userEvent.setup>, from = 'Everyday checking', to = 'Rainy day savings') => {
      renderPage();
      await choose(user, /^From/, from);
      await choose(user, /^To$/, to);
      await user.type(screen.getByRole('textbox', { name: /Amount/ }), '500');
      await user.click(within(screen.getByRole('radiogroup', { name: 'Kind' })).getByRole('radio', { name: 'Savings move' }));
    };
    const submit = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('button', { name: 'Transfer' }));
      const dialog = await screen.findByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: 'Transfer' }));
      return dialog;
    };
    /** The warning a side whose sign doesn't fit its item's kind gets (a note), or null. */
    const warning = () => screen.queryByText(/A savings move usually counts on your spending account’s side/);
    const sent = async () => {
      await waitFor(() => expect(api.calls('POST /transfer')).toHaveLength(1));
      return api.calls('POST /transfer')[0].body as Record<string, unknown>;
    };

    it('is the third kind, after Transfer and Payment, with no budget item pickers on the other two', async () => {
      renderPage();
      const kind = await screen.findByRole('radiogroup', { name: 'Kind' });
      // Named in full, though a phone's segment says "Savings".
      const radios = within(kind).getAllByRole('radio');
      expect(radios).toHaveLength(3);
      expect(radios[0]).toHaveAccessibleName('Transfer');
      expect(radios[1]).toHaveAccessibleName('Payment');
      expect(radios[2]).toHaveAccessibleName('Savings move');
      expect(screen.queryByRole('button', { name: /budget item/ })).toBeNull();
    });

    it('says what it records, under the merchant the server names', async () => {
      const user = userEvent.setup();
      await start(user);
      expect(screen.getByRole('radiogroup', { name: 'Kind' })).toHaveAccessibleDescription(
        'Two linked transactions, under the merchant “Savings move: Rainy day savings”. Give one side a budget item to count it in the budget; the other side stays out.',
      );
    });

    it('sends the From side’s budget item, by uuid, and none for the To side', async () => {
      const user = userEvent.setup();
      await start(user);
      await pickItem(user, fromItem, 'Savings');
      const dialog = await submit(user);
      expect(dialog).toHaveTextContent('Transfer $500.00 from Everyday checking to Rainy day savings? The Everyday checking side (−$500.00) counts in the budget, under Savings.');
      expect(dialog).not.toHaveTextContent('Left this month');
      const body = await sent();
      expect(transferCreateSchema.safeParse(body).success).toBe(true);
      expect(body).toMatchObject({ type: 'savings move', from_budget_item_uuid: saving.uuid, budget_period_id: periods[1].id });
      expect(body).not.toHaveProperty('to_budget_item_uuid');
      expect(body).not.toHaveProperty('from_budget_item_id');
      expect(await screen.findByText('Transactions list')).toBeInTheDocument();
    });

    it('sends the To side’s budget item, by uuid, and none for the From side', async () => {
      const user = userEvent.setup();
      await start(user, 'Rainy day savings', 'Everyday checking');
      await pickItem(user, toItem, 'From savings');
      expect(await submit(user)).toHaveTextContent('The Everyday checking side (+$500.00) counts in the budget, under From savings.');
      const body = await sent();
      expect(transferCreateSchema.safeParse(body).success).toBe(true);
      expect(body).toMatchObject({ type: 'savings move', to_budget_item_uuid: fromSavings.uuid });
      expect(body).not.toHaveProperty('from_budget_item_uuid');
    });

    it('keeps a budget item with its account when From and To are swapped', async () => {
      const user = userEvent.setup();
      await start(user);
      await pickItem(user, fromItem, 'Savings');
      await user.click(screen.getByRole('button', { name: 'Swap From and To' }));
      // Checking is now the To account, and its side keeps the Savings item: money drawn back from
      // savings under an expense line, which may be meant (it offsets this month's saving). The
      // warning names no side to move it to, says which account's side fits, and it is sent.
      expect(warning()).toHaveTextContent(
        `+$500.00 under Savings, an expense line, counts as $500.00 coming back to spend, so Left this month goes up. ${USUAL} Keep it here only if Everyday checking is the account you spend from, and this money drawn back from savings offsets what this month put under Savings.`,
      );
      expect(await submit(user)).toHaveTextContent(
        'The Everyday checking side (+$500.00) counts in the budget, under Savings. +$500.00 under Savings, an expense line, counts as $500.00 coming back to spend, so Left this month goes up.',
      );
      const body = await sent();
      expect(body).toMatchObject({ type: 'savings move', to_budget_item_uuid: saving.uuid });
      expect(body).not.toHaveProperty('from_budget_item_uuid');
    });

    it('says the signed amount each side counts, and the account it is in', async () => {
      const user = userEvent.setup();
      await start(user);
      expect(fromItem()).toHaveAccessibleDescription('Optional. Counts −$500.00 leaving Everyday checking.');
      expect(toItem()).toHaveAccessibleDescription('Optional. Counts +$500.00 arriving in Rainy day savings.');
      // A new amount, said as it is typed.
      const amount = screen.getByRole('textbox', { name: /Amount/ });
      await user.clear(amount);
      await user.type(amount, '75.5');
      expect(fromItem()).toHaveAccessibleDescription('Optional. Counts −$75.50 leaving Everyday checking.');
    });

    it('warns of the savings account’s side under an expense line, says what it does, and still sends it', async () => {
      const user = userEvent.setup();
      await start(user);
      await pickItem(user, toItem, 'Savings');
      const shown = warning();
      expect(shown).toHaveTextContent(
        `+$500.00 under Savings, an expense line, counts as $500.00 coming back to spend, so Left this month goes up. ${USUAL} Keep it here only if Rainy day savings is the account you spend from, and this money drawn back from savings offsets what this month put under Savings.`,
      );
      expect(shown?.closest('[role="note"]')).not.toBeNull();
      expect(toItem()).toHaveAccessibleDescription(/counts as \$500\.00 coming back to spend/);
      // A warning, not a refusal.
      const dialog = await submit(user);
      expect(dialog).toHaveTextContent('The Rainy day savings side (+$500.00) counts in the budget, under Savings. +$500.00 under Savings');
      expect(await sent()).toMatchObject({ type: 'savings move', to_budget_item_uuid: saving.uuid });
    });

    it('warns of the savings account’s side under an income line, and says which account’s side fits', async () => {
      const user = userEvent.setup();
      await start(user, 'Rainy day savings', 'Everyday checking');
      await pickItem(user, fromItem, 'From savings');
      expect(warning()).toHaveTextContent(
        `−$500.00 under From savings, an income line, counts as $500.00 less income, so Left this month goes down. ${USUAL} Keep it here only if Rainy day savings is the account you spend from, and this money going back to savings takes back what this month counted under From savings.`,
      );
      expect(fromItem()).toHaveAccessibleDescription(/counts as \$500\.00 less income/);
    });

    it('warns of checking’s side under an income line on a move into savings, never pointing it at the savings account', async () => {
      const user = userEvent.setup();
      await start(user);
      await pickItem(user, fromItem, 'From savings');
      const shown = warning();
      expect(shown).toHaveTextContent(
        `−$500.00 under From savings, an income line, counts as $500.00 less income, so Left this month goes down. ${USUAL} Keep it here only if Everyday checking is the account you spend from, and this money going back to savings takes back what this month counted under From savings.`,
      );
      expect(shown).not.toHaveTextContent(/side \(|(From|To) side/);
      expect(await submit(user)).toHaveTextContent(
        'The Everyday checking side (−$500.00) counts in the budget, under From savings. −$500.00 under From savings, an income line, counts as $500.00 less income, so Left this month goes down.',
      );
      expect(await sent()).toMatchObject({ type: 'savings move', from_budget_item_uuid: fromSavings.uuid });
    });

    it('warns of money arriving under an envelope: its balance goes up, not Left this month', async () => {
      const user = userEvent.setup();
      await start(user, 'Rainy day savings', 'Everyday checking');
      await pickItem(user, toItem, 'Car fund');
      expect(warning()).toHaveTextContent(
        `+$500.00 under Car fund, an envelope, counts as $500.00 coming back into it, so its balance goes up by $500.00. Left this month doesn’t change. ${USUAL} Keep it here only if Everyday checking is the account you spend from, and this money drawn back from savings tops up the envelope.`,
      );
      expect(await submit(user)).toHaveTextContent(
        'The Everyday checking side (+$500.00) counts in the budget, under Car fund. +$500.00 under Car fund, an envelope, counts as $500.00 coming back into it, so its balance goes up by $500.00. Left this month doesn’t change.',
      );
    });

    it('doesn’t warn when the side’s sign fits its item, with no item, or on a transfer', async () => {
      const user = userEvent.setup();
      await start(user);
      expect(warning()).toBeNull();
      await pickItem(user, fromItem, 'Savings');
      expect(warning()).toBeNull();
      expect(fromItem()).not.toHaveAccessibleDescription(/Left this month/);
      // Moved to the other side, it warns; cleared, the warning goes.
      await pickItem(user, fromItem, 'No budget item');
      await pickItem(user, toItem, 'Savings');
      expect(warning()).not.toBeNull();
      await pickItem(user, toItem, 'No budget item');
      expect(warning()).toBeNull();
      // Money arriving under an income line fits.
      await pickItem(user, toItem, 'From savings');
      expect(warning()).toBeNull();
      // A transfer has no budget side to warn of.
      await pickItem(user, toItem, 'No budget item');
      await pickItem(user, toItem, 'Savings');
      await user.click(within(screen.getByRole('radiogroup', { name: 'Kind' })).getByRole('radio', { name: 'Transfer' }));
      expect(warning()).toBeNull();
    });

    it('offers no transfer line on either side, whose actual counts in no budget total', async () => {
      const user = userEvent.setup();
      await start(user);
      for (const picker of [fromItem, toItem]) {
        await user.click(picker());
        const offered = (await screen.findAllByRole('option')).map((option) => option.textContent ?? '');
        expect(offered.some((text) => text.includes('Savings'))).toBe(true);
        expect(offered.some((text) => text.includes('From savings'))).toBe(true);
        expect(offered.some((text) => text.includes('Moves') || text.includes('Card payment'))).toBe(false);
        await user.keyboard('{Escape}');
      }
    });

    it('may have no budget item on either side, which the budget then ignores', async () => {
      const user = userEvent.setup();
      await start(user);
      expect(await submit(user)).toHaveTextContent('Neither side counts in the budget.');
      const body = await sent();
      expect(body).toMatchObject({ type: 'savings move' });
      expect(Object.keys(body).filter((key) => key.includes('budget_item'))).toEqual([]);
    });

    it('turns the other side’s picker off once one side has a budget item, and back on when it is cleared', async () => {
      const user = userEvent.setup();
      await start(user);
      expect(toItem()).toBeEnabled();
      await pickItem(user, fromItem, 'Savings');
      expect(toItem()).toBeDisabled();
      expect(toItem()).toHaveAccessibleDescription(/Only one side counts in the budget/);
      await pickItem(user, fromItem, 'No budget item');
      expect(toItem()).toBeEnabled();
      await pickItem(user, toItem, 'From savings');
      expect(fromItem()).toBeDisabled();
      expect(fromItem()).toHaveTextContent('No budget item');
    });

    it('sends no budget item once the kind is changed back to a transfer', async () => {
      const user = userEvent.setup();
      await start(user);
      await pickItem(user, fromItem, 'Savings');
      await user.click(within(screen.getByRole('radiogroup', { name: 'Kind' })).getByRole('radio', { name: 'Transfer' }));
      await submit(user);
      const body = await sent();
      expect(body).toMatchObject({ type: 'transfer' });
      expect(Object.keys(body).filter((key) => key.includes('budget_item'))).toEqual([]);
    });

    it('needs a budget period for its budget item, and says so before sending', async () => {
      const user = userEvent.setup();
      await start(user);
      await pickItem(user, fromItem, 'Savings');
      await choose(user, /^Budget period/, 'No budget period');
      await user.click(screen.getByRole('button', { name: 'Transfer' }));
      expect(await screen.findByText('Choose the budget period the savings move counts in.')).toBeInTheDocument();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(api.calls('POST /transfer')).toHaveLength(0);
    });

    it('drops the period’s message once no item needs it, and from a plain transfer', async () => {
      const user = userEvent.setup();
      await start(user);
      await pickItem(user, fromItem, 'Savings');
      await choose(user, /^Budget period/, 'No budget period');
      await user.click(screen.getByRole('button', { name: 'Transfer' }));
      expect(await screen.findByText('Choose the budget period the savings move counts in.')).toBeInTheDocument();
      await pickItem(user, fromItem, 'No budget item');
      await waitFor(() => expect(screen.queryByText('Choose the budget period the savings move counts in.')).toBeNull());
      expect(screen.getByRole('combobox', { name: /^Budget period/ })).not.toHaveAttribute('aria-invalid');

      await pickItem(user, fromItem, 'Savings');
      await choose(user, /^Budget period/, 'No budget period');
      await user.click(screen.getByRole('button', { name: 'Transfer' }));
      expect(await screen.findByText('Choose the budget period the savings move counts in.')).toBeInTheDocument();
      await user.click(within(screen.getByRole('radiogroup', { name: 'Kind' })).getByRole('radio', { name: 'Transfer' }));
      await waitFor(() => expect(screen.queryByText('Choose the budget period the savings move counts in.')).toBeNull());
    });

    // Close-out's dialog gives the form every period, closed ones among them.
    it('never picks a closed period for its item, even the one of its date', async () => {
      const september = budgetPeriod(2026, 9, { closed_at: '2026-10-05T12:00:00.000Z' });
      const user = userEvent.setup();
      renderWithProviders(
        <Theme>
          <TransferForm accounts={[checking, savings] as never} budgetPeriods={[september, periods[1], periods[2]] as never} columns={1} />
        </Theme>,
      );
      await choose(user, /^From/, 'Everyday checking');
      await choose(user, /^To$/, 'Rainy day savings');
      await user.click(within(screen.getByRole('radiogroup', { name: 'Kind' })).getByRole('radio', { name: 'Savings move' }));
      await choose(user, /^Budget period/, 'No budget period');
      // A September day, whose period is closed: the item counts in today's open one.
      const date = screen.getByRole('textbox', { name: /^Date/ });
      await user.clear(date);
      await user.type(date, '09/15/2026{Enter}');
      expect(date).toHaveValue('Sep 15, 2026');
      await pickItem(user, fromItem, 'Savings');
      expect(screen.getByRole('combobox', { name: /^Budget period/ })).toHaveTextContent(periods[1].name);
    });

    it('picks the budget period of its date when an item is chosen without one', async () => {
      const user = userEvent.setup();
      await start(user);
      await choose(user, /^Budget period/, 'No budget period');
      await pickItem(user, fromItem, 'Savings');
      expect(screen.getByRole('combobox', { name: /^Budget period/ })).toHaveTextContent(periods[1].name);
    });
  });

  describe('a refusal of a savings move, in words', () => {
    const user = () => userEvent.setup();
    const attempt = async (answer: unknown) => {
      api = mockApi(routes({ 'POST /transfer': answer }));
      const u = user();
      renderPage();
      await choose(u, /^From/, 'Everyday checking');
      await choose(u, /^To$/, 'Rainy day savings');
      await u.type(screen.getByRole('textbox', { name: /Amount/ }), '500');
      await u.click(within(screen.getByRole('radiogroup', { name: 'Kind' })).getByRole('radio', { name: 'Savings move' }));
      await u.click(screen.getByRole('button', { name: /^From side’s budget item/ }));
      await u.click(await screen.findByRole('option', { name: /Savings/ }));
      await u.click(screen.getByRole('button', { name: 'Transfer' }));
      await u.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Transfer' }));
      await waitFor(() => expect(api.calls('POST /transfer')).toHaveLength(1));
    };
    const refused = (status: number, body: Record<string, unknown>) => ({ status, body: { requestId: `req-${status}`, ...body } });
    /** Every message shown: the toasts and the fields' errors. */
    const shownText = () => document.body.textContent ?? '';

    it('says why a budget period is needed (BUDGET_PERIOD_REQUIRED)', async () => {
      await attempt(
        refused(400, {
          error: 'A savings move filed under a budget item needs a budget period',
          code: 'BUDGET_PERIOD_REQUIRED',
          field: 'budget_period_uuid',
          message: "Choose the budget period the savings move counts in: the budget counts a budget item's transactions by the period they are filed under.",
        }),
      );
      expect((await screen.findAllByText(/Choose the budget period the savings move counts in/)).length).toBeGreaterThan(0);
      expect(shownText()).not.toContain('budget_period_uuid');
    });

    it('says a budget item is gone from the ledger (INVALID_REFERENCE), not its field', async () => {
      await attempt(
        refused(400, { error: "from_budget_item_uuid names a budget item that isn't in this tenant", code: 'INVALID_REFERENCE', field: 'from_budget_item_uuid' }),
      );
      expect((await screen.findAllByText(/The From side’s budget item isn’t in this ledger any more/)).length).toBeGreaterThan(0);
      expect(shownText()).not.toContain('from_budget_item_uuid');
    });

    it('keeps the server’s word on the field it refused while the kind is switched', async () => {
      await attempt(refused(400, { error: "budget_period_id does not name a budget period in this tenant", code: 'INVALID_REFERENCE', field: 'budget_period_id' }));
      const u = user();
      const gone = /That budget period isn’t in this ledger any more/;
      await waitFor(() => expect(screen.getByRole('combobox', { name: /^Budget period/ })).toHaveAccessibleDescription(gone));
      const kind = screen.getByRole('radiogroup', { name: 'Kind' });
      await u.click(within(kind).getByRole('radio', { name: 'Transfer' }));
      await u.click(within(kind).getByRole('radio', { name: 'Savings move' }));
      expect(screen.getByRole('combobox', { name: /^Budget period/ })).toHaveAccessibleDescription(gone);
    });

    it('shows a check’s sentence (VALIDATION_ERROR), and words its own for one that names a field', async () => {
      await attempt(
        refused(400, {
          error: 'Validation failed',
          code: 'VALIDATION_ERROR',
          message: 'A savings move is filed under a budget item on one side at most, the from side or the to side: on both they would cancel out.',
          details: [{ field: 'to_budget_item_uuid', message: 'A savings move is filed under a budget item on one side at most, the from side or the to side: on both they would cancel out.' }],
        }),
      );
      expect((await screen.findAllByText(/on one side at most/)).length).toBeGreaterThan(0);
    });

    it('never shows a field’s API name', async () => {
      await attempt(
        refused(400, {
          error: 'Validation failed',
          code: 'VALIDATION_ERROR',
          message: 'from_budget_item_uuid must be a uuid',
          details: [{ field: 'from_budget_item_uuid', message: 'from_budget_item_uuid must be a uuid' }],
        }),
      );
      expect((await screen.findAllByText('The transfer couldn’t be saved. Check the form and try again.')).length).toBeGreaterThan(0);
      expect(shownText()).not.toContain('from_budget_item_uuid');
    });

    it('says a transfer line’s budget item counts in no total (SAVINGS_MOVE_ITEM_KIND), on the side it was', async () => {
      await attempt(
        refused(400, {
          error: 'A savings move is filed under an income or an expense line, not a transfer line',
          code: 'SAVINGS_MOVE_ITEM_KIND',
          field: 'from_budget_item_uuid',
          message: "A savings move counts in the budget under an income or expense line. Transfer lines don't count in its totals.",
        }),
      );
      const words = 'The From side’s budget item is a transfer line, which counts in none of the budget’s totals. Choose an income or an expense line.';
      expect((await screen.findAllByText(words)).length).toBeGreaterThan(0);
      expect(screen.getByRole('button', { name: /^From side’s budget item/ })).toHaveAccessibleDescription(new RegExp(words.slice(0, 40)));
      expect(shownText()).not.toContain('from_budget_item_uuid');
      expect(shownText()).not.toContain('SAVINGS_MOVE_ITEM_KIND');
    });

    it('says a closed budget period is closed (BUDGET_PERIOD_CLOSED)', async () => {
      await attempt(refused(409, { error: 'October 2026 is closed', code: 'BUDGET_PERIOD_CLOSED', message: 'October 2026 is closed. Reopen it to change its transactions.' }));
      expect(await screen.findByText('October 2026 is closed. Reopen it to change its transactions.')).toBeInTheDocument();
    });
  });
});
