import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { QueryClientProvider } from '@tanstack/react-query';
import { makeTestQueryClient } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { UPLOADS_TO_TOP, uuidFor } from '../../test/fixtures';
import { formatCalendarDate, todayLocal } from '../../utils/dateUtils';
import ViewBudgetItemPage from '../ViewBudgetItemPage';

/**
 * The budget item page lists the item's activity in the chosen window: its transactions,
 * newest first, without split parents (their splits carry the spending), in one stream with
 * its budget events; and goes back to the first page of the list when the window changes.
 */
const item = vi.hoisted((): Record<string, unknown> => ({
  id: 9,
  uuid: 'bi-9',
  name: 'Groceries',
  type: 'Monthly',
  subtype: 'Flexible',
  expense_type: 'Expense',
  icon: 'Tag',
  color: 'gray',
  priority: 'Optional',
  rollover: false,
  status: 'active',
}));
const tx = (n: number, day: string, extra: Record<string, unknown> = {}) => ({
  id: n,
  uuid: `tx-${n}`,
  description: `purchase ${n}`,
  amount: -n,
  transaction_date: day,
  budget_item_uuid: 'bi-9',
  merchant_name: null, // the table then shows the description
  is_split_parent: false,
  review_status: 'reviewed',
  status: 'cleared',
  type: 'expense',
  ...extra,
});
const scoped = vi.hoisted(() => ({ data: [] as unknown[] }));
const empty = vi.hoisted(() => [] as never[]);
const items = vi.hoisted(() => [item] as Record<string, unknown>[]);
const history = vi.hoisted(() => ({ data: undefined as unknown }));
const log = vi.hoisted(() => ({ events: [] as unknown[], rules: [] as unknown[] }));
const cats = vi.hoisted(() => ({ data: [] as unknown[] }));

vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/queries')>()),
  useBudgetItemsQuery: () => ({ data: items, isLoading: false }),
  useBudgetItemHistoryQuery: () => ({ data: history.data, isLoading: false, isError: false }),
  useBudgetEventHistoryQuery: () => ({ data: { success: true, data: log.events, message: '' }, isLoading: false }),
  useBudgetItemMatchingRulesByItemQuery: () => ({ data: log.rules, isLoading: false, isError: false }),
  useBudgetPeriodsQuery: () => ({ data: empty }),
  useBudgetPeriodItemsQuery: () => ({ data: undefined, isLoading: false }),
  useCategoriesQuery: () => ({ data: cats.data }),
  useMerchantsQuery: () => ({ data: empty }),
  useUsersQuery: () => ({ data: empty }),
  useTagsQuery: () => ({ data: empty }),
  useTransactionsWithFiltersQuery: () => ({ data: scoped.data, isLoading: false, refetch: vi.fn() }),
}));
// The charts need a laid-out DOM: list the bars and points they are given instead.
vi.mock('@nivo/bar', () => ({
  ResponsiveBar: ({ data }: { data: { period: string; name: string; total: number }[] }) => (
    <ul>{data.map((d) => <li key={d.period} data-testid="bar" data-name={d.name} data-total={d.total} />)}</ul>
  ),
}));
vi.mock('@nivo/line', () => ({
  ResponsiveLine: ({ data }: { data: { data: { x: string; y: number }[] }[] }) => (
    <ul>{data[0]?.data.map((d) => <li key={d.x} data-testid="balance" data-x={d.x} data-y={d.y} />)}</ul>
  ),
}));

/** What the page still asks the API for: its documents and the settings. */
const quietRoutes = {
  'GET /budget-items/:uuid/attachments': { attachments: [], upload_folder: UPLOADS_TO_TOP },
  'GET /documents/folders': { folders: [], unfiled: 0, total: 0 },
  'GET /settings/general': [],
};
beforeEach(() => {
  mockApi(quietRoutes);
});

const client = makeTestQueryClient();
const page = (uuid = 'bi-9') => (
  <QueryClientProvider client={client}>
    <Theme>
      <MemoryRouter initialEntries={[`/budget-items/${uuid}/view`]}>
        <Routes>
          <Route path="/budget-items/:budgetItemUuid/view" element={<ViewBudgetItemPage />} />
        </Routes>
      </MemoryRouter>
    </Theme>
  </QueryClientProvider>
);
const renderPage = () => render(page());

/** The merchants the "Spending by merchant" card lists: each one's name and amount. */
const merchantShares = () =>
  within(within(screen.getByRole('region', { name: 'Spending by merchant' })).getByRole('list'))
    .getAllByRole('listitem')
    .map((li) => li.textContent);

describe('ViewBudgetItemPage header', () => {
  it('names the item, and leads to its rules, its editor and its delete page', async () => {
    scoped.data = [];
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Groceries' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Rules' })).toHaveAttribute('href', '/budget-items/bi-9/rules');
    expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/budget-items/bi-9/edit');
    expect(screen.getByRole('link', { name: 'Delete…' })).toHaveAttribute('href', '/budget-items/delete?items=bi-9');
  });
});

describe('ViewBudgetItemPage item facts', () => {
  afterEach(() => {
    cats.data = [];
    delete item.category_id;
  });

  it('shows its category by its path, and whether it is essential or optional', async () => {
    scoped.data = [];
    cats.data = [
      { id: 3, uuid: 'c-3', name: 'Home', parent_uuid: null },
      { id: 4, uuid: 'c-4', name: 'Utilities', parent_uuid: 'c-3' },
    ];
    Object.assign(item, { category_id: 4 });
    renderPage();
    const facts = await screen.findByRole('region', { name: 'Item' });
    // Each fact is a row: its label (dt), then its value (dd).
    const valueOf = (label: string) => within(facts).getByText(label).closest('.kv-row');
    expect(valueOf('Category')).toHaveTextContent('CategoryHome › Utilities');
    expect(valueOf('Essential or optional')).toHaveTextContent('Essential or optionalOptional');
  });
});

afterEach(() => localStorage.removeItem('transaction-page-size'));

describe('ViewBudgetItemPage transactions', () => {
  it('lists the spending newest first, without split parents', async () => {
    scoped.data = [
      tx(1, '2026-10-01'),
      tx(2, '2026-10-05'),
      tx(3, '2026-10-03', { is_split_parent: true }),
      tx(4, '2026-10-04', { budget_item_uuid: 'another item' }),
    ];
    renderPage();
    expect(await screen.findByText('2 transactions and 0 budget changes in the last 13 months')).toBeInTheDocument();
    const descriptions = screen.getAllByText(/^purchase \d$/).map((el) => el.textContent);
    expect(descriptions.filter((d, i) => descriptions.indexOf(d) === i)).toEqual(['purchase 2', 'purchase 1']);
  });

  it('goes back to the first page of the list when the window changes', async () => {
    // Two pages of 50, the default size.
    scoped.data = Array.from({ length: 60 }, (_, i) => tx(i + 1, `2026-09-${String((i % 30) + 1).padStart(2, '0')}`));
    renderPage();
    const pages = await screen.findByRole('button', { name: 'Page 2' });
    await userEvent.click(pages);
    expect(screen.getByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-current', 'page');

    await userEvent.click(screen.getByRole('button', { name: '3 months' }));
    expect(await screen.findByText('60 transactions and 0 budget changes in the last 3 months')).toBeInTheDocument();
    const pagination = screen.getByRole('button', { name: 'Page 1' });
    expect(pagination).toHaveAttribute('aria-current', 'page');
    expect(within(document.body).queryAllByText('purchase 60').length).toBeGreaterThan(0);
  });

  // After transactions were moved or deleted while a later page was open, the
  // list showed an empty page.
  it('goes back to the last page when the list shrinks under the page shown', async () => {
    // Three pages of 50, the default size.
    scoped.data = Array.from({ length: 120 }, (_, i) => tx(i + 1, `2026-10-${String((i % 28) + 1).padStart(2, '0')}`));
    const { rerender } = renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Page 3' }));
    expect(screen.getByRole('button', { name: 'Page 3' })).toHaveAttribute('aria-current', 'page');

    scoped.data = scoped.data.slice(0, 80); // two pages now
    rerender(page());
    expect(await screen.findByText('80 transactions and 0 budget changes in the last 13 months')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getAllByText(/^purchase \d+$/).length).toBeGreaterThan(0);
  });

  it('shows pages of the rows-per-page size chosen in its footer, from the page holding the first row shown', async () => {
    // jsdom lacks the pointer-capture APIs Radix Select calls.
    Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });
    scoped.data = Array.from({ length: 120 }, (_, i) => tx(i + 1, `2026-10-${String((i % 28) + 1).padStart(2, '0')}`));
    renderPage();
    expect(await screen.findByText('Showing 1 to 50 of 120 entries')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Page 2' }));

    // Page 2 of 50 starts at row 51, which is on page 3 of 25.
    await userEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
    await userEvent.click(await screen.findByRole('option', { name: '25' }));
    expect(await screen.findByText('Showing 51 to 75 of 120 entries')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Page 3' })).toHaveAttribute('aria-current', 'page');
    expect(localStorage.getItem('transaction-page-size')).toBe('25');
  });

  // The footer holds the picker: shown while a size could change what shows, so someone who
  // chose 200 can choose again with every row on one page.
  it('shows the footer for more rows than the smallest size, on one page too, and not for fewer', async () => {
    scoped.data = Array.from({ length: 40 }, (_, i) => tx(i + 1, `2026-10-${String((i % 28) + 1).padStart(2, '0')}`));
    const { unmount } = renderPage();
    expect(await screen.findByText('Showing 1 to 40 of 40 entries')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Rows per page' })).toHaveTextContent('50');
    unmount();

    scoped.data = scoped.data.slice(0, 25);
    renderPage();
    expect(await screen.findByText('25 transactions and 0 budget changes in the last 13 months')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Rows per page' })).not.toBeInTheDocument();
  });

  // The chart is by budget period: what is filed under each (the server's actual, pre-signed, so an
  // income and an expense on the item net), never a sum by transaction date.
  it('charts what is filed under each budget period that began in the range, up to today’s', async () => {
    const [year, month] = todayLocal().split('-').map(Number) as [number, number];
    const firstOf = (offset: number) => {
      const at = new Date(year, month - 1 + offset, 1);
      return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-01`;
    };
    const period = (n: number, offset: number, actual: string) => ({
      period_uuid: `p-${n}`,
      period_name: `Period ${n}`,
      month: 'Month',
      month_number: 1,
      year,
      start_date: firstOf(offset),
      end_date: firstOf(offset + 1),
      status: 'active',
      budget: '0.00',
      actual,
      transfers: '0.00',
      remaining: '0.00',
    });
    // Made-up figures. Fourteen months back is before the 13-month range, next month after today;
    // this month's paycheck and deductions net to 3,749.25 (their sizes would add to 6,250.75).
    history.data = {
      budget_item_uuid: 'bi-9',
      periods: [period(1, -14, '-50.00'), period(2, -2, '-120.00'), period(3, 0, '3749.25'), period(4, 1, '-10.00')],
      current: null,
    };
    // A transaction dated in this month but filed elsewhere changes nothing: the bars are the periods'.
    scoped.data = [tx(1, firstOf(0), { amount: -999 })];
    try {
      renderPage();
      await screen.findByText('1 transaction and 0 budget changes in the last 13 months');
      // By budget period is the view the page opens with.
      expect(screen.getByRole('radio', { name: 'By budget period' })).toBeChecked();
      const bars = screen.getAllByTestId('bar').map((el) => [el.dataset.name, Number(el.dataset.total)]);
      expect(bars).toEqual([
        ['Period 2', 120],
        ['Period 3', 3749.25],
      ]);
      expect(screen.getByText('$3,869.25 in total across 2 budget periods; the most, $3,749.25, in Period 3.')).toBeInTheDocument();
    } finally {
      history.data = undefined;
    }
  });

  /** The line's points in the "By transaction date" view: each month's label and total. */
  const datePoints = async () => {
    await userEvent.click(screen.getByRole('radio', { name: 'By transaction date' }));
    const chart = await screen.findByRole('img', { name: /^Transactions by date, last 13 months/ });
    expect(chart).toBeInTheDocument();
    return screen.getAllByTestId('balance').map((el) => [el.dataset.x, Number(el.dataset.y)]);
  };
  const monthLabel = (day: string) => formatCalendarDate(day, 'en-US', { month: 'short', year: 'numeric' });

  it('charts the transactions by their dates in the other view: every month of the range, the net of an income and an expense, not their sum', async () => {
    const day = `${todayLocal().slice(0, 8)}01`;
    scoped.data = [
      // Made-up figures: a gross paycheck and its deductions, netting to 3,749.25.
      tx(1, day, { amount: 5000, type: 'income', merchant_name: 'Acme Payroll' }),
      tx(2, day, { amount: -1250.75, merchant_name: 'Acme Payroll' }),
    ];
    renderPage();
    await screen.findByText('2 transactions and 0 budget changes in the last 13 months');
    const points = await datePoints();
    // The range's whole months, this one the last: 13, each one there, empty or not (14 on a
    // month's first day, when the range starts on one too).
    expect(points).toHaveLength(todayLocal().endsWith('-01') ? 14 : 13);
    expect(points[points.length - 1]).toEqual([monthLabel(day), 3749.25]);
    expect(points.slice(0, -1).every(([, total]) => total === 0)).toBe(true);
    expect(merchantShares()).toEqual(['Acme Payroll$3,749.25 · 100.0%']);
  });

  it('adds each month of the date view in whole cents', async () => {
    const day = `${todayLocal().slice(0, 8)}01`;
    scoped.data = [
      tx(1, day, { amount: -0.1 }),
      tx(2, day, { amount: -0.2 }),
      tx(3, day, { amount: 0.3, type: 'income' }),
      tx(4, day, { amount: -5.1 }),
    ];
    renderPage();
    await screen.findByText('4 transactions and 0 budget changes in the last 13 months');
    const points = await datePoints();
    expect(points[points.length - 1]).toEqual([monthLabel(day), 5.1]);
  });

  // The merchants were float sums, so purchases of 0.10 and 0.20 refunded as 0.30 left
  // 5.6e-17 behind, a merchant drawn and listed at $0.00.
  it('adds each merchant in whole cents, so a refunded merchant leaves nothing', async () => {
    scoped.data = [
      tx(1, '2026-11-02', { amount: -0.1, merchant_name: 'Corner shop' }),
      tx(2, '2026-11-02', { amount: -0.2, merchant_name: 'Corner shop' }),
      tx(3, '2026-11-02', { amount: 0.3, type: 'income', merchant_name: 'Corner shop' }),
      tx(4, '2026-11-02', { amount: -5.1, merchant_name: 'Bakery' }),
    ];
    renderPage();
    await screen.findByText('4 transactions and 0 budget changes in the last 13 months');
    expect(merchantShares()).toEqual(['Bakery$5.10 · 100.0%']);
  });
});

// The item's budget events (the event log) and its spending are one list.
describe('ViewBudgetItemPage activity stream', () => {
  const recorded = new Date().toISOString();
  const event = (id: number, extra: Record<string, unknown>) => ({
    eventId: id,
    timestamp: recorded,
    budgetItemName: 'Groceries',
    periodName: 'Unknown',
    eventType: 'budget_update',
    transactionType: 'add',
    amount: 150,
    description: null,
    userName: 'Pat Example',
    ...extra,
  });

  const withEvents = async (check: () => void | Promise<void>) => {
    scoped.data = [tx(1, '2026-10-01')];
    log.events = [event(1, {}), event(2, { eventType: 'transfer', transactionType: 'move_out', amount: 40, description: 'To the vet fund' })];
    try {
      renderPage();
      await screen.findByText('1 transaction and 2 budget changes in the last 13 months');
      await check();
    } finally {
      log.events = [];
    }
  };
  const rowOf = (text: string) => screen.getByText(text).closest('tr') as HTMLElement;

  it('shows each budget event as what it did, signed by which way the money went', async () => {
    await withEvents(() => {
      // An event without a description is named for what it did (the phone's line under it, and its badge, say so too).
      const budgeted = screen.getAllByText('Budgeted')[0]?.closest('tr') as HTMLElement;
      expect(budgeted).toHaveTextContent('+$150.00');
      expect(rowOf('To the vet fund')).toHaveTextContent('Moved out');
      expect(rowOf('To the vet fund')).toHaveTextContent('($40.00)');
      expect(rowOf('purchase 1')).toHaveTextContent('($1.00)');
    });
  });

  it('narrows to the transactions, or to the budget changes', async () => {
    await withEvents(async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Budget changes' }));
      expect(screen.queryByText('purchase 1')).not.toBeInTheDocument();
      expect(screen.getByText('To the vet fund')).toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Transactions' }));
      expect(screen.getByText('purchase 1')).toBeInTheDocument();
      expect(screen.queryByText('To the vet fund')).not.toBeInTheDocument();
    });
  });

  it('gives a transaction its quick actions, as the transaction table does', async () => {
    await withEvents(async () => {
      await userEvent.click(within(rowOf('purchase 1')).getByRole('button', { name: /^Quick actions for purchase 1/ }));
      expect(await screen.findByRole('dialog', { name: /transaction actions/i })).toBeInTheDocument();
    });
  });
});

describe('ViewBudgetItemPage automation note', () => {
  it('says how many active rules file transactions here, and leads to them', async () => {
    scoped.data = [];
    log.rules = [
      { uuid: 'r1', is_active: true, merchant_name: 'Corner shop' },
      { uuid: 'r2', is_active: true, merchant_name: 'Bakery' },
      { uuid: 'r3', is_active: false, merchant_name: 'Closed shop' },
    ];
    try {
      renderPage();
      const note = (await screen.findByText('Automation')).closest('[role="note"]') as HTMLElement;
      expect(note).toHaveTextContent('2 matching rules file Corner shop and Bakery here automatically.');
      expect(within(note).getByRole('link', { name: 'Manage rules' })).toHaveAttribute('href', '/budget-items/bi-9/rules');
    } finally {
      log.rules = [];
    }
  });

  it('offers to add a rule when there is none', async () => {
    scoped.data = [];
    renderPage();
    const note = (await screen.findByText('Automation')).closest('[role="note"]') as HTMLElement;
    expect(within(note).getByRole('link', { name: 'Add a rule' })).toHaveAttribute('href', '/budget-items/bi-9/rules');
  });
});

// An expense's actual is pre-signed (negative when it spent), and the target card
// showed what was spent only for a positive one, so never for an expense that had spent.
describe('ViewBudgetItemPage target progress', () => {
  const figures = (actual: string) => ({
    budget_item_uuid: 'bi-9',
    periods: [],
    current: { period_uuid: 'p-1', budget: '100.00', actual, transfers: '0.00', remaining: '80.00' },
  });
  const envelope = { ...item, type: 'Envelope', rollover: true, rollover_target_amount: 500 };

  const withEnvelope = async (actual: string, check: (card: HTMLElement) => void | Promise<void>) => {
    scoped.data = [];
    items[0] = envelope;
    history.data = figures(actual);
    try {
      renderPage();
      await check(await screen.findByRole('region', { name: 'Toward the target' }));
    } finally {
      items[0] = item;
      history.data = undefined;
    }
  };

  it('shows what the envelope holds against its target, from the period’s figures', async () => {
    await withEnvelope('-20.00', (card) => {
      expect(within(card).getByText('Saved so far').closest('.kv-row')).toHaveTextContent(/^Saved so far\$80\.00$/);
      expect(within(card).getByText('To go').closest('.kv-row')).toHaveTextContent(/^To go\$420\.00$/);
      // The band: the balance, and its share of the target.
      expect(screen.getByText('Envelope balance').parentElement).toHaveTextContent('$80.00');
      expect(screen.getByText('Progress').parentElement).toHaveTextContent('16.0%');
    });
  });

  it('shows what an expense spent this period', async () => {
    await withEnvelope('-20.00', (card) => {
      expect(within(card).getByText('Spent this month').closest('.kv-row')).toHaveTextContent(/^Spent this month\(\$20\.00\)$/);
    });
  });

  it('shows no spent line for a period of net refunds', async () => {
    await withEnvelope('15.00', (card) => {
      expect(within(card).queryByText('Spent this month')).not.toBeInTheDocument();
    });
  });

  // 0.70 a month for three months is the 2.10 the target asks for. As floats it is
  // 2.0999999999999996, which read as short of the target: "Behind pace".
  it('works the pace out in whole cents: a budget that reaches the target exactly is on pace, not behind', async () => {
    const now = new Date();
    const due = new Date(now.getFullYear(), now.getMonth() + 3, 15);
    const dueDay = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-15`;
    scoped.data = [];
    items[0] = { ...envelope, rollover_target_amount: 2.1, default_budget_amount: 0.7, recurring_next_payment_date: dueDay, recurring_payment_frequency: 12 };
    history.data = { budget_item_uuid: 'bi-9', periods: [], current: { period_uuid: 'p-1', budget: '0.70', actual: '0.00', transfers: '0.00', remaining: '0.00' } };
    try {
      renderPage();
      const card = await screen.findByRole('region', { name: 'Toward the target' });
      expect(within(card).getByText(/^Expected by /).closest('.kv-row')).toHaveTextContent(/\$2\.10$/);
      expect(screen.getByText('Just on pace')).toBeInTheDocument();
      expect(screen.queryByText('Behind pace')).not.toBeInTheDocument();
    } finally {
      items[0] = item;
      history.data = undefined;
    }
  });
});

// A frequency below 1 (one stored before the API refused it) is no schedule. The
// page showed a stray 0 for 0 (`0 && …`), and "Every -5 month(s)".
describe('ViewBudgetItemPage payment information', () => {
  const frequencyRow = async () => (await screen.findByText('Payment frequency')).closest('.kv-row') as HTMLElement;

  it.each([0, -5])('says a bill whose frequency is %i has none set', async (months) => {
    items[0] = { ...item, isbill: true, recurring_payment_frequency: months };
    try {
      renderPage();
      expect(await frequencyRow()).toHaveTextContent(
        /^Payment frequencyThe Bills page doesn’t list it\. Edit the bill to choose one\.None set$/,
      );
      expect(screen.queryByText(/Every -?\d+ month/)).not.toBeInTheDocument();
    } finally {
      items[0] = item;
    }
  });

  it('shows the months between payments of a bill that has them', async () => {
    items[0] = { ...item, isbill: true, recurring_payment_frequency: 3 };
    try {
      renderPage();
      expect(await frequencyRow()).toHaveTextContent(/^Payment frequencyEvery 3 months$/);
    } finally {
      items[0] = item;
    }
  });
});

describe('ViewBudgetItemPage documents', () => {
  const itemUuid = uuidFor(9, 9);
  const doc = (n: number, extra: Record<string, unknown>) => ({
    uuid: uuidFor(6, n), name: `receipt-${n}.pdf`, original_filename: `receipt-${n}.pdf`, safe_filename: `r${n}.pdf`, file_extension: 'pdf', file_size: '2048',
    mime_type: 'application/pdf', date_uploaded: '2026-06-01T10:00:00.000Z', bill_date: null, notes: null, attachment_type: null, created_at: '2026-06-01T10:00:00.000Z',
    day: '2026-06-01', on_record: true, transactions: [], ...extra,
  });
  const show = (attachments: unknown[]) => {
    Object.assign(item, { uuid: itemUuid });
    const api = mockApi({
      ...quietRoutes,
      'GET /budget-items/:uuid/attachments': { attachments, upload_folder: UPLOADS_TO_TOP },
      'POST /budget-items/:uuid/attachments': { status: 201, body: { attachments: [] } },
    });
    render(page(itemUuid));
    return api;
  };
  const card = async () => within((await screen.findByRole('heading', { level: 3, name: 'Documents' })).closest('.rt-Card') as HTMLElement);
  afterEach(() => {
    Object.assign(item, { uuid: 'bi-9' });
    client.clear();
    vi.unstubAllGlobals();
  });

  it('lists the item’s documents and its transactions’, which are changed on the transaction', async () => {
    const transaction = { uuid: uuidFor(7, 1), transaction_date: '2026-05-05', name: 'Example Streaming' };
    show([doc(1, {}), doc(2, { day: '2026-05-05', on_record: false, transactions: [transaction] })]);
    const documents = await card();
    const [own, theirs] = await documents.findAllByRole('listitem');
    expect(within(own!).getByRole('button', { name: 'Remove receipt-1.pdf from this record' })).toBeInTheDocument();
    expect(within(own!).queryByRole('link')).toBeNull();
    expect(theirs).toHaveTextContent('May 5, 2026');
    expect(within(theirs!).getByRole('link', { name: 'Example Streaming, May 5, 2026' }).getAttribute('href')).toContain(`/transactions/${transaction.uuid}?returnTo=`);
    expect(within(theirs!).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['View receipt-2.pdf']);
  });

  it('uploads a file dropped on the card onto the item', async () => {
    const api = show([]);
    await (await card()).findByText('No files yet');
    const target = screen.getByRole('heading', { level: 3, name: 'Documents' }).closest('[data-drop-target]') as HTMLElement;
    fireEvent.drop(target, { dataTransfer: { types: ['Files'], files: [new File(['%PDF-1.4'], 'june.pdf', { type: 'application/pdf' })] } });
    await waitFor(() => expect(api.calls('POST /budget-items/:uuid/attachments')).toHaveLength(1));
    const sent = api.calls('POST /budget-items/:uuid/attachments')[0]!;
    expect(sent.params.uuid).toBe(itemUuid);
    expect((sent.body as FormData).getAll('attachments').map((f) => (f as File).name)).toEqual(['june.pdf']);
  });

  it('shows ten files until asked for them all', async () => {
    show(Array.from({ length: 12 }, (_, i) => doc(i + 1, {})));
    const documents = await card();
    expect(await documents.findAllByRole('listitem')).toHaveLength(10);
    await userEvent.click(documents.getByRole('button', { name: 'Show all 12' }));
    expect(documents.getAllByRole('listitem')).toHaveLength(12);
  });
});
