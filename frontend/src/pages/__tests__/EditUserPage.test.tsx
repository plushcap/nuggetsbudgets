import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import EditUserPage from '../EditUserPage';

const updateUserWithImage = vi.fn().mockResolvedValue({});
const updateUser = vi.fn().mockResolvedValue({});
const changeUserPassword = vi.fn().mockResolvedValue({});
const deleteAdminUserPasskey = vi.fn().mockResolvedValue({});
const setUserDeploymentAdmin = vi.fn().mockResolvedValue({});
const reauthenticateWithPassword = vi.fn().mockResolvedValue({ reauthenticated: true, validForSeconds: 300 });
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    updateUserWithImage: (...args: unknown[]) => updateUserWithImage(...args),
    updateUser: (...args: unknown[]) => updateUser(...args),
    changeUserPassword: (...args: unknown[]) => changeUserPassword(...args),
    deleteAdminUserPasskey: (...args: unknown[]) => deleteAdminUserPasskey(...args),
    setUserDeploymentAdmin: (...args: unknown[]) => setUserDeploymentAdmin(...args),
    reauthenticateWithPassword: (...args: unknown[]) => reauthenticateWithPassword(...args),
    isPasskeySupported: () => false,
  };
});

/** The server's step-up refusal, the way base.ts builds an API error for a 403. */
const reauthRequired = () =>
  Object.assign(new Error('Confirm your password or passkey to continue'), {
    status: 403,
    response: { data: { error: 'Confirm your password or passkey to continue', code: 'REAUTH_REQUIRED' } },
  });

const adminUser = {
  id: 1,
  uuid: 'user-1',
  first_name: 'Ada',
  last_name: 'Lovelace',
  email: 'ada@example.com',
  is_deployment_admin: false,
  default_color: '#3B82F6',
  icon: 'User',
  profile_image: null,
  is_locked: false,
  login_disabled: false,
};

// Stable references, as query data is.
const adminUsers = [adminUser];
const emptyArr: never[] = [];
const users = vi.hoisted(() => ({ list: null as unknown[] | null }));
const passkeyList = vi.hoisted(() => ({ list: null as unknown[] | null }));

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  return {
    ...actual,
    useAdminUsersQuery: () => ({ data: users.list ?? adminUsers, isLoading: false }),
    useAdminUserPasskeysQuery: () => ({ data: passkeyList.list ?? emptyArr, isLoading: false, refetch: vi.fn() }),
    usePasswordPolicy: () => ({ minLength: 12, maxBytes: 72, requireComplexity: false }),
  };
});

// The signed-in admin is someone else, unless a test says it is the account being edited.
const signedIn = vi.hoisted(() => ({ id: 999 }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: signedIn.id } }),
}));

const navigate = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigate, useParams: () => ({ uuid: 'user-1' }) };
});
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
import toast from 'react-hot-toast';

const renderPage = () => renderWithProviders(<Theme><EditUserPage /></Theme>);

/** One of the page's sections (Profile, Access, Password and passkeys, Lock account), by its heading. */
const section = (name: string) => screen.findByRole('region', { name });
/** Press a section's own button: each section saves by itself. */
const pressIn = async (name: string, button: string) =>
  userEvent.click(within(await section(name)).getByRole('button', { name: button }));

describe('EditUserPage (react-hook-form)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedIn.id = 999;
  });

  it('seeds the form from the loaded user and saves edits as multipart', async () => {
    renderPage();
    const firstName = await screen.findByDisplayValue('Ada');
    await userEvent.clear(firstName);
    await userEvent.type(firstName, 'Augusta');
    await pressIn('Profile', 'Save');
    await waitFor(() => expect(updateUserWithImage).toHaveBeenCalledTimes(1));
    const [uuidArg, formArg] = updateUserWithImage.mock.calls[0];
    expect(uuidArg).toBe('user-1');
    expect(formArg).toBeInstanceOf(FormData);
    expect(formArg.get('first_name')).toBe('Augusta');
    expect(formArg.get('last_name')).toBe('Lovelace');
    // The profile is one section of several: saving it stays on the page, and changes no access.
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Profile saved'));
    expect(navigate).not.toHaveBeenCalled();
    expect(setUserDeploymentAdmin).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("says which of the user's passkeys can't sign in without an email", async () => {
    const key = (id: string, deviceName: string, discoverable: boolean | null) => ({ id, deviceName, createdAt: '2026-01-02T00:00:00Z', discoverable });
    passkeyList.list = [key('a', 'Laptop', true), key('b', 'Old key', false), key('c', 'Phone', null)];
    try {
      renderPage();
      expect(await screen.findByText('Laptop')).toBeInTheDocument();
      expect(screen.getByText("Can't sign in without an email: they need to add a new passkey to replace it")).toBeInTheDocument();
      expect(screen.getByText('Not yet known to sign in without an email')).toBeInTheDocument();
      // One of each: the discoverable one says nothing.
      expect(screen.getAllByText(/sign in without an email/)).toHaveLength(2);
    } finally {
      passkeyList.list = null;
    }
  });

  it('names the user being edited in the header, as edited', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit Ada Lovelace' })).toBeInTheDocument();
    const lastName = screen.getByDisplayValue('Lovelace');
    await userEvent.clear(lastName);
    await userEvent.type(lastName, 'King');
    expect(screen.getByRole('heading', { level: 1, name: 'Edit Ada King' })).toBeInTheDocument();
  });

  it('says a user who is not there is not found, and goes back to the list', async () => {
    users.list = emptyArr;
    try {
      renderPage();
      expect(await screen.findByText('User not found')).toBeInTheDocument();
      expect(toast.error).toHaveBeenCalledWith('User not found');
      expect(navigate).toHaveBeenCalledWith('/settings/users');
    } finally {
      users.list = null;
    }
  });

  it('blocks save when the first name is cleared', async () => {
    renderPage();
    const firstName = await screen.findByDisplayValue('Ada');
    await userEvent.clear(firstName);
    await pressIn('Profile', 'Save');
    expect(await screen.findByText(/first name is required/i)).toBeInTheDocument();
    expect(updateUserWithImage).not.toHaveBeenCalled();
  });

  // A name longer than its column (100 characters) was sent, and the server answered an error.
  it('refuses a name longer than the server keeps, beside its field', async () => {
    renderPage();
    const lastName = await screen.findByDisplayValue('Lovelace');
    await userEvent.clear(lastName);
    await userEvent.click(lastName);
    await userEvent.paste('n'.repeat(101));
    await pressIn('Profile', 'Save');
    expect(await screen.findByText('Keep the last name to 100 characters')).toBeInTheDocument();
    expect(updateUserWithImage).not.toHaveBeenCalled();

    await userEvent.clear(lastName);
    const firstName = screen.getByDisplayValue('Ada');
    await userEvent.clear(firstName);
    await userEvent.click(firstName);
    await userEvent.paste('n'.repeat(101));
    await pressIn('Profile', 'Save');
    expect(await screen.findByText('Keep the first name to 100 characters')).toBeInTheDocument();
    expect(updateUserWithImage).not.toHaveBeenCalled();
  });

  // The picture's checks were toasts, from a raw file input; they show beside its button,
  // as on My Profile, by the server's types, names and size.
  it("says beside the picture's button why a file wasn't taken, and sends the next one", async () => {
    vi.mocked(toast.error).mockClear();
    // A chooser set to "All files" lets any file through the input's accept.
    const user = userEvent.setup({ applyAccept: false });
    renderPage();
    const button = await screen.findByRole('button', { name: 'Choose image' });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input).toHaveAttribute('tabindex', '-1');
    const hint = 'JPEG, PNG, GIF or WebP, up to 5 MB.';

    await user.upload(input, new File(['notes'], 'notes.txt', { type: 'text/plain' }));
    expect(button).toHaveAccessibleDescription(`Choose a JPEG, PNG, GIF or WebP image. ${hint}`);
    await user.upload(input, new File(['jpg'], 'photo.jfif', { type: 'image/jpeg' }));
    expect(button).toHaveAccessibleDescription(/^A picture named \.jfif isn't taken/);
    expect(toast.error).not.toHaveBeenCalled();

    await user.upload(input, new File(['png'], 'face.png', { type: 'image/png' }));
    expect(button).toHaveAccessibleDescription(hint);
    // With a picture chosen the button offers another, and the picture can be taken away again.
    // (once the file is read for its preview).
    await waitFor(() => expect(button).toHaveAccessibleName('Change image'));
    expect(screen.getByRole('button', { name: 'Remove image' })).toBeInTheDocument();
    await pressIn('Profile', 'Save');
    await waitFor(() => expect(updateUserWithImage).toHaveBeenCalledTimes(1));
    expect((updateUserWithImage.mock.calls[0][1] as FormData).get('profile_image')).toHaveProperty('name', 'face.png');
  });

  // The colour and icon had no checks and no message; bounded as My Profile bounds them,
  // a problem shows beside its picker, read with it.
  it('refuses a colour My Profile would refuse, beside the colour picker', async () => {
    users.list = [{ ...adminUser, default_color: '#3B82F6FF' }];
    try {
      renderPage();
      await screen.findByDisplayValue('Ada');
      await pressIn('Profile', 'Save');
      expect(await screen.findByText('Give the colour as #RRGGBB')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Color/ })).toHaveAccessibleDescription('Give the colour as #RRGGBB');
      expect(updateUserWithImage).not.toHaveBeenCalled();
    } finally {
      users.list = null;
    }
  });

  it('removes a picture: the save says so to the server', async () => {
    users.list = [{ ...adminUser, profile_image: '/api/images/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' }];
    try {
      renderPage();
      await userEvent.click(await screen.findByRole('button', { name: 'Remove image' }));
      expect(screen.getByRole('button', { name: 'Choose image' })).toBeInTheDocument();
      await pressIn('Profile', 'Save');
      await waitFor(() => expect(updateUserWithImage).toHaveBeenCalledTimes(1));
      expect((updateUserWithImage.mock.calls[0][1] as FormData).get('remove_profile_image')).toBe('true');
    } finally {
      users.list = null;
    }
  });

  describe('Access', () => {
    it('grants deployment administrator through its own endpoint, and sends nothing that did not change', async () => {
      renderPage();
      const access = await section('Access');
      await userEvent.click(within(access).getByRole('switch', { name: /^Deployment administrator/ }));
      await pressIn('Access', 'Save');
      await waitFor(() => expect(setUserDeploymentAdmin).toHaveBeenCalledWith('user-1', true));
      expect(updateUser).not.toHaveBeenCalled();
      expect(updateUserWithImage).not.toHaveBeenCalled();
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Access saved'));
      expect(navigate).not.toHaveBeenCalled();
    });

    it("asks for the admin's own password when the server wants it, then grants", async () => {
      setUserDeploymentAdmin.mockRejectedValueOnce(reauthRequired());
      renderPage();
      const access = await section('Access');
      await userEvent.click(within(access).getByRole('switch', { name: /^Deployment administrator/ }));
      await pressIn('Access', 'Save');

      const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
      await userEvent.type(within(prompt).getByLabelText('Password'), 'my own Passw0rd');
      await userEvent.click(within(prompt).getByRole('button', { name: 'Confirm' }));

      await waitFor(() => expect(setUserDeploymentAdmin).toHaveBeenCalledTimes(2));
      expect(reauthenticateWithPassword).toHaveBeenCalledWith('my own Passw0rd');
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Access saved'));
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('asks before turning sign-in off, saying the sessions end and the tokens stay', async () => {
      renderPage();
      const access = await section('Access');
      const signIn = within(access).getByRole('switch', { name: /^Sign-in allowed/ });
      expect(signIn).toBeChecked();
      await userEvent.click(signIn);
      await pressIn('Access', 'Save');
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('Turn off sign-in for Ada Lovelace?')).toBeInTheDocument();
      expect(within(dialog).getByText(/Every session ends/)).toBeInTheDocument();
      expect(within(dialog).getByText(/Their MCP tokens keep working/)).toBeInTheDocument();
      expect(updateUser).not.toHaveBeenCalled();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Turn off sign-in' }));
      await waitFor(() => expect(updateUser).toHaveBeenCalledWith('user-1', { login_disabled: true }));
      expect(setUserDeploymentAdmin).not.toHaveBeenCalled();
    });

    it('allows sign-in again for a service account without asking', async () => {
      users.list = [{ ...adminUser, login_disabled: true }];
      try {
        renderPage();
        const access = await section('Access');
        const signIn = within(access).getByRole('switch', { name: /^Sign-in allowed/ });
        expect(signIn).not.toBeChecked();
        await userEvent.click(signIn);
        await pressIn('Access', 'Save');
        await waitFor(() => expect(updateUser).toHaveBeenCalledWith('user-1', { login_disabled: false }));
        expect(screen.queryByRole('alertdialog')).toBeNull();
      } finally {
        users.list = null;
      }
    });

    it("shows the server's reason when it refuses, as the last deployment admin's demotion", async () => {
      const refused = Object.assign(new Error('Cannot remove the last deployment admin'), { status: 409, code: 'LAST_ADMIN' });
      setUserDeploymentAdmin.mockRejectedValueOnce(refused);
      users.list = [{ ...adminUser, is_deployment_admin: true }];
      try {
        renderPage();
        const access = await section('Access');
        await userEvent.click(within(access).getByRole('switch', { name: /^Deployment administrator/ }));
        await pressIn('Access', 'Save');
        await waitFor(() => expect(setUserDeploymentAdmin).toHaveBeenCalledWith('user-1', false));
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Cannot remove the last deployment admin'));
        expect(toast.success).not.toHaveBeenCalled();
      } finally {
        users.list = null;
      }
    });

    it('offers no change of access, and no lock, on your own account', async () => {
      signedIn.id = adminUser.id;
      renderPage();
      const access = await section('Access');
      expect(within(access).getByRole('switch', { name: /^Deployment administrator/ })).toBeDisabled();
      expect(within(access).getByRole('switch', { name: /^Sign-in allowed/ })).toBeDisabled();
      expect(within(access).queryByRole('button', { name: 'Save' })).toBeNull();
      const lock = await section('Lock account');
      expect(within(lock).getByText(/You can’t lock your own account/)).toBeInTheDocument();
      expect(within(lock).queryByRole('button')).toBeNull();
    });
  });

  describe('Lock account', () => {
    it('says the sessions and the MCP tokens end, asks, and locks once confirmed', async () => {
      renderPage();
      const lock = await section('Lock account');
      expect(within(lock).getByText(/Ends every session and MCP token for this person/)).toBeInTheDocument();
      await pressIn('Lock account', 'Lock account');
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('Lock Ada Lovelace’s account?')).toBeInTheDocument();
      expect(within(dialog).getByText(/Every MCP token is revoked/)).toBeInTheDocument();
      expect(updateUser).not.toHaveBeenCalled();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Lock account' }));
      await waitFor(() => expect(updateUser).toHaveBeenCalledWith('user-1', { is_locked: true }));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith('User locked successfully'));
    });

    it('locks nothing when the confirmation is cancelled', async () => {
      renderPage();
      await pressIn('Lock account', 'Lock account');
      await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(updateUser).not.toHaveBeenCalled();
    });

    it('unlocks a locked account without asking', async () => {
      users.list = [{ ...adminUser, is_locked: true }];
      try {
        renderPage();
        const lock = await section('Lock account');
        expect(within(lock).getByText('Locked')).toBeInTheDocument();
        await pressIn('Lock account', 'Unlock account');
        await waitFor(() => expect(updateUser).toHaveBeenCalledWith('user-1', { is_locked: false }));
        expect(screen.queryByRole('alertdialog')).toBeNull();
      } finally {
        users.list = null;
      }
    });
  });

  describe('Password and passkeys', () => {
    const openReset = async () => {
      await pressIn('Password and passkeys', 'Reset password');
      return screen.findByRole('dialog', { name: 'Reset password' });
    };

    it('resets the password in a dialog that says what ends, and that they choose their own next', async () => {
      renderPage();
      const dialog = await openReset();
      expect(within(dialog).getByText(/Every session and MCP token of theirs ends, their passkeys are removed/)).toBeInTheDocument();
      await userEvent.type(within(dialog).getByLabelText(/^New password/), 'tall green marmot 42');
      await userEvent.type(within(dialog).getByLabelText(/^Confirm new password/), 'tall green marmot 42');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Reset password' }));
      await waitFor(() => expect(changeUserPassword).toHaveBeenCalledWith('user-1', { newPassword: 'tall green marmot 42' }));
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith('Password changed. They will be asked to choose their own when they next sign in.'),
      );
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Reset password' })).toBeNull());
    });

    it("asks for the admin's own password when the server wants it, then resets", async () => {
      changeUserPassword.mockRejectedValueOnce(reauthRequired());
      renderPage();
      const dialog = await openReset();
      await userEvent.type(within(dialog).getByLabelText(/^New password/), 'tall green marmot 42');
      await userEvent.type(within(dialog).getByLabelText(/^Confirm new password/), 'tall green marmot 42');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Reset password' }));

      const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
      await userEvent.type(within(prompt).getByLabelText('Password'), 'my own Passw0rd');
      await userEvent.click(within(prompt).getByRole('button', { name: 'Confirm' }));

      await waitFor(() => expect(changeUserPassword).toHaveBeenCalledTimes(2));
      expect(changeUserPassword).toHaveBeenLastCalledWith('user-1', { newPassword: 'tall green marmot 42' });
      expect(reauthenticateWithPassword).toHaveBeenCalledWith('my own Passw0rd');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Reset password' })).toBeNull());
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('keeps the form open, and says nothing went wrong, when the admin closes the prompt', async () => {
      changeUserPassword.mockRejectedValueOnce(reauthRequired());
      renderPage();
      const dialog = await openReset();
      await userEvent.type(within(dialog).getByLabelText(/^New password/), 'tall green marmot 42');
      await userEvent.type(within(dialog).getByLabelText(/^Confirm new password/), 'tall green marmot 42');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Reset password' }));

      const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
      await userEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: /Confirm it’s you/ })).toBeNull());
      expect(changeUserPassword).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('dialog', { name: 'Reset password' })).toBeInTheDocument();
      expect(toast.error).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
    });

    it('refuses, beside the field, a password the policy refuses or a confirmation that differs', async () => {
      renderPage();
      const dialog = await openReset();
      const password = within(dialog).getByLabelText(/^New password/);
      await userEvent.type(password, 'short');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Reset password' }));
      expect(await within(dialog).findByText(/at least 12 characters long/i)).toBeInTheDocument();
      expect(password).toHaveAttribute('aria-invalid', 'true');

      await userEvent.clear(password);
      await userEvent.type(password, 'tall green marmot 42');
      await userEvent.type(within(dialog).getByLabelText(/^Confirm new password/), 'tall green marmot 43');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Reset password' }));
      expect(await within(dialog).findByText('Passwords do not match')).toBeInTheDocument();
      expect(changeUserPassword).not.toHaveBeenCalled();

      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Reset password' })).toBeNull());
    });

    it('removes a passkey once confirmed', async () => {
      passkeyList.list = [{ id: 'cred-1', deviceName: 'Laptop', createdAt: '2026-01-02T00:00:00Z', discoverable: true }];
      try {
        renderPage();
        await userEvent.click(await screen.findByRole('button', { name: 'Delete passkey Laptop' }));
        const dialog = await screen.findByRole('alertdialog');
        expect(within(dialog).getByText(/Are you sure you want to delete Laptop\?/)).toBeInTheDocument();
        await userEvent.click(within(dialog).getByRole('button', { name: 'Delete passkey' }));
        await waitFor(() => expect(deleteAdminUserPasskey).toHaveBeenCalledWith('user-1', 'cred-1'));
      } finally {
        passkeyList.list = null;
      }
    });

    it('says so when the account has no passkey', async () => {
      renderPage();
      expect(within(await section('Password and passkeys')).getByText('No passkeys')).toBeInTheDocument();
    });
  });
});
