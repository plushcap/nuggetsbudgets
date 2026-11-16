import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import type { BudgetItemUsage } from '@nuggets/shared';
import { renderWithProviders } from '../../../test/renderWithProviders';
import RetireBudgetItemDialog from '../RetireBudgetItemDialog';
import { budgetItem, uuidFor } from '../../../test/fixtures';

const api = vi.hoisted(() => ({ usage: vi.fn(), archive: vi.fn(), restore: vi.fn(), remove: vi.fn(), items: vi.fn(), merge: vi.fn() }));
vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/api')>();
  return {
    ...actual,
    getBudgetItemUsage: (uuid: string) => api.usage(uuid),
    archiveBudgetItem: (uuid: string) => api.archive(uuid),
    restoreBudgetItem: (uuid: string) => api.restore(uuid),
    deleteBudgetItem: (uuid: string) => api.remove(uuid),
    getBudgetItems: () => api.items(),
    mergeBudgetItem: (uuid: string, body: unknown) => api.merge(uuid, body),
  };
});
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const usage = (overrides: Partial<BudgetItemUsage> = {}): BudgetItemUsage => ({
  transactions: 12, first_transaction_date: '2025-04-09', last_transaction_date: '2026-09-28',
  rules: 2, budget_periods: 14, attachments: 0, balance: 0, archived: false, can_delete: false, definition_locked: true, starting_balance_filing: null, starting_balance_date: null, linked_goals: [],
  kind: { expense_type: 'Expense', type: 'Monthly', rollover: false }, ...overrides,
});

const renderDialog = (onDone = vi.fn()) => {
  renderWithProviders(
    <Theme>
      <RetireBudgetItemDialog item={{ uuid: 'item-1', name: 'Vacation', income: false }} onClose={vi.fn()} onDone={onDone} />
    </Theme>,
  );
  return onDone;
};

describe('RetireBudgetItemDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.items.mockResolvedValue([]);
    api.archive.mockResolvedValue({ message: 'ok' });
    api.restore.mockResolvedValue({ message: 'ok' });
    api.remove.mockResolvedValue(undefined);
  });

  it("says what the item holds, and won't archive or merge an envelope with money in it", async () => {
    api.usage.mockResolvedValue(usage({ balance: 100 }));
    renderDialog();
    expect(await screen.findByText(/It holds \$100\.00\. Transfer that to another budget item/)).toBeInTheDocument();
    expect(screen.getByText(/12 transactions, Apr 9, 2025 to Sep 28, 2026 · 2 matching rules · budgets in 14 periods/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Merge and archive' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Delete for good' })).not.toBeInTheDocument();
  });

  const open = async () => userEvent.click(await screen.findByRole('button', { name: /Choose the item to merge into|Selected:/ }));
  const choose = async (name: string) => {
    await open();
    await userEvent.click(await screen.findByRole('option', { name: new RegExp(name) }));
  };
  /** The items the open picker offers (its "No budget item" choice aside). */
  const offeredItems = () => screen.queryAllByRole('option').map((option) => option.textContent ?? '').filter((text) => text !== 'No budget item');
  const everyKind = () => [
    budgetItem({ id: 2, name: 'Gifts', type: 'Monthly', subtype: 'Flexible', rollover: false }),
    budgetItem({ id: 3, name: 'Savings pot', type: 'Envelope', subtype: 'Flexible', rollover: true }),
    budgetItem({ id: 4, name: 'Salary', expense_type: 'Income', type: 'Monthly', rollover: false }),
    budgetItem({ id: 5, name: 'Old rent', type: 'Fixed', rollover: false }),
    budgetItem({ id: 6, name: 'Odd monthly', type: 'Monthly', rollover: true }),
    budgetItem({ id: 7, name: 'Trip', type: 'Envelope', subtype: 'Flexible', rollover: true }),
  ];

  // An item merges only into one of its own kind (the same expense_type, type and rollover):
  // its history would be counted the target's way. The server says the item's kind (usage.kind).
  it.each([
    { name: 'a monthly expense', kind: { expense_type: 'Expense', type: 'Monthly', rollover: false }, offered: ['Gifts'] },
    { name: 'an envelope', kind: { expense_type: 'Expense', type: 'Envelope', rollover: true }, offered: ['Savings pot', 'Trip'] },
    { name: 'income', kind: { expense_type: 'Income', type: 'Monthly', rollover: false }, offered: ['Salary'] },
    { name: 'an item of an older type', kind: { expense_type: 'Expense', type: 'Fixed', rollover: false }, offered: ['Old rent'] },
  ])('offers $name only the items of its own kind to merge into', async ({ kind, offered }) => {
    api.usage.mockResolvedValue(usage({ kind }));
    api.items.mockResolvedValue(everyKind());
    renderDialog();
    await open();
    await waitFor(() => expect(offeredItems()).toHaveLength(offered.length));
    const options = offeredItems();
    for (const name of offered) expect(options.some((text) => text.includes(name))).toBe(true);
  });

  it('leaves itself out of the items it offers', async () => {
    api.usage.mockResolvedValue(usage());
    api.items.mockResolvedValue([
      { ...budgetItem({ id: 1, name: 'Vacation', type: 'Monthly' }), uuid: 'item-1' },
      budgetItem({ id: 2, name: 'Gifts', type: 'Monthly' }),
    ]);
    renderDialog();
    await open();
    await waitFor(() => expect(offeredItems()).toEqual([expect.stringContaining('Gifts')]));
  });

  it('says so when no other item is of its kind, and offers nothing to merge into', async () => {
    api.usage.mockResolvedValue(usage({ kind: { expense_type: 'Savings', type: 'Monthly', rollover: false } }));
    api.items.mockResolvedValue(everyKind());
    renderDialog();
    expect(await screen.findByText(
      'No other budget item is the same kind as Vacation. An item can only be merged into one of the same kind (income or expense, the same type, and rolling over or not), so past months keep their figures.',
    )).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Choose the item to merge into/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Merge and archive' })).toBeDisabled();
  });

  it('merges into the item chosen, and reports it', async () => {
    api.usage.mockResolvedValue(usage());
    api.items.mockResolvedValue(everyKind());
    api.merge.mockResolvedValue({ transactions: 12, rules: 2 });
    const onDone = renderDialog();
    await choose('Gifts');
    await userEvent.click(screen.getByRole('button', { name: 'Merge and archive' }));
    await waitFor(() => expect(api.merge).toHaveBeenCalledWith('item-1', { into_uuid: uuidFor(3, 2), move_rules: true }));
    expect(onDone).toHaveBeenCalledWith('merged');
  });

  // The list can be older than the items (a kind changed in another tab): the server's refusal is shown, and nothing is reported done.
  it('shows the server’s refusal of a merge into another kind, and stays open', async () => {
    api.usage.mockResolvedValue(usage());
    api.items.mockResolvedValue(everyKind());
    const reason = 'Vacation can’t be merged into Gifts: Gifts rolls over and Vacation doesn’t. A merge moves Vacation’s history under Gifts, where it would be counted Gifts’s way and change what past months show. Merge it into a budget item of the same kind, or archive it.';
    api.merge.mockRejectedValue(Object.assign(new Error(reason), { status: 409, code: 'BUDGET_ITEM_KIND_MISMATCH' }));
    const onDone = renderDialog();
    await choose('Gifts');
    await userEvent.click(screen.getByRole('button', { name: 'Merge and archive' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
    expect(onDone).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Merge and archive' })).toBeEnabled();
  });

  // By design, a goal counts only envelopes. An item a goal links (now or before) that doesn't
  // roll over (data from before an item's kind was fixed) merges into nothing of its kind:
  // the server refuses it (MERGE_UNLINKS_GOALS), and the dialog says so first.
  it('says, before merging, that a goal counts it', async () => {
    api.usage.mockResolvedValue(usage({ linked_goals: [{ uuid: uuidFor(6, 1), name: 'House deposit', deleted: false }] }));
    api.items.mockResolvedValue(everyKind());
    renderDialog();
    await choose('Gifts');
    expect(screen.getByText(/counts toward the goal House deposit, and Gifts isn’t an envelope/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Merge and archive' })).toBeDisabled();
  });

  it('merges an envelope a goal counts into another envelope', async () => {
    api.usage.mockResolvedValue(usage({
      kind: { expense_type: 'Expense', type: 'Envelope', rollover: true },
      linked_goals: [{ uuid: uuidFor(6, 1), name: 'House deposit', deleted: false }],
    }));
    api.items.mockResolvedValue(everyKind());
    renderDialog();
    await choose('Savings pot');
    expect(screen.queryByText(/counts toward the goal/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Merge and archive' })).toBeEnabled();
  });

  // By design, a deleted goal keeps blocking such a merge, marked as
  // deleted, with the way through; two goals of one name are each named.
  it('names a deleted goal as deleted, and each of two goals with one name, before merging', async () => {
    api.usage.mockResolvedValue(usage({
      linked_goals: [
        { uuid: uuidFor(6, 2), name: 'Dup goal', deleted: false },
        { uuid: uuidFor(6, 3), name: 'Dup goal', deleted: false },
        { uuid: uuidFor(6, 4), name: 'Old trip', deleted: true },
      ],
    }));
    api.items.mockResolvedValue([budgetItem({ id: 2, name: 'Gifts', type: 'Monthly', subtype: 'Flexible', rollover: false })]);
    renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: /Choose the item to merge into/ }));
    await userEvent.click(await screen.findByRole('option', { name: /Gifts/ }));
    expect(screen.getByText(
      'Vacation counts toward the goals Dup goal, Dup goal, Old trip (deleted), and Gifts isn’t an envelope, which a goal can’t count. ' +
      'Merging would take its money out of those goals’ history, so merge it into an envelope instead. ' +
      'A deleted goal keeps its history, so it counts as well; unlinking a goal doesn’t help either, since its past readings keep the link.',
    )).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Merge and archive' })).toBeDisabled();
  });

  it('archives an item and reports it', async () => {
    api.usage.mockResolvedValue(usage());
    const onDone = renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(api.archive).toHaveBeenCalledWith('item-1'));
    expect(onDone).toHaveBeenCalledWith('archived');
  });

  it('deletes an item nothing uses', async () => {
    api.usage.mockResolvedValue(usage({ transactions: 0, rules: 0, budget_periods: 0, first_transaction_date: null, last_transaction_date: null, can_delete: true }));
    const onDone = renderDialog();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete for good' }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('item-1'));
    expect(onDone).toHaveBeenCalledWith('deleted');
  });

  it('offers Restore for an archived item', async () => {
    api.usage.mockResolvedValue(usage({ archived: true }));
    const onDone = renderDialog();
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith('item-1'));
    expect(onDone).toHaveBeenCalledWith('restored');
  });
});
