import React, { useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button, Dialog, DropdownMenu, Theme } from '@radix-ui/themes';
import ConfirmationDialog from '../../components/ConfirmationDialog';
import { useReturnFocus } from '../useReturnFocus';

/** A dialog opened from state, as the retirement tabs' Edit buttons open theirs. */
const FromState: React.FC = () => {
  const [open, setOpen] = useState(false);
  const focus = useReturnFocus();
  return (
    <Theme>
      <Button onClick={() => setOpen(true)}>Edit Sam</Button>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Content {...focus.contentProps}>
          <Dialog.Title>Sam</Dialog.Title>
          <Dialog.Description>Sam’s plan</Dialog.Description>
          <Dialog.Close>
            <Button>Cancel</Button>
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Root>
    </Theme>
  );
};

/** A dialog opened from a menu item: back to the menu's trigger. */
const FromMenu: React.FC = () => {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const focus = useReturnFocus();
  return (
    <Theme>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          <Button ref={trigger}>Plan</Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content>
          <DropdownMenu.Item
            onSelect={() => {
              focus.from(trigger.current);
              setOpen(true);
            }}
          >
            Rename
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Content {...focus.contentProps}>
          <Dialog.Title>Rename</Dialog.Title>
          <Dialog.Description>A name</Dialog.Description>
        </Dialog.Content>
      </Dialog.Root>
    </Theme>
  );
};

const Confirming: React.FC = () => {
  const [open, setOpen] = useState(false);
  return (
    <Theme>
      <Button onClick={() => setOpen(true)}>Take out</Button>
      <ConfirmationDialog isOpen={open} title="Take Sam out?" message="Their figures go." onConfirm={() => setOpen(false)} onCancel={() => setOpen(false)} />
    </Theme>
  );
};

describe('useReturnFocus', () => {
  it('returns the focus to the button that opened a dialog from state', async () => {
    const user = userEvent.setup();
    render(<FromState />);
    await user.click(screen.getByRole('button', { name: 'Edit Sam' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Sam' })).toHaveFocus());
  });

  it('returns the focus to a menu’s trigger for a dialog opened from its item', async () => {
    const user = userEvent.setup();
    render(<FromMenu />);
    await user.click(screen.getByRole('button', { name: 'Plan' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Plan' })).toHaveFocus());
  });

  it('returns the focus from a confirmation to the control that asked', async () => {
    const user = userEvent.setup();
    render(<Confirming />);
    await user.click(screen.getByRole('button', { name: 'Take out' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Take out' })).toHaveFocus());
  });
});
