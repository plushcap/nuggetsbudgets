import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  useCreatePaycheckMutation,
  useMergePaycheckCategoryMutation,
  useReorderPaycheckCategoriesMutation,
  useRestorePaycheckCategoryDefaultsMutation,
  useUpdatePaycheckCategoryMutation,
} from '../paychecks';
import { paycheckKeys, retirementKeys } from '../keys';
import { createPaycheck, mergePaycheckCategory, reorderPaycheckCategories, restorePaycheckCategoryDefaults, updatePaycheckCategory } from '../../../services/api';

/**
 * The paycheck writes: each invalidates everything paycheck-shaped and every retirement plan's
 * model, whose paycheck hints read the paychecks by their categories (premiums by category name,
 * deferrals by what a category counts as).
 */

vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/api')>();
  return {
    ...actual,
    createPaycheck: vi.fn(),
    updatePaycheckCategory: vi.fn(),
    mergePaycheckCategory: vi.fn(),
    reorderPaycheckCategories: vi.fn(),
    restorePaycheckCategoryDefaults: vi.fn(),
  };
});

const setup = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  client.setQueryData(retirementKeys.model('plan-1'), { plan: 'plan-1' });
  client.setQueryData(paycheckKeys.categories(), { groups: [] });
  client.setQueryData(paycheckKeys.summary({ period: 'year' }), { periods: [] });
  return { client, wrapper };
};

const stale = (client: QueryClient, key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;

describe('paycheck writes', () => {
  beforeEach(() => vi.clearAllMocks());

  /** A write as the test drives it: its hook, and what its mutation is called with. */
  type Write = { mutateAsync: (args: never) => Promise<unknown> };
  it.each<[string, () => Write, unknown, () => void]>([
    ['a paycheck saved', () => useCreatePaycheckMutation(), {}, () => vi.mocked(createPaycheck).mockResolvedValue({} as never)],
    ['a category changed', () => useUpdatePaycheckCategoryMutation(), { uuid: 'c1', body: { name: 'Dental' } }, () => vi.mocked(updatePaycheckCategory).mockResolvedValue({} as never)],
    ['a category merged', () => useMergePaycheckCategoryMutation(), { uuid: 'c1', body: { into_uuid: 'c2' } }, () => vi.mocked(mergePaycheckCategory).mockResolvedValue({} as never)],
    ['the defaults restored', () => useRestorePaycheckCategoryDefaultsMutation(), undefined, () => vi.mocked(restorePaycheckCategoryDefaults).mockResolvedValue({} as never)],
  ])('invalidates the paychecks and every retirement plan’s model after %s', async (_what, hook, args, answer) => {
    answer();
    const { client, wrapper } = setup();
    const { result } = renderHook(hook, { wrapper });
    await (result.current.mutateAsync as (a: unknown) => Promise<unknown>)(args);
    await waitFor(() => expect(stale(client, retirementKeys.model('plan-1'))).toBe(true));
    expect(stale(client, paycheckKeys.categories())).toBe(true);
    expect(stale(client, paycheckKeys.summary({ period: 'year' }))).toBe(true);
  });

  it('shows the reordered tree at once, and invalidates the retirement models too', async () => {
    const tree = { groups: [{ uuid: 'g1', name: 'Taxes' }] } as never;
    vi.mocked(reorderPaycheckCategories).mockResolvedValue(tree);
    const { client, wrapper } = setup();
    const { result } = renderHook(() => useReorderPaycheckCategoriesMutation(), { wrapper });
    await result.current.mutateAsync({ uuids: ['0190a000-003c-7000-8000-000000000001'] });
    expect(client.getQueryData(paycheckKeys.categories())).toEqual(tree);
    await waitFor(() => expect(stale(client, retirementKeys.model('plan-1'))).toBe(true));
  });
});
