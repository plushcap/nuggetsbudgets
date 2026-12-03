import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  BasisConversionBody,
  BasisEntryUpdateBody,
  BasisOpeningBody,
  BasisRuleCreateBody,
  BasisRuleUpdateBody,
  BasisTransactionEntriesBody,
} from '@nuggets/shared';
import {
  createBasisRule,
  deleteBasisEntry,
  getRetirementBasis,
  getTransactionBasis,
  putBasisOpening,
  putTransactionBasis,
  recordBasisConversion,
  updateBasisEntry,
  updateBasisRule,
} from '../../services/api';
import { retirementBasisKeys, retirementKeys, transactionKeys } from './keys';

/**
 * A retirement account's tax basis. Every write invalidates the basis, the plans' models (the
 * Roth layers are in them) and the transaction lists (Tasks' deposits to tag), and toasts its
 * failure with its `errorMessage`.
 */
export function useRetirementBasisQuery(accountUuid: string | undefined, enabled = true) {
  return useQuery({
    queryKey: retirementBasisKeys.account(accountUuid ?? ''),
    queryFn: () => getRetirementBasis(accountUuid ?? ''),
    enabled: enabled && !!accountUuid,
  });
}

export function useTransactionBasisQuery(transactionUuid: string | undefined, enabled = true) {
  return useQuery({
    queryKey: retirementBasisKeys.transaction(transactionUuid ?? ''),
    queryFn: () => getTransactionBasis(transactionUuid ?? ''),
    enabled: enabled && !!transactionUuid,
  });
}

function useBasisWrite<A, R>(write: (args: A) => Promise<R>, errorMessage: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: write,
    meta: { errorMessage },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: retirementBasisKeys.all });
      void queryClient.invalidateQueries({ queryKey: retirementKeys.models() });
      void queryClient.invalidateQueries({ queryKey: transactionKeys.all });
    },
  });
}

export const useUpdateBasisEntry = () => useBasisWrite(({ uuid, body }: { uuid: string; body: BasisEntryUpdateBody }) => updateBasisEntry(uuid, body), 'Could not confirm it');
export const useDeleteBasisEntry = () => useBasisWrite((uuid: string) => deleteBasisEntry(uuid), 'Could not remove it');
export const useRecordBasisConversion = () =>
  useBasisWrite(({ accountUuid, body }: { accountUuid: string; body: BasisConversionBody }) => recordBasisConversion(accountUuid, body), 'Could not record the conversion');
export const usePutBasisOpening = () =>
  useBasisWrite(({ accountUuid, body }: { accountUuid: string; body: BasisOpeningBody }) => putBasisOpening(accountUuid, body), 'Could not save the opening basis');
export const useCreateBasisRule = () =>
  useBasisWrite(({ accountUuid, body }: { accountUuid: string; body: BasisRuleCreateBody }) => createBasisRule(accountUuid, body), 'Could not save the rule');
export const useUpdateBasisRule = () => useBasisWrite(({ uuid, body }: { uuid: string; body: BasisRuleUpdateBody }) => updateBasisRule(uuid, body), 'Could not save the rule');
export const usePutTransactionBasis = () =>
  useBasisWrite(({ transactionUuid, body }: { transactionUuid: string; body: BasisTransactionEntriesBody }) => putTransactionBasis(transactionUuid, body), 'Could not save the tax source');
