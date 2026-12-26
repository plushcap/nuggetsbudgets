import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { StockGrantInput, StockVestUpdateInput } from '@nuggets/shared';
import {
  createStockGrant,
  deleteStockGrant,
  fillStockPrices,
  getStockGrant,
  getStockGrants,
  getStockVest,
  setStockGrantLastDay,
  updateStockGrant,
  updateStockVest,
} from '../../services/api';
import { investmentKeys, retirementKeys, stockGrantKeys } from './keys';

type QueryOverrides = { meta?: Record<string, unknown>; enabled?: boolean };

/** Every grant with its vests, and what their estimates read. */
export function useStockGrantsQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: stockGrantKeys.list(), queryFn: getStockGrants, ...options });
}

/** One grant with its documents. `undefined` disables it. */
export function useStockGrantQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: stockGrantKeys.detail(uuid ?? ''), queryFn: () => getStockGrant(uuid ?? ''), enabled: !!uuid, ...options });
}

/** One vest, its grant and its documents. `undefined` disables it. */
export function useStockVestQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: stockGrantKeys.vest(uuid ?? ''), queryFn: () => getStockVest(uuid ?? ''), enabled: !!uuid, ...options });
}

/** A write of a grant or a vest: everything stock-grant-shaped, and the retirement plans, whose model reads them. */
function useStockGrantWrite<A, R>(write: (args: A) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: stockGrantKeys.all });
      void queryClient.invalidateQueries({ queryKey: retirementKeys.all });
    },
  });
}

export const useCreateStockGrantMutation = () => useStockGrantWrite((body: StockGrantInput) => createStockGrant(body));
export const useUpdateStockGrantMutation = () => useStockGrantWrite(({ uuid, body }: { uuid: string; body: StockGrantInput }) => updateStockGrant(uuid, body));
export const useStockGrantLastDayMutation = () => useStockGrantWrite(setStockGrantLastDay);
export const useUpdateStockVestMutation = () => useStockGrantWrite(({ uuid, body }: { uuid: string; body: StockVestUpdateInput }) => updateStockVest(uuid, body));

/** Deletes a grant. Its own page is still on screen until it moves to the list: its detail is marked stale, not refetched into a 404. */
export function useDeleteStockGrantMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deleteStockGrant,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: stockGrantKeys.all, refetchType: 'none' });
      void queryClient.invalidateQueries({ queryKey: stockGrantKeys.list() });
      void queryClient.invalidateQueries({ queryKey: retirementKeys.all });
    },
  });
}

/** Fetches the past year's closes: the securities' prices change with them. */
export function useFillStockPricesMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fillStockPrices,
    onSuccess: ({ closes }) => {
      if (closes === 0) return;
      void queryClient.invalidateQueries({ queryKey: stockGrantKeys.all });
      void queryClient.invalidateQueries({ queryKey: retirementKeys.all });
      void queryClient.invalidateQueries({ queryKey: investmentKeys.all });
    },
  });
}
