import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import RecordActivity from '../RecordActivity';
import RecordNotifyBanner from '../RecordNotifyBanner';

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));

// jsdom lacks the pointer-capture API Radix Select calls.
Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {} });

const SUBJECT = '0190a000-0000-7000-8000-0000000000a1';
const DECISION = '0190a000-0000-7000-8000-0000000000d1';
const QUESTION = '0190a000-0000-7000-8000-0000000000d2';
const REPLY = '0190a000-0000-7000-8000-0000000000d3';

const entry = (over: Record<string, unknown>) => ({
  uuid: DECISION,
  parent_uuid: null,
  kind: 'decision',
  body: 'Filed under Household.',
  meta: null,
  author_kind: 'agent',
  author_user_id: null,
  agent_name: 'Helper',
  author_first_name: null,
  status: 'open',
  notify: false,
  severity: null,
  pinned: false,
  feedback: null,
  feedback_reason: null,
  learning_status: null,
  created_at: '2026-05-01T15:00:00.000Z',
  edited: false,
  ...over,
});

let annotations: ReturnType<typeof entry>[] = [];
let api: ReturnType<typeof mockApi>;

beforeEach(() => {
  annotations = [
    entry({}),
    entry({ uuid: REPLY, parent_uuid: DECISION, kind: 'note', body: 'Thanks.', author_kind: 'user', agent_name: null, author_first_name: 'Robin' }),
    entry({ uuid: QUESTION, kind: 'question', body: 'Was this a gift?', notify: true, severity: 'question' }),
  ];
  api = mockApi({
    'GET /annotations': (req: ApiRequest) => ({ subject_type: req.query.get('subject_type'), subject_uuid: req.query.get('subject_uuid'), annotations }),
    'POST /annotations': (req: ApiRequest) => {
      const body = req.body as Record<string, unknown>;
      return {
        status: 201,
        body: {
          uuid: '0190a000-0000-7000-8000-0000000000e1',
          subject_type: 'transaction',
          kind: body.kind,
          status: 'open',
          created_at: '2026-05-02T15:00:00.000Z',
          subject_uuid: body.subject_uuid ?? null,
          parent_uuid: body.parent_uuid ?? null,
        },
      };
    },
    // The entry's lifecycle and surfacing as they are now (annotationUpdatedResponseSchema).
    'PATCH /annotations/:uuid': (req: ApiRequest) => {
      const sent = req.body as { status?: string; notify?: boolean; feedback?: string };
      return {
        uuid: req.params.uuid,
        status: sent.status ?? 'open',
        notify: sent.notify ?? false,
        severity: null,
        feedback: sent.feedback ?? null,
        pinned: false,
        edited: false,
      };
    },
  });
});
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

const renderActivity = () =>
  renderWithProviders(
    <Theme>
      <RecordNotifyBanner subjectType="transaction" subjectUuid={SUBJECT} />
      <RecordActivity subjectType="transaction" subjectUuid={SUBJECT} />
    </Theme>,
  );

/** The thread whose root says `text`: the root's own list item. */
const thread = async (text: string) => {
  const body = await within(await screen.findByRole('list', { name: 'Activity' })).findByText(text);
  return within(body.closest('li') as HTMLElement);
};
const bodiesOf = (key: string) => api.calls(key).map((req) => req.body);

describe('RecordActivity', () => {
  it('shows the thread oldest first: who, what kind of entry, and what was said, replies under their root', async () => {
    renderActivity();
    const feed = within(await screen.findByRole('list', { name: 'Activity' }));
    await feed.findByText('Filed under Household.');
    expect(feed.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^AIHelper · .*Decision.*Filed under Household\./),
      expect.stringMatching(/^RRobin · .*Thanks\./),
      expect.stringMatching(/^AIHelper · .*Question.*Was this a gift\?/),
    ]);
    expect(screen.getByText('3 entries')).toBeInTheDocument();
  });

  it('sends a new entry on the record, of the type chosen, and a reply on the thread replied to', async () => {
    const user = userEvent.setup();
    renderActivity();
    await thread('Filed under Household.');

    await user.type(screen.getByRole('textbox', { name: 'New entry' }), 'Checking with Sam');
    await user.click(screen.getByRole('combobox', { name: 'Entry type' }));
    await user.click(screen.getByRole('option', { name: 'Question' }));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(bodiesOf('POST /annotations')).toEqual([{ subject_type: 'transaction', subject_uuid: SUBJECT, kind: 'question', body: 'Checking with Sam' }]),
    );

    await user.click((await thread('Was this a gift?')).getByRole('button', { name: 'Reply' }));
    expect(screen.getByText('Replying to Helper.')).toBeInTheDocument();
    // Enter sends, as a chat box does.
    await user.type(screen.getByRole('textbox', { name: 'Reply' }), 'Yes, a gift{Enter}');
    await waitFor(() => expect(bodiesOf('POST /annotations')[1]).toEqual({ parent_uuid: QUESTION, kind: 'note', body: 'Yes, a gift' }));
  });

  it('resolves a thread, and reopens a resolved one', async () => {
    const user = userEvent.setup();
    annotations = [entry({}), entry({ uuid: QUESTION, kind: 'question', body: 'Was this a gift?', status: 'resolved' })];
    renderActivity();
    await user.click((await thread('Filed under Household.')).getByRole('button', { name: 'Resolve' }));
    await waitFor(() => expect(bodiesOf('PATCH /annotations/:uuid')).toEqual([{ status: 'resolved' }]));
    const resolved = await thread('Was this a gift?');
    expect(resolved.getByText('Resolved')).toBeInTheDocument();
    await user.click(resolved.getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(bodiesOf('PATCH /annotations/:uuid')[1]).toEqual({ status: 'open' }));
  });

  it("confirms an agent's entry with Looks good", async () => {
    const user = userEvent.setup();
    renderActivity();
    await user.click((await thread('Filed under Household.')).getByRole('button', { name: 'Looks good' }));
    await waitFor(() => expect(api.calls('PATCH /annotations/:uuid').map((req) => [req.params.uuid, req.body])).toEqual([[DECISION, { feedback: 'correct' }]]));
  });

  // "This is wrong" opens the reason picker; the reason is what the agent learns from.
  it('flags an agent entry as wrong with the reason picked and what it should have been', async () => {
    const user = userEvent.setup();
    renderActivity();
    await user.click((await thread('Filed under Household.')).getByRole('button', { name: 'This is wrong' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'What’s wrong with this?' }));
    expect(dialog.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toEqual([
      'Wrong budget item', 'Wrong merchant', 'Wrong budget period', 'Wrong tags', 'Something else',
    ]);
    await user.click(dialog.getByRole('radio', { name: 'Wrong merchant' }));
    await user.type(dialog.getByRole('textbox', { name: 'What should it have been?' }), 'Corner Store');
    await user.click(dialog.getByRole('button', { name: 'Flag as wrong' }));
    await waitFor(() =>
      expect(api.calls('PATCH /annotations/:uuid').map((req) => [req.params.uuid, req.body])).toEqual([
        [DECISION, { feedback: 'incorrect', feedback_reason: 'Wrong merchant: Corner Store' }],
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('asks for the reason in words when it is something else, and flags nothing on Cancel', async () => {
    const user = userEvent.setup();
    renderActivity();
    await user.click((await thread('Filed under Household.')).getByRole('button', { name: 'This is wrong' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('radio', { name: 'Something else' }));
    expect(dialog.getByRole('button', { name: 'Flag as wrong' })).toBeDisabled();
    await user.type(dialog.getByRole('textbox', { name: /Why is this incorrect\?/ }), 'A refund, not a charge');
    expect(dialog.getByRole('button', { name: 'Flag as wrong' })).toBeEnabled();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls('PATCH /annotations/:uuid')).toEqual([]);
  });

  it('shows what was flagged and why, and offers no second verdict', async () => {
    annotations = [entry({ feedback: 'incorrect', feedback_reason: 'Wrong merchant', learning_status: 'pending' })];
    renderActivity();
    const flagged = await thread('Filed under Household.');
    expect(flagged.getByText('Marked incorrect')).toBeInTheDocument();
    expect(flagged.getByText('Learning pending')).toBeInTheDocument();
    expect(flagged.getByText('Reason: Wrong merchant')).toBeInTheDocument();
    expect(flagged.queryByRole('button', { name: 'Looks good' })).not.toBeInTheDocument();
    expect(flagged.queryByRole('button', { name: 'This is wrong' })).not.toBeInTheDocument();
  });

  it('says so when there is no activity yet', async () => {
    annotations = [];
    renderActivity();
    expect(await screen.findByText(/No activity yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });
});

describe('RecordNotifyBanner', () => {
  it("shows an open entry that asks for attention above the record, and takes it down once acknowledged", async () => {
    const user = userEvent.setup();
    renderActivity();
    const banner = within(await screen.findByRole('note'));
    expect(banner.getByText('Was this a gift?')).toBeInTheDocument();
    await user.click(banner.getByRole('button', { name: 'Acknowledge' }));
    await waitFor(() =>
      expect(api.calls('PATCH /annotations/:uuid').map((req) => [req.params.uuid, req.body])).toEqual([[QUESTION, { status: 'acknowledged', notify: false }]]),
    );
  });

  it('dismisses one, and shows none for an entry that asks for nothing', async () => {
    const user = userEvent.setup();
    renderActivity();
    await user.click(within(await screen.findByRole('note')).getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(bodiesOf('PATCH /annotations/:uuid')).toEqual([{ status: 'dismissed', notify: false }]));
    expect(screen.getAllByRole('note')).toHaveLength(1);
  });
});
