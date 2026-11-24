import { describe, it, expect } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { budgetPeriod, budgetPeriodItem } from '../../test/fixtures';
import type { BudgetPeriodItem } from '../../services/api';
import DashboardSummary from '../DashboardSummary';
import { dashboardBudget } from '../dashboard/dashboardFigures';
import type { DashboardPaths } from '../dashboard/DashboardCards';
import type { DashboardData, NetWorthFigure } from '../dashboard/useDashboardData';

const period = budgetPeriod(2026, 10);

/** Net worth of `amount` today (Nov 14), `change` more than 90 days before, with a day between them. */
const worthOf = (amount: number, change: number, start = '2026-08-16'): NetWorthFigure => ({
  amount,
  trend: [
    { day: start, netWorth: amount - change },
    { day: '2026-10-01', netWorth: amount + 50 },
    { day: '2026-11-14', netWorth: amount },
  ],
  change,
  since: start,
});

const paths: DashboardPaths = {
  budgets: '/budgets?period=2026-10',
  closeOut: '/close-out?period=2026-10',
  bills: '/bills?period=2026-10',
  myTasks: '/tasks?assignee=mine',
  allTasks: '/tasks?assignee=all',
  closedPeriodTasks: '/tasks?assignee=all&closedPeriod=true',
};

/** Home's data with the period's `items`, and whatever else a test sets. */
const dataWith = (items: Parameters<typeof budgetPeriodItem>[1][], overrides: Partial<DashboardData> = {}): DashboardData => ({
  periodKey: '2026-10',
  budget: {
    state: 'ready',
    value: items.length > 0 ? dashboardBudget(items.map((item) => budgetPeriodItem(period, item)) as unknown as BudgetPeriodItem[]) : null,
  },
  netWorth: { state: 'ready', value: worthOf(1200.5, 20.25) },
  bills: { state: 'ready', value: { remaining: 0, unpaid: [], overdue: [], untracked: false } },
  toReview: { state: 'ready', value: 0 },
  myTasks: { state: 'ready', value: 0 },
  closedPeriodReview: { state: 'ready', value: 0 },
  zeroBalance: { state: 'ready', value: null },
  openThreads: { state: 'ready', value: 0 },
  flaggedThreads: { state: 'ready', value: 0 },
  connections: { state: 'ready', value: { total: 0, disconnected: 0, delayed: 0, healthy: 0 } },
  recent: { state: 'ready', value: [] },
  goals: { state: 'ready', value: [] },
  accounts: [],
  ...overrides,
});

const show = (data: DashboardData, isCurrentMonth = true) =>
  renderWithProviders(
    <Theme>
      <DashboardSummary data={data} monthName="October" monthEnd="Oct 31" isCurrentMonth={isCurrentMonth} paths={paths} />
    </Theme>,
  );

/** A tile's link (its label), and the figure and the note it leads with. */
const tile = (name: string) => {
  const link = screen.getByRole('link', { name });
  const cell = link.closest('.stat');
  return { link, value: cell?.querySelector('[id$="-value"]'), note: cell?.querySelector('[id$="-note"]') };
};

describe('DashboardSummary', () => {
  // Rounded to whole dollars, -$0.01 showed as "($0)" in red.
  it('shows what is left this month to the cent, red only below zero', () => {
    show(
      dataWith([
        { id: 1, budget_item_name: 'Interest', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck', calculated_actual: '0.30' },
        { id: 2, budget_item_name: 'Stamps', type: 'Envelope', subtype: 'Flexible', calculated_budget: '0.31' },
      ]),
    );
    const left = tile('Left this month');
    expect(left.value).toHaveTextContent('($0.01)');
    expect(left.value).toHaveClass('text-[var(--red-11)]');
    expect(left.link).toHaveAttribute('href', '/close-out?period=2026-10');
  });

  it('shows nothing left as $0.00, not in red', () => {
    show(
      dataWith([
        { id: 1, budget_item_name: 'Interest', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck', calculated_actual: '0.30' },
        { id: 2, budget_item_name: 'Coffee', type: 'Envelope', subtype: 'Flexible', calculated_budget: '0.10' },
        { id: 3, budget_item_name: 'Tea', type: 'Envelope', subtype: 'Flexible', calculated_budget: '0.20' },
      ]),
    );
    const left = tile('Left this month');
    expect(left.value).toHaveTextContent('$0.00');
    expect(left.value).toHaveClass('text-[var(--gray-12)]');
  });

  // The plan check is about the plan (planned income against what it assigns), never about what came in.
  it('checks the plan apart from what is left: over, unassigned or balanced', () => {
    // Money set aside for savings is a Savings line (Monthly · Fixed): an expense the plan assigns.
    const plan = (income: string, rent: string, savings: string) =>
      dataWith([
        { id: 1, budget_item_name: 'Pay', expense_type: 'Income', subtype: 'Paycheck', calculated_budget: income, calculated_actual: '10.00' },
        { id: 2, budget_item_name: 'Rent', calculated_budget: rent },
        { id: 3, budget_item_name: 'Savings', calculated_budget: savings },
      ]);

    const over = show(plan('1000.00', '900.00', '150.25'));
    expect(tile('Plan check').value).toHaveTextContent('Over by $50.25');
    expect(tile('Plan check').link).toHaveAttribute('href', '/budgets?period=2026-10');
    expect(screen.getByText('Plan: assign $50.25 less to balance it')).toBeInTheDocument();
    // What is left is the statement's: $10.00 in, nothing spent and nothing moved to savings yet.
    // A savings goal isn't in the budget: no goal's plan comes off it.
    expect(tile('Left this month').value).toHaveTextContent('$10.00');
    over.unmount();

    const unassigned = show(plan('1000.00', '900.00', '40.00'));
    expect(tile('Plan check').value).toHaveTextContent('$60.00 unassigned');
    unassigned.unmount();

    show(plan('1000.00', '900.00', '100.00'));
    expect(tile('Plan check').value).toHaveTextContent('Balanced');
  });

  it('draws where the income went: spending, envelopes and what is left, with no share for goals', () => {
    show(
      dataWith([
        { id: 1, budget_item_name: 'Pay', expense_type: 'Income', subtype: 'Paycheck', calculated_budget: '1000.00', calculated_actual: '1000.00' },
        { id: 2, budget_item_name: 'Rent', calculated_budget: '400.00', calculated_actual: '-400.00' },
        { id: 3, budget_item_name: 'Repairs', type: 'Envelope', subtype: 'Flexible', calculated_budget: '300.00' },
        // Moved to savings this month: the Savings line's actual, spending as any monthly line's.
        { id: 4, budget_item_name: 'Savings', calculated_budget: '200.00', calculated_actual: '-200.00' },
      ]),
    );
    expect(screen.getByRole('img', { name: /Spending 60\.0%, Envelopes 30\.0%, Left this month 10\.0%/ })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /Goals/ })).not.toBeInTheDocument();
    expect(screen.getByText(/of income has gone so far/)).toHaveTextContent('Where October’s $1,000.00 of income has gone so far');
  });

  it('names the month when it is not this one', () => {
    show(dataWith([{ id: 1, budget_item_name: 'Pay', expense_type: 'Income', subtype: 'Paycheck', calculated_actual: '5.00' }]), false);
    expect(tile('Left in October').value).toHaveTextContent('$5.00');
    expect(screen.getByText(/of income went/)).toBeInTheDocument();
  });

  // Net worth and the review count are today's whatever month is shown: beside a past month's figures they say so.
  it('says net worth and the review count are today’s when the month is not this one', () => {
    show(dataWith([], { toReview: { state: 'ready', value: 3 } }), false);
    expect(tile('Net worth today').note).toHaveTextContent('+$20.25 in the last 90 days');
    expect(screen.queryByRole('link', { name: 'Net worth' })).not.toBeInTheDocument();
    expect(tile('To review').note).toHaveTextContent('Open today, all members');
  });

  // The bar can only divide the parts' sum: when they come to more than the income, the line above it says so.
  it('says so when spending and envelopes come to more than the income', () => {
    show(
      dataWith([
        { id: 1, budget_item_name: 'Pay', expense_type: 'Income', subtype: 'Paycheck', calculated_budget: '1000.00', calculated_actual: '1000.00' },
        { id: 2, budget_item_name: 'Rent', calculated_budget: '600.00', calculated_actual: '-600.00' },
        { id: 3, budget_item_name: 'Repairs', type: 'Envelope', subtype: 'Flexible', calculated_budget: '300.00' },
        { id: 4, budget_item_name: 'Savings', calculated_budget: '200.50', calculated_actual: '-200.50' },
      ]),
    );
    expect(screen.getByText(/more than its/)).toHaveTextContent('October’s spending and envelopes come to $1,100.50, $100.50 more than its $1,000.00 of income');
    expect(screen.queryByText(/of income has gone so far/)).not.toBeInTheDocument();
    expect(tile('Left this month').value).toHaveTextContent('($100.50)');
  });

  // A month gone by with no due dates wasn't tracked: $0.00 "Nothing left to pay" would be a claim nobody checked.
  it('shows no bills figure for a past month without due dates', () => {
    show(dataWith([], { bills: { state: 'ready', value: { remaining: 0, unpaid: [], overdue: [], untracked: true } } }), false);
    const bills = tile('Bills due');
    expect(bills.value).toHaveTextContent('—');
    expect(bills.value).not.toHaveTextContent('$0.00');
    expect(bills.note).toHaveTextContent('No due dates for October');
  });

  it('draws net worth over the last 90 days with its change, the bills still to pay and what waits for review', () => {
    show(
      dataWith([], {
        bills: {
          state: 'ready',
          value: { remaining: 75.5, unpaid: [{}, {}] as never, overdue: [], untracked: false },
        },
        toReview: { state: 'ready', value: 7 },
      }),
    );
    const worth = tile('Net worth');
    // The chart in the figure's place: no amount written out, the trend said in words.
    expect(worth.value).not.toHaveTextContent('$');
    expect(screen.getByRole('img', { name: 'Net worth, from $1,180.25 on August 16 to $1,200.50 today' })).toBeInTheDocument();
    expect(worth.note).toHaveTextContent('+$20.25 in the last 90 days');
    expect(worth.note).toHaveClass('text-[var(--green-11)]');
    expect(worth.link).toHaveAttribute('href', '/reports/networth');

    const bills = tile('Bills due');
    expect(bills.value).toHaveTextContent('$75.50');
    expect(bills.note).toHaveTextContent('2 bills, through Oct 31');
    expect(bills.link).toHaveAttribute('href', '/bills?period=2026-10');

    const review = tile('To review');
    expect(review.value).toHaveTextContent('7');
    expect(review.link).toHaveAttribute('href', '/tasks?assignee=all');
  });

  it('shows a fall in net worth in red', () => {
    show(dataWith([], { netWorth: { state: 'ready', value: worthOf(900, -12.4) } }));
    expect(tile('Net worth').note).toHaveTextContent('($12.40) in the last 90 days');
    expect(tile('Net worth').note).toHaveClass('text-[var(--red-11)]');
  });

  it('shows no move in net worth in neither colour', () => {
    show(dataWith([], { netWorth: { state: 'ready', value: worthOf(900, 0) } }));
    expect(tile('Net worth').note).toHaveTextContent('$0.00 in the last 90 days');
    expect(tile('Net worth').note).toHaveClass('text-[var(--gray-11)]');
  });

  // A figure that didn't load is never a 0 someone might take for the answer.
  it('says a figure is unavailable when it did not load, and shows a dash while it loads', () => {
    show(
      dataWith([], {
        budget: { state: 'error' },
        netWorth: { state: 'error' },
        bills: { state: 'loading' },
        toReview: { state: 'error' },
      }),
    );
    expect(tile('Net worth').value).toHaveTextContent('Unavailable');
    expect(tile('Plan check').value).toHaveTextContent('Unavailable');
    expect(tile('Left this month').value).toHaveTextContent('Unavailable');
    expect(tile('Bills due').value).toHaveTextContent('—');
    expect(tile('To review').value).toHaveTextContent('Unavailable');
  });

  it('says so when the month has no budget yet', () => {
    show(dataWith([]));
    expect(tile('Plan check').value).toHaveTextContent('—');
    expect(tile('Plan check').note).toHaveTextContent('No budget for this month yet');
    expect(tile('Left this month').value).toHaveTextContent('—');
    expect(screen.queryByRole('img', { name: /Spending/ })).not.toBeInTheDocument();
  });

  // A history that starts later than 90 days ago: the change is since its first day, and says so.
  it('says since when when the history is shorter than 90 days', () => {
    show(dataWith([], { netWorth: { state: 'ready', value: worthOf(900, 40, '2026-10-01') } }));
    expect(tile('Net worth').note).toHaveTextContent('+$40.00 since October 1');
  });

  // A new ledger (or a history that didn't load) has no line to draw: today's figure, as before the chart.
  it('shows today’s figure when there is no earlier day to draw from', () => {
    show(dataWith([], { netWorth: { state: 'ready', value: { amount: 900, trend: [{ day: '2026-11-14', netWorth: 900 }], change: null, since: null } } }));
    expect(tile('Net worth').value).toHaveTextContent('$900.00');
    expect(tile('Net worth').note).toHaveTextContent('Assets less liabilities, today');
    expect(screen.queryByRole('img', { name: /^Net worth/ })).not.toBeInTheDocument();
  });

  it('reads out the day under the pointer in the note, and the change again when it leaves', () => {
    show(dataWith([]));
    const worth = tile('Net worth');
    const chart = screen.getByRole('img', { name: /^Net worth/ });
    chart.getBoundingClientRect = () => ({ left: 100, right: 300, top: 50, bottom: 100, width: 200, height: 50, x: 100, y: 50, toJSON: () => ({}) });
    const cell = worth.link.closest('.stat') as HTMLElement;

    // Halfway across three days is the middle one.
    fireEvent.pointerMove(cell, { clientX: 200, clientY: 70, pointerType: 'mouse' });
    expect(worth.note).toHaveTextContent('$1,250.50 on Oct 1');
    expect(worth.note).toHaveClass('text-[var(--gray-12)]');

    fireEvent.pointerMove(cell, { clientX: 300, clientY: 70, pointerType: 'mouse' });
    expect(worth.note).toHaveTextContent('$1,200.50 today');

    // Over the label, above the chart: nothing read out.
    fireEvent.pointerMove(cell, { clientX: 200, clientY: 20, pointerType: 'mouse' });
    expect(worth.note).toHaveTextContent('+$20.25 in the last 90 days');

    fireEvent.pointerMove(cell, { clientX: 100, clientY: 70, pointerType: 'mouse' });
    expect(worth.note).toHaveTextContent('$1,180.25 on Aug 16');
    fireEvent.pointerLeave(cell);
    expect(worth.note).toHaveTextContent('+$20.25 in the last 90 days');
    expect(worth.note).toHaveClass('text-[var(--green-11)]');
  });

  // A touch is a tap on the cell's link.
  it('reads nothing out for a touch', () => {
    show(dataWith([]));
    const worth = tile('Net worth');
    const chart = screen.getByRole('img', { name: /^Net worth/ });
    chart.getBoundingClientRect = () => ({ left: 100, right: 300, top: 50, bottom: 100, width: 200, height: 50, x: 100, y: 50, toJSON: () => ({}) });
    fireEvent.pointerMove(worth.link.closest('.stat') as HTMLElement, { clientX: 200, clientY: 70, pointerType: 'touch' });
    expect(worth.note).toHaveTextContent('+$20.25 in the last 90 days');
  });
});
