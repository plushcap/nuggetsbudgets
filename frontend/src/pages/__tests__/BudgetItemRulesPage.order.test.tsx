import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest } from '../../test/apiServer';
import { budgetItem, matchingRule, uuidFor } from '../../test/fixtures';
import BudgetItemRulesPage from '../BudgetItemRulesPage';

/**
 * A budget item's Rules page: its rules put in another order (dragging a row, or Move up /
 * Move down in its menu), shown at once and put back when the server refuses; and the test
 * panel's count of the past transactions the rules would match.
 */

Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});
vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

const ITEM = uuidFor(3, 5);
const ORDER = 'PUT /budgets/items/:uuid/matching-rule-order';
const COUNTS = 'GET /budgets/item-matching-rules/match-counts';

// Listed by the server active first: the page shows them in the order an import tries them.
const first = matchingRule({ id: 1, matching_text: 'ALPHA', budget_item_uuid: ITEM, priority: 10 });
const second = matchingRule({ id: 2, matching_text: 'BRAVO', budget_item_uuid: ITEM, priority: 20, is_active: false });
const third = matchingRule({ id: 3, matching_text: 'CHARLIE', budget_item_uuid: ITEM, priority: 30 });
const elsewhere = matchingRule({ id: 4, matching_text: 'DELTA', budget_item_id: 6, budget_item_name: 'Dining', budget_item_uuid: uuidFor(3, 6), priority: 15 });

const counts = {
  window: { start_date: '2026-08-18', end_date: '2026-11-15', days: 90 },
  transactions: 40,
  limit: 5000,
  truncated: false,
  matched: 20,
  item_matched: 17,
  incomplete: true,
  rules: [
    { uuid: first.uuid, matches: 14, wins: 14, skipped: null },
    { uuid: elsewhere.uuid, matches: 3, wins: 3, skipped: null },
    { uuid: second.uuid, matches: 2, wins: null, skipped: null },
    { uuid: third.uuid, matches: null, wins: null, skipped: 'too_slow' },
  ],
};

/** The server: the ledger's rules, which a reorder gives the item's priorities 10, 20, 30 in its order. */
let stored = [first, third, elsewhere, second];
beforeEach(() => {
  stored = [first, third, elsewhere, second];
});
const reorderStored = (req: ApiRequest) => {
  const uuids = (req.body as { rule_uuids: string[] }).rule_uuids;
  stored = stored.map((rule) => (uuids.includes(rule.uuid) ? { ...rule, priority: [10, 20, 30][uuids.indexOf(rule.uuid)] ?? null } : rule));
  return stored.filter((rule) => uuids.includes(rule.uuid));
};

const routes = (overrides: Record<string, unknown> = {}) => ({
  'GET /budgets/item-matching-rules': () => stored,
  'GET /budgets/items': [budgetItem({ id: 5, name: 'Groceries' }), budgetItem({ id: 6, name: 'Dining' })],
  'GET /merchants': [],
  [ORDER]: reorderStored,
  [COUNTS]: counts,
  ...overrides,
});

const renderPage = () =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/budget-items/:budgetItemUuid/rules" element={<BudgetItemRulesPage />} />
      </Routes>
    </Theme>,
    { route: `/budget-items/${ITEM}/rules` },
  );

/** The rules' texts in the table's order. */
const tableOrder = () =>
  within(screen.getByRole('region', { name: 'Rules' }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => ['ALPHA', 'BRAVO', 'CHARLIE'].find((text) => row.textContent?.includes(text)));
const rowOf = (text: string) => {
  const row = within(screen.getByRole('region', { name: 'Rules' }))
    .getAllByRole('row')
    .find((r) => r.textContent?.includes(text));
  if (!row) throw new Error(`no row for ${text}`);
  return row;
};
const openMenu = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
  await user.click(within(rowOf(text)).getByRole('button', { name: 'More actions' }));
  return screen.findByRole('menu');
};

describe('BudgetItemRulesPage: order', () => {
  it('lists the rules in the order an import tries them, paused ones in their place', async () => {
    mockApi(routes());
    renderPage();
    await screen.findByRole('heading', { level: 1, name: 'Rules for Groceries' });
    expect(tableOrder()).toEqual(['ALPHA', 'BRAVO', 'CHARLIE']);
    expect(screen.getByText(/Rules are tried from the top/)).toBeInTheDocument();
  });

  it('moves a rule down from its menu: one request with the whole order, shown at once', async () => {
    let answer: (() => void) | undefined;
    const api = mockApi(
      routes({
        [ORDER]: (req: ApiRequest) =>
          new Promise((resolve) => {
            answer = () => resolve(reorderStored(req));
          }),
      }),
    );
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Rules for Groceries' });
    const menu = await openMenu(user, 'ALPHA');
    expect(within(menu).getByRole('menuitem', { name: 'Move up' })).toHaveAttribute('data-disabled');
    await user.click(within(menu).getByRole('menuitem', { name: 'Move down' }));
    await waitFor(() => expect(api.calls(ORDER)).toHaveLength(1));
    expect(api.calls(ORDER)[0].params.uuid).toBe(ITEM);
    expect(api.calls(ORDER)[0].body).toEqual({ rule_uuids: [second.uuid, first.uuid, third.uuid] });
    // Before the server answers.
    expect(tableOrder()).toEqual(['BRAVO', 'ALPHA', 'CHARLIE']);
    answer?.();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    // The server's answer, read again, keeps it.
    await waitFor(() => expect(api.calls('GET /budgets/item-matching-rules').length).toBeGreaterThan(1));
    expect(tableOrder()).toEqual(['BRAVO', 'ALPHA', 'CHARLIE']);
    expect(within(rowOf('BRAVO')).getAllByText('10').length).toBeGreaterThan(0);
  });

  it('puts the order back, and says why, when the server refuses it', async () => {
    const api = mockApi(routes({ [ORDER]: apiError(409, 'The rules changed', 'RULE_ORDER_STALE') }));
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Rules for Groceries' });
    const menu = await openMenu(user, 'CHARLIE');
    expect(within(menu).getByRole('menuitem', { name: 'Move down' })).toHaveAttribute('data-disabled');
    await user.click(within(menu).getByRole('menuitem', { name: 'Move up' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('The rules changed since this page loaded')));
    expect(api.calls(ORDER)[0].body).toEqual({ rule_uuids: [first.uuid, third.uuid, second.uuid] });
    await waitFor(() => expect(tableOrder()).toEqual(['ALPHA', 'BRAVO', 'CHARLIE']));
  });

  it('moves a dragged rule into the place of the row it is dropped on', async () => {
    const api = mockApi(routes());
    renderPage();
    await screen.findByRole('heading', { level: 1, name: 'Rules for Groceries' });
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(rowOf('CHARLIE'), { dataTransfer });
    fireEvent.dragOver(rowOf('ALPHA'), { dataTransfer });
    fireEvent.drop(rowOf('ALPHA'), { dataTransfer });
    await waitFor(() => expect(api.calls(ORDER)).toHaveLength(1));
    expect(api.calls(ORDER)[0].body).toEqual({ rule_uuids: [third.uuid, first.uuid, second.uuid] });
    await waitFor(() => expect(tableOrder()).toEqual(['CHARLIE', 'ALPHA', 'BRAVO']));
  });

  it('does not reorder while a filter hides some rules', async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'Rules for Groceries' });
    await user.type(screen.getByRole('searchbox', { name: 'Search rules' }), 'a');
    expect(await screen.findByText(/Clear the search and status filter/)).toBeInTheDocument();
    expect(rowOf('ALPHA')).not.toHaveAttribute('draggable');
    const menu = await openMenu(user, 'ALPHA');
    expect(within(menu).getByRole('menuitem', { name: 'Move down' })).toHaveAttribute('data-disabled');
    expect(api.calls(ORDER)).toHaveLength(0);
  });
});

describe('BudgetItemRulesPage: past matches', () => {
  it('counts the past transactions once a sample is tested, for the winner and each of the item’s rules', async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await user.type(await screen.findByRole('textbox', { name: 'Sample description' }), 'alpha store');
    expect(api.calls(COUNTS)).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(api.calls(COUNTS)).toHaveLength(1));
    expect(api.calls(COUNTS)[0].query.get('budget_item_uuid')).toBe(ITEM);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Last 90 days14 transactions would match'));
    const card = screen.getByRole('region', { name: 'Last 90 days' });
    expect(card).toHaveTextContent('Filed under Groceries17 of 40 transactions');
    expect(card).toHaveTextContent('Filed by any rule20 transactions');
    expect(card).toHaveTextContent('Rule 1: Description contains “ALPHA”14 transactions would match');
    expect(card).toHaveTextContent('Rule 2 (paused): Description contains “BRAVO”2 transactions would match');
    expect(card).toHaveTextContent('Rule 3: Description contains “CHARLIE”Too slow to count');
    expect(card).toHaveTextContent('A regex rule too slow to count is left out');
  });

  it('says so when the count fails, and the test still answers', async () => {
    mockApi(routes({ [COUNTS]: apiError(500, 'Internal server error', 'INTERNAL_ERROR') }));
    renderPage();
    const user = userEvent.setup();
    await user.type(await screen.findByRole('textbox', { name: 'Sample description' }), 'alpha store');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText(/past transactions couldn’t be counted/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Description contains “ALPHA”');
  });
});
