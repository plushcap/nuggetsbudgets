import { describe, it, expect, vi, afterEach } from 'vitest';
import * as goals from '../goals';
import { associateAccountWithGoal, removeAccountFromGoal } from '../goals';

// A goal is named by its uuid, and so is a linked account in the unlink URL; the numeric
// paths answer 404. A goal links accounts only: the envelope links are gone.
describe('goal link URLs', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const stubFetch = () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ message: 'ok' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  const sent = (fetchMock: ReturnType<typeof stubFetch>) => {
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    return { path: new URL(url, 'http://localhost').pathname, method: init.method, body: init.body ?? null };
  };

  it('unlinks an account by its uuid', async () => {
    const fetchMock = stubFetch();
    await removeAccountFromGoal('goal-uuid', 'account-uuid');
    expect(sent(fetchMock)).toEqual({ path: '/api/goals/goal-uuid/accounts/account-uuid', method: 'DELETE', body: null });
  });

  it('links an account to the goal named by its uuid', async () => {
    const fetchMock = stubFetch();
    await associateAccountWithGoal('goal-uuid', 7);
    expect(sent(fetchMock)).toEqual({ path: '/api/goals/goal-uuid/accounts', method: 'POST', body: JSON.stringify({ account_id: 7 }) });
  });

  it('has no call that links or unlinks an envelope', () => {
    expect(Object.keys(goals).filter((name) => /budgetitem|envelope/i.test(name))).toEqual([]);
  });
});
