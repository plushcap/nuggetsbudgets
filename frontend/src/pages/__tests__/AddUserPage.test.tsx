import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { renderWithProviders } from '../../test/renderWithProviders';
import { handleResponse } from '../../services/api/base';
import AddUserPage from '../AddUserPage';

const mutateAsync = vi.fn().mockResolvedValue({});
vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  return {
    ...actual,
    useCreateUserMutation: () => ({ mutateAsync, isPending: false }),
    usePasswordPolicy: () => ({ minLength: 12, maxBytes: 72, requireComplexity: false }),
  };
});
const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate };
});
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
const reauthenticateWithPassword = vi.fn().mockResolvedValue({ reauthenticated: true, validForSeconds: 300 });
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    reauthenticateWithPassword: (...args: unknown[]) => reauthenticateWithPassword(...args),
    isPasskeySupported: () => false,
  };
});

const renderPage = () => renderWithProviders(<Theme><AddUserPage /></Theme>);

/** The server's step-up refusal, as the API helpers reject with it. */
const reauthRequired = () =>
  handleResponse(
    new Response(JSON.stringify({ error: 'Confirm your password or passkey to continue', code: 'REAUTH_REQUIRED' }), { status: 403 })
  ).catch((error: unknown) => error);

const fillValid = async () => {
  await userEvent.type(screen.getByLabelText(/First name/), 'John');
  await userEvent.type(screen.getByLabelText(/Last name/), 'Doe');
  await userEvent.type(screen.getByLabelText(/Email/), 'john@example.com');
  await userEvent.type(screen.getByLabelText(/Temporary password/), 'tall green marmot 42');
};

describe('AddUserPage (react-hook-form)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('blocks submit and shows shared-schema validation on an empty form', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add user' }));
    expect(await screen.findByText(/first name is required/i)).toBeInTheDocument();
    expect(screen.getByText(/last name is required/i)).toBeInTheDocument();
    expect(screen.getByText(/valid email is required/i)).toBeInTheDocument();
    expect(screen.getByText(/at least 12 characters long/i)).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('ties each message to its field, so a screen reader reads it there', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Add user' }));
    const firstName = screen.getByRole('textbox', { name: 'First name' });
    await waitFor(() => expect(firstName).toHaveAttribute('aria-invalid', 'true'));
    expect(firstName).toHaveAccessibleDescription(/first name is required/i);
    expect(screen.getByRole('textbox', { name: 'Email' })).toHaveAccessibleDescription(/valid email is required/i);
    // The password's error is read first, then its hint.
    expect(screen.getByLabelText(/Temporary password/)).toHaveAccessibleDescription(/^Password must be at least 12 characters long.*first sign-in\.$/i);
  });

  it('submits the user fields on a valid fill', async () => {
    renderPage();
    // Each field is found by its label.
    await userEvent.type(screen.getByLabelText(/First name/), 'John');
    await userEvent.type(screen.getByLabelText(/Last name/), 'Doe');
    await userEvent.type(screen.getByLabelText(/Email/), 'John@Example.com');
    await userEvent.type(screen.getByLabelText(/Temporary password/), 'tall green marmot 42');
    await userEvent.click(screen.getByRole('button', { name: 'Add user' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const arg = mutateAsync.mock.calls[0][0];
    expect(arg.first_name).toBe('John');
    expect(arg.email).toBe('john@example.com'); // lowercased by schema
    expect(arg.password).toBe('tall green marmot 42');
    expect(navigate).toHaveBeenCalledWith('/settings/users');
  });

  it("asks for the admin's own password when the server wants it, then creates the user", async () => {
    mutateAsync.mockRejectedValueOnce(await reauthRequired());
    renderPage();
    await fillValid();
    await userEvent.click(screen.getByRole('button', { name: 'Add user' }));

    const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
    await userEvent.type(within(prompt).getByLabelText('Password'), 'my own Passw0rd');
    await userEvent.click(within(prompt).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2));
    expect(reauthenticateWithPassword).toHaveBeenCalledWith('my own Passw0rd');
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/settings/users'));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('creates nothing and stays on the form, without an error, when the admin closes the prompt', async () => {
    mutateAsync.mockRejectedValueOnce(await reauthRequired());
    renderPage();
    await fillValid();
    await userEvent.click(screen.getByRole('button', { name: 'Add user' }));

    const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
    await userEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Confirm it’s you/ })).toBeNull());
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  // A name longer than its column (100 characters) was sent, and the server answered an error.
  it('refuses a name longer than the server keeps, beside its field, and sends nothing', async () => {
    renderPage();
    const firstName = screen.getByLabelText(/First name/);
    const lastName = screen.getByLabelText(/Last name/);
    await userEvent.click(firstName);
    await userEvent.paste('n'.repeat(101));
    await userEvent.click(lastName);
    await userEvent.paste('n'.repeat(101));
    await userEvent.type(screen.getByLabelText(/Email/), 'john@example.com');
    await userEvent.type(screen.getByLabelText(/Temporary password/), 'tall green marmot 42');
    await userEvent.click(screen.getByRole('button', { name: 'Add user' }));
    expect(await screen.findByText('Keep the first name to 100 characters')).toBeInTheDocument();
    expect(screen.getByText('Keep the last name to 100 characters')).toBeInTheDocument();
    expect(firstName).toHaveAccessibleDescription('Keep the first name to 100 characters');
    expect(mutateAsync).not.toHaveBeenCalled();

    // Exactly 100 characters is sent.
    await userEvent.clear(firstName);
    await userEvent.click(firstName);
    await userEvent.paste('f'.repeat(100));
    await userEvent.clear(lastName);
    await userEvent.click(lastName);
    await userEvent.paste('l'.repeat(100));
    await userEvent.click(screen.getByRole('button', { name: 'Add user' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0]).toMatchObject({ first_name: 'f'.repeat(100), last_name: 'l'.repeat(100) });
  });

  it('says an invitation is usually better, and that the password is replaced at first sign-in', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Add user' })).toBeInTheDocument();
    expect(screen.getByText('An invitation is usually better')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Organization' })).toHaveAttribute('href', '/settings/organization');
    expect(screen.getByLabelText(/Temporary password/)).toHaveAccessibleDescription(/asked to change it at first sign-in/);
  });

  it('shows the temporary password on request, to read it to its user', async () => {
    renderPage();
    const password = screen.getByLabelText(/Temporary password/);
    expect(password).toHaveAttribute('type', 'password');
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(password).toHaveAttribute('type', 'text');
    await userEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(password).toHaveAttribute('type', 'password');
  });

  it('goes back to the list on Cancel, creating nothing', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(navigate).toHaveBeenCalledWith('/settings/users');
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  // The page read `response.data.error` itself, so it showed "Validation failed"
  // instead of the reason in `message`, and the backend's "tenant" wording.
  it("toasts the server's reason, in Ledger wording, when the user can't be created", async () => {
    const refused = await handleResponse(
      new Response(
        JSON.stringify({ error: 'Validation failed', code: 'VALIDATION_ERROR', message: 'That person is already a member of this tenant.' }),
        { status: 400 }
      )
    ).catch((error: unknown) => error);
    mutateAsync.mockRejectedValueOnce(refused);
    renderPage();
    await userEvent.type(screen.getByLabelText(/First name/), 'John');
    await userEvent.type(screen.getByLabelText(/Last name/), 'Doe');
    await userEvent.type(screen.getByLabelText(/Email/), 'john@example.com');
    await userEvent.type(screen.getByLabelText(/Temporary password/), 'tall green marmot 42');
    await userEvent.click(screen.getByRole('button', { name: 'Add user' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('That person is already a member of this ledger.'));
    expect(navigate).not.toHaveBeenCalled();
  });
});
