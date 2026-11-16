import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  HouseholdPersonCreateInput,
  HouseholdPersonUpdateInput,
  RetirementAccountSettingsBody,
  RetirementCashFlowCreateInput,
  RetirementCashFlowUpdateInput,
  RetirementPlanCreateInput,
  RetirementPlanPersonBody,
  RetirementPlanUpdateInput,
  RetirementSpendingItemBody,
  TaxSplit,
  TaxTreatment,
} from '@nuggets/shared';
import {
  createHouseholdPerson,
  createRetirementCashFlow,
  createRetirementPlan,
  deleteHouseholdPerson,
  deleteRetirementAccountSettings,
  deleteRetirementCashFlow,
  deleteRetirementPlan,
  deleteRetirementPlanPerson,
  deleteRetirementSpendingItem,
  getAccount,
  getHouseholdPeople,
  getRetirementCashFlows,
  getRetirementModel,
  getRetirementPlans,
  putRetirementAccountSettings,
  putRetirementPlanPerson,
  putRetirementSpendingItem,
  updateAccountWithImage,
  updateHouseholdPerson,
  updateRetirementCashFlow,
  updateRetirementPlan,
} from '../../services/api';
import { accountFormData, accountFormValues } from '../../utils/accountFormData';
import { accountKeys, netWorthKeys, retirementKeys } from './keys';

/**
 * Retirement planning's queries and writes. Every write invalidates `retirementKeys.all`: the
 * page's projection runs in the browser over the plan's model, so the next model is the edit's.
 */

export function useHouseholdPeopleQuery() {
  return useQuery({ queryKey: retirementKeys.people(), queryFn: getHouseholdPeople });
}

export function useRetirementPlansQuery() {
  return useQuery({ queryKey: retirementKeys.plans(), queryFn: getRetirementPlans });
}

export function useRetirementModelQuery(planUuid: string | undefined) {
  return useQuery({
    queryKey: retirementKeys.model(planUuid ?? ''),
    queryFn: () => getRetirementModel(planUuid as string),
    enabled: !!planUuid,
    // Keep the last projection on screen while an edit's model loads, so the figures don't blank.
    placeholderData: (previous) => previous,
  });
}

export function useRetirementCashFlowsQuery(planUuid: string | undefined) {
  return useQuery({
    queryKey: retirementKeys.cashFlows(planUuid ?? ''),
    queryFn: () => getRetirementCashFlows(planUuid as string),
    enabled: !!planUuid,
  });
}

function useInvalidateRetirement() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: retirementKeys.all });
}

export function useCreateHouseholdPersonMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({ mutationFn: (data: HouseholdPersonCreateInput) => createHouseholdPerson(data), onSuccess: invalidate });
}

export function useUpdateHouseholdPersonMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ uuid, data }: { uuid: string; data: HouseholdPersonUpdateInput }) => updateHouseholdPerson(uuid, data),
    onSuccess: invalidate,
  });
}

export function useDeleteHouseholdPersonMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (uuid: string) => deleteHouseholdPerson(uuid),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: retirementKeys.all });
      // An account's owner is cleared with them.
      void qc.invalidateQueries({ queryKey: accountKeys.all });
    },
  });
}

export function useCreateRetirementPlanMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({ mutationFn: (data: RetirementPlanCreateInput) => createRetirementPlan(data), onSuccess: invalidate });
}

export function useUpdateRetirementPlanMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ uuid, data }: { uuid: string; data: RetirementPlanUpdateInput }) => updateRetirementPlan(uuid, data),
    onSuccess: invalidate,
  });
}

export function useDeleteRetirementPlanMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({ mutationFn: (uuid: string) => deleteRetirementPlan(uuid), onSuccess: invalidate });
}

export function usePutRetirementPlanPersonMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, personUuid, data }: { planUuid: string; personUuid: string; data: RetirementPlanPersonBody }) =>
      putRetirementPlanPerson(planUuid, personUuid, data),
    onSuccess: invalidate,
  });
}

export function useDeleteRetirementPlanPersonMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, personUuid }: { planUuid: string; personUuid: string }) => deleteRetirementPlanPerson(planUuid, personUuid),
    onSuccess: invalidate,
  });
}

export function usePutRetirementAccountSettingsMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, accountUuid, data }: { planUuid: string; accountUuid: string; data: RetirementAccountSettingsBody }) =>
      putRetirementAccountSettings(planUuid, accountUuid, data),
    onSuccess: invalidate,
  });
}

export function useDeleteRetirementAccountSettingsMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, accountUuid }: { planUuid: string; accountUuid: string }) => deleteRetirementAccountSettings(planUuid, accountUuid),
    onSuccess: invalidate,
  });
}

export function usePutRetirementSpendingItemMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, budgetItemUuid, data }: { planUuid: string; budgetItemUuid: string; data: RetirementSpendingItemBody }) =>
      putRetirementSpendingItem(planUuid, budgetItemUuid, data),
    onSuccess: invalidate,
  });
}

export function useDeleteRetirementSpendingItemMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, budgetItemUuid }: { planUuid: string; budgetItemUuid: string }) => deleteRetirementSpendingItem(planUuid, budgetItemUuid),
    onSuccess: invalidate,
  });
}

export function useCreateRetirementCashFlowMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, data }: { planUuid: string; data: RetirementCashFlowCreateInput }) => createRetirementCashFlow(planUuid, data),
    onSuccess: invalidate,
  });
}

export function useUpdateRetirementCashFlowMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, flowUuid, data }: { planUuid: string; flowUuid: string; data: RetirementCashFlowUpdateInput }) =>
      updateRetirementCashFlow(planUuid, flowUuid, data),
    onSuccess: invalidate,
  });
}

export function useDeleteRetirementCashFlowMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, flowUuid }: { planUuid: string; flowUuid: string }) => deleteRetirementCashFlow(planUuid, flowUuid),
    onSuccess: invalidate,
  });
}

/** An account's facts a retirement plan reads, each changed only when given (null clears it). */
export interface AccountRetirementFacts {
  tax_treatment?: TaxTreatment | null;
  owner_person_id?: number | null;
  /** A mixed account's split, in percent: required with 'mixed', null with any other treatment. */
  tax_split?: TaxSplit | null;
  tax_split_as_of?: string | null;
}

/**
 * An account's retirement facts (tax treatment, owner, a mixed account's split), written through the account
 * update route. The route takes the whole form, so the account is read first and its own form
 * sent with the facts added (utils/accountFormData.ts): nothing else on it changes. Invalidates
 * the accounts and every retirement model.
 */
export function useUpdateAccountRetirementFactsMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ uuid, facts }: { uuid: string; facts: AccountRetirementFacts }) => {
      const account = await getAccount(uuid);
      const body = accountFormData(accountFormValues(account), null);
      for (const [key, value] of Object.entries(facts)) {
        if (value !== undefined) body.append(key, value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));
      }
      return updateAccountWithImage(uuid, body);
    },
    onSuccess: (_data, { uuid }) => {
      void qc.invalidateQueries({ queryKey: accountKeys.lists() });
      void qc.invalidateQueries({ queryKey: accountKeys.detail(uuid) });
      void qc.invalidateQueries({ queryKey: netWorthKeys.all });
      void qc.invalidateQueries({ queryKey: retirementKeys.all });
    },
  });
}
