import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import PasswordInput from '../PasswordInput';

describe('PasswordInput', () => {
  it('hides what is typed until the eye is pressed, and hides it again', async () => {
    render(
      <Theme>
        <label htmlFor="pw">Password</label>
        <PasswordInput id="pw" autoComplete="current-password" />
      </Theme>,
    );
    const field = screen.getByLabelText('Password');
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveAttribute('autocomplete', 'current-password');

    await userEvent.type(field, 'correct horse');
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(field).toHaveAttribute('type', 'text');
    expect(field).toHaveValue('correct horse');

    await userEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(field).toHaveAttribute('type', 'password');
  });

  it('never submits the form it is in', async () => {
    let submitted = 0;
    render(
      <Theme>
        <form onSubmit={(e) => { e.preventDefault(); submitted += 1; }}>
          <PasswordInput aria-label="Password" />
        </form>
      </Theme>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(submitted).toBe(0);
  });

  it('hands its ref to the input, as react-hook-form needs', () => {
    let input: HTMLInputElement | null = null;
    render(
      <Theme>
        <PasswordInput aria-label="Password" ref={(el) => { input = el; }} />
      </Theme>,
    );
    expect(input).toBe(screen.getByLabelText('Password'));
  });
});
