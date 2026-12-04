import { mergeRetirementSettings, type RetirementPlanSettings, type RetirementPlanSettingsPatch } from './retirementSettings.js';

/**
 * A scenario is the base plan with overrides, never a copy, so the base keeps tracking the ledger
 * and every scenario follows it:
 * - settings: the scenario's partial document over the base's;
 * - people, accounts and spending: a scenario row overrides only the fields it lists in
 *   `overridden_fields`; every other field is the base's row's, or the defaults' when the base has
 *   no row for that person, account or budget item;
 * - cash flows: a scenario flow that overrides a base flow lays its `overridden_fields` over that
 *   flow, or removes it when `excluded`; one that overrides none is an addition, whole (an excluded
 *   addition is nothing).
 *
 * A scenario row's other columns hold the values it was last written with, so the row passes the
 * database's checks; they are never read. Fields that only mean something together are overridden
 * together ({@link SCENARIO_FIELD_GROUPS}): a fate with its percent and milestone, a basis with its
 * amount, a start or an end with its person, age and date.
 *
 * The rows are the caller's, keyed by uuid; each comes back with its `source`.
 */

export type RetirementRowSource = 'base' | 'scenario';
export type WithSource<T> = T & { source: RetirementRowSource };

/** The kinds of a plan's rows a scenario can override. */
export type ScenarioRowKind = 'people' | 'accounts' | 'spending' | 'cash_flows';

/** Each kind's fields a scenario can override, in groups that are overridden together. */
export const SCENARIO_FIELD_GROUPS = {
  people: [
    ['retirement_age_months'],
    ['annual_salary'],
    ['salary_growth_percent'],
    ['ss_benefit_at_fra'],
    ['ss_claim_age_months'],
    ['planning_age_years'],
    ['death_age_years'],
    ['ss_benefit_in_payment'],
    ['healthcare_included'],
    ['healthcare_pre65_monthly'],
    ['healthcare_medicare_monthly'],
    ['salary_as_of'],
    ['ss_benefit_as_of'],
    ['ss_survivor_claim_age_months'],
    ['healthcare_cover_until_age'],
    // Whether the plan models them: a person taken out keeps their figures, for putting back.
    ['in_plan'],
  ],
  accounts: [
    ['included'],
    // An amount or a percent of salary: one choice, overridden together.
    ['annual_contribution', 'contribution_percent'],
    ['annual_employer_contribution'],
    ['annual_after_tax_contribution'],
    ['after_tax_to_roth'],
    ['contribution_split'],
    ['employer_contribution_treatment'],
    ['expected_return_percent'],
    ['employer_match_percent', 'employer_match_limit_percent'],
    ['contributions_as_of'],
  ],
  spending: [
    ['fate', 'change_percent', 'milestone_kind', 'milestone_person_id', 'milestone_age_years', 'milestone_date', 'milestone_account_id'],
    ['amount_basis', 'custom_monthly_amount'],
    ['inflation_class'],
    ['follows_curve'],
    ['include_one_offs'],
  ],
  cash_flows: [
    ['name'],
    ['direction', 'kind'],
    ['amount'],
    ['frequency', 'every_n_years'],
    ['start_kind', 'start_person_id', 'start_age_years', 'start_date'],
    ['end_kind', 'end_person_id', 'end_age_years', 'end_date'],
    ['inflation_class'],
    ['cola_percent'],
    ['essential'],
    ['owner_person_id'],
    ['taxable'],
    ['survivor_percent'],
  ],
} as const satisfies Record<ScenarioRowKind, readonly (readonly string[])[]>;

/**
 * The groups of a kind whose fields can name a household person, each with the values a scenario
 * row stores for it when it doesn't override it: no person, and the plainest values that pass the
 * table's checks. A scenario row's fields it doesn't override are never read (the base's are), so
 * a stored person there would only be a reference nothing uses, which kept the person from being
 * deleted ("in use") with no page showing where.
 */
export const SCENARIO_NEUTRAL_GROUPS = {
  spending: [
    {
      lead: 'fate',
      values: { fate: 'continues', change_percent: null, milestone_kind: null, milestone_person_id: null, milestone_age_years: null, milestone_date: null, milestone_account_id: null },
    },
  ],
  cash_flows: [
    { lead: 'start_kind', values: { start_kind: 'now', start_person_id: null, start_age_years: null, start_date: null } },
    { lead: 'end_kind', values: { end_kind: 'never', end_person_id: null, end_age_years: null, end_date: null } },
    { lead: 'owner_person_id', values: { owner_person_id: null } },
  ],
} as const;

/**
 * A scenario row's columns with each person-naming group it doesn't override set to its neutral
 * values ({@link SCENARIO_NEUTRAL_GROUPS}): what a scenario's row stores. For a scenario's
 * spending row, or its change of a base cash flow (an addition is whole: every field its own).
 */
export function neutralizeScenarioRow<T extends object>(kind: 'spending' | 'cash_flows', row: T, overridden: readonly string[]): T {
  const set = new Set(overridden);
  let out = row;
  for (const group of SCENARIO_NEUTRAL_GROUPS[kind]) {
    if (!set.has(group.lead)) out = { ...out, ...group.values };
  }
  return out;
}

/** Every field of a kind a scenario can override. */
export function scenarioFields(kind: ScenarioRowKind): readonly string[] {
  return SCENARIO_FIELD_GROUPS[kind].flat();
}

/**
 * The fields a scenario row overrides after a write that sent `sent` (a body's keys): those it
 * overrode already, and each sent field with the rest of its group, in the kind's order. Keys that
 * aren't the kind's fields (an `excluded`, say) are no override.
 */
export function overriddenFieldsAfter(kind: ScenarioRowKind, existing: readonly string[], sent: readonly string[]): string[] {
  const out = new Set(existing);
  const sentSet = new Set(sent);
  for (const group of SCENARIO_FIELD_GROUPS[kind] as readonly (readonly string[])[]) {
    if (group.some((field) => sentSet.has(field))) for (const field of group) out.add(field);
  }
  const order = scenarioFields(kind);
  return order.filter((field) => out.has(field));
}

/**
 * Each kind's as-of dates, with the figures they date: a write of a figure stamps its date (the
 * out-of-date warnings read it), so a date overridden with its figures belongs with them, and goes
 * back to the base's when none of them stays overridden ({@link overriddenFieldsWithout}).
 */
export const SCENARIO_AS_OF_FOLLOWS = {
  people: {
    salary_as_of: ['annual_salary'],
    ss_benefit_as_of: ['ss_benefit_at_fra', 'ss_benefit_in_payment'],
  },
  accounts: {
    contributions_as_of: [
      'annual_contribution',
      'contribution_percent',
      'annual_employer_contribution',
      'annual_after_tax_contribution',
      'employer_match_percent',
      'employer_match_limit_percent',
    ],
  },
} as const satisfies Partial<Record<ScenarioRowKind, Record<string, readonly string[]>>>;

/**
 * The fields a scenario row overrides after "use the base's" for `reset` (field names): those it
 * overrode less each reset field's whole group, in the kind's order, and less an as-of date whose
 * figures the reset takes back when none of them stays overridden ({@link SCENARIO_AS_OF_FOLLOWS}:
 * resetting the salary takes its date back too). A name that isn't one of the kind's fields
 * resets nothing (the caller refuses it first: {@link unknownScenarioFields}).
 */
export function overriddenFieldsWithout(kind: ScenarioRowKind, existing: readonly string[], reset: readonly string[]): string[] {
  const resetSet = new Set(reset);
  const dropped = new Set<string>();
  for (const group of SCENARIO_FIELD_GROUPS[kind] as readonly (readonly string[])[]) {
    if (group.some((field) => resetSet.has(field))) for (const field of group) dropped.add(field);
  }
  const kept = (field: string) => existing.includes(field) && !dropped.has(field);
  const follows: Partial<Record<ScenarioRowKind, Record<string, readonly string[]>>> = SCENARIO_AS_OF_FOLLOWS;
  for (const [asOf, figures] of Object.entries(follows[kind] ?? {})) {
    const takenBack = figures.some((field) => existing.includes(field) && dropped.has(field));
    if (takenBack && !figures.some(kept)) dropped.add(asOf);
  }
  return scenarioFields(kind).filter(kept);
}

/** The names in `fields` that aren't fields of the kind a scenario can override. */
export function unknownScenarioFields(kind: ScenarioRowKind, fields: readonly string[]): string[] {
  const known = new Set(scenarioFields(kind));
  return fields.filter((field) => !known.has(field));
}

/**
 * Whether a write that sent `sent` (a body's keys) touches a problem of the row: sends a field of
 * the group of the problem's field, or of a field it rests on (`involves`). A scenario's write that
 * doesn't is no cause of it: the base moved under the row, and the write is taken.
 */
export function problemTouches(kind: ScenarioRowKind, problem: { field: string; involves?: readonly string[] | undefined }, sent: readonly string[]): boolean {
  const sentSet = new Set(sent);
  const groups = SCENARIO_FIELD_GROUPS[kind] as readonly (readonly string[])[];
  return [problem.field, ...(problem.involves ?? [])].some((field) => (groups.find((group) => group.includes(field)) ?? [field]).some((f) => sentSet.has(f)));
}

/**
 * The first field of each group a row overrides: what a page names when it lists what a scenario
 * changed ("fate" for the fate and its milestone).
 */
export function overriddenGroupLeads(kind: ScenarioRowKind, overridden: readonly string[]): string[] {
  const set = new Set(overridden);
  return (SCENARIO_FIELD_GROUPS[kind] as readonly (readonly string[])[]).filter((group) => group.some((field) => set.has(field))).map((group) => group[0] ?? '');
}

/** A scenario row: what it overrides. A row without the list (a caller's plain object) overrides everything. */
export interface ScenarioOverrides {
  overridden_fields?: readonly string[] | null | undefined;
}

export interface ScenarioCashFlowRow extends ScenarioOverrides {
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

/** What a row of each kind is when the base has none: the defaults, given the scenario's row (for its key). Absent: the scenario's row stands whole. */
export interface ScenarioDefaults<P, A, S> {
  people?: (row: P) => Partial<P>;
  accounts?: (row: A) => Partial<A>;
  spending?: (row: S) => Partial<S>;
}

/**
 * A scenario's row over its basis (the base's row, or the defaults): the scenario's row (its
 * identity: id, uuid, plan), each of the kind's fields it doesn't override taken from the basis.
 */
export function layScenarioRow<T extends ScenarioOverrides>(kind: ScenarioRowKind, basis: Partial<T> | undefined, scenario: T): T {
  if (basis === undefined || scenario.overridden_fields === undefined || scenario.overridden_fields === null) return { ...scenario };
  const overridden = new Set(scenario.overridden_fields);
  const out = { ...scenario } as Record<string, unknown>;
  const from = basis as Record<string, unknown>;
  for (const field of scenarioFields(kind)) {
    if (!overridden.has(field) && field in from) out[field] = from[field];
  }
  return out as T;
}

/** Base rows with the scenario's of the same key laid over them; the scenario's other rows after them, in order, over the defaults. */
function overlayByKey<T extends ScenarioOverrides>(
  kind: ScenarioRowKind,
  base: readonly T[],
  scenario: readonly T[],
  key: (row: T) => string,
  defaults: ((row: T) => Partial<T>) | undefined,
): WithSource<T>[] {
  const overrides = new Map(scenario.map((row) => [key(row), row]));
  const merged: WithSource<T>[] = base.map((row) => {
    const override = overrides.get(key(row));
    return override === undefined ? { ...row, source: 'base' } : { ...layScenarioRow(kind, row, override), source: 'scenario' };
  });
  const baseKeys = new Set(base.map(key));
  for (const row of scenario) {
    if (!baseKeys.has(key(row))) merged.push({ ...layScenarioRow(kind, defaults?.(row), row), source: 'scenario' });
  }
  return merged;
}

export function mergeScenario<
  P extends { person_uuid: string } & ScenarioOverrides,
  A extends { account_uuid: string } & ScenarioOverrides,
  S extends { budget_item_uuid: string } & ScenarioOverrides,
  F extends ScenarioCashFlowRow,
>(
  base: RetirementPlanRows<P, A, S, F> & { settings: RetirementPlanSettings },
  scenario: (RetirementPlanRows<P, A, S, F> & { settings: RetirementPlanSettingsPatch }) | null,
  defaults: ScenarioDefaults<P, A, S> = {},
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
    else if (!override.excluded) cashFlows.push({ ...layScenarioRow('cash_flows', flow, override), source: 'scenario' });
  }
  for (const flow of scenario.cash_flows) {
    if (flow.overrides_cash_flow_uuid === null && !flow.excluded) cashFlows.push({ ...flow, source: 'scenario' });
  }
  return {
    settings: mergeRetirementSettings(base.settings, scenario.settings),
    people: overlayByKey('people', base.people, scenario.people, (row) => row.person_uuid, defaults.people),
    accounts: overlayByKey('accounts', base.accounts, scenario.accounts, (row) => row.account_uuid, defaults.accounts),
    spending: overlayByKey('spending', base.spending, scenario.spending, (row) => row.budget_item_uuid, defaults.spending),
    cash_flows: cashFlows,
  };
}
