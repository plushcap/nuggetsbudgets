import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { accountsResponse, budgetItem, budgetPeriod, budgetPeriodItem, envelopeBalanceFrom, uuidFor } from '../../test/fixtures';
import BudgetPage from '../BudgetPage';

/** Choosing several budget items on the Budget page, to delete them together on the delete page. */

vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});
vi.mock('../../utils/focusOnMount', () => ({ focusOnMount: () => {} }));

const october = budgetPeriod(2026, 10);

let ledgerItems: ReturnType<typeof budgetItem>[] = [];

const renderPage = () => {
  ledgerItems = [
    budgetItem({ id: 2, name: 'Rent' }),
    budgetItem({ id: 3, name: 'Groceries' }),
    budgetItem({ id: 9, name: 'Old gym', status: 'archived' }),
  ];
  mockApi({
    'GET /budgets/periods': [october],
    'GET /budgets/items': () => ledgerItems,
    'GET /settings/general': [],
    'GET /accounts': accountsResponse([]),
    'GET /budgets/periods/:uuid/envelope-balance': envelopeBalanceFrom(accountsResponse([])),
    'GET /budgets/periods/:uuid/items': {
      success: true,
      data: [
        budgetPeriodItem(october, { id: 2, budget_item_name: 'Rent', calculated_budget: '1500.00' }),
        budgetPeriodItem(october, { id: 3, budget_item_name: 'Groceries', calculated_budget: '600.00' }),
      ],
    },
  });
  return renderWithProviders(<Theme><BudgetPage /></Theme>, { route: '/budgets?period=2026-10' });
};

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('BudgetPage: select to delete', () => {
  it('has no checkboxes until asked, then opens the delete page for the items ticked, archived ones included', async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findAllByRole('link', { name: 'Groceries' })).not.toHaveLength(0);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Select to delete' }));
    expect(screen.getByText(/Tick the items to delete together/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review the delete' })).toBeDisabled();

    // jsdom shows both the phone's list and the wide one: each row has its checkbox in both.
    await user.click(screen.getAllByRole('checkbox', { name: 'Select Groceries' })[0] as HTMLElement);
    for (const box of screen.getAllByRole('checkbox', { name: 'Select Groceries' })) expect(box).toBeChecked();
    await user.click(screen.getAllByRole('checkbox', { name: 'Select Rent' })[1] as HTMLElement);

    await user.click(screen.getByRole('button', { name: 'Archived (1)' }));
    await user.click(within(screen.getByRole('region', { name: 'Archived budget items' })).getByRole('checkbox', { name: 'Select Old gym' }));

    expect(screen.getByText('3 items selected.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review the delete (3)' })).toHaveAttribute(
      'href',
      `/budget-items/delete?items=${uuidFor(3, 3)},${uuidFor(3, 2)},${uuidFor(3, 9)}`,
    );

    // Unticking takes one out; Cancel ends it, and the checkboxes go.
    await user.click(screen.getAllByRole('checkbox', { name: 'Select Rent' })[0] as HTMLElement);
    expect(screen.getByRole('link', { name: 'Review the delete (2)' })).toHaveAttribute('href', `/budget-items/delete?items=${uuidFor(3, 3)},${uuidFor(3, 9)}`);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Select to delete' })).toBeInTheDocument();
  });

  it('drops an item deleted meanwhile from the selection', async () => {
    const user = userEvent.setup();
    const { client } = renderPage();
    await user.click(await screen.findByRole('button', { name: 'Select to delete' }));
    await user.click(screen.getAllByRole('checkbox', { name: 'Select Groceries' })[0] as HTMLElement);
    await user.click(screen.getAllByRole('checkbox', { name: 'Select Rent' })[0] as HTMLElement);
    expect(screen.getByText('2 items selected.')).toBeInTheDocument();

    // Groceries is deleted (its row's own Delete, or another member): the ledger's items no longer have it.
    ledgerItems = ledgerItems.filter((item) => item.name !== 'Groceries');
    await client.invalidateQueries();
    expect(await screen.findByText('1 item selected.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review the delete (1)' })).toHaveAttribute('href', `/budget-items/delete?items=${uuidFor(3, 2)}`);
  });
});
