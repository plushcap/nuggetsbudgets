import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Link, useLocation } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { accountsResponse, account, budgetPeriod, generalSetting, transaction, transactionsPage, user as userFixture } from '../../test/fixtures';
import TasksPage from '../TasksPage';

/**
 * Tasks against the API: the transactions that need review, opened on the person's own and
 * the unassigned ones; each view asks the API for its people; the view is in the address and
 * kept for the session; an empty list celebrates.
 */

// jsdom lacks the pointer-capture APIs Radix Select calls.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
});

// Member 7 is signed in.
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 7 } }) }));

const checking = account({ id: 1, name: 'Everyday checking', calculated_balance: '1234.56' });
const rows = [
  transaction({ id: 1, description: 'Corner Store', amount: '-12.34', account_id: 1, account_name: 'Everyday checking', assigned_to: 7 }),
  transaction({ id: 2, description: 'Bike shop', amount: '-80.00', account_id: 1, account_name: 'Everyday checking' }),
];

let api: ReturnType<typeof mockApi>;
/** What the list answers; the count of open tasks (a one-row page) is always 9. */
let listed = rows;

const routes = () => ({
  'GET /budgets/periods': [],
  'GET /budgets/items': [],
  'GET /tags': [],
  'GET /tenants/current/users': [userFixture({ id: 7, first_name: 'Ada' }), userFixture({ id: 8, first_name: 'Ben' })],
  'GET /accounts': accountsResponse([checking]),
  'GET /settings/general': [generalSetting()],
  'GET /conversations/linked': { linked: [] },
  'GET /transactions/paginated': ({ query }: ApiRequest) =>
    query.get('limit') === '1'
      ? transactionsPage(rows.slice(0, 1), { page: 1, limit: 1, total: 9 })
      : transactionsPage(listed, { page: Number(query.get('page')), limit: Number(query.get('limit')), total: listed.length }),
});

const Where = () => {
  const { search } = useLocation();
  return <output data-testid="where">{search}</output>;
};
const renderAt = (route: string) => renderWithProviders(<Theme><TasksPage /><Where /></Theme>, { route });

/** The query of the newest request for the list itself (not the count of open tasks). */
const lastListQuery = () => {
  const calls = api.calls('GET /transactions/paginated').filter((call) => call.query.get('limit') !== '1');
  return Object.fromEntries(calls[calls.length - 1].query);
};
const urlParams = () => Object.fromEntries(new URLSearchParams(screen.getByTestId('where').textContent ?? ''));
const view = (name: string) => within(screen.getByRole('group', { name: 'Tasks' })).getByRole('button', { name });

beforeEach(() => {
  sessionStorage.clear();
  listed = rows;
  api = mockApi(routes());
});
afterEach(() => vi.unstubAllGlobals());

describe('TasksPage', () => {
  it("opens on the person's own tasks and the unassigned ones, all needing review", async () => {
    renderAt('/tasks');
    expect((await screen.findAllByText('Corner Store')).length).toBeGreaterThan(0);
    expect(lastListQuery()).toEqual({ page: '1', limit: '50', tasks: 'true', assigned_to_or_unassigned: '7' });
    expect(view('Mine and unassigned')).toHaveAttribute('aria-pressed', 'true');
    // The start is the address without a view.
    expect(urlParams()).toEqual({});
    expect(api.unhandled).toEqual([]);
  });

  // The Transactions page's "no budget item" filter has no control here, so an address can't set it.
  it('does not filter by uncategorized, which its bar has no control for', async () => {
    renderAt('/tasks?uncategorized=true');
    expect((await screen.findAllByText('Corner Store')).length).toBeGreaterThan(0);
    expect(lastListQuery()).toEqual({ page: '1', limit: '50', tasks: 'true', assigned_to_or_unassigned: '7' });
    await waitFor(() => expect(urlParams()).toEqual({}));
  });

  // Home's warning links here: everyone's tasks of a closed month.
  it('lists only the tasks of a closed month when the address asks, says so, and goes back to all of them', async () => {
    renderAt('/tasks?assignee=all&closedPeriod=true');
    expect((await screen.findAllByText('Corner Store')).length).toBeGreaterThan(0);
    expect(lastListQuery()).toEqual({ page: '1', limit: '50', tasks: 'true', closed_period: 'true' });
    expect(screen.getByText('Tasks in a closed month')).toBeInTheDocument();
    expect(screen.getByText(/A closed period takes no transaction/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Show all tasks' }));
    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', tasks: 'true' }));
    expect(screen.queryByText('Tasks in a closed month')).toBeNull();
    expect(urlParams()).toEqual({ assignee: 'all' });
  });

  // Close-out's "3 transactions to review" links here: what keeps the month open, everyone's.
  it("lists what keeps a month from closing when its close-out links here, says so, and goes back to all of them", async () => {
    const uuid = '019a3b2c-1d2e-7f00-8a00-000000000001';
    renderAt(`/tasks?assignee=all&closeOutPeriod=${uuid}&period=2031-10`);
    expect((await screen.findAllByText('Corner Store')).length).toBeGreaterThan(0);
    expect(lastListQuery()).toEqual({ page: '1', limit: '50', tasks: 'true', close_out_period: uuid });
    expect(screen.getByText('Tasks to review before this month can close')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Show all tasks' }));
    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', tasks: 'true' }));
    expect(screen.queryByText(/before this month can close/)).toBeNull();
    expect(urlParams()).not.toHaveProperty('closeOutPeriod');
  });

  // The header's stepper sets the address's period: the close-out's month gives way to it.
  it("follows the header or the period filter to another month, rather than keep the close-out's beside it", async () => {
    const october = budgetPeriod(2031, 10, { name: 'October 2031' });
    const november = budgetPeriod(2031, 11, { name: 'November 2031' });
    const link = `/tasks?assignee=all&closeOutPeriod=${october.uuid}&period=2031-10`;
    const title = 'Tasks to review before October 2031 can close';
    const filed = { page: '1', limit: '50', tasks: 'true', budget_period_id: String(november.id) };
    api = mockApi({ ...routes(), 'GET /budgets/periods': [october, november] });
    const { unmount } = renderWithProviders(
      <Theme><TasksPage /><Link to={link.replace('2031-10', '2031-11')}>step</Link></Theme>,
      { route: link },
    );
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(lastListQuery()).toEqual({ page: '1', limit: '50', tasks: 'true', close_out_period: october.uuid });
    await userEvent.click(screen.getByRole('link', { name: 'step' }));
    await waitFor(() => expect(lastListQuery()).toEqual(filed));
    expect(screen.queryByText(title)).toBeNull();
    unmount();

    renderAt(link);
    expect(await screen.findByText(title)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'Period' }));
    await userEvent.click(await screen.findByRole('option', { name: 'November 2031' }));
    await waitFor(() => expect(lastListQuery()).toEqual(filed));
    expect(screen.queryByText(title)).toBeNull();
  });

  it('counts every open task in its eyebrow, whoever has it', async () => {
    renderAt('/tasks');
    expect(await screen.findByText('Overview · 9 open')).toBeInTheDocument();
    const counts = api.calls('GET /transactions/paginated').filter((call) => call.query.get('limit') === '1');
    expect(Object.fromEntries(counts[0].query)).toEqual({ page: '1', limit: '1', tasks: 'true' });
  });

  it.each([
    ['Assigned to me', { assigned_to: '7' }, { assignee: 'mine' }],
    ['Unassigned', { assigned_to_or_unassigned: '0' }, { assignee: 'unassigned' }],
    ['Everyone', {}, { assignee: 'all' }],
  ])('the %s view asks for its people, from page 1, and is in the address', async (name, params, url) => {
    const user = userEvent.setup();
    renderAt('/tasks?page=2');
    await screen.findAllByText('Corner Store');

    await user.click(view(name));

    await waitFor(() => expect(lastListQuery()).toEqual({ page: '1', limit: '50', tasks: 'true', ...params }));
    await waitFor(() => expect(urlParams()).toEqual(url));
    expect(view(name)).toHaveAttribute('aria-pressed', 'true');
  });

  it.each([
    ['showMyTasks=true&includeUnassigned=false', { assigned_to: '7' }],
    ['showMyTasks=false&includeUnassigned=true', {}],
    ['showMyTasks=true&includeUnassigned=true', { assigned_to_or_unassigned: '7' }],
    ['showMyTasks=false&includeUnassigned=false', { exclude_unassigned: 'true' }],
  ])("an older link's switches (%s) open the same tasks", async (query, params) => {
    renderAt(`/tasks?${query}`);
    await waitFor(() => expect(api.calls('GET /transactions/paginated').length).toBeGreaterThan(1));
    expect(lastListQuery()).toEqual({ page: '1', limit: '50', tasks: 'true', ...params });
  });

  it('keeps the view chosen for the session, and the address wins over it', async () => {
    const user = userEvent.setup();
    const first = renderAt('/tasks');
    await screen.findAllByText('Corner Store');
    await user.click(view('Everyone'));
    await waitFor(() => expect(urlParams()).toEqual({ assignee: 'all' }));
    first.unmount();

    const second = renderAt('/tasks');
    await screen.findAllByText('Corner Store');
    expect(view('Everyone')).toHaveAttribute('aria-pressed', 'true');
    expect(lastListQuery().assigned_to_or_unassigned).toBeUndefined();
    second.unmount();

    renderAt('/tasks?assignee=mine');
    await screen.findAllByText('Corner Store');
    expect(view('Assigned to me')).toHaveAttribute('aria-pressed', 'true');
    expect(lastListQuery().assigned_to).toBe('7');
  });

  it('filters by one member under More filters, which is none of the views', async () => {
    const user = userEvent.setup();
    renderAt('/tasks');
    await screen.findAllByText('Corner Store');

    await user.click(screen.getByRole('button', { name: /more filters/i }));
    // Every task needs review: the page's own filter isn't offered.
    expect(screen.queryByRole('combobox', { name: 'Review status' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Assigned to' }));
    await user.click(await screen.findByRole('option', { name: 'Ben Example' }));

    await waitFor(() => expect(lastListQuery()).toMatchObject({ tasks: 'true', assigned_to: '8' }));
    await waitFor(() => expect(urlParams()).toEqual({ assignee: 'user:8' }));
    for (const button of within(screen.getByRole('group', { name: 'Tasks' })).getAllByRole('button')) {
      expect(button).toHaveAttribute('aria-pressed', 'false');
    }
  });

  it('a search goes into the request beside the view', async () => {
    const user = userEvent.setup();
    renderAt('/tasks');
    await screen.findAllByText('Corner Store');
    await user.type(screen.getByRole('searchbox', { name: 'Search transactions' }), 'bike');
    await waitFor(() => expect(lastListQuery()).toMatchObject({ search: 'bike', assigned_to_or_unassigned: '7', tasks: 'true' }));
    await waitFor(() => expect(urlParams()).toEqual({ search: 'bike' }));
  });

  it('celebrates an empty view, and points at the tasks waiting under Everyone', async () => {
    const user = userEvent.setup();
    listed = [];
    renderAt('/tasks');
    expect(await screen.findByText('Nothing to review')).toBeInTheDocument();
    expect(screen.getByText(/9 tasks are waiting under Everyone/)).toBeInTheDocument();
    // The filters stay in reach.
    expect(view('Mine and unassigned')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show everyone’s' }));
    await waitFor(() => expect(urlParams()).toEqual({ assignee: 'all' }));
  });

  it('says a search found nothing, rather than celebrate', async () => {
    listed = [];
    renderAt('/tasks?search=nothing');
    expect(await screen.findByText('No tasks match these filters')).toBeInTheDocument();
    expect(screen.queryByText('Nothing to review')).not.toBeInTheDocument();
  });
});
