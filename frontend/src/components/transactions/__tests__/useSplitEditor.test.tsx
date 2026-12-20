import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { TransactionWithSplits } from '@nuggets/shared';
import { useSplitEditor } from '../useSplitEditor';

const splitTransaction = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const unsplitTransaction = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock('../../../hooks/queries', () => ({
  useSplitTransactionMutation: () => ({ mutateAsync: splitTransaction }),
  useUnsplitTransactionMutation: () => ({ mutateAsync: unsplitTransaction }),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
import toast from 'react-hot-toast';

const UUID = '0190a000-0000-7000-8000-0000000000a1';
const tag = { id: 4, uuid: '0190a000-0000-7000-8000-0000000000f4', name: 'Trip', color: null, icon: null };
const kids = { ...tag, id: 5, uuid: '0190a000-0000-7000-8000-0000000000f5', name: 'Kids' };
const splitUuid = (id: number) => `0190a000-0000-7000-8000-00000000010${id}`;

/** Only the fields the editor reads. */
const transaction = (over: Partial<TransactionWithSplits>) =>
  ({ uuid: UUID, amount: -0.3, budget_period_id: 9, is_split_parent: false, split_children: [], ...over }) as TransactionWithSplits;

const NO_CATEGORY = { category_uuid: null, category_name: null, category_source: null, category_rule_name: null };
type Child = TransactionWithSplits['split_children'][number];
const child = (id: number, amount: number, tags = [tag], over: Partial<Child> = {}) =>
  ({ id, uuid: splitUuid(id), amount, budget_item_id: 2, budget_period_id: 9, tags, ...NO_CATEGORY, ...over }) as Child;

const setUp = (tx: TransactionWithSplits, confirmed = true) => {
  const whileSaving = vi.fn(async (write: () => Promise<void>) => write());
  const confirmAsync = vi.fn().mockResolvedValue(confirmed);
  const hook = renderHook(() => useSplitEditor({ transaction: tx, confirmAsync, whileSaving }));
  return { ...hook, whileSaving, confirmAsync };
};

describe('useSplitEditor', () => {
  beforeEach(() => {
    splitTransaction.mockClear();
    unsplitTransaction.mockClear();
    vi.mocked(toast.error).mockClear();
  });

  it('starts from the splits there are, positive, each with its tags', () => {
    const { result } = setUp(transaction({ amount: -40, is_split_parent: true, split_children: [child(1, -25), child(2, -15, [])] }));
    act(() => result.current.start());
    expect(result.current.isEditing).toBe(true);
    expect(result.current.pendingSplits).toMatchObject([
      { amount: 25, budget_item_id: 2, budget_period_id: 9, tags: [tag], category_uuid: null, kept: { uuid: splitUuid(1) } },
      { amount: 15, budget_item_id: 2, budget_period_id: 9, tags: [], category_uuid: null, kept: { uuid: splitUuid(2) } },
    ]);
    expect(result.current.canSave).toBe(true);
  });

  // The server changes a split sent by its uuid in place, so its links and notes stay.
  it('sends a split there is by its uuid, with its amount and only what was changed, and one left out not at all', async () => {
    const { result } = setUp(transaction({ amount: -60, is_split_parent: true, split_children: [child(1, -25), child(2, -15), child(3, -20)] }));
    act(() => result.current.start());
    act(() => result.current.changeSplit(0));
    expect(result.current.changing).toBe(0);
    expect(result.current.newSplit).toEqual({ amount: '25', budgetItem: 2, tags: [tag], category: null });
    // What is in the form isn't in the list yet, so a save would leave it out.
    expect(result.current.canSave).toBe(false);
    act(() => result.current.editNewSplit({ amount: '30' }));
    act(() => result.current.addSplit());
    expect(result.current.changing).toBeNull();
    expect(result.current.newSplit.amount).toBe('');
    act(() => result.current.changeSplit(1));
    act(() => result.current.editNewSplit({ budgetItem: null }));
    act(() => result.current.editNewSplit({ tags: [tag, kids] }));
    act(() => result.current.editNewSplit({ category: UUID }));
    act(() => result.current.addSplit());
    act(() => result.current.removeSplit(2));
    act(() => result.current.editNewSplit({ amount: '15' }));
    act(() => result.current.addSplit());
    await act(async () => result.current.save());
    expect(splitTransaction).toHaveBeenCalledWith([
      UUID,
      [
        { uuid: splitUuid(1), amount: -30 },
        { uuid: splitUuid(2), amount: -15, budget_item_id: null, tag_ids: [4, 5], category_uuid: UUID },
        { amount: -15, budget_item_id: null, budget_period_id: 9, tag_ids: [], category_uuid: null },
      ],
      false,
    ]);
  });

  it('leaves the split as it was when its change is cancelled', () => {
    const { result } = setUp(transaction({ amount: -40, is_split_parent: true, split_children: [child(1, -25), child(2, -15)] }));
    act(() => result.current.start());
    const before = result.current.pendingSplits;
    act(() => result.current.changeSplit(1));
    act(() => result.current.editNewSplit({ amount: '99' }));
    act(() => result.current.stopChanging());
    expect(result.current.changing).toBeNull();
    expect(result.current.newSplit.amount).toBe('');
    expect(result.current.pendingSplits).toBe(before);
    expect(result.current.canSave).toBe(true);
  });

  it("gives a split with no period the transaction's once it is filed under a budget item, and not before", async () => {
    const bare = { budget_item_id: null, budget_period_id: null };
    const { result } = setUp(transaction({ amount: -40, is_split_parent: true, split_children: [child(1, -25, [], bare), child(2, -15, [], bare)] }));
    act(() => result.current.start());
    act(() => result.current.changeSplit(0));
    act(() => result.current.editNewSplit({ budgetItem: 2 }));
    act(() => result.current.addSplit());
    act(() => result.current.changeSplit(1));
    act(() => result.current.addSplit());
    await act(async () => result.current.save());
    expect(splitTransaction).toHaveBeenCalledWith([
      UUID,
      [
        { uuid: splitUuid(1), amount: -25, budget_item_id: 2, budget_period_id: 9 },
        { uuid: splitUuid(2), amount: -15 },
      ],
      false,
    ]);
  });

  // The server saves nothing and names the bills (409 SPLIT_PAYS_BILL) until it is told the person knows.
  describe('a split that paid a bill', () => {
    const paysBill = (...bills: { name: string; due_date: string }[]) =>
      Object.assign(new Error('This removes a split that paid a bill'), { status: 409, code: 'SPLIT_PAYS_BILL', response: { data: { code: 'SPLIT_PAYS_BILL', bills } } });
    const internet = { name: 'Internet', due_date: '2026-06-01' };
    const split = () => transaction({ amount: -40, is_split_parent: true, split_children: [child(1, -25, []), child(2, -15, [])] });

    it('goes only once the person has been told which bill loses its payment', async () => {
      for (const confirmed of [false, true]) {
        splitTransaction.mockReset().mockRejectedValueOnce(paysBill(internet)).mockResolvedValue({});
        const { result, confirmAsync } = setUp(split(), confirmed);
        act(() => result.current.start());
        await act(async () => result.current.save());
        expect(confirmAsync).toHaveBeenCalledTimes(1);
        expect(confirmAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            title: 'Remove the payment from a bill?',
            message: 'Internet, due Jun 1, 2026, was paid by a split this removes. It will show as unpaid unless another payment covers it.',
          }),
        );
        expect(splitTransaction.mock.calls.map(([args]) => (args as unknown[])[2])).toEqual(confirmed ? [false, true] : [false]);
        // Declined, the editor stays open with the splits.
        expect(result.current.isEditing).toBe(!confirmed);
        expect(result.current.pendingSplits).toHaveLength(confirmed ? 0 : 2);
        expect(toast.error).not.toHaveBeenCalled();
      }
    });

    it('is asked about after Unsplit too, with every bill named', async () => {
      for (const agreed of [false, true]) {
        unsplitTransaction.mockReset().mockRejectedValueOnce(paysBill(internet, { name: 'Water', due_date: '2026-06-15' })).mockResolvedValue({});
        vi.mocked(toast.success).mockClear();
        const { result, confirmAsync } = setUp(split());
        confirmAsync.mockResolvedValueOnce(true).mockResolvedValueOnce(agreed);
        await act(async () => result.current.unsplit());
        expect((confirmAsync.mock.calls[1]![0] as { message: string }).message).toContain('Internet, due Jun 1, 2026\nWater, due Jun 15, 2026');
        expect(unsplitTransaction.mock.calls.map(([args]) => args)).toEqual(agreed ? [[UUID, false], [UUID, true]] : [[UUID, false]]);
        expect(toast.success).toHaveBeenCalledTimes(agreed ? 1 : 0);
        expect(toast.error).not.toHaveBeenCalled();
      }
    });
  });

  it("shows a split's category that stays (a person's or a one-way rule's) as chosen, not a two-way rule's or its budget item's", () => {
    const chosen = '0190a000-0000-7000-8000-00000000c001';
    const { result } = setUp(
      transaction({
        amount: -40,
        is_split_parent: true,
        split_children: [
          child(1, -10, [], { category_uuid: chosen, category_name: 'Food', category_source: 'manual', category_rule_name: null }),
          child(2, -10, [], { category_uuid: chosen, category_name: 'Food', category_source: 'manual', category_rule_name: 'One-way rule' }),
          child(3, -10, [], { category_uuid: chosen, category_name: 'Food', category_source: 'rule', category_rule_name: 'Two-way rule' }),
          child(4, -10, [], { category_uuid: chosen, category_name: 'Food', category_source: 'budget_item', category_rule_name: null }),
        ],
      })
    );
    act(() => result.current.start());
    expect(result.current.pendingSplits.map((split) => split.category_uuid)).toEqual([chosen, chosen, null, null]);
    // The next split's category goes with it.
    act(() => result.current.editNewSplit({ amount: '5' }));
    act(() => result.current.editNewSplit({ category: chosen }));
    act(() => result.current.addSplit());
    expect(result.current.pendingSplits[result.current.pendingSplits.length - 1]).toMatchObject({ amount: 5, category_uuid: chosen });
    expect(result.current.newSplit.category).toBeNull();
  });

  it("doesn't re-split splits that came without their categories, which would lose one a person chose", () => {
    const bare = { ...child(1, -25), category_source: undefined } as unknown as TransactionWithSplits['split_children'][number];
    const { result } = setUp(transaction({ amount: -40, is_split_parent: true, split_children: [bare, child(2, -15)] }));
    act(() => result.current.start());
    expect(result.current.isEditing).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/without their tags or categories/));
  });

  it('adds splits in whole cents, and saves once two or more add up exactly, signed as the transaction', async () => {
    const { result } = setUp(transaction({ amount: -0.3 }));
    act(() => result.current.start());
    act(() => result.current.editNewSplit({ amount: '0.1' }));
    act(() => result.current.addSplit());
    expect(result.current.canSave).toBe(false);
    act(() => result.current.editNewSplit({ amount: '0.2' }));
    // A tag as the ledger's list has it (only its id is sent).
    act(() => result.current.editNewSplit({ tags: [{ ...tag, color: '#123456' }] }));
    act(() => result.current.addSplit());
    // 0.1 + 0.2 in floats is 0.30000000000000004; in cents it is 30, the transaction's.
    expect(result.current.totalCents).toBe(30);
    expect(result.current.remainingCents).toBe(0);
    expect(result.current.canSave).toBe(true);
    // The next split's boxes are emptied once it is added.
    expect(result.current.newSplit).toEqual({ amount: '', budgetItem: null, tags: [], category: null });

    await act(async () => result.current.save());
    expect(splitTransaction).toHaveBeenCalledWith([
      UUID,
      [
        { amount: -0.1, budget_item_id: null, budget_period_id: 9, tag_ids: [], category_uuid: null },
        { amount: -0.2, budget_item_id: null, budget_period_id: 9, tag_ids: [4], category_uuid: null },
      ],
      false,
    ]);
    expect(result.current.isEditing).toBe(false);
    expect(result.current.pendingSplits).toEqual([]);
  });

  it("refuses a split that isn't a positive amount, and doesn't save splits that don't add up", async () => {
    const { result } = setUp(transaction({ amount: 50 }));
    act(() => result.current.start());
    act(() => result.current.editNewSplit({ amount: '0' }));
    act(() => result.current.addSplit());
    expect(toast.error).toHaveBeenCalledWith('Please enter a valid amount');
    expect(result.current.pendingSplits).toEqual([]);
    // Text the box can't read, which the editor holds as "NaN": `NaN <= 0` let it in.
    vi.mocked(toast.error).mockClear();
    act(() => result.current.editNewSplit({ amount: String(Number.NaN) }));
    act(() => result.current.addSplit());
    expect(toast.error).toHaveBeenCalledWith('Please enter a valid amount');
    expect(result.current.pendingSplits).toEqual([]);
    for (const amount of ['20', '20']) {
      act(() => result.current.editNewSplit({ amount: amount }));
      act(() => result.current.addSplit());
    }
    expect(result.current.remainingCents).toBe(1000);
    await act(async () => result.current.save());
    expect(splitTransaction).not.toHaveBeenCalled();
    act(() => result.current.removeSplit(0));
    expect(result.current.pendingSplits).toHaveLength(1);
  });

  it('keeps editing, with the splits, when the server refuses them', async () => {
    splitTransaction.mockRejectedValueOnce(new Error('Split amounts must sum to transaction amount'));
    const { result } = setUp(transaction({ amount: 40, is_split_parent: true, split_children: [child(1, 25), child(2, 15)] }));
    act(() => result.current.start());
    await act(async () => result.current.save());
    expect(toast.error).toHaveBeenCalledWith('Split amounts must sum to transaction amount');
    expect(result.current.isEditing).toBe(true);
    expect(result.current.pendingSplits).toHaveLength(2);
  });

  it('cancels back to no edit', () => {
    const { result } = setUp(transaction({ amount: 40 }));
    act(() => result.current.start());
    act(() => result.current.editNewSplit({ amount: '5' }));
    act(() => result.current.cancel());
    expect(result.current.isEditing).toBe(false);
    expect(result.current.newSplit.amount).toBe('');
  });

  it('unsplits only once confirmed, with the page waiting', async () => {
    const declined = setUp(transaction({ is_split_parent: true }), false);
    await act(async () => declined.result.current.unsplit());
    expect(unsplitTransaction).not.toHaveBeenCalled();

    const confirmed = setUp(transaction({ is_split_parent: true }));
    await act(async () => confirmed.result.current.unsplit());
    expect(confirmed.whileSaving).toHaveBeenCalledTimes(1);
    expect(unsplitTransaction).toHaveBeenCalledWith([UUID, false]);
  });
});
