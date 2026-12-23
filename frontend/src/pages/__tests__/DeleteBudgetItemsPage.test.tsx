import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes, useLocation } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import {
  BUDGET_ITEM_DELETE_BLOCKED,
  BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH,
  budgetItemDeletionReportResponseSchema,
  type BudgetItemDeletionReport,
  type BudgetItemDeletionReportItem,
} from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { budgetItem, uuidFor } from '../../test/fixtures';
import DeleteBudgetItemsPage from '../DeleteBudgetItemsPage';

/**
 * The delete page against the API: the three lists, each fix's dialog and what it sends, and the
 * final Delete, a ledger admin's. Only `fetch` is stubbed: the page's hooks and API module run as
 * they do in the app, and every answer is checked against its shared schema.
 */

vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});

// Radix menus and pickers open on pointer events jsdom doesn't have.
Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {} });

const STAMP = '2026-11-01T12:00:00.000Z';
const period = (month: number) => ({ uuid: uuidFor(5, month), name: `${['September', 'October', 'November'][month - 9]} 2026`, year: 2026, month_number: month });
const SEP = period(9);
const OCT = period(10);
const NOV = period(11);

const VACATION = uuidFor(3, 1);
const TRIP = uuidFor(3, 2);
const HOLIDAY = uuidFor(3, 5);
const LOAN = uuidFor(9, 1);
const CAMPING = uuidFor(3, 6);
const RECEIPT = uuidFor(7, 1);
const SHARED_FILE = uuidFor(7, 2);
const OPEN_MOVE = uuidFor(6, 1);
const CLOSED_MOVE = uuidFor(6, 2);

const envelope = { expense_type: 'Expense', type: 'Envelope', rollover: true };

/** The ledger's budget items, as GET /budgets/items answers. */
const ledgerItems = () => [
  budgetItem({ id: 1, name: 'Vacation', type: 'Envelope', subtype: 'Flexible', rollover: true }),
  budgetItem({ id: 2, name: 'Trip', type: 'Envelope', subtype: 'Flexible', rollover: true }),
  budgetItem({ id: 3, name: 'Old trip', type: 'Envelope', subtype: 'Flexible', rollover: true, status: 'archived' }),
  budgetItem({ id: 4, name: 'Gifts', type: 'Monthly', subtype: 'Flexible', rollover: false }),
  budgetItem({ id: 5, name: 'Holiday fund', type: 'Envelope', subtype: 'Flexible', rollover: true }),
  budgetItem({ id: 6, name: 'Camping', type: 'Envelope', subtype: 'Flexible', rollover: true }),
  budgetItem({ id: 7, name: 'Salary', expense_type: 'Income', type: 'Monthly', rollover: false }),
];

const noWarnings = (): BudgetItemDeletionReportItem['warnings'] => ({
  lines: { count: 0, in_closed_months: 0 },
  plans_in_open_months: 0,
  matching_rules: 0,
  rule_links: 0,
  bills: { occurrences: 0, upcoming_due_dates: [] },
  retirement_spending: { rows: 0, plans: [] },
  tag_rules: [],
  tags: 0,
  notes: 0,
  alerts: 0,
  merchant_suggestions: 0,
  notifications: 0,
  archive_rows: 0,
  applied_refs: 0,
});

const safeItem = (uuid: string, name: string, warnings: Partial<BudgetItemDeletionReportItem['warnings']> = {}): BudgetItemDeletionReportItem => ({
  uuid,
  name,
  archived: false,
  kind: envelope,
  safe: true,
  blockers: { transactions: null, closed_months: [], envelope: null, attachments: [], moves: [], loan: null },
  warnings: { ...noWarnings(), lines: { count: 14, in_closed_months: 3 }, ...warnings },
});

/** Vacation, with one of every kind of blocker. */
const blockedVacation = (): BudgetItemDeletionReportItem => ({
  ...safeItem(VACATION, 'Vacation'),
  safe: false,
  blockers: {
    transactions: {
      count: 5,
      movable: 3,
      locked: 2,
      months: [
        { period: { ...SEP, closed: true }, count: 2, amount: -80, locked: 2 },
        { period: { ...NOV, closed: false }, count: 3, amount: -120.5, locked: 0 },
      ],
    },
    closed_months: [{ period: SEP, events: 1, transactions: 2 }],
    envelope: { balance: 250, period: NOV },
    attachments: [
      { uuid: RECEIPT, name: 'Hotel receipt', original_filename: 'receipt.pdf', file_size: 2048, mime_type: 'application/pdf', date_uploaded: STAMP, download_url: `/api/attachments/file/${RECEIPT}`, also_linked: false },
      { uuid: SHARED_FILE, name: '', original_filename: 'booking.png', file_size: null, mime_type: 'image/png', date_uploaded: null, download_url: `/api/attachments/file/${SHARED_FILE}`, also_linked: true },
    ],
    moves: [
      { event_uuid: OPEN_MOVE, period: { ...NOV, closed: false }, amount: 50, direction: 'in', other_item: { uuid: HOLIDAY, name: 'Holiday fund' }, description: 'Top up', created_at: STAMP },
      { event_uuid: CLOSED_MOVE, period: { ...SEP, closed: true }, amount: 20, direction: 'out', other_item: { uuid: HOLIDAY, name: 'Holiday fund' }, description: null, created_at: STAMP },
    ],
    loan: { uuid: LOAN, name: 'Cabin mortgage' },
  },
});

const report = (items: BudgetItemDeletionReportItem[], overrides: Partial<BudgetItemDeletionReport> = {}): BudgetItemDeletionReport =>
  budgetItemDeletionReportResponseSchema.parse({
    items,
    can_delete: items.every((item) => item.safe),
    may_delete: true,
    reopen: items.some((item) => !item.safe) ? [{ ...OCT, holds_history: false }, { ...SEP, holds_history: true }] : [],
    planned_months: [],
    moves_between_deleted: 0,
    ...overrides,
  });

const counts = { events: 0, lines: 14, lines_in_closed_months: 3, matching_rules: 0, bill_occurrences: 0, alerts: 0, merchant_suggestions: 0, retirement_spending: 0, notifications: 0, archive_rows: 0, applied_refs: 0, tags: 0, notes: 0 };

let api: ReturnType<typeof mockApi>;

const routes = (answer: BudgetItemDeletionReport | ((req: ApiRequest) => unknown), extra: Parameters<typeof mockApi>[0] = {}) =>
  mockApi({
    'GET /budgets/item-deletion/report': typeof answer === 'function' ? answer : () => answer,
    'GET /budgets/items': ledgerItems(),
    ...extra,
  });

/** Where the page has navigated to. */
const Where = () => <div data-testid="where">{useLocation().pathname + useLocation().search}</div>;

const renderPage = (items: string[] = [VACATION]) =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/budget-items/delete" element={<DeleteBudgetItemsPage />} />
        <Route path="*" element={<p>Somewhere else</p>} />
      </Routes>
      <Where />
    </Theme>,
    { route: `/budget-items/delete?items=${items.join(',')}` },
  );

const where = () => screen.getByTestId('where').textContent;
/** An item's "Leave out of this delete" in a list, or null when it has none. */
const leaveOutButton = (list: HTMLElement, name: string) => {
  const row = within(list).getAllByText(name, { exact: false }).map((text) => text.closest('li')).find(Boolean);
  return row ? within(row).queryByRole('button', { name: 'Leave out of this delete' }) : null;
};
const region = (name: string) => screen.getByRole('region', { name });
const reportCalls = () => api.calls('GET /budgets/item-deletion/report');
/** The items the last report asked for. */
const lastAsked = () => reportCalls()[reportCalls().length - 1]?.query.get('items');

/** Open a dialog's budget-item picker and list what it offers (its "No budget item" choice aside). */
const offered = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => {
  await user.click(within(dialog).getByRole('button', { name: /Choose the|Selected:/ }));
  const options = await screen.findAllByRole('option');
  return options.map((option) => option.textContent ?? '').filter((text) => text !== 'No budget item');
};
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('DeleteBudgetItemsPage: the lists', () => {
  it('lists a safe item and what goes with it, and a ledger admin deletes it after a confirmation', async () => {
    api = routes(report([safeItem(VACATION, 'Vacation', {
      plans_in_open_months: 4,
      matching_rules: 2,
      rule_links: 7,
      bills: { occurrences: 3, upcoming_due_dates: ['2026-12-01', '2027-01-01'] },
      retirement_spending: { rows: 2, plans: [{ uuid: uuidFor(8, 1), name: 'Early plan' }, { uuid: uuidFor(8, 2), name: 'Late plan' }] },
      notifications: 1,
    })], {
      planned_months: [{
        period: NOV,
        items: [{ uuid: VACATION, planned: 300, starting_balance: 40 }],
        planned_expenses: { before: 2000, after: 1700 },
        planned_income: { before: 5000, after: 5000 },
        left: { before: 800, after: 500 },
      }],
    }), {
      'POST /budgets/item-deletion': { deleted: [{ uuid: VACATION, name: 'Vacation' }], counts },
    });
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Delete Vacation' })).toBeInTheDocument();
    expect(within(region('Safe to delete')).getByText('Vacation')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Needs fixing first' })).toBeNull();

    const goes = region('What goes with it');
    expect(within(goes).getByText('14 months')).toBeInTheDocument();
    expect(within(goes).getByText(/3 of them in closed months, empty by then/)).toBeInTheDocument();
    expect(within(goes).getByText('Deleted. A future import they would have matched goes to Tasks for review.')).toBeInTheDocument();
    expect(within(goes).getByText('7 transactions lose the link to the rule that filed them; they stay where they are.')).toBeInTheDocument();
    expect(within(goes).getByText('Coming: Dec 1, 2026, Jan 1, 2027.')).toBeInTheDocument();
    expect(within(goes).getByText('In Early plan and Late plan.')).toBeInTheDocument();
    expect(within(goes).getByText('Deleted: they name it.')).toBeInTheDocument();
    // An open month's plan, before and after.
    expect(within(goes).getByRole('heading', { name: 'November 2026' })).toBeInTheDocument();
    expect(within(goes).getByText('Vacation, planned').closest('.kv-row')).toHaveTextContent('$300.00');
    expect(within(goes).getByText('Vacation, starting balance').closest('.kv-row')).toHaveTextContent('$40.00');
    expect(within(goes).getByText('Planned expenses').closest('.kv-row')).toHaveTextContent(/\$2,000\.00.*\$1,700\.00/);
    expect(within(goes).getByText('Left this month').closest('.kv-row')).toHaveTextContent(/\$800\.00.*\$500\.00/);
    expect(within(goes).getByText(/Text written elsewhere that names it stays as it is/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Delete…' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Delete Vacation for good?' });
    expect(within(confirm).getByText('14 lines on the Budget page, 3 of them in closed months (empty)')).toBeInTheDocument();
    expect(within(confirm).getByText('2 matching rules')).toBeInTheDocument();
    expect(within(confirm).getByText('3 bill due dates')).toBeInTheDocument();
    expect(api.calls('POST /budgets/item-deletion')).toHaveLength(0);

    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(where()).toBe('/budgets'));
    expect(api.calls('POST /budgets/item-deletion').map((req) => req.body)).toEqual([{ items: [VACATION] }]);
    expect(toast.success).toHaveBeenCalledWith('Vacation deleted');
    expect(api.unhandled).toEqual([]);
  });

  it('gives a member the report and the fixes, but no final Delete', async () => {
    api = routes(report([safeItem(VACATION, 'Vacation')], { may_delete: false }));
    renderPage();
    expect(await screen.findByText('Nothing blocks the delete. A ledger admin makes the final delete: send one this page.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();

    vi.unstubAllGlobals();
  });

  it('tells a member with blockers that they can fix them, and a ledger admin deletes', async () => {
    api = routes(report([blockedVacation()], { may_delete: false }));
    renderPage();
    expect(await screen.findByText('It needs fixing first. You can make every fix here; a ledger admin makes the final delete.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete…/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Move or unfile…' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Move the balance…' })).toBeEnabled();
  });

  it('lists every blocker with its fix, the closed months newest first, and holds the Delete', async () => {
    api = routes(report([blockedVacation()]));
    renderPage();
    const fixing = await screen.findByRole('region', { name: 'Needs fixing first' });
    expect(screen.queryByRole('region', { name: 'Safe to delete' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete…' })).toBeDisabled();

    // The months to reopen, newest first, each linked to its Close-out.
    const reopen = within(fixing).getByRole('list', { name: 'Closed months to reopen, newest first' });
    const links = within(reopen).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/close-out?period=2026-10', '/close-out?period=2026-09']);
    expect(links[1]).toHaveTextContent('Holds their history');

    const blockers = within(fixing).getByRole('list', { name: 'What keeps Vacation from being deleted' });
    expect(within(blockers).getByRole('link', { name: 'Edit the loan…' })).toHaveAttribute('href', `/loans/${LOAN}/edit`);
    expect(within(blockers).getByText('5 transactions are filed under it')).toBeInTheDocument();
    expect(within(blockers).getByText('3 can be moved to another item of its kind or unfiled now; 2 are in closed months.')).toBeInTheDocument();
    expect(within(blockers).getByRole('link', { name: 'See them' })).toHaveAttribute('href', '/transactions?budgetItemId=1');
    expect(within(blockers).getByText('Its history is in 1 closed month')).toBeInTheDocument();
    expect(within(blockers).getByText('September 2026: 1 budget change, 2 transactions')).toBeInTheDocument();
    expect(within(blockers).getByText('$250.00 is left in the envelope')).toBeInTheDocument();
    expect(within(blockers).getByText('Move it to another envelope of its kind, in November 2026’s budget.')).toBeInTheDocument();
    expect(within(blockers).getByText('2 attachments are on it')).toBeInTheDocument();
    expect(within(blockers).getByRole('link', { name: 'Hotel receipt' })).toHaveAttribute('href', `/api/attachments/file/${RECEIPT}`);
    expect(within(blockers).getByRole('link', { name: 'booking.png' })).toHaveAttribute('href', `/api/attachments/file/${SHARED_FILE}`);
    expect(within(blockers).getByText('2 budget moves link it to Holiday fund')).toBeInTheDocument();
    expect(within(blockers).getByText('November 2026: $50.00 from Holiday fund · September 2026: $20.00 to Holiday fund (closed)')).toBeInTheDocument();
    expect(within(blockers).getByRole('button', { name: 'Delete Holiday fund too' })).toBeEnabled();
    expect(api.unhandled).toEqual([]);
  });

  it('adds a budget move’s other item to the delete, and takes one out again', async () => {
    api = routes(({ query }) => {
      const asked = (query.get('items') ?? '').split(',');
      return asked.includes(HOLIDAY)
        ? report([safeItem(VACATION, 'Vacation'), safeItem(HOLIDAY, 'Holiday fund')], { moves_between_deleted: 2 })
        : report([blockedVacation()]);
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Delete Holiday fund too' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Delete Vacation and Holiday fund' })).toBeInTheDocument();
    expect(where()).toBe(`/budget-items/delete?items=${encodeURIComponent(`${VACATION},${HOLIDAY}`)}`);
    expect(lastAsked()).toBe(`${VACATION},${HOLIDAY}`);
    const goes = region('What goes with it');
    expect(within(goes).getByText('Budget moves between the items deleted').closest('.kv-row')).toHaveTextContent('2');
    expect(screen.getByRole('button', { name: 'Delete 2 items…' })).toBeEnabled();

    const safe = region('Safe to delete');
    await user.click(within(safe).getAllByRole('button', { name: 'Leave out of this delete' })[1]);
    await waitFor(() => expect(lastAsked()).toBe(VACATION));
  });

  it('archives an item instead, after a confirmation', async () => {
    api = routes(report([blockedVacation()]), { 'POST /budgets/items/:uuid/archive': { message: 'ok' } });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Archive instead…' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Archive Vacation instead?' });
    await user.click(within(confirm).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(where()).toBe('/budgets'));
    expect(api.calls('POST /budgets/items/:uuid/archive').map((req) => req.params.uuid)).toEqual([VACATION]);
  });
});

describe('DeleteBudgetItemsPage: the fixes', () => {
  it('moves the transactions only to a non-archived item of the same kind, not another being deleted, and refreshes the report', async () => {
    api = routes(report([blockedVacation(), safeItem(CAMPING, 'Camping')]), {
      'POST /budgets/items/:uuid/deletion-fixes/reassign-transactions': { moved: 3, left_in_closed_months: 2 },
    });
    const user = userEvent.setup();
    renderPage([VACATION, CAMPING]);
    await user.click(await screen.findByRole('button', { name: 'Move or unfile…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Vacation’s transactions' });
    expect(within(dialog).getByText('September 2026 (closed)').closest('.kv-row')).toHaveTextContent('2 kept by a closed month');

    // Trip and Holiday fund are envelopes like it; Old trip is archived, Camping is being deleted,
    // Gifts and Salary are another kind, and Vacation is itself.
    const names = await offered(user, dialog);
    expect(names).toHaveLength(2);
    expect(names.join('|')).toMatch(/Holiday fund/);
    expect(names.join('|')).toMatch(/Trip/);
    expect(names.join('|')).not.toMatch(/Old trip|Camping|Gifts|Salary|Vacation/);
    await user.click(screen.getByRole('option', { name: /Trip/ }));

    const before = reportCalls().length;
    await user.click(within(dialog).getByRole('button', { name: 'Move 3 transactions' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/reassign-transactions').map((req) => [req.params.uuid, req.body])).toEqual([[VACATION, { into_uuid: TRIP }]]);
    expect(toast.success).toHaveBeenCalledWith('3 transactions moved to Trip; 2 stay in closed months');
    await waitFor(() => expect(reportCalls().length).toBeGreaterThan(before));
  });

  it('unfiles the transactions', async () => {
    api = routes(report([blockedVacation()]), {
      'POST /budgets/items/:uuid/deletion-fixes/unfile-transactions': { moved: 3, left_in_closed_months: 2 },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move or unfile…' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Unfile 3 transactions' }));
    await waitFor(() => expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/unfile-transactions')).toHaveLength(1));
    expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/unfile-transactions')[0]?.params.uuid).toBe(VACATION);
  });

  it('shows a refused fix’s reason, keeps the dialog open and refreshes the report', async () => {
    api = routes(report([blockedVacation()]), {
      'POST /budgets/items/:uuid/deletion-fixes/unfile-transactions': {
        status: 409,
        body: { error: 'September 2026 is closed', message: 'September 2026 is closed: reopen it first.', code: 'BUDGET_PERIOD_CLOSED', requestId: 'r1' },
      },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move or unfile…' }));
    const before = reportCalls().length;
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Unfile 3 transactions' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('September 2026 is closed: reopen it first.'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() => expect(reportCalls().length).toBeGreaterThan(before));
  });

  it('previews moving the balance, showing both envelopes before and after, then moves it', async () => {
    const answer = (preview: boolean) => ({
      preview,
      period: NOV,
      amount: 250,
      from: { uuid: VACATION, name: 'Vacation', planned: { before: 300, after: 50 }, balance: { before: 250, after: 0 } },
      to: { uuid: TRIP, name: 'Trip', planned: { before: 100, after: 350 }, balance: { before: 40, after: 290 } },
    });
    api = routes(report([blockedVacation()]), {
      'POST /budgets/items/:uuid/deletion-fixes/move-balance': ({ body }: ApiRequest) => answer((body as { preview: boolean }).preview),
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move the balance…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move Vacation’s balance' });
    expect(within(dialog).getByRole('button', { name: 'Move $250.00' })).toBeDisabled();

    const names = await offered(user, dialog);
    expect(names.join('|')).not.toMatch(/Old trip|Gifts|Salary|Vacation/);
    await user.click(screen.getByRole('option', { name: /Trip/ }));

    const figures = await within(dialog).findByRole('group', { name: 'Before and after' });
    const vacation = within(figures).getByRole('heading', { name: 'Vacation' }).parentElement as HTMLElement;
    const trip = within(figures).getByRole('heading', { name: 'Trip' }).parentElement as HTMLElement;
    expect(within(vacation).getByText('Planned').closest('.kv-row')).toHaveTextContent(/\$300\.00.*\$50\.00/);
    expect(within(vacation).getByText('Balance').closest('.kv-row')).toHaveTextContent(/\$250\.00.*\$0\.00/);
    expect(within(trip).getByText('Planned').closest('.kv-row')).toHaveTextContent(/\$100\.00.*\$350\.00/);
    expect(within(trip).getByText('Balance').closest('.kv-row')).toHaveTextContent(/\$40\.00.*\$290\.00/);
    // The preview changed nothing.
    expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/move-balance').map((req) => req.body)).toEqual([{ into_uuid: TRIP, preview: true }]);

    await user.click(within(dialog).getByRole('button', { name: 'Move $250.00' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/move-balance').map((req) => req.body)).toEqual([
      { into_uuid: TRIP, preview: true },
      { into_uuid: TRIP, preview: false },
    ]);
    expect(toast.success).toHaveBeenCalledWith('$250.00 moved from Vacation to Trip in November 2026');
  });

  it('says so when there is no open month to move the balance in', async () => {
    const item = blockedVacation();
    item.blockers.envelope = { balance: 250, period: null };
    api = routes(report([item]));
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText(/There is no open month after the closed ones to move it in/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Move the balance…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/There is no open budget period after the closed ones/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /^Move \$/ })).toBeNull();
  });

  it('deletes only the attachments ticked and confirmed, each listed with a link to open it', async () => {
    api = routes(report([blockedVacation()]), {
      'POST /budgets/items/:uuid/deletion-fixes/delete-attachments': { deleted: 1, detached: 0 },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move or delete…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Vacation’s attachments' });
    expect(within(dialog).getByRole('link', { name: 'Hotel receipt' })).toHaveAttribute('href', `/api/attachments/file/${RECEIPT}`);
    expect(within(dialog).getByText('Also on another record: deleting it here only takes it off Vacation.')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('checkbox', { name: 'Choose booking.png' }));
    await user.click(within(dialog).getByRole('button', { name: 'Delete 1 attachment…' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Delete 1 attachment?' });
    expect(within(confirm).getByText('Hotel receipt')).toBeInTheDocument();
    expect(within(confirm).queryByText(/booking\.png/)).toBeNull();
    expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/delete-attachments')).toHaveLength(0);

    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/delete-attachments')).toHaveLength(1));
    expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/delete-attachments')[0]?.body).toEqual({ attachment_uuids: [RECEIPT] });
    expect(toast.success).toHaveBeenCalledWith('1 attachment deleted');
  });

  it('sends nothing when the attachments’ delete isn’t confirmed', async () => {
    api = routes(report([blockedVacation()]));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move or delete…' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete 2 attachments…' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(api.requests.filter((req) => req.method === 'POST')).toEqual([]);
  });

  it('moves the attachments ticked to any other budget item, of any kind', async () => {
    api = routes(report([blockedVacation()]), {
      'POST /budgets/items/:uuid/deletion-fixes/move-attachments': { moved: 2 },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move or delete…' }));
    const dialog = await screen.findByRole('dialog');
    const names = await offered(user, dialog);
    expect(names.join('|')).toMatch(/Gifts/);
    expect(names.join('|')).toMatch(/Salary/);
    expect(names.join('|')).not.toMatch(/Old trip|Vacation/);
    await user.click(screen.getByRole('option', { name: /Gifts/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Move 2 attachments' }));
    await waitFor(() => expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/move-attachments')).toHaveLength(1));
    expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/move-attachments')[0]?.body).toEqual({ into_uuid: uuidFor(3, 4), attachment_uuids: [RECEIPT, SHARED_FILE] });
  });

  it('moves a budget move’s side to an item of its kind, never the other side’s, after a preview of that item’s month', async () => {
    const answer = (preview: boolean) => ({
      preview,
      moved: 1,
      months: [{ period: NOV, into: { uuid: TRIP, name: 'Trip', planned: { before: 100, after: 150 }, left: { before: 40, after: 90 } } }],
    });
    api = routes(report([blockedVacation()]), {
      'POST /budgets/items/:uuid/deletion-fixes/move-transfers': ({ body }: ApiRequest) => answer((body as { preview: boolean }).preview),
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move its side…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move Vacation’s side of its budget moves' });
    // The closed month's move isn't offered.
    expect(within(dialog).getByText('November 2026: $50.00 from Holiday fund')).toBeInTheDocument();
    expect(within(dialog).queryByText(/September 2026: \$20\.00/)).toBeNull();
    expect(within(dialog).getByText(/1 move is in a closed month and stays/)).toBeInTheDocument();

    const names = await offered(user, dialog);
    expect(names).toHaveLength(2);
    expect(names.join('|')).not.toMatch(/Holiday fund|Old trip|Gifts|Vacation/);
    await user.click(screen.getByRole('option', { name: /^.*Trip$/ }));

    const figures = await within(dialog).findByRole('group', { name: 'Before and after' });
    expect(within(figures).getByRole('heading', { name: 'November 2026' })).toBeInTheDocument();
    expect(within(figures).getByText('Planned').closest('.kv-row')).toHaveTextContent(/\$100\.00.*\$150\.00/);
    expect(within(figures).getByText('Left').closest('.kv-row')).toHaveTextContent(/\$40\.00.*\$90\.00/);

    await user.click(within(dialog).getByRole('button', { name: 'Move 1 budget move' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/move-transfers').map((req) => req.body)).toEqual([
      { into_uuid: TRIP, event_uuids: [OPEN_MOVE], preview: true },
      { into_uuid: TRIP, event_uuids: [OPEN_MOVE], preview: false },
    ]);
  });
});

describe('DeleteBudgetItemsPage: a refused delete', () => {
  it('says what blocks it now when something was filed meanwhile, and refreshes the report', async () => {
    api = routes(report([safeItem(VACATION, 'Vacation')]), {
      'POST /budgets/item-deletion': {
        status: 409,
        body: { error: 'Blocked', message: 'Something now keeps Vacation from being deleted. Nothing was deleted.', code: BUDGET_ITEM_DELETE_BLOCKED, requestId: 'r2' },
      },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Delete…' }));
    const before = reportCalls().length;
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Something now keeps Vacation from being deleted. Nothing was deleted.'));
    await waitFor(() => expect(reportCalls().length).toBeGreaterThan(before));
    expect(where()).toMatch(/^\/budget-items\/delete/);
  });

  it('says nothing was deleted when its check of the closed months fires', async () => {
    api = routes(report([safeItem(VACATION, 'Vacation')]), {
      'POST /budgets/item-deletion': {
        status: 409,
        body: {
          error: 'Changed a closed month',
          message: 'Something else went wrong: September 2026’s figures would have changed, so nothing was deleted.',
          code: BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH,
          budget_period_uuid: SEP.uuid,
          budget_period_name: SEP.name,
          requestId: 'r3',
        },
      },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Delete…' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Nothing was deleted');
    expect(notice).toHaveTextContent('September 2026’s figures would have changed');
    expect(where()).toMatch(/^\/budget-items\/delete/);
  });

  it('says an item isn’t in the ledger when the report answers 404', async () => {
    api = routes(() => ({ status: 404, body: { error: 'Budget item not found', code: 'NOT_FOUND', requestId: 'r4' } }));
    renderPage();
    expect(await screen.findByText('This budget item isn’t in this ledger')).toBeInTheDocument();
  });

  it('asks for nothing when the address names no budget item', async () => {
    api = routes(report([]));
    renderPage(['not-a-uuid']);
    expect(await screen.findByText('No budget items chosen')).toBeInTheDocument();
    expect(reportCalls()).toHaveLength(0);
  });
});

describe('DeleteBudgetItemsPage: while the report changes', () => {
  /** A report route whose later answers wait until `release()`. */
  const held = (answer: (req: ApiRequest) => unknown) => {
    const waiting: (() => void)[] = [];
    let first = true;
    return {
      route: (req: ApiRequest) => {
        if (first) {
          first = false;
          return answer(req);
        }
        return new Promise((resolve) => waiting.push(() => resolve(answer(req))));
      },
      release: () => waiting.splice(0).forEach((go) => go()),
    };
  };
  const named = (req: ApiRequest) => {
    const asked = (req.query.get('items') ?? '').split(',');
    const names: Record<string, string> = { [VACATION]: 'Vacation', [TRIP]: 'Trip', [HOLIDAY]: 'Holiday fund', [CAMPING]: 'Camping' };
    return report(asked.map((uuid) => (uuid === VACATION && !asked.includes(HOLIDAY) ? blockedVacation() : safeItem(uuid, names[uuid] ?? 'Other'))));
  };

  it('takes two items out one after the other, though the report hasn’t caught up', async () => {
    const reports = held(named);
    api = routes(reports.route);
    const user = userEvent.setup();
    renderPage([TRIP, HOLIDAY, CAMPING, uuidFor(3, 4)]);
    const safe = await screen.findByRole('region', { name: 'Safe to delete' });
    await user.click(leaveOutButton(safe, 'Trip') as HTMLElement);
    // The last report is still on screen: Delete waits for the new one, and Trip can't be left out twice.
    expect(screen.getByRole('button', { name: 'Delete 4 items…' })).toBeDisabled();
    expect(leaveOutButton(safe, 'Trip')).toBeNull();
    await user.click(leaveOutButton(safe, 'Holiday fund') as HTMLElement);
    expect(where()).toBe(`/budget-items/delete?items=${encodeURIComponent(`${CAMPING},${uuidFor(3, 4)}`)}`);
    reports.release();
    expect(await screen.findByRole('heading', { level: 1, name: 'Delete Camping and Other' })).toBeInTheDocument();
  });

  it('never offers an item just added to the delete as a target, though the report hasn’t caught up', async () => {
    const reports = held(named);
    api = routes(reports.route);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Delete Holiday fund too' }));
    await user.click(screen.getByRole('button', { name: 'Move the balance…' }));
    const names = await offered(user, await screen.findByRole('dialog'));
    expect(names.join('|')).toMatch(/Trip/);
    expect(names.join('|')).not.toMatch(/Holiday fund/);
  });

  it('works the balance move out again after a refusal: the report first, then the preview', async () => {
    let balance = 250;
    const preview = (amount: number) => ({
      preview: true,
      period: NOV,
      amount,
      from: { uuid: VACATION, name: 'Vacation', planned: { before: 300, after: 300 - amount }, balance: { before: amount, after: 0 } },
      to: { uuid: TRIP, name: 'Trip', planned: { before: 100, after: 100 + amount }, balance: { before: 40, after: 40 + amount } },
    });
    api = routes(() => {
      const item = blockedVacation();
      item.blockers.envelope = { balance, period: NOV };
      return report([item]);
    }, {
      'POST /budgets/items/:uuid/deletion-fixes/move-balance': ({ body }: ApiRequest) => {
        if ((body as { preview: boolean }).preview) return preview(balance);
        balance = 300; // Someone else's budget change landed first.
        return { status: 409, body: { error: 'Busy', message: 'Another change was being saved at the same time. Try again.', code: 'RECORD_BUSY', requestId: 'r5' } };
      },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move the balance…' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Choose the|Selected:/ }));
    await user.click(await screen.findByRole('option', { name: /Trip/ }));
    await within(dialog).findByText(/before and after moving \$250\.00/);
    await user.click(within(dialog).getByRole('button', { name: 'Move $250.00' }));

    // The refetched report and a new preview: $300 now, and the button moves what is shown.
    expect(await within(dialog).findByText(/before and after moving \$300\.00/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Move $300.00' })).toBeEnabled();
    expect(api.calls('POST /budgets/items/:uuid/deletion-fixes/move-balance').map((req) => (req.body as { preview: boolean }).preview)).toEqual([true, false, true]);
  });

  it('closes a fix’s dialog when a refreshed report shows its blocker gone', async () => {
    let attachments = true;
    api = routes(() => {
      const item = blockedVacation();
      if (!attachments) item.blockers.attachments = [];
      return report([item]);
    }, {
      'POST /budgets/items/:uuid/deletion-fixes/move-attachments': () => {
        attachments = false; // Moved by someone else a moment before.
        return { status: 404, body: { error: 'Not on it', message: 'One of those attachments isn’t on Vacation any more.', code: 'ATTACHMENT_NOT_ON_ITEM', requestId: 'r6' } };
      },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move or delete…' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Choose the|Selected:/ }));
    await user.click(await screen.findByRole('option', { name: /Gifts/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Move 2 attachments' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('2 attachments are on it')).toBeNull();
  });

  it('says an item is gone when a refresh answers 404, and holds the Delete when a refresh fails', async () => {
    let answer: unknown = report([safeItem(VACATION, 'Vacation')]);
    api = routes(() => answer);
    const { client } = renderPage();
    expect(await screen.findByRole('button', { name: 'Delete…' })).toBeEnabled();

    answer = { status: 500, body: { error: 'Internal error', code: 'INTERNAL_ERROR', requestId: 'r7' } };
    await client.invalidateQueries();
    expect(await screen.findByText('This report couldn’t be refreshed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete…' })).toBeDisabled();

    answer = { status: 404, body: { error: 'Budget item not found', code: 'NOT_FOUND', requestId: 'r8' } };
    await client.invalidateQueries();
    expect(await screen.findByText('This budget item isn’t in this ledger')).toBeInTheDocument();
  });
});

describe('DeleteBudgetItemsPage: wording', () => {
  it('calls an overspent envelope overspent, and its fix a cover', async () => {
    const item = blockedVacation();
    item.blockers.envelope = { balance: -50, period: NOV };
    api = routes(report([item]));
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText('The envelope is $50.00 overspent')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Move the balance…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/It is \$50\.00 overspent\. Another envelope of the same kind/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cover the $50.00 overspend' })).toBeDisabled();
  });

  it('offers an archived item no archive, and an archived envelope a restore first', async () => {
    const item = { ...blockedVacation(), archived: true };
    api = routes(report([item]), { 'POST /budgets/items/:uuid/restore': { message: 'ok' } });
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText(/or leave Vacation archived/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive instead…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Move the balance…' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Restore it…' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(api.calls('POST /budgets/items/:uuid/restore').map((req) => req.params.uuid)).toEqual([VACATION]));
  });

  it('says attachments on other records too are only taken off the item', async () => {
    const item = blockedVacation();
    item.blockers.attachments = item.blockers.attachments.filter((attachment) => attachment.also_linked);
    api = routes(report([item]));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move or delete…' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete 1 attachment…' }));
    expect(await screen.findByText('The files below are on other records too, so they are only taken off Vacation and stay there.')).toBeInTheDocument();
  });

  it('leaves out of the final confirmation what there is none of', async () => {
    api = routes(report([safeItem(VACATION, 'Vacation', { notes: 2, merchant_suggestions: 3 })]));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Delete…' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('2 notes')).toBeInTheDocument();
    expect(within(confirm).getByText('3 merchant suggestions')).toBeInTheDocument();
    expect(within(confirm).queryByText(/0 tags|0 over-budget|tags and/)).toBeNull();
  });
});

describe('DeleteBudgetItemsPage: the report and the server disagree, or change', () => {
  const balanceAnswer = (amount: number, preview = true) => ({
    preview,
    period: NOV,
    amount,
    from: { uuid: VACATION, name: 'Vacation', planned: { before: 300, after: 300 - amount }, balance: { before: amount, after: 0 } },
    to: { uuid: TRIP, name: 'Trip', planned: { before: 100, after: 100 + amount }, balance: { before: 40, after: 40 + amount } },
  });
  /** The page's requests since `from`, as "METHOD path" (a fix's with its preview flag). */
  const since = (from: number) =>
    api.requests.slice(from).map((req) => `${req.method} ${req.path.replace(/^\/budgets\/items\/[^/]+\/deletion-fixes\//, 'fix ')}${
      req.body && typeof req.body === 'object' && 'preview' in req.body ? ` preview=${String((req.body as { preview: boolean }).preview)}` : ''}`);
  const chooseTrip = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => {
    await user.click(within(dialog).getByRole('button', { name: /Choose the|Selected:/ }));
    await user.click(await screen.findByRole('option', { name: /^.*Trip$/ }));
  };

  it('moves the balance the server’s preview says, though the report said another, and works it out again on asking', async () => {
    // The report loaded at $250; a budget change since made it $300, which the preview reads.
    api = routes(report([blockedVacation()]), {
      'POST /budgets/items/:uuid/deletion-fixes/move-balance': ({ body }: ApiRequest) => balanceAnswer(300, (body as { preview: boolean }).preview),
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move the balance…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Choose the envelope to move it to.')).toBeInTheDocument();
    await chooseTrip(user, dialog);
    await within(dialog).findByText(/before and after moving \$300\.00/);
    expect(within(dialog).getByText(/Its balance is \$300\.00 now, not the \$250\.00 this page loaded with/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Move $300.00' })).toBeEnabled();

    // Working it out again asks for the report, then for the preview.
    const before = api.requests.length;
    await user.click(within(dialog).getByRole('button', { name: 'Work it out again' }));
    await waitFor(() => expect(since(before)).toEqual(['GET /budgets/item-deletion/report', 'POST fix move-balance preview=true']));

    await user.click(within(dialog).getByRole('button', { name: 'Move $300.00' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('$300.00 moved from Vacation to Trip in November 2026');
  });

  it('after a busy refusal, asks for the report and then the preview, and says to try again', async () => {
    let busy = true;
    api = routes(report([blockedVacation()]), {
      'POST /budgets/items/:uuid/deletion-fixes/move-balance': ({ body }: ApiRequest) => {
        if ((body as { preview: boolean }).preview || !busy) return balanceAnswer(250, (body as { preview: boolean }).preview);
        busy = false;
        return { status: 409, body: { error: 'Busy', message: 'Another change to these budget items was being saved at the same time, so no money was moved. Try again.', code: 'RECORD_BUSY', requestId: 'r9' } };
      },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move the balance…' }));
    const dialog = await screen.findByRole('dialog');
    await chooseTrip(user, dialog);
    await within(dialog).findByText(/before and after moving \$250\.00/);

    const before = api.requests.length;
    await user.click(within(dialog).getByRole('button', { name: 'Move $250.00' }));
    expect(await within(dialog).findByText(/Its balance changed at the same moment, so nothing was moved\..*then try again\./)).toBeInTheDocument();
    await waitFor(() => expect(since(before)).toEqual(['POST fix move-balance preview=false', 'GET /budgets/item-deletion/report', 'POST fix move-balance preview=true']));
    // Trying again works.
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Move $250.00' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: 'Move $250.00' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('after a refused budget move, works out again only the ticked moves the report still has, to the same item, and says why Apply waits', async () => {
    const SECOND = uuidFor(6, 3);
    let both = true;
    const twoMoves = () => {
      const item = blockedVacation();
      item.blockers.moves = [
        item.blockers.moves[0] as BudgetItemDeletionReportItem['blockers']['moves'][number],
        ...(both ? [{ event_uuid: SECOND, period: { ...NOV, closed: false }, amount: 30, direction: 'out' as const, other_item: { uuid: HOLIDAY, name: 'Holiday fund' }, description: null, created_at: STAMP }] : []),
      ];
      return report([item]);
    };
    api = routes(() => twoMoves(), {
      'POST /budgets/items/:uuid/deletion-fixes/move-transfers': ({ body }: ApiRequest) => {
        const sent = body as { preview: boolean; event_uuids: string[] };
        if (!sent.preview) {
          both = false; // The second move was moved by someone else meanwhile.
          return { status: 404, body: { error: 'Not found', message: 'One of those budget moves isn’t Vacation’s any more. Reload the page and try again.', code: 'BUDGET_MOVE_NOT_FOUND', requestId: 'r10' } };
        }
        return { preview: true, moved: sent.event_uuids.length, months: [{ period: NOV, into: { uuid: TRIP, name: 'Trip', planned: { before: 100, after: 120 }, left: { before: 40, after: 60 } } }] };
      },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move its side…' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Choose the item to move them to.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Move 2 budget moves' })).toHaveAccessibleDescription('Choose the item to move them to.');

    // Nothing ticked: it says so.
    for (const box of within(dialog).getAllByRole('checkbox')) await user.click(box);
    expect(within(dialog).getByText('Tick at least one budget move.')).toBeInTheDocument();
    for (const box of within(dialog).getAllByRole('checkbox')) await user.click(box);

    await chooseTrip(user, dialog);
    await within(dialog).findByRole('group', { name: 'Before and after' });
    expect(within(dialog).queryByText('Choose the item to move them to.')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Move 2 budget moves' }));

    // The report first, then a preview of the one move it still has, still to Trip.
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Move 1 budget move' })).toBeEnabled());
    const calls = api.calls('POST /budgets/items/:uuid/deletion-fixes/move-transfers').map((req) => req.body);
    expect(calls[calls.length - 1]).toEqual({ into_uuid: TRIP, event_uuids: [OPEN_MOVE], preview: true });
    expect(within(dialog).getByRole('button', { name: /Selected:.*Trip/ })).toBeInTheDocument();
    expect(within(dialog).getByText(/One of those budget moves isn’t Vacation’s any more/)).toBeInTheDocument();
  });

  it('never lets the delete name no item: the last one left can’t be left out, counting clicks the report hasn’t caught up with', async () => {
    const waiting: (() => void)[] = [];
    let first = true;
    api = routes((req) => {
      const asked = (req.query.get('items') ?? '').split(',');
      const answer = report(asked.map((uuid) => safeItem(uuid, uuid === VACATION ? 'Vacation' : 'Trip')));
      if (first) {
        first = false;
        return answer;
      }
      return new Promise((resolve) => waiting.push(() => resolve(answer)));
    });
    const user = userEvent.setup();
    renderPage([VACATION, TRIP]);
    const safe = await screen.findByRole('region', { name: 'Safe to delete' });
    await user.click(leaveOutButton(safe, 'Vacation') as HTMLElement);
    // The report still lists both, but Trip is the last one the address names: it stays.
    expect(within(safe).getByText('Vacation')).toBeInTheDocument();
    expect(leaveOutButton(safe, 'Trip')).toBeNull();
    expect(leaveOutButton(safe, 'Vacation')).toBeNull();
    expect(where()).toBe(`/budget-items/delete?items=${TRIP}`);
    waiting.splice(0).forEach((go) => go());
    expect(await screen.findByRole('heading', { level: 1, name: 'Delete Trip' })).toBeInTheDocument();
  });

  it('holds the Delete while a cached report is asked for again', async () => {
    const waiting: (() => void)[] = [];
    let held = false;
    api = routes(() => {
      const answer = report([safeItem(VACATION, 'Vacation')]);
      return held ? new Promise((resolve) => waiting.push(() => resolve(answer))) : answer;
    });
    const { client } = renderPage();
    expect(await screen.findByRole('button', { name: 'Delete…' })).toBeEnabled();
    held = true;
    void client.invalidateQueries();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete…' })).toBeDisabled());
    waiting.splice(0).forEach((go) => go());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete…' })).toBeEnabled());
  });

  it('keeps a failed refresh’s reason apart from what it means, and says nothing of Delete to a member', async () => {
    let answer: unknown = report([safeItem(VACATION, 'Vacation')], { may_delete: false });
    api = routes(() => answer);
    const { client } = renderPage();
    await screen.findByText(/A ledger admin makes the final delete/);
    answer = { status: 500, body: { error: 'Internal error', code: 'INTERNAL_ERROR', requestId: 'r11' } };
    await client.invalidateQueries();
    const notice = (await screen.findByText('This report couldn’t be refreshed')).closest('[role="alert"]') as HTMLElement;
    expect(within(notice).getByText('Internal error (reference r11).')).toBeInTheDocument();
    expect(within(notice).getByText('What it shows may be out of date.')).toBeInTheDocument();
    expect(notice).not.toHaveTextContent(/Delete/);
  });

  it('counts each budget move between the items once, and their plans without the moves', async () => {
    api = routes(report([
      safeItem(VACATION, 'Vacation', { plans_in_open_months: 2 }),
      safeItem(HOLIDAY, 'Holiday fund', { plans_in_open_months: 2 }),
    ], { moves_between_deleted: 1 }));
    const user = userEvent.setup();
    renderPage([VACATION, HOLIDAY]);
    const goes = await screen.findByRole('region', { name: 'What goes with it' });
    const plans = within(goes).getAllByText('Its planned amounts and starting balance').map((label) => label.closest('.kv-row'));
    expect(plans.map((row) => row?.querySelector('dd')?.textContent)).toEqual(['2 budget changes', '2 budget changes']);
    expect(within(goes).getByText('Budget moves between the items deleted').closest('.kv-row')?.querySelector('dd')).toHaveTextContent('1');

    await user.click(screen.getByRole('button', { name: 'Delete 2 items…' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('4 planned amounts and starting balances in open months')).toBeInTheDocument();
    expect(within(confirm).getByText('1 budget move between them')).toBeInTheDocument();
  });
});

describe('DeleteBudgetItemsPage: while a refused fix is worked out again', () => {
  /** A report route that answers at once until `hold()`, then waits for `release()`. */
  const holdable = (answer: () => unknown) => {
    const waiting: (() => void)[] = [];
    let held = false;
    return {
      route: () => (held ? new Promise((resolve) => waiting.push(() => resolve(answer()))) : answer()),
      hold: () => { held = true; },
      release: () => { held = false; waiting.splice(0).forEach((go) => go()); },
    };
  };
  const busy = { status: 409, body: { error: 'Busy', message: 'Another change was being saved at the same time. Try again.', code: 'RECORD_BUSY', requestId: 'r12' } };

  it('holds the balance move’s Apply until the report and the preview are back', async () => {
    const reports = holdable(() => report([blockedVacation()]));
    api = routes(reports.route, {
      'POST /budgets/items/:uuid/deletion-fixes/move-balance': ({ body }: ApiRequest) => {
        if (!(body as { preview: boolean }).preview) {
          reports.hold();
          return busy;
        }
        return {
          preview: true, period: NOV, amount: 250,
          from: { uuid: VACATION, name: 'Vacation', planned: { before: 300, after: 50 }, balance: { before: 250, after: 0 } },
          to: { uuid: TRIP, name: 'Trip', planned: { before: 100, after: 350 }, balance: { before: 40, after: 290 } },
        };
      },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move the balance…' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Choose the|Selected:/ }));
    await user.click(await screen.findByRole('option', { name: /Trip/ }));
    await within(dialog).findByRole('group', { name: 'Before and after' });
    await user.click(within(dialog).getByRole('button', { name: 'Move $250.00' }));

    expect(await within(dialog).findByText('Working the change out again…')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Move $250.00' })).toBeDisabled();
    reports.release();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Move $250.00' })).toBeEnabled());
  });

  it('keeps the moves ticked as they are while the report is asked for again after a refusal', async () => {
    const reports = holdable(() => report([blockedVacation()]));
    api = routes(reports.route, {
      'POST /budgets/items/:uuid/deletion-fixes/move-transfers': ({ body }: ApiRequest) => {
        if (!(body as { preview: boolean }).preview) {
          reports.hold();
          return busy;
        }
        return { preview: true, moved: 1, months: [{ period: NOV, into: { uuid: TRIP, name: 'Trip', planned: { before: 100, after: 150 }, left: { before: 40, after: 90 } } }] };
      },
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move its side…' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Choose the|Selected:/ }));
    await user.click(await screen.findByRole('option', { name: /^.*Trip$/ }));
    await within(dialog).findByRole('group', { name: 'Before and after' });
    await user.click(within(dialog).getByRole('button', { name: 'Move 1 budget move' }));

    // Nothing can be unticked or chosen until the report and the preview are back.
    expect(await within(dialog).findByText('Working the change out again…')).toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox')).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: /Selected:/ })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Move 1 budget move' })).toBeDisabled();
    reports.release();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Move 1 budget move' })).toBeEnabled());
    expect(within(dialog).getByRole('checkbox')).toBeEnabled();
  });

  it('describes the balance move’s Apply only by a line that is there', async () => {
    const lonely = blockedVacation();
    lonely.kind = { expense_type: 'Expense', type: 'Envelope', rollover: false };
    api = mockApi({
      'GET /budgets/item-deletion/report': report([lonely]),
      'GET /budgets/items': [budgetItem({ id: 1, name: 'Vacation', type: 'Envelope', rollover: false }), budgetItem({ id: 4, name: 'Gifts' })],
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move the balance…' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/No other envelope is the same kind as Vacation/)).toBeInTheDocument();
    const apply = within(dialog).getByRole('button', { name: 'Move $250.00' });
    const described = apply.getAttribute('aria-describedby');
    if (described) expect(document.getElementById(described)).not.toBeNull();
    expect(apply).toBeDisabled();
  });
});
