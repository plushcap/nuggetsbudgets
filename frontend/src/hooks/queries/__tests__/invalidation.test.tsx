import { describe, it, expect, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useRemoveTagFromTransactionMutation, useSplitTransactionMutation, useUnsplitTransactionMutation } from '../transactions';
import { useAdjustBalanceMutation, useUpdateAccountWithImageMutation } from '../accounts';
import { useCreateManagedBudgetPeriodMutation, useDeleteBudgetItemMutation, useDeleteBudgetPeriodMutation, useUpdateBudgetItemMutation } from '../budgets';
import { useDeleteMerchantMutation, useUpdateMerchantMutation } from '../referenceData';
import { invalidateTransactionData } from '../invalidation';
import { authKeys } from '../auth';
import { billKeys } from '../bills';
import { budgetKeys, chatKeys, documentKeys, goalKeys, merchantKeys, netWorthKeys, paycheckKeys, reportKeys, settingsKeys, tagKeys, transactionKeys } from '../keys';
import { adjustAccountBalance, createManagedBudgetPeriod, deleteBudgetItem, deleteBudgetPeriod, deleteMerchant, removeTagFromTransaction, splitTransaction, unsplitTransaction, updateAccountWithImage, updateBudgetItem, updateMerchant } from '../../../services/api';

vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/api')>();
  return {
    ...actual,
    removeTagFromTransaction: vi.fn(),
    splitTransaction: vi.fn(),
    unsplitTransaction: vi.fn(),
    adjustAccountBalance: vi.fn(),
    createManagedBudgetPeriod: vi.fn(),
    deleteBudgetPeriod: vi.fn(),
    deleteBudgetItem: vi.fn(),
    deleteMerchant: vi.fn(),
    updateMerchant: vi.fn(),
    updateAccountWithImage: vi.fn(),
    updateBudgetItem: vi.fn(),
  };
});

// Screens that show totals derived from transactions.
const derived = [
  transactionKeys.detail('t1'),
  tagKeys.detail('tag-1'),
  merchantKeys.detail('m-1'),
  billKeys.month('2026-10'),
  [...netWorthKeys.all, 'current'],
  goalKeys.list(),
  reportKeys.sankey(undefined, {}),
  // A budget item's documents are its transactions' too, and the library names each one's records.
  documentKeys.record('budget_item', 'b-1'),
  documentKeys.list({}),
];
const unrelated = [authKeys.me(), [...settingsKeys.all, 'app']];

function seeded() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  for (const key of [...derived, ...unrelated]) client.setQueryData(key, { seeded: true });
  return client;
}
const invalidated = (client: QueryClient, key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;

describe('invalidateTransactionData', () => {
  it('marks every transaction-derived screen stale, and nothing else', () => {
    const client = seeded();
    invalidateTransactionData(client);
    for (const key of derived) expect(invalidated(client, key), JSON.stringify(key)).toBe(true);
    for (const key of unrelated) expect(invalidated(client, key), JSON.stringify(key)).toBe(false);
  });

  it("refreshes a tag's page after a transaction loses that tag", async () => {
    vi.mocked(removeTagFromTransaction).mockResolvedValue(undefined as never);
    const client = seeded();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useRemoveTagFromTransactionMutation(), { wrapper });

    await result.current.mutateAsync(['t1', 'tag-1'] as never);

    expect(invalidated(client, tagKeys.detail('tag-1'))).toBe(true);
    expect(invalidated(client, [...netWorthKeys.all, 'current'])).toBe(true);
  });

  // The splits a re-split or an unsplit deletes leave their attachments, notes and paycheck
  // links to the transaction, whose page showed the ones it had before.
  it("refreshes the notes, the paychecks and a transaction's attachments, no other's, after a split or an unsplit of it", async () => {
    vi.mocked(splitTransaction).mockResolvedValue(undefined as never);
    vi.mocked(unsplitTransaction).mockResolvedValue(undefined as never);
    const writes = [
      { hook: useSplitTransactionMutation, args: ['t1', []] },
      { hook: useUnsplitTransactionMutation, args: ['t1'] },
    ];
    for (const { hook, args } of writes) {
      const client = seeded();
      for (const uuid of ['t1', 't2']) client.setQueryData(documentKeys.record('transaction', uuid), { attachments: [] });
      const moved = [chatKeys.linked('transaction'), chatKeys.counts(), paycheckKeys.detail('p1')];
      for (const key of moved) client.setQueryData(key, { seeded: true });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      const { result } = renderHook(() => hook(), { wrapper });

      await result.current.mutateAsync(args as never);

      expect(invalidated(client, documentKeys.record('transaction', 't1'))).toBe(true);
      expect(invalidated(client, documentKeys.record('transaction', 't2'))).toBe(false);
      for (const key of [...derived, ...moved]) expect(invalidated(client, key), JSON.stringify(key)).toBe(true);
    }
  });

  // The net-worth report kept the old total after Adjust Balance.
  it('refreshes the document lists, which name the merchants, after a merchant is renamed', async () => {
    vi.mocked(updateMerchant).mockResolvedValue(undefined as never);
    const client = seeded();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useUpdateMerchantMutation(), { wrapper });

    await result.current.mutateAsync({ uuid: 'm-1', data: { name: 'Made-up shop' } } as never);

    expect(invalidated(client, documentKeys.record('budget_item', 'b-1'))).toBe(true);
  });

  it('refreshes the documents, whose folders are named after the records, after an account or a budget item is renamed', async () => {
    vi.mocked(updateAccountWithImage).mockResolvedValue(undefined as never);
    vi.mocked(updateBudgetItem).mockResolvedValue(undefined as never);
    for (const hook of [useUpdateAccountWithImageMutation, useUpdateBudgetItemMutation]) {
      const client = seeded();
      client.setQueryData(documentKeys.record('account', 'a1'), { seeded: true });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      const { result } = renderHook(() => hook(), { wrapper });
      await result.current.mutateAsync({ uuid: 'a1', data: {}, formData: new FormData() } as never);
      expect(invalidated(client, documentKeys.record('account', 'a1'))).toBe(true);
      expect(invalidated(client, documentKeys.record('budget_item', 'b-1'))).toBe(true);
    }
  });

  it('refreshes net worth and every derived total after a balance adjustment', async () => {
    vi.mocked(adjustAccountBalance).mockResolvedValue(undefined as never);
    const client = seeded();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useAdjustBalanceMutation(), { wrapper });

    await result.current.mutateAsync({ uuid: 'a1', targetBalance: 100 });

    for (const key of derived) expect(invalidated(client, key), JSON.stringify(key)).toBe(true);
  });

  // A new period takes the transactions in its dates, and a deleted
  // one gives them back; the transaction lists kept showing the old period.
  it('refreshes transactions when a budget period is created or deleted', async () => {
    vi.mocked(createManagedBudgetPeriod).mockResolvedValue({} as never);
    vi.mocked(deleteBudgetPeriod).mockResolvedValue({} as never);
    for (const useMutationHook of [useCreateManagedBudgetPeriodMutation, useDeleteBudgetPeriodMutation]) {
      const client = seeded();
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      const { result } = renderHook(() => useMutationHook(), { wrapper });

      await (result.current.mutateAsync as (args: unknown) => Promise<unknown>)(
        useMutationHook === useDeleteBudgetPeriodMutation ? 'p-1' : [2026, 11],
      );

      expect(invalidated(client, transactionKeys.detail('t1')), useMutationHook.name).toBe(true);
    }
  });
});

// The page of a record that was just deleted or merged away is still on screen until it has
// navigated on: refetching the record's own queries got 404s, and a "not found" state on the way out.
describe('a removed record', () => {
  const GONE = '01900000-0000-7000-8000-00000000000a';
  const KEPT = '01900000-0000-7000-8000-00000000000b';

  /** Queries on screen (mounted, so an invalidation refetches them), each counting its fetches. */
  function onScreen(keys: Record<string, readonly unknown[]>) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
    const fetches = Object.fromEntries(Object.keys(keys).map((name) => [name, vi.fn().mockResolvedValue({ name })]));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const useAll = () => {
      // The same queries in the same order every render.
      // eslint-disable-next-line react-hooks/rules-of-hooks
      for (const [name, queryKey] of Object.entries(keys)) useQuery({ queryKey, queryFn: fetches[name] });
    };
    return { client, fetches, wrapper, useAll };
  }

  it('is not refetched by invalidateTransactionData, while everything else is', async () => {
    const keys = {
      gone: merchantKeys.detail(GONE),
      goneTransactions: transactionKeys.list({ merchant_uuid: GONE, page: 1 }),
      kept: merchantKeys.detail(KEPT),
      list: merchantKeys.list(),
    };
    const { client, fetches, wrapper, useAll } = onScreen(keys);
    renderHook(useAll, { wrapper });
    await waitFor(() => expect(fetches.list).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(fetches.gone).toHaveBeenCalledTimes(1));

    invalidateTransactionData(client, GONE);

    await waitFor(() => expect(fetches.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(fetches.kept).toHaveBeenCalledTimes(2));
    expect(fetches.gone).toHaveBeenCalledTimes(1);
    expect(fetches.goneTransactions).toHaveBeenCalledTimes(1);
    // Stale all the same: opening the record again asks the server, which says it's gone.
    expect(invalidated(client, keys.gone)).toBe(true);
    expect(invalidated(client, keys.goneTransactions)).toBe(true);
  });

  it('is not refetched after deleting a budget item or a merchant', async () => {
    vi.mocked(deleteBudgetItem).mockResolvedValue({ message: 'deleted' });
    vi.mocked(deleteMerchant).mockResolvedValue(undefined as never);
    const cases = [
      {
        useMutationHook: useDeleteBudgetItemMutation,
        args: GONE as unknown,
        keys: { gone: [...budgetKeys.item(GONE), 'usage'], goneHistory: [...budgetKeys.all, 'eventHistory', [GONE, { limit: 100 }]], list: [...budgetKeys.all, 'items'] },
      },
      {
        useMutationHook: useDeleteMerchantMutation,
        args: { uuid: GONE } as unknown,
        keys: { gone: merchantKeys.detail(GONE), goneHistory: [...merchantKeys.detail(GONE), 'rules'], list: merchantKeys.list() },
      },
    ];
    for (const { useMutationHook, args, keys } of cases) {
      const { client, fetches, wrapper, useAll } = onScreen(keys);
      const { result } = renderHook(() => { useAll(); return useMutationHook(); }, { wrapper });
      await waitFor(() => expect(fetches.list).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(fetches.gone).toHaveBeenCalledTimes(1));

      await (result.current.mutateAsync as (args: unknown) => Promise<unknown>)(args);

      await waitFor(() => expect(fetches.list, useMutationHook.name).toHaveBeenCalledTimes(2));
      expect(fetches.gone, useMutationHook.name).toHaveBeenCalledTimes(1);
      expect(fetches.goneHistory, useMutationHook.name).toHaveBeenCalledTimes(1);
      expect(invalidated(client, keys.gone), useMutationHook.name).toBe(true);
    }
  });
});
