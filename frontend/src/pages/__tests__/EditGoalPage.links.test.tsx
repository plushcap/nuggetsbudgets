import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import EditGoalPage from '../EditGoalPage';

/**
 * What the goal editor's side panel and image row write: linking and unlinking the accounts
 * and envelopes that count toward the goal, and removing its picture. Each names the goal and
 * the one row it was asked on.
 */

const writes = vi.hoisted(() => ({
  update: vi.fn(),
  upload: vi.fn(),
  deleteImage: vi.fn(),
  linkAccount: vi.fn(),
  unlinkAccount: vi.fn(),
  linkEnvelope: vi.fn(),
  unlinkEnvelope: vi.fn(),
}));

const goal = {
  uuid: 'goal-1',
  name: 'Vacation',
  description: 'trip',
  target_amount: 5000,
  target_date: '2027-01-01T00:00:00.000Z',
  estimated_monthly_contribution: 200,
  status: 'active',
  image_path: '/uploads/goals/goal-1.png',
  associated_accounts: [{ id: 1, uuid: 'account-1', name: 'Savings', calculated_balance: 900 }],
  associated_budget_items: [{ id: 11, uuid: 'envelope-11', name: 'Travel' }],
  total_from_budget_items: 100,
  current_progress: 1000,
};

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  const mutation = (mutateAsync: unknown) => () => ({ mutateAsync, isPending: false });
  return {
    ...actual,
    useGoalQuery: () => ({ data: { goal }, isLoading: false }),
    useAccountsQuery: () => ({
      data: [
        { id: 1, uuid: 'account-1', name: 'Savings', hide_account: false, close_account: false },
        { id: 2, uuid: 'account-2', name: 'Brokerage', hide_account: false, close_account: false },
        { id: 3, uuid: 'account-3', name: 'Old card', hide_account: false, close_account: true },
      ],
    }),
    useBudgetItemsQuery: () => ({
      data: [
        { id: 11, uuid: 'envelope-11', name: 'Travel', rollover: true },
        { id: 12, uuid: 'envelope-12', name: 'Gifts', rollover: true },
        { id: 13, uuid: 'item-13', name: 'Groceries', rollover: false },
      ],
    }),
    useUpdateGoalMutation: mutation(writes.update),
    useUploadGoalImageMutation: mutation(writes.upload),
    useDeleteGoalImageMutation: mutation(writes.deleteImage),
    useAssociateAccountWithGoalMutation: mutation(writes.linkAccount),
    useRemoveAccountFromGoalMutation: mutation(writes.unlinkAccount),
    useAssociateBudgetItemWithGoalMutation: mutation(writes.linkEnvelope),
    useRemoveBudgetItemFromGoalMutation: mutation(writes.unlinkEnvelope),
  };
});
vi.mock('../../components/BudgetItemNamespaceTags', () => ({ default: () => null }));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => vi.fn(), useParams: () => ({ uuid: 'goal-1' }) };
});
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

const renderPage = () => renderWithProviders(<Theme><EditGoalPage /></Theme>);

const openLinkMenu = async () => {
  await userEvent.click(await screen.findByRole('button', { name: /Link an account or envelope/ }));
  await screen.findByRole('menu');
};

describe('EditGoalPage links and image', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.values(writes).forEach((write) => write.mockResolvedValue({}));
  });

  it('unlinks the account whose row was asked, by its uuid', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Unlink Savings' }));
    await waitFor(() => expect(writes.unlinkAccount).toHaveBeenCalledWith({ uuid: 'goal-1', accountUuid: 'account-1' }));
    expect(toast.success).toHaveBeenCalledWith('Account unlinked from goal');
    expect(writes.unlinkEnvelope).not.toHaveBeenCalled();
  });

  it('unlinks the envelope whose row was asked, by its uuid', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Unlink Travel' }));
    await waitFor(() => expect(writes.unlinkEnvelope).toHaveBeenCalledWith({ uuid: 'goal-1', budgetItemUuid: 'envelope-11' }));
    expect(toast.success).toHaveBeenCalledWith('Budget item unlinked from goal');
    expect(writes.unlinkAccount).not.toHaveBeenCalled();
  });

  it('offers only what is open, an envelope and not linked yet', async () => {
    renderPage();
    await openLinkMenu();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Brokerage', 'Gifts']);
  });

  it('links the account chosen in the menu, by its id', async () => {
    renderPage();
    await openLinkMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Brokerage' }));
    await waitFor(() => expect(writes.linkAccount).toHaveBeenCalledWith({ uuid: 'goal-1', accountId: 2 }));
    expect(toast.success).toHaveBeenCalledWith('Account linked to goal');
    expect(writes.linkEnvelope).not.toHaveBeenCalled();
  });

  it('links the envelope chosen in the menu, by its id', async () => {
    renderPage();
    await openLinkMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Gifts' }));
    await waitFor(() => expect(writes.linkEnvelope).toHaveBeenCalledWith({ uuid: 'goal-1', budgetItemId: 12 }));
    expect(toast.success).toHaveBeenCalledWith('Budget item linked to goal');
    expect(writes.linkAccount).not.toHaveBeenCalled();
  });

  it('says so when a link or an unlink fails', async () => {
    writes.unlinkAccount.mockRejectedValue(new Error('nope'));
    writes.linkEnvelope.mockRejectedValue(new Error('nope'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Unlink Savings' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to unlink account'));
    await openLinkMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Gifts' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to link budget item'));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("removes the goal's stored picture, on this goal", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove image' }));
    await waitFor(() => expect(writes.deleteImage).toHaveBeenCalledWith('goal-1'));
    expect(toast.success).toHaveBeenCalledWith('Image removed');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove image' })).not.toBeInTheDocument());
  });

  it('keeps the picture when removing it fails', async () => {
    writes.deleteImage.mockRejectedValue(new Error('nope'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove image' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to remove image'));
    expect(screen.getByRole('button', { name: 'Remove image' })).toBeInTheDocument();
  });
});
