import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { IconButton, Theme } from '@radix-ui/themes';
import type { BudgetPeriodItem } from '../../../services/api';
import BudgetItemDesktopRow from '../BudgetItemDesktopRow';
import BudgetTransferPopover from '../BudgetTransferPopover';
import type { BudgetRowActions } from '../budgetRowActions';

/**
 * A wide budget row's move money: the dialog's form in a popover on the row's own button.
 * The form's rules are the dialog's (BudgetTransferModal.test.tsx); here, that the popover
 * holds that form, prefilled for its row, and makes the same move.
 */

// jsdom lacks the pointer-capture and scroll APIs Radix's popovers call.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));
const transfer = vi.hoisted(() => vi.fn());
vi.mock('../../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api')>()),
  transferBetweenBudgetItems: transfer,
}));

const item = (id: number, name: string, remaining: number) =>
  ({
    id,
    uuid: `bpi-${id}`,
    budget_item_uuid: `bi-${id}`,
    budget_item_name: name,
    name,
    expense_type: 'Expense',
    type: 'Monthly',
    subtype: 'Flexible',
    priority: 'Optional',
    rollover: false,
    icon: 'Tag',
    color: 'gray',
    calculated_budget: 200,
    calculated_actual: remaining - 200,
    calculated_remaining: remaining,
    created_at: '2026-01-01T00:00:00Z',
  }) as unknown as BudgetPeriodItem;

const items = [item(1, 'Groceries', 120), item(2, 'Dining', -35.5), item(3, 'Fuel', 40)];
const onSuccess = vi.fn();

const renderPopover = (on: BudgetPeriodItem) =>
  render(
    <Theme>
      <BudgetTransferPopover item={on} budgetPeriodItems={items} periodUuid="period-9" onSuccess={onSuccess}>
        <IconButton aria-label="Transfer money">⇄</IconButton>
      </BudgetTransferPopover>
    </Theme>,
  );

const open = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Transfer money' }));
  return screen.findByRole('dialog');
};
const pick = async (picker: RegExp, option: RegExp) => {
  await userEvent.click(screen.getByRole('button', { name: picker }));
  await userEvent.click(await screen.findByRole('option', { name: option }));
};

beforeEach(() => {
  transfer.mockReset();
  transfer.mockResolvedValue({ success: true });
  onSuccess.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe('BudgetTransferPopover', () => {
  it('holds no form until its button is pressed, then a popover named for the move, not a modal', async () => {
    renderPopover(items[0]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Amount' })).toBeNull();

    const popover = await open();
    expect(popover).toHaveAccessibleName('Move money');
    expect(popover).toHaveAccessibleDescription('Move money from one budget item to another in this period.');
    expect(popover).not.toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('button', { name: 'Transfer money' })).toHaveAttribute('aria-expanded', 'true');
  });

  it("moves money out of its row's item: From is the row, with what it has left, and focus is on To", async () => {
    renderPopover(items[0]);
    const popover = await open();
    expect(within(popover).getByRole('button', { name: 'From budget item Selected: Monthly: Groceries' })).toBeInTheDocument();
    expect(within(popover).getByText('Available: $120.00')).toBeInTheDocument();
    expect(within(popover).getByRole('textbox', { name: 'Amount' })).toHaveValue('');
    await waitFor(() => expect(within(popover).getByRole('button', { name: /^To budget item/ })).toHaveFocus());
  });

  it('makes the move, says so, refreshes the list and closes', async () => {
    renderPopover(items[0]);
    const popover = await open();
    await pick(/^To budget item/, /Fuel/);
    await userEvent.type(within(popover).getByRole('textbox', { name: 'Amount' }), '12.50');
    await userEvent.type(within(popover).getByRole('textbox', { name: 'Description (optional)' }), 'a note');
    await userEvent.click(within(popover).getByRole('button', { name: 'Move money' }));

    await waitFor(() => expect(transfer).toHaveBeenCalledWith('period-9', 1, 3, 12.5, 'a note'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Transfer complete: $12.50 from Groceries to Fuel');
  });

  it('on an overspent row, covers its overage: it is the destination and the amount is the overage', async () => {
    renderPopover(items[1]);
    const popover = await open();
    expect(popover).toHaveAccessibleName('Cover budget overage');
    expect(within(popover).getByRole('textbox', { name: 'Amount' })).toHaveValue('35.50');
    expect(within(popover).getByRole('button', { name: /^To budget item Selected: Monthly: Dining/ })).toBeDisabled();

    await pick(/^From budget item/, /Groceries/);
    await userEvent.click(within(popover).getByRole('button', { name: 'Move money' }));
    await waitFor(() => expect(transfer).toHaveBeenCalledWith('period-9', 1, 2, 35.5, undefined));
    expect(toast.success).toHaveBeenCalledWith('Overage covered: $35.50 moved to Dining');
  });

  it('refuses no amount, and more than the source has, on the amount, and moves nothing', async () => {
    renderPopover(items[2]);
    const popover = await open();
    await pick(/^To budget item/, /Groceries/);
    const amount = within(popover).getByRole('textbox', { name: 'Amount' });

    await userEvent.click(within(popover).getByRole('button', { name: 'Move money' }));
    await waitFor(() => expect(amount).toHaveAccessibleDescription('Enter an amount greater than zero.'));
    expect(amount).toHaveAttribute('aria-invalid', 'true');

    await userEvent.type(amount, '40.01');
    await userEvent.click(within(popover).getByRole('button', { name: 'Move money' }));
    await waitFor(() => expect(amount).toHaveAccessibleDescription('Insufficient funds. Available: $40.00'));
    expect(transfer).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('keeps the form open, with the reason, when the server refuses the move', async () => {
    transfer.mockRejectedValue(new Error('The period is closed.'));
    renderPopover(items[0]);
    const popover = await open();
    await pick(/^To budget item/, /Fuel/);
    await userEvent.type(within(popover).getByRole('textbox', { name: 'Amount' }), '5');
    await userEvent.click(within(popover).getByRole('button', { name: 'Move money' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The period is closed.'));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(within(popover).getByRole('textbox', { name: 'Amount' })).toHaveValue('5.00');
  });

  it('closes by Cancel and by Escape, and starts over the next time it opens', async () => {
    renderPopover(items[0]);
    let popover = await open();
    await userEvent.type(within(popover).getByRole('textbox', { name: 'Amount' }), '7');
    await userEvent.click(within(popover).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    popover = await open();
    expect(within(popover).getByRole('textbox', { name: 'Amount' })).toHaveValue('');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(transfer).not.toHaveBeenCalled();
  });
});

describe("a wide budget row's Move money", () => {
  const edit = {
    budgetOf: (row: BudgetPeriodItem) => parseFloat(String(row.calculated_budget)),
    isEditing: () => false,
    editingValue: () => '',
    startEdit: vi.fn(),
    change: vi.fn(),
    keyDown: vi.fn(),
    blur: vi.fn(),
  };

  it("opens the page's popover on the row's button, not its dialog", async () => {
    const actions: BudgetRowActions = {
      edit, view: vi.fn(), editItem: vi.fn(), retire: vi.fn(), transfer: vi.fn(), activity: vi.fn(),
      transferPopover: (row, trigger) => (
        <BudgetTransferPopover item={row} budgetPeriodItems={items} periodUuid="period-9" onSuccess={onSuccess}>
          {trigger}
        </BudgetTransferPopover>
      ),
    };
    render(
      <Theme>
        <MemoryRouter>
          <BudgetItemDesktopRow item={items[2]} actions={actions} />
        </MemoryRouter>
      </Theme>,
    );
    const popover = await open();
    expect(within(popover).getByRole('button', { name: 'From budget item Selected: Monthly: Fuel' })).toBeInTheDocument();
    expect(actions.transfer).not.toHaveBeenCalled();
  });
});
