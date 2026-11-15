import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import ConvertToExpenseDialog from '../ConvertToExpenseDialog';

const update = vi.hoisted(() => vi.fn());
const usage = vi.hoisted(() => ({ balance: 0, definition_locked: false }));
vi.mock('../../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../hooks/queries')>();
  return {
    ...actual,
    useUpdateBudgetItemMutation: () => ({ mutateAsync: update, isPending: false }),
    useBudgetItemUsageQuery: (uuid: string | null) => ({ data: uuid ? usage : undefined, isLoading: false }),
  };
});
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const renderDialog = (rollover: boolean) => renderWithProviders(
  <Theme>
    <ConvertToExpenseDialog open onClose={vi.fn()} item={{ uuid: 'item-1', name: 'Car insurance', rollover }} />
  </Theme>,
);

describe('ConvertToExpenseDialog', () => {
  beforeEach(() => {
    update.mockReset().mockResolvedValue({});
    usage.balance = 0;
    usage.definition_locked = false;
  });

  it('keeps an envelope bill an envelope unless told otherwise', async () => {
    renderDialog(true);
    await userEvent.click(screen.getByRole('button', { name: 'Convert' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({
      uuid: 'item-1',
      data: { isbill: false, recurring_payment: false, type: 'Envelope', rollover: true },
    }));
  });

  it('makes a monthly bill a monthly expense, or an envelope when chosen', async () => {
    renderDialog(false);
    await userEvent.click(screen.getByRole('radio', { name: /Envelope/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Convert' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({
      uuid: 'item-1',
      data: { isbill: false, recurring_payment: false, type: 'Envelope', rollover: true },
    }));
  });

  // Once it has history, its kind is fixed: the other kind can't be chosen, the dialog says
  // why, and it converts as the kind it is, sending neither its type nor its rollover.
  it('disables the other kind for an item with history, says why, and converts it as it is', async () => {
    usage.definition_locked = true;
    renderDialog(false);
    expect(screen.getByRole('radio', { name: /Envelope/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /Monthly/ })).toBeEnabled();
    expect(screen.getByText(/the item has transactions or budget history/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Convert' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({
      uuid: 'item-1',
      data: { isbill: false, recurring_payment: false },
    }));
  });

  it("won't make a funded envelope monthly", async () => {
    usage.balance = 250;
    renderDialog(true);
    await userEvent.click(screen.getByRole('radio', { name: /Monthly/ }));
    expect(screen.getByText(/It holds \$250\.00/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Convert' })).toBeDisabled();
  });
});
