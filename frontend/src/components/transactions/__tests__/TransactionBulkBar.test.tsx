import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { renderWithProviders } from '../../../test/renderWithProviders';
import TransactionBulkBar from '../TransactionBulkBar';
import { invalidateTransactionData } from '../../../hooks/queries/invalidation';
import { applyTagToTransaction, bulkUpdateTransactions, type BudgetItem, type Tag, type Transaction, type User } from '../../../services/api';

vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/api')>();
  return { ...actual, bulkUpdateTransactions: vi.fn(), applyTagToTransaction: vi.fn() };
});
vi.mock('../../../hooks/queries/invalidation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../hooks/queries/invalidation')>();
  return { ...actual, invalidateTransactionData: vi.fn() };
});
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// jsdom lacks what the pickers' popover calls.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const row = (id: number, over: Partial<Transaction> = {}) =>
  ({ id, uuid: `t-${id}`, description: `Row ${id}`, amount: -5, transaction_date: '2026-10-20', is_split_parent: false, tags: [], ...over }) as unknown as Transaction;
const users = [{ id: 7, first_name: 'Alice', last_name: 'Smith' }] as unknown as User[];
const budgetItems = [{ id: 4, uuid: 'bi-4', name: 'Groceries', type: 'Monthly', status: 'active' }] as unknown as BudgetItem[];
const tags = [
  { id: 1, uuid: 'tag-1', name: 'Vacation', is_active: true },
  { id: 2, uuid: 'tag-2', name: 'Work', is_active: true },
] as unknown as Tag[];

const answer = (updated: number) => ({ updated, transactions: [] }) as Awaited<ReturnType<typeof bulkUpdateTransactions>>;

const renderBar = (selected: Transaction[], onDone = vi.fn(), onUpdated = vi.fn()) => {
  renderWithProviders(
    <Theme>
      <TransactionBulkBar selected={selected} budgetItems={budgetItems} users={users} tags={tags} onDone={onDone} onUpdated={onUpdated} />
    </Theme>,
  );
  return { onDone, onUpdated };
};

describe('TransactionBulkBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(bulkUpdateTransactions).mockImplementation(async (uuids) => answer(uuids.length));
    vi.mocked(applyTagToTransaction).mockResolvedValue(undefined as Awaited<ReturnType<typeof applyTagToTransaction>>);
  });

  it('marks every selected transaction reviewed in one request, says how many, and clears the selection', async () => {
    const { onDone, onUpdated } = renderBar([row(1), row(2)]);
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }));

    await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledWith(['t-1', 't-2'], { review_status: 'reviewed' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('2 transactions marked as reviewed'));
    expect(onUpdated).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('assigns them to a member, or to nobody', async () => {
    renderBar([row(1)]);
    await userEvent.click(screen.getByRole('button', { name: 'Assign' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Alice Smith' }));
    await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledWith(['t-1'], { assigned_to: 7 }));
    expect(toast.success).toHaveBeenCalledWith('1 transaction assigned to Alice Smith');

    await userEvent.click(screen.getByRole('button', { name: 'Assign' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Unassign' }));
    await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenLastCalledWith(['t-1'], { assigned_to: null }));
  });

  it('says why a change failed, and keeps the selection', async () => {
    // The server's reason, as the API helpers carry it (an error with the answer's status).
    vi.mocked(bulkUpdateTransactions).mockRejectedValue(Object.assign(new Error('Another change is holding these transactions'), { status: 409 }));
    const { onDone } = renderBar([row(1)]);
    await userEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Another change is holding these transactions'));
    expect(onDone).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('sets a budget item on the selected transactions but the split ones, whose items are on their splits', async () => {
    const { onDone } = renderBar([row(1), row(2, { is_split_parent: true }), row(3)]);
    await userEvent.click(screen.getByRole('button', { name: 'Set budget item' }));
    const dialog = await screen.findByRole('dialog', { name: 'Set budget item' });
    expect(dialog).toHaveTextContent('For 2 transactions. 1 transaction is split and keeps the items on its splits.');

    await userEvent.click(within(dialog).getByRole('button', { name: /^Budget item/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Groceries/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Set budget item' }));

    await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledWith(['t-1', 't-3'], { budget_item_id: 4 }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Budget item of 2 transactions set to Groceries'));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('adds the chosen tags to each selected transaction that lacks them', async () => {
    const { onDone } = renderBar([row(1), row(2, { tags: [{ id: 1, uuid: 'tag-1', name: 'Vacation' }] } as Partial<Transaction>)]);
    await userEvent.click(screen.getByRole('button', { name: 'Tag' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tag transactions' });
    expect(within(dialog).getByRole('button', { name: 'Apply tags' })).toBeDisabled();

    await userEvent.click(within(dialog).getByRole('button', { name: /^Tags/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Vacation/ }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(await screen.findByRole('button', { name: 'Apply tags' }));

    // The first lacks it; the second has it already.
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('2 transactions tagged Vacation'));
    expect(vi.mocked(applyTagToTransaction).mock.calls).toEqual([['t-1', 'tag-1']]);
    expect(bulkUpdateTransactions).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  // Each request refreshed the lists (a page of transactions and everything hanging off it,
  // once a tag and transaction): they are refreshed once, when the last one is back.
  it('refreshes the lists once however many tags and transactions there are, a failure among them included', async () => {
    vi.mocked(applyTagToTransaction).mockImplementation(async (transaction) => {
      if (transaction === 't-2') throw new Error('refused');
      expect(invalidateTransactionData).not.toHaveBeenCalled();
      return undefined as Awaited<ReturnType<typeof applyTagToTransaction>>;
    });
    const { onDone } = renderBar([row(1), row(2), row(3)]);
    await userEvent.click(screen.getByRole('button', { name: 'Tag' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tag transactions' });
    await userEvent.click(within(dialog).getByRole('button', { name: /^Tags/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Vacation/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Work/ }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(await screen.findByRole('button', { name: 'Apply tags' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to apply a tag'));
    // The rest went on after the failures.
    expect(vi.mocked(applyTagToTransaction).mock.calls).toEqual([
      ['t-1', 'tag-1'], ['t-1', 'tag-2'], ['t-2', 'tag-1'], ['t-2', 'tag-2'], ['t-3', 'tag-1'], ['t-3', 'tag-2'],
    ]);
    expect(invalidateTransactionData).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });
});
