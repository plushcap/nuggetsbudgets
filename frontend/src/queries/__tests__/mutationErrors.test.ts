import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, type MutationMeta } from '@tanstack/react-query';
import { createMutationCache } from '../mutationErrors';
import { queryClient } from '../queryClient';
import { SessionExpiredError, apiErrorFrom } from '../../services/api/base';

vi.mock('react-hot-toast', () => {
  const toast = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() });
  return { default: toast, toast };
});

const toastMock = async () => (await import('react-hot-toast')).default;

/** Runs one mutation that fails with `error` on a client built with the app's mutation cache (or `client`). */
async function fail(error: unknown, meta?: MutationMeta, client = new QueryClient({ mutationCache: createMutationCache(), defaultOptions: { mutations: { retry: false } } })) {
  const mutation = client.getMutationCache().build(client, {
    mutationFn: () => Promise.reject(error),
    ...(meta ? { meta } : {}),
  });
  await expect(mutation.execute(undefined)).rejects.toBe(error);
}

/** An error as the API helpers make it from an error answer. */
const answered = (status: number, body: Record<string, unknown>) =>
  apiErrorFrom(new Response(null, { status, statusText: 'Refused' }), body);

describe('the mutation cache: a failure toast for a mutation with meta.errorMessage', () => {
  beforeEach(async () => {
    vi.mocked((await toastMock()).error).mockClear();
  });

  it('toasts the meta message when the failure has no reason of the server’s', async () => {
    await fail(new TypeError('Failed to fetch'), { errorMessage: 'Couldn’t save it' });
    const toast = await toastMock();
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('Couldn’t save it');
  });

  it('toasts the server’s reason when it gave one, in Ledger wording', async () => {
    await fail(answered(409, { error: 'The tenant is busy', code: 'RECORD_BUSY' }), { errorMessage: 'Couldn’t save it' });
    expect((await toastMock()).error).toHaveBeenCalledTimes(1);
    expect((await toastMock()).error).toHaveBeenCalledWith('The ledger is busy');
  });

  it('toasts on an expired session too, as each caller did before (its own text)', async () => {
    await fail(new SessionExpiredError(), { errorMessage: 'Couldn’t save it' });
    expect((await toastMock()).error).toHaveBeenCalledTimes(1);
    expect((await toastMock()).error).toHaveBeenCalledWith('Your session has expired');
  });

  it('is the app’s own client’s mutation cache', async () => {
    await fail(new TypeError('Failed to fetch'), { errorMessage: 'Couldn’t save it' }, queryClient);
    expect((await toastMock()).error).toHaveBeenCalledTimes(1);
    expect((await toastMock()).error).toHaveBeenCalledWith('Couldn’t save it');
  });

  it('toasts nothing for a mutation without the meta: its callers say it', async () => {
    await fail(answered(400, { error: 'No' }));
    await fail(answered(400, { error: 'No' }), {});
    expect((await toastMock()).error).not.toHaveBeenCalled();
  });

  it('types the meta through Register: errorMessage is a string, and no other key is taken', () => {
    // @ts-expect-error errorMessage is the toast's text
    const notText: MutationMeta = { errorMessage: 42 };
    // @ts-expect-error a key the app doesn't read
    const unknownKey: MutationMeta = { errorMesage: 'Couldn’t save it' };
    expect([notText, unknownKey]).toHaveLength(2);
  });
});
