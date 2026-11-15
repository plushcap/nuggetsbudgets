import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import InfoPopover from '../InfoPopover';

const tip = () =>
  render(
    <Theme>
      <InfoPopover label="About the time zone">Today follows this zone.</InfoPopover>
      <button type="button">After</button>
    </Theme>,
  );

describe('InfoPopover', () => {
  it('is a named button, closed until it is used', () => {
    tip();
    expect(screen.getByRole('button', { name: 'About the time zone' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Today follows this zone.')).toBeNull();
  });

  it('opens on a click, named by its label and described by its text', async () => {
    tip();
    await userEvent.click(screen.getByRole('button', { name: 'About the time zone' }));
    const popover = screen.getByRole('dialog', { name: 'About the time zone' });
    expect(popover).toHaveAccessibleDescription('Today follows this zone.');
  });

  it('opens from the keyboard, and Escape closes it back on its button', async () => {
    tip();
    const button = screen.getByRole('button', { name: 'About the time zone' });
    button.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByText('Today follows this zone.')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByText('Today follows this zone.')).toBeNull();
    expect(button).toHaveFocus();
  });

  it('closes on Tab rather than trap the focus in a tip with nothing to tab to', async () => {
    tip();
    await userEvent.click(screen.getByRole('button', { name: 'About the time zone' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await userEvent.tab();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
