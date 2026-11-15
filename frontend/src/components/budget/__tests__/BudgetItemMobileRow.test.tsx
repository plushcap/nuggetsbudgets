import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { budgetPeriod, budgetPeriodItem } from '../../../test/fixtures';
import type { BudgetPeriodItem } from '../../../services/api';
import BudgetItemMobileRow from '../BudgetItemMobileRow';
import type { BudgetRowActions } from '../budgetRowActions';
import type { InlineBudgetEdit } from '../useInlineBudgetEdit';
import { ABOVE_STRETCHED_LINK } from '../../StretchedLink';

// jsdom lacks the pointer-capture and scroll APIs Radix DropdownMenu calls.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

/** Whether an element sits in a box raised above the row's stretched link. */
const aboveLink = (el: HTMLElement) => Boolean(el.closest(ABOVE_STRETCHED_LINK.split(' ').map((c) => `[class~="${c}"]`).join('')));

const october = budgetPeriod(2026, 10);
const item = budgetPeriodItem(october, {
  id: 9, budget_item_name: 'Groceries', expense_type: 'Expense', type: 'Monthly', subtype: 'Flexible',
  calculated_budget: '400.00', calculated_actual: '-120.00', calculated_remaining: '280.00',
}) as unknown as BudgetPeriodItem;

const edit: InlineBudgetEdit = {
  budgetOf: (row) => parseFloat(String(row.calculated_budget)),
  isEditing: () => false,
  editingValue: () => '',
  startEdit: vi.fn(),
  change: vi.fn(),
  keyDown: vi.fn(),
  blur: vi.fn(),
};

const renderRow = (row: BudgetPeriodItem = item) => {
  const actions: BudgetRowActions = {
    edit, view: vi.fn(), editItem: vi.fn(), retire: vi.fn(), transfer: vi.fn(), activity: vi.fn(),
  };
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/budgets" element={<BudgetItemMobileRow item={row} actions={actions} />} />
        <Route path="/budget-items/:uuid/view" element={<p>Item page</p>} />
      </Routes>
    </Theme>,
    { route: '/budgets?period=2026-10' },
  );
  return actions;
};

// The phone's card opened the item from an onClick on the Card, which no keyboard reaches. Its
// name is a link stretched over its row (an ::after jsdom doesn't lay out), and the row's own
// controls sit above it.
describe('BudgetItemMobileRow', () => {
  it('opens the item by its name link, stretched over the row, and not from a click handler on the row', async () => {
    const actions = renderRow();
    const link = screen.getByRole('link', { name: 'Groceries' });
    expect(link).toHaveAttribute('href', `/budget-items/${item.budget_item_uuid}/view`);
    expect(link).toHaveClass('after:absolute', 'after:inset-0');

    await userEvent.click(link.closest('[data-budget-row]') as HTMLElement);
    expect(actions.view).not.toHaveBeenCalled();
    expect(screen.queryByText('Item page')).not.toBeInTheDocument();

    link.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText('Item page')).toBeInTheDocument();
  });

  it('keeps its budget and its menu above the link, each doing its own thing', async () => {
    const actions = renderRow();
    const budget = screen.getByRole('button', { name: 'Edit budget for Groceries, $400.00' });
    expect(aboveLink(budget)).toBe(true);
    await userEvent.click(budget);
    expect(edit.startEdit).toHaveBeenCalledWith(item);
    expect(screen.queryByText('Item page')).not.toBeInTheDocument();

    expect(aboveLink(screen.getByRole('button', { name: 'Budget item actions' }))).toBe(true);
    expect(actions.view).not.toHaveBeenCalled();
  });

  // The wide list has Move money and Activity as buttons; the phone's row has no room for
  // them, so its menu holds them.
  it('moves money and shows activity from its menu', async () => {
    const actions = renderRow();
    await userEvent.click(screen.getByRole('button', { name: 'Budget item actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((entry) => entry.textContent?.trim()))
      .toEqual(['Move money', 'Activity', 'View', 'Edit', 'Archive or delete…']);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Move money' }));
    expect(actions.transfer).toHaveBeenCalledWith(item);

    await userEvent.click(screen.getByRole('button', { name: 'Budget item actions' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Activity' }));
    expect(actions.activity).toHaveBeenCalledWith(item);
  });

  it('says what the item has left, and its actual of its planned in words', () => {
    renderRow();
    expect(screen.getByText('$280.00')).toBeInTheDocument();
    // An expense's spending is pre-signed (negative): the line says its size.
    expect(screen.getByText('$120.00 spent of')).toBeInTheDocument();
  });

  it.each([
    ['an expense refunded more than it spent', { calculated_actual: '20.00', calculated_remaining: '420.00' }, '+$20.00 of'],
    ['an income item', { expense_type: 'Income' as const, subtype: 'Paycheck' as const, calculated_actual: '150.00', calculated_remaining: '-250.00' }, '$150.00 received of'],
  ])('words the actual of %s as it is', (_what, overrides, line) => {
    renderRow({ ...item, ...overrides } as unknown as BudgetPeriodItem);
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('has Activity and no Move money for an income item, which has no budget to move', async () => {
    const income = { ...item, expense_type: 'Income', subtype: 'Paycheck' } as unknown as BudgetPeriodItem;
    const actions = renderRow(income);
    await userEvent.click(screen.getByRole('button', { name: 'Budget item actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((entry) => entry.textContent?.trim())).toEqual(['Activity', 'View', 'Edit', 'Archive or delete…']);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Activity' }));
    expect(actions.activity).toHaveBeenCalledWith(income);
  });
});
