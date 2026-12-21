import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCreateW2Mutation, useDeleteW2Mutation } from '../w2s';
import { useUploadRecordDocumentsMutation } from '../documents';
import { useUpdateEmployerMutation } from '../paychecks';
import { paycheckKeys, w2Keys } from '../keys';
import { createW2, deleteW2, updateEmployer, uploadRecordDocuments } from '../../../services/api';

/**
 * The W-2 writes invalidate everything W-2-shaped and the employers, whose `w2_count` they change
 * (an employer with W-2s is archived, not deleted); an employer write invalidates the W-2s, which
 * show its name and EIN.
 */

vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/api')>();
  return { ...actual, createW2: vi.fn(), deleteW2: vi.fn(), uploadRecordDocuments: vi.fn(), updateEmployer: vi.fn() };
});

const setup = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  client.setQueryData(w2Keys.list({ page: 1 }), { w2s: [] });
  client.setQueryData(w2Keys.summary({}), { years: [] });
  client.setQueryData(w2Keys.detail('w1'), { uuid: 'w1' });
  client.setQueryData(paycheckKeys.employers(true), []);
  client.setQueryData(paycheckKeys.categories(), { groups: [] });
  return { client, wrapper };
};

const stale = (client: QueryClient, key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;

describe('W-2 writes', () => {
  beforeEach(() => vi.clearAllMocks());

  type Write = { mutateAsync: (args: never) => Promise<unknown> };
  it.each<[string, () => Write, unknown, () => void]>([
    ['a W-2 added', () => useCreateW2Mutation(), {}, () => vi.mocked(createW2).mockResolvedValue({} as never)],
    ['a W-2 deleted', () => useDeleteW2Mutation(), 'w1', () => vi.mocked(deleteW2).mockResolvedValue(undefined)],
  ])('invalidates the W-2s and the employers after %s, and leaves the rest of the paychecks alone', async (_what, hook, args, answer) => {
    answer();
    const { client, wrapper } = setup();
    const { result } = renderHook(hook, { wrapper });
    await (result.current.mutateAsync as (a: unknown) => Promise<unknown>)(args);
    await waitFor(() => expect(stale(client, paycheckKeys.employers(true))).toBe(true));
    expect(stale(client, w2Keys.list({ page: 1 }))).toBe(true);
    // The W-2s tab's chart adds up every W-2: a deleted one leaves it.
    expect(stale(client, w2Keys.summary({}))).toBe(true);
    expect(stale(client, w2Keys.detail('w1'))).toBe(true);
    expect(stale(client, paycheckKeys.categories())).toBe(false);
  });

  it('invalidates the W-2s that show documents after a document is uploaded, and leaves the employers and summary alone', async () => {
    vi.mocked(uploadRecordDocuments).mockResolvedValue(undefined as never);
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useUploadRecordDocumentsMutation(), { wrapper });
    await result.current.mutateAsync({ kind: 'w2', uuid: 'w1', files: [], folder: undefined });
    await waitFor(() => expect(stale(client, w2Keys.detail('w1'))).toBe(true));
    expect(stale(client, w2Keys.list({ page: 1 }))).toBe(true);
    expect(stale(client, w2Keys.summary({}))).toBe(false);
    expect(stale(client, paycheckKeys.employers(true))).toBe(false);
    expect(stale(client, paycheckKeys.categories())).toBe(false);
  });

  it('invalidates the W-2s after an employer is changed', async () => {
    vi.mocked(updateEmployer).mockResolvedValue({} as never);
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useUpdateEmployerMutation(), { wrapper });
    await result.current.mutateAsync({ uuid: 'e1', body: { ein: '12-3456789' } });
    await waitFor(() => expect(stale(client, w2Keys.list({ page: 1 }))).toBe(true));
    expect(stale(client, paycheckKeys.employers(true))).toBe(true);
  });
});
