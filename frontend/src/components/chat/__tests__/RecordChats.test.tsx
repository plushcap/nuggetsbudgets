import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { useLocation } from 'react-router-dom';
import { renderWithProviders } from '../../../test/renderWithProviders';
import { mockApi } from '../../../test/apiServer';
import { agentRun, agentRunList, chatMessage, conversation, conversationList, emptyChat } from '../../../test/fixtures';
import RecordChats, { RecordChatBanner } from '../RecordChats';

vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { uuid: 'josh' }, activeTenant: { uuid: 'home' } }) }));

/** A record's page: a banner to each conversation that waits on the reader, and the card that lists and starts them. */

const TX = '0190a000-0104-7000-8000-000000000001';
const ASK = '0190a000-0103-7000-8000-000000000001';
const TOLD = '0190a000-0103-7000-8000-000000000002';
const ask = conversation({ uuid: ASK, waiting_on_me: true, messages: [chatMessage({ seq: 1, kind: 'question', body: 'Which budget?' })] });
const told = conversation({ uuid: TOLD, messages: [chatMessage({ seq: 1, body: 'Filed under Food.' })] });

const Where = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};
const show = (routes: Record<string, unknown>) => {
  const api = mockApi({ ...emptyChat, ...routes });
  renderWithProviders(<Theme><RecordChatBanner type="transaction" uuid={TX} /><RecordChats type="transaction" uuid={TX} /><Where /></Theme>, { route: `/transactions/${TX}` });
  return api;
};

afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe('a record’s conversations', () => {
  it('links to each, with a banner only for the one waiting on the reader', async () => {
    const api = show({ 'GET /conversations': conversationList([ask, told]) });
    expect(await screen.findByRole('link', { name: /^Open conversation/ })).toHaveAttribute('href', `/agent-chat?chat=${ASK}`);
    expect(screen.getAllByRole('note')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Filed under Food.' })).toHaveAttribute('href', `/agent-chat?chat=${TOLD}`);
    // The banner and the card share one request.
    expect(api.calls('GET /conversations')).toHaveLength(1);
    expect(Object.fromEntries(api.calls('GET /conversations')[0]?.query ?? [])).toMatchObject({ view: 'all', record_type: 'transaction', record_uuid: TX });
  });

  it('names the runs that worked on the record, and links to each', async () => {
    const run = agentRun({ uuid: '0190a000-0106-7000-8000-000000000001', title: 'Daily run', created_at: '2020-03-04T12:00:00.000Z' });
    const api = show({ 'GET /agent-runs': agentRunList([run]) });
    expect(await screen.findByRole('link', { name: 'Daily run, Mar 4, 2020' })).toHaveAttribute('href', `/agent-chat?tab=activity&run=${run.uuid}`);
    expect(screen.getByRole('list', { name: 'Agent runs' })).toHaveTextContent('Receipts, Sam Doe’s agent');
    expect(Object.fromEntries(api.calls('GET /agent-runs')[0]?.query ?? [])).toMatchObject({ record_type: 'transaction', record_uuid: TX });
  });

  it('starts one about the record, and opens it', async () => {
    const api = show({ 'POST /conversations': told });
    expect(await screen.findByText('No conversation links to this yet.')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('combobox', { name: 'Start a conversation about this' }), 'What is this?{Enter}');
    await waitFor(() => expect(api.calls('POST /conversations')[0]?.body).toEqual({ body: 'What is this?', links: [{ type: 'transaction', uuid: TX }] }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(`/agent-chat?chat=${TOLD}`));
  });
});
