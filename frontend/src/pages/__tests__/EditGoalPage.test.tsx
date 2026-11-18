import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { UNREADABLE_AMOUNT_MESSAGE } from '../../components/forms/optionalAmount';
import { formatMoney } from '@nuggets/shared';
import EditGoalPage from '../EditGoalPage';

const updateGoal = vi.fn().mockResolvedValue({});
const goal = {
  uuid: 'goal-1',
  name: 'Vacation',
  description: 'trip',
  target_amount: 5000,
  target_date: '2027-01-01T00:00:00.000Z',
  estimated_monthly_contribution: 200,
  status: 'active',
  image_path: null,
  associated_accounts: [],
  associated_budget_items: [],
  current_progress: 1000,
};

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  const noop = () => ({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false });
  return {
    ...actual,
    useGoalQuery: () => ({ data: { goal }, isLoading: false }),
    useAccountsQuery: () => ({ data: [] }),
    useBudgetItemsQuery: () => ({ data: [] }),
    useUpdateGoalMutation: () => ({ mutateAsync: updateGoal, isPending: false }),
    useUploadGoalImageMutation: noop,
    useDeleteGoalImageMutation: noop,
    useAssociateAccountWithGoalMutation: noop,
    useRemoveAccountFromGoalMutation: noop,
    useAssociateBudgetItemWithGoalMutation: noop,
    useRemoveBudgetItemFromGoalMutation: noop,
  };
});

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate, useParams: () => ({ uuid: 'goal-1' }) };
});
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const renderPage = () => renderWithProviders(<Theme><EditGoalPage /></Theme>);
const ledgerAmount = (amount: number) => formatMoney(amount);

describe('EditGoalPage (react-hook-form)', () => {
  beforeEach(() => { updateGoal.mockClear(); navigate.mockClear(); });

  it('seeds the form from the loaded goal and saves edits', async () => {
    renderPage();
    const nameInput = await screen.findByDisplayValue('Vacation');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'Big Vacation');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(updateGoal).toHaveBeenCalledTimes(1));
    const arg = updateGoal.mock.calls[0][0];
    expect(arg.uuid).toBe('goal-1');
    expect(arg.data.name).toBe('Big Vacation');
    expect(arg.data.target_amount).toBe(5000);
    expect(navigate).toHaveBeenCalledWith('/goals');
  });

  it.each([['an impossible date', '13/45/2026'], ['a year before 1000', '12/31/0099']])(
    'never saves the date it held when %s is typed over it and Save is clicked',
    async (_which, typed) => {
      renderPage();
      await screen.findByDisplayValue('Vacation');
      const date = screen.getByRole('textbox', { name: /^by/i });
      expect(date).toHaveValue('Jan 1, 2027');
      await userEvent.clear(date);
      await userEvent.type(date, typed);
      await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
      expect(date).toHaveAttribute('aria-invalid', 'true');
      expect(date).toHaveValue(typed);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(updateGoal).not.toHaveBeenCalled();
    },
  );

  it('refuses a monthly contribution it can\'t read, beside the field, and sends nothing', async () => {
    renderPage();
    await screen.findByDisplayValue('Vacation');
    const box = screen.getByLabelText(/^monthly contribution/i);
    await userEvent.clear(box);
    await userEvent.type(box, '2oo');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    expect(await screen.findByText(UNREADABLE_AMOUNT_MESSAGE)).toBeInTheDocument();
    await waitFor(() => expect(box).toHaveFocus());
    expect(updateGoal).not.toHaveBeenCalled();

    await userEvent.clear(box);
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(updateGoal).toHaveBeenCalledTimes(1));
  });
});

// What reaches the target by its date, from what the goal has saved: offered beside the
// monthly contribution when the one entered falls short, and taken only when asked.
describe('EditGoalPage suggested monthly contribution', () => {
  it('offers what the goal needs each month and puts it in the box when asked', async () => {
    renderPage();
    await screen.findByDisplayValue('Vacation');
    const box = screen.getByLabelText(/^monthly contribution/i);
    expect(box).toHaveValue('200.00');
    // $4,000 is left to save: $200 a month doesn't get there by the target date.
    expect(screen.getByText(/a month gets there by Jan 1, 2027/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Use it' }));
    expect(box).not.toHaveValue('200.00');
    // With the suggestion in the box there is nothing left to suggest.
    expect(screen.queryByRole('button', { name: 'Use it' })).not.toBeInTheDocument();
  });
});

// The suggestion follows the form: a new target (or date) is a new monthly amount, before saving.
describe('EditGoalPage suggested monthly contribution as the target changes', () => {
  const suggested = () => screen.getByText(/a month gets there by/).textContent ?? '';

  it('works the monthly amount out again when the target changes, and takes it when asked', async () => {
    renderPage();
    await screen.findByDisplayValue('Vacation');
    const before = suggested();
    const target = screen.getByRole('textbox', { name: /^target/i });
    await userEvent.clear(target);
    await userEvent.type(target, '9000');
    await userEvent.tab();
    // $8,000 left where $4,000 was: twice as much each month, over the same months.
    await waitFor(() => expect(suggested()).not.toBe(before));
    await userEvent.click(screen.getByRole('button', { name: 'Use it' }));
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(updateGoal).toHaveBeenCalledTimes(1));
    const sent = updateGoal.mock.calls[0][0].data;
    expect(sent.target_amount).toBe(9000);
    expect(suggested()).toContain(ledgerAmount(sent.estimated_monthly_contribution));
    // In whole cents, and no more than a cent a month over an even split of what is left.
    expect(Number.isInteger(Math.round(sent.estimated_monthly_contribution * 100))).toBe(true);
    expect(sent.estimated_monthly_contribution).toBeGreaterThan(200);
    updateGoal.mockClear();
  });

  it('suggests nothing once the target is no more than what is saved', async () => {
    renderPage();
    await screen.findByDisplayValue('Vacation');
    const target = screen.getByRole('textbox', { name: /^target/i });
    await userEvent.clear(target);
    await userEvent.type(target, '1000');
    await userEvent.tab();
    await waitFor(() => expect(screen.queryByText(/a month gets there by/)).not.toBeInTheDocument());
    expect(screen.getByText('Optional: what you plan to put toward it each month.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use it' })).not.toBeInTheDocument();
  });
});
