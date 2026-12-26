import { useState } from 'react';
import toast from 'react-hot-toast';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  mergeRetirementSettings,
  retirementPlanSettingsPatchSchema,
  type RetirementCashFlowCreateInput,
  type RetirementPlan,
  type RetirementPlanPersonBody,
  type RetirementPlanSettings,
  type RetirementPlanSettingsPatch,
} from '@nuggets/shared';
import {
  useCreateRetirementCashFlowMutation,
  useCreateRetirementPlanMutation,
  usePutRetirementPlanPersonMutation,
  useUpdateRetirementPlanMutation,
} from '../../hooks/queries/retirement';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';

/** What a scenario's settings change from the base's: only the values that differ, one object deep (a map in one, such as the prices by stock, whole). */
export function settingsPatch(base: RetirementPlanSettings, next: RetirementPlanSettings): RetirementPlanSettingsPatch {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(next) as (keyof RetirementPlanSettings)[]) {
    const a = base[key];
    const b = next[key];
    if (typeof b === 'object' && b !== null) {
      const inner: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(b)) if (JSON.stringify((a as Record<string, unknown>)[k]) !== JSON.stringify(v)) inner[k] = v;
      if (Object.keys(inner).length > 0) patch[key] = inner;
    } else if (a !== b) patch[key] = b;
  }
  return patch as RetirementPlanSettingsPatch;
}

/** The base plan's effective settings, from its stored document. */
export const baseSettingsOf = (stored: Record<string, unknown>): RetirementPlanSettings => {
  const parsed = retirementPlanSettingsPatchSchema.safeParse(stored);
  return mergeRetirementSettings(DEFAULT_RETIREMENT_SETTINGS, parsed.success ? parsed.data : {});
};

/** The settings document a plan stores for these effective settings: the base's whole, a scenario's only what differs from the base. */
export const storedSettings = (next: RetirementPlanSettings, base: RetirementPlan, isScenario: boolean): RetirementPlanSettingsPatch =>
  isScenario ? settingsPatch(baseSettingsOf(base.settings), next) : next;

/**
 * A change to try or to keep: people's fields (each body as the plan-person route takes it: only
 * what changes), cash flows to add, and the plan's settings in full (the effective settings with
 * the change made).
 */
export interface PlanChange {
  people?: readonly { personUuid: string; data: RetirementPlanPersonBody }[];
  flows?: readonly RetirementCashFlowCreateInput[];
  settings?: RetirementPlanSettings;
}

interface PlanChangesArgs {
  plan: RetirementPlan;
  base: RetirementPlan;
  isScenario: boolean;
  /** Shows another plan: a new scenario once it is made. */
  choosePlan: (uuid: string) => void;
}

/**
 * Saving a change the page worked out (a way to hold, claim ages tried on Social Security):
 * `apply` makes it in the plan shown; `tryInScenario` makes a new scenario of the base, a copy of
 * the scenario shown when it is one (so its other changes stay), makes the change there, and shows it.
 */
export function usePlanChanges({ plan, base, isScenario, choosePlan }: PlanChangesArgs) {
  const create = useCreateRetirementPlanMutation();
  const update = useUpdateRetirementPlanMutation();
  const putPerson = usePutRetirementPlanPersonMutation();
  const addFlow = useCreateRetirementCashFlowMutation();
  const [busy, setBusy] = useState(false);

  const make = async (planUuid: string, scenario: boolean, updatedAt: string | undefined, change: PlanChange) => {
    for (const person of change.people ?? []) await putPerson.mutateAsync({ planUuid, personUuid: person.personUuid, data: person.data });
    for (const flow of change.flows ?? []) await addFlow.mutateAsync({ planUuid, data: flow });
    if (change.settings) {
      await update.mutateAsync({ uuid: planUuid, data: { settings: storedSettings(change.settings, base, scenario), ...(updatedAt ? { if_updated_at: updatedAt } : {}) } });
    }
  };

  const apply = async (change: PlanChange, done = 'Saved to this plan'): Promise<boolean> => {
    setBusy(true);
    try {
      await make(plan.uuid, isScenario, plan.updated_at, change);
      toast.success(isScenario ? done.replace('this plan', 'this scenario') : done);
      return true;
    } catch (err) {
      logger.error({ err }, 'Failed to apply a change to a retirement plan');
      toast.error(apiErrorMessage(err, 'Couldn’t save it'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const tryInScenario = async (name: string, change: PlanChange): Promise<boolean> => {
    setBusy(true);
    try {
      const created = await create.mutateAsync({ name: name.slice(0, 100), parent_plan_uuid: base.uuid, ...(isScenario ? { copy_from_plan_uuid: plan.uuid } : {}) });
      await make(created.uuid, true, undefined, change);
      toast.success(`Scenario “${created.name}” made`);
      choosePlan(created.uuid);
      return true;
    } catch (err) {
      logger.error({ err }, 'Failed to try a change in a new retirement scenario');
      toast.error(apiErrorMessage(err, 'Couldn’t make the scenario'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { apply, tryInScenario, busy };
}
