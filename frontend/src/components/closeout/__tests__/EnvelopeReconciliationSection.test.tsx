import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { accountResponseSchema } from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { account } from '../../../test/fixtures';
import type { Account, BudgetPeriod, EnvelopeReconciliation } from '../../../services/api';
import type { TransferFormData } from '../../transfer/TransferForm';
import EnvelopeReconciliationSection from '../EnvelopeReconciliationSection';

// The dialog's own form would round what it is given (CurrencyInput); stand in for it to
// see what the section itself pre-fills.
const prefills: Partial<TransferFormData>[] = [];
vi.mock('../../transfer/TransferModal', () => ({
  default: ({ initialValues }: { initialValues?: Partial<TransferFormData> }) => {
    if (initialValues) prefills.push(initialValues);
    return null;
  },
}));

/** An account row as the page has it: the API's, its money coerced to numbers (services/api/accounts.ts). */
const loaded = (row: ReturnType<typeof account>) => accountResponseSchema.parse(row) as unknown as Account;

const checking = loaded(account({ id: 51, name: 'Family checking' }));
const longTerm = loaded(account({
  id: 52, name: 'Reserve savings', account_type: 'savings', is_envelope_account: true,
  calculated_balance: '1880.91', default_pay_from_account_id: checking.id,
}));

const reconciliation = (amount: number, status: NonNullable<EnvelopeReconciliation['variance']>['status']): EnvelopeReconciliation => ({
  envelope_account: { uuid: longTerm.uuid, name: longTerm.name, icon: 'wallet', actual_balance: 1880.91 },
  budget_summary: { expected_balance: 850.6, envelope_items_count: 3, total_budgeted: 850.6, total_spent: 0 },
  variance: { amount, status, percentage: 121 },
});

describe('EnvelopeReconciliationSection', () => {
  // The loading and empty states drew a bare Info icon, with no tip behind it.
  it.each([
    ['loading', { isLoading: true }],
    ['with no envelope account', {}],
    ['unreconciled', { fullAccounts: [longTerm] }],
    ['reconciled', { reconciliation: reconciliation(0, 'balanced'), fullAccounts: [checking, longTerm] }],
  ])('explains the section from its tip when %s', async (_state, props) => {
    renderWithProviders(
      <Theme>
        <EnvelopeReconciliationSection reconciliation={null} {...props} />
      </Theme>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'About envelope account reconciliation' }));
    expect(await screen.findByText(/Verify that your envelope account's money through this month matches/)).toBeInTheDocument();
  });

  // With the accounts not loaded there is no envelope account to find, and that isn't
  // "No envelope account configured".
  it('says why it is unavailable when no envelope account is known', () => {
    renderWithProviders(
      <Theme>
        <EnvelopeReconciliationSection reconciliation={null} unavailable="failed" fullAccounts={[]} />
      </Theme>,
    );
    expect(screen.getByText('Envelope reconciliation unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No envelope account configured')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Configure envelope account' })).toBeNull();
  });

  it('offers to configure an envelope account when the ledger has none', () => {
    renderWithProviders(
      <Theme>
        <EnvelopeReconciliationSection reconciliation={null} fullAccounts={[checking]} />
      </Theme>,
    );
    expect(screen.getByText('No envelope account configured')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Configure envelope account' })).toHaveAttribute('href', '/accounts');
  });

  // The three figures, the advice for the variance's direction, and the transfer named for it.
  it.each([
    ['overfunded', 1030.31, '+$1,030.31', 'More than expected', 'Withdraw excess', 'Record unbudgeted income (e.g. interest), or withdraw the excess from Reserve savings'],
    ['underfunded', -50, '($50.00)', 'Less than expected', 'Deposit shortfall', 'Deposit $50.00 into Reserve savings'],
  ] as const)('an %s account shows its variance, what to do about it, and the transfer for it', (status, amount, figure, note, button, advice) => {
    renderWithProviders(
      <Theme>
        <EnvelopeReconciliationSection reconciliation={reconciliation(amount, status)} fullAccounts={[checking, longTerm]} />
      </Theme>,
    );
    expect(screen.getByText(figure)).toBeInTheDocument();
    expect(screen.getByText(note)).toBeInTheDocument();
    expect(screen.getByText(advice)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: button })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Envelope account' })).toHaveAttribute('href', `/accounts/${longTerm.uuid}`);
    expect(screen.getByRole('link', { name: 'Envelope budget' })).toHaveAttribute('href', '/budgets');
  });

  // The Budget page reads `?period=`: the link opens the budget of the period being closed.
  it("links to the budget of the period being closed", () => {
    const october = { id: 4, uuid: 'p-oct', name: 'October 2026', year: 2026, month_number: 10 } as unknown as BudgetPeriod;
    renderWithProviders(
      <Theme>
        <EnvelopeReconciliationSection reconciliation={reconciliation(-50, 'underfunded')} fullAccounts={[checking, longTerm]} budgetPeriods={[october]} periodId="p-oct" />
      </Theme>,
    );
    expect(screen.getByRole('link', { name: 'Envelope budget' })).toHaveAttribute('href', '/budgets?period=2026-10');
  });

  // A surplus is often income nobody budgeted: recording it comes first, on the envelope
  // account's add-transaction page, and withdrawing it is the second button. A shortfall has
  // one thing to do, and nothing to record.
  it('offers to record a surplus as income, and not a shortfall', () => {
    const { unmount } = renderWithProviders(
      <Theme>
        <EnvelopeReconciliationSection reconciliation={reconciliation(1030.31, 'overfunded')} fullAccounts={[checking, longTerm]} />
      </Theme>,
    );
    expect(screen.getByRole('link', { name: 'Record income' })).toHaveAttribute('href', `/accounts/${longTerm.uuid}/add-transaction`);
    expect(screen.getByRole('button', { name: 'Withdraw excess' })).toBeInTheDocument();
    unmount();

    renderWithProviders(
      <Theme>
        <EnvelopeReconciliationSection reconciliation={reconciliation(-50, 'underfunded')} fullAccounts={[checking, longTerm]} />
      </Theme>,
    );
    expect(screen.queryByRole('link', { name: 'Record income' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Deposit shortfall' })).toBeInTheDocument();
  });

  // Three figures share half the page: at a summary band's size a six-figure balance ran into
  // the next one. Each is a card's figure, on one line; where three don't fit, the last wrap under.
  it('draws each figure at a card\'s size, on one line', () => {
    renderWithProviders(
      <Theme>
        <EnvelopeReconciliationSection reconciliation={reconciliation(843932.34, 'overfunded')} fullAccounts={[checking, longTerm]} />
      </Theme>,
    );
    for (const figure of ['$1,880.91', '+$843,932.34']) {
      expect(screen.getByText(figure).parentElement).toHaveClass('figure-2', 'whitespace-nowrap');
    }
  });

  it('a balanced account says so and offers no transfer', () => {
    renderWithProviders(
      <Theme>
        <EnvelopeReconciliationSection reconciliation={reconciliation(0, 'balanced')} fullAccounts={[checking, longTerm]} />
      </Theme>,
    );
    expect(screen.getByText('Balanced')).toBeInTheDocument();
    expect(screen.getByText('Reserve savings holds exactly what the envelopes expect.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Withdraw|Deposit/ })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Record income' })).toBeNull();
  });

  it("pre-fills the transfer with the variance's whole cents, at two decimals", () => {
    // 1880.91 − 850.5999999999999 (600.10 + 250.20 + 0.30 in floats) is 1030.3100000000002.
    renderWithProviders(
      <Theme>
        <EnvelopeReconciliationSection
          reconciliation={reconciliation(1880.91 - (600.1 + 250.2 + 0.3), 'overfunded')}
          fullAccounts={[checking, longTerm]}
        />
      </Theme>,
    );
    expect(prefills[prefills.length - 1]).toMatchObject({
      amount: 1030.31,
      source_account_id: longTerm.id,
      destination_account_id: checking.id,
      type: 'transfer',
    });
  });
});
