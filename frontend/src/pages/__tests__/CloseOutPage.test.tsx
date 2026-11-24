import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import toast from 'react-hot-toast';
import { Theme } from '@radix-ui/themes';
import { transferCreateSchema } from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, labelledLine, mockApi } from '../../test/apiServer';
import { account, accountsResponse, budgetPeriod, budgetPeriodItem, closeOutStatus, envelopeBalanceFrom, uuidFor } from '../../test/fixtures';
import { todayLocal } from '../../utils/dateUtils';
import type { ZeroBalanceAccount, ZeroBalanceSummary } from '../../services/api/types';
import CloseOutPage from '../CloseOutPage';

/**
 * The reconciliation the page hands its envelope section, recorded as the section renders
 * as it is. The section rounds what it shows and pre-fills to the cent, so a float the
 * page worked out (1030.3100000000002) showed and was sent as 1030.31 all the same: only
 * the figures the page passes show the page's own sums.
 */
const reconciliations = vi.hoisted(() => [] as unknown[]);
vi.mock('../../components/closeout/EnvelopeReconciliationSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/closeout/EnvelopeReconciliationSection')>();
  const Section = actual.default;
  const Recorded = (props: React.ComponentProps<typeof Section>) => {
    reconciliations.push(props.reconciliation);
    return <Section {...props} />;
  };
  return { ...actual, default: Recorded };
});

/**
 * Monthly Close-Out against the API: the period statement it works out from
 * the period's items, its four steps, the envelope account it reconciles against the items,
 * and the banner when the data can't load. Only `fetch` is stubbed. Amounts are in the ledger's
 * format: one below zero in parentheses.
 */

const october = budgetPeriod(2026, 10);

// Amounts as pg sends NUMERIC (strings), pre-signed: spending is negative.
const items = [
  budgetPeriodItem(october, { id: 1, budget_item_name: 'Paycheck', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck', calculated_budget: '5000.00', calculated_actual: '5000.00' }),
  budgetPeriodItem(october, { id: 2, budget_item_name: 'Rent', type: 'Monthly', subtype: 'Fixed', calculated_budget: '1500.00', calculated_actual: '-1500.00', calculated_remaining: '0.00' }),
  // A bill not paid yet.
  budgetPeriodItem(october, { id: 3, budget_item_name: 'Electric', type: 'Monthly', subtype: 'Fixed', calculated_budget: '120.00', calculated_actual: '0.00', calculated_remaining: '120.00' }),
  // A bill that came in $20 over: overspent, but not an unpaid bill.
  budgetPeriodItem(october, { id: 8, budget_item_name: 'Internet', type: 'Monthly', subtype: 'Fixed', calculated_budget: '60.00', calculated_actual: '-80.00', calculated_remaining: '-20.00' }),
  // A flexible item with money left: neither an unpaid bill nor overspent.
  budgetPeriodItem(october, { id: 10, budget_item_name: 'Gas', type: 'Monthly', subtype: 'Flexible', calculated_budget: '100.00', calculated_actual: '-60.00', calculated_remaining: '40.00' }),
  // Overspent by $50.
  budgetPeriodItem(october, { id: 4, budget_item_name: 'Dining out', type: 'Monthly', subtype: 'Flexible', calculated_budget: '200.00', calculated_actual: '-250.00', calculated_remaining: '-50.00' }),
  budgetPeriodItem(october, { id: 5, budget_item_name: 'Groceries', type: 'Envelope', subtype: 'Flexible', calculated_budget: '600.00', calculated_actual: '-450.00', calculated_remaining: '150.00' }),
  budgetPeriodItem(october, { id: 6, budget_item_name: 'Fun money', type: 'Envelope', subtype: 'Flexible', calculated_budget: '100.00', calculated_actual: '0.00', calculated_remaining: '100.00' }),
];

// The envelopes hold $250.00 between them; the account has $200.00.
const envelopeAccount = account({ id: 9, name: 'Envelope savings', account_type: 'savings', is_envelope_account: true, calculated_balance: '200.00' });

/** GET /accounts/zero-balance/:uuid. No shared schema yet: typed from the frontend's types. */
const zeroBalance: { accounts: ZeroBalanceAccount[]; summary: ZeroBalanceSummary } = {
  accounts: [],
  summary: { total_accounts: 0, balanced_count: 0, needs_adjustment_count: 0, total_adjustment_amount: 0 },
};

/** The server's close-out status for `items`: two overspent, and the envelope account $50.00 short. */
const unfinished = closeOutStatus(october, {
  steps: [
    { key: 'statement', title: 'Review statement', complete: false, note: '2 items overspent' },
    { key: 'accounts', title: 'Balance accounts', complete: true, note: 'No zero-balance accounts' },
    { key: 'envelopes', title: 'Reconcile envelopes', complete: false, note: '$50.00 variance' },
  ],
  steps_complete: false,
  can_close: false,
  blockers: ['Review statement: 2 items overspent', 'Reconcile envelopes: $50.00 variance'],
});

const routes = (overrides: Parameters<typeof mockApi>[0] = {}) => {
  const answers = {
    'GET /budgets/periods': [october],
    'GET /budgets/periods/:uuid/items': { success: true, data: items },
    'GET /accounts': accountsResponse([envelopeAccount]),
    'GET /accounts/zero-balance/:uuid': zeroBalance,
    'GET /budgets/periods/:uuid/envelope-transfers': [],
    // The checks as the server works them out: two items overspent, the envelopes $50.00 off.
    'GET /budget-periods/:uuid/close-out': unfinished,
    // The household's time zone, for which month is today's (useBudgetPeriodSelection).
    'GET /settings/general': [],
    ...overrides,
  };
  // The envelope account's money through the period: its balance in the accounts answer,
  // unless a test answers this itself.
  return { 'GET /budgets/periods/:uuid/envelope-balance': envelopeBalanceFrom(answers['GET /accounts']), ...answers };
};

const renderPage = () => renderWithProviders(<Theme><CloseOutPage /></Theme>, { route: '/close-out?period=2026-10' });

/** A statement line or a figure: its label and what stands with it. */
const line = (label: string) => labelledLine(screen.getByText(label));

let api: ReturnType<typeof mockApi>;
beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('CloseOutPage', () => {
  it("works out the month's remaining money from the period's items", async () => {
    api = mockApi(routes());
    renderPage();

    expect(await screen.findByText('Actual income')).toBeInTheDocument();
    expect(line('Actual income')).toBe('Actual income$5,000.00');
    expect(line('Less: spent, monthly expenses')).toBe('Less: spent, monthly expenses($1,890.00)');
    expect(line('Less: planned envelopes')).toBe('Less: planned envelopes($700.00)');
    // A savings goal isn't in the budget: today's figures take nothing off for goals.
    expect(screen.queryByText('Less: saved to goals')).toBeNull();
    // 5,000 − 1,890 − 700
    expect(line('Actual remaining')).toBe('Actual remaining$2,410.00');
    // Only the unpaid fixed bill counts: not the overpaid one, nor a flexible item with money left.
    expect(line('Less: unpaid fixed bills')).toBe('Less: unpaid fixed bills($120.00)');
    expect(line('Estimated remaining')).toBe('Estimated remaining$2,290.00');
    expect(api.requests.map((r) => r.path)).toContain(`/accounts/zero-balance/${october.uuid}`);
    expect(api.unhandled).toEqual([]);
  });

  /** The four steps, each as its number (none once done), its name, its status and its note. */
  const steps = () =>
    within(screen.getByRole('list', { name: 'Close-out steps' })).getAllByRole('listitem').map((item) => item.textContent);

  it('heads the page with its period, which the header\'s stepper changes: it has no picker of its own', async () => {
    api = mockApi(routes());
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Monthly close-out' })).toBeInTheDocument();
    expect(await screen.findByText('Planning · October 2026')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Budget period' })).toBeNull();
  });

  it('shows where the close-out stands as four steps', async () => {
    api = mockApi(routes());
    renderPage();

    await screen.findByText('Actual income');
    // The server's checks: two monthly expenses are overspent, no account must net to zero, and
    // the envelope account is $50.00 short. The first unfinished step is the one in hand.
    await waitFor(() => expect(steps()[0]).toContain('2 items overspent'));
    expect(steps()).toEqual([
      '1Review statement (In progress)2 items overspent',
      'Balance accounts (Done)No zero-balance accounts',
      '3Reconcile envelopes (To do)$50.00 variance',
      '4Close period (To do)2 steps to finish first',
    ]);
  });

  /** Nothing overspent, and the envelope account holds the envelopes' $250.00: every check done. */
  const finished = (overrides: Parameters<typeof mockApi>[0] = {}) =>
    routes({
      'GET /budgets/periods/:uuid/items': { success: true, data: items.filter((item) => ![4, 8].includes(item.id)) },
      'GET /budgets/periods/:uuid/envelope-balance': { success: true, data: { accounts: [{ uuid: envelopeAccount.uuid, balance: 250 }] } },
      'GET /budget-periods/:uuid/close-out': closeOutStatus(october),
      ...overrides,
    });

  it('makes closing the step in hand once every check is done', async () => {
    api = mockApi(finished());
    renderPage();

    await screen.findByText('Actual income');
    await waitFor(() => expect(steps()[3]).toContain('Ready to close'));
    expect(steps()).toEqual([
      'Review statement (Done)Nothing overspent',
      'Balance accounts (Done)No zero-balance accounts',
      'Reconcile envelopes (Done)Balanced',
      '4Close period (In progress)Ready to close',
    ]);
  });

  describe('closing the period', () => {
    const closeButton = () => screen.getByRole('button', { name: 'Close October' });

    it('keeps Close disabled while a check is unfinished, with the server\'s reasons', async () => {
      api = mockApi(routes());
      renderPage();

      await screen.findByText('Actual income');
      expect(await screen.findByText('Review statement: 2 items overspent')).toBeInTheDocument();
      expect(screen.getByText('Reconcile envelopes: $50.00 variance')).toBeInTheDocument();
      expect(closeButton()).toBeDisabled();
      // The reasons are the button's description, for a screen reader.
      expect(closeButton()).toHaveAccessibleDescription(/can’t be closed yet.*2 items overspent.*\$50\.00 variance/s);
    });

    it("keeps Close disabled before the period's last day, saying so", async () => {
      api = mockApi(finished({
        'GET /budget-periods/:uuid/close-out': closeOutStatus(october, {
          ended: false,
          can_close: false,
          blockers: ["2026-10 hasn't ended yet: it can be closed once its last day has passed."],
        }),
      }));
      renderPage();

      expect(await screen.findByText("2026-10 hasn't ended yet: it can be closed once its last day has passed.")).toBeInTheDocument();
      expect(closeButton()).toBeDisabled();
    });

    it("keeps Close disabled when the checks didn't load", async () => {
      api = mockApi(finished({ 'GET /budget-periods/:uuid/close-out': apiError(500, 'Internal server error', 'INTERNAL_ERROR') }));
      renderPage();

      await screen.findByText('Actual income');
      expect(await screen.findByText(/The close-out checks didn’t load/)).toBeInTheDocument();
      expect(closeButton()).toBeDisabled();
      expect(steps()[0]).toContain("Didn't load");
    });

    it('closes it once every check is done, after asking', async () => {
      const user = userEvent.setup();
      let closed = false;
      const closedStatus = closeOutStatus(october, {
        closed: true,
        can_close: false,
        period: { closed_at: '2026-11-03T15:00:00.000Z', closed_by_name: 'Robin Vale' },
      });
      api = mockApi(finished({
        'GET /budget-periods/:uuid/close-out': () => (closed ? closedStatus : closeOutStatus(october)),
        'GET /budgets/periods': () => [closed ? { ...october, closed_at: '2026-11-03T15:00:00.000Z' } : october],
        'POST /budget-periods/:uuid/close': () => {
          closed = true;
          return closedStatus;
        },
      }));
      renderPage();

      await screen.findByText('Actual income');
      await waitFor(() => expect(closeButton()).toBeEnabled());
      await user.click(closeButton());
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText(/makes its budget and its transactions read-only/)).toBeInTheDocument();
      expect(within(dialog).getByText('Only an admin of this ledger can reopen it')).toBeInTheDocument();
      expect(api.requests.some((r) => r.method === 'POST')).toBe(false);
      await user.click(within(dialog).getByRole('button', { name: 'Close October' }));

      await waitFor(() => expect(api.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual([`/budget-periods/${october.uuid}/close`]));
      // Closed: the notice says by whom, the Close card is gone, and every step is done.
      expect(await screen.findByText('2026-10 is closed')).toBeInTheDocument();
      expect(screen.getByText(/by Robin Vale\./)).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Close October' })).toBeNull());
      expect(steps()[3]).toMatch(/^Close period \(Done\)Closed /);
      expect(api.unhandled).toEqual([]);
    });

    it("says why when the server refuses to close it", async () => {
      const user = userEvent.setup();
      api = mockApi(finished({
        'POST /budget-periods/:uuid/close': {
          status: 409,
          body: {
            error: "2026-10 can't be closed yet",
            code: 'CLOSE_OUT_INCOMPLETE',
            message: "2026-10 can't be closed yet. Review statement: 1 transaction to review.",
            requestId: 'req-409',
          },
        },
      }));
      renderPage();

      await screen.findByText('Actual income');
      await waitFor(() => expect(closeButton()).toBeEnabled());
      await user.click(closeButton());
      const toastError = vi.spyOn(toast, 'error');
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Close October' }));
      await waitFor(() => expect(toastError).toHaveBeenCalledWith("2026-10 can't be closed yet. Review statement: 1 transaction to review."));
      expect(screen.queryByText('2026-10 is closed')).toBeNull();
    });
  });

  // Periods are closed in order, oldest first: the server names the one to close first.
  describe('with an earlier period still open', () => {
    const september = { uuid: uuidFor(2, 909), name: 'September 2026', year: 2026, month_number: 9 };
    const waiting = (overrides: Parameters<typeof closeOutStatus>[1] = {}) =>
      closeOutStatus(october, {
        can_close: false,
        blockers: ['Close September 2026 first: budget periods are closed in order, oldest first.'],
        close_first: september,
        earlier_open: 3,
        earlier_closable: 3,
        ...overrides,
      });

    it('keeps Close disabled with the reason, and links to the period to close first', async () => {
      api = mockApi(finished({ 'GET /budget-periods/:uuid/close-out': waiting() }));
      renderPage();

      expect(await screen.findByText('Close September 2026 first: budget periods are closed in order, oldest first.')).toBeInTheDocument();
      const close = screen.getByRole('button', { name: 'Close October' });
      expect(close).toBeDisabled();
      expect(close).toHaveAccessibleDescription(/Close September 2026 first/);
      expect(screen.getByRole('link', { name: 'Open September 2026’s close-out' })).toHaveAttribute('href', '/close-out?period=2026-09');
      expect(steps()[3]).toContain('After September 2026');
      // A member isn't offered the admin's way round it.
      expect(screen.queryByRole('button', { name: 'Close all earlier months as they are' })).toBeNull();
    });

    it('lets an admin close all earlier months as they are, after a warning that says how many and what is skipped', async () => {
      const user = userEvent.setup();
      let closedEarlier = false;
      api = mockApi(finished({
        'GET /budget-periods/:uuid/close-out': () => (closedEarlier ? closeOutStatus(october) : waiting({ can_close_earlier: true })),
        'POST /budget-periods/:uuid/close-earlier': () => {
          closedEarlier = true;
          return {
            ...closeOutStatus(october),
            closed_periods: [7, 8, 9].map((month) => ({ uuid: uuidFor(2, 900 + month), name: `2026-0${month}` })),
          };
        },
      }));
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Close all earlier months as they are' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('Close 3 months before 2026-10?')).toBeInTheDocument();
      expect(within(dialog).getByText(/Their close-out checks are skipped\./)).toBeInTheDocument();
      expect(within(dialog).getByText('3 months will be closed, oldest first')).toBeInTheDocument();
      expect(within(dialog).getByText(/overspent items, transactions to review, zero-balance accounts and the envelope reconciliation are not checked/)).toBeInTheDocument();
      expect(within(dialog).getByText(/become read-only, and each is marked "Closed without checks"/)).toBeInTheDocument();
      expect(within(dialog).getByText('An admin of this ledger can reopen them, newest first')).toBeInTheDocument();
      expect(api.requests.some((r) => r.method === 'POST')).toBe(false);

      // Not now: nothing is sent.
      await user.click(within(dialog).getByRole('button', { name: 'Not now' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(api.requests.some((r) => r.method === 'POST')).toBe(false);

      const toastSuccess = vi.spyOn(toast, 'success');
      await user.click(screen.getByRole('button', { name: 'Close all earlier months as they are' }));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Close 3 months' }));
      await waitFor(() => expect(api.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual([`/budget-periods/${october.uuid}/close-earlier`]));
      await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('3 months closed without checks'));
      // October itself is still open, and now the next to close.
      await waitFor(() => expect(screen.getByRole('button', { name: 'Close October' })).toBeEnabled());
      expect(screen.queryByRole('button', { name: 'Close all earlier months as they are' })).toBeNull();
      expect(api.unhandled).toEqual([]);
    });
  });

  describe('a closed period', () => {
    const closedOctober = { ...october, closed_at: '2026-11-03T15:00:00.000Z' };
    const closedRoutes = (canReopen: boolean, overrides: Parameters<typeof mockApi>[0] = {}) =>
      finished({
        'GET /budgets/periods': [closedOctober],
        'GET /budget-periods/:uuid/close-out': closeOutStatus(october, {
          closed: true,
          can_close: false,
          can_reopen: canReopen,
          may_reopen: canReopen,
          period: { closed_at: '2026-11-03T15:00:00.000Z', closed_by_name: 'Robin Vale' },
        }),
        'GET /accounts/zero-balance/:uuid': {
          accounts: [{
            uuid: uuidFor(1, 30), name: 'Clearing', account_type: 'checking', icon: '', color: '', period_balance: 0, current_balance: 0,
            is_balanced: true, adjustment_needed: 0, adjustment_direction: 'balanced',
          }],
          summary: { total_accounts: 1, balanced_count: 1, needs_adjustment_count: 0, total_adjustment_amount: 0 },
        },
        ...overrides,
      });

    it('says it is closed, by whom, and offers a member no Reopen, no Close and no moves', async () => {
      api = mockApi(closedRoutes(false));
      renderPage();

      expect(await screen.findByText('2026-10 is closed')).toBeInTheDocument();
      expect(await screen.findByText(/by Robin Vale\. Its budget and its transactions are read-only\. An admin of this ledger can reopen it\./)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Close October' })).toBeNull();
      // The zero-balance account keeps its Transactions link, without the moves' menu.
      expect(await screen.findByRole('link', { name: 'Transactions' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'More for Clearing' })).toBeNull();
      await waitFor(() => expect(steps().every((step) => step.includes('(Done)'))).toBe(true));
    });

    it('lets an admin reopen it, after a warning of what that allows', async () => {
      const user = userEvent.setup();
      let reopened = false;
      api = mockApi(closedRoutes(true, {
        'GET /budgets/periods': () => [reopened ? october : closedOctober],
        'POST /budget-periods/:uuid/reopen': () => {
          reopened = true;
          return closeOutStatus(october);
        },
      }));
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Reopen' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText(/lets anyone in this ledger change its budget and its transactions again, so those figures can change/)).toBeInTheDocument();
      expect(api.requests.some((r) => r.method === 'POST')).toBe(false);

      // Keeping it closed sends nothing.
      await user.click(within(dialog).getByRole('button', { name: 'Keep it closed' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(api.requests.some((r) => r.method === 'POST')).toBe(false);

      await user.click(screen.getByRole('button', { name: 'Reopen' }));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Reopen period' }));
      await waitFor(() => expect(api.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual([`/budget-periods/${october.uuid}/reopen`]));
      await waitFor(() => expect(screen.queryByText('2026-10 is closed')).toBeNull());
    });
  
    // Periods are reopened newest first: the server names the one to reopen first.
    it('keeps an admin\'s Reopen disabled while a later period is closed, with the reason and a link to it', async () => {
      const november = { uuid: uuidFor(2, 911), name: 'November 2026', year: 2026, month_number: 11 };
      api = mockApi(finished({
        'GET /budgets/periods': [closedOctober],
        'GET /budget-periods/:uuid/close-out': closeOutStatus(october, {
          closed: true,
          can_close: false,
          can_reopen: false,
          may_reopen: true,
          reopen_first: november,
          reopen_blocker: 'Reopen November 2026 first: budget periods are reopened newest first.',
          period: { closed_at: '2026-11-03T15:00:00.000Z', closed_by_name: 'Robin Vale' },
        }),
      }));
      renderPage();

      expect(await screen.findByText('Reopen November 2026 first: budget periods are reopened newest first.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reopen' })).toBeDisabled();
      expect(screen.getByRole('link', { name: 'Open November 2026’s close-out' })).toHaveAttribute('href', '/close-out?period=2026-11');
      // They are an admin: not told to ask one.
      expect(screen.queryByText(/An admin of this ledger can reopen it/)).toBeNull();
    });

    it('says a period closed as it was is closed without checks', async () => {
      api = mockApi(finished({
        'GET /budgets/periods': [{ ...closedOctober, closed_unchecked: true }],
        'GET /budget-periods/:uuid/close-out': closeOutStatus(october, {
          closed: true,
          can_close: false,
          can_reopen: true,
          may_reopen: true,
          period: { closed_at: '2026-11-03T15:00:00.000Z', closed_by_name: 'Robin Vale', closed_unchecked: true },
        }),
      }));
      renderPage();

      expect(await screen.findByText(/Closed without checks on .* by Robin Vale\. Its budget and its transactions are read-only\./)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reopen' })).toBeEnabled();
    });

    /** The statement saved at October's close: other figures than today's items and accounts give. */
    const savedStatement = (steps = closeOutStatus(october).steps) => ({
      version: 1 as const,
      steps,
      statement: {
        actual_income_cents: 400000,
        monthly_actual_cents: -150000,
        envelope_budget_cents: 70000,
        savings_budget_cents: 40000,
        actual_remaining_cents: 140000,
        fixed_remaining_cents: 12000,
        estimated_remaining_cents: 128000,
      },
      zero_balance: [{ uuid: uuidFor(1, 30), name: 'Clearing', account_type: 'checking', icon: '', color: '', period_balance_cents: 0, balance_cents: 1200 }],
      envelope: {
        accounts: [{ uuid: envelopeAccount.uuid, name: 'Envelope savings', icon: null, balance_cents: 25000 }],
        reconciliation: {
          actual_cents: 25000, expected_cents: 25000, envelope_items_count: 2, budgeted_cents: 70000, spent_cents: -45000,
          variance_cents: 0, status: 'balanced' as const, percentage: 0,
        },
      },
      savings_transfer: {
        account: { uuid: envelopeAccount.uuid, name: 'Envelope savings' },
        transferred_cents: 25000, transfer_count: 1, envelope_budget_cents: 70000, envelope_spending_cents: 45000,
      },
    });
    const changed = "Since 2026-10 closed, the envelope account's money through it has changed by $9.00, from $250.00 to $259.00.";

    it('shows the figures saved at its close, not today\'s, says what has changed since, and shows today\'s on request', async () => {
      const user = userEvent.setup();
      reconciliations.length = 0;
      api = mockApi(closedRoutes(false, {
        'GET /budget-periods/:uuid/close-out': closeOutStatus(october, {
          closed: true,
          can_close: false,
          period: { closed_at: '2026-11-03T15:00:00.000Z', closed_by_name: 'Robin Vale' },
          statement: savedStatement(),
          since_close: {
            lines: [changed],
            steps: [
              { key: 'statement', title: 'Review statement', complete: true, note: 'Nothing overspent' },
              { key: 'accounts', title: 'Balance accounts', complete: true, note: 'No zero-balance accounts' },
              { key: 'envelopes', title: 'Reconcile envelopes', complete: false, note: '$9.00 variance' },
            ],
          },
        }),
      }));
      renderPage();

      expect(await screen.findByText('Changed since 2026-10 closed')).toBeInTheDocument();
      expect(screen.getByText(changed)).toBeInTheDocument();
      // The statement as it was closed: $4,000.00 of income then, $5,000.00 by today's items.
      expect(line('Actual income')).toBe('Actual income$4,000.00');
      // Saved while goals were in the budget: what they budgeted came off, as it did then.
      expect(line('Less: saved to goals')).toBe('Less: saved to goals($400.00)');
      expect(line('Actual remaining')).toBe('Actual remaining$1,400.00');
      expect(line('Estimated remaining')).toBe('Estimated remaining$1,280.00');
      expect(screen.getByText(/balance at close/)).toHaveTextContent('balance at close $12.00');
      expect(reconciliations[reconciliations.length - 1]).toMatchObject({ envelope_account: { actual_balance: 250 }, variance: { status: 'balanced', amount: 0 } });
      expect(line('Transferred this period')).toBe('Transferred this period$250.00');
      // Neither today's envelope transfers nor anything else is asked for the saved figures.
      expect(api.requests.map((r) => r.path)).not.toContain(`/budgets/periods/${october.uuid}/envelope-transfers`);
      expect(steps()).toEqual([
        'Review statement (Done)Nothing overspent',
        'Balance accounts (Done)No zero-balance accounts',
        'Reconcile envelopes (Done)Balanced',
        expect.stringMatching(/^Close period \(Done\)Closed /),
      ]);

      await user.click(screen.getByRole('button', { name: 'Show today’s figures' }));
      expect(await screen.findByText('Today’s figures for 2026-10')).toBeInTheDocument();
      expect(line('Actual income')).toBe('Actual income$5,000.00');
      // Today's figures take nothing off for goals.
      expect(screen.queryByText('Less: saved to goals')).toBeNull();
      expect(steps()[2]).toBe('3Reconcile envelopes (In progress)$9.00 variance');
      expect(screen.getByText(/current balance/)).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Show the figures at the close' }));
      expect(await screen.findByText('Changed since 2026-10 closed')).toBeInTheDocument();
      expect(line('Actual income')).toBe('Actual income$4,000.00');
    });

    it('shows the saved figures without a notice when nothing has changed since the close', async () => {
      api = mockApi(closedRoutes(false, {
        'GET /budget-periods/:uuid/close-out': closeOutStatus(october, {
          closed: true,
          can_close: false,
          period: { closed_at: '2026-11-03T15:00:00.000Z', closed_by_name: 'Robin Vale' },
          statement: savedStatement(),
          since_close: { lines: [], steps: closeOutStatus(october).steps },
        }),
      }));
      renderPage();

      expect(await screen.findByText('Actual income')).toBeInTheDocument();
      expect(line('Actual income')).toBe('Actual income$4,000.00');
      expect(screen.queryByText(/Changed since/)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Show today’s figures' })).toBeNull();
    });

    // A statement saved since goals left the budget saves 0 for them: it has no such line, and the
    // rule under the envelopes' line closes the subtraction.
    it('shows no saved-to-goals line for a statement that saved nothing for goals', async () => {
      const saved = savedStatement();
      api = mockApi(closedRoutes(false, {
        'GET /budget-periods/:uuid/close-out': closeOutStatus(october, {
          closed: true,
          can_close: false,
          period: { closed_at: '2026-11-03T15:00:00.000Z', closed_by_name: 'Robin Vale' },
          statement: {
            ...saved,
            statement: { ...saved.statement, savings_budget_cents: 0, actual_remaining_cents: 180000, estimated_remaining_cents: 168000 },
          },
          since_close: { lines: [], steps: closeOutStatus(october).steps },
        }),
      }));
      renderPage();

      expect(await screen.findByText('Actual income')).toBeInTheDocument();
      expect(line('Actual income')).toBe('Actual income$4,000.00');
      expect(screen.queryByText('Less: saved to goals')).toBeNull();
      expect(screen.getByText('Less: planned envelopes').closest('.kv-row')).toHaveAttribute('data-rule', 'ink');
      expect(line('Actual remaining')).toBe('Actual remaining$1,800.00');
    });

    it("shows the saved figures when today's account figures don't load: it needs none of them", async () => {
      api = mockApi(closedRoutes(false, {
        'GET /budget-periods/:uuid/close-out': closeOutStatus(october, {
          closed: true,
          can_close: false,
          period: { closed_at: '2026-11-03T15:00:00.000Z', closed_by_name: 'Robin Vale' },
          statement: savedStatement(),
          since_close: { lines: [], steps: closeOutStatus(october).steps },
        }),
        'GET /accounts/zero-balance/:uuid': apiError(500, 'Internal error', 'INTERNAL'),
        'GET /budgets/periods/:uuid/envelope-balance': apiError(500, 'Internal error', 'INTERNAL'),
      }));
      renderPage();

      expect(await screen.findByText('Actual income')).toBeInTheDocument();
      expect(line('Actual income')).toBe('Actual income$4,000.00');
      expect(screen.getByText(/balance at close/)).toHaveTextContent('balance at close $12.00');
      expect(screen.queryByText('Failed to load close-out data')).toBeNull();
    });

    it("says a month closed before statements were kept shows today's figures", async () => {
      api = mockApi(closedRoutes(false));
      renderPage();

      expect(await screen.findByText('Figures as of today')).toBeInTheDocument();
      expect(screen.getByText(/was closed before close-out statements were kept/)).toBeInTheDocument();
      expect(line('Actual income')).toBe('Actual income$5,000.00');
    });

    it("shows a month closed as it was with its unfinished checks muted, as not checked at close", async () => {
      const atClose = [
        { key: 'statement' as const, title: 'Review statement', complete: false, note: '2 items overspent' },
        { key: 'accounts' as const, title: 'Balance accounts', complete: true, note: 'No zero-balance accounts' },
        { key: 'envelopes' as const, title: 'Reconcile envelopes', complete: false, note: '$50.00 variance' },
      ];
      api = mockApi(finished({
        'GET /budgets/periods': [{ ...closedOctober, closed_unchecked: true }],
        'GET /budget-periods/:uuid/close-out': closeOutStatus(october, {
          closed: true,
          can_close: false,
          steps: atClose,
          steps_complete: false,
          statement: savedStatement(atClose),
          since_close: { lines: [], steps: atClose },
          period: { closed_at: '2026-11-03T15:00:00.000Z', closed_by_name: 'Robin Vale', closed_unchecked: true },
        }),
      }));
      renderPage();

      await waitFor(() => expect(steps()[0]).toContain('Not checked at close'));
      expect(steps()).toEqual([
        '1Review statement (Not checked)Not checked at close: 2 items overspent',
        'Balance accounts (Done)No zero-balance accounts',
        '3Reconcile envelopes (Not checked)Not checked at close: $50.00 variance',
        expect.stringMatching(/^Close period \(Done\)Closed without checks /),
      ]);
      expect(screen.queryByText(/In progress/)).toBeNull();
    });
  });

  it('says there is no period to close out in a ledger without one', async () => {
    api = mockApi(routes({ 'GET /budgets/periods': [] }));
    renderWithProviders(<Theme><CloseOutPage /></Theme>, { route: '/close-out' });

    expect(await screen.findByText('No budget period to close out')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open budget' })).toHaveAttribute('href', '/budgets');
    expect(screen.getByRole('heading', { level: 1, name: 'Monthly close-out' })).toBeInTheDocument();
  });

  // Close-Out works the month out with the Budget page's own formula. Its copy took every
  // Envelope item's budget as a plan, so a Transfer envelope the Budget page doesn't list came
  // off too.
  it('takes envelope plans from expense items only, as the Budget page does', async () => {
    api = mockApi(routes({
      'GET /budgets/periods/:uuid/items': {
        success: true,
        data: [
          ...items,
          budgetPeriodItem(october, { id: 12, budget_item_name: 'Card payment', expense_type: 'Transfer', type: 'Envelope', subtype: 'Flexible', calculated_budget: '300.00' }),
        ],
      },
    }));
    renderPage();

    expect(await screen.findByText('Actual income')).toBeInTheDocument();
    expect(line('Less: planned envelopes')).toBe('Less: planned envelopes($700.00)');
    // 5,000 − 1,890 − 700
    expect(line('Actual remaining')).toBe('Actual remaining$2,410.00');
    expect(line('Estimated remaining')).toBe('Estimated remaining$2,290.00');
  });

  it('lists the overspent monthly expenses, and no envelope as overspent', async () => {
    api = mockApi(routes());
    const user = userEvent.setup();
    renderPage();

    // Only the monthly card has items to open; it names its count.
    const open = await screen.findByRole('button', { name: /Review items/, description: 'Overspent monthly expenses 2' });
    expect(screen.getAllByRole('button', { name: /Review items/ })).toHaveLength(1);
    expect(screen.getByText('All on track')).toBeInTheDocument();
    expect(screen.getByText('($70.00)')).toBeInTheDocument();

    await user.click(open);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Dining out')).toBeInTheDocument();
    expect(within(dialog).getByText('Internet')).toBeInTheDocument();
    expect(within(dialog).queryByText('Rent')).toBeNull();
    expect(within(dialog).queryByText('Electric')).toBeNull();
    expect(within(dialog).queryByText('Gas')).toBeNull();
  });

  it('says how much to deposit when the envelope account holds less than the envelopes', async () => {
    api = mockApi(routes());
    renderPage();

    // $250.00 in envelopes − $200.00 in the account.
    expect(await screen.findByText('Deposit $50.00 into Envelope savings')).toBeInTheDocument();
  });

  describe('in whole cents', () => {
    // 600.10 + 250.20 + 0.30 is 850.5999999999999 in floats, and 1,880.91 less that is
    // 1030.3100000000002: shown as $1,030.31, it was sent as it was, and refused.
    const inexact = [
      budgetPeriodItem(october, { id: 21, budget_item_name: 'Car repairs', type: 'Envelope', subtype: 'Flexible', calculated_budget: '600.10', calculated_remaining: '600.10' }),
      budgetPeriodItem(october, { id: 22, budget_item_name: 'Gifts', type: 'Envelope', subtype: 'Flexible', calculated_budget: '250.20', calculated_remaining: '250.20' }),
      budgetPeriodItem(october, { id: 23, budget_item_name: 'Stamps', type: 'Envelope', subtype: 'Flexible', calculated_budget: '0.30', calculated_remaining: '0.30' }),
    ];
    const checking = account({ id: 31, name: 'Family checking' });
    const longTerm = account({
      id: 32, name: 'Reserve savings', account_type: 'savings', is_envelope_account: true,
      calculated_balance: '1880.91', default_pay_from_account_id: checking.id,
    });

    it('shows the variance to the cent, and the envelope transfer sends it with two decimals', async () => {
      api = mockApi(routes({
        'GET /budgets/periods/:uuid/items': { success: true, data: inexact },
        'GET /accounts': accountsResponse([checking, longTerm]),
        'POST /transfer': { success: true, source_transaction_uuid: uuidFor(5, 1), destination_transaction_uuid: uuidFor(5, 2) },
      }));
      const user = userEvent.setup();
      renderPage();

      expect(await screen.findByText('Record unbudgeted income (e.g. interest), or withdraw the excess from Reserve savings')).toBeInTheDocument();
      expect(line('Actual')).toBe(`Actual$1,880.91Reserve savings, through ${october.name}`);
      expect(line('Expected')).toBe('Expected$850.603 envelope items');
      expect(line('Variance')).toBe('Variance+$1,030.31More than expected');
      // What the page worked out, exactly: in floats it was 850.5999999999999 and
      // 1030.3100000000002, which the section's rounding hid in what it shows and sends.
      expect(reconciliations[reconciliations.length - 1]).toMatchObject({
        envelope_account: { actual_balance: 1880.91 },
        budget_summary: { expected_balance: 850.6, total_budgeted: 850.6 },
        variance: { amount: 1030.31, status: 'overfunded' },
      });

      // The other way to settle a surplus: record it as income, on the envelope account's own page.
      expect(screen.getByRole('link', { name: 'Record income' })).toHaveAttribute('href', `/accounts/${longTerm.uuid}/add-transaction`);

      await user.click(screen.getByRole('button', { name: 'Withdraw excess' }));
      const dialog = await screen.findByRole('dialog', { name: /Transfer money/i });
      expect(within(dialog).getByRole('textbox', { name: /Amount/ })).toHaveValue('1,030.31');
      // Overfunded: the excess goes out of the envelope account, to its transfer account.
      expect(within(dialog).getByRole('combobox', { name: /^From/ })).toHaveTextContent('Reserve savings');
      expect(within(dialog).getByRole('combobox', { name: /^To/ })).toHaveTextContent('Family checking');
      await user.click(within(dialog).getByRole('button', { name: 'Transfer' }));
      const confirm = await screen.findByRole('alertdialog');
      expect(confirm).toHaveTextContent('Transfer $1,030.31 from Reserve savings to Family checking?');
      await user.click(within(confirm).getByRole('button', { name: 'Transfer' }));

      await waitFor(() => expect(api.calls('POST /transfer')).toHaveLength(1));
      const body = api.calls('POST /transfer')[0].body as Record<string, unknown>;
      // At most two decimals, as the API's toCents reads it: 1030.31, not 1030.3100000000002.
      expect(body.amount).toBe(1030.31);
      expect(String(body.amount)).toMatch(/^\d+(\.\d{1,2})?$/);
      expect(body).toMatchObject({ source_account_id: longTerm.id, destination_account_id: checking.id, type: 'transfer' });
      // Dated today and filed under October: the money through October counts it, whatever its date.
      expect(body).toMatchObject({ transaction_date: todayLocal(), budget_period_id: october.id });
      expect(transferCreateSchema.safeParse(body).success).toBe(true);
    });

    it('takes a one-cent variance as one, not as balanced', async () => {
      // 0.10 + 0.20 is 0.30000000000000004, and 0.31 less that 0.00999…, which a 0.01 test
      // called balanced, beside a variance of $0.01.
      api = mockApi(routes({
        'GET /budgets/periods/:uuid/items': { success: true, data: [
          budgetPeriodItem(october, { id: 24, budget_item_name: 'Coffee', type: 'Envelope', subtype: 'Flexible', calculated_budget: '0.10', calculated_remaining: '0.10' }),
          budgetPeriodItem(october, { id: 25, budget_item_name: 'Tea', type: 'Envelope', subtype: 'Flexible', calculated_budget: '0.20', calculated_remaining: '0.20' }),
        ] },
        'GET /accounts': accountsResponse([checking, { ...longTerm, calculated_balance: '0.31' }]),
      }));
      renderPage();

      expect(await screen.findByText('Record unbudgeted income (e.g. interest), or withdraw the excess from Reserve savings')).toBeInTheDocument();
      expect(screen.queryByText('Reserve savings holds exactly what the envelopes expect.')).toBeNull();
      expect(line('Variance')).toBe('Variance+$0.01More than expected');
      expect(screen.getByRole('button', { name: 'Withdraw excess' })).toBeInTheDocument();
    });

    it("adds the month's figures to the cent, so a remaining of nothing is $0.00, not -$0.00", async () => {
      // Income of 0.30 less envelopes of 0.10 and 0.20 was -5.55e-17, shown as -$0.00 in red.
      api = mockApi(routes({
        'GET /budgets/periods/:uuid/items': { success: true, data: [
          budgetPeriodItem(october, { id: 26, budget_item_name: 'Interest', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck', calculated_budget: '0.30', calculated_actual: '0.30' }),
          budgetPeriodItem(october, { id: 24, budget_item_name: 'Coffee', type: 'Envelope', subtype: 'Flexible', calculated_budget: '0.10', calculated_remaining: '0.10' }),
          budgetPeriodItem(october, { id: 25, budget_item_name: 'Tea', type: 'Envelope', subtype: 'Flexible', calculated_budget: '0.20', calculated_remaining: '0.20' }),
        ] },
      }));
      renderPage();

      expect(await screen.findByText('Actual remaining')).toBeInTheDocument();
      expect(line('Actual remaining')).toBe('Actual remaining$0.00');
      expect(line('Estimated remaining')).toBe('Estimated remaining$0.00');
    });

    it('counts an item a cent over as overspent', async () => {
      api = mockApi(routes({
        'GET /budgets/periods/:uuid/items': { success: true, data: [
          budgetPeriodItem(october, { id: 27, budget_item_name: 'Water', type: 'Monthly', subtype: 'Fixed', calculated_budget: '40.00', calculated_actual: '-40.01', calculated_remaining: '-0.01' }),
        ] },
      }));
      renderPage();

      expect(await screen.findByRole('button', { name: /Review items/, description: 'Overspent monthly expenses 1' })).toBeInTheDocument();
      expect(screen.getByText('($0.01)')).toBeInTheDocument();
    });
  });

  describe("a zero-balance account's Post transfer", () => {
    const checking = account({ id: 41, name: 'Family checking', calculated_balance: '5000.00' });
    const card = account({
      id: 42, name: 'Travel card', type: 'Liability', account_type: 'credit_card', account_group: 'credit cards',
      calculated_balance: '-1998.15', default_pay_from_account_id: checking.id,
    });
    const clearing = account({ id: 43, name: 'Payroll clearing', calculated_balance: '900.00' });

    /** The account's row, as GET /accounts/zero-balance/:uuid works it out (AccountQueries.zeroBalanceAudit). */
    const audited = (row: typeof card, periodBalance: number): ZeroBalanceAccount => ({
      uuid: row.uuid as string,
      name: row.name,
      account_type: row.account_type as string,
      icon: row.icon ?? '',
      color: row.type ?? '',
      period_balance: periodBalance,
      current_balance: Number(row.calculated_balance),
      is_balanced: periodBalance === 0,
      adjustment_needed: Math.abs(periodBalance),
      adjustment_direction: periodBalance < 0 ? 'credit' : periodBalance > 0 ? 'debit' : 'balanced',
    });

    const openTransfer = async (row: typeof card, periodBalance: number) => {
      api = mockApi(routes({
        'GET /accounts': accountsResponse([checking, row]),
        'GET /accounts/zero-balance/:uuid': {
          accounts: [audited(row, periodBalance)],
          summary: { total_accounts: 1, balanced_count: periodBalance === 0 ? 1 : 0, needs_adjustment_count: periodBalance === 0 ? 0 : 1, total_adjustment_amount: Math.abs(periodBalance) },
        },
        'POST /transfer': { success: true, source_transaction_uuid: uuidFor(5, 1), destination_transaction_uuid: uuidFor(5, 2) },
      }));
      const user = userEvent.setup();
      renderPage();
      if (periodBalance === 0) {
        // A balanced account keeps the transfer in its menu.
        await user.click(await screen.findByRole('button', { name: `More for ${row.name}` }));
        await user.click(await screen.findByRole('menuitem', { name: 'Post transfer' }));
      } else {
        await user.click(await screen.findByRole('button', { name: 'Post transfer' }));
      }
      const dialog = await screen.findByRole('dialog', { name: /Transfer money/i });
      const field = (name: RegExp) => within(dialog).getByRole('combobox', { name });
      // The kind is a switch (Transfer / Payment): the chosen one is the checked radio.
      const kind = (name: string) => within(dialog).getByRole('radio', { name });
      return { user, dialog, field, kind, amount: within(dialog).getByRole('textbox', { name: /Amount/ }) };
    };

    it("pays a card what the period charged to it, not the card's whole balance", async () => {
      const { user, dialog, field, kind, amount } = await openTransfer(card, -120);
      expect(screen.getByText('Needs credit of $120.00')).toBeInTheDocument();

      expect(amount).toHaveValue('120.00');
      expect(field(/^From/)).toHaveTextContent('Family checking');
      expect(field(/^To/)).toHaveTextContent('Travel card');
      expect(kind('Payment')).toBeChecked();

      await user.click(within(dialog).getByRole('button', { name: 'Transfer' }));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Transfer' }));
      await waitFor(() => expect(api.calls('POST /transfer')).toHaveLength(1));
      expect(api.calls('POST /transfer')[0].body).toMatchObject({
        source_account_id: checking.id, destination_account_id: card.id, amount: 120, type: 'payment', budget_period_id: october.id,
      });
    });

    it("sweeps out what the period left in an asset account, not the account's balance", async () => {
      const { field, kind, amount } = await openTransfer(clearing, 250.4);
      expect(screen.getByText('Needs debit of $250.40')).toBeInTheDocument();

      expect(amount).toHaveValue('250.40');
      expect(field(/^From/)).toHaveTextContent('Payroll clearing');
      expect(field(/^To/)).toHaveTextContent('Choose an account');
      expect(kind('Transfer')).toBeChecked();
    });

    it('tops up an asset account the period left short, into it', async () => {
      const { field, kind, amount } = await openTransfer(clearing, -75.25);
      expect(screen.getByText('Needs credit of $75.25')).toBeInTheDocument();

      expect(amount).toHaveValue('75.25');
      expect(field(/^To/)).toHaveTextContent('Payroll clearing');
      expect(field(/^From/)).toHaveTextContent('Choose an account');
      expect(kind('Transfer')).toBeChecked();
    });

    it('pre-fills no amount for a balanced period, and still opens the transfer', async () => {
      const { field, amount } = await openTransfer(card, 0);
      expect(screen.getByText('Balanced')).toBeInTheDocument();

      expect(amount).toHaveValue('');
      expect(field(/^From/)).toHaveTextContent('Family checking');
      expect(field(/^To/)).toHaveTextContent('Travel card');
    });
  });

  // The envelopes count what is filed under the period and those before it; the account's balance
  // today made a past month disagree by everything since.
  it("reconciles against the envelope account's money through the period, not its balance today", async () => {
    // Today the account has $200.00; through October, $250.00, which is what the envelopes hold.
    api = mockApi(routes({
      'GET /budgets/periods/:uuid/envelope-balance': { success: true, data: { accounts: [{ uuid: envelopeAccount.uuid, balance: 250 }] } },
    }));
    renderPage();

    expect(await screen.findByText('Envelope savings holds exactly what the envelopes expect.')).toBeInTheDocument();
    expect(line('Actual')).toBe(`Actual$250.00Envelope savings, through ${october.name}`);
    expect(line('Variance')).toBe('Variance$0.00Balanced');
    expect(api.calls('GET /budgets/periods/:uuid/envelope-balance').map((call) => call.params.uuid)).toContain(october.uuid);
  });

  it("says the balance is unavailable when the period's answer lacks the envelope account", async () => {
    api = mockApi(routes({ 'GET /budgets/periods/:uuid/envelope-balance': { success: true, data: { accounts: [] } } }));
    renderPage();

    expect(await screen.findByText('Envelope account balance unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/^Deposit .* into Envelope savings$/)).toBeNull();
  });

  it('skips the reconciliation, and says why, when the envelope balance is unavailable', async () => {
    api = mockApi(routes({
      'GET /accounts': accountsResponse([{ ...envelopeAccount, calculated_balance: null, balance_unavailable: true }]),
    }));
    renderPage();

    expect(await screen.findByText('Envelope account balance unavailable; envelope reconciliation skipped')).toBeInTheDocument();
    // The banner needs only the accounts; wait for everything the reconciliation reads
    // (the status lines show once the items and the zero-balance answer are in).
    await screen.findByText('Actual income');
    expect(api.calls('GET /accounts/zero-balance/:uuid')).toHaveLength(1);
    // Never compared against $0.
    expect(screen.queryByText(/^Deposit .* into Envelope savings$/)).toBeNull();
    // The section says the same, not that no envelope account is configured.
    expect(screen.getByText('Envelope account balance unavailable')).toBeInTheDocument();
    expect(screen.getByText(/Envelope savings's balance can't be worked out right now/)).toBeInTheDocument();
    expect(screen.queryByText('No envelope account configured')).toBeNull();
  });

  it("says the close-out data didn't load when the API fails", async () => {
    // The server works the checks out from the same audit, so its status fails with it.
    api = mockApi(routes({
      'GET /accounts/zero-balance/:uuid': apiError(500, 'Internal error', 'INTERNAL'),
      'GET /budget-periods/:uuid/close-out': apiError(500, 'Internal error', 'INTERNAL'),
    }));
    renderPage();

    expect(await screen.findByText('Failed to load close-out data')).toBeInTheDocument();
    expect(await screen.findByText('Envelope reconciliation unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No envelope account configured')).toBeNull();
    // The audit that failed isn't "no accounts set up", and no step claims to be done.
    expect(screen.getByText('Zero-balance accounts unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No zero-balance accounts')).toBeNull();
    await waitFor(() => expect(steps().every((step) => step?.endsWith("(To do)Didn't load"))).toBe(true));
  });

  // The transfer statement is worked out from the period's items. With none loaded it read the
  // $920.00 transferred as $920.00 over-transferred, with advice to reduce the next transfer.
  it("shows no transfer statement when the period's items didn't load", async () => {
    api = mockApi(routes({
      'GET /budgets/periods/:uuid/items': apiError(500, 'Internal error', 'INTERNAL'),
      'GET /budgets/periods/:uuid/envelope-transfers': {
        success: true,
        data: { envelope_account: { id: envelopeAccount.id, uuid: envelopeAccount.uuid, name: envelopeAccount.name }, net_transfer_amount: '920.00', transfer_count: 1, transfers: [] },
      },
    }));
    renderPage();

    expect(await screen.findByText('Failed to load close-out data')).toBeInTheDocument();
    expect(await screen.findByText('Failed to load envelope transfer data')).toBeInTheDocument();
    expect(screen.queryByText('Over-transferred')).toBeNull();
    expect(screen.queryByText('Transferred this period')).toBeNull();
  });

  it('says there is nothing to reconcile in a period without budget items', async () => {
    api = mockApi(routes({ 'GET /budgets/periods/:uuid/items': { success: true, data: [] } }));
    renderPage();

    expect(await screen.findByText('Nothing to reconcile yet')).toBeInTheDocument();
    expect(screen.getByText('This period has no budget items to reconcile Envelope savings against.')).toBeInTheDocument();
    expect(screen.queryByText('No envelope account configured')).toBeNull();
  });

  it('offers to configure an envelope account when there is none', async () => {
    api = mockApi(routes({ 'GET /accounts': accountsResponse([{ ...envelopeAccount, is_envelope_account: false }]) }));
    renderPage();

    expect(await screen.findByText('No envelope account configured')).toBeInTheDocument();
  });

  // The accounts query wasn't counted. Failed, the page had no banner and the section
  // said no envelope account was configured; loading, it said the same until they came.
  it("says the accounts didn't load, not that no envelope account is configured", async () => {
    api = mockApi(routes({ 'GET /accounts': apiError(500, 'Internal error', 'INTERNAL') }));
    renderPage();

    expect(await screen.findByText('Failed to load close-out data')).toBeInTheDocument();
    expect(await screen.findByText('Envelope reconciliation unavailable')).toBeInTheDocument();
    expect(screen.getByText("The close-out data didn't load, so the envelope account isn't reconciled.")).toBeInTheDocument();
    expect(screen.queryByText('No envelope account configured')).toBeNull();
  });

  it('waits for the accounts before saying anything about the envelope account', async () => {
    let release: () => void = () => {};
    const accountsLoaded = new Promise<void>((resolve) => { release = resolve; });
    api = mockApi(routes({
      'GET /accounts': async () => {
        await accountsLoaded;
        return accountsResponse([envelopeAccount]);
      },
      'GET /budgets/periods/:uuid/envelope-balance': envelopeBalanceFrom(accountsResponse([envelopeAccount])),
    }));
    renderPage();

    // The items and the zero-balance answer are in; the accounts aren't.
    await waitFor(() => expect(api.calls('GET /accounts/zero-balance/:uuid')).toHaveLength(1));
    await waitFor(() => expect(api.calls('GET /budgets/periods/:uuid/items')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText('No envelope account configured')).toBeNull();
    expect(screen.queryByText('Actual income')).toBeNull();

    release();
    expect(await screen.findByText('Deposit $50.00 into Envelope savings')).toBeInTheDocument();
  });

  // Each was a literal "-" before the amount: nothing showed as -$0.00, and an amount
  // below zero as --$5.00. Now nothing is $0.00, never ($0.00).
  it('shows a figure taken off the remaining as the signed amount it adds', async () => {
    api = mockApi(routes({
      'GET /budgets/periods/:uuid/items': { success: true, data: [
        budgetPeriodItem(october, { id: 1, budget_item_name: 'Paycheck', expense_type: 'Income', type: 'Monthly', subtype: 'Paycheck', calculated_budget: '100.00', calculated_actual: '100.00' }),
        // An envelope budgeted below zero (money taken back out of it).
        budgetPeriodItem(october, { id: 7, budget_item_name: 'Repairs', type: 'Envelope', subtype: 'Flexible', calculated_budget: '-5.00' }),
      ] },
    }));
    renderPage();

    expect(await screen.findByText('Actual income')).toBeInTheDocument();
    expect(line('Less: spent, monthly expenses')).toBe('Less: spent, monthly expenses$0.00');
    expect(line('Less: planned envelopes')).toBe('Less: planned envelopes$5.00');
    expect(line('Less: unpaid fixed bills')).toBe('Less: unpaid fixed bills$0.00');
    // 100 − 0 − (−5)
    expect(line('Actual remaining')).toBe('Actual remaining$105.00');
  });
});
