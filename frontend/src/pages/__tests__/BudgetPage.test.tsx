import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, labelledLine, mockApi } from '../../test/apiServer';
import { account, accountsResponse, budgetPeriod, budgetPeriodItem, closeOutStatus, envelopeBalanceFrom, uuidFor, type BudgetPeriodItemWire } from '../../test/fixtures';
import BudgetPage from '../BudgetPage';

/**
 * The Budget page against the API: what it adds up from the period's items,
 * and what an inline budget edit sends. Only `fetch` is stubbed; the page's hooks and
 * API module run as they do in the app.
 */

vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});

// jsdom applies no CSS, so the mobile and the desktop layout are both in the page, and
// each one's edit field takes focus as it mounts: the other one's blur then saves and
// closes both. In a browser only one layout shows. Leave focus to the test.
vi.mock('../../utils/focusOnMount', () => ({ focusOnMount: () => {} }));

const october = budgetPeriod(2026, 10);

// Amounts as pg sends NUMERIC: strings, pre-signed (an actual is SUM(amount), so spending is negative). Each budget is distinct so a row's button is findable by it.
const seed = (): BudgetPeriodItemWire[] => [
  budgetPeriodItem(october, {
    id: 1, budget_item_name: 'Paycheck', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck',
    calculated_budget: '5000.00', calculated_actual: '5000.00', calculated_remaining: '0.00',
  }),
  budgetPeriodItem(october, {
    id: 2, budget_item_name: 'Rent', expense_type: 'Expense', type: 'Monthly', subtype: 'Fixed',
    calculated_budget: '1500.10', calculated_actual: '-1500.10', calculated_remaining: '0.00',
  }),
  budgetPeriodItem(october, {
    id: 3, budget_item_name: 'Groceries', expense_type: 'Expense', type: 'Monthly', subtype: 'Flexible',
    calculated_budget: '600.25', calculated_actual: '-410.05', calculated_remaining: '190.20',
  }),
  // Money set aside: a Savings line (Monthly · Fixed), the checking side of the month's savings
  // move filed under it. A savings goal isn't a budget item: the page lists none.
  budgetPeriodItem(october, {
    id: 4, budget_item_name: 'Savings', expense_type: 'Expense', type: 'Monthly', subtype: 'Fixed',
    calculated_budget: '400.00', calculated_actual: '-400.00', calculated_remaining: '0.00',
  }),
];

let items: BudgetPeriodItemWire[];
let api: ReturnType<typeof mockApi>;

const routes = (overrides: Parameters<typeof mockApi>[0] = {}) => {
  const answers = {
    'GET /budgets/periods': [october],
    'GET /budgets/items': [],
    // The household's time zone, for which month is today's (useBudgetPeriodSelection).
    'GET /settings/general': [],
    'GET /accounts': accountsResponse([]),
    'GET /budgets/periods/:uuid/items': () => ({ success: true, data: items }),
    'PUT /budgets/period-items/:uuid/budget': ({ params, body }: { params: Record<string, string>; body: unknown }) => {
      const amount = (body as { amount: number }).amount;
      items = items.map((item) => (item.uuid === params.uuid ? { ...item, calculated_budget: amount.toFixed(2) } : item));
      return { success: true, eventUuid: uuidFor(15, 1) };
    },
    ...overrides,
  };
  // The envelope accounts' money through the period: their balances in the accounts answer,
  // unless a test answers this itself.
  return { 'GET /budgets/periods/:uuid/envelope-balance': envelopeBalanceFrom(answers['GET /accounts']), ...answers };
};

const renderPage = () =>
  renderWithProviders(<Theme><BudgetPage /></Theme>, { route: '/budgets?period=2026-10' });

/** One of the side panel's cards, by its heading. */
const card = (name: 'Actual remaining' | 'Plan balance' | 'Envelope account') => screen.getByRole('region', { name });

/** The text of a card's line that a label starts (label and figure share one row). */
const cardLine = (name: Parameters<typeof card>[0], label: string) => labelledLine(within(card(name)).getByText(label));
const planLine = (label: string) => cardLine('Plan balance', label);
const actualLine = (label: string) => cardLine('Actual remaining', label);
const envelopeLine = (label: string) => cardLine('Envelope account', label);

/** A card's own figure: the plan's balance, what is actually left. */
const figure = (name: 'plan-balance' | 'actual-remaining') => document.querySelector(`[data-figure="${name}"]`) as HTMLElement;

/**
 * A group's header in the wide list: its toggle and its planned, actual and remaining totals.
 * (The phone's list comes first in the document, and its header has the remaining only.)
 */
const groupHeader = (name: string) => labelledLine(screen.getAllByRole('button', { name })[1]);

const STATUS = /^(On track|Near limit|Warning|Critical|Over|Spent|Paid|Expected|Partly received|Received|Above plan|Funded)$/;

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  items = seed();
});
afterEach(() => vi.unstubAllGlobals());

describe('BudgetPage', () => {
  it('adds up each section and the plan from the figures the API sends', async () => {
    api = mockApi(routes());
    renderPage();

    expect(await screen.findAllByText('Paycheck')).not.toHaveLength(0);
    expect(planLine('Income')).toBe('Income$5,000.00');
    // The Savings line is one of the expenses: the plan has no savings line of its own.
    expect(planLine('Expenses')).toBe('Expenses($2,500.35)');
    expect(within(card('Plan balance')).queryByText('Savings')).toBeNull();
    // 5,000.00 − 2,500.35
    expect(figure('plan-balance')).toHaveTextContent('$2,499.65');

    // Each group's header has one line of totals: its items' budget, actual and remaining.
    // Actuals are pre-signed: spending shows negative, in parentheses.
    expect(groupHeader('Income')).toBe('Income$5,000.00$5,000.00$0.00');
    expect(groupHeader('Monthly · Flexible')).toBe('Monthly · Flexible$600.25($410.05)$190.20');
    expect(groupHeader('Monthly · Fixed')).toBe('Monthly · Fixed$1,900.10($1,900.10)$0.00');
    expect(api.unhandled).toEqual([]);
  });

  it('folds a group under its header, and keeps it folded for the session', async () => {
    api = mockApi(routes());
    const user = userEvent.setup();
    const first = renderPage();
    expect(await screen.findAllByRole('link', { name: 'Groceries' })).toHaveLength(2);

    await user.click(screen.getAllByRole('button', { name: 'Monthly · Flexible' })[1]);
    expect(screen.queryAllByRole('link', { name: 'Groceries' })).toHaveLength(0);
    // The header and its totals stay, and so do the other groups' rows.
    expect(groupHeader('Monthly · Flexible')).toBe('Monthly · Flexible$600.25($410.05)$190.20');
    expect(screen.getAllByRole('link', { name: 'Rent' })).toHaveLength(2);

    first.unmount();
    renderPage();
    expect(await screen.findAllByRole('link', { name: 'Rent' })).toHaveLength(2);
    expect(screen.queryAllByRole('link', { name: 'Groceries' })).toHaveLength(0);
  });

  // "Spent" took an actual above zero, which an expense's pre-signed actual (its spending,
  // negative) never is: Rent, spent to the cent, showed Critical. A fixed expense spent to the
  // cent is a bill paid.
  it("shows each item's status in both lists' rows: a fixed expense spent to the cent is Paid", async () => {
    api = mockApi(routes());
    renderPage();
    expect(await screen.findAllByText('Paycheck')).not.toHaveLength(0);

    const statuses = (name: string) =>
      screen.getAllByRole('link', { name }).map((link) => {
        const row = link.closest('[data-budget-row]') as HTMLElement;
        return within(row).queryByText(STATUS)?.textContent ?? '';
      });
    // The phone's row, then the wide list's (jsdom shows both lists).
    expect(statuses('Rent')).toEqual(['Paid', 'Paid']);
    expect(statuses('Groceries')).toEqual(['Near limit', 'Near limit']);
    // An income item received in full is Received (it read Spent).
    expect(statuses('Paycheck')).toEqual(['Received', 'Received']);
    // The Savings line moved in full: Paid, as any fixed line spent to the cent (a goal's "Funded" is gone).
    expect(statuses('Savings')).toEqual(['Paid', 'Paid']);
  });

  // Goals left the budget: the page has no Goals group, and Left this month is income plus the
  // monthly actual less the envelope budgets, with nothing taken off for a goal.
  it('has no Goals group, and takes nothing off what is left for goals', async () => {
    api = mockApi(routes());
    renderPage();
    expect(await screen.findAllByText('Paycheck')).not.toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: 'Goals' })).toHaveLength(0);
    expect(screen.queryByText('Goals')).toBeNull();
    // The Savings line is an expense row of its own page, in Monthly · Fixed.
    for (const link of screen.getAllByRole('link', { name: 'Savings' })) {
      expect(link).toHaveAttribute('href', `/budget-items/${items[3].budget_item_uuid}/view`);
    }
    // 5,000.00 − 1,500.10 − 410.05 − 400.00 (what was moved to savings): no goal budget comes off.
    expect(figure('actual-remaining')).toHaveTextContent('$2,689.85');
    expect(actualLine('Spent, monthly')).toBe('Spent, monthly($2,310.15)');
    expect(within(card('Actual remaining')).queryByText('Saved to goals')).toBeNull();
    expect(screen.getByText('Planned against actual for every income source and expense.')).toBeInTheDocument();
  });

  // A screen reader heard "$600.25, button", with no item.
  it('names each inline budget-edit button for its item, not by its amount alone', async () => {
    api = mockApi(routes());
    renderPage();
    expect(await screen.findAllByText('Paycheck')).not.toHaveLength(0);

    const named = (name: string, amount: string) => screen.queryAllByRole('button', { name: `Edit budget for ${name}, ${amount}` }).length;
    // The wide list's row and the phone's: jsdom shows both lists.
    expect([named('Paycheck', '$5,000.00'), named('Rent', '$1,500.10'), named('Groceries', '$600.25'), named('Savings', '$400.00')])
      .toEqual([2, 2, 2, 2]);
    expect(screen.queryAllByRole('button', { name: /^-?\$[\d,.]+$/ }).map((b) => b.textContent)).toEqual([]);
  });

  it('saves an inline budget edit as that period item’s amount, and the totals follow it', async () => {
    api = mockApi(routes());
    const user = userEvent.setup();
    renderPage();

    await user.click((await screen.findAllByRole('button', { name: 'Edit budget for Groceries, $600.25' }))[0]);
    const [field] = screen.getAllByRole('textbox', { name: 'Budget for Groceries' });
    expect(field).toHaveValue('600.25');
    await user.clear(field);
    await user.type(field, '650.40{Enter}');

    // The edit shows at once, before the (debounced) save.
    expect(planLine('Expenses')).toBe('Expenses($2,550.50)');

    await waitFor(() => expect(api.calls('PUT /budgets/period-items/:uuid/budget')).toHaveLength(1));
    const [put] = api.calls('PUT /budgets/period-items/:uuid/budget');
    expect(put.params.uuid).toBe(items[2].uuid);
    // The cents too.
    expect(put.body).toMatchObject({ amount: 650.4 });
    // A write carries the session's CSRF token (the stand-in refuses one without it).
    expect(put.headers.get('X-CSRF-Token')).toBeTruthy();
    // Only that item was changed.
    expect(api.calls('PUT /budgets/period-items/:uuid/budget').map((c) => c.params.uuid)).toEqual([items[2].uuid]);

    // After the save the page shows what the API now holds.
    expect((await screen.findAllByRole('button', { name: 'Edit budget for Groceries, $650.40' })).length).toBeGreaterThan(0);
    expect(planLine('Expenses')).toBe('Expenses($2,550.50)');
  });

  it("shows the server's reason when a budget edit is refused, and the totals go back", async () => {
    api = mockApi(routes({ 'PUT /budgets/period-items/:uuid/budget': apiError(409, 'Budget period is closed', 'PERIOD_CLOSED') }));
    const user = userEvent.setup();
    renderPage();

    await user.click((await screen.findAllByRole('button', { name: 'Edit budget for Groceries, $600.25' }))[0]);
    const [field] = screen.getAllByRole('textbox', { name: 'Budget for Groceries' });
    await user.clear(field);
    await user.type(field, '650{Enter}');

    const { default: toast } = await import('react-hot-toast');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Budget period is closed'));
    // The page stays, and shows what the server still holds, not the refused amount.
    await waitFor(() => expect(planLine('Expenses')).toBe('Expenses($2,500.35)'));
    expect(screen.getAllByRole('button', { name: 'Edit budget for Groceries, $600.25' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Edit budget for Groceries, $650.00' })).toBeNull();
  });

  // As floats, 600.10 + 250.20 + 0.30 is 850.5999999999999 and 0.10 + 0.20 is
  // 0.30000000000000004, so figures that matched to the cent came to -1.1e-13 or -5.6e-17,
  // which showed as "-$0.00" in red. In whole cents they are $0.00.
  it('adds up the plan, the actual remaining and the envelope comparison in whole cents', async () => {
    items = [
      budgetPeriodItem(october, {
        id: 11, budget_item_name: 'Paycheck', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck',
        calculated_budget: '600.10', calculated_actual: '600.10',
      }),
      budgetPeriodItem(october, {
        id: 12, budget_item_name: 'Bonus', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck',
        calculated_budget: '250.20', calculated_actual: '250.20',
      }),
      budgetPeriodItem(october, {
        id: 13, budget_item_name: 'Interest', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck',
        calculated_budget: '0.30', calculated_actual: '0.30',
      }),
      budgetPeriodItem(october, {
        id: 14, budget_item_name: 'Vacation', expense_type: 'Expense', type: 'Envelope', subtype: 'Flexible',
        calculated_budget: '850.60', calculated_actual: '-850.30', calculated_remaining: '0.30',
      }),
    ];
    api = mockApi(routes({
      'GET /accounts': accountsResponse([
        account({ id: 21, name: 'Envelope savings', account_type: 'savings', is_envelope_account: true, calculated_balance: '0.10' }),
        account({ id: 22, name: 'Holiday fund', account_type: 'savings', is_envelope_account: true, calculated_balance: '0.20' }),
      ]),
    }));
    renderPage();

    expect(await screen.findByRole('region', { name: 'Envelope account' })).toBeInTheDocument();
    // The plan: 850.60 of income less 850.60 of expenses.
    expect(planLine('Income')).toBe('Income$850.60');
    expect(figure('plan-balance')).toHaveTextContent(/^\$0\.00$/);
    expect(within(card('Plan balance')).getByText('Every planned dollar is assigned.')).toBeInTheDocument();
    // Actual: 850.60 that came in less 850.60 the envelope plans.
    expect(actualLine('Planned envelopes')).toBe('Planned envelopes($850.60)');
    expect(figure('actual-remaining')).toHaveTextContent(/^\$0\.00$/);
    // Neither figure is below zero, so neither is red.
    for (const name of ['plan-balance', 'actual-remaining'] as const) {
      expect(figure(name).querySelector('[class*="--red-11"]')).toBeNull();
    }
    // The envelopes hold 0.30, and the two accounts 0.10 + 0.20.
    expect(envelopeLine('Balanced')).toBe('Balanced$0.00');
    expect(envelopeLine('Budgeted (1 item)')).toBe('Budgeted (1 item)$0.30');
    expect(api.unhandled).toEqual([]);
  });

  // The envelopes count what is filed under the period and those before it; the accounts'
  // balances today made a past period's comparison disagree by everything since.
  describe("the envelope comparison uses the envelope accounts' money through the period", () => {
    const savings = account({ id: 21, name: 'Envelope savings', account_type: 'savings', is_envelope_account: true, calculated_balance: '200.00' });
    beforeEach(() => {
      items = [
        budgetPeriodItem(october, {
          id: 14, budget_item_name: 'Vacation', expense_type: 'Expense', type: 'Envelope', subtype: 'Flexible',
          calculated_budget: '250.00', calculated_actual: '0.00', calculated_remaining: '250.00',
        }),
      ];
    });

    it("not their balances today", async () => {
      // Today the account has $200.00; through October, $250.00, which is what the envelope holds.
      api = mockApi(routes({
        'GET /accounts': accountsResponse([savings]),
        'GET /budgets/periods/:uuid/envelope-balance': { success: true, data: { accounts: [{ uuid: savings.uuid, balance: 250 }] } },
      }));
      renderPage();

      expect(await screen.findByRole('region', { name: 'Envelope account' })).toBeInTheDocument();
      expect(envelopeLine('Balanced')).toBe('Balanced$0.00');
      expect(envelopeLine('Envelope savings')).toBe('Envelope savings$250.00');
      expect(within(card('Envelope account')).getByText('Account money through October 2026')).toBeInTheDocument();
      expect(api.calls('GET /budgets/periods/:uuid/envelope-balance').map((call) => call.params.uuid)).toContain(october.uuid);
    });

    it("shows them as unavailable, never today's balance, when they don't load", async () => {
      api = mockApi(routes({
        'GET /accounts': accountsResponse([savings]),
        'GET /budgets/periods/:uuid/envelope-balance': apiError(500, 'Internal error', 'INTERNAL'),
      }));
      renderPage();

      expect(await screen.findByRole('region', { name: 'Envelope account' })).toBeInTheDocument();
      expect(envelopeLine('Difference')).toBe('DifferenceUnavailable');
      expect(envelopeLine('Envelope savings')).toBe('Envelope savingsUnavailable');
      expect(screen.queryByText('$200.00')).toBeNull();
    });
  });

  // Each was a literal "-" before the amount, so nothing showed as -$0.00 and an amount
  // below zero as --$5.00. Each now shows the signed amount it adds to the total.
  it('shows a figure taken off the total as the signed amount it adds, never -$0.00 or --$5.00', async () => {
    items = [
      budgetPeriodItem(october, {
        id: 1, budget_item_name: 'Paycheck', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck',
        calculated_budget: '100.00', calculated_actual: '100.00',
      }),
      // An envelope budgeted below zero (money taken back out of it).
      budgetPeriodItem(october, {
        id: 4, budget_item_name: 'Repairs', expense_type: 'Expense', type: 'Envelope', subtype: 'Flexible',
        calculated_budget: '-5.00', calculated_actual: '0.00', calculated_remaining: '-5.00',
      }),
    ];
    api = mockApi(routes({
      'GET /accounts': accountsResponse([
        account({ id: 21, name: 'Envelope savings', account_type: 'savings', is_envelope_account: true, calculated_balance: '0.00' }),
      ]),
    }));
    renderPage();

    expect(await screen.findByRole('region', { name: 'Envelope account' })).toBeInTheDocument();
    expect(planLine('Expenses')).toBe('Expenses$5.00');
    // 100 − (−5)
    expect(figure('plan-balance')).toHaveTextContent('$105.00');
    expect(actualLine('Spent, monthly')).toBe('Spent, monthly$0.00');
    expect(actualLine('Planned envelopes')).toBe('Planned envelopes$5.00');
    expect(within(card('Actual remaining')).queryByText('Saved to goals')).toBeNull();
    expect(envelopeLine('Envelope savings')).toBe('Envelope savings$0.00');
  });

  describe('a closed period', () => {
    const closedOctober = { ...october, closed_at: '2026-11-03T15:00:00.000Z' };
    const closedRoutes = (canReopen: boolean) =>
      routes({
        'GET /budgets/periods': [closedOctober],
        'GET /budget-periods/:uuid/close-out': closeOutStatus(october, {
          closed: true,
          can_close: false,
          can_reopen: canReopen,
          period: { closed_at: '2026-11-03T15:00:00.000Z', closed_by_name: 'Robin Vale' },
        }),
      });

    it('is read-only: its budgets are figures, with no inline edit, Move money, Archive or Add budget item', async () => {
      api = mockApi(closedRoutes(false));
      renderPage();

      expect(await screen.findByText('2026-10 is closed')).toBeInTheDocument();
      expect(await screen.findByText(/by Robin Vale\. Its budget and its transactions are read-only\. An admin of this ledger can reopen it\./)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
      // The figures still show, in both lists, with nothing to press.
      expect((await screen.findAllByText('$600.25')).length).toBeGreaterThan(0);
      expect(screen.queryAllByRole('button', { name: /^Edit budget for / })).toEqual([]);
      expect(screen.queryAllByRole('button', { name: 'Transfer money' })).toEqual([]);
      expect(screen.queryByRole('link', { name: 'Add budget item' })).toBeNull();
      // What only looks stays: each row's activity.
      expect(screen.getAllByRole('button', { name: 'View activity' }).length).toBeGreaterThan(0);
      expect(api.requests.some((r) => r.method !== 'GET')).toBe(false);
    });

    it("compares the envelopes with the envelope accounts as they stood at the close, not today's", async () => {
      const savings = account({ id: 31, name: 'Envelope savings', account_type: 'savings', is_envelope_account: true, calculated_balance: '200.00' });
      const saved = closeOutStatus(october, {
        closed: true,
        can_close: false,
        period: { closed_at: '2026-11-03T15:00:00.000Z', closed_by_name: 'Robin Vale' },
        statement: {
          version: 1,
          steps: closeOutStatus(october).steps,
          statement: null,
          zero_balance: [],
          envelope: {
            accounts: [{ uuid: savings.uuid, name: 'Envelope savings', icon: null, balance_cents: 25000 }],
            reconciliation: {
              actual_cents: 25000, expected_cents: 25000, envelope_items_count: 1, budgeted_cents: 25000, spent_cents: 0,
              variance_cents: 0, status: 'balanced', percentage: 0,
            },
          },
          savings_transfer: { account: null, transferred_cents: 0, transfer_count: 0, envelope_budget_cents: 25000, envelope_spending_cents: 0 },
        },
        since_close: { lines: ["Since 2026-10 closed, the envelope account's money through it has changed by $50.00, from $250.00 to $200.00."], steps: closeOutStatus(october).steps },
      });
      api = mockApi(routes({
        'GET /budgets/periods': [closedOctober],
        'GET /accounts': accountsResponse([savings]),
        'GET /budget-periods/:uuid/close-out': saved,
      }));
      renderPage();

      expect(await screen.findByRole('region', { name: 'Envelope account' })).toBeInTheDocument();
      expect(envelopeLine('Envelope savings')).toBe('Envelope savings$250.00');
      expect(envelopeLine('Balanced')).toBe('Balanced$0.00');
      expect(envelopeLine('Budgeted (1 item)')).toBe('Budgeted (1 item)$250.00');
      expect(within(card('Envelope account')).getByText('Account money through October 2026, at its close')).toBeInTheDocument();
    });

    it('offers an admin Reopen, which asks first and then reopens it', async () => {
      let reopened = false;
      api = mockApi({
        ...closedRoutes(true),
        'GET /budgets/periods': () => [reopened ? october : closedOctober],
        'POST /budget-periods/:uuid/reopen': () => {
          reopened = true;
          return closeOutStatus(october);
        },
      });
      const user = userEvent.setup();
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Reopen' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText(/so those figures can change/)).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Reopen period' }));

      await waitFor(() => expect(api.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual([`/budget-periods/${october.uuid}/reopen`]));
      // Open again: the notice goes and the budgets can be edited.
      await waitFor(() => expect(screen.queryByText('2026-10 is closed')).toBeNull());
      expect((await screen.findAllByRole('button', { name: /^Edit budget for / })).length).toBeGreaterThan(0);
      expect(screen.getByRole('link', { name: 'Add budget item' })).toBeInTheDocument();
    });
  });

  it("says the items didn't load rather than showing an empty budget, and Try again reloads them", async () => {
    let failing = true;
    api = mockApi(routes({
      'GET /budgets/periods/:uuid/items': () => (failing ? apiError(500, 'Internal error', 'INTERNAL') : { success: true, data: items }),
    }));
    const user = userEvent.setup();
    renderPage();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { name: "Couldn't load the budget" })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Plan balance' })).toBeNull();

    failing = false;
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: 'Plan balance' })).toBeInTheDocument();
    expect(planLine('Income')).toBe('Income$5,000.00');
  });
});
