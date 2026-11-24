import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { budgetPeriod, budgetPeriodItem } from '../../../test/fixtures';
import type { BudgetPeriodItem } from '../../../services/api';
import { computeAllSubtotals, deriveBudgetSections } from '../../../pages/budgetPageCalcs';
import BudgetDesktopList from '../BudgetDesktopList';
import BudgetMobileList from '../BudgetMobileList';
import { BUDGET_COLUMNS } from '../BudgetItemParts';
import { budgetGroups } from '../budgetGroups';
import type { BudgetCollapse } from '../useBudgetCollapse';
import type { BudgetRowActions } from '../budgetRowActions';

/**
 * The wide Budget list's columns. Measured in a browser at 1440px, nothing once lined up with
 * the column headings: the totals sat 20px right of them, the income rows' figures 8px, and the
 * Planned figures were centred in their button.
 *
 * jsdom lays nothing out, so this checks what the browser's layout hangs on: the headings, every
 * group's totals and every row are grids of the same columns, with the same padding out to the
 * card's edge, so each figure is in its heading's column whatever the line.
 */

const october = budgetPeriod(2026, 10);
const items = [
  budgetPeriodItem(october, {
    id: 1, budget_item_name: 'Paycheck', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck',
    calculated_budget: '5000.00', calculated_actual: '5000.00', calculated_remaining: '0.00',
  }),
  budgetPeriodItem(october, {
    id: 2, budget_item_name: 'Rent', expense_type: 'Expense', type: 'Monthly', subtype: 'Fixed',
    calculated_budget: '1500.10', calculated_actual: '-1500.10', calculated_remaining: '0.00',
  }),
  budgetPeriodItem(october, {
    id: 3, budget_item_name: 'Vacation', expense_type: 'Expense', type: 'Envelope', subtype: 'Flexible',
    calculated_budget: '250.00', calculated_actual: '0.00', calculated_remaining: '650.00', rollover_target_amount: '1000.00',
  }),
  // Money set aside for savings: a Savings line (Monthly · Fixed), the checking side of the
  // month's savings move filed under it. A savings goal isn't a budget item: no row is one.
  budgetPeriodItem(october, {
    id: 4, budget_item_name: 'Savings', expense_type: 'Expense', type: 'Monthly', subtype: 'Fixed',
    calculated_budget: '400.00', calculated_actual: '-400.00', calculated_remaining: '0.00',
  }),
] as unknown as BudgetPeriodItem[];

const edit = {
  budgetOf: (item: BudgetPeriodItem) => parseFloat(String(item.calculated_budget)),
  isEditing: () => false,
  editingValue: () => '',
  startEdit: vi.fn(),
  change: vi.fn(),
  keyDown: vi.fn(),
  blur: vi.fn(),
};
const actions: BudgetRowActions = {
  edit, view: vi.fn(), editItem: vi.fn(), retire: vi.fn(), transfer: vi.fn(), activity: vi.fn(),
};
const collapseWith = (folded: string[] = []): BudgetCollapse => ({
  section: (name) => folded.includes(name),
  type: () => false,
  subtype: (section, type, subtype) => folded.includes(`${section}-${type}-${subtype}`),
  toggleSection: vi.fn(),
  toggleType: vi.fn(),
  toggleSubtype: vi.fn(),
});

const groupsFor = (collapse: BudgetCollapse) => {
  const sections = deriveBudgetSections(items);
  return budgetGroups(sections, computeAllSubtotals(sections, {}), collapse);
};

const renderGrid = (collapse: BudgetCollapse = collapseWith()) =>
  renderWithProviders(
    <Theme>
      <div data-testid="grid">
        <BudgetDesktopList groups={groupsFor(collapse)} actions={actions} />
      </div>
    </Theme>,
  );

/** The columns of a Radix Grid, as it sets them. */
const columnsOf = (el: Element | null) => (el instanceof HTMLElement ? el.style.getPropertyValue('--grid-template-columns') : '');

/** What a Radix element pads on the left and right, from its padding properties. */
const sidePadding = (el: HTMLElement | null) => [el?.style.getPropertyValue('--pl'), el?.style.getPropertyValue('--pr')];

/** Every line of the grid that has figure columns: the grid element, its text, and the element that pads it out to the card's edge. */
const figureLines = (grid: HTMLElement) =>
  [...grid.querySelectorAll<HTMLElement>('.rt-Grid')]
    .filter((line) => columnsOf(line) !== '')
    .map((line) => ({
      name: (line.textContent ?? '').replace(/\s+/g, ' ').trim(),
      columns: columnsOf(line),
      cells: line.children.length,
      // The headings and a group's header pad themselves; a row's grid sits in its padded row.
      padding: sidePadding(line.hasAttribute('data-budget-group') || line.classList.contains('caps-label') ? line : line.parentElement),
    }));

describe('BudgetDesktopList columns', () => {
  it('lays the headings, every group header and every row out in the same five columns, the same distance from the edge', () => {
    renderGrid();
    const lines = figureLines(screen.getByTestId('grid'));
    // The headings; Income, Monthly · Fixed and Envelopes · Flexible; and the four rows.
    expect(lines).toHaveLength(8);
    expect(lines[0].name).toBe('ItemPlannedActualRemaining');
    for (const line of lines) {
      expect({ name: line.name, columns: line.columns, cells: line.cells, padding: line.padding })
        .toEqual({ name: line.name, columns: BUDGET_COLUMNS, cells: 5, padding: ['20px', '20px'] });
    }
  });

  it('names the columns in one row, each its own element', () => {
    renderGrid();
    const planned = screen.getByText('Planned');
    expect([...(planned.parentElement?.children ?? [])].map((heading) => heading.textContent)).toEqual(['Item', 'Planned', 'Actual', 'Remaining', '']);
  });

  it("puts a row's Planned figure at its column's right edge, as its heading is, not in the middle", () => {
    renderGrid();
    const buttons = screen.getAllByRole('button', { name: /^Edit budget for / });
    expect(buttons).toHaveLength(4);
    for (const button of buttons) expect(button).toHaveClass('w-full', 'justify-end');
  });

  it('gives each group one line of totals, in the order the page lists them', () => {
    renderGrid();
    const headers = [...screen.getByTestId('grid').querySelectorAll('[data-budget-group]')].map((header) => header.textContent);
    expect(headers).toEqual([
      'Income$5,000.00$5,000.00$0.00',
      // Rent and the Savings line: no group of goals.
      'Monthly · Fixed$1,900.10($1,900.10)$0.00',
      'Envelopes · Flexible$250.00$0.00$650.00',
    ]);
  });

  it('shows each kind of row its own actions: Activity for every row, Move money for an expense only', () => {
    renderGrid();
    const row = (name: string) => screen.getByRole('link', { name }).closest('[data-budget-row]') as HTMLElement;
    for (const name of ['Rent', 'Vacation', 'Savings']) {
      expect(within(row(name)).getByRole('button', { name: 'Transfer money' })).toBeInTheDocument();
      expect(within(row(name)).getByRole('button', { name: 'View activity' })).toBeInTheDocument();
    }
    for (const name of ['Paycheck']) {
      expect(within(row(name)).queryByRole('button', { name: 'Transfer money' })).toBeNull();
      expect(within(row(name)).getByRole('button', { name: 'View activity' })).toBeInTheDocument();
      expect(within(row(name)).getByRole('button', { name: 'Budget item actions' })).toBeInTheDocument();
    }
    // An envelope says what it holds against its target.
    expect(within(row('Vacation')).getByText('$650.00 of $1,000.00 · 65%')).toBeInTheDocument();
  });

  it('opens Move money and Activity for the row they are on', async () => {
    renderGrid();
    const rent = screen.getByRole('link', { name: 'Rent' }).closest('[data-budget-row]') as HTMLElement;
    await userEvent.click(within(rent).getByRole('button', { name: 'Transfer money' }));
    expect(actions.transfer).toHaveBeenCalledWith(items[1]);
    await userEvent.click(within(rent).getByRole('button', { name: 'View activity' }));
    expect(actions.activity).toHaveBeenCalledWith(items[1]);
  });
});

describe('the Budget lists fold a group under its header', () => {
  it.each([
    ['the wide list', BudgetDesktopList],
    ["the phone's list", BudgetMobileList],
  ])('in %s: a folded group keeps its header and totals, and drops its rows', async (_list, List) => {
    const collapse = collapseWith(['Income', 'Expense-Monthly-Fixed']);
    renderWithProviders(<Theme><List groups={groupsFor(collapse)} actions={actions} /></Theme>);
    expect(screen.queryByRole('link', { name: 'Paycheck' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Rent' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Savings' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Vacation' })).toBeInTheDocument();

    const income = screen.getByRole('button', { name: 'Income' });
    expect(income).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: 'Envelopes · Flexible' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('button', { name: 'Goals' })).toBeNull();
    await userEvent.click(income);
    expect(collapse.toggleSection).toHaveBeenCalledWith('Income');
    await userEvent.click(screen.getByRole('button', { name: 'Monthly · Fixed' }));
    expect(collapse.toggleSubtype).toHaveBeenCalledWith('Expense', 'Monthly', 'Fixed');
  });

  // An expense whose type or subtype the page has no name for was in the Expenses total and in
  // no list. It gets a group of its own, after the known ones.
  it('lists an expense of an unknown type or subtype in a group of its own, after the known ones', () => {
    const odd = budgetPeriodItem(october, {
      id: 9, budget_item_name: 'Odd one', expense_type: 'Expense', type: 'Monthly', subtype: null,
      calculated_budget: '10.00', calculated_actual: '-4.00', calculated_remaining: '6.00',
    }) as unknown as BudgetPeriodItem;
    const sections = deriveBudgetSections([...items, odd]);
    const groups = budgetGroups(sections, computeAllSubtotals(sections, {}), collapseWith());
    expect(groups.map((group) => group.title)).toEqual(['Income', 'Monthly · Fixed', 'Monthly · Other', 'Envelopes · Flexible']);
    const other = groups.find((group) => group.title === 'Monthly · Other');
    expect(other?.items.map((item) => item.budget_item_name)).toEqual(['Odd one']);
    expect(other?.totals).toMatchObject({ budget: 10, actual: -4, remaining: 6 });
    // Every expense is in exactly one group.
    const expenseRows = groups.filter((group) => group.key.startsWith('Expense-')).flatMap((group) => group.items);
    expect(expenseRows).toHaveLength(sections.expenseItems.length);
  });

  it("shows what each group has left in the phone's headers", () => {
    renderWithProviders(<Theme><BudgetMobileList groups={groupsFor(collapseWith())} actions={actions} /></Theme>);
    expect([...document.querySelectorAll('[data-budget-group]')].map((header) => header.textContent)).toEqual([
      'Income$0.00',
      'Monthly · Fixed$0.00',
      'Envelopes · Flexible$650.00',
    ]);
  });
});
