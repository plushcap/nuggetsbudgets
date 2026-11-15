import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import type { z } from 'zod';
import { annotationThreadResponseSchema } from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { annotation, annotationTimeline } from '../../test/fixtures';
import AnnotationsInboxPage from '../AnnotationsInboxPage';

type ThreadWire = z.input<typeof annotationThreadResponseSchema>;

const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const STAMP = '2026-10-05T15:30:00.000Z';

/** One thread as GET /annotations/threads answers it: a member's open note on a transaction unless overridden. */
function thread(n: number, overrides: Partial<ThreadWire> = {}): ThreadWire {
  return annotationThreadResponseSchema.parse({
    uuid: uuid(n),
    subject_type: 'transaction',
    kind: 'note',
    body: `Body ${n}`,
    meta: null,
    status: 'open',
    notify: false,
    severity: null,
    author_kind: 'user',
    agent_name: null,
    created_at: STAMP,
    author_first_name: 'Sam',
    subject_uuid: uuid(1000 + n),
    subject_label: `Transaction ${n}`,
    subject_review_status: 'needs review',
    subject_budget_item_name: null,
    reply_count: 0,
    ...overrides,
  }) as ThreadWire;
}

const agent = { author_kind: 'agent', agent_name: 'Helper', author_first_name: null } as const;

/** Six threads: three waiting (two the agent's, one of them sure of itself), an answered, a resolved and a dismissed one. */
const THREADS: ThreadWire[] = [
  thread(1, { ...agent, kind: 'question', notify: true, severity: 'question', body: 'Groceries or gifts?', meta: { confidence: 0.48 } }),
  thread(2, {
    ...agent,
    kind: 'reasoning',
    body: 'Filed under Groceries from the merchant rule.',
    meta: { confidence: 0.92 },
    subject_review_status: 'reviewed',
    subject_budget_item_name: 'Groceries',
    reply_count: 2,
  }),
  thread(3, { body: 'Deposit comes back in two weeks.', subject_review_status: 'reviewed' }),
  thread(4, { ...agent, kind: 'question', status: 'answered', reply_count: 1 }),
  thread(5, { ...agent, kind: 'reasoning', status: 'resolved' }),
  thread(6, { ...agent, kind: 'flag', status: 'dismissed' }),
];

const UPDATED = { uuid: uuid(1), status: 'dismissed', notify: false, severity: null, feedback: null, pinned: false, edited: false };

const routes = (threads: ThreadWire[] = THREADS, extra: Record<string, ApiRoute> = {}): Record<string, ApiRoute> => ({
  'GET /annotations/counts': {
    open: threads.filter((t) => t.status === 'open').length,
    notify: threads.filter((t) => t.status === 'open' && t.notify).length,
  },
  'GET /annotations/threads': (req: ApiRequest) => {
    const status = req.query.get('status');
    const notify = req.query.get('notify') === 'true';
    return { threads: threads.filter((t) => (!status || t.status === status) && (!notify || t.notify)) };
  },
  'POST /annotations/manual-resolve': { resolved: 1 },
  'PATCH /annotations/:uuid': UPDATED,
  ...extra,
});

const renderPage = (route = '/activity') =>
  renderWithProviders(
    <Theme>
      <AnnotationsInboxPage />
    </Theme>,
    { route },
  );

/** The card of the thread on `title`'s transaction. */
const card = async (title: string) => (await screen.findByRole('article', { name: title })) as HTMLElement;
const tabButton = (name: RegExp) => within(screen.getByRole('group', { name: 'Status' })).getByRole('button', { name });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Agent activity: tabs and counts', () => {
  it('opens on the waiting threads, read from one request, with each tab counted', async () => {
    const api = mockApi(routes());
    renderPage();

    expect(await card('Transaction 1')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Agent activity' })).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(tabButton(/^Waiting/)).toHaveTextContent('Waiting3');
    expect(tabButton(/^Waiting/)).toHaveAttribute('aria-pressed', 'true');
    expect(tabButton(/^Done/)).toHaveTextContent('Done2');
    expect(tabButton(/^Dismissed/)).toHaveTextContent('Dismissed1');
    expect(tabButton(/^All/)).toHaveTextContent('All6');
    expect(screen.getByText('Overview · 3 waiting')).toBeInTheDocument();
    expect(screen.getByText('Showing 3 of 3 waiting')).toBeInTheDocument();

    const asked = api.calls('GET /annotations/threads');
    expect(asked).toHaveLength(1);
    expect(asked[0].query.get('status')).toBeNull();
    expect(asked[0].query.get('limit')).toBe('200');
    expect(api.unhandled).toEqual([]);
  });

  it('shows the done threads with how each ended, one way at a time when asked', async () => {
    mockApi(routes());
    renderPage();
    await card('Transaction 1');

    await userEvent.click(tabButton(/^Done/));
    expect(screen.getAllByRole('article')).toHaveLength(2);
    expect(within(await card('Transaction 4')).getByText('Answered')).toBeInTheDocument();
    expect(within(await card('Transaction 5')).getByText('Resolved')).toBeInTheDocument();
    expect(screen.getByText('Showing 2 of 2 done')).toBeInTheDocument();

    await userEvent.click(within(screen.getByRole('group', { name: 'Done' })).getByRole('button', { name: 'Answered' }));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(await card('Transaction 4')).toBeInTheDocument();
  });

  it('opens on the tab the address names', async () => {
    mockApi(routes());
    renderPage('/activity?tab=dismissed');
    expect(await card('Transaction 6')).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(within(await card('Transaction 6')).getByText('Dismissed')).toBeInTheDocument();
  });

  it('shows every thread under All, settled ones with how they ended', async () => {
    mockApi(routes());
    renderPage('/activity?tab=all');
    expect(await card('Transaction 1')).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(6);
    expect(within(await card('Transaction 1')).getByRole('button', { name: 'Resolve' })).toBeInTheDocument();
    expect(within(await card('Transaction 6')).getByRole('button', { name: 'Reopen' })).toBeInTheDocument();
    expect(screen.getByText('Showing 6 of 6')).toBeInTheDocument();
  });

  it('asks only for the threads that want attention when told to', async () => {
    const api = mockApi(routes());
    renderPage();
    await card('Transaction 3');

    await userEvent.click(screen.getByRole('button', { name: 'Needs attention only' }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    expect(await card('Transaction 1')).toBeInTheDocument();
    const asked = api.calls('GET /annotations/threads');
    expect(asked[asked.length - 1].query.get('notify')).toBe('true');
  });

  it("asks for a tab's own statuses when the ledger has more threads than one request answers", async () => {
    const many = Array.from({ length: 200 }, (_, i) => thread(i + 1, i < 2 ? {} : { status: 'resolved' }));
    const api = mockApi(
      routes(many, {
        'GET /annotations/counts': { open: 7, notify: 0 },
      }),
    );
    renderPage();

    expect(await card('Transaction 1')).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(2);
    const statuses = api.calls('GET /annotations/threads').map((req) => req.query.get('status'));
    expect(statuses).toEqual([null, 'open']);
    // Only the waiting count is known: the server's.
    expect(tabButton(/^Waiting/)).toHaveTextContent('Waiting7');
    expect(tabButton(/^Done/)).toHaveTextContent(/^Done$/);
    expect(tabButton(/^All/)).toHaveTextContent(/^All$/);
  });

  it('says so when nothing is waiting', async () => {
    mockApi(routes([thread(5, { status: 'resolved' })]));
    renderPage();
    expect(await screen.findByText('Nothing is waiting')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Agent activity' })).toBeInTheDocument();
  });

  it('keeps the page and offers a retry when the threads do not load', async () => {
    let fail = true;
    mockApi(
      routes(THREADS, {
        'GET /annotations/threads': () => (fail ? apiError(500, 'Internal server error', 'INTERNAL_ERROR') : { threads: THREADS }),
      }),
    );
    renderPage();

    expect(await screen.findByText('Activity didn’t load')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Agent activity' })).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await card('Transaction 1')).toBeInTheDocument();
  });
});

describe('Agent activity: a thread card', () => {
  it('shows the kind, the transaction, who filed it where, and the entry as the reason', async () => {
    mockApi(routes());
    renderPage();

    const sure = await card('Transaction 2');
    expect(within(sure).getByText('Reasoning')).toBeInTheDocument();
    expect(within(sure).getByRole('link', { name: 'Transaction 2' })).toHaveAttribute('href', `/transactions/${uuid(1002)}`);
    expect(within(sure).getByText(/Helper · Groceries/)).toBeInTheDocument();
    expect(within(sure).getByText('Reviewed')).toBeInTheDocument();
    expect(within(sure).getByText(/2 replies/)).toBeInTheDocument();
    expect(within(sure).getByText('Filed under Groceries from the merchant rule.')).toBeInTheDocument();

    const asking = await card('Transaction 1');
    expect(within(asking).getByText('Question')).toBeInTheDocument();
    expect(within(asking).getByText('Needs attention')).toBeInTheDocument();
    expect(within(asking).getByText(/Helper · No budget item/)).toBeInTheDocument();
    expect(within(asking).getByText('Needs review')).toBeInTheDocument();
  });

  it("shows how sure the agent said it was, from the entry's meta, and nothing for an entry without one", async () => {
    mockApi(routes());
    renderPage();

    expect(within(await card('Transaction 2')).getByText('High confidence · 92%')).toBeInTheDocument();
    expect(within(await card('Transaction 1')).getByText('Low confidence · 48%')).toBeInTheDocument();
    expect(within(await card('Transaction 3')).queryByText(/confidence/)).not.toBeInTheDocument();
  });

  it('names a thread without a transaction by what it is on, with no link or budget item, and says its replies are elsewhere', async () => {
    const api = mockApi(
      routes([thread(7, { subject_type: 'budget_item', subject_uuid: null, subject_label: null, subject_review_status: null, reply_count: 2 })]),
    );
    renderPage();

    const loose = await card('Budget item');
    expect(within(loose).queryByRole('link')).not.toBeInTheDocument();
    expect(within(loose).queryByText(/No budget item/)).not.toBeInTheDocument();
    expect(within(loose).getByText(/2 replies/)).toBeInTheDocument();

    await userEvent.click(within(loose).getByRole('button', { name: 'Reply' }));
    expect(within(loose).getByText('The replies to this one can’t be shown here.')).toBeInTheDocument();
    expect(within(loose).getByLabelText('Reply')).toBeInTheDocument();
    expect(api.calls('GET /annotations')).toHaveLength(0);
  });

  it('resolves one thread by hand', async () => {
    const api = mockApi(routes());
    renderPage();

    await userEvent.click(within(await card('Transaction 3')).getByRole('button', { name: 'Resolve' }));
    await waitFor(() => expect(api.calls('POST /annotations/manual-resolve')).toHaveLength(1));
    expect(api.calls('POST /annotations/manual-resolve')[0].body).toEqual({ uuid: uuid(3) });
  });

  it("dismisses the agent's thread with a reason in one tap, which tells the agent it was wrong", async () => {
    const api = mockApi(routes());
    renderPage();

    await userEvent.click(within(await card('Transaction 1')).getByRole('button', { name: 'Dismiss' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Wrong budget item' }));
    await waitFor(() => expect(api.calls('PATCH /annotations/:uuid')).toHaveLength(1));
    const sent = api.calls('PATCH /annotations/:uuid')[0];
    expect(sent.params.uuid).toBe(uuid(1));
    expect(sent.body).toEqual({ status: 'dismissed', feedback: 'incorrect', feedback_reason: 'Wrong budget item' });
  });

  it('dismisses without a verdict when nothing was wrong', async () => {
    const api = mockApi(routes());
    renderPage();

    await userEvent.click(within(await card('Transaction 1')).getByRole('button', { name: 'Dismiss' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Just dismiss it' }));
    await waitFor(() => expect(api.calls('PATCH /annotations/:uuid')).toHaveLength(1));
    expect(api.calls('PATCH /annotations/:uuid')[0].body).toEqual({ status: 'dismissed' });
  });

  it('asks for another reason in words, and sends nothing without one', async () => {
    const api = mockApi(routes());
    renderPage();

    await userEvent.click(within(await card('Transaction 1')).getByRole('button', { name: 'Dismiss' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Other reason…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Dismiss and say why' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Dismiss' }));
    expect(within(dialog).getByText('Say what it got wrong, in a few words.')).toBeInTheDocument();
    expect(api.calls('PATCH /annotations/:uuid')).toHaveLength(0);

    await userEvent.type(within(dialog).getByLabelText('What did it get wrong?'), 'It was a present');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(api.calls('PATCH /annotations/:uuid')).toHaveLength(1));
    expect(api.calls('PATCH /annotations/:uuid')[0].body).toEqual({
      status: 'dismissed',
      feedback: 'incorrect',
      feedback_reason: 'It was a present',
    });
  });

  it("dismisses a member's note at once: a verdict is for the agent's entries", async () => {
    const api = mockApi(routes());
    renderPage();

    await userEvent.click(within(await card('Transaction 3')).getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(api.calls('PATCH /annotations/:uuid')).toHaveLength(1));
    expect(api.calls('PATCH /annotations/:uuid')[0].params.uuid).toBe(uuid(3));
    expect(api.calls('PATCH /annotations/:uuid')[0].body).toEqual({ status: 'dismissed' });
  });

  it('reopens a settled thread', async () => {
    const api = mockApi(routes());
    renderPage('/activity?tab=done');

    await userEvent.click(within(await card('Transaction 5')).getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(api.calls('PATCH /annotations/:uuid')).toHaveLength(1));
    expect(api.calls('PATCH /annotations/:uuid')[0].params.uuid).toBe(uuid(5));
    expect(api.calls('PATCH /annotations/:uuid')[0].body).toEqual({ status: 'open' });
  });
});

describe('Agent activity: an opened thread', () => {
  const timeline = annotationTimeline('transaction', uuid(1002), [
    annotation({ uuid: uuid(2), body: 'Filed under Groceries from the merchant rule.', kind: 'reasoning', author_kind: 'agent', agent_name: 'Helper', author_first_name: null, author_user_id: null }),
    annotation({ uuid: uuid(21), parent_uuid: uuid(2), body: 'That one was a present.', kind: 'correction' }),
    // Another thread on the same transaction: not part of this one.
    annotation({ uuid: uuid(30), body: 'A separate note.' }),
    annotation({ uuid: uuid(31), parent_uuid: uuid(30), body: 'Its own reply.' }),
  ]);
  const withTimeline = (extra: Record<string, ApiRoute> = {}) =>
    routes(THREADS, {
      'GET /annotations': timeline,
      'POST /annotations': { status: 201, body: { uuid: uuid(99), subject_type: 'transaction', kind: 'answer', status: 'open', created_at: STAMP, subject_uuid: null, parent_uuid: uuid(2) } },
      ...extra,
    });

  it("shows the thread's own replies and sends a reply as an answer", async () => {
    const api = mockApi(withTimeline());
    renderPage();

    const opened = await card('Transaction 2');
    await userEvent.click(within(opened).getByRole('button', { name: 'Reply' }));
    expect(await within(opened).findByText('That one was a present.')).toBeInTheDocument();
    expect(within(opened).queryByText('Its own reply.')).not.toBeInTheDocument();
    const asked = api.calls('GET /annotations')[0];
    expect(asked.query.get('subject_type')).toBe('transaction');
    expect(asked.query.get('subject_uuid')).toBe(uuid(1002));

    await userEvent.type(within(opened).getByLabelText('Reply'), '  Groceries is right.  ');
    await userEvent.click(within(opened).getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(api.calls('POST /annotations')).toHaveLength(1));
    expect(api.calls('POST /annotations')[0].body).toEqual({ parent_uuid: uuid(2), kind: 'answer', body: 'Groceries is right.' });
  });

  it('confirms the agent was right', async () => {
    const api = mockApi(withTimeline());
    renderPage();

    const opened = await card('Transaction 2');
    await userEvent.click(within(opened).getByRole('button', { name: 'Reply' }));
    await userEvent.click(await within(opened).findByRole('button', { name: 'Looks good' }));
    await waitFor(() => expect(api.calls('PATCH /annotations/:uuid')).toHaveLength(1));
    expect(api.calls('PATCH /annotations/:uuid')[0].params.uuid).toBe(uuid(2));
    expect(api.calls('PATCH /annotations/:uuid')[0].body).toEqual({ feedback: 'correct' });
  });

  it('flags the agent as wrong with a reason, without dismissing the thread', async () => {
    const api = mockApi(withTimeline());
    renderPage();

    const opened = await card('Transaction 2');
    await userEvent.click(within(opened).getByRole('button', { name: 'Reply' }));
    await userEvent.click(await within(opened).findByRole('button', { name: 'Flag incorrect' }));
    const dialog = await screen.findByRole('dialog', { name: 'Flag as incorrect' });
    await userEvent.type(within(dialog).getByLabelText('What did it get wrong?'), 'Wrong shop');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Flag incorrect' }));
    await waitFor(() => expect(api.calls('PATCH /annotations/:uuid')).toHaveLength(1));
    expect(api.calls('PATCH /annotations/:uuid')[0].body).toEqual({ feedback: 'incorrect', feedback_reason: 'Wrong shop' });
  });

  it('shows a verdict already given, with its reason, in place of the question', async () => {
    const judged = annotationTimeline('transaction', uuid(1002), [
      annotation({
        uuid: uuid(2),
        body: 'Filed under Groceries from the merchant rule.',
        kind: 'reasoning',
        author_kind: 'agent',
        agent_name: 'Helper',
        author_first_name: null,
        author_user_id: null,
        feedback: 'incorrect',
        feedback_reason: 'It was a present',
        learning_status: 'pending',
      }),
    ]);
    mockApi(withTimeline({ 'GET /annotations': judged }));
    renderPage();

    const opened = await card('Transaction 2');
    await userEvent.click(within(opened).getByRole('button', { name: 'Reply' }));
    expect(await within(opened).findByText('Marked incorrect')).toBeInTheDocument();
    expect(within(opened).getByText('Reason: It was a present')).toBeInTheDocument();
    expect(within(opened).queryByRole('button', { name: 'Looks good' })).not.toBeInTheDocument();
  });
});

describe('Agent activity: resolving in bulk', () => {
  const openBulk = async () => {
    await card('Transaction 1');
    await userEvent.click(screen.getByRole('button', { name: 'Resolve in bulk' }));
  };

  it('resolves every open thread on a reviewed transaction once confirmed', async () => {
    const api = mockApi(routes());
    renderPage();
    await openBulk();

    await userEvent.click(await screen.findByRole('menuitem', { name: 'Resolve on reviewed transactions' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Resolve activities on reviewed transactions')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Resolve reviewed' }));
    await waitFor(() => expect(api.calls('POST /annotations/manual-resolve')).toHaveLength(1));
    expect(api.calls('POST /annotations/manual-resolve')[0].body).toEqual({ scope: 'reviewed' });
  });

  it('resolves every open thread once confirmed, and nothing when cancelled', async () => {
    const api = mockApi(routes());
    renderPage();
    await openBulk();

    await userEvent.click(await screen.findByRole('menuitem', { name: 'Resolve all open' }));
    let dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/This applies to all open activities, not just the ones shown/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(api.calls('POST /annotations/manual-resolve')).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', { name: 'Resolve in bulk' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Resolve all open' }));
    dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Resolve all' }));
    await waitFor(() => expect(api.calls('POST /annotations/manual-resolve')).toHaveLength(1));
    expect(api.calls('POST /annotations/manual-resolve')[0].body).toEqual({ scope: 'all' });
  });

  it('resolves the open threads the agent was sure of in one request, however many there are', async () => {
    // Two more the agent was sure of, beside the one of THREADS.
    const sure = [7, 8].map((n) => thread(n, { ...agent, kind: 'reasoning', meta: { confidence: 0.9 } }));
    const api = mockApi(routes([...THREADS, ...sure], { 'POST /annotations/manual-resolve': { resolved: 3 } }));
    renderPage();
    await openBulk();

    await userEvent.click(await screen.findByRole('menuitem', { name: 'Resolve high-confidence (3)' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Resolve high-confidence' }));
    await waitFor(() => expect(api.calls('POST /annotations/manual-resolve')).toHaveLength(1));
    expect(api.calls('POST /annotations/manual-resolve').map((call) => call.body)).toEqual([{ uuids: [uuid(2), uuid(7), uuid(8)] }]);
  });

  it('offers no high-confidence batch when no open thread carries a confidence that high', async () => {
    mockApi(routes(THREADS.map((t) => ({ ...t, meta: null }))));
    renderPage();
    await openBulk();

    expect(await screen.findByRole('menuitem', { name: 'Resolve all open' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /high-confidence/ })).not.toBeInTheDocument();
  });

  it('offers nothing to resolve when no thread is open', async () => {
    mockApi(routes([thread(5, { status: 'resolved' })]));
    renderPage();
    await screen.findByText('Nothing is waiting');
    await userEvent.click(screen.getByRole('button', { name: 'Resolve in bulk' }));

    expect(await screen.findByRole('menuitem', { name: 'Resolve all open' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: 'Resolve on reviewed transactions' })).toHaveAttribute('aria-disabled', 'true');
  });
});
