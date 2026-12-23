import { sql } from 'kysely';
import {
  LOAN_ACCOUNT_TYPES,
  suggestedTaxTreatment,
  DEFAULT_RETIREMENT_SETTINGS,
  budgetExpenseType,
  budgetItemStatus,
  cashFlowEndKind,
  employerContributionTreatment,
  takesAfterTaxMoney,
  taxTreatment,
  type TaxSplit,
  cashFlowProblem,
  cashFlowStartKind,
  inflationClass,
  spendingAmountBasis,
  spendingFate,
  defaultAccountIncluded,
  defaultSpendingFate,
  ADULT_RELATIONSHIPS,
  mergeRetirementSettings,
  layScenarioRow,
  neutralizeScenarioRow,
  overriddenFieldsAfter,
  overriddenFieldsWithout,
  planPersonAgeProblem,
  cashFlowAmountProblem,
  RETIREMENT_LIMITS,
  SCENARIO_AS_OF_FOLLOWS,
  phasesProblem,
  problemTouches,
  type ScenarioRowKind,
  retirementPlanSettingsPatchSchema,
  retirementPlanSettingsSchema,
  spendingItemProblem,
  type RetirementAccountSettingsBody,
  type RetirementAccountsBulkBody,
  type RetirementAccountsBulkResult,
  type RetirementCashFlowsBulkBody,
  type RetirementCashFlowsBulkResult,
  type RetirementCashFlowCreateInput,
  type RetirementCashFlowUpdateInput,
  type RetirementPlanCreateInput,
  type RetirementPlanPersonBody,
  type RetirementPlanSettingsPatch,
  type RetirementPlanUpdateInput,
  type RetirementSpendingBulkBody,
  type RetirementSpendingBulkResetResult,
  type RetirementSpendingBulkResult,
  type RetirementSpendingItemBody,
  type RetirementSpendingItemPutBody,
} from '@nuggets/shared';
import { readTenantMoneyFormat } from '../tenantMoneyFormat.js';
import { getDb } from '../../db/withTenant.js';
import { CATEGORY_NAME_BELOW_TOP, CATEGORY_TOP_NAME } from '../categories/categoryTop.js';
import { appToday } from '../../utils/appDate.js';
import { present } from '../../utils/present.js';
import { withoutUndefined } from '../../utils/withoutUndefined.js';
import { createLogger } from '../../utils/logger.js';
import { violates } from '../../utils/errors.js';
import { firstMissingReference, type TenantReferenceField } from '../tenantReferences.js';
import {
  accountNotFound,
  basePlanExists,
  budgetItemNotFound,
  cannotCopyBase,
  copyNotOfBase,
  fieldsOnAddition,
  fieldsOnBase,
  ofBulkRow,
  cashFlowFieldMissing,
  cashFlowNotFound,
  invalidReference,
  invalidReferenceNamed,
  invalidRow,
  invalidRowOfItem,
  limitReached,
  notAScenario,
  notAScenarioPlan,
  notAnExpenseItem,
  overrideExists,
  overrideNotOfBase,
  planNotFound,
  planRowNotFound,
  scenarioOfScenario,
  staleWrite,
} from './RetirementError.js';
import { personByUuid } from './HouseholdPeopleService.js';
import { type ItemLoan, loanAccountsOfItems } from './loans.js';
import { accountIncludedByDefault, effectiveIncluded } from './accountReading.js';
import { guardAccountLimit, lockAccountLimit } from './accountLimit.js';

const logger = createLogger({ service: 'RetirementPlanService' });

/**
 * Retirement plans and scenarios, and a plan's rows: its people, accounts, spending fates and cash
 * flows. Shared household data on getDb() (RLS): any member reads and edits them.
 *
 * A scenario stores only what it changes. A PUT of a plan's row lays the body over the row as it
 * stands (a scenario's: the base plan's row, or the defaults, with the scenario's overrides on
 * it), so an override sends only what it changes; the result is checked whole before it is
 * written. In a scenario the sent fields (with the fields they go with) join the row's
 * `overridden_fields`, and only those are read over the base's row (mergeScenario in
 * @nuggets/shared): a later change of the base reaches every field a scenario didn't change.
 * DELETE of a scenario's row takes the scenario back to the base's.
 */

/** `basis` with the body's sent fields (those not undefined) over it. */
function overlay<B extends object>(basis: B, body: { [K in keyof B]?: B[K] | undefined }): B {
  return { ...basis, ...withoutUndefined(body) };
}

const asJson = (value: object): string => JSON.stringify(value);

/** The body's sent keys (those not undefined). */
const sentKeys = (body: object): string[] => Object.keys(withoutUndefined(body));

/**
 * The row a PUT lays its body over, and the fields a scenario's row overrides so far. A base plan's:
 * its row, or the defaults. A scenario's: the base's row (or the defaults) with the scenario row's
 * overrides laid on, as the model merges it.
 */
async function rowBasis<V extends object, R extends V & { overridden_fields: string[] }>(
  kind: ScenarioRowKind,
  plan: { id: number; parent_plan_id: number | null },
  rowOf: (planId: number) => Promise<R | undefined>,
  defaults: V,
): Promise<{ basis: V; overridden: string[]; own: R | undefined }> {
  const own = await rowOf(plan.id);
  if (plan.parent_plan_id === null) return { basis: own ?? defaults, overridden: [], own };
  const base = (await rowOf(plan.parent_plan_id)) ?? defaults;
  return { basis: own ? layScenarioRow(kind, base as Partial<R>, own) : base, overridden: own?.overridden_fields ?? [], own };
}

/**
 * A scenario's PUT that would store nothing (no field of the kind sent) for a row the scenario
 * doesn't have yet: no row is made, since an empty one would only say "changed in this scenario"
 * of what follows the base. The answer is the row as the scenario reads it: the base's row (its
 * own id and plan_id), or the defaults (with no id, uuid or instants: no row holds them). A person
 * the base doesn't model is the exception: a scenario's row is what puts them in its plan (the
 * page's "Add to the plan" sends an empty body), so one is made.
 */
function nothingToStore(kind: ScenarioRowKind, plan: { parent_plan_id: number | null }, own: unknown, basis: object, body: object): boolean {
  if (plan.parent_plan_id === null || own !== undefined || overriddenFieldsAfter(kind, [], sentKeys(body)).length > 0) return false;
  return kind !== 'people' || 'id' in basis;
}

function readsAs(basis: object, identity: object): object {
  if ('id' in basis) return rowAnswer(basis);
  return { uuid: null, ...identity, ...basis, overridden_fields: [], created_at: null, updated_at: null };
}

/** The internal numeric keys a plan row's answer leaves out: the row's, its plan's and what it is of (its uuid says which). */
const ROW_IDS = ['id', 'plan_id', 'person_id', 'account_id', 'budget_item_id', 'milestone_account_id'] as const;

/** A plan row (a person's, an account's or a spending item's) as the API answers it: uuids only. */
export function rowAnswer<T extends object>(row: T): Omit<T, (typeof ROW_IDS)[number]> {
  const out: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const key of ROW_IDS) delete out[key];
  // The fields a scenario overrides are said as the API names them: the loan's account by its uuid.
  if (Array.isArray(out['overridden_fields'])) out['overridden_fields'] = (out['overridden_fields'] as string[]).map((f) => (f === 'milestone_account_id' ? 'milestone_account_uuid' : f));
  return out as Omit<T, (typeof ROW_IDS)[number]>;
}

/** A cash flow as the API answers it: without its plan's id (its own id stays: a scenario's change names a base flow by it). */
export function cashFlowAnswer<T extends { plan_id: number }>(flow: T): Omit<T, 'plan_id'> {
  const { plan_id: _plan, ...rest } = flow;
  return rest;
}

/**
 * The plan's row as of `ifUpdatedAt`, the writer's precondition: refused (409 STALE_WRITE) when
 * the row's `updated_at` differs from it to the millisecond (the answers' precision), or when
 * the plan has no row of its own (it was removed since). Absent, no precondition.
 */
function refuseStale(what: string, own: { updated_at: Date } | undefined, ifUpdatedAt: string | undefined): void {
  if (ifUpdatedAt === undefined) return;
  if (!own || own.updated_at.getTime() !== new Date(ifUpdatedAt).getTime()) throw staleWrite(what);
}

/** `values` picked to the keys of `template`: a row's columns from a merged row with more on it. */
function pick<V extends object>(template: V, from: object): V {
  return Object.fromEntries(Object.keys(template).map((k) => [k, (from as Record<string, unknown>)[k]])) as V;
}

/** Refuse the first body reference that names no row of this ledger, holding the others FOR KEY SHARE. */
async function refuseMissing(refs: Partial<Record<TenantReferenceField, unknown>>): Promise<void> {
  const missing = await firstMissingReference(refs, { lock: true });
  if (missing) throw invalidReference(missing);
}


// ---------------------------------------------------------------------------
// Plans.

const PLAN_COLUMNS = ['p.id', 'p.uuid', 'p.name', 'p.parent_plan_id', 'p.settings', 'p.notes', 'p.created_at', 'p.updated_at'] as const;

function planQuery() {
  return getDb()
    .selectFrom('retirement_plans as p')
    .leftJoin('retirement_plans as parent', 'parent.id', 'p.parent_plan_id')
    .select([...PLAN_COLUMNS, 'parent.uuid as parent_plan_uuid']);
}

export type PlanRow = Awaited<ReturnType<typeof planByUuid>>;

/** The plan a uuid names, or a 404. */
export async function planByUuid(uuid: string) {
  const plan = await planQuery().where('p.uuid', '=', uuid).executeTakeFirst();
  if (!plan) throw planNotFound();
  return plan;
}

/**
 * The plan a uuid names, locked FOR NO KEY UPDATE to the end of the request's transaction, or a
 * 404: every write of a plan or its rows takes it first, so two writes of one plan run one after
 * the other. Each reads the row it lays its body over, and counts the plan's rows against the
 * limits, after the other's write, never before it (a read-modify-write that would lose the other
 * change, or two adds that would each pass a limit the pair goes past).
 */
async function lockedPlan(uuid: string) {
  // A scenario's write locks its base first (always base, then scenario: no cycle), so it waits
  // for a write of the base, which counts and changes what the scenario reads (its people, the
  // base flow a change names) and for the base's delete.
  const found = await getDb().selectFrom('retirement_plans').select('parent_plan_id').where('uuid', '=', uuid).executeTakeFirst();
  if (!found) throw planNotFound();
  if (found.parent_plan_id !== null) await getDb().selectFrom('retirement_plans').select('id').where('id', '=', found.parent_plan_id).forNoKeyUpdate().execute();
  const plan = await planQuery().where('p.uuid', '=', uuid).forNoKeyUpdate('p').executeTakeFirst();
  if (!plan) throw planNotFound();
  return plan;
}

/** A plan as the API answers it: its uuid, and its parent's, never its numeric id. */
function planAnswer(plan: Awaited<ReturnType<typeof planByUuid>>) {
  const { parent_plan_id: _parent, id: _id, ...rest } = plan;
  return { ...rest, settings: (plan.settings ?? {}) as Record<string, unknown> };
}

/** The base plan and its scenarios. None is created here: the page offers to start one. */
export async function listPlans() {
  const plans = await planQuery().orderBy('p.created_at').orderBy('p.id').execute();
  const base = plans.find((p) => p.parent_plan_id === null) ?? null;
  return {
    base: base ? planAnswer(base) : null,
    scenarios: base ? plans.filter((p) => p.parent_plan_id === base.id).map(planAnswer) : [],
  };
}

/**
 * Create the base plan (with a row for each self, spouse and partner) or, with a parent, a scenario
 * of it. A second base plan is 409 BASE_PLAN_EXISTS: checked first, and by the one-base index for
 * two at once.
 */
export async function createPlan(input: RetirementPlanCreateInput, userId: number) {
  let parentId: number | null = null;
  let copyFrom: { id: number; settings: unknown } | null = null;
  if (input.parent_plan_uuid) {
    // Locked as a plan's writes lock it, so two new scenarios at once are counted one after the other.
    const parent = await getDb()
      .selectFrom('retirement_plans')
      .select(['id', 'parent_plan_id'])
      .where('uuid', '=', input.parent_plan_uuid)
      .forNoKeyUpdate()
      .executeTakeFirst();
    if (!parent) throw invalidReferenceNamed('parent_plan_uuid', 'parent_plan_uuid does not name a retirement plan in this tenant');
    if (parent.parent_plan_id !== null) throw scenarioOfScenario();
    const { count } = await getDb()
      .selectFrom('retirement_plans')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('parent_plan_id', '=', parent.id)
      .executeTakeFirstOrThrow();
    const limit = RETIREMENT_LIMITS.scenarios_per_plan;
    if (Number(count) >= limit) throw limitReached('SCENARIO_LIMIT', `A plan has at most ${limit} scenarios. Delete one you no longer need first.`, limit);
    parentId = parent.id;
    if (input.copy_from_plan_uuid !== undefined) copyFrom = await scenarioToCopy(input.copy_from_plan_uuid, parent.id);
  } else {
    const existing = await getDb().selectFrom('retirement_plans').select('id').where('parent_plan_id', 'is', null).executeTakeFirst();
    if (existing) throw basePlanExists();
  }

  // A ledger outside US dollars: the US federal brackets and Social Security likely don't apply,
  // so its base plan starts on the flat rates with Social Security off (both can be changed).
  const { currency } = await readTenantMoneyFormat();
  const baseSettings = currency === 'USD' ? DEFAULT_RETIREMENT_SETTINGS : { ...DEFAULT_RETIREMENT_SETTINGS, tax_mode: 'flat' as const, social_security_enabled: false };
  let created: { id: number; uuid: string };
  try {
    created = await getDb()
      .insertInto('retirement_plans')
      .values({
        name: input.name,
        parent_plan_id: parentId,
        notes: input.notes ?? null,
        // The base holds a whole settings document; a scenario only what it changes (a copy, the copied scenario's).
        settings: asJson(parentId === null ? baseSettings : ((copyFrom?.settings ?? {}) as object)),
        created_by_user_id: userId,
        updated_by_user_id: userId,
      })
      .returning(['id', 'uuid'])
      .executeTakeFirstOrThrow();
  } catch (err) {
    if (violates(err, 'unique', 'retirement_plans_one_base_key')) throw basePlanExists();
    throw err;
  }

  if (parentId === null) {
    // The base plan starts with the household's adults (ADULT_RELATIONSHIPS). Each starts with
    // no salary, so as not working (no retirement age): an adult at home, or retired already,
    // doesn't hold back the household's retirement. Giving them a salary and a retirement age
    // makes them a working person. At most the plan's limit of people.
    await sql`
      INSERT INTO retirement_plan_people (plan_id, person_id, retirement_age_months, created_by_user_id, updated_by_user_id)
      SELECT ${created.id}, hp.id, NULL, ${userId}, ${userId}
        FROM household_people hp
       WHERE hp.relationship = ANY(${ADULT_RELATIONSHIPS}::text[])
       ORDER BY hp.sort_order, hp.birth_date, hp.id
       LIMIT ${RETIREMENT_LIMITS.plan_people}
       -- Held until the rows are written, so a person deleted at the same time isn't half-referenced.
       FOR KEY SHARE OF hp
    `.execute(getDb());
  }
  if (copyFrom) await copyScenarioRows(copyFrom.id, created.id, userId);
  logger.info({ planId: created.id, scenario: parentId !== null, copiedFrom: copyFrom?.id ?? null }, 'Retirement plan created');
  return planAnswer(await planByUuid(created.uuid));
}

/**
 * The scenario a new scenario copies: one of the base named (`parentId`, already locked, so a write
 * of the scenario, which locks its base first, waits until the copy is made). The base itself is
 * 400 CANNOT_COPY_BASE; none, or another base's, 400 INVALID_REFERENCE.
 */
async function scenarioToCopy(uuid: string, parentId: number): Promise<{ id: number; settings: unknown }> {
  const source = await getDb().selectFrom('retirement_plans').select(['id', 'parent_plan_id', 'settings']).where('uuid', '=', uuid).executeTakeFirst();
  if (!source) throw copyNotOfBase();
  if (source.parent_plan_id === null) throw source.id === parentId ? cannotCopyBase() : copyNotOfBase();
  if (source.parent_plan_id !== parentId) throw copyNotOfBase();
  return { id: source.id, settings: source.settings ?? {} };
}

/** A column list for a copy: the columns named, as identifiers (constants, never input). */
const columnList = (columns: readonly string[]) => sql.join(columns.map((c) => sql.ref(c)));

/**
 * A copy of a scenario's rows into another scenario of the same base, in the request's
 * transaction: its people, accounts, spending fates and cash flows (its changes and removals of
 * base flows, which name the same base flows, and its additions), each with the fields it
 * overrides as they are, new uuids, written by `userId`.
 */
async function copyScenarioRows(fromId: number, toId: number, userId: number): Promise<void> {
  const copies: [string, readonly string[]][] = [
    ['retirement_plan_people', ['person_id', ...PLAN_PERSON_FIELDS, 'overridden_fields']],
    ['retirement_account_settings', ['account_id', ...ACCOUNT_SETTING_FIELDS, 'included_chosen', 'overridden_fields']],
    ['retirement_spending_items', ['budget_item_id', ...SPENDING_FIELDS, 'overridden_fields']],
    ['retirement_cash_flows', [...CASH_FLOW_FIELDS, 'overrides_cash_flow_id', 'overridden_fields']],
  ];
  for (const [table, columns] of copies) {
    await sql`
      INSERT INTO ${sql.table(table)} (plan_id, ${columnList(columns)}, created_by_user_id, updated_by_user_id)
      SELECT ${toId}::int, ${columnList(columns)}, ${userId}::int, ${userId}::int
        FROM ${sql.table(table)}
       WHERE plan_id = ${fromId}
       ORDER BY id
    `.execute(getDb());
  }
}

/**
 * The settings document to store: a base's whole (defaults filled in), a scenario's as sent. Either
 * is checked whole (a scenario's merged over its base's): slow-go must start before no-go, else 400.
 */
async function storedSettings(plan: { parent_plan_id: number | null }, patch: RetirementPlanSettingsPatch): Promise<object> {
  if (plan.parent_plan_id === null) {
    const whole = retirementPlanSettingsSchema.safeParse(patch);
    if (!whole.success) throw invalidRow({ field: phasesField(patch), message: whole.error.issues[0]?.message ?? 'The settings do not fit together.' });
    return whole.data;
  }
  const base = await getDb().selectFrom('retirement_plans').select('settings').where('id', '=', plan.parent_plan_id).executeTakeFirstOrThrow();
  const baseRead = retirementPlanSettingsPatchSchema.safeParse(base.settings ?? {});
  const merged = mergeRetirementSettings(DEFAULT_RETIREMENT_SETTINGS, baseRead.success ? baseRead.data : {}, patch);
  const problem = phasesProblem(merged);
  if (problem) throw invalidRow({ field: phasesField(patch), message: problem });
  return patch;
}

/**
 * The field a phases problem names: the age the body sent (no-go when it sent only that, the
 * other being the stored or default one), else slow-go. The whole document's only check past the
 * body's schema is the phases' order (slow-go before no-go).
 */
function phasesField(patch: RetirementPlanSettingsPatch): string {
  const sentOnlyNoGo = patch.phases?.no_go_age !== undefined && patch.phases.slow_go_age === undefined;
  return sentOnlyNoGo ? 'settings.phases.no_go_age' : 'settings.phases.slow_go_age';
}

/**
 * Change a plan's name, notes or settings (a base's settings replaced whole). Locked first, and
 * refused (409 STALE_WRITE) when `if_updated_at` isn't the plan's `updated_at`: someone saved it
 * since the writer read it, and a whole document laid over theirs would undo their change.
 */
export async function updatePlan(uuid: string, input: RetirementPlanUpdateInput, userId: number) {
  const plan = await lockedPlan(uuid);
  refuseStale('plan', plan, input.if_updated_at);
  await getDb()
    .updateTable('retirement_plans')
    .set({
      ...(input.name !== undefined && { name: input.name }),
      ...(input.notes !== undefined && { notes: input.notes }),
      ...(input.settings !== undefined && { settings: asJson(await storedSettings(plan, input.settings)) }),
      updated_by_user_id: userId,
    })
    .where('id', '=', plan.id)
    .execute();
  return planAnswer(await planByUuid(uuid));
}

/**
 * Delete a plan; the base's scenarios go with it (the page confirms first, naming them). The route
 * is a ledger admin's (DELETE /api/retirement/plans/:uuid): it removes every scenario, setting and
 * cash flow, with no undo. The log line says who, and what went.
 */
export async function deletePlan(uuid: string): Promise<void> {
  const plan = await lockedPlan(uuid);
  const { count } = await getDb()
    .selectFrom('retirement_plans')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('parent_plan_id', '=', plan.id)
    .executeTakeFirstOrThrow();
  await getDb().deleteFrom('retirement_plans').where('id', '=', plan.id).execute();
  logger.info({ planId: plan.id, scenario: plan.parent_plan_id !== null, scenariosDeleted: Number(count) }, 'Retirement plan deleted');
}

/** Delete a scenario (DELETE /api/retirement/scenarios/:uuid, any member's): the base plan is refused, 400 NOT_A_SCENARIO. */
export async function deleteScenario(uuid: string): Promise<void> {
  const plan = await lockedPlan(uuid);
  if (plan.parent_plan_id === null) throw notAScenarioPlan();
  await getDb().deleteFrom('retirement_plans').where('id', '=', plan.id).execute();
  logger.info({ planId: plan.id, scenario: true }, 'Retirement scenario deleted');
}

// ---------------------------------------------------------------------------
// A plan's people.

type Amount = string | number;

interface PlanPersonValues {
  in_plan: boolean;
  retirement_age_months: number | null;
  annual_salary: Amount;
  salary_growth_percent: Amount;
  ss_benefit_at_fra: Amount | null;
  ss_claim_age_months: number | null;
  planning_age_years: number;
  death_age_years: number | null;
  ss_benefit_in_payment: Amount | null;
  healthcare_included: boolean;
  healthcare_pre65_monthly: Amount | null;
  healthcare_medicare_monthly: Amount | null;
  salary_as_of: string | null;
  ss_benefit_as_of: string | null;
  ss_survivor_claim_age_months: number | null;
  healthcare_cover_until_age: number | null;
}

interface AccountSettingsValues {
  included: boolean;
  annual_contribution: Amount;
  annual_employer_contribution: Amount;
  annual_after_tax_contribution: Amount;
  after_tax_to_roth: boolean;
  contribution_split: TaxSplit | null;
  employer_contribution_treatment: string;
  expected_return_percent: Amount | null;
  contribution_percent: Amount | null;
  employer_match_percent: Amount | null;
  employer_match_limit_percent: Amount | null;
  contributions_as_of: string | null;
}

interface SpendingValues {
  fate: string;
  amount_basis: string;
  custom_monthly_amount: Amount | null;
  change_percent: Amount | null;
  milestone_kind: string | null;
  milestone_person_id: number | null;
  milestone_age_years: number | null;
  milestone_date: string | null;
  inflation_class: string;
  follows_curve: boolean;
  milestone_account_id: number | null;
  include_one_offs: boolean;
}

const PLAN_PERSON_FIELDS = [
  'in_plan',
  'retirement_age_months',
  'annual_salary',
  'salary_growth_percent',
  'ss_benefit_at_fra',
  'ss_claim_age_months',
  'planning_age_years',
  'death_age_years',
  'ss_benefit_in_payment',
  'healthcare_included',
  'healthcare_pre65_monthly',
  'healthcare_medicare_monthly',
  'salary_as_of',
  'ss_benefit_as_of',
  'ss_survivor_claim_age_months',
  'healthcare_cover_until_age',
] as const;

/**
 * A plan person's fields when no row says otherwise (a person a scenario adds that the base doesn't
 * model): no salary, so not working (no retirement age), as the base plan seeds its people.
 */
export function defaultPlanPerson(): PlanPersonValues {
  return {
    in_plan: true,
    retirement_age_months: null,
    annual_salary: '0.00',
    salary_growth_percent: '0.000',
    ss_benefit_at_fra: null,
    ss_claim_age_months: null,
    planning_age_years: 95,
    death_age_years: null,
    ss_benefit_in_payment: null,
    healthcare_included: true,
    healthcare_pre65_monthly: null,
    healthcare_medicare_monthly: null,
    salary_as_of: null,
    ss_benefit_as_of: null,
    ss_survivor_claim_age_months: null,
    healthcare_cover_until_age: null,
  };
}

/** Two stored or sent values the same: amounts as numbers ('100' and '100.00'), anything else as it is. */
const sameValue = (a: unknown, b: unknown): boolean => (a === null || b === null || typeof a === 'boolean' || typeof b === 'boolean' ? a === b : Number(a) === Number(b));

/**
 * The as-of dates a write sets by itself, unless it sends them: each date's values (`tracks`) that the
 * write changes set it to the household's today, or to null when none of them is set any more
 * (`isSet`). The same value sent back is no change. Returns the fields to add to the write.
 */
async function asOfStamps<V extends object>(
  basis: V,
  fields: Partial<V>,
  stamps: readonly { field: keyof V & string; tracks: readonly (keyof V & string)[]; isSet: (values: V) => boolean }[],
): Promise<Partial<V>> {
  const out: Partial<V> = {};
  const after = { ...basis, ...fields };
  for (const stamp of stamps) {
    if (fields[stamp.field] !== undefined) continue;
    const changed = stamp.tracks.some((key) => fields[key] !== undefined && !sameValue(fields[key], basis[key]));
    if (!changed) continue;
    (out as Record<string, unknown>)[stamp.field] = stamp.isSet(after) ? await appToday() : null;
  }
  return out;
}

function planPeopleQuery() {
  return getDb()
    .selectFrom('retirement_plan_people as r')
    .innerJoin('household_people as hp', 'hp.id', 'r.person_id')
    .select(['r.id', 'r.uuid', 'r.plan_id', 'r.person_id', 'hp.uuid as person_uuid', ...PLAN_PERSON_FIELDS.map((f) => `r.${f}` as const), 'r.overridden_fields', 'r.created_at', 'r.updated_at']);
}

/** Every row of a plan's people (several plans: a base and its scenario). */
export function planPeopleOf(planIds: number[]) {
  return planIds.length === 0 ? Promise.resolve([]) : planPeopleQuery().where('r.plan_id', 'in', planIds).orderBy('r.id').execute();
}

/**
 * The people a plan models (merged in_plan true): a base plan's rows that are in the plan; for a
 * scenario, its rows over the base's (its in_plan when it overrides it, else the base row's, else
 * the default's, in the plan: a scenario's row for someone the base doesn't model puts them in).
 */
function modelledPeople(rows: readonly { plan_id: number; person_id: number; in_plan: boolean; overridden_fields: string[] }[], planId: number, baseId: number): Set<number> {
  const baseRows = rows.filter((r) => r.plan_id === baseId);
  if (planId === baseId) return new Set(baseRows.filter((r) => r.in_plan).map((r) => r.person_id));
  const own = new Map(rows.filter((r) => r.plan_id === planId).map((r) => [r.person_id, r]));
  const baseOf = new Map(baseRows.map((r) => [r.person_id, r]));
  const out = new Set<number>();
  for (const r of baseRows) if (!own.has(r.person_id) && r.in_plan) out.add(r.person_id);
  for (const [personId, r] of own) {
    const inPlan = r.overridden_fields.includes('in_plan') ? r.in_plan : (baseOf.get(personId)?.in_plan ?? true);
    if (inPlan) out.add(personId);
  }
  return out;
}

/**
 * Refuse a person put in a plan past RETIREMENT_LIMITS.plan_people (409 PLAN_PEOPLE_LIMIT): the
 * people the plan models with them, and for the base plan each scenario's (the base's with the
 * scenario's own), since a scenario models the base's people and its own. A person kept out of
 * the plan (in_plan false) doesn't count. Under the plan's lock.
 */
async function refusePlanPeopleLimit(plan: { id: number; parent_plan_id: number | null }, personId: number): Promise<void> {
  const baseId = plan.parent_plan_id ?? plan.id;
  const scenarios = plan.parent_plan_id === null ? (await getDb().selectFrom('retirement_plans').select('id').where('parent_plan_id', '=', plan.id).execute()).map((p) => p.id) : [];
  const plans = [plan.id, ...scenarios];
  const rows = await getDb()
    .selectFrom('retirement_plan_people')
    .select(['plan_id', 'person_id', 'in_plan', 'overridden_fields'])
    .where('plan_id', 'in', [...new Set([baseId, ...plans])])
    .execute();
  const limit = RETIREMENT_LIMITS.plan_people;
  for (const planId of plans) {
    const people = modelledPeople(rows, planId, baseId);
    people.add(personId);
    if (people.size > limit) throw limitReached('PLAN_PEOPLE_LIMIT', `A plan models at most ${limit} people. Take someone out of the plan first.`, limit);
  }
}

/**
 * Put a household person in a plan, or change how it models them (the body laid over their row).
 * `in_plan: false` takes them out of the plan and keeps their figures; `true` puts them back. The
 * ages sent are checked against their age on the household's today (planPersonAgeProblem).
 */
export async function putPlanPerson(planUuid: string, personUuid: string, body: RetirementPlanPersonBody, userId: number) {
  const { if_updated_at: ifUpdatedAt, ...fields } = body;
  const plan = await lockedPlan(planUuid);
  const person = await personByUuid(personUuid, { reference: true });
  const rowOf = (planId: number) => planPeopleQuery().where('r.plan_id', '=', planId).where('r.person_id', '=', person.id).executeTakeFirst();
  const defaults = defaultPlanPerson();
  const { basis, overridden, own } = await rowBasis('people', plan, rowOf, defaults);
  refuseStale('plan person', own, ifUpdatedAt);
  if (nothingToStore('people', plan, own, basis, fields)) return readsAs(basis, { person_uuid: personUuid });
  // Modelled now: a row (the plan's, or the base's under a scenario) that is in the plan.
  const modelledBefore = 'id' in basis && (basis as PlanPersonValues).in_plan;
  // The salary's and the typed benefit's dates follow their values (item: out-of-date warnings).
  Object.assign(
    fields,
    await asOfStamps<PlanPersonValues>(pick(defaults, basis), fields as Partial<PlanPersonValues>, [
      { field: 'salary_as_of', tracks: SCENARIO_AS_OF_FOLLOWS.people.salary_as_of, isSet: (v) => Number(v.annual_salary) > 0 },
      { field: 'ss_benefit_as_of', tracks: SCENARIO_AS_OF_FOLLOWS.people.ss_benefit_as_of, isSet: (v) => v.ss_benefit_at_fra !== null || v.ss_benefit_in_payment !== null },
    ]),
  );
  const values = overlay<PlanPersonValues>(pick(defaults, basis), fields);
  if (values.in_plan && !modelledBefore) await refusePlanPeopleLimit(plan, person.id);
  // A salary is paid only to the retirement age: with none, the plan would leave it out unsaid.
  // Refused when the write sends either; a row stored so is warned of (SALARY_WITHOUT_RETIREMENT_AGE).
  if (Number(values.annual_salary) > 0 && values.retirement_age_months === null && (fields.annual_salary !== undefined || fields.retirement_age_months !== undefined)) {
    throw invalidRow({
      field: fields.retirement_age_months !== undefined ? 'retirement_age_months' : 'annual_salary',
      message: 'A salary needs a retirement age: give the age they stop working, or set the salary to 0 if they don’t work.',
    });
  }
  // The ages, when the write sends one: an old row isn't refused for a change of something else.
  const sent = sentKeys(fields);
  if (sent.includes('retirement_age_months') || sent.includes('planning_age_years')) {
    const problem = planPersonAgeProblem({ birth_date: person.birth_date, retirement_age_months: values.retirement_age_months, planning_age_years: values.planning_age_years }, await appToday(), sent);
    if (problem) throw invalidRow(problem);
  }
  const row = { ...values, overridden_fields: plan.parent_plan_id === null ? [] : overriddenFieldsAfter('people', overridden, sent) };
  await getDb()
    .insertInto('retirement_plan_people')
    .values({ plan_id: plan.id, person_id: person.id, ...row, created_by_user_id: userId, updated_by_user_id: userId })
    .onConflict((oc) => oc.columns(['tenant_id', 'plan_id', 'person_id']).doUpdateSet({ ...row, updated_by_user_id: userId }))
    .execute();
  return rowAnswer(present(await rowOf(plan.id), 'the row just written'));
}

/** A scenario row's overrides after `fields` (each with its group) go back to the base's; the base plan's row has no base (400 NOT_A_SCENARIO). */
function overridesAfterReset(kind: ScenarioRowKind, plan: { parent_plan_id: number | null }, overridden: readonly string[], fields: readonly string[]): string[] {
  if (plan.parent_plan_id === null) throw fieldsOnBase();
  return overriddenFieldsWithout(kind, overridden, fields);
}

/**
 * Remove a plan's row for a person (a base plan's: no longer modelled, their figures gone; a
 * scenario's: back to the base's). With `fields`, a scenario's row takes only those fields back
 * to the base's; a row that then overrides nothing is removed, unless the base has no row for the
 * person (the scenario's row is what puts them in its plan).
 */
export async function deletePlanPerson(planUuid: string, personUuid: string, fields?: readonly string[]): Promise<void> {
  const plan = await lockedPlan(planUuid);
  const person = await personByUuid(personUuid);
  if (fields !== undefined) {
    if (plan.parent_plan_id === null) throw fieldsOnBase();
    const own = await planPeopleQuery().where('r.plan_id', '=', plan.id).where('r.person_id', '=', person.id).executeTakeFirst();
    if (!own) throw planRowNotFound('person');
    const after = overridesAfterReset('people', plan, own.overridden_fields, fields);
    const base = await planPeopleQuery().where('r.plan_id', '=', plan.parent_plan_id).where('r.person_id', '=', person.id).executeTakeFirst();
    // Taking in_plan back to the base's can put them in the plan again.
    const inPlanBefore = own.overridden_fields.includes('in_plan') ? own.in_plan : (base?.in_plan ?? true);
    const inPlanAfter = after.includes('in_plan') ? own.in_plan : (base?.in_plan ?? true);
    if (inPlanAfter && !inPlanBefore) await refusePlanPeopleLimit(plan, person.id);
    if (after.length === 0 && base) {
      await getDb().deleteFrom('retirement_plan_people').where('id', '=', own.id).execute();
    } else {
      await getDb().updateTable('retirement_plan_people').set({ overridden_fields: after }).where('id', '=', own.id).execute();
    }
    logger.info({ planId: plan.id, personId: person.id, fields: fields.length }, 'Retirement plan person fields back to the base');
    return;
  }
  const deleted = await getDb().deleteFrom('retirement_plan_people').where('plan_id', '=', plan.id).where('person_id', '=', person.id).executeTakeFirst();
  if (deleted.numDeletedRows === 0n) throw planRowNotFound('person');
  logger.info({ planId: plan.id, personId: person.id }, 'Retirement plan person removed');
}

// ---------------------------------------------------------------------------
// A plan's accounts.

const ACCOUNT_SETTING_FIELDS = [
  'included',
  'annual_contribution',
  'annual_employer_contribution',
  'annual_after_tax_contribution',
  'after_tax_to_roth',
  'contribution_split',
  'employer_contribution_treatment',
  'expected_return_percent',
  'contribution_percent',
  'employer_match_percent',
  'employer_match_limit_percent',
  'contributions_as_of',
] as const;

/** An account's plan settings when no row says otherwise. */
export function defaultAccountSettings(account: Parameters<typeof defaultAccountIncluded>[0]): AccountSettingsValues {
  return {
    included: defaultAccountIncluded(account),
    annual_contribution: '0.00',
    annual_employer_contribution: '0.00',
    annual_after_tax_contribution: '0.00',
    after_tax_to_roth: true,
    contribution_split: null,
    employer_contribution_treatment: employerContributionTreatment.enum.traditional,
    expected_return_percent: null,
    contribution_percent: null,
    employer_match_percent: null,
    employer_match_limit_percent: null,
    contributions_as_of: null,
  };
}

/** A plan's account rows, with the account's facts its default inclusion rests on (readAccountRow takes them off). */
function accountSettingsQuery() {
  return getDb()
    .selectFrom('retirement_account_settings as r')
    .innerJoin('accounts as a', 'a.id', 'r.account_id')
    .select([
      'r.id',
      'r.uuid',
      'r.plan_id',
      'r.account_id',
      'a.uuid as account_uuid',
      ...ACCOUNT_SETTING_FIELDS.map((f) => `r.${f}` as const),
      'r.included_chosen',
      'r.overridden_fields',
      'r.created_at',
      'r.updated_at',
      'a.type as account_asset_type',
      'a.account_type as account_kind',
      'a.subtype as account_subtype',
      'a.tax_treatment as account_tax_treatment',
      'a.close_account as account_closed',
      'a.hide_account as account_hidden',
    ]);
}

type StoredAccountRow = Awaited<ReturnType<ReturnType<typeof accountSettingsQuery>['executeTakeFirstOrThrow']>>;

/**
 * A plan's account row as the plan reads it: `included` the row's own choice (included_chosen, or a
 * scenario's override), else the account's default now, so a row saved only for its contributions
 * follows the default when it changes. The account's facts taken off.
 */
function readAccountRow(row: StoredAccountRow) {
  const { account_asset_type: type, account_kind, account_subtype: subtype, account_tax_treatment: treatment, account_closed: closed, account_hidden: hidden, ...rest } = row;
  const byDefault = accountIncludedByDefault({ type, account_type: account_kind, subtype, tax_treatment: treatment, close_account: closed, hide_account: hidden });
  return { ...rest, included: effectiveIncluded(rest, byDefault) };
}

export async function accountSettingsOf(planIds: number[]) {
  if (planIds.length === 0) return [];
  return (await accountSettingsQuery().where('r.plan_id', 'in', planIds).orderBy('r.id').execute()).map(readAccountRow);
}

async function accountRowOf(planId: number, accountId: number) {
  const row = await accountSettingsQuery().where('r.plan_id', '=', planId).where('r.account_id', '=', accountId).executeTakeFirst();
  return row === undefined ? undefined : readAccountRow(row);
}

/**
 * One account's settings in a plan, the body laid over its row (a scenario's: over the base's). In a
 * base plan, `included` sent unlike the account's default is the plan's choice (included_chosen);
 * sent like it, the row follows the default from then on; the same value the row reads already
 * changes nothing. Including an account (included: true) is checked against the 40-account limit
 * (guardAccountLimit): refused, 409 PLAN_ACCOUNT_LIMIT, when it would push out an account the model
 * keeps now.
 */
export async function putAccountSettings(planUuid: string, accountUuid: string, input: RetirementAccountSettingsBody, userId: number) {
  const { if_updated_at: ifUpdatedAt, ...sent } = input;
  // The member's contribution is an amount or a percent of salary: sending one sets the other aside.
  const body = { ...sent };
  if (sent.contribution_percent !== undefined && sent.contribution_percent !== null && sent.annual_contribution !== undefined && Number(sent.annual_contribution) !== 0) {
    throw invalidRow({ field: 'contribution_percent', message: 'Send the contribution as an amount or as a percent of salary, not both.' });
  }
  if (sent.annual_contribution !== undefined && sent.contribution_percent === undefined) body.contribution_percent = null;
  if (sent.contribution_percent !== undefined && sent.contribution_percent !== null && sent.annual_contribution === undefined) body.annual_contribution = '0.00';
  const plan = await lockedPlan(planUuid);
  // Including is guarded: the limit's lock comes before the account's row (lockAccountLimit).
  if (body.included === true) await lockAccountLimit();
  const account = await getDb()
    .selectFrom('accounts')
    .select(['id', 'type', 'account_type', 'subtype', 'tax_treatment', 'close_account', 'hide_account'])
    .where('uuid', '=', accountUuid)
    .forKeyShare()
    .executeTakeFirst();
  if (!account) throw accountNotFound();
  type AccountRow = AccountSettingsValues & { overridden_fields: string[]; updated_at: Date; included_chosen: boolean };
  const rowOf = (planId: number) => accountRowOf(planId, account.id) as Promise<AccountRow | undefined>;
  const byDefault = accountIncludedByDefault(account);
  const defaults = defaultAccountSettings({ ...account, tax_treatment: account.tax_treatment as Parameters<typeof defaultAccountIncluded>[0]['tax_treatment'] });
  const { basis, overridden, own } = await rowBasis('accounts', plan, rowOf, defaults);
  refuseStale('plan account', own, ifUpdatedAt);
  if (nothingToStore('accounts', plan, own, basis, body)) return readsAs(basis, { account_uuid: accountUuid });
  // The contributions' date follows them (out-of-date warnings).
  Object.assign(
    body,
    await asOfStamps<AccountSettingsValues>(pick(defaults, basis), body as Partial<AccountSettingsValues>, [
      {
        field: 'contributions_as_of',
        tracks: SCENARIO_AS_OF_FOLLOWS.accounts.contributions_as_of,
        isSet: (v) =>
          Number(v.annual_contribution) > 0 ||
          Number(v.annual_employer_contribution) > 0 ||
          Number(v.annual_after_tax_contribution) > 0 ||
          v.contribution_percent !== null ||
          v.employer_match_percent !== null,
      },
    ]),
  );
  const values = overlay<AccountSettingsValues>(pick(defaults, basis), body);
  // A base plan's choice of inclusion: sent unlike the default. A scenario says its choice in its
  // overrides (included_chosen is a base row's).
  let chosen = false;
  if (plan.parent_plan_id === null) {
    if (body.included === undefined) chosen = own?.included_chosen ?? false;
    else if (own !== undefined && own.included === body.included) chosen = own.included_chosen;
    else chosen = body.included !== byDefault;
    if (!chosen) values.included = byDefault;
  }
  // A split of the member's contribution is a mixed account's (its parts the schema has checked).
  // One sent for another account is refused; one stored from when the account was mixed is dropped.
  if (account.tax_treatment !== taxTreatment.enum.mixed) {
    if (body.contribution_split !== undefined && body.contribution_split !== null) {
      throw invalidRow({ field: 'contribution_split', message: 'A contribution split is only for a mixed account.' });
    }
    values.contribution_split = null;
  }
  // A match is a workplace plan's (a traditional, Roth or mixed account), and a rate with the salary percent it is on, both or neither.
  const treatmentNow = (account.tax_treatment ?? suggestedTaxTreatment(account as Parameters<typeof suggestedTaxTreatment>[0])) as string;
  if (body.employer_match_percent !== undefined && values.employer_match_percent !== null && ![taxTreatment.enum.traditional, taxTreatment.enum.roth, taxTreatment.enum.mixed].includes(treatmentNow as 'traditional')) {
    throw invalidRow({ field: 'employer_match_percent', message: 'An employer match is for a workplace plan: a traditional, Roth or mixed account.' });
  }
  if (body.annual_after_tax_contribution !== undefined && Number(values.annual_after_tax_contribution) > 0 && !takesAfterTaxMoney({ tax_treatment: treatmentNow, subtype: account.subtype })) {
    throw invalidRow({
      field: 'annual_after_tax_contribution',
      message: 'After-tax contributions are for a workplace plan: a mixed account, or a traditional or Roth 401(k), 403(b) or the like.',
    });
  }
  // A match is a rate and the salary percent it is on, both or neither.
  if ((values.employer_match_percent === null) !== (values.employer_match_limit_percent === null)) {
    throw invalidRow({
      field: values.employer_match_percent === null ? 'employer_match_percent' : 'employer_match_limit_percent',
      message: 'An employer match needs both its percent of the contribution and the salary percent it is on (50% up to 6%, say), or neither.',
    });
  }
  const row = {
    ...values,
    contribution_split: values.contribution_split === null ? null : asJson(values.contribution_split),
    included_chosen: chosen,
    overridden_fields: plan.parent_plan_id === null ? [] : overriddenFieldsAfter('accounts', overridden, sentKeys(body)),
  };
  const write = async () => {
    await getDb()
      .insertInto('retirement_account_settings')
      .values({ plan_id: plan.id, account_id: account.id, ...row, created_by_user_id: userId, updated_by_user_id: userId })
      .onConflict((oc) => oc.columns(['tenant_id', 'plan_id', 'account_id']).doUpdateSet({ ...row, updated_by_user_id: userId }))
      .execute();
  };
  // Including it is checked against the limit (turning it off pushes no one out).
  if (body.included === true) await guardAccountLimit([plan], { planId: plan.id, accountId: account.id, including: true }, write);
  else await write();
  return rowAnswer(present(await rowOf(plan.id), 'the row just written'));
}

/**
 * Remove a plan's row for an account (a base plan's: the defaults again; a scenario's: the base's),
 * or with `fields`, take only those fields of a scenario's row back to the base's (a row that then
 * overrides nothing is removed). Either is checked against the 40-account limit when it can change
 * the account's inclusion: refused when it would leave out an account the model keeps now.
 */
export async function deleteAccountSettings(planUuid: string, accountUuid: string, fields?: readonly string[]): Promise<void> {
  const plan = await lockedPlan(planUuid);
  const account = await getDb().selectFrom('accounts').select('id').where('uuid', '=', accountUuid).executeTakeFirst();
  if (!account) throw accountNotFound();
  const written = { planId: plan.id, accountId: account.id };
  if (fields !== undefined) {
    if (plan.parent_plan_id === null) throw fieldsOnBase();
    const own = await accountRowOf(plan.id, account.id);
    if (!own) throw planRowNotFound('account');
    const after = overridesAfterReset('accounts', plan, own.overridden_fields, fields);
    const write = async () => {
      if (after.length === 0) await getDb().deleteFrom('retirement_account_settings').where('id', '=', own.id).execute();
      else await getDb().updateTable('retirement_account_settings').set({ overridden_fields: after }).where('id', '=', own.id).execute();
    };
    if (own.overridden_fields.includes('included') && !after.includes('included')) await guardAccountLimit([plan], written, write);
    else await write();
    logger.info({ planId: plan.id, accountId: account.id, fields: fields.length }, 'Retirement plan account fields back to the base');
    return;
  }
  const deleted = await guardAccountLimit([plan], written, () =>
    getDb().deleteFrom('retirement_account_settings').where('plan_id', '=', plan.id).where('account_id', '=', account.id).executeTakeFirst(),
  );
  if (deleted.numDeletedRows === 0n) throw planRowNotFound('account');
  logger.info({ planId: plan.id, accountId: account.id }, 'Retirement plan account settings removed');
}

/**
 * The same settings for several accounts of a plan, all or none, in the request's transaction:
 * each written as putAccountSettings writes one (so each inclusion is checked against the limit),
 * in the order sent. Every uuid must name an account of this ledger (400 INVALID_REFERENCE
 * otherwise, nothing written); the first that can't be saved refuses the lot, naming it.
 */
export async function putAccountsSettings(planUuid: string, input: RetirementAccountsBulkBody, userId: number): Promise<RetirementAccountsBulkResult> {
  await lockedPlan(planUuid);
  const wanted = [...new Set(input.account_uuids.map((uuid) => uuid.toLowerCase()))];
  const found = await getDb().selectFrom('accounts').select('uuid').where('uuid', 'in', wanted).execute();
  if (found.length !== wanted.length) throw invalidReferenceNamed('account_uuids', 'Every account_uuids entry must be an account of this tenant.');
  for (const uuid of input.account_uuids) {
    try {
      await putAccountSettings(planUuid, uuid, input.settings, userId);
    } catch (err) {
      throw ofBulkRow(err, 'account_uuid', uuid);
    }
  }
  logger.info({ accounts: input.account_uuids.length }, 'Retirement plan account settings set in bulk');
  return { saved: input.account_uuids.length };
}

// ---------------------------------------------------------------------------
// A plan's spending fates.

const SPENDING_FIELDS = [
  'fate',
  'amount_basis',
  'custom_monthly_amount',
  'change_percent',
  'milestone_kind',
  'milestone_person_id',
  'milestone_age_years',
  'milestone_date',
  'inflation_class',
  'follows_curve',
  'milestone_account_id',
  'include_one_offs',
] as const;

/**
 * A budget item's category's name (with the names between it and its top-level category before
 * it), and its top-level category's when it is under one: what its default fate reads.
 */
export interface ItemCategoryNames {
  category_name: string | null;
  parent_category_name: string | null;
}

/**
 * A budget item's plan fate when no row says otherwise (defaultSpendingFate, by its category's
 * name and its parent's): for an item that pays a loan (`loan`, loans.ts), it ends when that loan
 * is paid off, or goes down then to the escrow its payment had.
 */
export function defaultSpendingValues(category: ItemCategoryNames | null, loan: ItemLoan | null = null): SpendingValues {
  const fallback = defaultSpendingFate(category ?? {});
  if (loan !== null) {
    return {
      ...defaultSpendingValues(category),
      fate: loan.changePercent === null ? spendingFate.enum.ends : spendingFate.enum.changes,
      change_percent: loan.changePercent,
      milestone_kind: 'loan_payoff',
      milestone_account_id: loan.accountId,
    };
  }
  return {
    fate: fallback.fate,
    amount_basis: fallback.amount_basis,
    custom_monthly_amount: null,
    change_percent: null,
    milestone_kind: null,
    milestone_person_id: null,
    milestone_age_years: null,
    milestone_date: null,
    inflation_class: fallback.inflation_class,
    follows_curve: fallback.follows_curve,
    milestone_account_id: null,
    include_one_offs: false,
  };
}

function spendingQuery() {
  return getDb()
    .selectFrom('retirement_spending_items as r')
    .innerJoin('budget_items as bi', 'bi.id', 'r.budget_item_id')
    .leftJoin('accounts as ma', 'ma.id', 'r.milestone_account_id')
    .select([
      'r.id',
      'r.uuid',
      'r.plan_id',
      'r.budget_item_id',
      'bi.uuid as budget_item_uuid',
      ...SPENDING_FIELDS.map((f) => `r.${f}` as const),
      'ma.uuid as milestone_account_uuid',
      'r.overridden_fields',
      'r.created_at',
      'r.updated_at',
    ]);
}

/** The budget item kinds a plan's spending takes a fate for: expenses, and payments to a loan (Transfer: Payment). */
export const SPENDING_ITEM_TYPES = [budgetExpenseType.enum.Expense, budgetExpenseType.enum['Transfer: Payment']] as const;


/**
 * A spending body as stored: its `milestone_account_uuid` read as the loan account's id (refused,
 * 400 INVALID_REFERENCE, when it names no loan, mortgage or line of credit of the ledger).
 */
async function withAccountId(body: RetirementSpendingItemBody): Promise<Omit<RetirementSpendingItemBody, 'milestone_account_uuid'> & { milestone_account_id?: number | null }> {
  const { milestone_account_uuid: uuid, ...rest } = body;
  if (uuid === undefined) return rest;
  if (uuid === null) return { ...rest, milestone_account_id: null };
  const account = await getDb().selectFrom('accounts').select(['id', 'account_type']).where('uuid', '=', uuid).forKeyShare().executeTakeFirst();
  if (!account || !(LOAN_ACCOUNT_TYPES as readonly string[]).includes(account.account_type)) {
    throw invalidReferenceNamed('milestone_account_uuid', 'A loan payoff milestone names a loan, mortgage or line of credit account of this tenant.');
  }
  return { ...rest, milestone_account_id: account.id };
}

export function spendingItemsOf(planIds: number[]) {
  return planIds.length === 0 ? Promise.resolve([]) : spendingQuery().where('r.plan_id', 'in', planIds).orderBy('r.id').execute();
}

/**
 * A fate or basis sent without the fields it no longer takes clears them: a row moved from
 * `changes` to `continues` drops its percent and milestone, one moved off `custom` its amount, so
 * a partial PUT needn't send the nulls.
 */
function withClearedFields<B extends Omit<RetirementSpendingItemBody, 'milestone_account_uuid'> & { milestone_account_id?: number | null }>(body: B): B {
  const out: B = { ...body };
  if (body.fate !== undefined) {
    if (body.fate !== spendingFate.enum.changes && body.change_percent === undefined) out.change_percent = null;
    const atMilestone = body.fate === spendingFate.enum.changes || body.fate === spendingFate.enum.ends || body.fate === spendingFate.enum.starts;
    if (!atMilestone) {
      if (body.milestone_kind === undefined) out.milestone_kind = null;
      if (body.milestone_person_id === undefined) out.milestone_person_id = null;
      if (body.milestone_age_years === undefined) out.milestone_age_years = null;
      if (body.milestone_date === undefined) out.milestone_date = null;
      if (body.milestone_account_id === undefined) out.milestone_account_id = null;
    }
  }
  // Another milestone sent without the account: the loan's is no longer it.
  if (body.milestone_kind !== undefined && body.milestone_kind !== 'loan_payoff' && body.milestone_account_id === undefined) out.milestone_account_id = null;
  if (body.amount_basis !== undefined && body.amount_basis !== spendingAmountBasis.enum.custom && body.custom_monthly_amount === undefined) {
    out.custom_monthly_amount = null;
  }
  return out;
}

/**
 * A spending row's values as stored: a scenario's with its person-naming fields it doesn't
 * override neutral (neutralizeScenarioRow: they are never read, and a stored person would only
 * keep the person from being deleted); a base plan's as they are.
 */
function storedSpending<V extends SpendingValues>(plan: { parent_plan_id: number | null }, values: V, overridden: readonly string[]): V {
  return plan.parent_plan_id === null ? values : neutralizeScenarioRow('spending', values, overridden);
}

/**
 * One budget item's fate in a plan. The item must be an expense item the Spending tab lists (not
 * archived), as the bulk change requires: else 400 INVALID_REFERENCE (another ledger's or none is 404).
 */
export async function putSpendingItem(planUuid: string, budgetItemUuid: string, input: RetirementSpendingItemPutBody, userId: number) {
  const { if_updated_at: ifUpdatedAt, ...sent } = input;
  const body = await withAccountId(sent);
  const plan = await lockedPlan(planUuid);
  const item = await getDb()
    .selectFrom('budget_items as bi')
    .leftJoin('categories as c', 'c.id', 'bi.category_id')
    .leftJoin('categories as p1', 'p1.id', 'c.parent_id')
    .leftJoin('categories as p2', 'p2.id', 'p1.parent_id')
    .leftJoin('categories as p3', 'p3.id', 'p2.parent_id')
    .select(['bi.id', 'bi.expense_type', 'bi.status', CATEGORY_NAME_BELOW_TOP.as('category_name'), CATEGORY_TOP_NAME.as('parent_category_name')])
    .where('bi.uuid', '=', budgetItemUuid)
    .forKeyShare('bi')
    .executeTakeFirst();
  if (!item) throw budgetItemNotFound();
  if (!(SPENDING_ITEM_TYPES as readonly (string | null)[]).includes(item.expense_type) || item.status === budgetItemStatus.enum.archived) throw notAnExpenseItem();
  const rowOf = (planId: number) => spendingQuery().where('r.plan_id', '=', planId).where('r.budget_item_id', '=', item.id).executeTakeFirst();
  const loans = await loanAccountsOfItems([item.id], await appToday());
  const defaults = defaultSpendingValues(item, loans.get(item.id) ?? null);
  const { basis, overridden, own } = await rowBasis('spending', plan, rowOf, defaults);
  refuseStale('spending fate', own, ifUpdatedAt);
  if (nothingToStore('spending', plan, own, basis, body)) return readsAs(basis, { budget_item_uuid: budgetItemUuid });
  const values = overlay<SpendingValues>(pick(defaults, basis), withClearedFields(body));
  const problem = spendingItemProblem(values);
  if (problem) throw invalidRow(problem);
  await refuseMissing({ milestone_person_id: values.milestone_person_id });
  const overriddenAfter = plan.parent_plan_id === null ? [] : overriddenFieldsAfter('spending', overridden, sentKeys(body));
  const row = { ...storedSpending(plan, values, overriddenAfter), overridden_fields: overriddenAfter };
  await getDb()
    .insertInto('retirement_spending_items')
    .values({ plan_id: plan.id, budget_item_id: item.id, ...row, created_by_user_id: userId, updated_by_user_id: userId })
    .onConflict((oc) => oc.columns(['tenant_id', 'plan_id', 'budget_item_id']).doUpdateSet({ ...row, updated_by_user_id: userId }))
    .execute();
  // Answered as the plan reads it: a scenario's row with the base's fields it doesn't override.
  const written = present(await rowOf(plan.id), 'the row just written');
  return rowAnswer(plan.parent_plan_id === null ? written : { ...written, ...pick(defaults, values) });
}

/**
 * Remove a plan's fate for a budget item (a base plan's: the default fate again; a scenario's: the
 * base's), or with `fields`, take only those fields of a scenario's row back to the base's: the
 * person-naming fields it no longer overrides stored neutral (neutralizeScenarioRow), and a row
 * that then overrides nothing removed.
 */
export async function deleteSpendingItem(planUuid: string, budgetItemUuid: string, fields?: readonly string[]): Promise<void> {
  const plan = await lockedPlan(planUuid);
  const item = await getDb().selectFrom('budget_items').select('id').where('uuid', '=', budgetItemUuid).executeTakeFirst();
  if (!item) throw budgetItemNotFound();
  if (fields !== undefined) {
    if (plan.parent_plan_id === null) throw fieldsOnBase();
    const own = await spendingQuery().where('r.plan_id', '=', plan.id).where('r.budget_item_id', '=', item.id).executeTakeFirst();
    if (!own) throw planRowNotFound('spending item');
    const after = overridesAfterReset('spending', plan, own.overridden_fields, fields);
    if (after.length === 0) {
      await getDb().deleteFrom('retirement_spending_items').where('id', '=', own.id).execute();
    } else {
      const values = Object.fromEntries(SPENDING_FIELDS.map((f) => [f, own[f]])) as unknown as SpendingValues;
      await getDb()
        .updateTable('retirement_spending_items')
        .set({ ...neutralizeScenarioRow('spending', values, after), overridden_fields: after })
        .where('id', '=', own.id)
        .execute();
    }
    logger.info({ planId: plan.id, budgetItemId: item.id, fields: fields.length }, 'Retirement spending fate fields back to the base');
    return;
  }
  const deleted = await getDb().deleteFrom('retirement_spending_items').where('plan_id', '=', plan.id).where('budget_item_id', '=', item.id).executeTakeFirst();
  if (deleted.numDeletedRows === 0n) throw planRowNotFound('spending item');
  logger.info({ planId: plan.id, budgetItemId: item.id }, 'Retirement spending fate removed');
}

/**
 * The expense items named, for a bulk change of their fates: each must be an expense item of this
 * ledger the Spending tab lists (not archived), or the request is 400 INVALID_REFERENCE before
 * anything is written. Held FOR KEY SHARE in id order, as the single PUT holds its item.
 */
async function bulkExpenseItems(uuids: readonly string[]) {
  const wanted = [...new Set(uuids.map((uuid) => uuid.toLowerCase()))];
  const items = await getDb()
    .selectFrom('budget_items as bi')
    .leftJoin('categories as c', 'c.id', 'bi.category_id')
    .leftJoin('categories as p1', 'p1.id', 'c.parent_id')
    .leftJoin('categories as p2', 'p2.id', 'p1.parent_id')
    .leftJoin('categories as p3', 'p3.id', 'p2.parent_id')
    .select(['bi.id', 'bi.uuid', CATEGORY_NAME_BELOW_TOP.as('category_name'), CATEGORY_TOP_NAME.as('parent_category_name')])
    .where('bi.uuid', 'in', wanted)
    .where('bi.expense_type', 'in', [...SPENDING_ITEM_TYPES])
    .where((eb) => eb.or([eb('bi.status', 'is', null), eb('bi.status', '!=', budgetItemStatus.enum.archived)]))
    .orderBy('bi.id')
    .forKeyShare('bi')
    .execute();
  if (items.length !== wanted.length) throw invalidReferenceNamed('budget_item_uuids', 'Every item must be an expense item of this tenant that isn’t archived.');
  return items;
}

/**
 * One fate for several budget items (the Spending tab's selection, the MCP tool), all or none, in
 * the request's transaction. Each item's row is worked out as putSpendingItem works it (the body
 * laid over its row, or the base's in a scenario, with the fields a fate no longer takes cleared)
 * and checked whole; the first that can't be saved refuses the lot, naming the item. In a scenario
 * only the fields sent join each row's overrides. The schema requires a field, so every item gets
 * a row.
 */
export async function putSpendingItems(planUuid: string, input: RetirementSpendingBulkBody, userId: number): Promise<RetirementSpendingBulkResult> {
  const { budget_item_uuids: uuids, ...sent } = input;
  const plan = await lockedPlan(planUuid);
  const body = await withAccountId(sent);
  const items = await bulkExpenseItems(uuids);
  const planIds = plan.parent_plan_id === null ? [plan.id] : [plan.id, plan.parent_plan_id];
  const existing = await spendingQuery()
    .where('r.plan_id', 'in', planIds)
    .where('r.budget_item_id', 'in', items.map((item) => item.id))
    .execute();
  const rowAt = new Map(existing.map((row) => [`${row.plan_id}:${row.budget_item_id}`, row]));
  const cleared = withClearedFields(body);

  const rows = [];
  const loans = await loanAccountsOfItems(items.map((item) => item.id), await appToday());
  for (const item of items) {
    const defaults = defaultSpendingValues(item, loans.get(item.id) ?? null);
    const { basis, overridden } = await rowBasis('spending', plan, async (planId) => rowAt.get(`${planId}:${item.id}`), defaults);
    const values = overlay<SpendingValues>(pick(defaults, basis), cleared);
    const problem = spendingItemProblem(values);
    if (problem) throw invalidRowOfItem(problem, item.uuid);
    const overriddenAfter = plan.parent_plan_id === null ? [] : overriddenFieldsAfter('spending', overridden, sentKeys(body));
    rows.push({ budget_item_id: item.id, ...storedSpending(plan, values, overriddenAfter), overridden_fields: overriddenAfter });
  }
  // A person the body names must be this ledger's (one a row keeps is: its key says so).
  if (body.milestone_person_id !== undefined && body.milestone_person_id !== null) await refuseMissing({ milestone_person_id: body.milestone_person_id });
  for (const row of rows) {
    const { budget_item_id: _item, ...set } = row;
    await getDb()
      .insertInto('retirement_spending_items')
      .values({ plan_id: plan.id, ...row, created_by_user_id: userId, updated_by_user_id: userId })
      .onConflict((oc) => oc.columns(['tenant_id', 'plan_id', 'budget_item_id']).doUpdateSet({ ...set, updated_by_user_id: userId }))
      .execute();
  }
  logger.info({ planId: plan.id, items: rows.length }, 'Retirement spending fates set in bulk');
  return { saved: rows.length };
}

/**
 * The plan's rows for several budget items removed, all or none (a base plan's: back to the
 * default fate; a scenario's: back to the base's). The items are checked as for the bulk PUT; one
 * the plan has no row for is counted unchanged.
 */
export async function resetSpendingItems(planUuid: string, uuids: readonly string[]): Promise<RetirementSpendingBulkResetResult> {
  const plan = await lockedPlan(planUuid);
  const items = await bulkExpenseItems(uuids);
  const deleted = await getDb()
    .deleteFrom('retirement_spending_items')
    .where('plan_id', '=', plan.id)
    .where('budget_item_id', 'in', items.map((item) => item.id))
    .executeTakeFirst();
  const reset = Number(deleted.numDeletedRows);
  logger.info({ planId: plan.id, items: items.length, reset }, 'Retirement spending fates reset in bulk');
  return { reset, unchanged: items.length - reset };
}

// ---------------------------------------------------------------------------
// A plan's cash flows.

const CASH_FLOW_FIELDS = [
  'name',
  'direction',
  'kind',
  'amount',
  'frequency',
  'every_n_years',
  'start_kind',
  'start_person_id',
  'start_age_years',
  'start_date',
  'end_kind',
  'end_person_id',
  'end_age_years',
  'end_date',
  'inflation_class',
  'cola_percent',
  'essential',
  'owner_person_id',
  'taxable',
  'survivor_percent',
  'excluded',
] as const;

function cashFlowQuery() {
  return getDb()
    .selectFrom('retirement_cash_flows as f')
    .leftJoin('retirement_cash_flows as o', 'o.id', 'f.overrides_cash_flow_id')
    .select(['f.id', 'f.uuid', 'f.plan_id', ...CASH_FLOW_FIELDS.map((c) => `f.${c}` as const), 'f.overrides_cash_flow_id', 'o.uuid as overrides_cash_flow_uuid', 'f.overridden_fields', 'f.created_at', 'f.updated_at']);
}

export type CashFlowRow = Awaited<ReturnType<typeof cashFlowsOf>>[number];

export function cashFlowsOf(planIds: number[]) {
  return planIds.length === 0 ? Promise.resolve([]) : cashFlowQuery().where('f.plan_id', 'in', planIds).orderBy('f.id').execute();
}

/**
 * A plan's own cash flows. A scenario's change of a base flow is answered as it reads: the base
 * flow as it now stands with the change's overridden_fields on it (the stored row's other fields
 * are only what it was written with).
 */
export async function listCashFlows(planUuid: string) {
  const plan = await planByUuid(planUuid);
  const flows = await cashFlowsOf([plan.id]);
  if (plan.parent_plan_id === null) return { cash_flows: flows.map(cashFlowAnswer) };
  const baseById = new Map((await cashFlowsOf([plan.parent_plan_id])).map((f) => [f.id, f]));
  return {
    cash_flows: flows.map((f) => {
      const base = f.overrides_cash_flow_id === null ? undefined : baseById.get(f.overrides_cash_flow_id);
      return cashFlowAnswer(base ? layScenarioRow('cash_flows', base, f) : f);
    }),
  };
}

/** A flow just written, as it reads (a scenario's change laid over its base flow), for the answer. */
async function flowAsRead(flowId: number) {
  const flow = await cashFlowQuery().where('f.id', '=', flowId).executeTakeFirstOrThrow();
  if (flow.overrides_cash_flow_id === null) return cashFlowAnswer(flow);
  const base = await cashFlowQuery().where('f.id', '=', flow.overrides_cash_flow_id).executeTakeFirst();
  return cashFlowAnswer(base ? layScenarioRow('cash_flows', base, flow) : flow);
}

/**
 * A flow's columns as stored: a scenario's change of a base flow with its person-naming groups it
 * doesn't override neutral (neutralizeScenarioRow; they are never read); the base's and a
 * scenario's own additions as they are. (A removal's overridden fields are kept, so taking the
 * removal back restores the change; a person they name doesn't stop a delete: personUses.)
 */
function storedFlow<V extends CashFlowValues>(overridesId: number | null, values: V, overridden: readonly string[]): V {
  return overridesId === null ? values : neutralizeScenarioRow('cash_flows', values, overridden);
}

async function cashFlowOfPlan(planId: number, flowUuid: string) {
  const flow = await cashFlowQuery().where('f.uuid', '=', flowUuid).where('f.plan_id', '=', planId).executeTakeFirst();
  if (!flow) throw cashFlowNotFound();
  return flow;
}

type FlowReferences = { start_person_id: number | null; end_person_id: number | null; owner_person_id: number | null };

/** A flow's person references, refused when they name no person of this ledger. */
async function refuseMissingPeople(row: FlowReferences): Promise<void> {
  await refuseMissing({ start_person_id: row.start_person_id, end_person_id: row.end_person_id, owner_person_id: row.owner_person_id });
}

/** The new flow's whole row, checked: the database's checks said for people, and its person references. */
async function checkedCashFlow<T extends Parameters<typeof cashFlowProblem>[0] & FlowReferences>(row: T): Promise<T> {
  const problem = cashFlowProblem(row);
  if (problem) throw invalidRow(problem);
  await refuseMissingPeople(row);
  return row;
}

const NEW_FLOW_REQUIRED = ['name', 'direction', 'kind', 'amount', 'frequency'] as const;

/**
 * Add a cash flow. In a scenario, `overrides_cash_flow_id` names a base flow the new row replaces
 * (its omitted fields the base flow's) or, with `excluded`, removes; one scenario row per base flow.
 */
export async function createCashFlow(planUuid: string, body: RetirementCashFlowCreateInput, userId: number) {
  const plan = await lockedPlan(planUuid);
  const { overrides_cash_flow_id: overridesId, ...fields } = body;
  const isScenario = plan.parent_plan_id !== null;
  const { count } = await getDb().selectFrom('retirement_cash_flows').select((eb) => eb.fn.countAll<string>().as('count')).where('plan_id', '=', plan.id).executeTakeFirstOrThrow();
  const limit = RETIREMENT_LIMITS.cash_flows_per_plan;
  if (Number(count) >= limit) throw limitReached('CASH_FLOW_LIMIT', `A plan has at most ${limit} cash flows (a scenario’s changes count). Delete one it no longer needs first.`, limit);
  let basis: Record<string, unknown>;
  let overridden: string[] = [];
  if (overridesId !== undefined && overridesId !== null) {
    if (!isScenario) throw notAScenario('overrides_cash_flow_id');
    await refuseMissing({ overrides_cash_flow_id: overridesId });
    const base = await cashFlowQuery().where('f.id', '=', overridesId).where('f.plan_id', '=', plan.parent_plan_id).executeTakeFirst();
    if (!base) throw overrideNotOfBase();
    const taken = await getDb().selectFrom('retirement_cash_flows').select('id').where('plan_id', '=', plan.id).where('overrides_cash_flow_id', '=', overridesId).executeTakeFirst();
    if (taken) throw overrideExists();
    basis = Object.fromEntries(CASH_FLOW_FIELDS.map((c) => [c, base[c]]));
    basis.excluded = false;
    overridden = overriddenFieldsAfter('cash_flows', [], sentKeys(fields));
  } else {
    if (fields.excluded === true) throw invalidRow({ field: 'excluded', message: 'excluded removes a base flow: give overrides_cash_flow_id.' });
    for (const field of NEW_FLOW_REQUIRED) if (fields[field] === undefined) throw cashFlowFieldMissing(field);
    basis = {
      every_n_years: null,
      start_kind: cashFlowStartKind.enum.now,
      start_person_id: null,
      start_age_years: null,
      start_date: null,
      end_kind: cashFlowEndKind.enum.never,
      end_person_id: null,
      end_age_years: null,
      end_date: null,
      inflation_class: inflationClass.enum.general,
      cola_percent: null,
      essential: true,
      owner_person_id: null,
      taxable: true,
      survivor_percent: null,
      excluded: false,
    };
  }
  const row = await checkedCashFlow(overlay(basis as CashFlowValues, fields));
  // A pension or annuity pays something: checked when the write sends its kind or amount.
  if (fields.kind !== undefined || fields.amount !== undefined) {
    const amountProblem = cashFlowAmountProblem(row);
    if (amountProblem) throw invalidRow(amountProblem);
  }
  try {
    const { id } = await getDb()
      .insertInto('retirement_cash_flows')
      .values({
        ...storedFlow(overridesId ?? null, row, overridden),
        plan_id: plan.id,
        overrides_cash_flow_id: overridesId ?? null,
        overridden_fields: overridden,
        created_by_user_id: userId,
        updated_by_user_id: userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return await flowAsRead(id);
  } catch (err) {
    // Two overrides of one base flow at once: the second meets the unique key.
    if (violates(err, 'unique', 'retirement_cash_flows_plan_override_key')) throw overrideExists();
    throw err;
  }
}

/** The columns a cash flow's insert or update writes. */
type CashFlowValues = {
  name: string;
  direction: string;
  kind: string;
  amount: string | number;
  frequency: string;
  every_n_years: number | null;
  start_kind: string;
  start_person_id: number | null;
  start_age_years: number | null;
  start_date: string | null;
  end_kind: string;
  end_person_id: number | null;
  end_age_years: number | null;
  end_date: string | null;
  inflation_class: string;
  cola_percent: string | number | null;
  essential: boolean;
  owner_person_id: number | null;
  taxable: boolean;
  survivor_percent: string | number | null;
  excluded: boolean;
};

export async function updateCashFlow(planUuid: string, flowUuid: string, input: RetirementCashFlowUpdateInput, userId: number) {
  const { if_updated_at: ifUpdatedAt, ...body } = input;
  const plan = await lockedPlan(planUuid);
  const flow = await cashFlowOfPlan(plan.id, flowUuid);
  refuseStale('cash flow', flow, ifUpdatedAt);
  if (body.excluded === true && flow.overrides_cash_flow_id === null) {
    throw plan.parent_plan_id === null ? notAScenario('excluded') : invalidRow({ field: 'excluded', message: 'Only a change of a base flow can remove it: this flow is the scenario\'s own.' });
  }
  // A scenario's change of a base flow: the base flow as it stands with the change's overrides on it.
  let merged: Record<string, unknown> = flow;
  let overridden: string[] = [];
  if (flow.overrides_cash_flow_id !== null) {
    const base = await cashFlowQuery().where('f.id', '=', flow.overrides_cash_flow_id).executeTakeFirst();
    merged = base ? layScenarioRow('cash_flows', base, flow) : flow;
    overridden = overriddenFieldsAfter('cash_flows', flow.overridden_fields, sentKeys(body));
  }
  const current = Object.fromEntries(CASH_FLOW_FIELDS.map((c) => [c, merged[c]])) as CashFlowValues;
  const effective = overlay(current, body);
  let row = effective;
  const problem = cashFlowProblem(effective);
  if (problem) {
    // A scenario's change the base has since moved under (the base's start past the change's end,
    // say) is left out of the model with a warning; a write that doesn't send what the problem
    // rests on is no cause of it, and is taken, the row's own columns kept as they pass the checks.
    if (flow.overrides_cash_flow_id === null || problemTouches('cash_flows', problem, sentKeys(body))) throw invalidRow(problem);
    row = overlay(Object.fromEntries(CASH_FLOW_FIELDS.map((c) => [c, flow[c]])) as CashFlowValues, body);
    if (cashFlowProblem(row)) throw invalidRow(problem);
  }
  if (body.kind !== undefined || body.amount !== undefined) {
    const amountProblem = cashFlowAmountProblem(effective);
    if (amountProblem) throw invalidRow(amountProblem);
  }
  await refuseMissingPeople(row);
  await getDb()
    .updateTable('retirement_cash_flows')
    .set({ ...storedFlow(flow.overrides_cash_flow_id, row, overridden), overridden_fields: overridden, updated_by_user_id: userId })
    .where('id', '=', flow.id)
    .execute();
  return flowAsRead(flow.id);
}

/**
 * Delete a flow. A base flow's scenario changes go with it; a scenario's change, deleted, brings the
 * base flow back. With `fields`, a scenario's change of a base flow takes only those fields back to
 * the base flow's (each with its group; the person-naming ones it no longer overrides stored
 * neutral); a change that then changes nothing is deleted, bringing the base flow back, and a
 * removal (excluded) stays one. Refused (400) when the result no longer fits together because of
 * what was reset, and for a base plan's flow (NOT_A_SCENARIO) or a scenario's own (NO_BASE_ROW).
 */
export async function deleteCashFlow(planUuid: string, flowUuid: string, fields?: readonly string[]): Promise<void> {
  const plan = await lockedPlan(planUuid);
  const flow = await cashFlowOfPlan(plan.id, flowUuid);
  if (fields !== undefined) {
    if (plan.parent_plan_id === null) throw fieldsOnBase();
    if (flow.overrides_cash_flow_id === null) throw fieldsOnAddition();
    const after = overridesAfterReset('cash_flows', plan, flow.overridden_fields, fields);
    if (after.length === 0 && !flow.excluded) {
      await getDb().deleteFrom('retirement_cash_flows').where('id', '=', flow.id).execute();
    } else {
      const base = await cashFlowQuery().where('f.id', '=', flow.overrides_cash_flow_id).executeTakeFirst();
      if (base && !flow.excluded) {
        const problem = cashFlowProblem(layScenarioRow('cash_flows', base, { ...flow, overridden_fields: after }));
        const reset = flow.overridden_fields.filter((f) => !after.includes(f));
        if (problem && problemTouches('cash_flows', problem, reset)) throw invalidRow(problem);
      }
      const values = Object.fromEntries(CASH_FLOW_FIELDS.map((c) => [c, flow[c]])) as CashFlowValues;
      await getDb()
        .updateTable('retirement_cash_flows')
        .set({ ...storedFlow(flow.overrides_cash_flow_id, values, after), overridden_fields: after })
        .where('id', '=', flow.id)
        .execute();
    }
    logger.info({ planId: plan.id, cashFlowId: flow.id, fields: fields.length }, 'Retirement cash flow fields back to the base');
    return;
  }
  await getDb().deleteFrom('retirement_cash_flows').where('id', '=', flow.id).execute();
  logger.info({ planId: plan.id, cashFlowId: flow.id }, 'Retirement cash flow deleted');
}

/** The start or end a bulk change sends: a start_kind or end_kind without the rest of its group clears the rest. */
function withClearedTiming(changes: RetirementCashFlowUpdateInput): RetirementCashFlowUpdateInput {
  const out = { ...changes };
  for (const prefix of ['start', 'end'] as const) {
    if (changes[`${prefix}_kind`] === undefined) continue;
    for (const field of [`${prefix}_person_id`, `${prefix}_age_years`, `${prefix}_date`] as const) {
      if (changes[field] === undefined) out[field] = null;
    }
  }
  return out;
}

/**
 * Several of a plan's cash flows at once, all or none, in the request's transaction (see
 * retirementCashFlowsBulkBodySchema): each uuid names one of the plan's own flows or, in a
 * scenario, one of the base's. `delete`: a base plan's flow is deleted; a scenario's own addition
 * is deleted, and a base flow (or the scenario's change of one) is left out of the scenario, as the
 * page's Remove does. `update`: the start or end sent, each flow written as updateCashFlow writes it
 * (a base flow in a scenario gets a change of its own, or its change is updated). The first that
 * can't be changed refuses the lot, naming it.
 */
export async function bulkCashFlows(planUuid: string, input: RetirementCashFlowsBulkBody, userId: number): Promise<RetirementCashFlowsBulkResult> {
  const plan = await lockedPlan(planUuid);
  const own = await cashFlowsOf([plan.id]);
  const base = plan.parent_plan_id === null ? [] : await cashFlowsOf([plan.parent_plan_id]);
  const ownOf = new Map(own.map((f) => [f.uuid, f]));
  const baseOf = new Map(base.map((f) => [f.uuid, f]));
  const uuids = input.flow_uuids.map((u) => u.toLowerCase());
  if (uuids.some((uuid) => !ownOf.has(uuid) && !baseOf.has(uuid))) {
    throw invalidReferenceNamed('flow_uuids', 'Every flow_uuids entry must be a cash flow of this plan (or, in a scenario, of its base plan).');
  }
  const changes = input.action === 'update' ? withClearedTiming(input.changes) : null;
  for (const uuid of uuids) {
    try {
      const mine = ownOf.get(uuid);
      // A base flow in a scenario: the scenario's change of it, if it has one.
      const baseFlow = baseOf.get(uuid);
      const change = mine ?? (baseFlow ? own.find((f) => f.overrides_cash_flow_id === baseFlow.id) : undefined);
      if (changes === null) {
        if (plan.parent_plan_id === null || (mine && mine.overrides_cash_flow_id === null)) await deleteCashFlow(planUuid, uuid);
        else if (change) {
          if (!change.excluded) await updateCashFlow(planUuid, change.uuid, { excluded: true }, userId);
        } else if (baseFlow) await createCashFlow(planUuid, { overrides_cash_flow_id: baseFlow.id, excluded: true }, userId);
      } else if (change) {
        await updateCashFlow(planUuid, change.uuid, changes, userId);
      } else if (baseFlow) {
        await createCashFlow(planUuid, { ...changes, overrides_cash_flow_id: baseFlow.id }, userId);
      }
    } catch (err) {
      throw ofBulkRow(err, 'cash_flow_uuid', uuid);
    }
  }
  logger.info({ planId: plan.id, flows: uuids.length, action: input.action }, 'Retirement cash flows changed in bulk');
  return { changed: uuids.length };
}
