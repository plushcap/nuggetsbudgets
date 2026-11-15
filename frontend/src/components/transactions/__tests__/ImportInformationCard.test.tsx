import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import type { Transaction } from '../../../services/api';
import { ImportInformationCard } from '../ImportInformationCard';

/** What the bank's import said about a transaction, and the details kept under "Advanced". */

vi.mock('../../../utils/timezone', () => ({
  formatTimestampInApplicationTimezone: async (instant: string) => `at ${instant}`,
}));

const imported = (overrides: Partial<Transaction> = {}) =>
  ({
    id: 1,
    uuid: 'tx-1',
    amount: -40,
    is_import: true,
    import_amount: -42.5,
    import_description: 'POS 1234 CORNER STORE',
    import_payee: 'Corner Store',
    import_provider: 'simplefin',
    import_transaction_id: 'TRN-0001',
    import_posted_date: '2026-10-02T12:00:00.000Z',
    import_transacted_at: '2026-10-01T18:30:00.000Z',
    import_imported_at: '2026-10-03T06:00:00.000Z',
    import_pending: true,
    import_extra: { category: 'groceries' },
    ...overrides,
  }) as unknown as Transaction;

const renderCard = (transaction: Transaction) => render(<Theme><ImportInformationCard transaction={transaction} /></Theme>);

describe('ImportInformationCard', () => {
  it("shows what the bank sent: its text, its amount when it differs, and its times in the household's zone", async () => {
    renderCard(imported());
    expect(screen.getByText('Imported transaction')).toBeInTheDocument();
    expect(screen.getByText('Different from current amount')).toBeInTheDocument();
    // The bank's amount, in the ledger's negative format.
    expect(screen.getByText(/42\.50/)).toBeInTheDocument();
    expect(screen.getByText('POS 1234 CORNER STORE')).toBeInTheDocument();
    expect(screen.getByText('Pending at bank')).toBeInTheDocument();
    expect(screen.getByText(/"category": "groceries"/)).toBeInTheDocument();
    expect(await screen.findByText('at 2026-10-02T12:00:00.000Z')).toBeInTheDocument();
    expect(screen.getByText('at 2026-10-01T18:30:00.000Z')).toBeInTheDocument();
  });

  it('keeps the provider, the payee and the bank id under Advanced until it is opened', async () => {
    renderCard(imported());
    const advanced = screen.getByRole('button', { name: 'Advanced' });
    expect(advanced).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('TRN-0001')).not.toBeInTheDocument();
    await userEvent.click(advanced);
    expect(advanced).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('simplefin')).toBeInTheDocument();
    expect(screen.getByText('Corner Store')).toBeInTheDocument();
    expect(screen.getByText('TRN-0001')).toBeInTheDocument();
    expect(await screen.findByText('at 2026-10-03T06:00:00.000Z')).toBeInTheDocument();
    await userEvent.click(advanced);
    expect(screen.queryByText('TRN-0001')).not.toBeInTheDocument();
  });

  it('says a transaction entered by hand was, with nothing else to show', () => {
    renderCard(
      imported({
        is_import: false,
        import_amount: null,
        import_description: null,
        import_payee: null,
        import_provider: null,
        import_transaction_id: null,
        import_posted_date: null,
        import_transacted_at: null,
        import_imported_at: null,
        import_pending: false,
        import_extra: null,
      } as Partial<Transaction>),
    );
    expect(screen.getByText('Manually created')).toBeInTheDocument();
    expect(screen.queryByText('Original amount')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Advanced' })).not.toBeInTheDocument();
  });

  it("doesn't call the bank's amount different when it is the transaction's", () => {
    renderCard(imported({ import_amount: -40 } as Partial<Transaction>));
    expect(screen.queryByText('Original amount')).not.toBeInTheDocument();
  });
});
