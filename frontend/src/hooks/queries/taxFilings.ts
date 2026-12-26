import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TaxFilingCreateInput, TaxFilingDetail, TaxFilingUpdateInput, TaxFormInput, TaxJurisdiction, TaxPaymentInput, TaxReturnInput } from '@nuggets/shared';
import {
  addTaxPayment,
  createTaxFiling,
  deleteTaxFiling,
  deleteTaxForm,
  deleteTaxPayment,
  deleteTaxReturn,
  getTaxFiling,
  getTaxFilings,
  getTaxPaymentCandidates,
  setTaxForm,
  setTaxReturn,
  updateTaxFiling,
  updateTaxPayment,
} from '../../services/api';
import { taxFilingKeys } from './keys';

type QueryOverrides = { meta?: Record<string, unknown>; enabled?: boolean };

/**
 * An estimate reads paychecks, W-2s, vests, prices, dividends, sales and loans, so any page's write
 * may change it: it is asked for again each time a page that shows it opens, rather than named in
 * every one of those writes.
 */
const READS_EVERYTHING = { refetchOnMount: 'always' } as const;

/** The years begun, and the two with an estimate. */
export function useTaxFilingsQuery(options?: QueryOverrides) {
  return useQuery({ queryKey: taxFilingKeys.list(), queryFn: getTaxFilings, ...READS_EVERYTHING, ...options });
}

/** One year, with everything on it. `undefined` disables it. */
export function useTaxFilingQuery(uuid: string | undefined, options?: QueryOverrides) {
  return useQuery({ queryKey: taxFilingKeys.detail(uuid ?? ''), queryFn: () => getTaxFiling(uuid ?? ''), enabled: !!uuid, ...READS_EVERYTHING, ...options });
}

/** The transactions a payment may be, while the payment's dialog is open. */
export function useTaxPaymentCandidatesQuery(uuid: string, options?: QueryOverrides) {
  return useQuery({ queryKey: taxFilingKeys.candidates(uuid), queryFn: () => getTaxPaymentCandidates(uuid), ...READS_EVERYTHING, ...options });
}

/** A write that answers the year: its page shows the answer at once, and the others (next year's starts from this one's) are asked for again. */
function useTaxFilingWrite<A>(write: (args: A) => Promise<TaxFilingDetail>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: (answer) => {
      const shown = taxFilingKeys.detail(answer.filing.uuid);
      queryClient.setQueryData(shown, answer);
      void queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] === taxFilingKeys.all[0] && queryKey[2] !== answer.filing.uuid });
      void queryClient.invalidateQueries({ queryKey: taxFilingKeys.candidates(answer.filing.uuid) });
    },
  });
}

export const useCreateTaxFilingMutation = () => useTaxFilingWrite((body: TaxFilingCreateInput) => createTaxFiling(body));
export const useUpdateTaxFilingMutation = () => useTaxFilingWrite(({ uuid, body }: { uuid: string; body: TaxFilingUpdateInput }) => updateTaxFiling(uuid, body));
export const useSetTaxReturnMutation = () =>
  useTaxFilingWrite(({ uuid, jurisdiction, body }: { uuid: string; jurisdiction: TaxJurisdiction; body: TaxReturnInput }) => setTaxReturn(uuid, jurisdiction, body));
export const useDeleteTaxReturnMutation = () => useTaxFilingWrite(({ uuid, jurisdiction }: { uuid: string; jurisdiction: TaxJurisdiction }) => deleteTaxReturn(uuid, jurisdiction));
/** Adds a payment, or changes the one named. */
export const useSaveTaxPaymentMutation = () =>
  useTaxFilingWrite(({ uuid, paymentUuid, body }: { uuid: string; paymentUuid: string | null; body: TaxPaymentInput }) =>
    paymentUuid === null ? addTaxPayment(uuid, body) : updateTaxPayment(uuid, paymentUuid, body));
export const useDeleteTaxPaymentMutation = () => useTaxFilingWrite(({ uuid, paymentUuid }: { uuid: string; paymentUuid: string }) => deleteTaxPayment(uuid, paymentUuid));
export const useSetTaxFormMutation = () => useTaxFilingWrite(({ uuid, body }: { uuid: string; body: TaxFormInput }) => setTaxForm(uuid, body));
export const useDeleteTaxFormMutation = () => useTaxFilingWrite(({ uuid, formUuid }: { uuid: string; formUuid: string }) => deleteTaxForm(uuid, formUuid));

/** Deletes a year. Its own page is still on screen until it moves to the list: its detail is marked stale, not refetched into a 404. */
export function useDeleteTaxFilingMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deleteTaxFiling,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: taxFilingKeys.all, refetchType: 'none' });
      void queryClient.invalidateQueries({ queryKey: taxFilingKeys.list() });
    },
  });
}
