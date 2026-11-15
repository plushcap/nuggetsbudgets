import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { budgetPeriod, budgetPeriodItem } from '../../../test/fixtures';
import type { BudgetPeriodItem } from '../../../services/api';
import OverspentItemsModal from '../OverspentItemsModal';

const october = budgetPeriod(2026, 10);
// Amounts as pg sends NUMERIC (strings), pre-signed: spending is negative.
const items = [
  budgetPeriodItem(october, { id: 31, budget_item_name: 'Internet', calculated_budget: '60.00', calculated_actual: '-80.00', calculated_remaining: '-20.00' }),
  budgetPeriodItem(october, { id: 32, budget_item_name: 'Dining out', calculated_budget: '200.00', calculated_actual: '-250.10', calculated_remaining: '-50.10' }),
] as unknown as BudgetPeriodItem[];

const renderModal = (rows: BudgetPeriodItem[] = items) =>
  renderWithProviders(
    <Theme>
      <OverspentItemsModal open onClose={() => {}} title="Overspent monthly expenses" items={rows} budgetPath="/budgets?period=2026-10" />
    </Theme>,
  );

describe('OverspentItemsModal', () => {
  it('lists the items furthest over first, each a link to its budget item, with its three figures', () => {
    renderModal();
    const dialog = screen.getByRole('dialog', { name: 'Overspent monthly expenses' });
    expect(within(dialog).getByText('2 items over budget this period.')).toBeInTheDocument();

    const rows = within(dialog).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getByRole('link').textContent)).toEqual(['Dining out', 'Internet']);
    expect(within(rows[0]).getByRole('link', { name: 'Dining out' })).toHaveAttribute('href', `/budget-items/${items[1].budget_item_uuid}/view`);

    // Budget, actual, remaining: a column each, in the ledger's format.
    const cells = within(rows[0]).getAllByRole('cell').map((cell) => cell.textContent);
    expect(cells).toEqual(['$200.00', '($250.10)', '($50.10)']);
  });

  // A phone has no room for four columns: the budget and the actual are also under the name,
  // shown there in place of their columns (which CSS hides; jsdom draws both).
  it("repeats the budget and the actual under the item's name, for a phone", () => {
    renderModal();
    const name = screen.getByRole('rowheader', { name: /Internet/ });
    expect(name).toHaveTextContent('Budget $60.00');
    expect(name).toHaveTextContent('Actual ($80.00)');
    expect(within(name).getByText(/Budget/).closest('.sm\\:hidden')).not.toBeNull();
    for (const header of ['Budget', 'Actual']) {
      expect(screen.getByRole('columnheader', { name: header })).toHaveClass('max-sm:hidden');
    }
  });

  // The period's own budget: a bare /budgets opened today's month when Close-Out was opened by address.
  it("leads to the period's budget, where money moves between items", () => {
    renderModal();
    expect(screen.getByRole('link', { name: 'Open budget' })).toHaveAttribute('href', '/budgets?period=2026-10');
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('says so when nothing is overspent', () => {
    renderModal([]);
    expect(screen.getByText('No overspent items.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
