import { describe, it, expect, afterEach, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { tagRuleResponseSchema, type TagRuleWriteInput } from '@nuggets/shared';
import { apiError, mockApi, type ApiRequest } from '../../../test/apiServer';
import { tagRule, tagRuleTestAnswer, uuidFor } from '../../../test/fixtures';
import {
  useCreateTagRuleMutation,
  useDeleteTagRuleMutation,
  useReorderTagRulesMutation,
  reorderedInPlace,
  useTagRuleQuery,
  useTagRulesQuery,
  useTagRuleTestQuery,
  useUpdateTagRuleMutation,
} from '../tagRules';
import { reportKeys, tagKeys, tagRuleKeys, transactionKeys } from '../keys';
import { useDeleteTagMutation } from '../referenceData';

/**
 * The tag rule hooks: the list (one per filter), one rule, the writes (which run every rule again,
 * so the tags, the transactions and the reports go stale with the rules), the order (shown at once,
 * put back when refused) and the draft's preview (asked only for a draft the server takes).
 */

const setup = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper };
};
const stale = (client: QueryClient, key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
const parsed = (n: number) => tagRuleResponseSchema.parse(tagRule(n));

const write: TagRuleWriteInput = {
  name: 'Costco',
  tag_uuid: uuidFor(34, 1),
  applies_to: 'transactions',
  mode: 'two_way',
  is_active: true,
  conditions: { field: 'group', not: false, match: 'all', conditions: [{ field: 'description', not: false, method: 'contains', text: 'costco' }] },
};

afterEach(() => vi.unstubAllGlobals());

describe('tag rule queries', () => {
  it('keeps one list per filter', async () => {
    const api = mockApi({ 'GET /tag-rules': (req: ApiRequest) => ({ rules: req.query.get('budget_item_uuid') ? [tagRule(2)] : [tagRule(1), tagRule(2)] }) });
    const { wrapper } = setup();
    const all = renderHook(() => useTagRulesQuery(), { wrapper });
    const item = renderHook(() => useTagRulesQuery({ budget_item_uuid: uuidFor(36, 1), merchant_uuid: undefined }), { wrapper });
    await waitFor(() => expect(all.result.current.data).toHaveLength(2));
    await waitFor(() => expect(item.result.current.data).toHaveLength(1));
    expect(api.calls('GET /tag-rules')).toHaveLength(2);
  });

  it('reads one rule once its uuid is known', async () => {
    const api = mockApi({ 'GET /tag-rules/:uuid': tagRule(3) });
    const { wrapper } = setup();
    const none = renderHook(() => useTagRuleQuery(undefined), { wrapper });
    expect(none.result.current.fetchStatus).toBe('idle');
    const one = renderHook(() => useTagRuleQuery(parsed(3).uuid), { wrapper });
    await waitFor(() => expect(one.result.current.data?.name).toBe('Rule 3'));
    expect(api.calls('GET /tag-rules/:uuid')).toHaveLength(1);
  });

  it('asks what a draft matches only while there is one, and keeps the last answer while the next loads', async () => {
    let answer = 1;
    const api = mockApi({ 'POST /tag-rules/test': () => tagRuleTestAnswer({ matches: { transactions: answer++, budget_items: 0 } }) });
    const { wrapper } = setup();
    const { result, rerender } = renderHook(({ draft }) => useTagRuleTestQuery(draft), {
      wrapper,
      initialProps: { draft: null as { applies_to: 'transactions'; conditions: TagRuleWriteInput['conditions'] } | null },
    });
    expect(result.current.fetchStatus).toBe('idle');
    rerender({ draft: { applies_to: 'transactions', conditions: write.conditions } });
    await waitFor(() => expect(result.current.data?.matches.transactions).toBe(1));
    rerender({ draft: { applies_to: 'transactions', conditions: { ...write.conditions, match: 'any' } } });
    expect(result.current.data?.matches.transactions).toBe(1);
    await waitFor(() => expect(result.current.data?.matches.transactions).toBe(2));
    expect(api.calls('POST /tag-rules/test').map((req) => (req.body as { conditions: { match: string } }).conditions.match)).toEqual(['all', 'any']);
  });
});

describe('tag rule writes', () => {
  const seed = (client: QueryClient) => {
    client.setQueryData(tagRuleKeys.list({}), [parsed(1), parsed(2), parsed(3)]);
    client.setQueryData(tagKeys.list(), []);
    client.setQueryData(transactionKeys.detail('t-1'), {});
    client.setQueryData(reportKeys.sankey('root', {}), {});
  };

  /** A write as the test drives it: its hook, what its mutation is called with, and the route that answers it. */
  type Write = { mutateAsync: (args: never) => Promise<unknown> };
  it.each<[string, () => Write, unknown, Record<string, unknown>]>([
    ['a rule added', () => useCreateTagRuleMutation(), write, { 'POST /tag-rules': { status: 201, body: tagRule(9) } }],
    ['a rule saved', () => useUpdateTagRuleMutation(), { uuid: tagRule(1).uuid, rule: write }, { 'PUT /tag-rules/:uuid': tagRule(1) }],
    ['a rule deleted', () => useDeleteTagRuleMutation(), tagRule(2).uuid, { 'DELETE /tag-rules/:uuid': { success: true, message: 'Tag rule deleted' } }],
  ])('%s makes the rules, the tags, the transactions and the reports stale', async (_name, hook, args, routes) => {
    mockApi(routes);
    const { client, wrapper } = setup();
    seed(client);
    const { result } = renderHook(hook, { wrapper });
    await act(async () => {
      await result.current.mutateAsync(args as never);
    });
    for (const key of [tagRuleKeys.list({}), tagKeys.list(), transactionKeys.detail('t-1'), reportKeys.sankey('root', {})]) {
      expect(stale(client, key)).toBe(true);
    }
  });

  it('a tag deleted makes the rules stale: its rules go with it', async () => {
    mockApi({ 'DELETE /tags/:uuid': { success: true, message: 'Tag deleted' } });
    const { client, wrapper } = setup();
    seed(client);
    const { result } = renderHook(() => useDeleteTagMutation(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync(uuidFor(34, 1));
    });
    expect(stale(client, tagRuleKeys.list({}))).toBe(true);
  });

  it('shows a new order at once, and keeps the server’s', async () => {
    const api = mockApi({ 'PUT /tag-rules/order': { rules: [tagRule(3), tagRule(1), tagRule(2)] } });
    const { client, wrapper } = setup();
    seed(client);
    const { result } = renderHook(() => useReorderTagRulesMutation(), { wrapper });
    const order = [parsed(3).uuid, parsed(1).uuid, parsed(2).uuid];
    act(() => result.current.mutate({ uuids: order }));
    await waitFor(() => expect(client.getQueryData<{ uuid: string }[]>(tagRuleKeys.list({}))?.map((rule) => rule.uuid)).toEqual(order));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.calls('PUT /tag-rules/order')[0]?.body).toEqual({ uuids: order });
  });

  it("moves one kind's rules in the places they hold, the other kind's staying put, on every list", () => {
    const [a, b, c, d] = [1, 2, 3, 4].map((n) => parsed(n));
    // Every rule: a and c are one kind's, b and d the other's. One kind's list: a and c.
    expect(reorderedInPlace([a, b, c, d], [c.uuid, a.uuid]).map((rule) => rule.uuid)).toEqual([c, b, a, d].map((rule) => rule.uuid));
    expect(reorderedInPlace([a, c], [c.uuid, a.uuid]).map((rule) => rule.uuid)).toEqual([c.uuid, a.uuid]);
    // A list of the other kind is as it was.
    expect(reorderedInPlace([b, d], [c.uuid, a.uuid]).map((rule) => rule.uuid)).toEqual([b.uuid, d.uuid]);
  });

  it('sends one kind with its rules, and keeps the answer on that kind’s list', async () => {
    const api = mockApi({ 'PUT /tag-rules/order': { rules: [tagRule(2), tagRule(1)] } });
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useReorderTagRulesMutation(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ uuids: [parsed(2).uuid, parsed(1).uuid], gives: 'category' });
    });
    expect(api.calls('PUT /tag-rules/order')[0]?.body).toEqual({ uuids: [parsed(2).uuid, parsed(1).uuid], gives: 'category' });
    expect(client.getQueryData<{ uuid: string }[]>(tagRuleKeys.list({ gives: 'category' }))?.map((rule) => rule.uuid)).toEqual([parsed(2).uuid, parsed(1).uuid]);
  });

  it('puts the order back when the server refuses it', async () => {
    mockApi({ 'PUT /tag-rules/order': apiError(400, 'Name every rule once', 'TAG_RULE_ORDER_MISMATCH'), 'GET /tag-rules': { rules: [tagRule(1), tagRule(2), tagRule(3)] } });
    const { client, wrapper } = setup();
    seed(client);
    const { result } = renderHook(() => useReorderTagRulesMutation(), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync({ uuids: [parsed(2).uuid, parsed(1).uuid, parsed(3).uuid] })).rejects.toMatchObject({ code: 'TAG_RULE_ORDER_MISMATCH' });
    });
    expect(client.getQueryData<{ uuid: string }[]>(tagRuleKeys.list({}))?.map((rule) => rule.uuid)).toEqual([1, 2, 3].map((n) => parsed(n).uuid));
  });
});
