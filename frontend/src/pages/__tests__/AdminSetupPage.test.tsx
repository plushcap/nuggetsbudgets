import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import AdminSetupPage from '../AdminSetupPage';

const mutateAsync = vi.fn().mockResolvedValue({});
const setup = vi.hoisted(() => {
  const ok = { isLoading: false, isError: false, data: { setupComplete: false } } as Record<string, unknown>;
  return { ok, query: ok, refetch: vi.fn() };
});
// The policy GET /api/auth/password-policy answered with.
const policy = vi.hoisted(() => ({ current: { minLength: 12, maxBytes: 72, requireComplexity: false } }));
vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  return {
    ...actual,
    useSetupStatusQuery: () => setup.query,
    useSetupAdminMutation: () => ({ mutateAsync, isPending: false }),
    usePasswordPolicy: () => policy.current,
  };
});
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
import toast from 'react-hot-toast';

const renderPage = () => renderWithProviders(<Theme><AdminSetupPage /></Theme>);

/** Fills in every field, with this password (twice). */
async function fillIn(password: string) {
  await userEvent.type(screen.getByLabelText(/setup token/i), 'abc123');
  await userEvent.type(screen.getByLabelText(/first name/i), 'Owner');
  await userEvent.type(screen.getByLabelText(/^email/i), 'owner@example.com');
  await userEvent.type(screen.getByLabelText(/^password/i), password);
  await userEvent.type(screen.getByLabelText(/confirm password/i), password);
}

/**
 * Submits the form on a fake clock, so the test says when the page's one-second reload
 * runs and none is left to fire after the test, once its window is gone. With fireEvent:
 * userEvent and waitFor wait on a setTimeout, which the fake clock holds.
 */
async function submitOnFakeClock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.click(screen.getByRole('button', { name: /create administrator/i }));
  // The form's checks and the setup's answer are promises: let them settle.
  await act(() => vi.advanceTimersByTimeAsync(0));
}

/** Where the page sent the browser: once the admin is created it reloads at /, to read the new session. */
let navigatedTo: string | undefined;
const realLocation = window.location;

describe('AdminSetupPage', () => {
  // A failed probe used to count as "not complete" and offer to set up a new admin.
  it("shows a retry, not the first-run form, when the server doesn't say whether setup ran", async () => {
    setup.query = { isLoading: false, isError: true, error: new Error('down'), data: undefined, isFetching: false, refetch: setup.refetch };
    renderPage();
    expect(screen.getByRole('heading', { name: "Can't reach Nuggets", level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Welcome to Nuggets' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(setup.refetch).toHaveBeenCalled();
    setup.query = setup.ok;
  });

  it('names the first-run page with one h1', () => {
    renderPage();
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Welcome to Nuggets']);
  });

  beforeEach(() => {
    mutateAsync.mockClear();
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.success).mockClear();
    policy.current = { minLength: 12, maxBytes: 72, requireComplexity: false };
    navigatedTo = undefined;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new Proxy(realLocation, {
        set: (_target, prop, value) => {
          if (prop === 'href') navigatedTo = String(value);
          return true;
        },
        get: (target, prop) => Reflect.get(target, prop),
      }),
    });
  });

  afterEach(() => {
    // A reload a test left waiting on the fake clock goes with it, unrun.
    vi.useRealTimers();
    Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  });

  // The page used to ask for 8 characters while the server wanted 12 and a symbol
  // from a short list, so a password the page accepted was refused.
  it("checks the password with the server's policy and its message, and shows the rule", async () => {
    policy.current = { minLength: 16, maxBytes: 72, requireComplexity: false };
    renderPage();
    expect(screen.getByText(/at least 16 characters/i)).toBeInTheDocument();
    await fillIn('only 15 letters');
    await userEvent.click(screen.getByRole('button', { name: /create administrator/i }));
    // Beside the field, not in a toast: read first, then the rule.
    const password = screen.getByLabelText(/^password/i);
    await waitFor(() => expect(password).toHaveFocus());
    expect(password).toHaveAccessibleDescription(/^Password must be at least 16 characters long .*at least 16 characters/i);
    expect(toast.error).not.toHaveBeenCalled();
    expect(mutateAsync).not.toHaveBeenCalled();

    await userEvent.clear(password);
    await userEvent.clear(screen.getByLabelText(/confirm password/i));
    await userEvent.type(password, 'sixteen chars ok!');
    await userEvent.type(screen.getByLabelText(/confirm password/i), 'sixteen chars ok!');
    await submitOnFakeClock();
    expect(mutateAsync).toHaveBeenCalledTimes(1);
  });

  // The rule is checked as the password is typed, with the check the submit runs.
  it('says, as the password is typed, where it stands against the policy', async () => {
    renderPage();
    const password = screen.getByLabelText(/^password/i);
    await userEvent.type(password, 'too short');
    expect(password).toHaveAccessibleDescription(/at least 12 characters\..*Password must be at least 12 characters long/i);
    expect(password).not.toHaveAttribute('aria-invalid');
    await userEvent.type(password, ' no longer');
    expect(password).toHaveAccessibleDescription(/Meets these rules\./);
    // The email typed above it is part of the check.
    await userEvent.type(screen.getByLabelText(/^email/i), 'owner@example.com');
    await userEvent.clear(password);
    await userEvent.type(password, 'owner@example.com and more');
    expect(password).toHaveAccessibleDescription(/Password must not contain your email address/);
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  // Each problem beside its field, the first focused; nothing in a toast.
  it('says beside each field what is missing, and focuses the first', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText(/^email/i), 'not an address');
    await userEvent.type(screen.getByLabelText(/^password/i), 'sixteen chars ok!');
    await userEvent.type(screen.getByLabelText(/confirm password/i), 'sixteen chars ok?');
    await userEvent.click(screen.getByRole('button', { name: /create administrator/i }));

    const token = screen.getByLabelText(/setup token/i);
    await waitFor(() => expect(token).toHaveFocus());
    expect(token).toHaveAccessibleDescription(/^Setup token is required .*server log/);
    expect(screen.getByLabelText(/first name/i)).toHaveAccessibleDescription('First name is required');
    expect(screen.getByLabelText(/^email/i)).toHaveAccessibleDescription('Enter a valid email address');
    expect(screen.getByLabelText(/confirm password/i)).toHaveAccessibleDescription('Passwords do not match');
    expect(toast.error).not.toHaveBeenCalled();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('takes a passphrase with no capitals, digits or symbols', async () => {
    renderPage();
    await fillIn('correct horse battery staple');
    await submitOnFakeClock();
    expect(mutateAsync).toHaveBeenCalledTimes(1);
  });

  // It reloads to read the session the setup's answer set, once the toast has had a moment.
  it('reloads at / a second after the admin is created', async () => {
    renderPage();
    await fillIn('correct horse battery staple');
    await submitOnFakeClock();
    expect(toast.success).toHaveBeenCalledWith('Admin user created successfully!');
    act(() => vi.advanceTimersByTime(999));
    expect(navigatedTo).toBeUndefined();
    act(() => vi.advanceTimersByTime(1));
    expect(navigatedTo).toBe('/');
  });

  // The reload used to outlive the page: in a full run it fired after this file's window
  // was gone, "window is not defined", and failed the run.
  it('leaves no reload behind when the page closes within the second', async () => {
    const { unmount } = renderPage();
    await fillIn('correct horse battery staple');
    await submitOnFakeClock();
    expect(toast.success).toHaveBeenCalledTimes(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(navigatedTo).toBeUndefined();
  });

  it('sets no reload when the setup answers after the page has closed', async () => {
    let answer: (value: object) => void = () => {};
    mutateAsync.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const { unmount } = renderPage();
    await fillIn('correct horse battery staple');
    await submitOnFakeClock();
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => {
      answer({});
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(navigatedTo).toBeUndefined();
  });

  it('asks for the setup token from the server log', () => {
    renderPage();
    const token = screen.getByLabelText(/setup token/i);
    expect(token).toBeRequired();
    expect(token).toHaveAccessibleDescription(/server log/i);
  });

  it('sends the setup token with the new admin', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText(/setup token/i), '  abc123  ');
    await userEvent.type(screen.getByLabelText(/first name/i), 'Owner');
    await userEvent.type(screen.getByLabelText(/^email/i), 'owner@example.com');
    await userEvent.type(screen.getByLabelText(/^password/i), 'Very-Strong-Passw0rd!x');
    await userEvent.type(screen.getByLabelText(/confirm password/i), 'Very-Strong-Passw0rd!x');
    await submitOnFakeClock();
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(mutateAsync.mock.calls[0][0]).toEqual({
      setup_token: 'abc123',
      email: 'owner@example.com',
      password: 'Very-Strong-Passw0rd!x',
      first_name: 'Owner',
      last_name: '',
    });
  });

  it('does not submit without a setup token', async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText(/first name/i), 'Owner');
    await userEvent.type(screen.getByLabelText(/^email/i), 'owner@example.com');
    await userEvent.type(screen.getByLabelText(/^password/i), 'Very-Strong-Passw0rd!x');
    await userEvent.type(screen.getByLabelText(/confirm password/i), 'Very-Strong-Passw0rd!x');
    await userEvent.click(screen.getByRole('button', { name: /create administrator/i }));
    expect(mutateAsync).not.toHaveBeenCalled();
  });
});
