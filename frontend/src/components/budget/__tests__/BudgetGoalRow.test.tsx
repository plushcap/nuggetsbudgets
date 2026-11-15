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

const goal = budgetPeriodItem(budgetPeriod(2026, 10), {
  id: 7, budget_item_name: 'Emergency Fund', expense_type: 'Savings', type: 'Goal', subtype: 'Goal',
  calculated_budget: '22.40', calculated_actual: '-21.28', calculated_remaining: '1.12',
  icon: 'piggy-bank', color: '#FEF08A', goal_target_date: '2026-12-31',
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

const renderRow = (list: keyof typeof ROWS, item: BudgetPeriodItem = goal) => {
  const actions = makeActions();
  const Row = ROWS[list];
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/budgets" element={<Row item={item} actions={actions} />} />
        <Route path="/goals/:uuid/view" element={<p>Goal page</p>} />
      </Routes>
    </Theme>,
    { route: '/budgets' },
  );
  return actions;
};

// A goal's row is the same component as every other item's, in both lists: what differs is
// what it shows of a goal.
describe.each(['wide', 'phone'] as const)("a goal's row in the %s list", (list) => {
  it('shows the goal, its target date and its figures: what it saved as a size', () => {
    renderRow(list);
    expect(screen.getByRole('link', { name: 'Emergency Fund' })).toHaveAttribute('href', `/goals/${goal.budget_item_uuid}/view`);
    expect(screen.getByText('Target Dec 31, 2026')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit budget for Emergency Fund, $22.40' })).toBeInTheDocument();
    // Its actual is pre-signed (money set aside is negative); the row shows its size.
    expect(screen.getByText(list === 'wide' ? '$21.28' : '$21.28 saved of')).toBeInTheDocument();
    expect(screen.getByText('$1.12')).toBeInTheDocument();
    expect(screen.queryByText(/\(\$21\.28\)/)).toBeNull();
  });

  // 1.12 of 22.40 left read "Critical" on the goal's card: an expense's word, for money saved.
  it("has no expense's status word; its target date says where it stands until it is Funded", () => {
    renderRow(list);
    expect(screen.queryByText(/^(On track|Near limit|Warning|Critical|Over|Spent|Paid)$/)).toBeNull();
  });

  it('says Funded once it has set aside its budget', () => {
    renderRow(list, { ...goal, calculated_actual: '-22.40', calculated_remaining: '0.00' } as unknown as BudgetPeriodItem);
    expect(screen.getByText('Funded')).toBeInTheDocument();
  });

  it('opens the goal from its name', async () => {
    renderRow(list);
    await userEvent.click(screen.getByRole('link', { name: 'Emergency Fund' }));
    expect(await screen.findByText('Goal page')).toBeInTheDocument();
  });

  it("offers View and Edit in its menu, and no Archive: a goal's own page retires it", async () => {
    const actions = renderRow(list);
    await userEvent.click(screen.getByRole('button', { name: 'Budget item actions' }));
    const menu = await screen.findByRole('menu');
    // The phone's menu also holds Activity, which the wide row has as a button.
    expect(within(menu).getAllByRole('menuitem').map((entry) => entry.textContent?.trim()))
      .toEqual(list === 'wide' ? ['View', 'Edit'] : ['Activity', 'View', 'Edit']);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Edit' }));
    expect(actions.editItem).toHaveBeenCalledWith(goal);
    // Move money is an expense's: budget moves between expenses only.
    expect(screen.queryByRole('button', { name: 'Transfer money' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Move money' })).toBeNull();
  });

  it('shows its activity: its budget changes and what was set aside this period', async () => {
    const actions = renderRow(list);
    if (list === 'wide') {
      await userEvent.click(screen.getByRole('button', { name: 'View activity' }));
    } else {
      await userEvent.click(screen.getByRole('button', { name: 'Budget item actions' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Activity' }));
    }
    expect(actions.activity).toHaveBeenCalledWith(goal);
  });
});
