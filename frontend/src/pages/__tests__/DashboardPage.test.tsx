import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { annotationCountsResponseSchema, billMonthViewResponseSchema, currentNetWorthAnswerSchema, goalListResponseSchema, zeroBalanceAuditResponseSchema } from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, apiError, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { account, accountsResponse, budgetPeriod, budgetPeriodItem, closeOutStatus, generalSetting, transaction, transactionsPage, uuidFor } from '../../test/fixtures';
import { pinTimeZone } from '../../test/timeZone';
import DashboardPage from '../DashboardPage';

/**
 * Home, with its real queries against a stand-in API: each figure is the one the screen it
 * leads to shows, and every tile and row leads somewhere.
 */

// jsdom lacks the pointer-capture and scroll APIs Radix menus call.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 7, first_name: 'Robin', last_name: 'Vale' }, activeTenant: { uuid: 'ledger', name: 'Vale Household' } }),
}));

const october = budgetPeriod(2026, 10);
const november = budgetPeriod(2026, 11);

const novemberItems = [
  budgetPeriodItem(november, { id: 1, budget_item_name: 'Pay', expense_type: 'Income', subtype: 'Paycheck', calculated_budget: '4000.00', calculated_actual: '2000.00', calculated_remaining: '-2000.00' }),
  budgetPeriodItem(november, { id: 2, budget_item_name: 'Rent', calculated_budget: '1500.00', calculated_actual: '-1500.00' }),
  budgetPeriodItem(november, { id: 3, budget_item_name: 'Power', calculated_budget: '120.00', calculated_remaining: '120.00' }),
  budgetPeriodItem(november, { id: 4, budget_item_name: 'Food', subtype: 'Flexible', calculated_budget: '600.00', calculated_actual: '-640.50', calculated_remaining: '-40.50' }),
  budgetPeriodItem(november, { id: 5, budget_item_name: 'Pets', subtype: 'Flexible', calculated_budget: '50.00', calculated_actual: '-62.00', calculated_remaining: '-12.00' }),
  budgetPeriodItem(november, { id: 6, budget_item_name: 'Repairs', type: 'Envelope', subtype: 'Flexible', calculated_budget: '300.00', calculated_remaining: '300.00' }),
  // Money set aside: a Savings line (Monthly · Fixed) the month's savings move is filed under. A goal isn't in the budget.
  budgetPeriodItem(november, { id: 7, budget_item_name: 'Savings', calculated_budget: '500.00', calculated_actual: '-500.00', calculated_remaining: '0.00' }),
];

const occurrence = (n: number, name: string, status: string, expected: number, paid = 0) => ({
  uuid: uuidFor(9, n),
  bill: { uuid: uuidFor(3, n), name, varies: false, loan: null },
  due_date: `2026-11-${String(n).padStart(2, '0')}`,
  expected,
  paid,
  status,
  paid_date: null,
  resolution: null,
  note: null,
  payments: [],
});
const novemberBills = billMonthViewResponseSchema.parse({
  month: '2026-11',
  today: '2026-11-14',
  totals: { expected: 1680, paid: 1500, remaining: 180 },
  occurrences: [occurrence(1, 'Rent', 'paid', 1500, 1500), occurrence(9, 'Power', 'overdue', 120), occurrence(20, 'Water', 'upcoming', 60)],
  unplaced: [],
});

const goal = (n: number, name: string, status: string, progress: number | null) => ({
  uuid: uuidFor(8, n),
  name,
  description: null,
  notes: null,
  instructions: null,
  target_amount: progress === null ? null : '1000.00',
  target_date: null,
  estimated_monthly_contribution: null,
  image_path: null,
  status,
  created_at: '2026-10-01T12:00:00.000Z',
  updated_at: null,
  current_progress: '250.00',
  progress_percentage: progress,
  remaining_amount: null,
});

const netWorth = (worth: number) =>
  currentNetWorthAnswerSchema.parse({
    current_net_worth: { snapshot_date: '2026-11-14', total_assets: worth + 100, total_liabilities: 100, net_worth: worth, account_count: 2, active_account_count: 2 },
  });
const historyPoint = (day: string, worth: number) => ({
  snapshot_date: day,
  total_assets: worth,
  total_liabilities: 0,
  net_worth: worth,
  account_count: 2,
  active_account_count: 0,
  id: 0,
  uuid: '',
  snapshot_trigger: 'aggregation',
  aggregation_level: 'daily',
  source_snapshot_count: 0,
  calculation_method: 'aggregated',
  is_interpolated: false,
  created_at: '2026-11-14T12:00:00.000Z',
  updated_at: '2026-11-14T12:00:00.000Z',
});

const recent = [
  transaction({ id: 1, description: 'CARD 4410 CORNER SHOP', merchant_name: 'Corner Shop', budget_item_name: 'Food', account_name: 'Everyday', amount: '-23.10', transaction_date: '2026-11-12' }),
  transaction({ id: 2, description: 'Refund for the lamp', type: 'income', account_name: 'Everyday', amount: '18.00', transaction_date: '2026-11-10' }),
];

/** The paginated list: the review counts by their filters, else the recent transactions. */
const paginated = (req: ApiRequest) => {
  if (req.query.get('review_status') === 'needs review') {
    return transactionsPage([], { limit: 1, total: req.query.get('assigned_to') === '7' ? 3 : 11 });
  }
  return transactionsPage(recent, { limit: 6 });
};

const routes = (overrides: Record<string, ApiRoute> = {}): Record<string, ApiRoute> => ({
  'GET /settings/general': [generalSetting()],
  'GET /budgets/periods': [october, november],
  'GET /budgets/periods/:uuid/items': (req: ApiRequest) => ({ success: true, data: req.params.uuid === november.uuid ? novemberItems : [] }),
  'GET /net-worth/current': netWorth(52000.75),
  'GET /net-worth/history': {
    history: [historyPoint('2026-11-13', 51900), historyPoint('2026-10-31', 51000.5), historyPoint('2026-08-16', 50000.25), historyPoint('2026-08-15', 1)],
    meta: { count: 4, fill_gaps: true, limit: 121, period: 'day' },
  },
  'GET /bills': (req: ApiRequest) =>
    req.query.get('month') === '2026-11' ? novemberBills : { month: req.query.get('month'), today: '2026-11-14', totals: { expected: 0, paid: 0, remaining: 0 }, occurrences: [], unplaced: [] },
  'GET /transactions/paginated': paginated,
  'GET /accounts/zero-balance/:uuid': zeroBalanceAuditResponseSchema.parse({
    accounts: [],
    summary: { total_accounts: 3, balanced_count: 1, needs_adjustment_count: 2, total_adjustment_amount: 14.2 },
  }),
  'GET /annotations/counts': annotationCountsResponseSchema.parse({ open: 4, notify: 1 }),
  'GET /budget-periods/closed-review-count': { count: 0 },
  'GET /accounts': accountsResponse([
    account({ id: 1, name: 'Everyday' }),
    account({ id: 2, name: 'Card', import_provider: 'simplefin', import_enabled: true, import_last_error_code: 'con.auth' }),
    account({ id: 3, name: 'Savings', import_provider: 'simplefin', import_enabled: true, import_balance_date: '2026-11-14T08:00:00.000Z' }),
  ]),
  'GET /goals': goalListResponseSchema.parse({ goals: [goal(1, 'Trip', 'active', 25), goal(2, 'Boat', 'paused', 10), goal(3, 'Roof', 'active', 112.5)] }),
  ...overrides,
});

const show = (route = '/dashboard', overrides: Record<string, ApiRoute> = {}) => {
  const api = mockApi(routes(overrides));
  const view = renderWithProviders(
    <Theme>
      <DashboardPage />
    </Theme>,
    { route },
  );
  return { api, ...view };
};

/** A tile of the band as it is now: its link (the label), figure and note. */
const readTile = (name: string) => {
  const link = screen.getByRole('link', { name });
  const cell = link.closest('.stat');
  return { link, value: cell?.querySelector('[id$="-value"]'), note: cell?.querySelector('[id$="-note"]') };
};
/** The tile once its figure reads `figure` (its queries have answered). */
const tile = async (name: string, figure: string) => {
  await waitFor(() => expect(readTile(name).value).toHaveTextContent(figure));
  return readTile(name);
};
/** A card of the page, by its heading. */
const card = async (name: string | RegExp) => within(await screen.findByRole('region', { name }));

describe('DashboardPage', () => {
  pinTimeZone('UTC', '2026-11-14T15:30:00Z');
  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it('greets the person, with the date above and the ledger and month below', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Good afternoon, Robin' })).toBeInTheDocument();
    expect(screen.getByText('Saturday, November 14, 2026')).toBeInTheDocument();
    expect(await screen.findByText('Here’s where Vale Household stands for November.')).toBeInTheDocument();
  });

  it('shows the month’s figures, each leading to the screen that fixes it', async () => {
    const { api } = show();
    // Planned income $4,000.00 against $3,070.00 of expenses, the Savings line among them: the Budget page's plan balance.
    const plan = await tile('Plan check', '$930.00 unassigned');
    expect(plan.link).toHaveAttribute('href', '/budgets?period=2026-11');

    // $2,000.00 in, less $2,702.50 of monthly spending (the $500.00 moved to savings among it) and $300.00 of envelopes.
    const left = await tile('Left this month', '($1,002.50)');
    expect(left.link).toHaveAttribute('href', '/close-out?period=2026-11');

    // Net worth is a chart of the last 90 days (Aug 16 to today, Nov 14; Aug 15 is one too many), with how far it moved.
    await waitFor(() => expect(readTile('Net worth').note).toHaveTextContent('+$2,000.50 in the last 90 days'));
    const worth = readTile('Net worth');
    expect(screen.getByRole('img', { name: 'Net worth, from $50,000.25 on August 16 to $52,000.75 today' })).toBeInTheDocument();
    expect(worth.link).toHaveAttribute('href', '/reports/networth');
    expect(api.calls('GET /net-worth/history').map((req) => [req.query.get('period'), req.query.get('limit')])).toContainEqual(['day', '121']);

    const bills = await tile('Bills due', '$180.00');
    expect(bills.note).toHaveTextContent('2 bills, through Nov 30');
    expect(bills.link).toHaveAttribute('href', '/bills?period=2026-11');

    const review = await tile('To review', '11');
    expect(review.link).toHaveAttribute('href', '/tasks?assignee=all');
  });

  // A label that is a link takes the figure's white from the band's stylesheet: each carries its own colour.
  it('keeps the tiles’ labels muted, and the plan check’s gold', async () => {
    show();
    expect((await tile('Plan check', '$930.00 unassigned')).link.firstElementChild).toHaveClass('text-[var(--gold-label)]');
    for (const name of ['Net worth', 'Left this month', 'Bills due', 'To review']) {
      expect(readTile(name).link.firstElementChild).toHaveClass('text-[var(--gray-11)]');
    }
  });

  it('shows the month’s budget: income received and expenses spent against the plan, and no goals line', async () => {
    show();
    const budget = await card('November budget');
    expect(await budget.findByText('Income received')).toBeInTheDocument();
    const line = (label: string) => budget.getByText(label).parentElement;
    expect(line('Income received')).toHaveTextContent('$2,000.00 of $4,000.00');
    expect(line('Expenses spent')).toHaveTextContent('$2,702.50 of $3,070.00');
    // A savings goal isn't in the budget: the Goals card shows them, not the budget's.
    expect(budget.queryByText('Goals funded')).not.toBeInTheDocument();
    // The bill not paid yet, and what is left once it is: Close-Out's estimate.
    expect(budget.getByRole('link', { name: 'Unpaid fixed bills:' }).parentElement).toHaveTextContent('($120.00)');
    expect(budget.getByRole('link', { name: 'Estimated remaining' }).parentElement).toHaveTextContent('($1,122.50)');
    expect(budget.getByRole('link', { name: /Open budget/ })).toHaveAttribute('href', '/budgets?period=2026-11');
  });

  /** The cards' headings, in the order the page reads. */
  const cardOrder = async () => {
    await card('Needs attention');
    return screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
  };

  it('puts what needs attention before recent activity on a page of one column', async () => {
    show();
    expect(await cardOrder()).toEqual(['November budget', 'Needs attention', 'Recent activity', 'Goals']);
  });

  it('sets the cards in two columns on a wide page: budget and activity, attention and goals', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(min-width: 1280px)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    show();
    expect(await cardOrder()).toEqual(['November budget', 'Recent activity', 'Needs attention', 'Goals']);
  });

  it('lists what needs attention, each row a link, with the bank connections under it', async () => {
    show();
    const attention = await card('Needs attention');
    const row = async (name: RegExp) => attention.findByRole('link', { name });

    const tasks = await row(/Tasks assigned to you/);
    expect(tasks).toHaveTextContent('11 unreviewed across the family');
    expect(tasks).toHaveTextContent(/3$/);
    expect(tasks).toHaveAttribute('href', '/tasks?assignee=mine');

    const bill = await row(/Power bill/);
    expect(bill).toHaveTextContent('Was due Nov 9');
    expect(bill).toHaveTextContent('$120.00');
    expect(bill).toHaveAttribute('href', '/bills?period=2026-11');

    // Income half received has a remaining below zero too: only the two expenses are overspent.
    const overspent = await row(/Overspent budget items/);
    expect(overspent).toHaveTextContent('Food and 1 more');
    expect(overspent).toHaveTextContent(/2$/);
    expect(overspent).toHaveAttribute('href', '/budgets?period=2026-11');

    const closeOut = await row(/Close-out/);
    expect(closeOut).toHaveTextContent('2 accounts to balance');
    expect(closeOut).toHaveTextContent('1 / 3');
    expect(closeOut).toHaveAttribute('href', '/close-out?period=2026-11');

    // The figure is the menu's badge: the open threads marked as needing attention.
    const agent = await row(/Agent activity/);
    expect(agent).toHaveTextContent('Needs attention · 4 open');
    expect(agent).toHaveTextContent(/1$/);
    expect(agent).toHaveAttribute('href', '/activity');

    const connections = await row(/^Bank connections/);
    expect(connections).toHaveTextContent('1 failing · 0 delayed');
    expect(connections).toHaveAttribute('href', '/accounts');
    expect(await row(/1 of 2 bank connections healthy/)).toHaveAttribute('href', '/accounts');
  });

  it('warns of transactions that need review in a closed month, leading to those tasks', async () => {
    show('/dashboard', { 'GET /budget-periods/closed-review-count': { count: 2 } });
    const attention = await card('Needs attention');
    const warning = await attention.findByRole('link', { name: /Transactions in a closed month need review/ });
    expect(warning).toHaveTextContent('File under an open period, or have an admin reopen the month');
    expect(warning).toHaveTextContent(/2$/);
    expect(warning).toHaveAttribute('href', '/tasks?assignee=all&closedPeriod=true');
  });

  it('says nothing of closed months when none has a transaction to review', async () => {
    show();
    const attention = await card('Needs attention');
    await attention.findByRole('link', { name: /Tasks assigned to you/ });
    expect(attention.queryByRole('link', { name: /closed month/ })).toBeNull();
  });

  it('counts the open agent threads when none is marked as needing attention', async () => {
    show('/dashboard', { 'GET /annotations/counts': { open: 4, notify: 0 } });
    const attention = await card('Needs attention');
    const agent = await attention.findByRole('link', { name: /Agent activity/ });
    expect(agent).toHaveTextContent('Open threads waiting for an answer');
    expect(agent).toHaveTextContent(/4$/);
  });

  it('says nothing needs attention when nothing does', async () => {
    show('/dashboard', {
      'GET /budgets/periods/:uuid/items': { success: true, data: novemberItems.slice(0, 3) },
      'GET /bills': { month: '2026-11', today: '2026-11-14', totals: { expected: 0, paid: 0, remaining: 0 }, occurrences: [], unplaced: [] },
      'GET /transactions/paginated': transactionsPage([], { limit: 6 }),
      'GET /accounts/zero-balance/:uuid': { accounts: [], summary: { total_accounts: 0, balanced_count: 0, needs_adjustment_count: 0, total_adjustment_amount: 0 } },
      'GET /annotations/counts': { open: 0, notify: 0 },
      'GET /accounts': accountsResponse([account({ id: 1, name: 'Everyday' })]),
    });
    expect(await (await card('Needs attention')).findByText('Nothing needs attention.')).toBeInTheDocument();
    expect(screen.queryByText(/bank connections healthy/)).not.toBeInTheDocument();
    expect(await (await card('Recent activity')).findByText('No transactions yet')).toBeInTheDocument();
    expect((await tile('Bills due', '$0.00')).note).toHaveTextContent('Nothing left to pay');
  });

  // "Nothing needs attention" is a claim: it isn't made for a source that didn't answer.
  it('does not say nothing needs attention when a source did not load', async () => {
    show('/dashboard', {
      'GET /budgets/periods/:uuid/items': { success: true, data: novemberItems.slice(0, 3) },
      'GET /bills': apiError(500, 'Something went wrong', 'INTERNAL_ERROR'),
      'GET /transactions/paginated': transactionsPage([], { limit: 6 }),
      'GET /accounts/zero-balance/:uuid': { accounts: [], summary: { total_accounts: 0, balanced_count: 0, needs_adjustment_count: 0, total_adjustment_amount: 0 } },
      'GET /annotations/counts': { open: 0, notify: 0 },
      'GET /accounts': accountsResponse([account({ id: 1, name: 'Everyday' })]),
    });
    const attention = await card('Needs attention');
    expect(await attention.findByText('Couldn’t check everything. Reload the page to try again.')).toBeInTheDocument();
    expect(attention.queryByText('Nothing needs attention.')).not.toBeInTheDocument();
  });

  it('lists the latest transactions, each opening its own page', async () => {
    show();
    const activity = await card('Recent activity');
    const first = await activity.findByRole('link', { name: /Corner Shop/ });
    expect(first).toHaveTextContent('Nov 12');
    expect(first).toHaveTextContent('Food · Everyday');
    expect(first).toHaveTextContent('($23.10)');
    expect(first).toHaveAttribute('href', `/transactions/${recent[0].uuid}?returnTo=%2Fdashboard`);
    // Without a merchant the description names it.
    // Income reads as the Transactions list shows it, with its plus.
    expect(activity.getByRole('link', { name: /Refund for the lamp/ })).toHaveTextContent('+$18.00');
    expect(activity.getByRole('link', { name: /All transactions/ })).toHaveAttribute('href', '/transactions');
  });

  it('lists the active goals with how far along each is', async () => {
    show();
    const goals = await card('Goals');
    const trip = await goals.findByRole('link', { name: /Trip/ });
    expect(trip).toHaveTextContent('25.0%');
    expect(trip).toHaveAttribute('href', `/goals/${uuidFor(8, 1)}/view`);
    // Past its target is done, not over.
    const roof = goals.getByRole('link', { name: /Roof/ });
    expect(roof).toHaveTextContent('112.5%');
    expect(within(roof).getByRole('progressbar')).not.toHaveAttribute('data-over');
    expect(goals.queryByText('Boat')).not.toBeInTheDocument();
    expect(goals.getByRole('link', { name: /^View/ })).toHaveAttribute('href', '/goals');
  });

  // The header's period stepper steps this page: the address names the period.
  it('shows the period the address names', async () => {
    const { api } = show('/dashboard?period=2026-10');
    expect(await screen.findByText('Here’s where Vale Household stands for October.')).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'October budget' })).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET /bills').some((req) => req.query.get('month') === '2026-10')).toBe(true));
    expect(api.calls('GET /budgets/periods/:uuid/items').every((req) => req.params.uuid === october.uuid)).toBe(true);
    // A month with nothing planned says so, and its tiles show no figure.
    expect(await (await card('October budget')).findByText('No budget for this month yet')).toBeInTheDocument();
    await tile('Left in October', '—');
  });

  it("counts a closed month's zero-balance accounts as they stood at its close", async () => {
    const closedOctober = { ...october, closed_at: '2026-11-03T15:00:00.000Z' };
    const atClose = (balanced: boolean) => ({
      uuid: uuidFor(1, 40), name: 'Clearing', account_type: 'checking', icon: '', color: '', period_balance_cents: balanced ? 0 : -1500, balance_cents: 0,
    });
    const { api } = show('/dashboard?period=2026-10', {
      'GET /budgets/periods': [closedOctober, november],
      // Today's audit: two accounts to balance. At the close: one, off by $15.00.
      'GET /budget-periods/:uuid/close-out': closeOutStatus(october, {
        closed: true,
        can_close: false,
        period: { closed_at: '2026-11-03T15:00:00.000Z' },
        statement: {
          version: 1,
          steps: closeOutStatus(october).steps,
          statement: null,
          zero_balance: [atClose(false)],
          envelope: { accounts: [], reconciliation: null },
          savings_transfer: { account: null, transferred_cents: 0, transfer_count: 0, envelope_budget_cents: 0, envelope_spending_cents: 0 },
        },
        since_close: { lines: [], steps: closeOutStatus(october).steps },
      }),
    });
    const attention = await card('Needs attention');
    const closeOut = await attention.findByRole('link', { name: /Close-out/ });
    expect(closeOut).toHaveTextContent('1 account to balance');
    expect(closeOut).toHaveTextContent('0 / 1');
    expect(api.calls('GET /budget-periods/:uuid/close-out').some((req) => req.params.uuid === october.uuid)).toBe(true);
  });

  it('offers a transfer, and a transaction in the account chosen', async () => {
    show();
    expect(await screen.findByRole('link', { name: 'Transfer' })).toHaveAttribute('href', '/transfertransaction');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add transaction' })).toHaveAttribute('aria-haspopup', 'menu'));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add transaction' }));
    expect(await screen.findByRole('menuitem', { name: 'Card' })).toHaveAttribute('href', `/accounts/${uuidFor(1, 2)}/add-transaction`);
    expect(screen.getAllByRole('menuitem')).toHaveLength(3);
  });

  it('leaves a closed account out of the accounts a transaction can be added to', async () => {
    show('/dashboard', {
      'GET /accounts': accountsResponse([account({ id: 1, name: 'Everyday' }), account({ id: 2, name: 'Old card', close_account: true })]),
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add transaction' })).toHaveAttribute('aria-haspopup', 'menu'));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add transaction' }));
    expect(await screen.findByRole('menuitem', { name: 'Everyday' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Old card' })).not.toBeInTheDocument();
  });

  it('sends "Add transaction" to the accounts when none is open', async () => {
    show('/dashboard', { 'GET /accounts': accountsResponse([account({ id: 2, name: 'Old card', close_account: true })]) });
    await waitFor(() => expect(screen.getByRole('link', { name: 'Add transaction' })).toHaveAttribute('href', '/accounts'));
  });

  // Without the history there is no line to draw, but today's figure is still known.
  it('shows today’s net worth when its history did not load', async () => {
    show('/dashboard', { 'GET /net-worth/history': apiError(500, 'Something went wrong', 'INTERNAL_ERROR') });
    const worth = await tile('Net worth', '$52,000.75');
    expect(worth.note).toHaveTextContent('Assets less liabilities, today');
    expect(screen.queryByRole('img', { name: /^Net worth/ })).not.toBeInTheDocument();
  });

  it('says a figure is unavailable when it did not load, never 0', async () => {
    show('/dashboard', {
      'GET /net-worth/current': apiError(500, 'Something went wrong', 'INTERNAL_ERROR'),
      'GET /budgets/periods/:uuid/items': apiError(500, 'Something went wrong', 'INTERNAL_ERROR'),
    });
    await tile('Net worth', 'Unavailable');
    await tile('Left this month', 'Unavailable');
    await tile('Plan check', 'Unavailable');
    expect(await (await card('November budget')).findByText(/Couldn’t load the budget/)).toBeInTheDocument();
  });

  it('offers to try again when the periods did not load', async () => {
    show('/dashboard', { 'GET /budgets/periods': apiError(500, 'Something went wrong', 'INTERNAL_ERROR') });
    expect(await screen.findByRole('heading', { level: 1, name: "Couldn't load Home" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Try again/i })).toBeInTheDocument();
  });
});
