import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes, useLocation } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest } from '../../test/apiServer';
import { accountsResponse, account, generalSetting, transaction, transactionsPage, user as userFixture } from '../../test/fixtures';
import TasksPage from '../TasksPage';

/**
 * Tasks with a keyboard: J and K move a current row (with the focus, across pages), R marks
 * it reviewed with the review circle's own request and lands on the next task, O and Enter
 * open it; nothing happens while typing, with an overlay open, or with a command key held.
 */

Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
});

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 7 } }) }));
vi.mock('react-hot-toast', () => {
  const toast = { success: vi.fn(), error: vi.fn() };
  return { default: toast, toast };
});

const checking = account({ id: 1, name: 'Everyday checking', calculated_balance: '1234.56' });
const NAMES = ['Corner Store', 'Bike shop', 'Bakery', 'Florist', 'Hardware', 'Pharmacy', 'Garage'];
const task = (id: number, more: Partial<Parameters<typeof transaction>[0]> = {}) =>
  transaction({ id, description: NAMES[id - 1] ?? `Task ${id}`, account_id: 1, account_name: 'Everyday checking', ...more });

/** What PUT /transactions/:uuid answers beyond a list row's fields: the whole transaction. */
const DETAIL = {
  tenant_id: 1, assigned_to: null, notes: null, external_transaction_id: null, external_link: null,
  institution_transaction_status: null, transfer_transaction_id: null, transfer_source_account_id: null,
  budget_matching_confidence: null, budget_matching_method: null, budget_matching_rule_id: null,
  budget_period_cleared_from: null, budget_period_cleared_start: null, synced_amount: null,
  synced_transactiondate: null, synced_category: null, synced_name: null, synced_location: null,
  synced_description: null, is_import: false, import_provider: null, import_transaction_id: null, import_payee: null,
  import_posted_date: null, import_transacted_at: null, import_amount: null, import_description: null, import_pending: false,
  import_imported_at: null,
};

/** The tasks the API has; a page of the list is three of them. */
let tasks: ReturnType<typeof task>[];
const PAGE = 3;
let api: ReturnType<typeof mockApi>;
/** What a review answers: saved unless a test says otherwise. */
let reviewAnswer: (() => unknown) | null;
/** Holds the list's answers back while set (a slow refresh). */
let listGate: Promise<void> | null;

const routes = () => ({
  'GET /budgets/periods': [],
  'GET /budgets/items': [],
  'GET /tags': [],
  'GET /tenants/current/users': [userFixture({ id: 7, first_name: 'Ada' })],
  'GET /accounts': accountsResponse([checking]),
  'GET /settings/general': [generalSetting()],
  'GET /annotations/threads': { threads: [] },
  'GET /transactions/paginated': async ({ query }: ApiRequest) => {
    if (listGate) await listGate;
    if (query.get('limit') === '1') return transactionsPage(tasks.slice(0, 1), { page: 1, limit: 1, total: tasks.length });
    const page = Number(query.get('page'));
    const found = tasks.filter((row) => !query.get('search') || row.description?.toLowerCase().includes(query.get('search') ?? ''));
    return transactionsPage(found.slice((page - 1) * PAGE, page * PAGE), { page, limit: PAGE, total: found.length });
  },
  'PUT /transactions/:uuid': ({ params, body }: ApiRequest) => {
    if (reviewAnswer) return reviewAnswer();
    const row = tasks.find((candidate) => candidate.uuid === params['uuid']);
    // Reviewed: it is no longer a task.
    if ((body as { review_status?: string }).review_status === 'reviewed') tasks = tasks.filter((candidate) => candidate !== row);
    return { ...DETAIL, ...row, ...(body as object) };
  },
});

const Where = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};
const renderAt = (route = '/tasks?assignee=all') => renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="*" element={<p>Another page</p>} />
      </Routes>
      <Where />
    </Theme>,
    { route },
  );
const where = () => screen.getByTestId('where').textContent ?? '';

/** The table's current row (the phone list under it marks the same transaction). */
const currentRow = () => document.querySelector<HTMLElement>('tr[data-current-row]');
/** A row's payee link (found in the markup: a dialog hides the page from the roles). */
const payeeLink = (row: Element) => row.querySelector('a[href]') as HTMLAnchorElement;
/** The payee the keyboard is on, or null. */
const current = () => {
  const row = currentRow();
  return row ? payeeLink(row).textContent : null;
};
/** The payees the table shows. */
const shown = () => Array.from(document.querySelectorAll('tbody tr')).map((row) => payeeLink(row).textContent);
/** The current row has the keyboard: the focus is on its link. */
const expectFocusOnCurrent = () => {
  const row = currentRow();
  expect(row).not.toBeNull();
  expect(document.activeElement).toBe(payeeLink(row as HTMLElement));
};
const reviews = () => api.calls('PUT /transactions/:uuid');
const lastPage = () => {
  const calls = api.calls('GET /transactions/paginated').filter((call) => call.query.get('limit') !== '1');
  return calls[calls.length - 1].query.get('page');
};
const ready = async () => {
  await waitFor(() => expect(shown().length).toBeGreaterThan(0));
};

beforeEach(() => {
  sessionStorage.clear();
  tasks = [1, 2, 3, 4, 5].map((id) => task(id));
  reviewAnswer = null;
  listGate = null;
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  api = mockApi(routes());
});
afterEach(() => vi.unstubAllGlobals());

describe('TasksPage keyboard', () => {
  it('says which keys there are', async () => {
    renderAt();
    await ready();
    const hint = screen.getByRole('note', { name: 'Keyboard shortcuts' });
    expect(hint).toHaveTextContent('J K next and previous task');
    expect(hint).toHaveTextContent('R mark reviewed');
    expect(hint).toHaveTextContent('O open');
  });

  it('has no current row until J or K is pressed, and R, O and Enter do nothing without one', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    expect(current()).toBeNull();
    await user.keyboard('ro{Enter}');
    expect(reviews()).toEqual([]);
    expect(where()).toBe('/tasks?assignee=all');
  });

  it('J moves down and K up, the row marked and focused; they stay at the ends of the page shown alone', async () => {
    const user = userEvent.setup();
    tasks = tasks.slice(0, 3);
    renderAt();
    await ready();

    await user.keyboard('j');
    expect(current()).toBe('Corner Store');
    expect(currentRow()).toHaveAttribute('aria-current', 'true');
    expectFocusOnCurrent();
    // One row is current, in the table and in the phone list under it.
    expect(document.querySelectorAll('[data-current-row]')).toHaveLength(2);

    await user.keyboard('j');
    expect(current()).toBe('Bike shop');
    expectFocusOnCurrent();
    await user.keyboard('k');
    expect(current()).toBe('Corner Store');
    // The first row of the first page: K stays.
    await user.keyboard('k');
    expect(current()).toBe('Corner Store');
    expectFocusOnCurrent();
    // The last row of the only page: J stays.
    await user.keyboard('jjj');
    expect(current()).toBe('Bakery');
    expectFocusOnCurrent();
    expect(lastPage()).toBe('1');
  });

  it('K with no current row takes the first row too', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('k');
    expect(current()).toBe('Corner Store');
  });

  it('J on the last row goes to the next page’s first row, K on the first to the previous page’s last', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('jjj');
    expect(current()).toBe('Bakery');

    await user.keyboard('j');
    await waitFor(() => expect(current()).toBe('Florist'));
    expect(shown()).toEqual(['Florist', 'Hardware']);
    expect(where()).toContain('page=2');
    expectFocusOnCurrent();

    // The last row of the last page: J stays.
    await user.keyboard('jj');
    expect(current()).toBe('Hardware');
    expect(lastPage()).toBe('2');

    await user.keyboard('kk');
    await waitFor(() => expect(current()).toBe('Bakery'));
    expect(shown()).toEqual(['Corner Store', 'Bike shop', 'Bakery']);
    expect(where()).not.toContain('page=');
    expectFocusOnCurrent();
  });

  it('R marks the current row reviewed with the review circle’s request, and the next task takes its place', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('jj');
    expect(current()).toBe('Bike shop');
    const reviewed = tasks[1].uuid;

    await user.keyboard('r');
    await waitFor(() => expect(reviews()).toHaveLength(1));
    expect(reviews()[0].params).toEqual({ uuid: reviewed });
    expect(reviews()[0].body).toEqual({ review_status: 'reviewed' });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Transaction marked as reviewed'));

    // The row left the list; the next task moved up into its place and has the keyboard.
    await waitFor(() => expect(shown()).toEqual(['Corner Store', 'Bakery', 'Florist']));
    expect(current()).toBe('Bakery');
    await waitFor(expectFocusOnCurrent);
  });

  it('after R on the last row of the last page, the new last row is current', async () => {
    const user = userEvent.setup();
    renderAt('/tasks?assignee=all&page=2');
    await waitFor(() => expect(shown()).toEqual(['Florist', 'Hardware']));
    await user.keyboard('jj');
    expect(current()).toBe('Hardware');

    await user.keyboard('r');
    await waitFor(() => expect(shown()).toEqual(['Florist']));
    expect(current()).toBe('Florist');
    await waitFor(expectFocusOnCurrent);

    // The page's only row: the list goes back a page, and its last row is current.
    await user.keyboard('r');
    await waitFor(() => expect(shown()).toEqual(['Corner Store', 'Bike shop', 'Bakery']));
    await waitFor(() => expect(current()).toBe('Bakery'));
    await waitFor(expectFocusOnCurrent);
    expect(reviews()).toHaveLength(2);
  });

  it('after R on the last task of all, the list itself has the keyboard', async () => {
    const user = userEvent.setup();
    tasks = tasks.slice(0, 1);
    renderAt();
    await ready();
    await user.keyboard('jr');
    expect(await screen.findByText('Nothing to review')).toBeInTheDocument();
    expect(current()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('Nothing to review').closest('[tabindex="-1"]')));
    expect(document.activeElement).not.toBe(document.body);
  });

  it('a refused review leaves the row current, and R works again', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('j');
    reviewAnswer = () => apiError(409, 'The transaction changed meanwhile', 'CONFLICT');
    await user.keyboard('r');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The transaction changed meanwhile'));
    expect(current()).toBe('Corner Store');
    expect(shown()).toHaveLength(3);

    reviewAnswer = null;
    await user.keyboard('r');
    await waitFor(() => expect(current()).toBe('Bike shop'));
    expect(reviews()).toHaveLength(2);
  });

  it('a second R while the reviewed row is still shown waits for the next task, never reviewing the same one again', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('j');
    const [first, second] = [tasks[0].uuid, tasks[1].uuid];
    // The list's refresh after the save is slow: the reviewed row stays shown for a while.
    let release: () => void = () => {};
    listGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await user.keyboard('r');
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(current()).toBe('Corner Store');
    await user.keyboard('r');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(reviews().map((call) => call.params['uuid'])).toEqual([first]);

    listGate = null;
    release();
    await waitFor(() => expect(current()).toBe('Bike shop'));
    await user.keyboard('r');
    await waitFor(() => expect(reviews()).toHaveLength(2));
    expect(reviews()[1].params).toEqual({ uuid: second });
  });

  it('takes the focus from a heading or the page’s main that only holds it (after a navigation or a click on a blank part)', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    const heading = screen.getByRole('heading', { level: 1 });
    heading.setAttribute('tabindex', '-1');
    heading.focus();
    await user.keyboard('jj');
    expect(current()).toBe('Bike shop');
    expectFocusOnCurrent();
  });

  it('a held R reviews one task, not a run of them', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('j');
    fireEvent.keyDown(document.activeElement as Element, { key: 'r', repeat: true });
    fireEvent.keyDown(document.activeElement as Element, { key: 'r', repeat: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(reviews()).toEqual([]);
  });

  it('R on a row a closed budget period locks changes nothing, and says why', async () => {
    const user = userEvent.setup();
    tasks = [task(1, { closed_period_name: 'September 2026' }), task(2)];
    renderAt();
    await ready();
    await user.keyboard('j');
    // Its review circle is off, for the same reason.
    expect(within(currentRow() as HTMLElement).getByRole('button', { name: /September 2026 is closed/ })).toBeDisabled();

    await user.keyboard('r');
    expect(toast.error).toHaveBeenCalledWith('September 2026 is closed: the amount, date, budget and review status stay as they are');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(reviews()).toEqual([]);
    expect(current()).toBe('Corner Store');
    // The next row is still a key away.
    await user.keyboard('j');
    expect(current()).toBe('Bike shop');
  });

  it('O opens the current row’s transaction, coming back to this list', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('jjo');
    expect(where()).toBe(`/transactions/${tasks[1].uuid}?returnTo=${encodeURIComponent('/tasks?assignee=all')}`);
  });

  it('Enter opens it too: on its link, and from the page when the focus is on nothing', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('j');
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    await user.keyboard('{Enter}');
    expect(where()).toContain(`/transactions/${tasks[0].uuid}`);
  });

  it('typing in the search box moves nothing and reviews nothing', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('j');
    expect(current()).toBe('Corner Store');
    const search = screen.getByRole('searchbox', { name: 'Search transactions' });
    await user.click(search);
    fireEvent.keyDown(search, { key: 'j' });
    fireEvent.keyDown(search, { key: 'r' });
    fireEvent.keyDown(search, { key: 'o' });
    expect(current()).toBe('Corner Store');
    expect(where()).toBe('/tasks?assignee=all');

    await user.type(search, 'bakery jr');
    await waitFor(() => expect(where()).toContain('search=bakery'));
    expect(search).toHaveValue('bakery jr');
    expect(reviews()).toEqual([]);
  });

  it.each([
    ['Ctrl', '{Control>}jr{/Control}'],
    ['Meta', '{Meta>}jr{/Meta}'],
    ['Alt', '{Alt>}jr{/Alt}'],
  ])('does nothing with %s held', async (_name, keys) => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('j');
    await user.keyboard(keys);
    expect(current()).toBe('Corner Store');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(reviews()).toEqual([]);
  });

  it('does nothing while the quick-actions dialog or a row’s menu is open', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('j');
    await user.click(within(currentRow() as HTMLElement).getByRole('button', { name: /^Quick actions for/ }));
    const dialog = await screen.findByRole('dialog');
    await user.keyboard('jro');
    fireEvent.keyDown(document.body, { key: 'r' });
    fireEvent.keyDown(dialog, { key: 'j' });
    expect(current()).toBe('Corner Store');
    expect(where()).toBe('/tasks?assignee=all');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.contextMenu(currentRow() as HTMLElement);
    const menu = await screen.findByRole('menu');
    fireEvent.keyDown(menu, { key: 'r' });
    fireEvent.keyDown(document.body, { key: 'j' });
    expect(current()).toBe('Corner Store');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(reviews()).toEqual([]);
  });

  it('another view chosen by hand starts over with no current row', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('jj');
    expect(current()).toBe('Bike shop');
    await user.click(within(screen.getByRole('group', { name: 'Tasks' })).getByRole('button', { name: 'Unassigned' }));
    await waitFor(() => expect(where()).toContain('assignee=unassigned'));
    expect(current()).toBeNull();
    await user.keyboard('j');
    expect(current()).toBe('Corner Store');
  });

  it('a row the focus goes into another way becomes the current row, so R acts on the row the keyboard is on', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('j');
    expect(current()).toBe('Corner Store');
    // Tab on to the third row's link.
    await user.tab();
    await user.tab();
    payeeLink(document.querySelectorAll('tbody tr')[2]).focus();
    await waitFor(() => expect(current()).toBe('Bakery'));
    expect(document.querySelectorAll('tr[data-current-row]')).toHaveLength(1);
    const bakery = tasks[2].uuid;
    await user.keyboard('r');
    await waitFor(() => expect(reviews()).toHaveLength(1));
    expect(reviews()[0].params).toEqual({ uuid: bakery });
  });

  it('a row reviewed with the mouse hands the mark to the next task without taking the focus', async () => {
    const user = userEvent.setup();
    renderAt();
    await ready();
    await user.keyboard('j');
    const circle = within(currentRow() as HTMLElement).getByRole('button', { name: /Mark reviewed/ });
    await user.click(circle);
    await waitFor(() => expect(shown()).toEqual(['Bike shop', 'Bakery', 'Florist']));
    expect(current()).toBe('Bike shop');
    expect(payeeLink(currentRow() as HTMLElement)).not.toHaveFocus();
  });
});
