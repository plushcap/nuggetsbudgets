import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import ChangePasswordRequiredPage from '../ChangePasswordRequiredPage';

/**
 * The forced password change: what it sends, what it refuses before asking the server (with
 * the server's own policy), and that a changed password forgets this session, since the
 * server has ended it with the others.
 */

const auth = vi.hoisted(() => ({ forgetSession: vi.fn(), logout: vi.fn(async () => {}) }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { email: 'ada@example.com' }, forgetSession: auth.forgetSession, logout: auth.logout }),
}));
const policy = vi.hoisted(() => ({ current: { minLength: 12, maxBytes: 72, requireComplexity: false } }));
vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  return { ...actual, usePasswordPolicy: () => policy.current };
});
const api = vi.hoisted(() => ({ changePassword: vi.fn() }));
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return { ...actual, changePassword: (data: unknown) => api.changePassword(data) };
});
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
import toast from 'react-hot-toast';

const renderPage = () => renderWithProviders(<Theme><ChangePasswordRequiredPage /></Theme>);

const fill = async (current: string, next: string, confirm = next) => {
  await userEvent.type(screen.getByLabelText(/^current password/i), current);
  await userEvent.type(screen.getByLabelText(/^new password/i), next);
  await userEvent.type(screen.getByLabelText(/^confirm new password/i), confirm);
  await userEvent.click(screen.getByRole('button', { name: 'Change password' }));
};

describe('ChangePasswordRequiredPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.changePassword.mockResolvedValue({});
    policy.current = { minLength: 12, maxBytes: 72, requireComplexity: false };
  });

  it("is one card titled with the step, showing the server's password policy beside the new password", () => {
    policy.current = { minLength: 16, maxBytes: 72, requireComplexity: false };
    renderPage();
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Choose a new password']);
    expect(screen.getByLabelText(/^new password/i)).toHaveAccessibleDescription(/at least 16 characters/i);
    // It says what changing does to the person's sessions.
    expect(screen.getByText(/signs you out everywhere/i)).toBeInTheDocument();
  });

  it('says, as the new password is typed, where it stands against the policy', async () => {
    renderPage();
    const field = screen.getByLabelText(/^new password/i);
    await userEvent.type(field, 'too short');
    expect(field).toHaveAccessibleDescription(/at least 12 characters\..*Password must be at least 12 characters long/i);
    await userEvent.type(field, ' no longer');
    expect(field).toHaveAccessibleDescription(/Meets these rules\./);
    // The account's own address is part of the check.
    await userEvent.clear(field);
    await userEvent.type(field, 'ada@example.com and more');
    expect(field).toHaveAccessibleDescription(/Password must not contain your email address/);
    // Typing refuses nothing: only the submit does.
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('sends the current and the new password, then forgets the session the server ended', async () => {
    renderPage();
    await fill('temporary-from-admin', 'correct horse battery staple');
    await waitFor(() => expect(auth.forgetSession).toHaveBeenCalledTimes(1));
    expect(api.changePassword).toHaveBeenCalledWith({
      currentPassword: 'temporary-from-admin',
      newPassword: 'correct horse battery staple',
    });
    expect(toast.success).toHaveBeenCalledWith('Password changed. Sign in with your new password.');
  });

  it.each([
    ['a confirmation that differs', 'temporary-from-admin', 'correct horse battery staple', 'correct horse battery stapler', 'Passwords do not match'],
    ['a password under the policy', 'temporary-from-admin', 'too short', 'too short', /at least 12 characters/i],
    ['the current password again', 'correct horse battery staple', 'correct horse battery staple', 'correct horse battery staple', 'Choose a password different from your current one'],
  ])('refuses %s without asking the server', async (_what, current, next, confirm, message) => {
    renderPage();
    await fill(current, next, confirm);
    expect(toast.error).toHaveBeenCalledWith(typeof message === 'string' ? message : expect.stringMatching(message));
    expect(api.changePassword).not.toHaveBeenCalled();
    expect(auth.forgetSession).not.toHaveBeenCalled();
  });

  it("shows the server's reason when it refuses, and stays signed in to try again", async () => {
    api.changePassword.mockRejectedValue(new Error('Current password is incorrect'));
    renderPage();
    await fill('not-the-password', 'correct horse battery staple');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Current password is incorrect'));
    expect(auth.forgetSession).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Change password' })).toBeEnabled());
  });

  it('lets the person sign out instead', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(api.changePassword).not.toHaveBeenCalled();
  });
});
