import { sql } from 'kysely';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  budgetExpenseType,
  budgetItemStatus,
  cashFlowEndKind,
  employerContributionTreatment,
  taxTreatment,
  type TaxSplit,
  cashFlowProblem,
  cashFlowStartKind,
  inflationClass,
  spendingAmountBasis,
  spendingFate,
  defaultAccountIncluded,
  defaultSpendingFate,
  householdRelationship,
  mergeRetirementSettings,
  layScenarioRow,
  overriddenFieldsAfter,
  phasesProblem,
  problemTouches,
  type ScenarioRowKind,
  retirementPlanSettingsPatchSchema,
  retirementPlanSettingsSchema,
  spendingItemProblem,
  type RetirementAccountSettingsBody,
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
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { present } from '../../utils/present.js';
import { createLogger } from '../../utils/logger.js';
import { errorCode, errorConstraint } from '../../utils/errors.js';
import { firstMissingReference, type TenantReferenceField } from '../tenantReferences.js';
import {
  accountNotFound,
  basePlanExists,
  budgetItemNotFound,
  cashFlowFieldMissing,
  cashFlowNotFound,
  invalidReference,
  invalidReferenceNamed,
  invalidRow,
  invalidRowOfItem,
  notAScenario,
  overrideExists,
  overrideNotOfBase,
  planNotFound,
  planRowNotFound,
  scenarioOfScenario,
} from './RetirementError.js';
import { personByUuid } from './HouseholdPeopleService.js';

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

/** A retirement age a plan's person starts with when nothing says otherwise: 67, full retirement age for most. */
export const DEFAULT_RETIREMENT_AGE_MONTHS = 67 * 12;

/** The relationships the base plan starts with: the household's adults. */
const PLAN_RELATIONSHIPS = [householdRelationship.enum.self, householdRelationship.enum.spouse, householdRelationship.enum.partner];

/** The body's keys whose value isn't undefined. */
function defined<T extends object>(body: T): Partial<T> {
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** `basis` with the body's sent fields over it. */
function overlay<B extends object>(basis: B, body: { [K in keyof B]?: B[K] | undefined }): B {
  return { ...basis, ...(defined(body) as Partial<B>) };
}

const asJson = (value: object): string => JSON.stringify(value);

/** The body's sent keys (those not undefined). */
const sentKeys = (body: object): string[] => Object.keys(defined(body));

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
  if ('id' in basis) return basis;
  return { id: null, uuid: null, ...identity, ...basis, overridden_fields: [], created_at: null, updated_at: null };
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

/** A plan as the API answers it. */
function planAnswer(plan: Awaited<ReturnType<typeof planByUuid>>) {
  const { parent_plan_id: _parent, ...rest } = plan;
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
  if (input.parent_plan_uuid) {
    const parent = await getDb()
      .selectFrom('retirement_plans')
      .select(['id', 'parent_plan_id'])
      .where('uuid', '=', input.parent_plan_uuid)
      .forKeyShare()
      .executeTakeFirst();
    if (!parent) throw invalidReferenceNamed('parent_plan_uuid', 'parent_plan_uuid does not name a retirement plan in this tenant');
    if (parent.parent_plan_id !== null) throw scenarioOfScenario();
    parentId = parent.id;
  } else {
    const existing = await getDb().selectFrom('retirement_plans').select('id').where('parent_plan_id', 'is', null).executeTakeFirst();
    if (existing) throw basePlanExists();
  }

  let created: { id: number; uuid: string };
  try {
    created = await getDb()
      .insertInto('retirement_plans')
      .values({
        name: input.name,
        parent_plan_id: parentId,
        notes: input.notes ?? null,
        // The base holds a whole settings document; a scenario only what it changes.
        settings: asJson(parentId === null ? DEFAULT_RETIREMENT_SETTINGS : {}),
        created_by_user_id: userId,
        updated_by_user_id: userId,
      })
      .returning(['id', 'uuid'])
      .executeTakeFirstOrThrow();
  } catch (err) {
    if (errorCode(err) === '23505' && errorConstraint(err) === 'retirement_plans_one_base_key') throw basePlanExists();
    throw err;
  }

  if (parentId === null) {
    await sql`
      INSERT INTO retirement_plan_people (plan_id, person_id, retirement_age_months, created_by_user_id, updated_by_user_id)
      SELECT ${created.id}, hp.id, ${DEFAULT_RETIREMENT_AGE_MONTHS}, ${userId}, ${userId}
        FROM household_people hp
       WHERE hp.relationship = ANY(${PLAN_RELATIONSHIPS}::text[])
       ORDER BY hp.sort_order, hp.birth_date, hp.id
       -- Held until the rows are written, so a person deleted at the same time isn't half-referenced.
       FOR KEY SHARE OF hp
    `.execute(getDb());
  }
  logger.info({ planId: created.id, scenario: parentId !== null }, 'Retirement plan created');
  return planAnswer(await planByUuid(created.uuid));
}

/**
 * The settings document to store: a base's whole (defaults filled in), a scenario's as sent. Either
 * is checked whole (a scenario's merged over its base's): slow-go must start before no-go, else 400.
 */
async function storedSettings(plan: { parent_plan_id: number | null }, patch: RetirementPlanSettingsPatch): Promise<object> {
  if (plan.parent_plan_id === null) {
    const whole = retirementPlanSettingsSchema.safeParse(patch);
    if (!whole.success) throw invalidRow({ field: 'settings.phases.slow_go_age', message: whole.error.issues[0]?.message ?? 'The settings do not fit together.' });
    return whole.data;
  }
  const base = await getDb().selectFrom('retirement_plans').select('settings').where('id', '=', plan.parent_plan_id).executeTakeFirstOrThrow();
  const baseRead = retirementPlanSettingsPatchSchema.safeParse(base.settings ?? {});
  const merged = mergeRetirementSettings(DEFAULT_RETIREMENT_SETTINGS, baseRead.success ? baseRead.data : {}, patch);
  const problem = phasesProblem(merged);
  if (problem) throw invalidRow({ field: 'settings.phases.slow_go_age', message: problem });
  return patch;
}

export async function updatePlan(uuid: string, input: RetirementPlanUpdateInput, userId: number) {
  const plan = await planByUuid(uuid);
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

/** Delete a plan; the base's scenarios go with it (the page confirms first). */
export async function deletePlan(uuid: string): Promise<void> {
  const plan = await planByUuid(uuid);
  await getDb().deleteFrom('retirement_plans').where('id', '=', plan.id).execute();
  logger.info({ planId: plan.id }, 'Retirement plan deleted');
}

// ---------------------------------------------------------------------------
// A plan's people.

type Amount = string | number;

interface PlanPersonValues {
  retirement_age_months: number | null;
  annual_salary: Amount;
  salary_growth_percent: Amount;
  ss_benefit_at_fra: Amount | null;
  ss_claim_age_months: number | null;
  planning_age_years: number;
  death_age_years: number | null;
}

interface AccountSettingsValues {
  included: boolean;
  annual_contribution: Amount;
  annual_employer_contribution: Amount;
  contribution_split: TaxSplit | null;
  employer_contribution_treatment: string;
  expected_return_percent: Amount | null;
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
}

const PLAN_PERSON_FIELDS = ['retirement_age_months', 'annual_salary', 'salary_growth_percent', 'ss_benefit_at_fra', 'ss_claim_age_months', 'planning_age_years', 'death_age_years'] as const;

/** A plan person's fields when no row says otherwise (a person a scenario adds that the base doesn't model). */
export function defaultPlanPerson(): PlanPersonValues {
  return {
    retirement_age_months: DEFAULT_RETIREMENT_AGE_MONTHS,
    annual_salary: '0.00',
    salary_growth_percent: '0.000',
    ss_benefit_at_fra: null,
    ss_claim_age_months: null,
    planning_age_years: 95,
    death_age_years: null,
  };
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

export async function putPlanPerson(planUuid: string, personUuid: string, body: RetirementPlanPersonBody, userId: number) {
  const plan = await planByUuid(planUuid);
  const person = await personByUuid(personUuid, { reference: true });
  const rowOf = (planId: number) => planPeopleQuery().where('r.plan_id', '=', planId).where('r.person_id', '=', person.id).executeTakeFirst();
  const defaults = defaultPlanPerson();
  const { basis, overridden, own } = await rowBasis('people', plan, rowOf, defaults);
  if (nothingToStore('people', plan, own, basis, body)) return readsAs(basis, { plan_id: plan.id, person_id: person.id, person_uuid: personUuid });
  const values = overlay<PlanPersonValues>(pick(defaults, basis), body);
  const row = { ...values, overridden_fields: plan.parent_plan_id === null ? [] : overriddenFieldsAfter('people', overridden, sentKeys(body)) };
  await getDb()
    .insertInto('retirement_plan_people')
    .values({ plan_id: plan.id, person_id: person.id, ...row, created_by_user_id: userId, updated_by_user_id: userId })
    .onConflict((oc) => oc.columns(['tenant_id', 'plan_id', 'person_id']).doUpdateSet({ ...row, updated_by_user_id: userId }))
    .execute();
  return present(await rowOf(plan.id), 'the row just written');
}

export async function deletePlanPerson(planUuid: string, personUuid: string): Promise<void> {
  const plan = await planByUuid(planUuid);
  const person = await personByUuid(personUuid);
  const deleted = await getDb().deleteFrom('retirement_plan_people').where('plan_id', '=', plan.id).where('person_id', '=', person.id).executeTakeFirst();
  if (deleted.numDeletedRows === 0n) throw planRowNotFound('person');
}

// ---------------------------------------------------------------------------
// A plan's accounts.

const ACCOUNT_SETTING_FIELDS = [
  'included',
  'annual_contribution',
  'annual_employer_contribution',
  'contribution_split',
  'employer_contribution_treatment',
  'expected_return_percent',
] as const;

/** An account's plan settings when no row says otherwise. */
export function defaultAccountSettings(account: Parameters<typeof defaultAccountIncluded>[0]): AccountSettingsValues {
  return {
    included: defaultAccountIncluded(account),
    annual_contribution: '0.00',
    annual_employer_contribution: '0.00',
    contribution_split: null,
    employer_contribution_treatment: employerContributionTreatment.enum.traditional,
    expected_return_percent: null,
  };
}

function accountSettingsQuery() {
  return getDb()
    .selectFrom('retirement_account_settings as r')
    .innerJoin('accounts as a', 'a.id', 'r.account_id')
    .select(['r.id', 'r.uuid', 'r.plan_id', 'r.account_id', 'a.uuid as account_uuid', ...ACCOUNT_SETTING_FIELDS.map((f) => `r.${f}` as const), 'r.overridden_fields', 'r.created_at', 'r.updated_at']);
}

export function accountSettingsOf(planIds: number[]) {
  return planIds.length === 0 ? Promise.resolve([]) : accountSettingsQuery().where('r.plan_id', 'in', planIds).orderBy('r.id').execute();
}

export async function putAccountSettings(planUuid: string, accountUuid: string, body: RetirementAccountSettingsBody, userId: number) {
  const plan = await planByUuid(planUuid);
  const account = await getDb()
    .selectFrom('accounts')
    .select(['id', 'type', 'account_type', 'subtype', 'tax_treatment', 'close_account', 'hide_account'])
    .where('uuid', '=', accountUuid)
    .forKeyShare()
    .executeTakeFirst();
  if (!account) throw accountNotFound();
  const rowOf = (planId: number) => accountSettingsQuery().where('r.plan_id', '=', planId).where('r.account_id', '=', account.id).executeTakeFirst();
  const defaults = defaultAccountSettings({ ...account, tax_treatment: account.tax_treatment as Parameters<typeof defaultAccountIncluded>[0]['tax_treatment'] });
  const { basis, overridden, own } = await rowBasis('accounts', plan, rowOf as (planId: number) => Promise<(AccountSettingsValues & { overridden_fields: string[] }) | undefined>, defaults);
  if (nothingToStore('accounts', plan, own, basis, body)) return readsAs(basis, { plan_id: plan.id, account_id: account.id, account_uuid: accountUuid });
  const values = overlay<AccountSettingsValues>(pick(defaults, basis), body);
  // A split of the member's contribution is a mixed account's (its parts the schema has checked).
  // One sent for another account is refused; one stored from when the account was mixed is dropped.
  if (account.tax_treatment !== taxTreatment.enum.mixed) {
    if (body.contribution_split !== undefined && body.contribution_split !== null) {
      throw invalidRow({ field: 'contribution_split', message: 'A contribution split is only for a mixed account.' });
    }
    values.contribution_split = null;
  }
  const row = {
    ...values,
    contribution_split: values.contribution_split === null ? null : asJson(values.contribution_split),
    overridden_fields: plan.parent_plan_id === null ? [] : overriddenFieldsAfter('accounts', overridden, sentKeys(body)),
  };
  await getDb()
    .insertInto('retirement_account_settings')
    .values({ plan_id: plan.id, account_id: account.id, ...row, created_by_user_id: userId, updated_by_user_id: userId })
    .onConflict((oc) => oc.columns(['tenant_id', 'plan_id', 'account_id']).doUpdateSet({ ...row, updated_by_user_id: userId }))
    .execute();
  return present(await rowOf(plan.id), 'the row just written');
}

export async function deleteAccountSettings(planUuid: string, accountUuid: string): Promise<void> {
  const plan = await planByUuid(planUuid);
  const account = await getDb().selectFrom('accounts').select('id').where('uuid', '=', accountUuid).executeTakeFirst();
  if (!account) throw accountNotFound();
  const deleted = await getDb().deleteFrom('retirement_account_settings').where('plan_id', '=', plan.id).where('account_id', '=', account.id).executeTakeFirst();
  if (deleted.numDeletedRows === 0n) throw planRowNotFound('account');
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
] as const;

/** A budget item's plan fate when no row says otherwise (defaultSpendingFate, by its category's name). */
export function defaultSpendingValues(categoryName: string | null): SpendingValues {
  const fallback = defaultSpendingFate({ category_name: categoryName });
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
  };
}

function spendingQuery() {
  return getDb()
    .selectFrom('retirement_spending_items as r')
    .innerJoin('budget_items as bi', 'bi.id', 'r.budget_item_id')
    .select(['r.id', 'r.uuid', 'r.plan_id', 'r.budget_item_id', 'bi.uuid as budget_item_uuid', ...SPENDING_FIELDS.map((f) => `r.${f}` as const), 'r.overridden_fields', 'r.created_at', 'r.updated_at']);
}

export function spendingItemsOf(planIds: number[]) {
  return planIds.length === 0 ? Promise.resolve([]) : spendingQuery().where('r.plan_id', 'in', planIds).orderBy('r.id').execute();
}

/**
 * A fate or basis sent without the fields it no longer takes clears them: a row moved from
 * `changes` to `continues` drops its percent and milestone, one moved off `custom` its amount, so
 * a partial PUT needn't send the nulls.
 */
function withClearedFields(body: RetirementSpendingItemBody): RetirementSpendingItemBody {
  const out: RetirementSpendingItemBody = { ...body };
  if (body.fate !== undefined) {
    if (body.fate !== spendingFate.enum.changes && body.change_percent === undefined) out.change_percent = null;
    const atMilestone = body.fate === spendingFate.enum.changes || body.fate === spendingFate.enum.ends || body.fate === spendingFate.enum.starts;
    if (!atMilestone) {
      if (body.milestone_kind === undefined) out.milestone_kind = null;
      if (body.milestone_person_id === undefined) out.milestone_person_id = null;
      if (body.milestone_age_years === undefined) out.milestone_age_years = null;
      if (body.milestone_date === undefined) out.milestone_date = null;
    }
  }
  if (body.amount_basis !== undefined && body.amount_basis !== spendingAmountBasis.enum.custom && body.custom_monthly_amount === undefined) {
    out.custom_monthly_amount = null;
  }
  return out;
}

export async function putSpendingItem(planUuid: string, budgetItemUuid: string, body: RetirementSpendingItemBody, userId: number) {
  const plan = await planByUuid(planUuid);
  const item = await getDb()
    .selectFrom('budget_items as bi')
    .leftJoin('categories as c', 'c.id', 'bi.category_id')
    .select(['bi.id', 'c.name as category_name'])
    .where('bi.uuid', '=', budgetItemUuid)
    .forKeyShare('bi')
    .executeTakeFirst();
  if (!item) throw budgetItemNotFound();
  const rowOf = (planId: number) => spendingQuery().where('r.plan_id', '=', planId).where('r.budget_item_id', '=', item.id).executeTakeFirst();
  const defaults = defaultSpendingValues(item.category_name);
  const { basis, overridden, own } = await rowBasis('spending', plan, rowOf, defaults);
  if (nothingToStore('spending', plan, own, basis, body)) return readsAs(basis, { plan_id: plan.id, budget_item_id: item.id, budget_item_uuid: budgetItemUuid });
  const values = overlay<SpendingValues>(pick(defaults, basis), withClearedFields(body));
  const problem = spendingItemProblem(values);
  if (problem) throw invalidRow(problem);
  await refuseMissing({ milestone_person_id: values.milestone_person_id });
  const row = { ...values, overridden_fields: plan.parent_plan_id === null ? [] : overriddenFieldsAfter('spending', overridden, sentKeys(body)) };
  await getDb()
    .insertInto('retirement_spending_items')
    .values({ plan_id: plan.id, budget_item_id: item.id, ...row, created_by_user_id: userId, updated_by_user_id: userId })
    .onConflict((oc) => oc.columns(['tenant_id', 'plan_id', 'budget_item_id']).doUpdateSet({ ...row, updated_by_user_id: userId }))
    .execute();
  return present(await rowOf(plan.id), 'the row just written');
}

export async function deleteSpendingItem(planUuid: string, budgetItemUuid: string): Promise<void> {
  const plan = await planByUuid(planUuid);
  const item = await getDb().selectFrom('budget_items').select('id').where('uuid', '=', budgetItemUuid).executeTakeFirst();
  if (!item) throw budgetItemNotFound();
  const deleted = await getDb().deleteFrom('retirement_spending_items').where('plan_id', '=', plan.id).where('budget_item_id', '=', item.id).executeTakeFirst();
  if (deleted.numDeletedRows === 0n) throw planRowNotFound('spending item');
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
    .select(['bi.id', 'bi.uuid', 'c.name as category_name'])
    .where('bi.uuid', 'in', wanted)
    .where('bi.expense_type', '=', budgetExpenseType.enum.Expense)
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
  const { budget_item_uuids: uuids, ...body } = input;
  const plan = await planByUuid(planUuid);
  const items = await bulkExpenseItems(uuids);
  const planIds = plan.parent_plan_id === null ? [plan.id] : [plan.id, plan.parent_plan_id];
  const existing = await spendingQuery()
    .where('r.plan_id', 'in', planIds)
    .where('r.budget_item_id', 'in', items.map((item) => item.id))
    .execute();
  const rowAt = new Map(existing.map((row) => [`${row.plan_id}:${row.budget_item_id}`, row]));
  const cleared = withClearedFields(body);

  const rows = [];
  for (const item of items) {
    const defaults = defaultSpendingValues(item.category_name);
    const { basis, overridden } = await rowBasis('spending', plan, async (planId) => rowAt.get(`${planId}:${item.id}`), defaults);
    const values = overlay<SpendingValues>(pick(defaults, basis), cleared);
    const problem = spendingItemProblem(values);
    if (problem) throw invalidRowOfItem(problem, item.uuid);
    rows.push({
      budget_item_id: item.id,
      ...values,
      overridden_fields: plan.parent_plan_id === null ? [] : overriddenFieldsAfter('spending', overridden, sentKeys(body)),
    });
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
  const plan = await planByUuid(planUuid);
  const items = await bulkExpenseItems(uuids);
  const deleted = await getDb()
    .deleteFrom('retirement_spending_items')
    .where('plan_id', '=', plan.id)
    .where('budget_item_id', 'in', items.map((item) => item.id))
    .executeTakeFirst();
  const reset = Number(deleted.numDeletedRows);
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
  if (plan.parent_plan_id === null) return { cash_flows: flows };
  const baseById = new Map((await cashFlowsOf([plan.parent_plan_id])).map((f) => [f.id, f]));
  return {
    cash_flows: flows.map((f) => {
      const base = f.overrides_cash_flow_id === null ? undefined : baseById.get(f.overrides_cash_flow_id);
      return base ? layScenarioRow('cash_flows', base, f) : f;
    }),
  };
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
  const plan = await planByUuid(planUuid);
  const { overrides_cash_flow_id: overridesId, ...fields } = body;
  const isScenario = plan.parent_plan_id !== null;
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
  try {
    const { id } = await getDb()
      .insertInto('retirement_cash_flows')
      .values({ ...row, plan_id: plan.id, overrides_cash_flow_id: overridesId ?? null, overridden_fields: overridden, created_by_user_id: userId, updated_by_user_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    return await cashFlowQuery().where('f.id', '=', id).executeTakeFirstOrThrow();
  } catch (err) {
    // Two overrides of one base flow at once: the second meets the unique key.
    if (errorCode(err) === '23505' && errorConstraint(err) === 'retirement_cash_flows_plan_override_key') throw overrideExists();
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

export async function updateCashFlow(planUuid: string, flowUuid: string, body: RetirementCashFlowUpdateInput, userId: number) {
  const plan = await planByUuid(planUuid);
  const flow = await cashFlowOfPlan(plan.id, flowUuid);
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
  await refuseMissingPeople(row);
  await getDb()
    .updateTable('retirement_cash_flows')
    .set({ ...row, overridden_fields: overridden, updated_by_user_id: userId })
    .where('id', '=', flow.id)
    .execute();
  return cashFlowQuery().where('f.id', '=', flow.id).executeTakeFirstOrThrow();
}

/** Delete a flow. A base flow's scenario changes go with it; a scenario's change, deleted, brings the base flow back. */
export async function deleteCashFlow(planUuid: string, flowUuid: string): Promise<void> {
  const plan = await planByUuid(planUuid);
  const flow = await cashFlowOfPlan(plan.id, flowUuid);
  await getDb().deleteFrom('retirement_cash_flows').where('id', '=', flow.id).execute();
}
