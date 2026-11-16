import { mergeRetirementSettings, type RetirementPlanSettings, type RetirementPlanSettingsPatch } from './retirementSettings.js';

/**
 * A scenario is the base plan with overrides, never a copy, so the base keeps tracking the ledger
 * and every scenario follows it:
 * - settings: the scenario's partial document over the base's;
 * - people, accounts and spending: a scenario row replaces the base's row for the same person,
 *   account or budget item; one for something the base has no row for is added;
 * - cash flows: a scenario flow that overrides a base flow replaces it, or removes it when
 *   `excluded`; one that overrides none is an addition (an excluded addition is nothing).
 *
 * The rows are the caller's, keyed by uuid; each comes back with its `source`.
 */

export type RetirementRowSource = 'base' | 'scenario';
export type WithSource<T> = T & { source: RetirementRowSource };

export interface ScenarioCashFlowRow {
  uuid: string;
  overrides_cash_flow_uuid: string | null;
  excluded: boolean;
}

export interface RetirementPlanRows<P, A, S, F> {
  people: readonly P[];
  accounts: readonly A[];
  spending: readonly S[];
  cash_flows: readonly F[];
}

export interface MergedRetirementPlan<P, A, S, F> {
  settings: RetirementPlanSettings;
  people: WithSource<P>[];
  accounts: WithSource<A>[];
  spending: WithSource<S>[];
  cash_flows: WithSource<F>[];
}

/** Base rows with scenario rows of the same key in their place; the scenario's other rows after them, in order. */
function replaceByKey<T>(base: readonly T[], scenario: readonly T[], key: (row: T) => string): WithSource<T>[] {
  const overrides = new Map(scenario.map((row) => [key(row), row]));
  const merged: WithSource<T>[] = base.map((row) => {
    const override = overrides.get(key(row));
    return override === undefined ? { ...row, source: 'base' } : { ...override, source: 'scenario' };
  });
  const baseKeys = new Set(base.map(key));
  for (const row of scenario) if (!baseKeys.has(key(row))) merged.push({ ...row, source: 'scenario' });
  return merged;
}

export function mergeScenario<
  P extends { person_uuid: string },
  A extends { account_uuid: string },
  S extends { budget_item_uuid: string },
  F extends ScenarioCashFlowRow,
>(
  base: RetirementPlanRows<P, A, S, F> & { settings: RetirementPlanSettings },
  scenario: (RetirementPlanRows<P, A, S, F> & { settings: RetirementPlanSettingsPatch }) | null,
): MergedRetirementPlan<P, A, S, F> {
  const baseFlows = base.cash_flows.filter((flow) => !flow.excluded);
  if (!scenario) {
    return {
      settings: base.settings,
      people: base.people.map((row) => ({ ...row, source: 'base' })),
      accounts: base.accounts.map((row) => ({ ...row, source: 'base' })),
      spending: base.spending.map((row) => ({ ...row, source: 'base' })),
      cash_flows: baseFlows.map((row) => ({ ...row, source: 'base' })),
    };
  }
  const flowOverrides = new Map<string, F>();
  for (const flow of scenario.cash_flows) if (flow.overrides_cash_flow_uuid !== null) flowOverrides.set(flow.overrides_cash_flow_uuid, flow);
  const cashFlows: WithSource<F>[] = [];
  for (const flow of baseFlows) {
    const override = flowOverrides.get(flow.uuid);
    if (override === undefined) cashFlows.push({ ...flow, source: 'base' });
    else if (!override.excluded) cashFlows.push({ ...override, source: 'scenario' });
  }
  for (const flow of scenario.cash_flows) {
    if (flow.overrides_cash_flow_uuid === null && !flow.excluded) cashFlows.push({ ...flow, source: 'scenario' });
  }
  return {
    settings: mergeRetirementSettings(base.settings, scenario.settings),
    people: replaceByKey(base.people, scenario.people, (row) => row.person_uuid),
    accounts: replaceByKey(base.accounts, scenario.accounts, (row) => row.account_uuid),
    spending: replaceByKey(base.spending, scenario.spending, (row) => row.budget_item_uuid),
    cash_flows: cashFlows,
  };
}
