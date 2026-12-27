import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { useLocation } from 'react-router-dom';
import AgentChatPage from '../../../pages/AgentChatPage';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest } from '../../../test/apiServer';
import { agentRun, agentRunItem, agentRunList, chatMessage, chatPerson, conversation, conversationList, emptyChat, type ConversationWire } from '../../../test/fixtures';

/**
 * Agent Chat's Activity tab against the API: the runs by day, one run's records and questions, a
 * quick yes to a question, and a discussion started from a run or one of its records.
 */

vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { uuid: 'josh' }, activeTenant: { uuid: 'home' } }) }));

const RUN = '0190a000-0106-7000-8000-000000000001';
const OLDER = '0190a000-0106-7000-8000-000000000002';
const ASK = '0190a000-0103-7000-8000-000000000001';
const TX = '0190a000-0104-7000-8000-000000000001';
const TX2 = '0190a000-0104-7000-8000-000000000002';

const NOW = new Date().toISOString();
const named = { uuid: RUN, title: 'Daily run', created_at: NOW };
const ofRun = { ...named, raised: true };
const ask = conversation({
  uuid: ASK,
  topic: 'Which budget is the lamp?',
  run: ofRun,
  waiting: [{ party: null, reason: 'question', since: NOW }],
  waiting_on_me: true,
  messages: [chatMessage({ seq: 1, kind: 'question', body: 'I would put it under **Home**. OK?' })],
});
const answered = conversation({ uuid: '0190a000-0103-7000-8000-000000000002', topic: 'Is this a gift?', run: ofRun, closed_at: NOW, closed_by: chatPerson(), messages: [chatMessage({ seq: 1, kind: 'question', body: 'Is it?' })] });
const said = conversation({ uuid: '0190a000-0103-7000-8000-000000000003', run: { ...named, raised: false }, messages: [chatMessage({ seq: 1, author: chatPerson(), body: 'Why Groceries?' })] });
const inList = (...conversations: ConversationWire[]) => conversationList(conversations).conversations;

const run = agentRun({
  ...named,
  summary: 'Filed **2** transactions.',
  left_alone: 'Two rent payments.',
  worth_knowing: 'Power was higher.',
  questions: inList(ask, answered),
  discussions: inList(said),
  items: [
    agentRunItem({ uuid: TX, label: 'Corner Shop', note: 'Food only', moved: true, now_under: 'Household' }),
    agentRunItem({ uuid: TX2, label: 'Gone Shop', record_uuid: null, filed_under: null }),
  ],
});
const older = agentRun({ uuid: OLDER, title: 'Older run', created_at: '2020-03-04T12:00:00.000Z' });

let api: ReturnType<typeof mockApi>;
const setWide = (wide: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide && query.includes('min-width'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
const Where = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};
const show = (route = '/agent-chat?tab=activity', extra: Record<string, unknown> = {}) => {
  api = mockApi({
    ...emptyChat,
    'GET /conversations/counts': { open: 1, waiting: 1 },
    'GET /agent-runs': agentRunList([run, older]),
    'GET /agent-runs/:uuid': ({ params }: ApiRequest) => (params.uuid === RUN ? run : older),
    'GET /conversations/:uuid': said,
    'POST /conversations': said,
    'POST /conversations/:uuid/reactions': ask,
    ...extra,
  });
  return renderWithProviders(<Theme><AgentChatPage /><Where /></Theme>, { route });
};
const where = () => screen.getByTestId('where').textContent;
const detail = async () => within(await screen.findByRole('region', { name: 'Agent run' }));

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('Activity, wide', () => {
  beforeEach(() => setWide(true));

  it('lists the runs by day, and opens the latest beside them', async () => {
    show();
    const today = within(await screen.findByRole('region', { name: 'Today' }));
    expect(today.getByRole('link', { name: 'Daily run' })).toHaveAttribute('href', `/agent-chat?tab=activity&run=${RUN}`);
    expect(today.getByText('1 still open')).toBeInTheDocument();
    expect(today.getByText('Filed 2 transactions.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Wednesday, Mar 4, 2020' })).toHaveTextContent('Older run');
    await waitFor(() => expect(where()).toBe(`/agent-chat?tab=activity&run=${RUN}`));
    expect(await (await detail()).findByRole('heading', { name: 'Daily run' })).toBeInTheDocument();
    expect(api.unhandled).toEqual([]);
  });

  it('shows what the run did: its records, where they are now, and what was said since', async () => {
    show(`/agent-chat?tab=activity&run=${RUN}`);
    const open = await detail();
    const items = within(await open.findByRole('region', { name: 'What it worked on' }));
    const shop = items.getByRole('link', { name: /Corner Shop/ });
    expect(shop).toHaveAttribute('href', `/transactions/${TX}`);
    expect(shop).toHaveAttribute('target', '_blank');
    expect(items.getByText('Now in Household')).toBeInTheDocument();
    expect(items.getAllByText('($26.10)')).toHaveLength(2);
    // A deleted record keeps its line, with nothing to open or discuss.
    expect(items.getByText('(deleted)')).toBeInTheDocument();
    expect(items.queryByRole('link', { name: /Gone Shop/ })).not.toBeInTheDocument();
    expect(items.queryByRole('button', { name: 'Discuss Gone Shop' })).not.toBeInTheDocument();
    expect(open.getByRole('region', { name: 'Left alone' })).toHaveTextContent('Two rent payments.');
    expect(open.getByRole('region', { name: 'Worth knowing' })).toHaveTextContent('Power was higher.');
    const since = within(open.getByRole('region', { name: 'Discussions about this run' }));
    expect(since.getByRole('link', { name: 'Why Groceries?' })).toHaveAttribute('href', `/agent-chat?chat=${said.uuid}`);
    // On the run's own page its name isn't said again.
    expect(since.queryByRole('link', { name: /Daily run/ })).not.toBeInTheDocument();
  });

  it('says yes to an open question with a thumbs up, and offers a closed one no answer', async () => {
    show(`/agent-chat?tab=activity&run=${RUN}`);
    const questions = within(await (await detail()).findByRole('region', { name: 'Questions' }));
    expect(questions.getByText('Waiting on you')).toBeInTheDocument();
    expect(questions.getByText('Closed')).toBeInTheDocument();
    expect(questions.getAllByRole('link', { name: /^Reply/ })).toHaveLength(1);
    await userEvent.click(questions.getByRole('button', { name: /Yes, do that/ }));
    await waitFor(() => expect(api.calls('POST /conversations/:uuid/reactions')[0]?.body).toEqual({ message_uuid: ask.messages[0]?.uuid, emoji: '👍', remove: false }));
  });

  it('offers no quick yes once there is more to read than the question', async () => {
    const more = conversation({ ...ask, messages: [...ask.messages, chatMessage({ seq: 2, body: 'Or Garden?' })] });
    show(`/agent-chat?tab=activity&run=${RUN}`, { 'GET /agent-runs/:uuid': { ...run, questions: inList(more) } });
    const questions = within(await (await detail()).findByRole('region', { name: 'Questions' }));
    expect(questions.getByRole('link', { name: /^Reply/ })).toBeInTheDocument();
    expect(questions.queryByRole('button', { name: /Yes, do that/ })).not.toBeInTheDocument();
  });

  it('starts a discussion about one record, linked to the run, and opens it', async () => {
    const user = userEvent.setup();
    show(`/agent-chat?tab=activity&run=${RUN}`);
    const open = await detail();
    await user.click(await open.findByRole('button', { name: 'Discuss this run' }));
    expect(open.getByRole('combobox', { name: 'Discuss this run' })).toHaveFocus();
    await user.click(open.getByRole('button', { name: 'Discuss Corner Shop' }));
    const box = open.getByRole('combobox', { name: 'Discuss Corner Shop' });
    expect(box).toHaveFocus();
    await user.type(box, 'Why Groceries?{Enter}');
    await waitFor(() => expect(api.calls('POST /conversations')[0]?.body).toEqual({ body: 'Why Groceries?', run_uuid: RUN, links: [{ type: 'transaction', uuid: TX }] }));
    await waitFor(() => expect(where()).toBe(`/agent-chat?chat=${said.uuid}`));
    // The conversation says which run it is about, and leads back to it.
    const thread = within(await screen.findByRole('region', { name: 'Conversation' }));
    const back = await thread.findByRole('link', { name: /^Daily run, / });
    expect(back).toHaveAttribute('href', `/agent-chat?tab=activity&run=${RUN}`);
    expect(back.parentElement).toHaveTextContent(/^About Daily run/);
  });

  it('leaves nothing of the tab left in the next one’s address', async () => {
    const user = userEvent.setup();
    show(`/agent-chat?tab=activity&run=${OLDER}`, { 'GET /conversations': conversationList([ask, said]) });
    const open = await detail();
    await screen.findByRole('link', { name: 'Daily run' });
    await user.click(await open.findByRole('button', { name: 'Discuss this run' }));
    await user.type(open.getByRole('combobox', { name: 'Discuss this run' }), 'Why?{Enter}');
    const thread = within(await screen.findByRole('region', { name: 'Conversation' }));
    const back = await thread.findByRole('link', { name: /^Daily run, / });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(where()).toBe(`/agent-chat?chat=${said.uuid}`);
    await user.click(back);
    await detail();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(where()).toBe(`/agent-chat?tab=activity&run=${RUN}`);
  });

  it('shows only the runs with open questions', async () => {
    show(`/agent-chat?tab=activity&run=${OLDER}`);
    await userEvent.click(await screen.findByRole('button', { name: 'With open questions' }));
    await waitFor(() => {
      const calls = api.calls('GET /agent-runs');
      expect(calls[calls.length - 1]?.query.get('open_questions')).toBe('true');
    });
    await waitFor(() => expect(where()).toBe(`/agent-chat?tab=activity&runs=questions&run=${RUN}`));
  });
});

describe('Activity, narrow', () => {
  beforeEach(() => setWide(false));

  it('shows the list, then a run alone, and goes back', async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('link', { name: 'Daily run' }));
    expect(screen.queryByRole('region', { name: 'Agent runs' })).not.toBeInTheDocument();
    const heading = await (await detail()).findByRole('heading', { name: 'Daily run' });
    await waitFor(() => expect(heading).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Back to all runs' }));
    expect(await screen.findByRole('region', { name: 'Agent runs' })).toBeInTheDocument();
  });

  it('says so when nothing was logged, and when the runs did not load', async () => {
    const { unmount } = show(undefined, { 'GET /agent-runs': agentRunList([]) });
    expect(await screen.findByText('No runs yet')).toBeInTheDocument();
    unmount();
    show(undefined, { 'GET /agent-runs': apiError(500, 'Something went wrong', 'INTERNAL_ERROR') });
    expect(await screen.findByText('The runs didn’t load')).toBeInTheDocument();
  });
});
