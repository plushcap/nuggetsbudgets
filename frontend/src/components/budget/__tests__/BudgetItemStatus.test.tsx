import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { budgetPeriod, budgetPeriodItem } from '../../../test/fixtures';
import type { BudgetPeriodItem } from '../../../services/api';
import BudgetItemDesktopRow from '../BudgetItemDesktopRow';
import BudgetItemMobileRow from '../BudgetItemMobileRow';
import type { BudgetRowActions } from '../budgetRowActions';

/**
 * Each budget row's status, in the wide list's row and the phone's, as a dot and a word: an
 * expense at zero after spending shows Spent; an income envelope at zero after a reversal (a
 * negative actual this period) shows Expected: nothing received this period.
 */

const october = budgetPeriod(2026, 10);
const envelope = (id: number, name: string, expenseType: 'Expense' | 'Income') =>
  budgetPeriodItem(october, {
    id, budget_item_name: name, expense_type: expenseType, type: 'Envelope', subtype: 'Flexible', rollover: true,
    calculated_budget: '100.00', calculated_actual: '-50.00', calculated_remaining: '0.00',
  }) as unknown as BudgetPeriodItem;

const actions: BudgetRowActions = {
  edit: {
    budgetOf: (item) => parseFloat(String(item.calculated_budget)),
    isEditing: () => false,
    editingValue: () => '',
    startEdit: vi.fn(),
    change: vi.fn(),
    keyDown: vi.fn(),
    blur: vi.fn(),
  },
  view: vi.fn(), editItem: vi.fn(), retire: vi.fn(), transfer: vi.fn(), activity: vi.fn(),
};

const STATUS = /^(On track|Near limit|Warning|Critical|Over|Spent|Paid|Expected|Partly received|Received|Above plan|Funded)$/;

/** The tone of the dot beside a status word (StatusDot draws the two side by side). */
const dotTone = (word: HTMLElement) => word.parentElement?.querySelector('[data-tone]')?.getAttribute('data-tone');

describe('a budget row’s status', () => {
  it.each([
    ['an expense envelope', 'Spent', envelope(1, 'Car repairs', 'Expense')],
    ['an income envelope', 'Expected', envelope(2, 'Side income', 'Income')],
  ])('shows %s at zero after a negative actual as %s, in both lists', (_kind, status, item) => {
    renderWithProviders(
      <Theme>
        <BudgetItemDesktopRow item={item} actions={actions} />
        <BudgetItemMobileRow item={item} actions={actions} />
      </Theme>,
    );
    expect(screen.getAllByText(STATUS).map((word) => word.textContent)).toEqual([status, status]);
  });

  // Never colour only: every status is a dot and its word.
  it.each([
    ['On track', 'green', '-10.00', '90.00'],
    ['Near limit', 'amber', '-50.00', '50.00'],
    ['Warning', 'amber', '-75.00', '25.00'],
    ['Critical', 'red', '-96.00', '4.00'],
    ['Over', 'red', '-120.00', '-20.00'],
  ])('shows an expense as %s with a %s dot', (status, tone, actual, remaining) => {
    const spending = budgetPeriodItem(october, {
      id: 5, budget_item_name: 'Dining', expense_type: 'Expense', type: 'Monthly', subtype: 'Flexible',
      calculated_budget: '100.00', calculated_actual: actual, calculated_remaining: remaining,
    }) as unknown as BudgetPeriodItem;
    renderWithProviders(<Theme><BudgetItemDesktopRow item={spending} actions={actions} /></Theme>);
    const word = screen.getByText(STATUS);
    expect(word.textContent).toBe(status);
    expect(dotTone(word)).toBe(tone);
  });

  it('shows a fixed expense spent to the cent as Paid, in green', () => {
    const rent = budgetPeriodItem(october, {
      id: 6, budget_item_name: 'Rent', expense_type: 'Expense', type: 'Monthly', subtype: 'Fixed',
      calculated_budget: '1500.10', calculated_actual: '-1500.10', calculated_remaining: '0.00',
    }) as unknown as BudgetPeriodItem;
    renderWithProviders(<Theme><BudgetItemDesktopRow item={rent} actions={actions} /></Theme>);
    const word = screen.getByText(STATUS);
    expect(word.textContent).toBe('Paid');
    expect(dotTone(word)).toBe('green');
  });

  // The words and colours by design: income Expected (gray), Partly received (amber),
  // Received and Above plan (green).
  it.each([
    ['Expected', 'gray', '0.00'],
    ['Partly received', 'amber', '40.00'],
    ['Received', 'green', '100.00'],
    ['Above plan', 'green', '120.00'],
  ])('shows an income item that received what it did as %s, in %s', (status, colour, received) => {
    const pay = budgetPeriodItem(october, {
      id: 3, budget_item_name: 'Pay', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck',
      calculated_budget: '100.00', calculated_actual: received, calculated_remaining: '0.00',
    }) as unknown as BudgetPeriodItem;
    renderWithProviders(<Theme><BudgetItemDesktopRow item={pay} actions={actions} /></Theme>);
    const word = screen.getByText(STATUS);
    expect(word.textContent).toBe(status);
    expect(dotTone(word)).toBe(colour);
  });
});

// A savings goal isn't a budget item, so no row says Funded: money set aside is a Savings line
// (Monthly · Fixed), whose savings moves are its spending.
describe('a Savings line’s status', () => {
  it('shows a Savings line moved in full as Paid, in green, as any fixed line', () => {
    const savings = budgetPeriodItem(october, {
      id: 4, budget_item_name: 'Savings', expense_type: 'Expense', type: 'Monthly', subtype: 'Fixed',
      calculated_budget: '250.00', calculated_actual: '-250.00', calculated_remaining: '0.00',
    }) as unknown as BudgetPeriodItem;
    renderWithProviders(<Theme><BudgetItemMobileRow item={savings} actions={actions} /></Theme>);
    const word = screen.getByText(STATUS);
    expect(word.textContent).toBe('Paid');
    expect(dotTone(word)).toBe('green');
  });
});
