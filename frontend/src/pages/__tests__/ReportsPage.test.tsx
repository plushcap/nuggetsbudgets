import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import type { currentNetWorthAnswerSchema } from '@nuggets/shared';
import type { z } from 'zod';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { budgetPeriod, budgetPeriodItem, reimbursableReport, spendingByMerchant, uuidFor } from '../../test/fixtures';
import { pinTimeZone } from '../../test/timeZone';
import ReportsPage from '../ReportsPage';

/**
 * The Reports hub: the selected period's summary, worked out from its budget items (the same
 * figures as the Budget page's "Actual" remaining), and a row per report with its latest
 * figure. The amounts here are made up.
 */

const periods = [budgetPeriod(2026, 1), budgetPeriod(2026, 2), budgetPeriod(2026, 3)];
const march = periods[2];

const items = [
  budgetPeriodItem(march, { id: 1, budget_item_name: 'Salary', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck', calculated_budget: '5000.00', calculated_actual: '5000.00' }),
  budgetPeriodItem(march, { id: 2, budget_item_name: 'Rent', subtype: 'Fixed', calculated_budget: '1200.00', calculated_actual: '-1200.00' }),
  // Flexible: one with a quarter of its plan left, one past its plan, one barely touched.
  budgetPeriodItem(march, { id: 3, budget_item_name: 'Food', subtype: 'Flexible', calculated_budget: '400.00', calculated_actual: '-300.00', calculated_remaining: '100.00' }),
  budgetPeriodItem(march, { id: 4, budget_item_name: 'Fuel', subtype: 'Flexible', calculated_budget: '100.00', calculated_actual: '-150.00', calculated_remaining: '-50.00' }),
  budgetPeriodItem(march, { id: 5, budget_item_name: 'Books', subtype: 'Flexible', calculated_budget: '80.00', calculated_actual: '-8.00', calculated_remaining: '72.00' }),
  budgetPeriodItem(march, { id: 6, budget_item_name: 'Car repairs', type: 'Envelope', subtype: null, calculated_budget: '500.00', calculated_remaining: '500.00' }),
];

const netWorth: z.input<typeof currentNetWorthAnswerSchema> = {
  current_net_worth: {
    snapshot_date: '2026-03-14',
    total_assets: '90500.25',
    total_liabilities: '12000.00',
    net_worth: '78500.25',
    account_count: 6,
    active_account_count: 5,
  },
};

// The merchant ranking's first page of one, for its total; the reimbursable tag's figures.
const merchants = spendingByMerchant({
  start_date: '2026-03-01',
  end_date: '2026-03-31',
  total_net: '-812.40',
  merchant_count: 4,
  no_merchant: { net: '0.00', transaction_count: 0 },
  top: [],
  page: 1,
  limit: 1,
  merchants: [],
});
const reimbursable = reimbursableReport({
  tag: { uuid: uuidFor(9, 1), name: 'Reimbursable', color: null, chosen_by_name: true },
  totals: { spent: '300.00', paid_back: '120.00', owed: '180.00', transaction_count: 4 },
  groups: [],
  outstanding: { total: 2, amount: '180.00', page: 1, limit: 1, rows: [] },
});

/** The month's money flow, as the report opens on it: only its totals are read here. */
const moneyFlow = (req: { query: URLSearchParams }) => ({
  flow_measure: 'actual',
  max_depth: 0,
  period: {
    start_date: null,
    end_date: null,
    budget_period_uuid: req.query.get('budget_period_uuid'),
    budget_period_name: null,
    basis: 'budget_period',
    planned_periods: null,
  },
  nodes: [{ id: 'root', label: 'Money flow', level: 0, color: '#64748b', side: 'root', kind: 'root', tag_uuid: null, value: 6450 }],
  links: [],
  totals: { money_in: 6450, money_out: 5000, saved: 1450, untagged_in: 250, untagged_out: 0 },
  _drilldown: {},
});

const ROUTES: Record<string, ApiRoute> = {
  'GET /reports/money-flow': moneyFlow,
  'GET /budgets/periods': periods,
  'GET /budgets/periods/:uuid/items': { success: true, data: items },
  'GET /net-worth/current': netWorth,
  'GET /settings/general': [],
  'GET /reports/spending-by-merchant': merchants,
  'GET /reports/reimbursable': reimbursable,
};

let api: ReturnType<typeof mockApi>;
const renderHub = (routes: Record<string, ApiRoute> = {}, route = '/reports?period=2026-03') => {
  api = mockApi({ ...ROUTES, ...routes });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/reports/*" element={<ReportsPage />} />
      </Routes>
    </Theme>,
    { route },
  );
};

const card = (name: string) => screen.findByRole('region', { name });
/** A report's row in "All reports": one link, named by its title, its description and its figure. */
const reportLink = (title: string) => within(screen.getByRole('region', { name: 'All reports' })).getByRole('link', { name: new RegExp(`^${title}`) });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('Reports hub', () => {
  // A day in March 2026, the newest of the fixture's periods.
  pinTimeZone('UTC', '2026-03-14T12:00:00Z');

  it('is named for the period it shows', async () => {
    renderHub();
    expect(await screen.findByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument();
    expect(await screen.findByText('Insights · March 2026')).toBeInTheDocument();
    expect(screen.getByText('Where every dollar went this month.')).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET /budgets/periods/:uuid/items')[0]?.params['uuid']).toBe(march.uuid));
  });

  it('opens on the household\'s month, and names another month when it shows one', async () => {
    const { unmount } = renderHub({}, '/reports');
    expect(await screen.findByText('Insights · March 2026')).toBeInTheDocument();
    unmount();

    renderHub({}, '/reports?period=2026-01');
    expect(await screen.findByText('Insights · January 2026')).toBeInTheDocument();
    expect(screen.getByText('Where every dollar went in January 2026.')).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET /budgets/periods/:uuid/items')[0]?.params['uuid']).toBe(periods[0].uuid));
    // What is left is "this month"'s only for the household's month today.
    const income = within(await card('Where income went'));
    expect(income.getByRole('progressbar', { name: 'Left in January 2026' })).toBeInTheDocument();
    expect(income.queryByRole('progressbar', { name: 'Left this month' })).not.toBeInTheDocument();
    // The money-flow report opens on the same month.
    expect(reportLink('Money flow')).toHaveAttribute('href', '/reports/sankey?period=2026-01');
    expect(await within(reportLink('Money flow')).findByText('Money in, Jan 2026')).toBeInTheDocument();
  });

  it('divides the income that came in among spending, envelopes and what is left, with no share for goals', async () => {
    renderHub();
    const income = within(await card('Where income went'));
    expect(income.getByText('$5,000.00').parentElement).toHaveTextContent('of $5,000.00 income');
    // Monthly spending is every monthly expense's actual: 1,200 + 300 + 150 + 8.
    const bar = (name: string) => income.getByRole('progressbar', { name });
    expect(bar('Monthly spending')).toHaveAttribute('aria-valuetext', '$1,658.00, 33.2% of income');
    expect(bar('Envelopes')).toHaveAttribute('aria-valuetext', '$500.00, 10.0% of income');
    // A savings goal isn't in the budget: no part of the income is the goals'.
    expect(income.queryByRole('progressbar', { name: 'Goals' })).not.toBeInTheDocument();
    // 5,000 − 1,658 − 500: the Budget page's "Actual" remaining.
    expect(bar('Left this month')).toHaveAttribute('aria-valuetext', '$2,842.00, 56.8% of income');
    expect(bar('Monthly spending')).toHaveAttribute('aria-valuenow', '33');
  });

  it('rounds a share as the money-flow report does, half a tenth up', async () => {
    renderHub({
      'GET /budgets/periods/:uuid/items': {
        success: true,
        data: [
          budgetPeriodItem(march, { id: 1, budget_item_name: 'Salary', expense_type: 'Income', calculated_actual: '100.00' }),
          // 7.55% of the income: as a float it printed as 7.5%, where the report itself says 7.6%.
          budgetPeriodItem(march, { id: 2, budget_item_name: 'Car repairs', type: 'Envelope', subtype: null, calculated_budget: '7.55' }),
        ],
      },
    });
    const income = within(await card('Where income went'));
    expect(income.getByRole('progressbar', { name: 'Envelopes' })).toHaveAttribute('aria-valuetext', '$7.55, 7.6% of income');
    expect(income.getByRole('progressbar', { name: 'Left this month' })).toHaveAttribute('aria-valuetext', '$92.45, 92.5% of income');
  });

  it('shows a month that spent more than came in as a negative remainder, without a share', async () => {
    renderHub({
      'GET /budgets/periods/:uuid/items': {
        success: true,
        data: [
          budgetPeriodItem(march, { id: 1, budget_item_name: 'Salary', expense_type: 'Income', calculated_actual: '1000.00' }),
          budgetPeriodItem(march, { id: 2, budget_item_name: 'Rent', subtype: 'Fixed', calculated_actual: '-1200.00' }),
        ],
      },
    });
    const income = within(await card('Where income went'));
    const left = income.getByRole('progressbar', { name: 'Left this month' });
    expect(left).toHaveAttribute('aria-valuetext', '($200.00)');
    expect(left).toHaveAttribute('aria-valuenow', '0');
    expect(income.getByText('($200.00)')).toBeInTheDocument();
  });

  it('lists the flexible monthly expenses, each spent of planned', async () => {
    renderHub();
    const flexible = within(await card('Flexible spending vs plan'));
    const bars = flexible.getAllByRole('progressbar');
    // By name, as the Budget page lists them; the fixed bill and the envelope aren't flexible spending.
    expect(bars.map((bar) => bar.getAttribute('aria-label'))).toEqual(['Books', 'Food', 'Fuel']);
    expect(flexible.getByRole('progressbar', { name: 'Food' })).toHaveAttribute('aria-valuetext', '$300.00 of $400.00');
    expect(flexible.getByRole('progressbar', { name: 'Food' })).toHaveAttribute('aria-valuenow', '75');
    expect(flexible.getByRole('progressbar', { name: 'Books' })).toHaveAttribute('aria-valuenow', '10');
    // Past its plan: the bar is full and marked over.
    const fuel = flexible.getByRole('progressbar', { name: 'Fuel' });
    expect(fuel).toHaveAttribute('data-over', 'true');
    expect(fuel).toHaveAttribute('aria-valuetext', '$150.00 of $100.00');
    expect(flexible.getByRole('progressbar', { name: 'Food' })).not.toHaveAttribute('data-over');
    expect(flexible.getByRole('link', { name: /Open budget/ })).toHaveAttribute('href', '/budgets?period=2026-03');
  });

  it('says so when the period has no flexible expenses or nothing recorded', async () => {
    renderHub({ 'GET /budgets/periods/:uuid/items': { success: true, data: [] } });
    expect(within(await card('Where income went')).getByText('No income or spending yet')).toBeInTheDocument();
    expect(within(await card('Flexible spending vs plan')).getByText('No flexible expenses')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('lists the real reports, each with its latest figure', async () => {
    renderHub();
    await card('Where income went');
    const netWorthRow = reportLink('Net worth report');
    expect(netWorthRow).toHaveAttribute('href', '/reports/networth');
    expect(await within(netWorthRow).findByText('$78,500.25')).toBeInTheDocument();
    expect(within(netWorthRow).getByText('Net worth today')).toBeInTheDocument();

    // Money flow opens on its categories for the period shown, and shows the money in that
    // report counts for it (not the budget's income, $5,000.00): asked as the report asks it.
    const flow = reportLink('Money flow');
    expect(flow).toHaveAttribute('href', '/reports/sankey?period=2026-03');
    expect(await within(flow).findByText('$6,450.00')).toBeInTheDocument();
    expect(within(flow).getByText('Money in, Mar 2026')).toBeInTheDocument();
    const [asked] = api.calls('GET /reports/money-flow');
    expect(Object.fromEntries(asked?.query ?? [])).toEqual({
      budget_period_uuid: march?.uuid,
      flow_measure: 'actual',
      include_uncategorized: 'true',
      include_transfers: 'false',
    });

    // The statement's figure is the period's "Actual" remaining, the Budget page's.
    const statement = reportLink('Monthly statement');
    expect(statement).toHaveAttribute('href', '/reports/monthly-statement?period=2026-03');
    expect(within(statement).getByText('$2,842.00')).toBeInTheDocument();
    expect(within(statement).getByText('Remaining in Mar 2026')).toBeInTheDocument();
    // What was spent with merchants over the period's days: the ranking's total.
    const byMerchant = reportLink('Spending by merchant');
    expect(byMerchant).toHaveAttribute('href', '/reports/spending-by-merchant?period=2026-03');
    expect(await within(byMerchant).findByText('($812.40)')).toBeInTheDocument();
    const [ranking] = api.calls('GET /reports/spending-by-merchant');
    expect(Object.fromEntries(ranking?.query ?? [])).toEqual({ start_date: '2026-03-01', end_date: '2026-03-31', page: '1', limit: '1' });
    // What the envelopes hold at the period's end: each Envelope item's remaining (Car repairs 500, Holiday 0).
    const envelopes = reportLink('Envelope balances');
    expect(envelopes).toHaveAttribute('href', '/reports/envelope-balances?period=2026-03');
    expect(within(envelopes).getByText('$500.00')).toBeInTheDocument();
    // What is still owed on the Reimbursable tag.
    const owed = reportLink('Reimbursable expenses');
    expect(owed).toHaveAttribute('href', '/reports/reimbursable');
    expect(await within(owed).findByText('$180.00')).toBeInTheDocument();
    expect(within(owed).getByText('Still owed')).toBeInTheDocument();

    // Only the reports there are: the made-up investment report is gone from the hub (its old address still redirects).
    // The paychecks report: a row with no figure of its own.
    expect(reportLink('Paychecks')).toHaveAttribute('href', '/reports/paychecks');
    expect(reportLink('Investment activity')).toHaveAttribute('href', '/investments/activity-report');
    expect(within(screen.getByRole('region', { name: 'All reports' })).getAllByRole('link')).toHaveLength(8);
    expect(screen.queryByRole('link', { name: /investment performance/i })).not.toBeInTheDocument();
  });

  it('says the Reimbursable report is not set up for a ledger without the tag', async () => {
    renderHub({ 'GET /reports/reimbursable': reimbursableReport({ ...reimbursable, tag: null, totals: { spent: 0, paid_back: 0, owed: 0, transaction_count: 0 } }) });
    await card('Where income went');
    expect(await within(reportLink('Reimbursable expenses')).findByText('Not set up')).toBeInTheDocument();
    expect(within(reportLink('Reimbursable expenses')).getByText('No Reimbursable tag yet')).toBeInTheDocument();
  });

  it('says a figure is unavailable rather than showing none', async () => {
    renderHub({ 'GET /net-worth/current': apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    await card('Where income went');
    expect(await within(reportLink('Net worth report')).findByText('Unavailable')).toBeInTheDocument();
    // The other report's figure is not affected.
    expect(await within(reportLink('Money flow')).findByText('$6,450.00')).toBeInTheDocument();
  });

  it("says the money flow's figure is unavailable when its report fails", async () => {
    renderHub({ 'GET /reports/money-flow': apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    await card('Where income went');
    expect(await within(reportLink('Money flow')).findByText('Unavailable')).toBeInTheDocument();
    expect(within(reportLink('Monthly statement')).getByText('$2,842.00')).toBeInTheDocument();
  });

  it('keeps the reports reachable when the period figures fail, and tries again', async () => {
    let fail = true;
    renderHub({
      'GET /budgets/periods/:uuid/items': () => (fail ? apiError(500, 'Internal server error', 'INTERNAL_ERROR') : { success: true, data: items }),
    });
    expect(await screen.findByText("This period's figures didn't load")).toBeInTheDocument();
    expect(reportLink('Net worth report')).toHaveAttribute('href', '/reports/networth');
    expect(reportLink('Money flow')).toHaveAttribute('href', '/reports/sankey?period=2026-03');
    // The money flow's figure is its own report's: the budget's failing doesn't touch it.
    expect(await within(reportLink('Money flow')).findByText('$6,450.00')).toBeInTheDocument();
    expect(within(reportLink('Monthly statement')).getByText('Unavailable')).toBeInTheDocument();

    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await card('Where income went')).toBeInTheDocument();
    expect(within(reportLink('Monthly statement')).getByText('$2,842.00')).toBeInTheDocument();
  });

  it('says so for a ledger with no budget period, and still lists the reports', async () => {
    renderHub({ 'GET /budgets/periods': [] }, '/reports');
    expect(await screen.findByText('No budget period yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open budget' })).toHaveAttribute('href', '/budgets');
    expect(reportLink('Net worth report')).toHaveAttribute('href', '/reports/networth');
    // Without a period the money-flow row has no month to total: it only links.
    expect(reportLink('Money flow')).toHaveAttribute('href', '/reports/sankey');
    expect(within(reportLink('Money flow')).queryByText(/Money in/)).not.toBeInTheDocument();
    expect(api.calls('GET /reports/money-flow')).toEqual([]);
    expect(api.calls('GET /budgets/periods/:uuid/items')).toEqual([]);
  });
});
