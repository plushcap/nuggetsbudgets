import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { accountResponseSchema } from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { account, budgetPeriod } from '../../../test/fixtures';
import ZeroBalanceAccountCard from '../ZeroBalanceAccountCard';
import type { Account, BudgetPeriod, ZeroBalanceAccount } from '../../../services/api';

const zero: ZeroBalanceAccount = {
  uuid: '0190c3a0-0000-7000-8000-000000000001',
  name: 'Payroll clearing',
  account_type: 'checking',
  icon: 'Wallet',
  color: '#3b82f6',
  period_balance: 0,
  current_balance: 0,
  is_balanced: true,
  adjustment_needed: 0,
  adjustment_direction: 'balanced',
};
/** The same account with the period leaving `periodBalance` in it. */
const left = (periodBalance: number): ZeroBalanceAccount => ({
  ...zero,
  period_balance: periodBalance,
  is_balanced: periodBalance === 0,
  adjustment_needed: Math.abs(periodBalance),
  adjustment_direction: periodBalance < 0 ? 'credit' : periodBalance > 0 ? 'debit' : 'balanced',
});

const october = budgetPeriod(2026, 10);
const november = budgetPeriod(2026, 11);
const periods = [october, november] as unknown as BudgetPeriod[];
/** The account's full row, which the transfer needs (its id, its type, its pay-from account). */
const full = accountResponseSchema.parse({ ...account({ id: 61, name: zero.name }), uuid: zero.uuid }) as unknown as Account;

const renderRow = (row: ZeroBalanceAccount, props: { fullAccounts?: Account[]; budgetPeriods?: BudgetPeriod[]; periodId?: string; atClose?: boolean } = {}) =>
  renderWithProviders(
    <Theme>
      <ul>
        <ZeroBalanceAccountCard account={row} periodId="p-1" fullAccounts={[]} budgetPeriods={[]} {...props} />
      </ul>
    </Theme>,
  );

describe('ZeroBalanceAccountCard', () => {
  it('is one row of the list, named by the account, with its type and its balance today', () => {
    renderRow({ ...zero, current_balance: 12.34 });
    const row = screen.getByRole('listitem');
    expect(within(row).getByText('Payroll clearing')).toBeInTheDocument();
    expect(row).toHaveTextContent('Checking Account · current balance $12.34');
  });

  // The audit's row names no institution; the ledger's own row of the account does.
  it("leads with the account's institution where the ledger knows it, on the tile and in the name", () => {
    const held = { ...full, institution_name: 'Harbor Mutual' } as Account;
    renderRow(zero, { fullAccounts: [held] });
    const row = screen.getByRole('listitem');
    expect(within(row).getByText('Harbor Mutual · Payroll clearing')).toBeInTheDocument();
    expect(within(row).getByText('HM')).toBeInTheDocument();
  });

  // A closed month's statement keeps no number: it is the account's own, from its row today.
  it("says the last four of the account's number beside its type", () => {
    renderRow({ ...zero, current_balance: 12.34 }, { fullAccounts: [{ ...full, account_number: '00-1234-5678' } as Account] });
    expect(screen.getByRole('listitem')).toHaveTextContent('Checking Account · ••5678 · current balance $12.34');
  });

  describe("the bank's balance", () => {
    const thisYear = new Date().getFullYear();
    const synced = (balance: number | null, at: string | null) =>
      ({ ...full, import_account_id: 'ACT-1', import_balance: balance, import_balance_date: at }) as Account;

    it("shows under the name with its day, in place of the ledger's", () => {
      renderRow({ ...zero, current_balance: 12.34 }, { fullAccounts: [synced(-113.83, `${thisYear}-06-15T12:00:00.000Z`)] });
      const row = screen.getByRole('listitem');
      expect(row).toHaveTextContent('Checking Account · bank balance ($113.83) as of Jun 15');
      expect(row).not.toHaveTextContent('current balance');
    });

    it('of zero is shown as one', () => {
      renderRow({ ...zero, current_balance: 12.34 }, { fullAccounts: [synced(0, `${thisYear}-06-15T12:00:00.000Z`)] });
      expect(screen.getByRole('listitem')).toHaveTextContent('bank balance $0.00 as of Jun 15');
    });

    it.each([
      ['no balance', null, `${thisYear}-06-15T12:00:00.000Z`],
      ['no date', 0, null],
    ])("gives way to the ledger's when a sync has given %s", (_what, balance, at) => {
      renderRow({ ...zero, current_balance: 12.34 }, { fullAccounts: [synced(balance, at)] });
      const row = screen.getByRole('listitem');
      expect(row).toHaveTextContent('current balance $12.34');
      expect(row).not.toHaveTextContent('bank balance');
    });

    // Disconnecting leaves the last figure on the account, and no sync will replace it.
    it("gives way to the ledger's once the account is disconnected", () => {
      const disconnected = { ...synced(-500, `${thisYear}-03-03T12:00:00.000Z`), import_account_id: null } as Account;
      renderRow({ ...zero, current_balance: 12.34 }, { fullAccounts: [disconnected] });
      const row = screen.getByRole('listitem');
      expect(row).toHaveTextContent('current balance $12.34');
      expect(row).not.toHaveTextContent('bank balance');
    });

    // A closed month shows its close; the bank's balance is today's.
    it("is left out of a closed month's row", () => {
      renderRow({ ...zero, current_balance: 12.34 }, { fullAccounts: [synced(-113.83, `${thisYear}-06-15T12:00:00.000Z`)], atClose: true });
      const row = screen.getByRole('listitem');
      expect(row).toHaveTextContent('balance at close $12.34');
      expect(row).not.toHaveTextContent('bank balance');
    });
  });

  it('goes by its own name alone when it has no institution, or its full row is not known', () => {
    renderRow(zero, { fullAccounts: [{ ...full, institution_name: null } as Account] });
    expect(within(screen.getByRole('listitem')).getByText('Payroll clearing')).toBeInTheDocument();
    expect(within(screen.getByRole('listitem')).getByText('PC')).toBeInTheDocument();
  });

  it('opens the transactions with one link, not a link around a button', () => {
    renderRow(zero);
    const link = screen.getByRole('link', { name: 'Transactions' });
    expect(link).toHaveAttribute('href', `/accounts/${zero.uuid}`);
    expect(within(link).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Transactions' })).toBeNull();
  });

  // What the period left, in the theme's status colours: nothing is green, a shortfall red, a
  // surplus the text's own ink with its note in red.
  it.each([
    [0, '$0.00', 'text-[var(--green-11)]', 'Balanced', 'text-[var(--green-11)]'],
    [-120, '($120.00)', 'text-[var(--red-11)]', 'Needs credit of $120.00', 'text-[var(--red-11)]'],
    [250.4, '$250.40', 'text-[var(--gray-12)]', 'Needs debit of $250.40', 'text-[var(--red-11)]'],
  ])('shows a period balance of %s as %s, and what would bring it to zero', (periodBalance, figure, figureTone, note, noteTone) => {
    // A balance today that no figure of the period repeats.
    renderRow({ ...left(periodBalance), current_balance: 9876.54 });
    expect(screen.getByText(figure).parentElement).toHaveClass(figureTone);
    expect(screen.getByText(note)).toHaveClass(noteTone);
  });

  // The account's balance was written with toLocaleString ("12.34", "(12.34)"), not as
  // money is shown (CLAUDE.md): the ledger's format, one below zero in parentheses.
  it.each([
    [12.34, '$12.34'],
    [-1234.5, '($1,234.50)'],
  ])('shows the current balance %s as money: %s', (current, text) => {
    renderRow({ ...zero, current_balance: current });
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  describe('its actions', () => {
    it('an unbalanced account shows them as buttons, the move named by the next month', async () => {
      renderRow(left(-120), { fullAccounts: [full], budgetPeriods: periods, periodId: october.uuid });
      expect(screen.getByRole('button', { name: 'Post transfer' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: `More for ${zero.name}` })).toBeNull();

      await userEvent.click(screen.getByRole('button', { name: 'Move to November' }));
      const dialog = await screen.findByRole('dialog', { name: 'Move balance to next period' });
      // The period's balance is what it offers to move.
      expect(within(dialog).getByRole('textbox', { name: 'Amount to move' })).toHaveValue('-120');
    });

    it('names no month when the next period does not exist yet, and the dialog says to create it', async () => {
      renderRow(left(-120), { fullAccounts: [full], budgetPeriods: [november] as unknown as BudgetPeriod[], periodId: november.uuid });
      await userEvent.click(screen.getByRole('button', { name: 'Move to next period' }));
      const dialog = await screen.findByRole('dialog', { name: 'Move balance to next period' });
      expect(within(dialog).getByText(/The next budget period doesn't exist yet/)).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Move balance' })).toBeDisabled();
    });

    it('a balanced account keeps the transfer and the move in a menu: both still work there', async () => {
      renderRow(zero, { fullAccounts: [full], budgetPeriods: periods, periodId: october.uuid });
      expect(screen.queryByRole('button', { name: 'Post transfer' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Move to November' })).toBeNull();

      await userEvent.click(screen.getByRole('button', { name: `More for ${zero.name}` }));
      expect(await screen.findByRole('menuitem', { name: 'Post transfer' })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('menuitem', { name: 'Move to November' }));
      expect(await screen.findByRole('dialog', { name: 'Move balance to next period' })).toBeInTheDocument();
    });

    it('offers no transfer for an account whose full row is not known', () => {
      renderRow(left(-120));
      expect(screen.queryByRole('button', { name: 'Post transfer' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Move to next period' })).toBeInTheDocument();
    });
  });
});
