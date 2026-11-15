import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { budgetItem, matchingRule, savedMatchingRule, type MatchingRuleWire } from '../../test/fixtures';
import BudgetMatchingRulesPage from '../BudgetMatchingRulesPage';

/**
 * The rules lists answered active rules only, so a rule created or saved inactive
 * vanished, and the page's paused count was always 0. The lists answer every rule now; the
 * page says which is which in words, and pauses or resumes a rule from its menu.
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
const rule = (n: number, over: Partial<MatchingRuleWire>) => matchingRule({ id: n, ...over });
// A rule's text is in its row twice: in its own column, and folded under the method for a narrow card.
const rowWith = (rows: HTMLElement[], text: string) => rows.find((r) => within(r).queryAllByText(text).length > 0)!;

const PUT = 'PUT /budgets/item-matching-rules/:uuid';

describe('the rules list with a paused rule', () => {
  const active = rule(1, {});
  const inactive = rule(2, { is_active: false, matching_text: 'REFUND', amount_min: '0.00' });
  const routes = () => ({
    'GET /budgets/item-matching-rules': [active, inactive],
    'GET /budgets/items': [budgetItem({ id: 5, name: 'Groceries' })],
    'GET /merchants': [],
    [PUT]: (req: ApiRequest) => savedMatchingRule(inactive, req.body as object),
  });

  it('counts and marks it in words, and resumes it with the whole rule', async () => {
    const api = mockApi(routes());
    renderWithProviders(<Theme><BudgetMatchingRulesPage /></Theme>, { route: '/' });
    const user = userEvent.setup();
    const row = rowWith(await screen.findAllByRole('row'), 'REFUND');
    expect(within(row).getByText('Paused')).toBeInTheDocument();
    const activeRow = rowWith(screen.getAllByRole('row'), 'TEXT1');
    expect(within(activeRow).getByText('Active')).toBeInTheDocument();
    expect(screen.getByText(/active · /)).toHaveTextContent('1 active · 1 paused');

    await user.click(within(row).getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Resume rule' }));
    await waitFor(() => expect(api.calls(PUT)).toHaveLength(1));
    expect(api.calls(PUT)[0].params.uuid).toBe(inactive.uuid);
    expect(api.calls(PUT)[0].body).toEqual({
      budget_item_id: 5, method: 'contains', matching_text: 'REFUND', merchant_id: null,
      amount_min: 0, amount_max: null, priority: 100, is_active: true, notes: null,
    });
  });

  it('offers to pause an active rule', async () => {
    mockApi(routes());
    renderWithProviders(<Theme><BudgetMatchingRulesPage /></Theme>, { route: '/' });
    const user = userEvent.setup();
    const row = rowWith(await screen.findAllByRole('row'), 'TEXT1');
    await user.click(within(row).getByRole('button', { name: 'More actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Pause rule' })).toBeInTheDocument();
  });

  it('opens a paused rule to edit it, and keeps it paused when saved', async () => {
    const api = mockApi(routes());
    renderWithProviders(<Theme><BudgetMatchingRulesPage /></Theme>, { route: `/${inactive.uuid}/edit` });
    const user = userEvent.setup();
    expect(await screen.findByDisplayValue('REFUND')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /active/i })).not.toBeChecked();
    await user.click(screen.getAllByRole('button', { name: /save changes/i })[0]);
    await waitFor(() => expect(api.calls(PUT)).toHaveLength(1));
    expect(api.calls(PUT)[0].body).toMatchObject({ is_active: false, amount_min: 0 });
  });
});
