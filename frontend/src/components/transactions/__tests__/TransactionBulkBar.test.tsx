import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { makeTestQueryClient, renderWithProviders } from '../../../test/renderWithProviders';
import { budgetKeys } from '../../../hooks/queries/keys';
import TransactionBulkBar from '../TransactionBulkBar';
import { invalidateTransactionData } from '../../../hooks/queries/invalidation';
import {
  applyTagToTransaction,
  applyTagsToTransactions,
  bulkUpdateTransactions,
  type BudgetItem,
  type BudgetPeriod,
  type Tag,
  type Transaction,
  type User,
} from '../../../services/api';

vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/api')>();
  return { ...actual, bulkUpdateTransactions: vi.fn(), applyTagToTransaction: vi.fn(), applyTagsToTransactions: vi.fn() };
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
// In the API's order, oldest first; one closed, one archived.
const budgetPeriods = [
  { id: 30, uuid: 'bp-30', name: 'September 2026', year: 2026, month_number: 9, closed_at: '2026-10-03T12:00:00.000Z', archived_at: null },
  { id: 31, uuid: 'bp-31', name: 'October 2026', year: 2026, month_number: 10, closed_at: null, archived_at: '2026-11-01T12:00:00.000Z' },
  { id: 32, uuid: 'bp-32', name: 'November 2026', year: 2026, month_number: 11, closed_at: null, archived_at: null },
  { id: 33, uuid: 'bp-33', name: 'December 2026', year: 2026, month_number: 12, closed_at: null, archived_at: null },
] as unknown as BudgetPeriod[];
const tags = [
  { id: 1, uuid: 'tag-1', name: 'Vacation', is_active: true },
  { id: 2, uuid: 'tag-2', name: 'Work', is_active: true },
] as unknown as Tag[];

/** Opens the Edit dialog. */
const openEdit = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Edit selected transactions' }));
  return screen.findByRole('dialog', { name: 'Edit transactions' });
};

/** Chooses `name` in the dialog's budget period picker. */
const choosePeriod = async (dialog: HTMLElement, name: string) => {
  await userEvent.click(within(dialog).getByRole('combobox', { name: 'Budget period' }));
  await userEvent.click(await screen.findByRole('option', { name }));
};

/** Chooses the option named `name` in the dialog's budget item picker. */
const chooseItem = async (dialog: HTMLElement, name: RegExp) => {
  await userEvent.click(within(dialog).getByRole('button', { name: /^Budget item/ }));
  await userEvent.click(await screen.findByRole('option', { name }));
};

const answer = (updated: number) => ({ updated, transactions: [] }) as Awaited<ReturnType<typeof bulkUpdateTransactions>>;

const renderBar = (selected: Transaction[], onDone = vi.fn(), onUpdated = vi.fn()) => {
  renderWithProviders(
    <Theme>
      <TransactionBulkBar
        selected={selected}
        budgetPeriods={budgetPeriods}
        budgetItems={budgetItems}
        users={users}
        tags={tags}
        onDone={onDone}
        onUpdated={onUpdated}
      />
    </Theme>,
  );
  return { onDone, onUpdated };
};

describe('TransactionBulkBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(bulkUpdateTransactions).mockImplementation(async (uuids) => answer(uuids.length));
    vi.mocked(applyTagsToTransactions).mockImplementation(async (uuids, tagUuids) => ({ added: uuids.length * tagUuids.length }));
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

  describe('the Edit dialog', () => {
    it('starts with every field kept as it is, and saves nothing until one is changed', async () => {
      renderBar([row(1), row(2)]);
      const dialog = await openEdit();
      expect(dialog).toHaveTextContent("Changes what you choose on 2 transactions; a field left as it is keeps each one's own.");
      expect(within(dialog).getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('Keep as is');
      expect(within(dialog).getByRole('button', { name: /^Budget item/ })).toHaveTextContent('Keep as is');
      expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();
    });

    it('offers the open periods, newest first, and neither the closed nor the archived one', async () => {
      renderBar([row(1)]);
      const dialog = await openEdit();
      await userEvent.click(within(dialog).getByRole('combobox', { name: 'Budget period' }));
      const names = (await screen.findAllByRole('option')).map((option) => option.textContent);
      expect(names).toEqual(['Keep as is', 'No budget period', 'December 2026', 'November 2026']);
    });

    it('moves the selected transactions to another budget period, and keeps their budget items', async () => {
      const { onDone, onUpdated } = renderBar([row(1), row(2)]);
      const dialog = await openEdit();
      await choosePeriod(dialog, 'December 2026');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledWith(['t-1', 't-2'], { budget_period_id: 33 }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('2 transactions updated: budget period December 2026'));
      expect(onUpdated).toHaveBeenCalledTimes(1);
      expect(onDone).toHaveBeenCalledTimes(1);
    });

    it('sets the budget period and the budget item in one request', async () => {
      renderBar([row(1), row(2)]);
      const dialog = await openEdit();
      await choosePeriod(dialog, 'November 2026');
      await chooseItem(dialog, /Groceries/);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledWith(['t-1', 't-2'], { budget_period_id: 32, budget_item_id: 4 }));
      expect(bulkUpdateTransactions).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('2 transactions updated: budget period November 2026, budget item Groceries'));
    });

    it('clears a field when "No …" is chosen, which is not the same as keeping it', async () => {
      renderBar([row(1)]);
      const dialog = await openEdit();
      await choosePeriod(dialog, 'No budget period');
      await chooseItem(dialog, /No budget item/);
      expect(within(dialog).getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('No budget period');
      expect(within(dialog).getByRole('button', { name: /^Budget item/ })).toHaveTextContent('No budget item');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledWith(['t-1'], { budget_period_id: null, budget_item_id: null }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('1 transaction updated: no budget period, no budget item'));
    });

    it('sends only the fields still changed when one is put back to "Keep as is"', async () => {
      renderBar([row(1)]);
      const dialog = await openEdit();
      await choosePeriod(dialog, 'December 2026');
      await chooseItem(dialog, /Groceries/);
      await chooseItem(dialog, /Keep as is/);
      expect(within(dialog).getByRole('button', { name: /^Budget item/ })).toHaveTextContent('Keep as is');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledWith(['t-1'], { budget_period_id: 33 }));
    });

    it('sends no budget period once its picker is put back to "Keep as is"', async () => {
      renderBar([row(1)]);
      const dialog = await openEdit();
      await choosePeriod(dialog, 'No budget period');
      await chooseItem(dialog, /Groceries/);
      await choosePeriod(dialog, 'Keep as is');
      expect(within(dialog).getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('Keep as is');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledTimes(1));
      expect(vi.mocked(bulkUpdateTransactions).mock.calls[0]).toStrictEqual([['t-1'], { budget_item_id: 4 }]);
    });

    it('turns Save off again when the only field changed is put back to "Keep as is"', async () => {
      renderBar([row(1)]);
      const dialog = await openEdit();
      await choosePeriod(dialog, 'December 2026');
      expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeEnabled();
      await choosePeriod(dialog, 'Keep as is');
      expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();
    });

    it('starts again at "Keep as is" each time it opens', async () => {
      renderBar([row(1)]);
      let dialog = await openEdit();
      await choosePeriod(dialog, 'December 2026');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      dialog = await openEdit();
      expect(within(dialog).getByRole('combobox', { name: 'Budget period' })).toHaveTextContent('Keep as is');
      expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();
    });

    it('leaves the split transactions out, whose budget items and their periods are on their splits', async () => {
      const { onDone } = renderBar([row(1), row(2, { is_split_parent: true }), row(3)]);
      const dialog = await openEdit();
      expect(dialog).toHaveTextContent('on 2 transactions');
      expect(dialog).toHaveTextContent('1 transaction is split and stays as it is: its budget items are on its splits.');
      await choosePeriod(dialog, 'December 2026');
      await chooseItem(dialog, /Groceries/);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledWith(['t-1', 't-3'], { budget_period_id: 33, budget_item_id: 4 }));
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(
          '2 transactions updated: budget period December 2026, budget item Groceries. 1 transaction is split and stays as it is: its budget items are on its splits.',
        ),
      );
      expect(onDone).toHaveBeenCalledTimes(1);
    });

    it('saves nothing when every selected transaction is split', async () => {
      renderBar([row(1, { is_split_parent: true }), row(2, { is_split_parent: true })]);
      const dialog = await openEdit();
      expect(dialog).toHaveTextContent('2 transactions are split and stay as they are: their budget items are on their splits.');
      expect(dialog).not.toHaveTextContent('0 transactions');
      await choosePeriod(dialog, 'December 2026');
      expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();
    });

    it("says why the change was refused, in the server's words, and keeps the dialog and the selection", async () => {
      vi.mocked(bulkUpdateTransactions).mockRejectedValue(
        Object.assign(new Error('December 2026 is closed. Reopen it to change it.'), { status: 409, code: 'BUDGET_PERIOD_CLOSED' }),
      );
      const { onDone } = renderBar([row(1)]);
      const dialog = await openEdit();
      await choosePeriod(dialog, 'December 2026');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('December 2026 is closed. Reopen it to change it.'));
      expect(onDone).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: 'Edit transactions' })).toBeInTheDocument();
    });

    it('fetches the periods again when one was closed meanwhile, and not for another refusal', async () => {
      const client = makeTestQueryClient();
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      vi.mocked(bulkUpdateTransactions).mockRejectedValueOnce(Object.assign(new Error('Busy'), { status: 409, code: 'TRANSACTION_BUSY' }));
      renderWithProviders(
        <Theme>
          <TransactionBulkBar selected={[row(1)]} budgetPeriods={budgetPeriods} budgetItems={budgetItems} users={users} tags={tags} onDone={vi.fn()} />
        </Theme>,
        { client },
      );
      const dialog = await openEdit();
      await choosePeriod(dialog, 'December 2026');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Busy'));
      expect(invalidate).not.toHaveBeenCalledWith({ queryKey: budgetKeys.periods() });

      vi.mocked(bulkUpdateTransactions).mockRejectedValueOnce(
        Object.assign(new Error('December 2026 is closed. Reopen it to change it.'), { status: 409, code: 'BUDGET_PERIOD_CLOSED' }),
      );
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
      await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: budgetKeys.periods() }));
    });
  });

  // A savings move counts in the budget on one side at most: the server refuses a budget item
  // for a side whose other side has one, or for both sides of one pair (409 SAVINGS_MOVE_ONE_SIDE).
  it('says why a savings move’s side takes no budget item, in the server’s words, and keeps the selection', async () => {
    const reason =
      "The other side of this savings move is already filed under a budget item, and only one side counts in the budget. Clear the other side's budget item first, or leave this side without one.";
    vi.mocked(bulkUpdateTransactions).mockRejectedValue(Object.assign(new Error(reason), { status: 409, code: 'SAVINGS_MOVE_ONE_SIDE' }));
    const { onDone } = renderBar([row(1, { type: 'savings move' }), row(2, { type: 'savings move' })]);
    const dialog = await openEdit();
    await chooseItem(dialog, /Groceries/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
    expect(onDone).not.toHaveBeenCalled();
  });

  it('says so when the selection holds both sides of one savings move', async () => {
    vi.mocked(bulkUpdateTransactions).mockRejectedValue(
      Object.assign(new Error("The other side of this savings move is already filed under a budget item…"), {
        status: 409,
        code: 'SAVINGS_MOVE_ONE_SIDE',
        response: { data: { code: 'SAVINGS_MOVE_ONE_SIDE', transaction_uuid: 't-1', other_transaction_uuid: 't-2' } },
      }),
    );
    renderBar([row(1, { type: 'savings move' }), row(2, { type: 'savings move' })]);
    const dialog = await openEdit();
    await chooseItem(dialog, /Groceries/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^Both sides of a savings move are among these transactions/)));
  });

  const chooseTags = async (names: RegExp[]) => {
    await userEvent.click(screen.getByRole('button', { name: 'Tag' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tag transactions' });
    expect(within(dialog).getByRole('button', { name: 'Apply tags' })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('button', { name: /^Tags/ }));
    for (const name of names) await userEvent.click(await screen.findByRole('option', { name }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(await screen.findByRole('button', { name: 'Apply tags' }));
  };

  // Rows a closed budget period locks (the list's `closed_period_name`) keep their review
  // status and budget item: the server refuses a request that names one, so it names none.
  describe('with rows of a closed budget period selected', () => {
    const closed = { closed_period_name: 'September 2026' } as Partial<Transaction>;

    it('marks the others reviewed, and says how many it left', async () => {
      const { onDone } = renderBar([row(1), row(2, closed), row(3, closed), row(4)]);
      expect(screen.getByText(/2 transactions in a closed budget period stay as they are\. Mark reviewed and Edit leave them out/)).toBeInTheDocument();
      const button = screen.getByRole('button', { name: 'Mark reviewed' });
      expect(button).toBeEnabled();
      expect(button).toHaveAccessibleDescription(/2 transactions in a closed budget period stay as they are/);
      await userEvent.click(button);

      await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledWith(['t-1', 't-4'], { review_status: 'reviewed' }));
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith('2 transactions marked as reviewed. 2 transactions in a closed budget period stay as they are.'),
      );
      expect(onDone).toHaveBeenCalledTimes(1);
    });

    it('edits the others, and says so in the dialog and after', async () => {
      renderBar([row(1), row(2, closed), row(3, { is_split_parent: true })]);
      const dialog = await openEdit();
      expect(dialog).toHaveTextContent(
        "Changes what you choose on 1 transaction; a field left as it is keeps each one's own. 1 transaction in a closed budget period stays as it is. 1 transaction is split and stays as it is: its budget items are on its splits.",
      );
      await choosePeriod(dialog, 'December 2026');
      await chooseItem(dialog, /Groceries/);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledWith(['t-1'], { budget_period_id: 33, budget_item_id: 4 }));
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(
          '1 transaction updated: budget period December 2026, budget item Groceries. 1 transaction in a closed budget period stays as it is. 1 transaction is split and stays as it is: its budget items are on its splits.',
        ),
      );
    });

    it('turns both off, with the reason, when every selected row is locked', async () => {
      renderBar([row(1, closed)]);
      for (const name of ['Mark reviewed', 'Edit selected transactions']) {
        const button = screen.getByRole('button', { name });
        expect(button).toBeDisabled();
        expect(button).toHaveAccessibleDescription(/1 transaction in a closed budget period stays as it is\. Mark reviewed and Edit leave it out/);
      }
      expect(bulkUpdateTransactions).not.toHaveBeenCalled();
    });

    it('still assigns and tags every selected row, the locked ones too', async () => {
      renderBar([row(1), row(2, closed)]);
      await userEvent.click(screen.getByRole('button', { name: 'Assign' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Alice Smith' }));
      await waitFor(() => expect(bulkUpdateTransactions).toHaveBeenCalledWith(['t-1', 't-2'], { assigned_to: 7 }));
      expect(toast.success).toHaveBeenCalledWith('2 transactions assigned to Alice Smith');

      expect(screen.getByRole('button', { name: 'Tag' })).toBeEnabled();
      await chooseTags([/Vacation/]);
      await waitFor(() => expect(vi.mocked(applyTagsToTransactions).mock.calls).toEqual([[['t-1', 't-2'], ['tag-1']]]));
    });

    it('says nothing of closed periods when none of the selection is locked', () => {
      renderBar([row(1), row(2, { closed_period_name: null })]);
      expect(screen.queryByText(/closed budget period/)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Mark reviewed' })).not.toHaveAccessibleDescription();
    });
  });

  // It was one request a tag and transaction (six here), each refreshing the lists.
  it('adds the chosen tags to every selected transaction in one request, and refreshes the lists once', async () => {
    const { onDone, onUpdated } = renderBar([row(1), row(2, { tags: [{ id: 1, uuid: 'tag-1', name: 'Vacation' }] } as Partial<Transaction>), row(3)]);
    await chooseTags([/Vacation/, /Work/]);

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('3 transactions tagged Vacation, Work'));
    // The whole selection, the one that has a tag already included: the server leaves it.
    expect(vi.mocked(applyTagsToTransactions).mock.calls).toEqual([[['t-1', 't-2', 't-3'], ['tag-1', 'tag-2']]]);
    expect(applyTagToTransaction).not.toHaveBeenCalled();
    expect(bulkUpdateTransactions).not.toHaveBeenCalled();
    expect(invalidateTransactionData).toHaveBeenCalledTimes(1);
    expect(onUpdated).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('says so when every selected transaction had the tags already', async () => {
    vi.mocked(applyTagsToTransactions).mockResolvedValue({ added: 0 });
    const { onDone } = renderBar([row(1, { tags: [{ id: 1, uuid: 'tag-1', name: 'Vacation' }] } as Partial<Transaction>)]);
    await chooseTags([/Vacation/]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('1 transaction already tagged Vacation'));
    expect(applyTagsToTransactions).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  // The server takes 500 transactions a request: more is said here, not sent to be refused.
  it('sends nothing for a selection past what one request takes, and says the bound', async () => {
    const { onDone } = renderBar(Array.from({ length: 501 }, (_, index) => row(index + 1)));
    await chooseTags([/Vacation/]);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Tag at most 500 transactions with at most 50 tags at a time'));
    expect(applyTagsToTransactions).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("gives the server's reason when the tags are refused, keeps the selection, and still refreshes the lists once", async () => {
    vi.mocked(applyTagsToTransactions).mockRejectedValue(
      Object.assign(new Error('One of these tags is no longer there, so nothing was tagged. Reload the page and try again.'), { status: 400, code: 'INVALID_REFERENCE' }),
    );
    const { onDone } = renderBar([row(1), row(2)]);
    await chooseTags([/Vacation/, /Work/]);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('One of these tags is no longer there, so nothing was tagged. Reload the page and try again.'),
    );
    expect(applyTagsToTransactions).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(invalidateTransactionData).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    // The dialog stays open with the chosen tags, to try again.
    expect(screen.getByRole('dialog', { name: 'Tag transactions' })).toBeInTheDocument();
  });
});
