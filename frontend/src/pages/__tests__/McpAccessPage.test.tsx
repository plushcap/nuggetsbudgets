import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { useAgentsQuery } from '../../hooks/queries/conversations';
import McpAccessPage from '../McpAccessPage';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

const auth = vi.hoisted(() => ({ isDeploymentAdmin: false }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    tenants: [{ uuid: 'ledger-1', name: 'Household', organizationName: 'Family' }],
    activeTenant: { uuid: 'ledger-1', name: 'Household' },
    isDeploymentAdmin: auth.isDeploymentAdmin,
  }),
}));

const getAgents = vi.hoisted(() => vi.fn(() => Promise.resolve([])));
vi.mock('../../services/api/conversations', async (importOriginal) => ({ ...(await importOriginal<object>()), getAgents }));

const api = vi.hoisted(() => ({
  getMcpTokens: vi.fn(),
  mintMcpToken: vi.fn(),
  revokeMcpToken: vi.fn(),
  setMcpTokenLevel: vi.fn(),
  pauseAllMcpTokens: vi.fn(),
  getMcpToolLevels: vi.fn(),
  moveMcpTool: vi.fn(),
  resetMcpToolLevel: vi.fn(),
  resetAllMcpToolLevels: vi.fn(),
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
    setMcpTokenLevel: (uuid: string, level: number, raiseFor?: string) =>
      raiseFor === undefined ? api.setMcpTokenLevel(uuid, level) : api.setMcpTokenLevel(uuid, level, raiseFor),
    pauseAllMcpTokens: () => api.pauseAllMcpTokens(),
    getMcpToolLevels: () => api.getMcpToolLevels(),
    moveMcpTool: (name: string, level: number) => api.moveMcpTool(name, level),
    resetMcpToolLevel: (name: string) => api.resetMcpToolLevel(name),
    resetAllMcpToolLevels: () => api.resetAllMcpToolLevels(),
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
  level: 1,
  tenantUuid: 'ledger-1',
  createdAt: '2026-10-27T00:00:00.000Z',
  expiresAt: '2027-10-27T00:00:00.000Z',
  // As a listed token has them: no raise for a while.
  raisedUntil: null,
  fallbackLevel: null,
};

/** A level change's answer: the token at `level`, raised until `raisedUntil` (then `fallbackLevel`) or not. */
const levelAnswer = (level: number, raise: { raisedUntil: string; fallbackLevel: number } | null = null) => ({
  uuid: 'a',
  label: 'agent',
  level,
  raisedUntil: raise?.raisedUntil ?? null,
  fallbackLevel: raise?.fallbackLevel ?? null,
});

/** A tool as "What each level allows" lists it, at its own level unless `moved` says otherwise. */
const tool = (name: string, title: string, area: string, level: number, more: Record<string, unknown> = {}) => ({
  name,
  title,
  area,
  level,
  defaultLevel: level,
  movableLevels: level === 1 ? [1, 2, 3, 4] : [2, 3, 4],
  movesWith: [],
  alsoReadBy: [],
  ...more,
});

// The ledger's agents, under their own test (AgentsCard.test.tsx): here only when they are asked for.
vi.mock('../../components/chat/AgentsCard', () => ({
  default: function AgentsCard() {
    useAgentsQuery();
    return null;
  },
}));

const renderPage = () => renderWithProviders(<Theme><McpAccessPage /></Theme>, { route: '/settings/mcp' });

async function startCreating() {
  const user = userEvent.setup();
  renderPage();
  await screen.findByText('No active tokens');
  // The header's button (the empty table offers the same one).
  await user.click(screen.getAllByRole('button', { name: 'Create token' })[0]);
  const dialog = await screen.findByRole('dialog', { name: 'New MCP token' });
  await user.type(within(dialog).getByRole('textbox', { name: 'Agent name' }), 'Receipts');
  await user.click(within(dialog).getByRole('button', { name: 'Create token' }));
  return user;
}

describe('McpAccessPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.isDeploymentAdmin = false;
    api.getMcpTokens.mockResolvedValue([]);
    api.getMcpToolLevels.mockResolvedValue([]);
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
    // Defaults: level 1 (it only looks), one year, the active ledger.
    expect(api.mintMcpToken).toHaveBeenLastCalledWith({
      label: 'Receipts',
      tenantUuid: 'ledger-1',
      level: 1,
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

  it('shows each token’s access level, on its switch and on the line that stands in for it on a narrow table', async () => {
    api.getMcpTokens.mockResolvedValue([
      { ...minted, uuid: 'a', label: 'reader', level: 1, tenantName: 'Household', lastUsedAt: null },
      { ...minted, uuid: 'b', label: 'writer', level: 4, tenantName: 'Household', lastUsedAt: null },
      { ...minted, uuid: 'c', label: 'paused', level: 0, tenantName: 'Household', lastUsedAt: null },
    ]);
    renderPage();
    const row = (label: string) => within(screen.getByText(label).closest('tr') as HTMLElement);
    await screen.findByText('reader');
    const switchOf = (label: string) => row(label).getByRole('radiogroup', { name: `Access level of ${label}` });
    const checked = (label: string) => within(switchOf(label)).getByRole('radio', { checked: true });
    expect(checked('reader')).toHaveAccessibleName('1');
    expect(checked('writer')).toHaveAccessibleName('4');
    // Off is "Off", never 0.
    expect(checked('paused')).toHaveAccessibleName('Off');
    const labelCell = (label: string) => within(row(label).getByRole('rowheader'));
    expect(labelCell('reader').getByText('Level 1')).toBeInTheDocument();
    expect(labelCell('paused').getByText('Off')).toBeInTheDocument();
    expect(screen.queryByText('Level 0')).not.toBeInTheDocument();
  });

  it('lowers a token’s level at once, without asking for the password', async () => {
    api.getMcpTokens.mockResolvedValue([{ ...minted, uuid: 'a', label: 'agent', level: 3, tenantName: 'Household', lastUsedAt: null }]);
    api.setMcpTokenLevel.mockResolvedValue(levelAnswer(0));
    const user = userEvent.setup();
    renderPage();
    const row = within((await screen.findByText('agent')).closest('tr') as HTMLElement);
    await user.click(within(row.getByRole('radiogroup', { name: 'Access level of agent' })).getByRole('radio', { name: 'Off' }));
    await waitFor(() => expect(api.setMcpTokenLevel).toHaveBeenCalledWith('a', 0));
    expect(toast.success).toHaveBeenCalledWith('Turned "agent" off');
    expect(screen.queryByRole('dialog', { name: /Confirm it’s you/ })).not.toBeInTheDocument();
  });

  it('asks how long a raise lasts, then for the password when the server wants it, and raises it for good', async () => {
    api.getMcpTokens.mockResolvedValue([{ ...minted, uuid: 'a', label: 'agent', level: 1, tenantName: 'Household', lastUsedAt: null }]);
    api.setMcpTokenLevel
      .mockRejectedValueOnce(apiError(403, 'REAUTH_REQUIRED', 'Confirm your password or passkey to continue'))
      .mockResolvedValueOnce(levelAnswer(3));
    const user = userEvent.setup();
    renderPage();
    const row = within((await screen.findByText('agent')).closest('tr') as HTMLElement);
    await user.click(within(row.getByRole('radiogroup', { name: 'Access level of agent' })).getByRole('radio', { name: '3' }));

    const raise = await screen.findByRole('dialog', { name: 'Raise "agent" to level 3' });
    const lengths = within(raise).getByRole('radiogroup', { name: 'How long' });
    expect(within(lengths).getByRole('radio', { checked: true })).toHaveAccessibleName('1 hour');
    expect(api.setMcpTokenLevel).not.toHaveBeenCalled();
    await user.click(within(lengths).getByRole('radio', { name: 'Until I change it' }));
    await user.click(within(raise).getByRole('button', { name: 'Raise' }));

    const prompt = await screen.findByRole('dialog', { name: /Confirm it’s you/ });
    await user.type(within(prompt).getByLabelText('Password'), 'S3cret!pass');
    await user.click(within(prompt).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.setMcpTokenLevel).toHaveBeenCalledTimes(2));
    expect(api.setMcpTokenLevel).toHaveBeenLastCalledWith('a', 3);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('"agent" is now at level 3'));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('changes a level from the row’s menu too, where the table is too narrow for the switch', async () => {
    api.getMcpTokens.mockResolvedValue([{ ...minted, uuid: 'a', label: 'agent', level: 2, tenantName: 'Household', lastUsedAt: null }]);
    api.setMcpTokenLevel.mockResolvedValue(levelAnswer(1));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Actions for agent' }));
    expect(await screen.findByRole('menuitemradio', { name: 'Level 2' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('menuitemradio', { name: 'Level 1' }));
    await waitFor(() => expect(api.setMcpTokenLevel).toHaveBeenCalledWith('a', 1));
  });

  it('makes a token at the level chosen in the dialog', async () => {
    api.mintMcpToken.mockResolvedValue({ ...minted, level: 2 });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('No active tokens');
    await user.click(screen.getAllByRole('button', { name: 'Create token' })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'New MCP token' });
    const levels = within(dialog).getByRole('radiogroup', { name: 'Access level' });
    expect(within(levels).getByRole('radio', { checked: true })).toHaveAccessibleName('1');
    await user.click(within(levels).getByRole('radio', { name: '2' }));
    expect(within(dialog).getByText(/Also the day-to-day/)).toBeInTheDocument();
    // Every connection has a name of its own.
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }));
    expect(toast.error).toHaveBeenCalledWith('Give the agent a name');
    expect(api.mintMcpToken).not.toHaveBeenCalled();
    await user.type(within(dialog).getByRole('textbox', { name: 'Agent name' }), 'Receipts');
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }));
    await waitFor(() => expect(api.mintMcpToken).toHaveBeenCalledWith(expect.objectContaining({ level: 2 })));
  });

  it('lists what each level allows, a level at a time, by area', async () => {
    api.getMcpToolLevels.mockResolvedValue([
      tool('list_accounts', 'List accounts', 'Accounts', 1),
      tool('get_account', 'Get account', 'Accounts', 1),
      tool('accept_task', 'Accept task', 'Tasks', 2),
      tool('delete_transaction', 'Delete a transaction', 'Transactions', 4),
    ]);
    const user = userEvent.setup();
    renderPage();
    const card = within((await screen.findByRole('heading', { name: 'What each level allows' })).closest('section') as HTMLElement);
    expect(await card.findByText('List accounts · Get account')).toBeInTheDocument();
    expect(card.getByText(/Level 1 adds 2 tools\./)).toBeInTheDocument();
    expect(card.queryByText('Delete a transaction')).not.toBeInTheDocument();
    await user.click(card.getByRole('radio', { name: 'Level 4' }));
    expect(card.getByText('Delete a transaction')).toBeInTheDocument();
    expect(card.getByText(/Level 4 adds 1 tool to those of level 3 and below\./)).toBeInTheDocument();
    expect(card.queryByText('List accounts · Get account')).not.toBeInTheDocument();
  });

  it('raises a token for a while, and shows when the raise ends and the level it goes back to', async () => {
    const until = new Date(Date.now() + 15 * 60_000).toISOString();
    api.getMcpTokens.mockResolvedValue([{ ...minted, uuid: 'a', label: 'agent', level: 1, tenantName: 'Household', lastUsedAt: null }]);
    api.setMcpTokenLevel.mockResolvedValue(levelAnswer(4, { raisedUntil: until, fallbackLevel: 1 }));
    const user = userEvent.setup();
    renderPage();
    const row = within((await screen.findByText('agent')).closest('tr') as HTMLElement);
    await user.click(within(row.getByRole('radiogroup', { name: 'Access level of agent' })).getByRole('radio', { name: '4' }));
    const raise = await screen.findByRole('dialog', { name: 'Raise "agent" to level 4' });
    expect(within(raise).getByText(/goes back to level 1 by itself/)).toBeInTheDocument();
    await user.click(within(raise).getByRole('radio', { name: '15 minutes' }));
    await user.click(within(raise).getByRole('button', { name: 'Raise' }));
    await waitFor(() => expect(api.setMcpTokenLevel).toHaveBeenCalledWith('a', 4, '15m'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/^"agent" is at level 4: until .+, then level 1$/)));
    expect(screen.queryByRole('dialog', { name: /Raise/ })).not.toBeInTheDocument();
  });

  it('shows a raise on its token, and ends it at once when the token’s own level is chosen', async () => {
    const until = new Date(Date.now() + 60 * 60_000).toISOString();
    api.getMcpTokens.mockResolvedValue([
      { ...minted, uuid: 'a', label: 'agent', level: 3, raisedUntil: until, fallbackLevel: 1, tenantName: 'Household', lastUsedAt: null },
    ]);
    api.setMcpTokenLevel.mockResolvedValue(levelAnswer(1));
    const user = userEvent.setup();
    renderPage();
    const row = within((await screen.findByText('agent')).closest('tr') as HTMLElement);
    expect(row.getAllByText(/Until .+, then level 1/).length).toBeGreaterThan(0);
    await user.click(within(row.getByRole('radiogroup', { name: 'Access level of agent' })).getByRole('radio', { name: '1' }));
    await waitFor(() => expect(api.setMcpTokenLevel).toHaveBeenCalledWith('a', 1));
    expect(screen.queryByRole('dialog', { name: /Raise/ })).not.toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('"agent" is now at level 1');
  });

  it('loads the tokens again when a raise ends, so the token shows the level it went back to', async () => {
    const token = { ...minted, uuid: 'a', label: 'agent', tenantName: 'Household', lastUsedAt: null };
    api.getMcpTokens
      .mockResolvedValueOnce([{ ...token, level: 3, raisedUntil: new Date(Date.now() + 100).toISOString(), fallbackLevel: 1 }])
      .mockResolvedValue([{ ...token, level: 1, raisedUntil: null, fallbackLevel: null }]);
    renderPage();
    const row = within((await screen.findByText('agent')).closest('tr') as HTMLElement);
    expect(row.getAllByText(/Until .+, then level 1/).length).toBeGreaterThan(0);
    await waitFor(() => expect(row.queryByText(/Until /)).not.toBeInTheDocument(), { timeout: 3000 });
    expect(within(row.getByRole('radiogroup', { name: 'Access level of agent' })).getByRole('radio', { name: '1' })).toBeChecked();
  });

  it('turns every token off at once, after a confirmation', async () => {
    api.getMcpTokens.mockResolvedValue([
      { ...minted, uuid: 'a', label: 'reader', level: 1, tenantName: 'Household', lastUsedAt: null },
      { ...minted, uuid: 'b', label: 'writer', level: 4, tenantName: 'Household', lastUsedAt: null },
    ]);
    api.pauseAllMcpTokens.mockResolvedValue({ paused: 2 });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('reader');
    await user.click(screen.getByRole('button', { name: 'Turn all off' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Turn every token off?' });
    expect(within(confirm).getByText(/The 2 tokens that are on refuse every tool/)).toBeInTheDocument();
    expect(api.pauseAllMcpTokens).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Turn all off' }));
    await waitFor(() => expect(api.pauseAllMcpTokens).toHaveBeenCalledOnce());
    expect(toast.success).toHaveBeenCalledWith('Turned 2 tokens off');
  });

  it('marks a tool a deployment admin moved, with the level it came from', async () => {
    api.getMcpToolLevels.mockResolvedValue([
      tool('list_accounts', 'List accounts', 'Accounts', 1),
      tool('accept_task', 'Accept task', 'Tasks', 3, { defaultLevel: 2 }),
    ]);
    const user = userEvent.setup();
    renderPage();
    const card = within((await screen.findByRole('heading', { name: 'What each level allows' })).closest('section') as HTMLElement);
    await card.findByText('List accounts');
    expect(card.getByText(/A deployment admin moved 1 tool from its own level/)).toBeInTheDocument();
    await user.click(card.getByRole('radio', { name: 'Level 3' }));
    expect(card.getByText('Accept task (moved from 2)')).toBeInTheDocument();
    expect(card.queryByRole('button', { name: /Move/ })).not.toBeInTheDocument();
    expect(card.queryByRole('button', { name: 'Put every tool back' })).not.toBeInTheDocument();
  });

  it('lets a deployment admin move a tool, with the tools it moves with, never a tool that changes data to level 1', async () => {
    auth.isDeploymentAdmin = true;
    const tools = [
      tool('accept_task', 'Accept task', 'Tasks', 2, { movesWith: ['classify_transaction'] }),
      tool('classify_transaction', 'Classify a transaction', 'Transactions', 2, { movesWith: ['accept_task'] }),
    ];
    api.getMcpToolLevels.mockResolvedValue(tools);
    api.moveMcpTool.mockResolvedValue(tools.map((t) => ({ ...t, level: 3 })));
    const user = userEvent.setup();
    renderPage();
    const card = within((await screen.findByRole('heading', { name: 'What each level allows' })).closest('section') as HTMLElement);
    await user.click(card.getByRole('radio', { name: 'Level 2' }));
    await user.click(await card.findByRole('button', { name: 'Move Accept task' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move "Accept task"' });
    const levels = within(dialog).getByRole('radiogroup', { name: 'Level it needs' });
    expect(within(levels).queryByRole('radio', { name: 'Level 1' })).not.toBeInTheDocument();
    expect(within(dialog).getByText(/always share a level: Classify a transaction/)).toBeInTheDocument();
    await user.click(within(levels).getByRole('radio', { name: 'Level 3' }));
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(api.moveMcpTool).toHaveBeenCalledWith('accept_task', 3));
    expect(toast.success).toHaveBeenCalledWith('Moved "Accept task" to level 3, with 1 tool it moves with');
    // The answer is the whole list: both tools are at 3 now.
    await user.click(card.getByRole('radio', { name: 'Level 3' }));
    expect(await card.findByRole('button', { name: 'Move Classify a transaction' })).toHaveTextContent('Classify a transaction (moved from 2)');
  });

  it('puts a moved tool back at its own level, and every tool back at once', async () => {
    auth.isDeploymentAdmin = true;
    const moved = [tool('accept_task', 'Accept task', 'Tasks', 3, { defaultLevel: 2, movesWith: ['classify_transaction'] })];
    api.getMcpToolLevels.mockResolvedValue(moved);
    api.resetMcpToolLevel.mockResolvedValue(moved);
    api.resetAllMcpToolLevels.mockResolvedValue([]);
    const user = userEvent.setup();
    renderPage();
    const card = within((await screen.findByRole('heading', { name: 'What each level allows' })).closest('section') as HTMLElement);
    await user.click(await card.findByRole('radio', { name: 'Level 3' }));
    await user.click(card.getByRole('button', { name: 'Move Accept task' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move "Accept task"' });
    await user.click(within(dialog).getByRole('button', { name: 'Back to level 2' }));
    await waitFor(() => expect(api.resetMcpToolLevel).toHaveBeenCalledWith('accept_task'));
    expect(toast.success).toHaveBeenCalledWith('"Accept task" is back at level 2, with 1 tool it moves with');

    await user.click(card.getByRole('button', { name: 'Put every tool back' }));
    await waitFor(() => expect(api.resetAllMcpToolLevels).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith('Every tool is back at its own level');
  });

  it('warns a deployment admin when a tool that only reads is moved above another that reads the same', async () => {
    auth.isDeploymentAdmin = true;
    api.getMcpToolLevels.mockResolvedValue([
      tool('get_transaction', 'Get a transaction', 'Transactions', 1, { alsoReadBy: [{ name: 'classify_transaction', level: 2 }] }),
      tool('classify_transaction', 'Classify a transaction', 'Transactions', 2),
    ]);
    api.resetMcpToolLevel.mockResolvedValue([]);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Move Get a transaction' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move "Get a transaction"' });
    expect(within(dialog).queryByText(/Still read below/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: 'Level 3' }));
    expect(within(dialog).getByText(/Classify a transaction \(level 2\) reads what this tool reads/)).toBeInTheDocument();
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

  it('counts the tokens: active, able to change data (level 2 and up), and expiring within 30 days', async () => {
    const inDays = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    api.getMcpTokens.mockResolvedValue([
      { ...minted, uuid: 'a', label: 'reader', level: 1, tenantName: 'Household', lastUsedAt: null, expiresAt: inDays(200) },
      { ...minted, uuid: 'b', label: 'writer', level: 4, tenantName: 'Household', lastUsedAt: null, expiresAt: inDays(10) },
      { ...minted, uuid: 'c', label: 'second writer', level: 4, tenantName: 'Household', lastUsedAt: null, expiresAt: inDays(29) },
    ]);
    renderPage();
    await screen.findByText('reader');
    const figure = (label: string) => screen.getByText(label).closest('.kv-row')?.querySelector('dd');
    expect(figure('Active')).toHaveTextContent(/^3$/);
    expect(figure('Can change data')).toHaveTextContent(/^2$/);
    expect(figure('Expiring in 30 days')).toHaveTextContent(/^2$/);
  });

  // Counted by the hour from when the page opened, a 30-day token made a minute later was 31 days off.
  it('counts a 30-day token made after the page opened as expiring, by the day', async () => {
    const opened = new Date(2026, 2, 10, 12, 0, 0).getTime();
    const day = 24 * 60 * 60 * 1000;
    vi.useFakeTimers({ toFake: ['Date'], now: opened });
    try {
      api.getMcpTokens.mockResolvedValue([
        { ...minted, uuid: 'a', label: 'just made', level: 1, tenantName: 'Household', lastUsedAt: null, expiresAt: new Date(opened + 30 * day + 60_000).toISOString() },
        { ...minted, uuid: 'b', label: 'a day more', level: 1, tenantName: 'Household', lastUsedAt: null, expiresAt: new Date(opened + 31 * day).toISOString() },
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
      { ...minted, uuid: 'a', label: 'reader', level: 1, tenantName: 'Household', lastUsedAt: null, expiresAt: '2031-03-05T12:00:00.000Z' },
      { ...minted, uuid: 'b', label: 'writer', level: 4, tenantName: 'Household', lastUsedAt: daysAgo(5), expiresAt: '2031-03-05T12:00:00.000Z' },
    ]);
    renderPage();
    const reader = within((await screen.findByText('reader')).closest('tr') as HTMLElement);
    const writer = within(screen.getByText('writer').closest('tr') as HTMLElement);
    expect(reader.getByText('Never')).toBeInTheDocument();
    expect(writer.getByText('5 days ago')).toBeInTheDocument();
    expect(writer.getByText(new Date('2031-03-05T12:00:00.000Z').toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }))).toBeInTheDocument();
  });

  it('revokes a token from its row menu, after a confirmation', async () => {
    api.getMcpTokens.mockResolvedValue([{ ...minted, uuid: 'a', label: 'reader', level: 1, tenantName: 'Household', lastUsedAt: null }]);
    api.revokeMcpToken.mockResolvedValue({ message: 'revoked', uuid: 'a' });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Actions for reader' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Revoke' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Revoke token "reader"?' });
    const asked = getAgents.mock.calls.length;
    expect(api.revokeMcpToken).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Revoke token' }));
    await waitFor(() => expect(api.revokeMcpToken).toHaveBeenCalledWith('a'));
    expect(toast.success).toHaveBeenCalledWith('Revoked "reader"');
    // Its agent may be connected no more.
    await waitFor(() => expect(getAgents.mock.calls.length).toBeGreaterThan(asked));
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
