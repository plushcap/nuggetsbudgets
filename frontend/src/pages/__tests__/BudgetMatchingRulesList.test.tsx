import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { budgetItem, matchingRule, uuidFor } from '../../test/fixtures';
import BudgetMatchingRulesPage from '../BudgetMatchingRulesPage';

/**
 * Settings > Budget matching: every item's rules in one table, filtered by words, budget item
 * and status; the add and edit form in a dialog over it, which the old `…/add` and
 * `…/:uuid/edit` addresses still open.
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

const DINING = uuidFor(3, 6);
const groceries = matchingRule({ id: 1, matching_text: 'GREENS', budget_item_uuid: uuidFor(3, 5) });
const dining = matchingRule({ id: 2, matching_text: 'BISTRO', budget_item_id: 6, budget_item_name: 'Dining', budget_item_uuid: DINING, amount_max: '150.00' });
const paused = matchingRule({ id: 3, matching_text: 'CAFE', budget_item_id: 6, budget_item_name: 'Dining', budget_item_uuid: DINING, is_active: false });
// The page's conflict check: none here (BudgetMatchingRulesChecks.test.tsx tries them).
const noConflicts = {
  window: { start_date: '2025-11-16', end_date: '2026-11-15', days: 365 },
  transactions: 0,
  limit: 2000,
  truncated: false,
  unchecked: 0,
  unchecked_rule_uuids: [],
  conflicts: [],
  conflicts_limited: false,
};
const routes = () => ({
  'GET /budgets/item-matching-rules': [groceries, dining, paused],
  'GET /budgets/items': [budgetItem({ id: 5, name: 'Groceries' }), budgetItem({ id: 6, name: 'Dining' })],
  'GET /merchants': [],
  'GET /budgets/item-matching-rules/conflicts': noConflicts,
});

const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
const renderAt = (route = '/settings/budget-matching') =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/settings/budget-matching/*" element={<BudgetMatchingRulesPage />} />
      </Routes>
      <Where />
    </Theme>,
    { route },
  );
const shown = (text: string) => screen.queryAllByText(text).length > 0;

describe('the budget matching list', () => {
  it("lists every item's rules, each linked to its budget item's rules, with its amount range", async () => {
    mockApi(routes());
    renderAt();
    expect(await screen.findByRole('heading', { level: 1, name: 'Budget matching' })).toBeInTheDocument();
    const row = (await screen.findAllByRole('row')).find((r) => within(r).queryAllByText('BISTRO').length > 0)!;
    // The Budget item column's link, and the one a narrow card shows under the rule in its place
    // (no stylesheet here hides either; beside the selection's checkboxes it folds from 576px).
    const itemLinks = within(row).getAllByRole('link', { name: 'Dining' });
    expect(itemLinks).toHaveLength(2);
    itemLinks.forEach((link) => expect(link).toHaveAttribute('href', `/budget-items/${DINING}/rules`));
    expect(itemLinks.map((link) => Boolean(link.closest('.\\@xl\\:hidden'))).sort()).toEqual([false, true]);
    expect(itemLinks.map((link) => Boolean(link.closest('td.\\@max-xl\\:hidden'))).sort()).toEqual([false, true]);
    expect(row).toHaveTextContent('Up to $150.00');
    expect(screen.getByText('3 rules')).toBeInTheDocument();
  });

  it('filters by words, by status and by budget item', async () => {
    mockApi(routes());
    renderAt();
    const user = userEvent.setup();
    const search = await screen.findByRole('searchbox', { name: 'Search rules' });
    await waitFor(() => expect(shown('GREENS')).toBe(true));

    await user.type(search, 'bist');
    expect(shown('BISTRO')).toBe(true);
    expect(shown('GREENS')).toBe(false);
    expect(screen.getByText('Showing 1 of 3 rules')).toBeInTheDocument();
    await user.clear(search);

    await user.click(screen.getByRole('combobox', { name: 'Status' }));
    await user.click(await screen.findByRole('option', { name: 'Paused' }));
    expect(shown('CAFE')).toBe(true);
    expect(shown('BISTRO')).toBe(false);
    await user.click(screen.getByRole('combobox', { name: 'Status' }));
    await user.click(await screen.findByRole('option', { name: 'All' }));

    await user.click(screen.getByRole('combobox', { name: 'Budget item' }));
    await user.click(await screen.findByRole('option', { name: 'Groceries' }));
    expect(shown('GREENS')).toBe(true);
    expect(shown('BISTRO')).toBe(false);

    await user.type(search, 'nothing like it');
    expect(await screen.findByText('No rules match')).toBeInTheDocument();
  });

  it('opens the add dialog over the list without changing the address, and closes it again', async () => {
    mockApi(routes());
    renderAt();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add rule' }));
    expect(await screen.findByRole('dialog', { name: 'Add rule' })).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/settings/budget-matching');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('opens a rule from its row to edit it', async () => {
    mockApi(routes());
    renderAt();
    const user = userEvent.setup();
    const row = (await screen.findAllByRole('row')).find((r) => within(r).queryAllByText('BISTRO').length > 0)!;
    await user.click(within(row).getByRole('button', { name: 'Edit rule' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit rule' });
    expect(within(dialog).getByLabelText(/matching text/i)).toHaveValue('BISTRO');
    expect(within(dialog).getByRole('textbox', { name: 'Maximum amount' })).toHaveValue('150.00');
  });

  it('opens the dialog from an add or an edit address, and goes back to the list when it closes', async () => {
    mockApi(routes());
    renderAt(`/settings/budget-matching/${dining.uuid}/edit`);
    const user = userEvent.setup();
    const dialog = await screen.findByRole('dialog', { name: 'Edit rule' });
    expect(within(dialog).getByLabelText(/matching text/i)).toHaveValue('BISTRO');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/settings\/budget-matching$/);
    expect(screen.getByRole('heading', { level: 1, name: 'Budget matching' })).toBeInTheDocument();
  });

  it("shows the list and says so when an edit address names a rule the ledger doesn't have", async () => {
    mockApi(routes());
    renderAt(`/settings/budget-matching/${uuidFor(9, 404)}/edit`);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Rule not found'));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/settings\/budget-matching$/));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
