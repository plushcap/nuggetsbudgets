import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { QueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { removeSessionData } from '../../hooks/queries/invalidation';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest } from '../../test/apiServer';
import { agent, chatAgent, chatMessage, chatPerson, conversation, conversationList } from '../../test/fixtures';
import AgentChatPage from '../AgentChatPage';

/**
 * Agent Chat against the API: the list and the views, the conversation beside it on a wide
 * screen and alone on a narrow one, and what is sent when someone replies, reacts, marks one
 * handled or closes it.
 */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ toast, default: toast }));
const auth = vi.hoisted(() => ({ user: { uuid: 'josh' }, activeTenant: { uuid: 'home' } }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

// jsdom lacks the pointer-capture APIs Radix Select calls.
Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const ASK = '0190a000-0103-7000-8000-000000000001';
const DONE = '0190a000-0103-7000-8000-000000000002';
const TX = '0190a000-0104-7000-8000-000000000001';

const receipts = chatAgent();
const ask = conversation({
  uuid: ASK,
  waiting: [{ party: null, reason: 'question', since: '2026-11-14T09:00:00.000Z' }],
  waiting_on_me: true,
  messages: [
    chatMessage({
      seq: 1,
      kind: 'question',
      body: 'Which budget is this order? <b>https://nuggets.example/transactions/0190a000-0104-7000-8000-000000000001</b> **Thanks**',
      links: [{ type: 'transaction', uuid: TX, label: 'Corner Shop' }],
      cards: [{ title: 'Order 11-22', subtitle: 'Corner Shop', items: [{ name: 'Lamp', quantity: 2, amount: '-24.00', transaction_uuid: TX }], totals: [{ label: 'Total', amount: '-26.10' }] }],
      reactions: [{ emoji: '👀', by: [chatPerson('Alex Doe', '0190a000-0100-7000-8000-000000000002')], mine: false }],
    }),
    chatMessage({ seq: 2, author: chatPerson(), mine: true, typed_by_member: true, body: '@Receipts home, please', mentions: [{ ...receipts, written_as: 'Receipts' }] }),
  ],
});
const done = conversation({ uuid: DONE, topic: 'Morning run', messages: [chatMessage({ seq: 1, kind: 'summary', body: 'Filed 12 transactions.' })] });

let api: ReturnType<typeof mockApi>;
const routes = {
  'GET /conversations': conversationList([ask, done]),
  'GET /conversations/counts': { open: 2, waiting: 1 },
  'GET /conversations/people': {
    people: [
      { uuid: '0190a000-0100-7000-8000-000000000001', name: 'Sam Doe', me: true },
      { uuid: '0190a000-0100-7000-8000-000000000002', name: 'Alex Doe', me: false },
    ],
    agents: [agent({ uuid: receipts.uuid as string, name: 'Receipts' })],
  },
  'GET /conversations/:uuid': ({ params }: ApiRequest) => (params.uuid === ASK ? ask : done),
  'POST /conversations': done,
  'POST /conversations/:uuid/messages': ask,
  'POST /conversations/:uuid/reactions': ask,
  'POST /conversations/:uuid/handled': { ...ask, waiting: [], waiting_on_me: false },
  'PUT /conversations/:uuid/closed': { ...ask, closed_at: '2026-11-14T10:00:00.000Z', closed_by: chatPerson() },
};

const setWide = (wide: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide && query.includes('min-width'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));

const Where = () => {
  const { search } = useLocation();
  return <output data-testid="where">{search}</output>;
};
const show = (route = '/agent-chat', extra: Record<string, unknown> = {}) => {
  api = mockApi({ ...routes, ...extra });
  return renderWithProviders(<Theme><AgentChatPage /><Where /></Theme>, { route });
};
const where = () => new URLSearchParams(screen.getByTestId('where').textContent ?? '');
const list = async () => within(await screen.findByRole('region', { name: 'Conversations' }));
const thread = async () => within(await screen.findByRole('region', { name: 'Conversation' }));

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

describe('AgentChatPage, wide', () => {
  beforeEach(() => setWide(true));

  it('lists the open conversations and opens the first beside them', async () => {
    show();
    expect(await (await list()).findAllByRole('listitem')).toHaveLength(2);
    await waitFor(() => expect(where().get('chat')).toBe(ASK));
    expect(await (await thread()).findByRole('log')).toHaveTextContent('home, please');
    const query = Object.fromEntries(api.calls('GET /conversations')[0]?.query ?? []);
    expect(query).toMatchObject({ view: 'open' });
    expect(screen.getByRole('button', { name: 'Waiting on you 1' })).toHaveAttribute('aria-pressed', 'false');
    expect(api.unhandled).toEqual([]);
  });

  it('shows who wrote and for whom, the order, and links that open in a new tab', async () => {
    show(`/agent-chat?chat=${ASK}`);
    const log = within(await (await thread()).findByRole('log'));
    expect(log.getByText(/on behalf of Sam Doe/)).toBeInTheDocument();
    expect(log.getByText('Question')).toBeInTheDocument();
    const order = within(log.getByRole('region', { name: 'Order 11-22' }));
    expect(order.getByText('($26.10)')).toBeInTheDocument();
    // The address in the text and the card's line open the transaction, which so needs no chip.
    const links = log.getAllByRole('link').filter((link) => link.getAttribute('href') === `/transactions/${TX}`); // here, whatever host the text names
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
    // What an agent wrote is text: its markup shows as typed.
    expect(log.getByText(/<b>/)).toBeInTheDocument();
    expect(log.getByText('Thanks')).toBeInTheDocument();
    expect(log.getByText('@Receipts')).toBeInTheDocument();
  });

  it('sends a reply on Enter with what was read, and not on Shift+Enter', async () => {
    const user = userEvent.setup();
    show(`/agent-chat?chat=${ASK}`);
    const box = await (await thread()).findByRole('combobox', { name: 'Reply' });
    await user.type(box, 'One{Shift>}{Enter}{/Shift}two');
    expect(api.calls('POST /conversations/:uuid/messages')).toHaveLength(0);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(api.calls('POST /conversations/:uuid/messages')[0]?.body).toEqual({ body: 'One\ntwo', seen_seq: 2 }));
    await waitFor(() => expect(box).toHaveValue(''));
  });

  it('names an agent from the list an @ opens', async () => {
    const user = userEvent.setup();
    show(`/agent-chat?chat=${ASK}`);
    const box = await (await thread()).findByRole('combobox', { name: 'Reply' });
    await user.type(box, 'hi @');
    const names = within(await screen.findByRole('listbox', { name: 'People and agents' }));
    // Everyone but the person typing.
    expect(names.getAllByRole('option').map((option) => option.textContent)).toEqual(['ReceiptsSam Doe’s agent', 'Alex DoePerson']);
    await user.keyboard('al{Enter}');
    expect(box).toHaveValue('hi @Alex Doe ');
    expect(api.calls('POST /conversations/:uuid/messages')).toHaveLength(0);
  });

  it('keeps the words when a reply is refused, and says why', async () => {
    const user = userEvent.setup();
    let answer = () => {};
    const sent = new Promise<void>((resolve) => (answer = resolve));
    show(`/agent-chat?chat=${ASK}`, { 'POST /conversations/:uuid/messages': () => sent.then(() => apiError(500, 'Something went wrong', 'INTERNAL_ERROR')) });
    const box = await (await thread()).findByRole('combobox', { name: 'Reply' });
    // What is typed while it is on its way stays too.
    await user.type(box, 'Home{Enter}');
    expect(box).toHaveValue('');
    await user.type(box, 'And');
    answer();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(box).toHaveValue('Home\nAnd');
  });

  it('keeps unsent words for the person and ledger they were typed in, until sign-out', async () => {
    const user = userEvent.setup();
    const words = async () => (await list()).findByRole('combobox', { name: 'Start a conversation' });
    const first = show('/agent-chat');
    await user.type(await words(), 'Not sent');
    first.unmount();
    auth.activeTenant = { uuid: 'cabin' };
    const other = show('/agent-chat');
    expect(await words()).toHaveValue('');
    other.unmount();
    auth.activeTenant = { uuid: 'home' };
    const again = show('/agent-chat');
    expect(await words()).toHaveValue('Not sent');
    again.unmount();
    removeSessionData(new QueryClient());
    show('/agent-chat');
    expect(await words()).toHaveValue('');
  });

  it('adds a reaction, marks it handled and closes it', async () => {
    const user = userEvent.setup();
    show(`/agent-chat?chat=${ASK}`);
    const open = await thread();
    await user.click((await open.findAllByRole('button', { name: 'React 👍' }))[0] as HTMLElement);
    await waitFor(() => expect(api.calls('POST /conversations/:uuid/reactions')[0]?.body).toEqual({ message_uuid: ask.messages[0]?.uuid, emoji: '👍', remove: false }));
    await user.click(open.getByRole('button', { name: 'Mark as handled' }));
    await waitFor(() => expect(api.calls('POST /conversations/:uuid/handled')[0]?.body).toEqual({ seen_seq: 2 }));
    await user.click(open.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(api.calls('PUT /conversations/:uuid/closed')[0]?.body).toEqual({ closed: true, seen_seq: 2 }));
    expect(await open.findByText(/Closed by Sam Doe/)).toBeInTheDocument();
  });

  it('starts a conversation and opens it', async () => {
    const user = userEvent.setup();
    show(`/agent-chat?view=closed&chat=${ASK}`);
    await user.type(await (await list()).findByRole('combobox', { name: 'Start a conversation' }), 'File the lamp{Enter}');
    await waitFor(() => expect(api.calls('POST /conversations')[0]?.body).toEqual({ body: 'File the lamp' }));
    await waitFor(() => expect(where().get('chat')).toBe(DONE));
    expect(where().get('view')).toBeNull();
  });

  it('asks for another view, a person and a search', async () => {
    const user = userEvent.setup();
    show(`/agent-chat?chat=${ASK}`);
    await user.click(await screen.findByRole('button', { name: /^Waiting on you/ }));
    expect(where().get('view')).toBe('waiting');
    await user.click(screen.getByRole('combobox', { name: 'With' }));
    await user.click(await screen.findByRole('option', { name: 'Receipts' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search conversations' }), 'lamp');
    await waitFor(() => {
      const calls = api.calls('GET /conversations');
      expect(Object.fromEntries(calls[calls.length - 1]?.query ?? [])).toMatchObject({ view: 'waiting', with: receipts.uuid, search: 'lamp' });
    });
  });
});

describe('AgentChatPage, narrow', () => {
  beforeEach(() => setWide(false));

  it('shows the list, then a conversation alone, and goes back', async () => {
    const user = userEvent.setup();
    show();
    await user.click(await (await list()).findByRole('link', { name: 'Filed 12 transactions.' }));
    expect(screen.queryByRole('region', { name: 'Conversations' })).not.toBeInTheDocument();
    const heading = await (await thread()).findByRole('heading', { name: 'Morning run' });
    await waitFor(() => expect(heading).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Back to all conversations' }));
    expect(await screen.findByRole('region', { name: 'Conversations' })).toBeInTheDocument();
    expect(where().get('chat')).toBeNull();
  });

  it('says so when nothing is open, and when the list did not load', async () => {
    const { unmount } = show('/agent-chat', { 'GET /conversations': conversationList([]) });
    expect(await screen.findByText('No open conversations')).toBeInTheDocument();
    unmount();
    show('/agent-chat', { 'GET /conversations': apiError(500, 'Something went wrong', 'INTERNAL_ERROR') });
    expect(await screen.findByText('The conversations didn’t load')).toBeInTheDocument();
  });
});
