import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useDeleteRetirementScenarioMutation, useResetRetirementRowFieldsMutation } from '../retirement';
import { useUpdateBudgetItemMutation } from '../budgets';
import { invalidateTransactionData } from '../invalidation';
import { retirementKeys } from '../keys';
import { deleteRetirementScenario, updateBudgetItem } from '../../../services/api';
import { apiDelete } from '../../../services/api/base';

vi.mock('../../../services/api/base', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/api/base')>();
  return { ...actual, apiDelete: vi.fn() };
});

vi.mock('../../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/api')>();
  return { ...actual, deleteRetirementScenario: vi.fn(), updateBudgetItem: vi.fn() };
});

const setup = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper };
};

describe('retirement queries', () => {
  beforeEach(() => vi.clearAllMocks());

  it('drops a deleted scenario’s own queries rather than fetch them again', async () => {
    vi.mocked(deleteRetirementScenario).mockResolvedValue(undefined);
    const { client, wrapper } = setup();
    client.setQueryData(retirementKeys.model('s1'), { plan: 's1' });
    client.setQueryData(retirementKeys.cashFlows('s1'), { cash_flows: [] });
    client.setQueryData(retirementKeys.model('base'), { plan: 'base' });
    const cancel = vi.spyOn(client, 'cancelQueries');
    const { result } = renderHook(() => useDeleteRetirementScenarioMutation(), { wrapper });
    await result.current.mutateAsync('s1');
    await waitFor(() => expect(client.getQueryState(retirementKeys.model('base'))?.isInvalidated).toBe(true));
    expect(cancel).toHaveBeenCalledWith({ queryKey: retirementKeys.model('s1') });
    expect(client.getQueryState(retirementKeys.model('s1'))).toBeUndefined();
    expect(client.getQueryState(retirementKeys.cashFlows('s1'))).toBeUndefined();
  });

  it('sends a field reset as ?fields= on the row’s route', async () => {
    vi.mocked(apiDelete).mockResolvedValue(undefined);
    const { wrapper } = setup();
    const { result } = renderHook(() => useResetRetirementRowFieldsMutation(), { wrapper });
    await result.current.mutateAsync({ planUuid: 'p1', kind: 'cash_flows', rowUuid: 'f1', fields: ['amount', 'start_kind'] });
    expect(apiDelete).toHaveBeenCalledWith('/retirement/plans/p1/cash-flows/f1?fields=amount%2Cstart_kind');
  });

  it('marks the plans’ models stale when a budget item or a transaction changes elsewhere', async () => {
    vi.mocked(updateBudgetItem).mockResolvedValue({} as never);
    const { client, wrapper } = setup();
    client.setQueryData(retirementKeys.model('base'), { plan: 'base' });
    const { result } = renderHook(() => useUpdateBudgetItemMutation(), { wrapper });
    await result.current.mutateAsync({ uuid: 'b1', data: {} as never });
    await waitFor(() => expect(client.getQueryState(retirementKeys.model('base'))?.isInvalidated).toBe(true));

    client.setQueryData(retirementKeys.model('base'), { plan: 'base' });
    expect(client.getQueryState(retirementKeys.model('base'))?.isInvalidated).toBe(false);
    invalidateTransactionData(client);
    expect(client.getQueryState(retirementKeys.model('base'))?.isInvalidated).toBe(true);
  });
});
