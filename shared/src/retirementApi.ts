import { z } from 'zod';
import {
  calendarDay,
  decimalInput,
  isNonNegativeDecimal,
  queryBoolean,
  queryEnum,
  queryInt,
  rowIdInput,
  wholeNumberInput,
} from './primitives.js';
import { dayText, instant, nullableDayText, nullableResponseAmount, nullableResponseDecimal, responseAmount, responseDecimal } from './responses.js';
import {
  cashFlowDirection,
  cashFlowEndKind,
  cashFlowFrequency,
  cashFlowKind,
  cashFlowStartKind,
  employerContributionTreatment,
  taxSplitSchema,
  taxSplitShapeSchema,
  householdRelationship,
  householdSex,
  inflationClass,
  milestoneKind,
  spendingAmountBasis,
  spendingFate,
  type AssetMix,
  type HouseholdRelationship,
  type ModelTaxTreatment,
  type RetirementModel,
  type RetirementFilingStatus,
  type RetirementModelCashFlow,
  type TaxTreatment,
} from './retirementModel.js';
import {
  SIMULATION_PATHS_MIN,
  SIMULATION_SEED_MAX,
  retirementPlanSettingsPatchSchema,
  type RetirementPlanSettings,
  type RetirementReturnSetId,
  type RetirementReturns,
} from './retirementSettings.js';

/**
 * The retirement planning API's bodies and answers: household people, plans and scenarios, and a
 * plan's people, accounts, spending fates and cash flows (backend routes/retirement.ts).
 *
 * Money in a body is a number or decimal text with at most 2 decimals, never negative; in an answer, text or a
 * number read as one (responseAmount). A row a body names by id (a person, a base cash flow) is a
 * numeric id, checked under RLS: another ledger's or none is 400 INVALID_REFERENCE.
 *
 * The PUT bodies of a plan's rows are partial: what is sent is laid over the row as it stands (in a
 * scenario, the base plan's row, or the defaults, with the scenario's changes on it). The result is
 * then checked whole ({@link spendingItemProblem}, {@link cashFlowProblem}). A scenario stores only the fields sent (with those they go with:
 * SCENARIO_FIELD_GROUPS), in its row's `overridden_fields`; every other field follows the base.
 */

// ---------------------------------------------------------------------------
// Parts.

const text = (field: string, max: number) =>
  z.string({ error: `${field} must be text` }).trim().min(1, `${field} is required`).max(max, `${field} must be at most ${max} characters`);

/** Money of a plan: zero or more, at most 2 decimals, what numeric(12,2) holds (else 400, never rounded). */
const planAmount = (field: string) =>
  decimalInput(2, `${field} must be an amount`, { precision: 12 }).refine(isNonNegativeDecimal, `${field} must be zero or more`);

/** A percent at a column's scale and precision, from `min` to `max`. */
const percentInput = (field: string, scale: number, precision: number, min: number, max: number) =>
  decimalInput(scale, `${field} must be a number from ${min} to ${max}`, { precision }).refine(
    (v) => Number(v) >= min && Number(v) <= max,
    `${field} must be a number from ${min} to ${max}`,
  );

const personRef = (field: string) => rowIdInput(`${field} must be a household person id`);

/**
 * A write's precondition: the `updated_at` the writer read (an instant, as the answers give it).
 * When the stored row's differs, someone saved it since, and the write is refused (409
 * STALE_WRITE) rather than laid over a change the writer never saw. Compared to the millisecond.
 */
const ifUpdatedAt = z.iso.datetime({ offset: true, error: 'if_updated_at must be the updated_at the row was read with' });

// ---------------------------------------------------------------------------
// Household people: GET/POST /api/household-people, PUT/DELETE /api/household-people/:uuid

/** POST /api/household-people body. */
export const householdPersonCreateSchema = z.object({
  name: text('name', 100),
  birth_date: calendarDay,
  relationship: householdRelationship,
  /** The member this person is: a label only, never used for access. A member of this ledger, else 400. */
  user_id: rowIdInput('user_id must be a user id').nullable().optional(),
  sex: householdSex.nullable().optional(),
  sort_order: wholeNumberInput(-1_000_000, 1_000_000, 'sort_order must be a whole number').optional(),
});
export type HouseholdPersonCreateInput = z.infer<typeof householdPersonCreateSchema>;

/** PUT /api/household-people/:uuid body: the fields to change. */
export const householdPersonUpdateSchema = householdPersonCreateSchema.partial();
export type HouseholdPersonUpdateInput = z.infer<typeof householdPersonUpdateSchema>;

export const householdPersonSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  name: z.string(),
  birth_date: dayText,
  relationship: householdRelationship,
  user_id: z.number().int().nullable(),
  sex: householdSex.nullable(),
  sort_order: z.number().int(),
  created_at: instant,
  updated_at: instant,
});
export type HouseholdPerson = z.infer<typeof householdPersonSchema>;

export const householdPeopleListSchema = z.object({ people: z.array(householdPersonSchema) });

// ---------------------------------------------------------------------------
// Plans: GET/POST /api/retirement/plans, PUT/DELETE /api/retirement/plans/:uuid

/**
 * POST /api/retirement/plans body. Without a parent it creates the base plan (one per ledger, else
 * 409 BASE_PLAN_EXISTS), with the household's self, spouse and partner in it; with one, a scenario
 * of it (a scenario of a scenario is 400 SCENARIO_OF_SCENARIO).
 */
export const retirementPlanCreateSchema = z.object({
  name: text('name', 100),
  parent_plan_uuid: z.uuid({ error: 'parent_plan_uuid must be a plan uuid' }).nullable().optional(),
  notes: z.string().max(10_000).nullable().optional(),
});
export type RetirementPlanCreateInput = z.infer<typeof retirementPlanCreateSchema>;

/**
 * PUT /api/retirement/plans/:uuid body. `settings` replaces the stored document: a base plan's is
 * stored with every default filled in, a scenario's as sent (only what it changes).
 */
export const retirementPlanUpdateSchema = z.object({
  name: text('name', 100).optional(),
  notes: z.string().max(10_000).nullable().optional(),
  settings: retirementPlanSettingsPatchSchema.optional(),
  /** The plan's `updated_at` as read: a change saved since is 409 STALE_WRITE. The page and the MCP settings merge send it. */
  if_updated_at: ifUpdatedAt.optional(),
});
export type RetirementPlanUpdateInput = z.infer<typeof retirementPlanUpdateSchema>;

export const retirementPlanSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  /** The base plan's uuid for a scenario; null for the base. */
  parent_plan_uuid: z.uuid().nullable(),
  /** The stored document: the base's whole, a scenario's partial. */
  settings: z.record(z.string(), z.unknown()),
  notes: z.string().nullable(),
  created_at: instant,
  updated_at: instant,
});
export type RetirementPlan = z.infer<typeof retirementPlanSchema>;

/** GET /api/retirement/plans: the base plan (null until one is started) and its scenarios. */
export const retirementPlansAnswerSchema = z.object({
  base: retirementPlanSchema.nullable(),
  scenarios: z.array(retirementPlanSchema),
});
export type RetirementPlansAnswer = z.infer<typeof retirementPlansAnswerSchema>;

// ---------------------------------------------------------------------------
// A plan's people: PUT/DELETE /api/retirement/plans/:uuid/people/:personUuid

export const retirementPlanPersonBodySchema = z
  .object({
    /** The age they retire at, in months (65*12+6); null is already retired or not working. */
    retirement_age_months: wholeNumberInput(0, 1440, 'retirement_age_months must be a whole number of months from 0 to 1440').nullable(),
    annual_salary: planAmount('annual_salary'),
    /** Real, above inflation, in percent a year. */
    salary_growth_percent: percentInput('salary_growth_percent', 3, 6, -50, 50),
    /** Monthly, at full retirement age, in today's dollars. */
    ss_benefit_at_fra: planAmount('ss_benefit_at_fra').nullable(),
    ss_claim_age_months: wholeNumberInput(744, 840, 'ss_claim_age_months must be from 744 (62) to 840 (70)').nullable(),
    planning_age_years: wholeNumberInput(50, 120, 'planning_age_years must be from 50 to 120'),
    /** The age they die at (a scenario's lever: an early death); null is their planning age. */
    death_age_years: wholeNumberInput(0, 120, 'death_age_years must be from 0 to 120').nullable(),
    /** The plan's own row's `updated_at` as read: a change saved since (or the row gone) is 409 STALE_WRITE. */
    if_updated_at: ifUpdatedAt,
  })
  .partial();
export type RetirementPlanPersonBody = z.infer<typeof retirementPlanPersonBodySchema>;

export const retirementPlanPersonSchema = z.object({
  uuid: z.uuid().nullable(),
  person_uuid: z.uuid(),
  retirement_age_months: z.number().int().nullable(),
  annual_salary: responseAmount,
  salary_growth_percent: responseDecimal,
  ss_benefit_at_fra: nullableResponseAmount,
  ss_claim_age_months: z.number().int().nullable(),
  planning_age_years: z.number().int(),
  death_age_years: z.number().int().nullable(),
  /** A scenario's row: the fields it overrides (the rest are the base's); empty in a base plan's row. */
  overridden_fields: z.array(z.string()),
  created_at: instant.nullable(),
  updated_at: instant.nullable(),
});
export type RetirementPlanPerson = z.infer<typeof retirementPlanPersonSchema>;

// ---------------------------------------------------------------------------
// A plan's accounts: PUT/DELETE /api/retirement/plans/:uuid/accounts/:accountUuid

export const retirementAccountSettingsBodySchema = z
  .object({
    included: z.boolean({ error: 'included must be true or false' }),
    /** The member's own, a year. */
    annual_contribution: planAmount('annual_contribution'),
    annual_employer_contribution: planAmount('annual_employer_contribution'),
    /**
     * A mixed account's split of the member's own contribution, in percent (taxSplitSchema); null uses
     * the account's tax_split. Only for a mixed account (else 400 VALIDATION_ERROR).
     */
    contribution_split: taxSplitSchema.nullable(),
    /** Where the employer's contribution goes: pre-tax, or as Roth. */
    employer_contribution_treatment: employerContributionTreatment,
    /**
     * A nominal return that overrides the allocation's, in percent a year. The mix itself is the
     * account's (PUT /api/accounts/:uuid/retirement), the same in every plan and scenario.
     */
    expected_return_percent: percentInput('expected_return_percent', 3, 6, -50, 50).nullable(),
    /** The plan's own row's `updated_at` as read: a change saved since (or the row gone) is 409 STALE_WRITE. */
    if_updated_at: ifUpdatedAt,
  })
  .partial()
  // An unknown key is refused: the mix moved to the account (asset_mix), so a stock_percent sent
  // here isn't silently dropped.
  .strict();
export type RetirementAccountSettingsBody = z.infer<typeof retirementAccountSettingsBodySchema>;

export const retirementAccountSettingsSchema = z.object({
  uuid: z.uuid().nullable(),
  account_uuid: z.uuid(),
  included: z.boolean(),
  annual_contribution: responseAmount,
  annual_employer_contribution: responseAmount,
  contribution_split: taxSplitShapeSchema.nullable(),
  employer_contribution_treatment: employerContributionTreatment,
  expected_return_percent: nullableResponseDecimal,
  /** A scenario's row: the fields it overrides (the rest are the base's); empty in a base plan's row. */
  overridden_fields: z.array(z.string()),
  created_at: instant.nullable(),
  updated_at: instant.nullable(),
});
export type RetirementAccountSettings = z.infer<typeof retirementAccountSettingsSchema>;

// ---------------------------------------------------------------------------
// A plan's spending: PUT/DELETE /api/retirement/plans/:uuid/spending/:budgetItemUuid

export const retirementSpendingItemBodySchema = z
  .object({
    fate: spendingFate,
    amount_basis: spendingAmountBasis,
    /** Today's dollars a month; for the `custom` basis. */
    custom_monthly_amount: planAmount('custom_monthly_amount').nullable(),
    /** For `changes`: e.g. -30 or 20. */
    change_percent: percentInput('change_percent', 2, 7, -100, 1000).nullable(),
    milestone_kind: milestoneKind.nullable(),
    /** For `retirement`, whose (null: the household's retirement, when the last working person retires); for `person_age`, whose age. */
    milestone_person_id: personRef('milestone_person_id').nullable(),
    milestone_age_years: wholeNumberInput(0, 120, 'milestone_age_years must be from 0 to 120').nullable(),
    milestone_date: calendarDay.nullable(),
    inflation_class: inflationClass,
    follows_curve: z.boolean({ error: 'follows_curve must be true or false' }),
  })
  .partial();
export type RetirementSpendingItemBody = z.infer<typeof retirementSpendingItemBodySchema>;

/** PUT /api/retirement/plans/:uuid/spending/:budgetItemUuid body: the fields, and the precondition. */
export const retirementSpendingItemPutSchema = retirementSpendingItemBodySchema.extend({
  /** The plan's own row's `updated_at` as read: a change saved since (or the row gone) is 409 STALE_WRITE. */
  if_updated_at: ifUpdatedAt.optional(),
});
export type RetirementSpendingItemPutBody = z.infer<typeof retirementSpendingItemPutSchema>;

/** The most budget items one bulk change of a plan's spending fates may name. */
export const RETIREMENT_SPENDING_BULK_MAX = 500;

const BUDGET_ITEM_UUIDS = `budget_item_uuids must be the uuids of 1 to ${RETIREMENT_SPENDING_BULK_MAX} budget items`;
const budgetItemUuids = z
  .array(z.uuid({ error: BUDGET_ITEM_UUIDS }), { error: BUDGET_ITEM_UUIDS })
  .min(1, BUDGET_ITEM_UUIDS)
  .max(RETIREMENT_SPENDING_BULK_MAX, BUDGET_ITEM_UUIDS);

/**
 * PUT /api/retirement/plans/:uuid/spending body: one fate for several budget items, all or none.
 * Every uuid must name an expense item of the ledger the page lists (not archived): 400
 * INVALID_REFERENCE otherwise, nothing changed. The fields are a single PUT's, laid over each
 * item's row as the single PUT lays them (in a scenario, only the fields sent join its
 * overrides), and each item's result is checked whole: the first that can't be saved refuses the
 * lot (400 VALIDATION_ERROR, naming the item). At least one field must be sent.
 */
export const retirementSpendingBulkBodySchema = retirementSpendingItemBodySchema
  .extend({ budget_item_uuids: budgetItemUuids })
  .refine((body) => Object.entries(body).some(([key, value]) => key !== 'budget_item_uuids' && value !== undefined), {
    error: 'Send at least one field of the fate to apply',
    path: ['fate'],
  });
export type RetirementSpendingBulkBody = z.infer<typeof retirementSpendingBulkBodySchema>;

/** Its answer: how many items' rows it wrote. */
export const retirementSpendingBulkResponseSchema = z.object({ saved: z.number().int().nonnegative() });
export type RetirementSpendingBulkResult = z.infer<typeof retirementSpendingBulkResponseSchema>;

/**
 * POST /api/retirement/plans/:uuid/spending/reset body: the plan's rows for these items removed, all
 * or none (a base plan's: back to the default fate; a scenario's: back to the base's). The same
 * uuid rules as the bulk PUT; an item the plan has no row for is left as it is.
 */
export const retirementSpendingBulkResetSchema = z.object({ budget_item_uuids: budgetItemUuids });
export type RetirementSpendingBulkResetBody = z.infer<typeof retirementSpendingBulkResetSchema>;

/** Its answer: how many rows it removed, and how many items had none. */
export const retirementSpendingBulkResetResponseSchema = z.object({
  reset: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
});
export type RetirementSpendingBulkResetResult = z.infer<typeof retirementSpendingBulkResetResponseSchema>;

export const retirementSpendingItemSchema = z.object({
  uuid: z.uuid().nullable(),
  budget_item_uuid: z.uuid(),
  fate: spendingFate,
  amount_basis: spendingAmountBasis,
  custom_monthly_amount: nullableResponseAmount,
  change_percent: nullableResponseDecimal,
  milestone_kind: milestoneKind.nullable(),
  milestone_person_id: z.number().int().nullable(),
  milestone_age_years: z.number().int().nullable(),
  milestone_date: nullableDayText,
  inflation_class: inflationClass,
  follows_curve: z.boolean(),
  /** A scenario's row: the fields it overrides (the rest are the base's); empty in a base plan's row. */
  overridden_fields: z.array(z.string()),
  created_at: instant.nullable(),
  updated_at: instant.nullable(),
});
export type RetirementSpendingItem = z.infer<typeof retirementSpendingItemSchema>;

/** A problem with a whole row: the field to point at and what to say. */
export interface RetirementRowProblem {
  field: string;
  message: string;
  /** True when the problem is only that `field` is needed and not given (a page can say "Give the age."); otherwise `message` says what is wrong. */
  missing?: true;
  /** The other fields the problem rests on, beside `field` (an end before its start: the start's). */
  involves?: readonly string[];
}

interface MilestoneFields {
  kind: string | null;
  person_id: number | null;
  age_years: number | null;
  date: string | null;
}

/** What a milestone of `kind` needs, by the field prefix (`milestone`, `start`, `end`). */
function milestoneProblem(prefix: string, m: MilestoneFields): RetirementRowProblem | null {
  const f = (name: string) => `${prefix}_${name}`;
  switch (m.kind) {
    case milestoneKind.enum.retirement:
      if (m.age_years !== null || m.date !== null) return { field: f('kind'), message: `A retirement ${prefix} takes a person at most: no age or date.` };
      return null;
    case milestoneKind.enum.person_age:
      if (m.person_id === null) return { field: f('person_id'), message: `A ${prefix} at a person's age needs the person.`, missing: true };
      if (m.age_years === null) return { field: f('age_years'), message: `A ${prefix} at a person's age needs the age.`, missing: true };
      if (m.date !== null) return { field: f('date'), message: `A ${prefix} at a person's age takes no date.` };
      return null;
    case milestoneKind.enum.date:
      if (m.date === null) return { field: f('date'), message: `A ${prefix} on a date needs the date.`, missing: true };
      if (m.person_id !== null || m.age_years !== null) return { field: f('kind'), message: `A ${prefix} on a date takes no person or age.` };
      return null;
    default:
      if (m.person_id !== null || m.age_years !== null || m.date !== null) {
        return { field: f('kind'), message: `Give ${f('kind')} for a person, an age or a date.` };
      }
      return null;
  }
}

export interface SpendingItemRow {
  fate: string;
  amount_basis: string;
  custom_monthly_amount: number | string | null;
  change_percent: number | string | null;
  milestone_kind: string | null;
  milestone_person_id: number | null;
  milestone_age_years: number | null;
  milestone_date: string | null;
}

/** Why a spending fate row can't be saved (the database's checks, said for people), or null. */
export function spendingItemProblem(row: SpendingItemRow): RetirementRowProblem | null {
  const custom = row.amount_basis === spendingAmountBasis.enum.custom;
  if (custom && row.custom_monthly_amount === null) return { field: 'custom_monthly_amount', message: 'A custom amount needs custom_monthly_amount.', missing: true };
  if (!custom && row.custom_monthly_amount !== null) return { field: 'custom_monthly_amount', message: 'custom_monthly_amount is only for the custom basis.' };
  const changes = row.fate === spendingFate.enum.changes;
  if (changes && row.change_percent === null) return { field: 'change_percent', message: 'A change needs change_percent.', missing: true };
  if (!changes && row.change_percent !== null) return { field: 'change_percent', message: 'change_percent is only for the changes fate.' };
  const needsMilestone = row.fate === spendingFate.enum.changes || row.fate === spendingFate.enum.ends || row.fate === spendingFate.enum.starts;
  if (needsMilestone && row.milestone_kind === null) return { field: 'milestone_kind', message: `The ${row.fate} fate needs a milestone: when it happens.`, missing: true };
  if (!needsMilestone && row.milestone_kind !== null) return { field: 'milestone_kind', message: `The ${row.fate} fate takes no milestone.` };
  return milestoneProblem('milestone', {
    kind: row.milestone_kind,
    person_id: row.milestone_person_id,
    age_years: row.milestone_age_years,
    date: row.milestone_date,
  });
}

// ---------------------------------------------------------------------------
// A plan's cash flows: GET/POST /api/retirement/plans/:uuid/cash-flows, PUT/DELETE …/:flowUuid

const cashFlowFields = {
  name: text('name', 100),
  direction: cashFlowDirection,
  kind: cashFlowKind,
  /** Today's dollars: a month for monthly, a year for annual, the lump for once. */
  amount: planAmount('amount'),
  frequency: cashFlowFrequency,
  every_n_years: wholeNumberInput(1, 100, 'every_n_years must be from 1 to 100').nullable(),
  start_kind: cashFlowStartKind,
  start_person_id: personRef('start_person_id').nullable(),
  start_age_years: wholeNumberInput(0, 120, 'start_age_years must be from 0 to 120').nullable(),
  start_date: calendarDay.nullable(),
  end_kind: cashFlowEndKind,
  end_person_id: personRef('end_person_id').nullable(),
  end_age_years: wholeNumberInput(0, 120, 'end_age_years must be from 0 to 120').nullable(),
  end_date: calendarDay.nullable(),
  inflation_class: inflationClass,
  /** Nominal, for a pension; null follows inflation. */
  cola_percent: percentInput('cola_percent', 3, 6, -20, 20).nullable(),
  essential: z.boolean({ error: 'essential must be true or false' }),
  owner_person_id: personRef('owner_person_id').nullable(),
  taxable: z.boolean({ error: 'taxable must be true or false' }),
  /**
   * A pension's or annuity's share, in percent, that goes on after its owner's death (a
   * joint-and-survivor option); null is 0 for one with an owner. Read only for a pension or annuity.
   */
  survivor_percent: percentInput('survivor_percent', 2, 5, 0, 100).nullable(),
  /** In a scenario, with overrides_cash_flow_id: the base flow is removed. */
  excluded: z.boolean({ error: 'excluded must be true or false' }),
};

/**
 * POST /api/retirement/plans/:uuid/cash-flows body. A base plan's flow needs name, direction, kind,
 * amount and frequency. A scenario's with `overrides_cash_flow_id` (one of the base plan's flows)
 * replaces that flow, its omitted fields the base flow's; with `excluded: true` it removes it.
 */
export const retirementCashFlowCreateSchema = z
  .object({
    ...cashFlowFields,
    overrides_cash_flow_id: rowIdInput('overrides_cash_flow_id must be a cash flow id of the base plan').nullable(),
  })
  .partial();
export type RetirementCashFlowCreateInput = z.infer<typeof retirementCashFlowCreateSchema>;

/** PUT …/cash-flows/:flowUuid body: the fields to change. */
export const retirementCashFlowUpdateSchema = z
  .object({
    ...cashFlowFields,
    /** The flow's `updated_at` as read: a change saved since is 409 STALE_WRITE. */
    if_updated_at: ifUpdatedAt,
  })
  .partial();
export type RetirementCashFlowUpdateInput = z.infer<typeof retirementCashFlowUpdateSchema>;

export const retirementCashFlowSchema = z.object({
  /** The numeric id a scenario's change names as `overrides_cash_flow_id`. */
  id: z.number().int(),
  uuid: z.uuid(),
  name: z.string(),
  direction: cashFlowDirection,
  kind: cashFlowKind,
  amount: responseAmount,
  frequency: cashFlowFrequency,
  every_n_years: z.number().int().nullable(),
  start_kind: cashFlowStartKind,
  start_person_id: z.number().int().nullable(),
  start_age_years: z.number().int().nullable(),
  start_date: nullableDayText,
  end_kind: cashFlowEndKind,
  end_person_id: z.number().int().nullable(),
  end_age_years: z.number().int().nullable(),
  end_date: nullableDayText,
  inflation_class: inflationClass,
  cola_percent: nullableResponseDecimal,
  essential: z.boolean(),
  owner_person_id: z.number().int().nullable(),
  taxable: z.boolean(),
  survivor_percent: nullableResponseDecimal,
  overrides_cash_flow_id: z.number().int().nullable(),
  overrides_cash_flow_uuid: z.uuid().nullable(),
  excluded: z.boolean(),
  /** A scenario's change of a base flow: the fields it overrides (the rest are the base flow's); empty otherwise. */
  overridden_fields: z.array(z.string()),
  created_at: instant,
  updated_at: instant,
});
export type RetirementCashFlow = z.infer<typeof retirementCashFlowSchema>;

export const retirementCashFlowListSchema = z.object({ cash_flows: z.array(retirementCashFlowSchema) });

export interface CashFlowRow {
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
}

/** Why a cash flow row can't be saved (the database's checks, said for people), or null. */
export function cashFlowProblem(row: CashFlowRow): RetirementRowProblem | null {
  if (row.every_n_years !== null && row.frequency === cashFlowFrequency.enum.monthly) {
    return { field: 'every_n_years', message: 'every_n_years is for a once or annual flow.' };
  }
  if (row.frequency === cashFlowFrequency.enum.once && row.every_n_years === null && row.end_kind !== cashFlowEndKind.enum.never) {
    return { field: 'end_kind', message: 'A one-time flow has no end, unless it repeats every N years.', involves: ['frequency', 'every_n_years'] };
  }
  if (row.start_kind === cashFlowStartKind.enum.date && row.end_kind === cashFlowEndKind.enum.date && row.start_date !== null && row.end_date !== null && row.end_date < row.start_date) {
    return { field: 'end_date', message: 'A flow can\'t end before it starts.', involves: ['start_date'] };
  }
  // The same person's ages compare; two people's, or an age and a retirement, need the birth dates and the plan.
  if (
    row.start_kind === cashFlowStartKind.enum.person_age &&
    row.end_kind === cashFlowEndKind.enum.person_age &&
    row.start_person_id !== null &&
    row.start_person_id === row.end_person_id &&
    row.start_age_years !== null &&
    row.end_age_years !== null &&
    row.end_age_years < row.start_age_years
  ) {
    return { field: 'end_age_years', message: 'A flow can\'t end before it starts: the end age is below the start age.', involves: ['start_age_years'] };
  }
  const start = milestoneProblem('start', {
    kind: row.start_kind === cashFlowStartKind.enum.now ? null : row.start_kind,
    person_id: row.start_person_id,
    age_years: row.start_age_years,
    date: row.start_date,
  });
  if (start) return start;
  return milestoneProblem('end', {
    kind: row.end_kind === cashFlowEndKind.enum.never ? null : row.end_kind,
    person_id: row.end_person_id,
    age_years: row.end_age_years,
    date: row.end_date,
  });
}

// ---------------------------------------------------------------------------
// The model: GET /api/retirement/plans/:uuid/model

/** Where a merged row came from: the base plan, the scenario, or the defaults (no row in either). */
export const RETIREMENT_ROW_ORIGINS = ['base', 'scenario', 'default'] as const;
export type RetirementRowOrigin = (typeof RETIREMENT_ROW_ORIGINS)[number];

/**
 * Where an account's allocation came from: `look_through`, the account's open lots by their
 * securities' asset-class compositions (a security without one counts by its type), used only when
 * the account's `use_look_through` is on and it has priced holdings; `account`, the account's own
 * `asset_mix`, read off a statement; `default`, neither: by treatment (cash all cash, others
 * 60/40), with an ASSET_MIX_MISSING warning for a non-cash account.
 */
export const RETIREMENT_ALLOCATION_SOURCES = ['account', 'look_through', 'default'] as const;
export type RetirementAllocationSource = (typeof RETIREMENT_ALLOCATION_SOURCES)[number];

/** Where a budget item's `actual` figure came from: its last 12 months, its bill schedule, or (no history) its plan amount. */
export const RETIREMENT_ACTUAL_SOURCES = ['history', 'bill', 'planned'] as const;
export type RetirementActualSource = (typeof RETIREMENT_ACTUAL_SOURCES)[number];

export interface RetirementModelPersonMeta {
  person_uuid: string;
  person_id: number;
  /** `default` for a household person the plan doesn't model. */
  source: RetirementRowOrigin;
  /** For a scenario's row: the fields it changes. */
  overridden_fields: string[];
}

export interface RetirementModelAccountMeta {
  account_uuid: string;
  name: string;
  account_type: string;
  subtype: string | null;
  source: RetirementRowOrigin;
  /** Whether the model has the account: not when its balance is unavailable or its treatment is `none`. */
  in_model: boolean;
  /** Included, but left out of the model past RETIREMENT_LIMITS.plan_accounts (a PLAN_ACCOUNT_LIMIT warning says which). */
  left_out_for_limit: boolean;
  balance_cents: number | null;
  balance_unavailable: boolean;
  /** As stored on the account (null: unset). */
  tax_treatment: TaxTreatment | null;
  suggested_tax_treatment: TaxTreatment;
  owner_person_uuid: string | null;
  allocation_source: RetirementAllocationSource;
  /**
   * How old the data the mix comes from is ('YYYY-MM-DD'): for `look_through`, the oldest of the held
   * securities' latest price dates and the composition snapshots used; for `account`, the mix's
   * statement date (null when none was given); null for `default`.
   */
  allocation_as_of: string | null;
  /**
   * The oldest of the held securities' latest price dates alone, whenever the account has priced
   * holdings (their value-weighted expense ratio is the account's fee, whichever the mix's source);
   * null without.
   */
  prices_as_of: string | null;
  /** The open lots' market value, in cents; 0 with no holdings. */
  holdings_value_cents: number;
  /** Whether the account has priced holdings, so its look-through can be used. */
  has_holdings: boolean;
  /** The account's facts, as stored: its mix in percent (null: unset), the mix's statement date, and the look-through choice. */
  asset_mix: AssetMix | null;
  asset_mix_as_of: string | null;
  use_look_through: boolean;
  /**
   * `use_look_through` is on but the account has no priced holdings, so the mix came from the
   * account's `asset_mix`, or the default.
   */
  look_through_unavailable: boolean;
  /** The account's settings row as merged (null: none, the defaults apply), as the API sends it (retirementAccountSettingsSchema reads it). */
  settings: z.input<typeof retirementAccountSettingsSchema> | null;
}

export interface RetirementModelSpendingMeta {
  budget_item_uuid: string;
  name: string;
  category_name: string | null;
  priority: string | null;
  source: RetirementRowOrigin;
  /** The `actual` basis's figure, today's dollars a month. */
  actual_monthly_cents: number;
  actual_source: RetirementActualSource;
  /** The months of history averaged (0 when the actual figure isn't from history). */
  history_months: number;
  /** The item's plan amount a month (default_budget_amount). */
  planned_monthly_cents: number;
  /** The fate row as merged (null: none, the default fate applies), as the API sends it (retirementSpendingItemSchema reads it). */
  row: z.input<typeof retirementSpendingItemSchema> | null;
}

/** An Income budget item, for the page to show beside the salary figure. */
export interface RetirementIncomeHint {
  budget_item_uuid: string;
  name: string;
  actual_monthly_cents: number;
  history_months: number;
  planned_monthly_cents: number;
}

export interface RetirementModelCashFlowMeta {
  /** The model's flow: the base's, or the scenario's row that replaces or adds one. */
  uuid: string;
  source: Exclude<RetirementRowOrigin, 'default'>;
  /** For a scenario's change: the base flow it changes. */
  overrides_cash_flow_uuid: string | null;
  /** For a scenario's change: the fields it changes (the rest are the base flow's). */
  overridden_fields: string[];
  /**
   * A scenario's change that no longer fits together over the base flow as it now stands (the base's
   * start moved past the change's end, say): the flow as it reads, left out of the model (and so of
   * the projection), and why. A CASH_FLOW_INVALID warning says the same.
   */
  left_out?: { flow: RetirementModelCashFlow; problem: string };
}

export interface RetirementRemovedCashFlow {
  /** The base flow the scenario removes. */
  base_cash_flow_uuid: string;
  /** The scenario's row that removes it (DELETE it to bring the base flow back). */
  exclusion_uuid: string;
}

export interface RetirementModelWarning {
  /**
   * BALANCE_UNAVAILABLE: an account's balance couldn't be computed; TAX_SPLIT_INVALID: a mixed
   * account's stored split doesn't read (either account is left out). SETTINGS_INVALID: a
   * scenario's settings, merged over the base's as it now stands, have phases that don't fit
   * together (slow-go at or after no-go), so the base's phases are used. CASH_FLOW_INVALID: a
   * scenario's change of a base flow no longer fits together over the base flow as it now stands,
   * so the flow is left out (its `cash_flow_uuid`; the meta's `left_out`). ASSET_MIX_MISSING: an
   * included non-cash account has no mix of its own (and no look-through in use), so it is projected
   * at the default 60/40; set its mix from a statement. DEATH_AGE_PASSED: an in-plan person's death
   * age (or planning age, without one) is at or below the age they reach in the start year, so the plan has them
   * die at the end of its first year or before it (`person_uuid`). PENSION_SURVIVOR_UNSET: a pension
   * or annuity of one of a married couple has no survivor percent, so it stops at its owner's death
   * (a single-life pension; `cash_flow_uuid`, `person_uuid` the owner). SURPLUS_NO_ACCOUNT: the plan
   * saves a surplus but has no taxable or cash account of its own to save it in, so it is kept in an
   * implicit "Unallocated savings" bucket at the cash return; include a savings account.
   * NEGATIVE_BALANCE: an included account's balance is below 0, so the plan treats it as a debt paid
   * first (`account_uuid`). CONTRIBUTION_CAPPED: an account's contributions are more than the IRS
   * limits or the person's wages allow, so the plan pays in less (`account_uuid`, `person_uuid`).
   * PLAN_TOO_LARGE: the plan runs more years, or models more people, than RETIREMENT_LIMITS allows
   * (stored before the limits were checked), so it can't be projected (the projection route
   * refuses it) and the warnings that run it are left out. SALARY_WITHOUT_RETIREMENT_AGE: an in-plan
   * person has a salary but no retirement age, so the salary is left out (`person_uuid`).
   * SS_BENEFIT_ASSUMES_WORK: an adult's typed Social Security benefit, with work stopping years
   * before the claim (`person_uuid`): the Statement's figure assumes work goes on. WARNINGS_UNAVAILABLE: the model's own warnings
   * (retirementModelWarnings) couldn't be worked out (the server busy): the model answers without
   * them. PLAN_ACCOUNT_LIMIT: the plan includes more accounts than RETIREMENT_LIMITS.plan_accounts,
   * so the last by name are left out. See retirementModelWarnings.
   */
  code:
    | 'BALANCE_UNAVAILABLE'
    | 'TAX_SPLIT_INVALID'
    | 'SETTINGS_INVALID'
    | 'CASH_FLOW_INVALID'
    | 'ASSET_MIX_MISSING'
    | 'DEATH_AGE_PASSED'
    | 'PENSION_SURVIVOR_UNSET'
    | 'SURPLUS_NO_ACCOUNT'
    | 'NEGATIVE_BALANCE'
    | 'CONTRIBUTION_CAPPED'
    | 'PLAN_TOO_LARGE'
    | 'SALARY_WITHOUT_RETIREMENT_AGE'
    | 'SS_BENEFIT_ASSUMES_WORK'
    | 'WARNINGS_UNAVAILABLE'
    | 'PLAN_ACCOUNT_LIMIT';
  /** The account it is about; null for the codes about no account. */
  account_uuid: string | null;
  /** For CASH_FLOW_INVALID and PENSION_SURVIVOR_UNSET: the flow (the model's) it is about. */
  cash_flow_uuid?: string;
  /** For DEATH_AGE_PASSED, PENSION_SURVIVOR_UNSET and SS_BENEFIT_ASSUMES_WORK: the person it is about. */
  person_uuid?: string;
  message: string;
}

/** GET /api/retirement/plans/:uuid/model: the engine's input for the plan, the scenario merged, and what the pages show beside it. */
export interface RetirementModelAnswer {
  plan: { uuid: string; name: string; is_scenario: boolean; base_plan_uuid: string };
  model: RetirementModel;
  people: RetirementModelPersonMeta[];
  accounts: RetirementModelAccountMeta[];
  spending: RetirementModelSpendingMeta[];
  income_items: RetirementIncomeHint[];
  cash_flows: RetirementModelCashFlowMeta[];
  removed_cash_flows: RetirementRemovedCashFlow[];
  warnings: RetirementModelWarning[];
}


// ---------------------------------------------------------------------------
// The projection: GET /api/retirement/plans/:uuid/projection

/**
 * How much of the year-by-year projection the answer carries: `summary` (the default) a compact
 * series (balances, income, spending, withdrawals, taxes and shortfall a year), `years` every
 * figure of every year (by treatment, income by source).
 */
export const RETIREMENT_PROJECTION_DETAILS = ['summary', 'years'] as const;
export type RetirementProjectionDetail = (typeof RETIREMENT_PROJECTION_DETAILS)[number];

/**
 * The most paths the projection route simulates: a plan set to more runs this many there (the
 * answer says so, `paths_capped`), so a request stays within a few seconds' work (in a worker thread). The page, in its
 * worker, runs the plan's own number.
 */
export const RETIREMENT_ROUTE_SIMULATION_MAX_PATHS = 2_000;

/** GET /api/retirement/plans/:uuid/projection query. */
export const retirementProjectionQuery = z.object({
  detail: queryEnum(RETIREMENT_PROJECTION_DETAILS, { default: 'summary' }),
  /** Also run the market simulation (retirementSimulation.ts), with the plan's simulation settings. */
  simulate: queryBoolean({ default: false }),
  /** The simulation's paths, in place of the plan's: at most {@link RETIREMENT_ROUTE_SIMULATION_MAX_PATHS} here. */
  paths: queryInt({ min: SIMULATION_PATHS_MIN, max: RETIREMENT_ROUTE_SIMULATION_MAX_PATHS }),
  /** The simulation's seed, in place of the plan's. */
  seed: queryInt({ min: 1, max: SIMULATION_SEED_MAX }),
});

/** Percentiles of a figure across the simulation's paths, in dollars (decimal text). */
export interface RetirementSimulationPercentiles {
  p10: string;
  p25: string;
  p50: string;
  p75: string;
  p90: string;
}

/** The market simulation's answer on the projection route (`simulate=true`): amounts are decimal text in today's dollars. */
export interface RetirementProjectionSimulation {
  paths: number;
  /** True when the plan's paths were more than the route runs. */
  paths_capped: boolean;
  seed: number;
  target_success_percent: number;
  /** The spending supported with `target_success_percent` of the paths succeeding: scaled as sustainable_spending is. */
  spending_supported: RetirementProjectionAnswer['sustainable_spending'];
  /** The share of paths (0 to 1) with no shortfall and the ending balance at or above the target. */
  success_rate: number;
  /** The share of paths with a shortfall in any year: a cut to planned spending. */
  shortfall_chance: number;
  /** The total balance at each year's end. */
  bands: (RetirementSimulationPercentiles & { year: number })[];
  ending_balance: RetirementSimulationPercentiles;
  /**
   * When the money runs out: the year by which half the paths have (median_year) and one in ten
   * (p10_year), null when fewer do, each with the age then of the first in-plan person alive in
   * that year (a survivor's, once the first has died): median_person_uuid / median_name and
   * p10_person_uuid / p10_name. person_uuid and name are the first in-plan person's.
   */
  depletion: {
    person_uuid: string | null;
    name: string | null;
    depleted_share: number;
    median_year: number | null;
    p10_year: number | null;
    median_person_uuid: string | null;
    median_name: string | null;
    p10_person_uuid: string | null;
    p10_name: string | null;
    median_age: number | null;
    p10_age: number | null;
  };
  /** How the paths are drawn, in a few sentences. */
  method: string;
  assumptions: {
    /** Each class's real geometric mean return, percent a year, the draws are centred on. */
    real_geometric_percent: { stock: number; bond: number; cash: number };
    volatility_percent: { stock: number; bond: number; cash: number };
    correlation: { stock_bond: number; stock_cash: number; bond_cash: number };
    as_of: string;
    sources: { label: string; url: string; note: string }[];
  };
}

/** A figure by account treatment, in dollars (decimal text). */
export type TreatmentAmounts = Record<ModelTaxTreatment, string>;

/** One year of the projection, compact (`detail=summary`). Amounts are decimal text in today's dollars. */
export interface RetirementProjectionYearSummary {
  year: number;
  /** 12, or the months left of the start year. */
  months: number;
  ages: { person_uuid: string; age_years: number }[];
  /** At the year's end, after growth. */
  total_balance: string;
  income_total: string;
  spending_total: string;
  contributions: string;
  withdrawals_total: string;
  taxes: string;
  /** The tax mode the year was taxed in: `federal` (the brackets) or `flat` (the flat effective rates). */
  tax_mode: 'federal' | 'flat';
  /** Required minimum distributions taken (federal mode; 0 in flat). */
  rmd: string;
  /** The federal ordinary-income bracket of the next dollar of ordinary income, in percent: not the rate on long-term gains, the NIIT or the state's (null in flat mode). */
  marginal_rate_percent: number | null;
  surplus: string;
  shortfall: string;
  /** Each in-plan person: alive this year (a person dies at the end of the year they reach their death age). */
  alive: { person_uuid: string; alive: boolean }[];
  /** `married` while a married couple (self and spouse) both live, else `single`. */
  filing_status: RetirementFilingStatus;
  /** Whether spending is at the survivor share this year (an adult of the plan, self, spouse or partner, has died and another lives on). */
  survivor_household: boolean;
}

/** One year of the projection, whole (`detail=years`). */
export interface RetirementProjectionYearDetail extends RetirementProjectionYearSummary {
  balances: TreatmentAmounts;
  income: { salary: string; social_security: string; pension_annuity: string; other: string; total: string };
  spending: { essential: string; optional: string; total: string };
  withdrawals: TreatmentAmounts;
  /** Social Security by in-plan person: their own, the spousal top-up and the survivor top-up (the plan's cut applied). */
  social_security_by_person: { person_uuid: string; own: string; spousal: string; survivor: string; total: string }[];
  /**
   * The year's taxes by kind (federal mode; in flat mode only `total` is filled): the federal tax on
   * ordinary income, on long-term gains, the net investment income tax, the flat state tax and payroll
   * tax; the taxable part of Social Security, the required distributions, AGI, taxable income, the
   * long-term gains withdrawn, and the number of returns (a joint one, or one or two single).
   */
  tax: {
    mode: 'federal' | 'flat';
    federal_ordinary: string;
    capital_gains: string;
    niit: string;
    state: string;
    payroll: string;
    total: string;
    taxable_social_security: string;
    rmd: string;
    agi: string;
    taxable_income: string;
    capital_gains_income: string;
    marginal_rate_percent: number | null;
    returns: number;
  };
}

/** A plan person as the projection reads them, with their Social Security worked out. */
export interface RetirementProjectionPerson {
  person_uuid: string;
  name: string;
  relationship: HouseholdRelationship;
  birth_date: string;
  in_plan: boolean;
  /** As planned, in months (null: already retired or not working). */
  retirement_age_months: number | null;
  planning_age_years: number;
  /** Social Security's full retirement age for their birth date, in months. */
  full_retirement_age_months: number;
  /** The claim age the projection uses: the plan's, else full retirement age. */
  ss_claim_age_months: number;
  /** The share of the benefit at full retirement age a claim at that age pays. */
  ss_claim_factor: number;
  /**
   * Today's dollars a month at full retirement age, as the plan uses it (null: none): computed from
   * their SSA Statement's earnings record at their planned retirement age when they have one
   * (`ss_benefit_source` statement), else as typed.
   */
  ss_benefit_at_fra: string | null;
  /** `statement`: computed from the uploaded SSA Statement; `typed`: the figure entered; `none`. */
  ss_benefit_source: 'statement' | 'typed' | 'none';
  /** The figure typed, kept but not used while there is a statement (null: none). */
  ss_typed_benefit_at_fra: string | null;
  /**
   * With a statement: its date; SSA's estimate at full retirement age (which assumes work goes on
   * at the latest earnings until then); our computation of that same assumption (to compare); the
   * credits (posted and planned) and whether they reach 40; and the AIME. Null without one.
   */
  ss_statement: {
    statement_date: string;
    ssa_full_retirement_estimate: string | null;
    statement_assumption_benefit: string;
    credits: number;
    insured: boolean;
    aime: string;
  } | null;
  /** Today's dollars a month from the claim age (before the plan's ss_cut); 0 for a person the plan doesn't model, as the engine counts them. */
  ss_monthly_benefit: string;
  /** The age they die at in the projection, in years: the plan's death age, else the planning age. Null for a person the plan doesn't model. */
  death_age_years: number | null;
  /** The year they die in (at its end); null for a person the plan doesn't model. */
  death_year: number | null;
  /**
   * `spouse`: married in the plan (self and spouse), so spousal and survivor benefits apply;
   * `partner_not_eligible`: an unmarried couple, which Social Security pays neither; null otherwise.
   */
  spouse_eligibility: 'spouse' | 'partner_not_eligible' | null;
  /** The spousal top-up on their own benefit a month (before the cut), from `start_age_months` until either dies; null when none is due. */
  ss_spousal: { start_age_months: number; start_year: number; monthly_benefit: string } | null;
  /**
   * After their spouse's death (as the projection has it), the benefit a month (before the cut):
   * the larger of their own and the survivor benefit, from `start_age_months`; `top_up` is its excess
   * over their own. Null when none is due (not married, they die first, or the spouse has no benefit).
   */
  ss_survivor: { start_age_months: number; start_year: number; monthly_benefit: string; top_up: string } | null;
}

/** GET /api/retirement/plans/:uuid/projection: the engine run on the server over the plan's model, the same code the page runs. */
export interface RetirementProjectionAnswer {
  plan: RetirementModelAnswer['plan'];
  start_date: string;
  detail: RetirementProjectionDetail;
  summary: {
    /** No shortfall, and the ending balance at or above the target. */
    success: boolean;
    /** The first year with a shortfall; null when there is none. */
    depletion_year: number | null;
    /** The last year projected. */
    final_year: number | null;
    ending_balance: string;
    total_shortfall: string;
    target_ending_balance: string;
  };
  /** For each working in-plan person: the earliest retirement (by month, up to 75) at which the plan succeeds, the others at their plan ages. */
  earliest_retirement: {
    person_uuid: string;
    name: string;
    planned_age_months: number | null;
    /** Null when no age up to 75 succeeds. */
    age_months: number | null;
    date: string | null;
  }[];
  /** The most spending the plan supports (see maxSustainableSpending). */
  sustainable_spending: {
    scope: 'optional' | 'all';
    multiplier: number;
    /** The spending at that scale in `year`, today's dollars a month. */
    monthly_spending: string;
    /** The first full calendar year of the household's retirement (the last year projected when the plan ends before one). */
    year: number | null;
    achievable: boolean;
    /** True when the plan supports more than `monthly_spending`: the search stopped at its bound still succeeding. */
    capped: boolean;
  };
  people: RetirementProjectionPerson[];
  years: RetirementProjectionYearSummary[] | RetirementProjectionYearDetail[];
  /** The market simulation, with `simulate=true`; null without. */
  simulation: RetirementProjectionSimulation | null;
  warnings: RetirementModelWarning[];
  /** The hypothetical legend every projection is shown with. */
  disclosure: string;
  assumptions: {
    /** The effective settings: the defaults, the base's and the scenario's, merged. */
    settings: RetirementPlanSettings;
    /** The nominal returns the settings choose, in percent a year, before fees. */
    returns: RetirementReturns;
    return_set: { id: RetirementReturnSetId; label: string; as_of: string | null; source_url: string | null; source_note: string | null };
    /** The tax engine: the mode, the published tables' years and sources, and what isn't modelled. */
    tax: { mode: 'federal' | 'flat'; as_of: string; table_years: number[]; sources: { label: string; url: string; note: string }[]; not_modelled: string };
  };
}
