import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AssetMix,
  HouseholdPersonCreateInput,
  HouseholdPersonUpdateInput,
  RetirementAccountSettingsBody,
  RetirementAccountsBulkBody,
  RetirementCashFlowsBulkBody,
  ScenarioRowKind,
  RetirementCashFlowCreateInput,
  RetirementCashFlowUpdateInput,
  RetirementPlanCreateInput,
  RetirementPlanPersonBody,
  RetirementPlanUpdateInput,
  RetirementSpendingBulkBody,
  RetirementSpendingItemBody,
  TaxSplit,
  TaxTreatment,
} from '@nuggets/shared';
import {
  bulkRetirementCashFlows,
  putRetirementAccountsSettings,
  resetRetirementRowFields,
  createHouseholdPerson,
  createRetirementCashFlow,
  createRetirementPlan,
  deleteHouseholdPerson,
  deleteSocialSecurityStatement,
  getSocialSecurityStatement,
  uploadSocialSecurityStatement,
  deleteRetirementAccountSettings,
  deleteRetirementCashFlow,
  deleteRetirementPlan,
  deleteRetirementScenario,
  deleteRetirementPlanPerson,
  deleteRetirementSpendingItem,
  getHouseholdPeople,
  getRetirementCashFlows,
  getRetirementModel,
  getRetirementPlans,
  putAccountRetirementFacts,
  putRetirementAccountSettings,
  putRetirementPlanPerson,
  putRetirementSpendingItem,
  putRetirementSpendingItems,
  resetRetirementSpendingItems,
  updateHouseholdPerson,
  updateRetirementCashFlow,
  updateRetirementPlan,
} from '../../services/api';
import { accountKeys, investmentKeys, netWorthKeys, retirementKeys } from './keys';
import { invalidatePayYears } from './payYears';
import { errorCode } from '../../utils/errors';

/**
 * Retirement planning's queries and writes. Every write invalidates `retirementKeys.all`: the
 * page's projection runs in the browser over the plan's model, so the next model is the edit's.
 */

/** The household's people. `options.enabled: false` holds the request until it is wanted. */
export function useHouseholdPeopleQuery(options?: { enabled?: boolean }) {
  return useQuery({ queryKey: retirementKeys.people(), queryFn: getHouseholdPeople, ...options });
}

/**
 * A person's whole name, as the household has it (the plan's model calls them by first name:
 * withFirstNames), for the head of their card; `fallback` until the household's people load.
 */
export function useHouseholdName(): (uuid: string, fallback: string) => string {
  const { data } = useHouseholdPeopleQuery();
  return useCallback((uuid: string, fallback: string) => data?.people.find((p) => p.uuid === uuid)?.name ?? fallback, [data]);
}

export function useRetirementPlansQuery() {
  return useQuery({ queryKey: retirementKeys.plans(), queryFn: getRetirementPlans });
}

/**
 * The model with each person called by their first name ("Morgan" for "Morgan Example"), as the plan’s
 * pages say them in a band, a sentence or a chart ("Morgan 62 · Sasha 60"); the whole name when two
 * people share a first name. The household's own names (useHouseholdPeopleQuery) head a person's card.
 */
export function withFirstNames<T extends { model: { people: readonly { name: string }[] } }>(answer: T): T {
  const first = (name: string) => name.trim().split(/\s+/)[0] || name;
  const counts = new Map<string, number>();
  for (const p of answer.model.people) counts.set(first(p.name), (counts.get(first(p.name)) ?? 0) + 1);
  if (answer.model.people.every((p) => first(p.name) === p.name)) return answer;
  return {
    ...answer,
    model: { ...answer.model, people: answer.model.people.map((p) => ((counts.get(first(p.name)) ?? 0) > 1 ? p : { ...p, name: first(p.name) })) },
  };
}

export function useRetirementModelQuery(planUuid: string | undefined) {
  return useQuery({
    queryKey: retirementKeys.model(planUuid ?? ''),
    queryFn: () => getRetirementModel(planUuid as string),
    select: withFirstNames,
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

/**
 * For a write the pay years read too: a household person's name (each pay year names its
 * person) and their Social Security statement (a year's check against its Medicare earnings).
 */
function useInvalidateRetirementAndPayYears() {
  const qc = useQueryClient();
  return () => {
    invalidatePayYears(qc);
    return qc.invalidateQueries({ queryKey: retirementKeys.all });
  };
}

export function useCreateHouseholdPersonMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({ mutationFn: (data: HouseholdPersonCreateInput) => createHouseholdPerson(data), onSuccess: invalidate });
}

export function useUpdateHouseholdPersonMutation() {
  const invalidate = useInvalidateRetirementAndPayYears();
  return useMutation({
    mutationFn: ({ uuid, data }: { uuid: string; data: HouseholdPersonUpdateInput }) => updateHouseholdPerson(uuid, data),
    onSuccess: invalidate,
  });
}

/** A household adult's SSA Statement (`statement: null` when they have none). */
export function useSocialSecurityStatementQuery(personUuid: string, enabled = true) {
  return useQuery({ queryKey: retirementKeys.statement(personUuid), queryFn: () => getSocialSecurityStatement(personUuid), enabled });
}

/** Upload (or replace) a statement: every model reads it, so retirementKeys.all; and the pay years check against it. */
export function useUploadSocialSecurityStatementMutation() {
  const invalidate = useInvalidateRetirementAndPayYears();
  return useMutation({
    mutationFn: ({ personUuid, file }: { personUuid: string; file: File }) => uploadSocialSecurityStatement(personUuid, file),
    meta: { errorMessage: 'Couldn’t read the statement' },
    onSuccess: invalidate,
  });
}

export function useDeleteSocialSecurityStatementMutation() {
  const invalidate = useInvalidateRetirementAndPayYears();
  return useMutation({
    mutationFn: (personUuid: string) => deleteSocialSecurityStatement(personUuid),
    meta: { errorMessage: 'Couldn’t remove it' },
    onSuccess: invalidate,
  });
}

export function useDeleteHouseholdPersonMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (uuid: string) => deleteHouseholdPerson(uuid),
    meta: { errorMessage: 'Couldn’t delete the person' },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: retirementKeys.all });
      // An account's owner is cleared with them.
      void qc.invalidateQueries({ queryKey: accountKeys.all });
    },
  });
}

/** The base plan, a scenario of it, or (with `copy_from_plan_uuid`) a duplicate of a scenario. */
export function useCreateRetirementPlanMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({ mutationFn: (data: RetirementPlanCreateInput) => createRetirementPlan(data), onSuccess: invalidate });
}

/**
 * A plan's name, notes or settings. A save sent with `if_updated_at` that someone else's save has
 * overtaken is refused (STALE_WRITE): the plan is read again, so the form shows theirs.
 */
export function useUpdateRetirementPlanMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ uuid, data }: { uuid: string; data: RetirementPlanUpdateInput }) => updateRetirementPlan(uuid, data),
    onSuccess: invalidate,
    onError: (err) => {
      if (errorCode(err) === 'STALE_WRITE') void invalidate();
    },
  });
}

/** Delete the base plan with its scenarios: a ledger admin's. */
export function useDeleteRetirementPlanMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({ mutationFn: (uuid: string) => deleteRetirementPlan(uuid), onSuccess: invalidate });
}

/**
 * Delete a scenario: any member's. Its own queries (its model and cash flows) are cancelled and
 * dropped first, so the page doesn't fetch the scenario once more (a 404); the rest are invalidated.
 */
export function useDeleteRetirementScenarioMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (uuid: string) => deleteRetirementScenario(uuid),
    onSuccess: async (_answer, uuid) => {
      for (const queryKey of [retirementKeys.model(uuid), retirementKeys.cashFlows(uuid)]) {
        await qc.cancelQueries({ queryKey });
        qc.removeQueries({ queryKey });
      }
      await qc.invalidateQueries({ queryKey: retirementKeys.all });
    },
  });
}

export function usePutRetirementPlanPersonMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, personUuid, data }: { planUuid: string; personUuid: string; data: RetirementPlanPersonBody }) =>
      putRetirementPlanPerson(planUuid, personUuid, data),
    onSuccess: invalidate,
  });
}

/**
 * Some fields of a scenario's row back to the base plan's ("use base" for those only): `rowUuid` is
 * the person's, account's or budget item's uuid, or the scenario's cash flow row's.
 */
export function useResetRetirementRowFieldsMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, kind, rowUuid, fields }: { planUuid: string; kind: ScenarioRowKind; rowUuid: string; fields: readonly string[] }) =>
      resetRetirementRowFields(planUuid, kind, rowUuid, fields),
    onSuccess: invalidate,
  });
}

/** The same settings for several accounts of a plan, all or none. */
export function useBulkRetirementAccountsMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, data }: { planUuid: string; data: RetirementAccountsBulkBody }) => putRetirementAccountsSettings(planUuid, data),
    onSuccess: invalidate,
  });
}

/** Several cash flows at once, all or none: taken out of the plan, or their start or end set. */
export function useBulkRetirementCashFlowsMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, data }: { planUuid: string; data: RetirementCashFlowsBulkBody }) => bulkRetirementCashFlows(planUuid, data),
    onSuccess: invalidate,
  });
}

export function useDeleteRetirementPlanPersonMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, personUuid }: { planUuid: string; personUuid: string }) => deleteRetirementPlanPerson(planUuid, personUuid),
    meta: { errorMessage: 'Couldn’t change it' },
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

export function usePutRetirementSpendingItemsMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, data }: { planUuid: string; data: RetirementSpendingBulkBody }) => putRetirementSpendingItems(planUuid, data),
    onSuccess: invalidate,
  });
}

export function useResetRetirementSpendingItemsMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, budgetItemUuids }: { planUuid: string; budgetItemUuids: string[] }) => resetRetirementSpendingItems(planUuid, budgetItemUuids),
    meta: { errorMessage: 'Couldn’t reset them' },
    onSuccess: invalidate,
  });
}

export function useDeleteRetirementSpendingItemMutation() {
  const invalidate = useInvalidateRetirement();
  return useMutation({
    mutationFn: ({ planUuid, budgetItemUuid }: { planUuid: string; budgetItemUuid: string }) => deleteRetirementSpendingItem(planUuid, budgetItemUuid),
    meta: { errorMessage: 'Couldn’t change it' },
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
  /** The account's mix in percent (all three, summing to 100), read off a statement; null clears it. */
  asset_mix?: AssetMix | null;
  asset_mix_as_of?: string | null;
  /** The plan reads the holdings' look-through rather than the mix. */
  use_look_through?: boolean;
}

/**
 * An account's retirement facts (tax treatment, owner, a mixed account's split, its asset mix and
 * the look-through choice), through the
 * narrow route (PUT /api/accounts/:uuid/retirement): only these change. Invalidates the accounts
 * and every retirement model.
 */
export function useUpdateAccountRetirementFactsMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ uuid, facts }: { uuid: string; facts: AccountRetirementFacts }) => putAccountRetirementFacts(uuid, facts),
    onSuccess: (_data, { uuid }) => {
      void qc.invalidateQueries({ queryKey: accountKeys.lists() });
      void qc.invalidateQueries({ queryKey: accountKeys.detail(uuid) });
      void qc.invalidateQueries({ queryKey: netWorthKeys.all });
      void qc.invalidateQueries({ queryKey: retirementKeys.all });
      // The account's allocation reads its typed mix and look-through choice.
      void qc.invalidateQueries({ queryKey: investmentKeys.all });
    },
  });
}
