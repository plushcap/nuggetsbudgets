import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { budgetPeriod, budgetPeriodItem } from '../../../test/fixtures';
import type { BudgetPeriodItem } from '../../../services/api';
import BudgetItemDesktopRow from '../BudgetItemDesktopRow';
import BudgetItemMobileRow from '../BudgetItemMobileRow';
import type { BudgetRowActions } from '../budgetRowActions';
import type { InlineBudgetEdit } from '../useInlineBudgetEdit';

// A savings goal isn't a budget item, so no row is a goal's. Money set aside for savings is a
// Savings line, Monthly · Fixed, which the checking side of each savings move is filed under:
// an ordinary expense row.
const savings = budgetPeriodItem(budgetPeriod(2026, 10), {
  id: 7, budget_item_name: 'Savings', expense_type: 'Expense', type: 'Monthly', subtype: 'Fixed',
  calculated_budget: '500.00', calculated_actual: '-500.00', calculated_remaining: '0.00',
}) as unknown as BudgetPeriodItem;

const edit: InlineBudgetEdit = {
  budgetOf: (item) => parseFloat(String(item.calculated_budget)),
  isEditing: () => false,
  editingValue: () => '',
  startEdit: vi.fn(),
  change: vi.fn(),
  keyDown: vi.fn(),
  blur: vi.fn(),
};
const makeActions = (): BudgetRowActions => ({
  edit, view: vi.fn(), editItem: vi.fn(), retire: vi.fn(), transfer: vi.fn(), activity: vi.fn(),
});

const ROWS = { wide: BudgetItemDesktopRow, phone: BudgetItemMobileRow } as const;

const renderRow = (list: keyof typeof ROWS) => {
  const actions = makeActions();
  const Row = ROWS[list];
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/budgets" element={<Row item={savings} actions={actions} />} />
        <Route path="/budget-items/:uuid/view" element={<p>Budget item page</p>} />
        <Route path="/goals/:uuid/view" element={<p>Goal page</p>} />
      </Routes>
    </Theme>,
    { route: '/budgets' },
  );
  return actions;
};

describe.each(['wide', 'phone'] as const)('a Savings line in the %s list', (list) => {
  it('is an expense row: its own page, its spending pre-signed, and a status word', async () => {
    renderRow(list);
    const link = screen.getByRole('link', { name: 'Savings' });
    expect(link).toHaveAttribute('href', `/budget-items/${savings.budget_item_uuid}/view`);
    expect(link.closest('[data-budget-row]')).toHaveAttribute('data-budget-row', 'expense');
    expect(screen.getByText(list === 'wide' ? '($500.00)' : '$500.00 spent of')).toBeInTheDocument();
    // A fixed line spent to the cent is Paid, as any bill is.
    expect(screen.getByText('Paid')).toBeInTheDocument();
    expect(screen.queryByText('Funded')).toBeNull();
    expect(screen.queryByText(/^Target /)).toBeNull();
    await userEvent.click(link);
    expect(await screen.findByText('Budget item page')).toBeInTheDocument();
  });

  it('offers Move money and Archive, as any expense does', async () => {
    const actions = renderRow(list);
    if (list === 'wide') expect(screen.getByRole('button', { name: 'Transfer money' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Budget item actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((entry) => entry.textContent?.trim()))
      .toEqual(list === 'wide' ? ['View', 'Edit', 'Archive or delete…'] : ['Move money', 'Activity', 'View', 'Edit', 'Archive or delete…']);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Archive or delete…' }));
    expect(actions.retire).toHaveBeenCalledWith(savings);
  });
});
