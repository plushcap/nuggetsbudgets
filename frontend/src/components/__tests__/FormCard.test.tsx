import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button, Theme } from '@radix-ui/themes';
import FormCard from '../FormCard';
import FormActions from '../FormActions';

const show = (ui: React.ReactElement) => render(<Theme>{ui}</Theme>);

describe('FormCard', () => {
  it('with a submit handler is a form in a card, which leaves validation to the page', async () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    const { container } = show(
      <FormCard onSubmit={onSubmit} label="Add account">
        <input aria-label="Name" required />
        <FormActions>
          <Button type="submit">Create account</Button>
        </FormActions>
      </FormCard>,
    );
    const form = screen.getByRole('form', { name: 'Add account' });
    expect(form).toHaveAttribute('novalidate');
    expect(form.closest('.rt-Card')).toBe(container.querySelector('.rt-Card'));
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  // A form's own shortcut (Add transaction's Ctrl+Enter); Enter in a field still submits it.
  it('hands the keys pressed in the form to an onKeyDown, and still submits on Enter', async () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    const onKeyDown = vi.fn();
    show(
      <FormCard onSubmit={onSubmit} onKeyDown={onKeyDown} label="Add account">
        <input aria-label="Name" />
        <FormActions>
          <Button type="submit">Create account</Button>
        </FormActions>
      </FormCard>,
    );
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'a{Enter}');
    expect(onKeyDown.mock.calls.map(([event]) => (event as React.KeyboardEvent).key)).toEqual(['a', 'Enter']);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('without one is only the card, for a page that has its own form', () => {
    const { container } = show(
      <FormCard>
        <input aria-label="Name" />
      </FormCard>,
    );
    expect(container.querySelector('form')).toBeNull();
    expect(container.querySelector('.rt-Card')).not.toBeNull();
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeInTheDocument();
  });

  it('pads the card 16px on a phone and 20px from sm', () => {
    const { container } = show(<FormCard>x</FormCard>);
    expect(container.querySelector('.rt-Card')!.className).toContain('[--card-padding:var(--space-4)]');
    expect(container.querySelector('.rt-Card')!.className).toContain('sm:[--card-padding:calc(20px*var(--scaling))]');
  });
});
