import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { budgetItem, matchingRule, savedMatchingRule, uuidFor } from '../../test/fixtures';
import BudgetItemRulesPage from '../BudgetItemRulesPage';

/**
 * A budget item's Rules page: its own rules of the ledger's list, a rule added for it in the
 * dialog, and the test panel, which says which rule would win across the whole ledger.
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
afterEach(() => vi.unstubAllGlobals());

const GROCERIES = uuidFor(3, 5);
const POST = 'POST /budgets/item-matching-rules';

const own = matchingRule({ id: 1, matching_text: 'GREENS', budget_item_uuid: GROCERIES, priority: 100 });
const other = matchingRule({ id: 2, matching_text: 'MARKET', budget_item_id: 6, budget_item_name: 'Dining', budget_item_uuid: uuidFor(3, 6), priority: 10 });
const routes = () => ({
  'GET /budgets/item-matching-rules': [own, other],
  'GET /budgets/items': [budgetItem({ id: 5, name: 'Groceries' }), budgetItem({ id: 6, name: 'Dining' })],
  'GET /merchants': [],
  [POST]: (req: ApiRequest) => ({ status: 201, body: savedMatchingRule({ ...own, id: 3, uuid: uuidFor(9, 3) }, req.body as object) }),
});

const renderPage = (uuid = GROCERIES) =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/budget-items/:budgetItemUuid/rules" element={<BudgetItemRulesPage />} />
      </Routes>
    </Theme>,
    { route: `/budget-items/${uuid}/rules` },
  );

describe('BudgetItemRulesPage', () => {
  it("lists the item's rules only, under its name", async () => {
    mockApi(routes());
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Rules for Groceries' })).toBeInTheDocument();
    expect(screen.getAllByText('GREENS').length).toBeGreaterThan(0);
    expect(screen.queryByText('MARKET')).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Budget item' })).not.toBeInTheDocument();
  });

  it('adds a rule for the item in a dialog, without leaving the page', async () => {
    const api = mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add rule' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add rule' });
    await user.type(within(dialog).getByLabelText(/matching text/i), 'FARM STAND');
    await user.click(within(dialog).getByRole('button', { name: 'Create rule' }));
    await waitFor(() => expect(api.calls(POST)).toHaveLength(1));
    expect(api.calls(POST)[0].body).toMatchObject({ budget_item_id: 5, method: 'contains', matching_text: 'FARM STAND', is_active: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { level: 1, name: 'Rules for Groceries' })).toBeInTheDocument();
  });

  it("tests a sample against every rule of the ledger, and says when another item's rule wins", async () => {
    mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    const sample = await screen.findByRole('textbox', { name: 'Sample description' });

    await user.type(sample, 'pos debit greens co');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    const result = await screen.findByRole('status');
    expect(result).toHaveTextContent('Description contains “GREENS”');
    expect(result).toHaveTextContent('Files underGroceries');

    await user.clear(sample);
    await user.type(sample, 'GREENS MARKET');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Files underDining'));
    expect(screen.getByRole('status')).toHaveTextContent('Its rule matches, but runs later');

    await user.clear(sample);
    await user.type(sample, 'SOMETHING ELSE');
    await user.click(screen.getByRole('button', { name: 'Test' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('No rule matches'));
  });

  it('asks for a description before testing', async () => {
    mockApi(routes());
    renderPage();
    const user = userEvent.setup();
    const sample = await screen.findByRole('textbox', { name: 'Sample description' });
    await user.click(screen.getByRole('button', { name: 'Test' }));
    expect(sample).toHaveAccessibleDescription(/Enter a description to test/);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it("says so when the address names no budget item of the ledger's", async () => {
    mockApi(routes());
    renderPage(uuidFor(3, 99));
    expect(await screen.findByRole('heading', { level: 1, name: 'Budget item not found' })).toBeInTheDocument();
  });
});
