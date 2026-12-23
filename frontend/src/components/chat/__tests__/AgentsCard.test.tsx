import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { mockApi } from '../../../test/apiServer';
import { agent } from '../../../test/fixtures';
import AgentsCard from '../AgentsCard';

/** The ledger's agents in Settings: who they are, and what a member may change of them. */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));

const RECEIPTS = '0190a000-0101-7000-8000-000000000001';
const BUDGET = '0190a000-0101-7000-8000-000000000002';
const receipts = agent({ uuid: RECEIPTS, name: 'Receipts', is_default: true, purpose: 'Files receipts' });
const budget = agent({ uuid: BUDGET, name: 'Budget helper', connected: false, on_behalf_of: 'Alex Doe' });

let api: ReturnType<typeof mockApi>;
const show = (agents = [receipts, budget], enabled = true) => {
  api = mockApi({ 'GET /agents': agents, 'PUT /agents/:uuid': receipts, 'DELETE /agents/:uuid': { retired: true } });
  renderWithProviders(<Theme><AgentsCard enabled={enabled} /></Theme>);
  return userEvent.setup();
};
const menuOf = async (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(await screen.findByRole('button', { name: `Actions for the agent ${name}` }));

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('AgentsCard', () => {
  it('lists each agent with whose it is', async () => {
    show();
    const [first, second] = await screen.findAllByRole('listitem');
    expect(first).toHaveTextContent('Default');
    expect(first).toHaveTextContent('Sam Doe’s agent · Never used');
    expect(first).toHaveTextContent('Files receipts');
    expect(second).toHaveTextContent('Not connected');
    expect(second).toHaveTextContent('Alex Doe’s agent');
  });

  it('asks for nothing without a ledger open', () => {
    show([], false);
    expect(api.requests).toEqual([]);
  });

  it('makes another agent the default', async () => {
    const user = show();
    await menuOf(user, 'Budget helper');
    await user.click(await screen.findByRole('menuitem', { name: 'Make default' }));
    await waitFor(() => expect(api.calls('PUT /agents/:uuid')[0]).toMatchObject({ params: { uuid: BUDGET }, body: { is_default: true } }));
  });

  it('saves a name, icon and purpose, and refuses an icon that is not an emoji', async () => {
    const user = show();
    await menuOf(user, 'Receipts');
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit Receipts' }));
    const icon = dialog.getByRole('textbox', { name: 'Icon' });
    await user.clear(icon);
    await user.type(icon, 'x');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(icon).toHaveAccessibleDescription(/emoji/i));
    expect(api.calls('PUT /agents/:uuid')).toHaveLength(0);
    await user.clear(icon);
    await user.type(icon, '🛒');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PUT /agents/:uuid')[0]?.body).toEqual({ name: 'Receipts', icon: '🛒', purpose: 'Files receipts' }));
  });

  it('retires only an agent with no working token, after asking', async () => {
    const user = show();
    await menuOf(user, 'Receipts');
    expect(screen.queryByRole('menuitem', { name: 'Retire' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await menuOf(user, 'Budget helper');
    await user.click(await screen.findByRole('menuitem', { name: 'Retire' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Retire' }));
    await waitFor(() => expect(api.calls('DELETE /agents/:uuid')[0]?.params).toEqual({ uuid: BUDGET }));
  });

  it('gives nothing to change to someone who may not', async () => {
    show([agent({ uuid: RECEIPTS, name: 'Receipts', is_default: true, can_edit: false })]);
    await screen.findByText('Receipts');
    expect(screen.queryByRole('button', { name: /^Actions/ })).not.toBeInTheDocument();
  });
});
