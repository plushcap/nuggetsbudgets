import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import McpAccessPage from '../McpAccessPage';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    tenants: [{ uuid: 'ledger-1', name: 'Household', organizationName: 'Family' }],
    activeTenant: { uuid: 'ledger-1', name: 'Household' },
  }),
}));

const api = vi.hoisted(() => ({
  getMcpTokens: vi.fn(),
  mintMcpToken: vi.fn(),
  revokeMcpToken: vi.fn(),
  reauthenticateWithPassword: vi.fn(),
  reauthenticateWithPasskey: vi.fn(),
  getUserPasskeys: vi.fn(),
  isPasskeySupported: vi.fn(),
}));
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    getMcpTokens: () => api.getMcpTokens(),
    mintMcpToken: (request: unknown) => api.mintMcpToken(request),
    revokeMcpToken: (uuid: string) => api.revokeMcpToken(uuid),
    reauthenticateWithPassword: (password: string) => api.reauthenticateWithPassword(password),
    reauthenticateWithPasskey: () => api.reauthenticateWithPasskey(),
    getUserPasskeys: () => api.getUserPasskeys(),
    isPasskeySupported: () => api.isPasskeySupported(),
  };
});

/** An API error the way base.ts's handleResponse builds one for a 403. */
function apiError(status: number, code: string, message: string) {
  return Object.assign(new Error(message), { status, response: { data: { error: message, code } } });
}

const minted = {
  token: 'eyJ.minted.token',
  uuid: 'token-1',
  jti: 'jti-1',
  label: 'claude-desktop',
  audience: 'mcp',
  scope: 'read',
  tenantUuid: 'ledger-1',
  createdAt: '2026-10-27T00:00:00.000Z',
  expiresAt: '2027-10-27T00:00:00.000Z',
};

const renderPage = () => renderWithProviders(<Theme><McpAccessPage /></Theme>, { route: '/settings/mcp' });

async function startCreating() {
  const user = userEvent.setup();
  renderPage();
  await screen.findByText('No active tokens');
  // The header's button (the empty table offers the same one).
  await user.click(screen.getAllByRole('button', { name: 'Create token' })[0]);
  const dialog = await screen.findByRole('dialog', { name: 'New MCP token' });
  await user.click(within(dialog).getByRole('button', { name: 'Create token' }));
  return user;
}

describe('McpAccessPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getMcpTokens.mockResolvedValue([]);
    api.getUserPasskeys.mockResolvedValue([]);
    api.isPasskeySupported.mockReturnValue(false);
    api.reauthenticateWithPassword.mockResolvedValue({ reauthenticated: true, validForSeconds: 300 });
  });

  // Its text held —-style escapes, which JSX text shows as they are.
  it('shows its punctuation, not escape sequences', async () => {
    let answer: (tokens: unknown[]) => void = () => {};
    api.getMcpTokens.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    renderPage();
    expect(await screen.findByText('Loading tokens…')).toBeInTheDocument();
    answer([]);
    expect(await screen.findByText('No active tokens')).toBeInTheDocument();
    expect(screen.getByText(/It can’t sign in to the website/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\\u[0-9a-f]{4}/i);
  });

  it('asks for the password when the server wants a fresh confirmation, then creates the token', async () => {
    api.mintMcpToken
      .mockRejectedValueOnce(apiError(403, 'REAUTH_REQUIRED', 'Confirm your password or passkey to continue'))
      .mockResolvedValueOnce(minted);
    const user = await startCreating();

    const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
    expect(api.mintMcpToken).toHaveBeenCalledTimes(1);
    expect(within(prompt).queryByRole('button', { name: /Use passkey/ })).not.toBeInTheDocument();
    await user.type(within(prompt).getByLabelText('Password'), 'S3cret!pass');
    await user.click(within(prompt).getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByRole('dialog', { name: 'Your new token' })).toBeInTheDocument();
    expect(api.reauthenticateWithPassword).toHaveBeenCalledWith('S3cret!pass');
    expect(api.mintMcpToken).toHaveBeenCalledTimes(2);
    // Defaults: read-only, one year, the active ledger.
    expect(api.mintMcpToken).toHaveBeenLastCalledWith({
      label: 'my-ai-agent',
      tenantUuid: 'ledger-1',
      scope: 'read',
      expiresIn: '365d',
    });
    expect(screen.queryByRole('dialog', { name: /Confirm it’s you/ })).not.toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('shows a wrong password in the prompt and does not retry until it is confirmed', async () => {
    api.mintMcpToken.mockRejectedValueOnce(apiError(403, 'REAUTH_REQUIRED', 'Confirm')).mockResolvedValueOnce(minted);
    api.reauthenticateWithPassword
      .mockRejectedValueOnce(apiError(403, 'REAUTH_FAILED', 'That password is not correct'))
      .mockResolvedValueOnce({ reauthenticated: true, validForSeconds: 300 });
    const user = await startCreating();

    const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
    await user.type(within(prompt).getByLabelText('Password'), 'wrong');
    await user.click(within(prompt).getByRole('button', { name: 'Confirm' }));
    expect(await within(prompt).findByRole('alert')).toHaveTextContent('That password is not correct');
    expect(api.mintMcpToken).toHaveBeenCalledTimes(1);

    await user.clear(within(prompt).getByLabelText('Password'));
    await user.type(within(prompt).getByLabelText('Password'), 'right');
    await user.click(within(prompt).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByRole('dialog', { name: 'Your new token' })).toBeInTheDocument();
    expect(api.mintMcpToken).toHaveBeenCalledTimes(2);
  });

  it('creates nothing and shows no error when the prompt is cancelled', async () => {
    api.mintMcpToken.mockRejectedValue(apiError(403, 'REAUTH_REQUIRED', 'Confirm'));
    const user = await startCreating();

    const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
    await user.click(within(prompt).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Confirm it’s you/ })).not.toBeInTheDocument());
    expect(api.mintMcpToken).toHaveBeenCalledTimes(1);
    expect(api.reauthenticateWithPassword).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Your new token' })).not.toBeInTheDocument();
  });

  it('offers the user’s passkey when the browser supports one, and retries after it', async () => {
    api.isPasskeySupported.mockReturnValue(true);
    api.getUserPasskeys.mockResolvedValue([{ id: 'cred-1', deviceName: 'Laptop', createdAt: '2026-01-01T00:00:00Z' }]);
    api.reauthenticateWithPasskey.mockResolvedValue({ reauthenticated: true, validForSeconds: 300 });
    api.mintMcpToken.mockRejectedValueOnce(apiError(403, 'REAUTH_REQUIRED', 'Confirm')).mockResolvedValueOnce(minted);
    const user = await startCreating();

    const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
    await user.click(await within(prompt).findByRole('button', { name: /Use passkey/ }));
    expect(await screen.findByRole('dialog', { name: 'Your new token' })).toBeInTheDocument();
    expect(api.reauthenticateWithPasskey).toHaveBeenCalledTimes(1);
    expect(api.reauthenticateWithPassword).not.toHaveBeenCalled();
    expect(api.mintMcpToken).toHaveBeenCalledTimes(2);
  });

  it('reports other errors without asking to confirm', async () => {
    api.mintMcpToken.mockRejectedValue(apiError(403, 'TENANT_FORBIDDEN', 'You do not have access to that ledger'));
    await startCreating();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('You do not have access to that ledger'));
    expect(screen.queryByRole('dialog', { name: /Confirm it’s you/ })).not.toBeInTheDocument();
  });

  it('shows each token’s access', async () => {
    api.getMcpTokens.mockResolvedValue([
      { ...minted, uuid: 'a', label: 'reader', scope: 'read', tenantName: 'Household', lastUsedAt: null },
      { ...minted, uuid: 'b', label: 'writer', scope: 'read_write', tenantName: 'Household', lastUsedAt: null },
    ]);
    renderPage();
    const reader = (await screen.findByText('reader')).closest('tr')!;
    const writer = screen.getByText('writer').closest('tr')!;
    // Twice in a row: its Access column, and the line under the label that stands in for it on a narrow table.
    expect(within(reader as HTMLElement).getAllByText('Read only').length).toBeGreaterThan(0);
    expect(within(reader as HTMLElement).queryByText('Read and write')).not.toBeInTheDocument();
    expect(within(writer as HTMLElement).getAllByText('Read and write').length).toBeGreaterThan(0);
    expect(within(writer as HTMLElement).queryByText('Read only')).not.toBeInTheDocument();
  });

  it('shows the new token once, with the setup snippets that carry it', async () => {
    api.mintMcpToken.mockResolvedValue(minted);
    await startCreating();
    const dialog = await screen.findByRole('dialog', { name: 'Your new token' });
    expect(within(dialog).getByText(minted.token)).toBeInTheDocument();
    expect(within(dialog).getByText(new RegExp(`^claude mcp add --transport http nuggets \\S+/mcp --header "Authorization: Bearer ${minted.token}"$`))).toBeInTheDocument();
    expect(within(dialog).getByText(new RegExp(`"AUTH_HEADER": "Bearer ${minted.token}"`))).toBeInTheDocument();
  });

  it('shows the setup snippets on the page with a placeholder, never a token', async () => {
    renderPage();
    await screen.findByText('No active tokens');
    expect(screen.getByRole('heading', { name: 'Claude Code' })).toBeInTheDocument();
    expect(screen.getByText(/--header "Authorization: Bearer <token>"/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Claude Desktop' })).toBeInTheDocument();
    expect(screen.getByText(/"AUTH_HEADER": "Bearer <token>"/)).toBeInTheDocument();
  });

  it('counts the tokens: active, read and write, and expiring within 30 days', async () => {
    const inDays = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    api.getMcpTokens.mockResolvedValue([
      { ...minted, uuid: 'a', label: 'reader', scope: 'read', tenantName: 'Household', lastUsedAt: null, expiresAt: inDays(200) },
      { ...minted, uuid: 'b', label: 'writer', scope: 'read_write', tenantName: 'Household', lastUsedAt: null, expiresAt: inDays(10) },
      { ...minted, uuid: 'c', label: 'second writer', scope: 'read_write', tenantName: 'Household', lastUsedAt: null, expiresAt: inDays(29) },
    ]);
    renderPage();
    await screen.findByText('reader');
    const figure = (label: string) => screen.getByText(label).closest('.kv-row')?.querySelector('dd');
    expect(figure('Active')).toHaveTextContent(/^3$/);
    expect(figure('Read & write')).toHaveTextContent(/^2$/);
    expect(figure('Expiring in 30 days')).toHaveTextContent(/^2$/);
  });

  // Counted by the hour from when the page opened, a 30-day token made a minute later was 31 days off.
  it('counts a 30-day token made after the page opened as expiring, by the day', async () => {
    const opened = new Date(2026, 2, 10, 12, 0, 0).getTime();
    const day = 24 * 60 * 60 * 1000;
    vi.useFakeTimers({ toFake: ['Date'], now: opened });
    try {
      api.getMcpTokens.mockResolvedValue([
        { ...minted, uuid: 'a', label: 'just made', scope: 'read', tenantName: 'Household', lastUsedAt: null, expiresAt: new Date(opened + 30 * day + 60_000).toISOString() },
        { ...minted, uuid: 'b', label: 'a day more', scope: 'read', tenantName: 'Household', lastUsedAt: null, expiresAt: new Date(opened + 31 * day).toISOString() },
      ]);
      renderPage();
      await screen.findByText('just made');
      const figure = screen.getByText('Expiring in 30 days').closest('.kv-row')?.querySelector('dd');
      expect(figure).toHaveTextContent(/^1$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says when each token was last used and when it expires', async () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    api.getMcpTokens.mockResolvedValue([
      { ...minted, uuid: 'a', label: 'reader', scope: 'read', tenantName: 'Household', lastUsedAt: null, expiresAt: '2031-03-05T12:00:00.000Z' },
      { ...minted, uuid: 'b', label: 'writer', scope: 'read_write', tenantName: 'Household', lastUsedAt: daysAgo(5), expiresAt: '2031-03-05T12:00:00.000Z' },
    ]);
    renderPage();
    const reader = within((await screen.findByText('reader')).closest('tr') as HTMLElement);
    const writer = within(screen.getByText('writer').closest('tr') as HTMLElement);
    expect(reader.getByText('Never')).toBeInTheDocument();
    expect(writer.getByText('5 days ago')).toBeInTheDocument();
    expect(writer.getByText(new Date('2031-03-05T12:00:00.000Z').toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }))).toBeInTheDocument();
  });

  it('revokes a token from its row menu, after a confirmation', async () => {
    api.getMcpTokens.mockResolvedValue([{ ...minted, uuid: 'a', label: 'reader', scope: 'read', tenantName: 'Household', lastUsedAt: null }]);
    api.revokeMcpToken.mockResolvedValue({ message: 'revoked', uuid: 'a' });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Actions for reader' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Revoke' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Revoke token "reader"?' });
    expect(api.revokeMcpToken).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Revoke token' }));
    await waitFor(() => expect(api.revokeMcpToken).toHaveBeenCalledWith('a'));
    expect(toast.success).toHaveBeenCalledWith('Revoked "reader"');
  });

  it('says the tokens did not load, and loads them on Try again', async () => {
    api.getMcpTokens.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue([]);
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: "Your tokens didn't load" })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Try again/ }));
    expect(await screen.findByText('No active tokens')).toBeInTheDocument();
  });
});
