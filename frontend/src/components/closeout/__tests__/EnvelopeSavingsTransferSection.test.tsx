import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import EnvelopeSavingsTransferSection from '../EnvelopeSavingsTransferSection';
import { parseUrlFilters } from '../../../utils/transactionFilterParams';

const transferred = vi.hoisted(() => ({ amount: 0 }));
vi.mock('../../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../hooks/queries')>()),
  useEnvelopeTransfersQuery: () => ({
    data: { data: { envelope_account: { uuid: 'env-1', name: 'Envelopes' }, net_transfer_amount: transferred.amount, transfer_count: 2 } },
    isLoading: false,
    error: null,
  }),
}));

type Props = Parameters<typeof EnvelopeSavingsTransferSection>[0];
type Items = Props['budgetPeriodItems'];
// Amounts as pg sends NUMERIC: strings.
const envelopes = (...rows: [budget: string, actual: string][]) =>
  rows.map(([budget, actual]) => ({ type: 'Envelope', calculated_budget: budget, calculated_actual: actual })) as unknown as Items;
const renderSection = (items: Items, props: Partial<Props> = {}, netTransfer = 0) => {
  transferred.amount = netTransfer;
  return renderWithProviders(
    <Theme>
      <EnvelopeSavingsTransferSection budgetPeriodItems={items} periodUuid="p-1" isLoading={false} {...props} />
    </Theme>,
  );
};
/** The figure on the statement line `label` starts. */
const figure = (label: string) => screen.getByText(label).closest('.kv-row')?.querySelector('dd')?.textContent;

describe('EnvelopeSavingsTransferSection', () => {
  // The link said ?type=transfer, which the account page doesn't read (its filter is
  // transactionType), so it showed every transaction.
  it("opens the envelope account's transactions filtered to its transfers", () => {
    renderSection([]);
    const target = new URL(screen.getByRole('link', { name: 'Transfer history (2)' }).getAttribute('href') as string, 'http://app');
    expect(target.pathname).toBe('/accounts/env-1');
    expect(parseUrlFilters(target.searchParams)).toEqual({ transactionType: 'transfer' });
    expect(screen.getByRole('link', { name: 'Envelope account' })).toHaveAttribute('href', '/accounts/env-1');
  });

  it('sets the transfer out as a statement: budget, less spending, expected, transferred', () => {
    renderSection(envelopes(['600.00', '-450.00'], ['100.00', '0.00']), {}, 250);
    expect(figure('Envelope budget')).toBe('$700.00');
    // What the envelopes spent comes off.
    expect(figure('Envelope spending')).toBe('($450.00)');
    expect(figure('Expected net to savings')).toBe('$250.00');
    expect(figure('Transferred this period')).toBe('$250.00');
    expect(figure('Difference')).toBe('$0.00');
  });

  // Without the period's items the statement would be worked out from none: a transfer of
  // $250.00 read as $250.00 over-transferred. It says the data didn't load.
  it("shows no statement when the period's items didn't load", () => {
    renderSection([], { itemsFailed: true }, 250);
    expect(screen.getByText('Failed to load envelope transfer data')).toBeInTheDocument();
    expect(screen.queryByText('Over-transferred')).toBeNull();
    expect(screen.queryByText('Transferred this period')).toBeNull();
  });

  describe('adds the envelopes up in whole cents', () => {
    it('shows a variance of nothing as $0.00, not ($0.00)', () => {
      // 0.10 + 0.20 − 0.30 is 5.55e-17 in floats, so the variance was −5.55e-17: "($0.00)".
      renderSection(envelopes(['0.10', '0.00'], ['0.20', '-0.30']));
      expect(figure('Difference')).toBe('$0.00');
      expect(screen.getByText('Balanced: within $0.50 of what was expected.')).toBeInTheDocument();
    });

    it('takes a variance of exactly 50 cents as within its 50 cents', () => {
      // 0.10 + 1.10 − 0.70 is 0.5000000000000002 in floats, just over the tolerance.
      renderSection(envelopes(['0.10', '0.00'], ['1.10', '-0.70']));
      expect(figure('Difference')).toBe('($0.50)');
      expect(screen.getByText('Balanced: within $0.50 of what was expected.')).toBeInTheDocument();
    });
  });

  describe('says which way the transfer is off, and what to do', () => {
    // An envelope that spent $10.00 of no budget expects $10.00 back out; nothing moved.
    const overspent = envelopes(['0.00', '-10.00']);

    it('more than expected: over-transferred, to take off the next month, named when it is known', () => {
      const { unmount } = renderSection(overspent);
      expect(figure('Over-transferred')).toBe('$10.00');
      expect(screen.getByText("Reduce next month's transfer by this amount.")).toBeInTheDocument();
      unmount();

      renderSection(overspent, { nextMonth: 'November' });
      expect(screen.getByText("Reduce November's transfer by this amount.")).toBeInTheDocument();
    });

    it('less than expected: what is still to transfer, as an amount', () => {
      renderSection(envelopes(['600.00', '-450.00']), {}, 100);
      expect(figure('Still to transfer')).toBe('$50.00');
      expect(screen.getByText('Transfer this much more to the envelope account to match the budget.')).toBeInTheDocument();
    });
  });
});
