import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import ConfirmationDialog, { type ConfirmationDialogProps } from '../ConfirmationDialog';

const open = (props: Partial<ConfirmationDialogProps> = {}) => {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <Theme>
      <ConfirmationDialog
        isOpen
        title="Remove this rule?"
        message="Imports stop matching on it."
        onConfirm={onConfirm}
        onCancel={onCancel}
        {...props}
      />
    </Theme>,
  );
  return { onConfirm, onCancel, dialog: screen.queryByRole('alertdialog') };
};

describe('ConfirmationDialog', () => {
  it('renders nothing while closed', () => {
    const { dialog } = open({ isOpen: false });
    expect(dialog).toBeNull();
  });

  it('is an alert dialog named by its title and described by its message', () => {
    const { dialog } = open();
    expect(dialog).toHaveAccessibleName('Remove this rule?');
    expect(dialog).toHaveAccessibleDescription('Imports stop matching on it.');
  });

  it('lists the details it is given', () => {
    const { dialog } = open({ details: ['12 transactions keep their merchant', 'The rule can be added again'] });
    const items = within(dialog!).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['•12 transactions keep their merchant', '•The rule can be added again']);
  });

  it('has no details block without details', () => {
    const { dialog } = open();
    expect(within(dialog!).queryByRole('list')).toBeNull();
    expect(within(dialog!).queryByText('Details')).toBeNull();
  });

  it('confirms with the confirming button, in the words it is given', async () => {
    const { onConfirm } = open({ confirmText: 'Remove', cancelText: 'Keep it' });
    expect(screen.getByRole('button', { name: 'Keep it' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('cancels with Cancel and with Escape', async () => {
    const { onConfirm, onCancel } = open();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    await userEvent.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('puts the focus on Cancel when it opens, so Enter can\'t confirm by accident', () => {
    open();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('makes the confirming button red for a danger, and leaves it the primary button otherwise', () => {
    open({ confirmText: 'Delete' });
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveAttribute('data-accent-color', 'red');
  });

  it.each(['warning', 'info', 'success'] as const)('keeps the primary button for a %s', (variant) => {
    open({ variant, confirmText: 'Continue' });
    expect(screen.getByRole('button', { name: 'Continue' })).not.toHaveAttribute('data-accent-color', 'red');
  });

  it('while the action runs, disables both buttons and ignores Escape', async () => {
    const { onCancel } = open({ isLoading: true });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('shows a custom icon in place of the kind\'s own', () => {
    open({ icon: <svg data-testid="own-icon" /> });
    expect(screen.getByTestId('own-icon')).toBeInTheDocument();
  });
});
