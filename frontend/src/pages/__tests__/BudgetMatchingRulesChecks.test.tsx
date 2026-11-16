import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { budgetRuleConflictsResponseSchema, type BudgetRuleConflict, type BudgetRuleConflicts } from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi } from '../../test/apiServer';
import { budgetItem, matchingRule, uuidFor } from '../../test/fixtures';
import BudgetMatchingRulesPage from '../BudgetMatchingRulesPage';
import { bulkResultMessage } from '../../components/budget/BudgetRuleBulkBar';

/**
 * Settings > Budget matching, the checks across the rules: the conflicts the server finds (a
 * summary with a filter, a warning on each rule in one) and pausing or resuming the rules
 * selected on a page in one request.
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

const DINING = uuidFor(3, 6);
const greens = matchingRule({ id: 1, matching_text: 'GREENS', priority: 10 });
const bistro = matchingRule({ id: 2, matching_text: 'BISTRO', budget_item_id: 6, budget_item_name: 'Dining', budget_item_uuid: DINING });
const cafe = matchingRule({ id: 3, matching_text: 'CAFE', budget_item_id: 6, budget_item_name: 'Dining', budget_item_uuid: DINING, is_active: false });
const lone = matchingRule({ id: 4, matching_text: 'LONE' });

const answer = (conflicts: BudgetRuleConflict[], extra: Partial<BudgetRuleConflicts> = {}): BudgetRuleConflicts =>
  budgetRuleConflictsResponseSchema.parse({
    window: { start_date: '2025-11-16', end_date: '2026-11-15', days: 365 },
    transactions: 120,
    limit: 2000,
    truncated: false,
    unchecked: 0,
    unchecked_rule_uuids: [],
    conflicts,
    conflicts_limited: false,
    ...extra,
  });
const pair: BudgetRuleConflict = {
  winner_uuid: greens.uuid,
  loser_uuid: bistro.uuid,
  reason: 'priority',
  same_condition: false,
  transaction_count: 3,
  example: { uuid: uuidFor(7, 1), transaction_date: '2026-11-02', description: 'GREENS BISTRO', amount: -18.5 },
};
const sameCondition: BudgetRuleConflict = {
  winner_uuid: bistro.uuid,
  loser_uuid: cafe.uuid,
  reason: 'older',
  same_condition: true,
  transaction_count: 0,
  example: null,
};

const routes = (conflicts: unknown, rules = [greens, bistro, cafe, lone]) => ({
  'GET /budgets/item-matching-rules': rules,
  'GET /budgets/items': [budgetItem({ id: 5, name: 'Groceries' }), budgetItem({ id: 6, name: 'Dining' })],
  'GET /merchants': [],
  'GET /budgets/item-matching-rules/conflicts': conflicts,
});

const renderPage = () =>
  renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/settings/budget-matching/*" element={<BudgetMatchingRulesPage />} />
      </Routes>
    </Theme>,
    { route: '/settings/budget-matching' },
  );
const rowOf = async (text: string) => (await screen.findAllByRole('row')).find((r) => within(r).queryAllByText(text).length > 0)!;
const shown = (text: string) => screen.queryAllByText(text).length > 0;

describe('the budget matching conflicts', () => {
  it('sums them up, marks each rule in one, and filters to those rules', async () => {
    const api = mockApi(routes(answer([pair, sameCondition])));
    renderPage();
    const user = userEvent.setup();
    const notice = (await screen.findByText('2 pairs of rules for different budget items match the same transactions')).closest('[role="note"]') as HTMLElement;
    expect(notice).toHaveTextContent('120 transactions since');
    expect(notice).toHaveTextContent('Rules for the same budget item, paused rules and rules of archived items don’t count.');

    const loser = await rowOf('BISTRO');
    expect(loser).toHaveTextContent('Loses to Description contains “GREENS” (Groceries) on 3 transactions: that rule’s priority comes first.');
    expect(within(loser).getByText(/^Loses to/)).toHaveAttribute('title', expect.stringContaining('GREENS BISTRO'));
    // BISTRO also wins over CAFE, by their shared condition.
    expect(loser).toHaveTextContent('Takes what Description contains “CAFE” (Dining) also matches, same condition.');
    expect(await rowOf('GREENS')).toHaveTextContent('Takes what Description contains “BISTRO” (Dining) also matches on 3 transactions.');
    expect(await rowOf('CAFE')).toHaveTextContent('Loses to Description contains “BISTRO” (Dining), same condition: same priority, and that rule is older.');
    expect(within(await rowOf('LONE')).queryByText(/Loses to|Takes what/)).toBeNull();

    await user.click(within(notice).getByRole('button', { name: 'Show only these 3 rules' }));
    expect(shown('LONE')).toBe(false);
    expect(shown('GREENS')).toBe(true);
    expect(screen.getByText('Showing 3 of 4 rules')).toBeInTheDocument();
    await user.click(within(notice).getByRole('button', { name: 'Show all rules' }));
    expect(shown('LONE')).toBe(true);
    expect(api.calls('GET /budgets/item-matching-rules/conflicts')).toHaveLength(1);
    expect(api.unhandled).toEqual([]);
  });

  it('shows nothing when there are none, and says which transactions it couldn’t check', async () => {
    mockApi(routes(answer([])));
    const { unmount } = renderPage();
    await rowOf('GREENS');
    await waitFor(() => expect(screen.queryByRole('note')).toBeNull());
    unmount();

    mockApi(routes(answer([], { unchecked: 2, unchecked_rule_uuids: [greens.uuid] })));
    renderPage();
    expect(await screen.findByText('No overlaps found')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('2 transactions couldn’t be fully checked: a regex rule took too long on them.');
  });

  it('lists the rules as saved when the check fails', async () => {
    mockApi(routes(apiError(500, 'Internal server error', 'INTERNAL_ERROR')));
    renderPage();
    expect(await screen.findByText('Overlaps couldn’t be checked')).toBeInTheDocument();
    expect(await rowOf('GREENS')).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('pausing and resuming several rules', () => {
  it('pauses the rules selected in one request, says how many, and clears the selection', async () => {
    const api = mockApi({
      ...routes(answer([])),
      'PUT /budgets/item-matching-rules/bulk/active': { changed: 1, unchanged: 1 },
    });
    renderPage();
    const user = userEvent.setup();
    await user.click(within(await rowOf('GREENS')).getByRole('checkbox', { name: 'Select rule: GREENS' }));
    await user.click(within(await rowOf('CAFE')).getByRole('checkbox', { name: 'Select rule: CAFE' }));
    const bar = screen.getByRole('group', { name: 'Selected rules' });
    expect(bar).toHaveTextContent('2 selected');
    const rulesBefore = api.calls('GET /budgets/item-matching-rules').length;

    await user.click(within(bar).getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('1 rule paused (1 was already paused)'));
    const puts = api.calls('PUT /budgets/item-matching-rules/bulk/active');
    expect(puts).toHaveLength(1);
    expect(puts[0].body).toEqual({ rule_uuids: [greens.uuid, cafe.uuid], is_active: false });
    expect(screen.queryByRole('group', { name: 'Selected rules' })).toBeNull();
    // One invalidation: the rules (and their conflicts) are read again.
    await waitFor(() => expect(api.calls('GET /budgets/item-matching-rules').length).toBe(rulesBefore + 1));
    expect(api.calls('GET /budgets/item-matching-rules/conflicts')).toHaveLength(2);
  });

  it('folds the Priority and Budget item columns in a card too narrow for them beside the checkboxes', async () => {
    // Beside the settings menu and the test panel the card is about 500px wide on a 1440px
    // window: with the checkbox column the six columns overflowed it and hid the row's menu.
    mockApi(routes(answer([])));
    renderPage();
    const row = await rowOf('GREENS');
    for (const name of ['Priority', 'Budget item']) {
      expect(screen.getByRole('columnheader', { name })).toHaveClass('@max-xl:hidden');
    }
    expect(within(row).getByText('Priority 10')).toHaveClass('@xl:hidden');
  });

  it('offers Resume only when a paused rule is selected, and Pause only when an active one is', async () => {
    mockApi(routes(answer([])));
    renderPage();
    const user = userEvent.setup();
    await user.click(within(await rowOf('CAFE')).getByRole('checkbox', { name: 'Select rule: CAFE' }));
    const bar = screen.getByRole('group', { name: 'Selected rules' });
    expect(within(bar).getByRole('button', { name: 'Pause' })).toBeDisabled();
    expect(within(bar).getByRole('button', { name: 'Resume' })).toBeEnabled();
    await user.click(within(await rowOf('LONE')).getByRole('checkbox', { name: 'Select rule: LONE' }));
    expect(within(bar).getByRole('button', { name: 'Pause' })).toBeEnabled();
    await user.click(within(bar).getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('group', { name: 'Selected rules' })).toBeNull();
  });

  it('selects the rows of the page shown, and starts over on another page', async () => {
    const many = Array.from({ length: 30 }, (_, i) => matchingRule({ id: 100 + i, matching_text: `RULE${100 + i}` }));
    const api = mockApi({
      ...routes(answer([]), many),
      'PUT /budgets/item-matching-rules/bulk/active': { changed: 25, unchanged: 0 },
    });
    renderPage();
    const user = userEvent.setup();
    await rowOf('RULE100');
    await user.click(screen.getByRole('checkbox', { name: 'Select all rules on this page' }));
    expect(screen.getByRole('group', { name: 'Selected rules' })).toHaveTextContent('25 selected');

    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.queryByRole('group', { name: 'Selected rules' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Select all rules on this page' })).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Previous page' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all rules on this page' }));
    await user.click(within(screen.getByRole('group', { name: 'Selected rules' })).getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('25 rules paused'));
    expect(api.calls('PUT /budgets/item-matching-rules/bulk/active')[0].body).toEqual({
      rule_uuids: many.slice(0, 25).map((rule) => rule.uuid),
      is_active: false,
    });
  });

  it('says why when the server refuses, and keeps the selection', async () => {
    mockApi({
      ...routes(answer([])),
      'PUT /budgets/item-matching-rules/bulk/active': {
        status: 400,
        body: { error: 'Too many regular expression rules', code: 'TOO_MANY_REGEX_RULES', message: 'Remove or turn off one.', requestId: 'req-400' },
      },
    });
    renderPage();
    const user = userEvent.setup();
    await user.click(within(await rowOf('CAFE')).getByRole('checkbox', { name: 'Select rule: CAFE' }));
    await user.click(within(screen.getByRole('group', { name: 'Selected rules' })).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Remove or turn off one.'));
    expect(screen.getByRole('group', { name: 'Selected rules' })).toHaveTextContent('1 selected');
  });

  it('words its toast for what changed', () => {
    expect(bulkResultMessage(true, 1, 0)).toBe('1 rule resumed');
    expect(bulkResultMessage(true, 2, 3)).toBe('2 rules resumed (3 were already active)');
    expect(bulkResultMessage(false, 0, 1)).toBe('The rule was already paused');
    expect(bulkResultMessage(false, 0, 4)).toBe('All 4 rules were already paused');
  });
});
