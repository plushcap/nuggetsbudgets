import type { RetirementConfidence } from './retirementConfidence.js';
import type { RetirementAssumedItem } from './retirementAssumed.js';
import type { OwnSwingStock } from './retirementOwnStock.js';
import { z } from 'zod';
import {
  calendarDay,
  decimalInput,
  isNonNegativeDecimal,
  queryBoolean,
  queryEnum,
  queryInt,
  readDecimal,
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
  contributionSplitSchema,
  taxSplitShapeSchema,
  householdRelationship,
  householdSex,
  inflationClass,
  milestoneKind,
  spendingMilestoneKind,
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
import { SCENARIO_FIELD_GROUPS, scenarioFields, type ScenarioRowKind } from './retirementScenario.js';
import { RETIREMENT_AMOUNT_MAX_TEXT, RETIREMENT_SALARY_GROWTH_MAX_PERCENT, RETIREMENT_SALARY_GROWTH_MIN_PERCENT, type RetirementFieldProblem } from './retirementValidation.js';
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

/**
 * Money of a plan: zero or more, at most 2 decimals, what numeric(12,2) holds (else 400, never
 * rounded). Too large says the most it may be ("annual_salary must be at most 9,999,999,999.99").
 */
const planAmount = (field: string) =>
  z
    .union([z.number(), z.string().trim()], { error: `${field} must be an amount` })
    .superRefine((value, context) => {
      const read = readDecimal(value, 2, 12);
      if ('problem' in read) {
        const message =
          read.problem === 'range'
            ? typeof value === 'string' && value.trim().startsWith('-')
              ? `${field} must be zero or more`
              : `${field} must be at most ${RETIREMENT_AMOUNT_MAX_TEXT}`
            : read.problem === 'scale'
              ? `${field} must be an amount with at most 2 decimal places`
              : `${field} must be an amount`;
        context.addIssue({ code: 'custom', message, continue: false });
        return;
      }
      if (!isNonNegativeDecimal(value)) context.addIssue({ code: 'custom', message: `${field} must be zero or more` });
    });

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
  /** A child of 18 still in high school: their Social Security child's benefit runs to 19. Only for a child (else 400). */
  in_high_school: z.boolean({ error: 'in_high_school must be true or false' }).optional(),
  /**
   * A former spouse whose record may pay a divorced spouse's benefit (an adult's only, else 400);
   * null removes it. Their benefit at full retirement age, birth date and the marriage's length;
   * the divorce's date (null: more than two years ago) and, when they have died, the day.
   */
  former_spouse: z
    .object({
      benefit_at_fra: decimalInput(2, 'former_spouse.benefit_at_fra must be an amount', { precision: 12 }).refine(isNonNegativeDecimal, 'former_spouse.benefit_at_fra must be zero or more'),
      birth_date: calendarDay,
      marriage_years: wholeNumberInput(0, 100, 'former_spouse.marriage_years must be a whole number of years from 0 to 100'),
      divorce_date: calendarDay.nullable().optional(),
      death_date: calendarDay.nullable().optional(),
    })
    .strict()
    .nullable()
    .optional(),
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
  in_high_school: z.boolean(),
  former_spouse: z
    .object({ benefit_at_fra: responseAmount, birth_date: dayText, marriage_years: z.number().int(), divorce_date: dayText.nullable(), death_date: dayText.nullable() })
    .nullable(),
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
export const retirementPlanCreateSchema = z
  .object({
    name: text('name', 100),
    parent_plan_uuid: z.uuid({ error: 'parent_plan_uuid must be a plan uuid' }).nullable().optional(),
    notes: z.string().max(10_000).nullable().optional(),
    /**
     * A scenario of the same base to duplicate (with parent_plan_uuid): the new scenario starts with
     * a copy of its settings and every row it has (people, accounts, spending, cash flows and their
     * changes and removals), each overriding what it overrides. The base itself is 400
     * CANNOT_COPY_BASE (a new scenario starts as the base: leave this out); another plan's
     * scenario, 400 INVALID_REFERENCE.
     */
    copy_from_plan_uuid: z.uuid({ error: 'copy_from_plan_uuid must be a scenario uuid' }).optional(),
  })
  .refine((body) => body.copy_from_plan_uuid === undefined || (body.parent_plan_uuid !== undefined && body.parent_plan_uuid !== null), {
    error: 'copy_from_plan_uuid copies a scenario into a new scenario: send parent_plan_uuid, the base plan, with it',
    path: ['parent_plan_uuid'],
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

const salaryGrowthMessage = `Raises above inflation must be from ${RETIREMENT_SALARY_GROWTH_MIN_PERCENT}% to ${RETIREMENT_SALARY_GROWTH_MAX_PERCENT}% a year (salary_growth_percent)`;

export const retirementPlanPersonBodySchema = z
  .object({
    /**
     * Whether the plan models them (default true). false takes them out of the plan and keeps their
     * figures, so true puts them back as they were; DELETE removes the row (in a scenario: back to the base's).
     */
    in_plan: z.boolean({ error: 'in_plan must be true or false' }),
    /** The age they retire at, in months (65*12+6); null is already retired or not working. */
    retirement_age_months: wholeNumberInput(0, 1440, 'retirement_age_months must be a whole number of months from 0 to 1440').nullable(),
    annual_salary: planAmount('annual_salary'),
    /** Real, above inflation, in percent a year: at most RETIREMENT_SALARY_GROWTH_MAX_PERCENT. */
    salary_growth_percent: decimalInput(3, salaryGrowthMessage, { precision: 6 }).refine(
      (v) => Number(v) >= RETIREMENT_SALARY_GROWTH_MIN_PERCENT && Number(v) <= RETIREMENT_SALARY_GROWTH_MAX_PERCENT,
      salaryGrowthMessage,
    ),
    /** Monthly, at full retirement age, in today's dollars. */
    ss_benefit_at_fra: planAmount('ss_benefit_at_fra').nullable(),
    ss_claim_age_months: wholeNumberInput(744, 840, 'ss_claim_age_months must be from 744 (62) to 840 (70)').nullable(),
    planning_age_years: wholeNumberInput(50, 120, 'planning_age_years must be from 50 to 120'),
    /** The age they die at (a scenario's lever: an early death); null is their planning age. */
    death_age_years: wholeNumberInput(0, 120, 'death_age_years must be from 0 to 120').nullable(),
    /** A benefit already being paid, a month in today's dollars, for someone past their claim: paid as typed from the plan's start. */
    ss_benefit_in_payment: planAmount('ss_benefit_in_payment').nullable(),
    /** Whether the plan buys them healthcare after work (a Marketplace premium before 65, then Medicare). */
    healthcare_included: z.boolean({ error: 'healthcare_included must be true or false' }),
    /** The Marketplace premium a month before 65, in today's dollars; null: the national benchmark for their age. */
    healthcare_pre65_monthly: planAmount('healthcare_pre65_monthly').nullable(),
    /** Medicare's cost a month from 65 (Part B, Part D and a Medigap plan), in today's dollars; null: the national figures. */
    healthcare_medicare_monthly: planAmount('healthcare_medicare_monthly').nullable(),
    /** The day the salary was last set: set to today when the salary changes, unless sent; for an "out of date" warning after a year. */
    salary_as_of: calendarDay.nullable(),
    /** The day the typed Social Security benefit (at full retirement age, or in payment) was last set, as salary_as_of. */
    ss_benefit_as_of: calendarDay.nullable(),
    /** The age a married survivor takes the survivor benefit at, in months (720, 60, to 840, 70); null: their own claim age. */
    ss_survivor_claim_age_months: wholeNumberInput(720, 840, 'ss_survivor_claim_age_months must be from 720 (60) to 840 (70)').nullable(),
    /** A child's or dependent's: the age in years the plan covers their healthcare until (0 to 30); null: 26, the ACA's limit. */
    healthcare_cover_until_age: wholeNumberInput(0, 30, 'healthcare_cover_until_age must be a whole number of years from 0 to 30').nullable(),
    /** The plan's own row's `updated_at` as read: a change saved since (or the row gone) is 409 STALE_WRITE. */
    if_updated_at: ifUpdatedAt,
  })
  .partial();
export type RetirementPlanPersonBody = z.infer<typeof retirementPlanPersonBodySchema>;

export const retirementPlanPersonSchema = z.object({
  uuid: z.uuid().nullable(),
  person_uuid: z.uuid(),
  in_plan: z.boolean(),
  retirement_age_months: z.number().int().nullable(),
  annual_salary: responseAmount,
  salary_growth_percent: responseDecimal,
  ss_benefit_at_fra: nullableResponseAmount,
  ss_claim_age_months: z.number().int().nullable(),
  planning_age_years: z.number().int(),
  death_age_years: z.number().int().nullable(),
  ss_benefit_in_payment: nullableResponseAmount,
  healthcare_included: z.boolean(),
  healthcare_pre65_monthly: nullableResponseAmount,
  healthcare_medicare_monthly: nullableResponseAmount,
  salary_as_of: dayText.nullable(),
  ss_benefit_as_of: dayText.nullable(),
  ss_survivor_claim_age_months: z.number().int().nullable(),
  healthcare_cover_until_age: z.number().int().nullable(),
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
     * A workplace plan's after-tax (not Roth) money from the member, a year: held to the plan's
     * annual-additions limit (415(c)) with the employer's money, never to the deferral limit, and
     * cut first when they don't fit. 0: none. Another kind of account ignores it.
     */
    annual_after_tax_contribution: planAmount('annual_after_tax_contribution'),
    /** Whether the after-tax money is converted to Roth (in the plan, or rolled to a Roth IRA); false: it stays after-tax money. */
    after_tax_to_roth: z.boolean({ error: 'after_tax_to_roth must be true or false' }),
    /**
     * A mixed account's split of the member's own contribution, in percent (contributionSplitSchema:
     * one part will do, each with up to 6 decimals); null uses the account's tax_split. Only for a mixed account (else 400
     * VALIDATION_ERROR).
     */
    contribution_split: contributionSplitSchema.nullable(),
    /** Where the employer's contribution goes: pre-tax, or as Roth. */
    employer_contribution_treatment: employerContributionTreatment,
    /**
     * A nominal return that overrides the allocation's, in percent a year. The mix itself is the
     * account's (PUT /api/accounts/:uuid/retirement), the same in every plan and scenario.
     */
    expected_return_percent: percentInput('expected_return_percent', 3, 6, -50, 50).nullable(),
    /** The member's own contribution as a percent of the owner's salary, in place of annual_contribution (null: the amount). */
    contribution_percent: percentInput('contribution_percent', 2, 5, 0, 100).nullable(),
    /** An employer match: this percent of the member's contribution (50 in "50% up to 6%"), with employer_match_limit_percent; null: none. */
    employer_match_percent: percentInput('employer_match_percent', 2, 6, 0, 200).nullable(),
    /** The salary percent the match is on (6 in "50% up to 6%"); set and cleared with employer_match_percent. */
    employer_match_limit_percent: percentInput('employer_match_limit_percent', 2, 5, 0, 100).nullable(),
    /** The day the contributions were last set: set to today when any of them changes, unless sent; for an "out of date" warning after a year. */
    contributions_as_of: calendarDay.nullable(),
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
  /** Whether the plan includes it: the row's choice, or the account's default when the row makes none (included_chosen false). */
  included: z.boolean(),
  /** Whether `included` is the plan's own choice (a base plan's row sent one other than the account's default); else it follows the default. */
  included_chosen: z.boolean().optional(),
  annual_contribution: responseAmount,
  annual_employer_contribution: responseAmount,
  annual_after_tax_contribution: responseAmount,
  after_tax_to_roth: z.boolean(),
  contribution_split: taxSplitShapeSchema.nullable(),
  employer_contribution_treatment: employerContributionTreatment,
  expected_return_percent: nullableResponseDecimal,
  contribution_percent: nullableResponseDecimal,
  employer_match_percent: nullableResponseDecimal,
  employer_match_limit_percent: nullableResponseDecimal,
  contributions_as_of: dayText.nullable(),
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
    milestone_kind: spendingMilestoneKind.nullable(),
    /** For `retirement`, whose (null: the household's retirement, when the last working person retires); for `person_age`, whose age. */
    milestone_person_id: personRef('milestone_person_id').nullable(),
    milestone_age_years: wholeNumberInput(0, 120, 'milestone_age_years must be from 0 to 120').nullable(),
    milestone_date: calendarDay.nullable(),
    /** For `loan_payoff`: the loan, mortgage or line of credit account whose payoff ends the item (its uuid). */
    milestone_account_uuid: z.uuid({ error: 'milestone_account_uuid must be the uuid of a loan account' }).nullable(),
    inflation_class: inflationClass,
    follows_curve: z.boolean({ error: 'follows_curve must be true or false' }),
    /** Whether the item's one-off months (over 3 times its median month and $500) count in its actual figure; left out by default. */
    include_one_offs: z.boolean({ error: 'include_one_offs must be true or false' }),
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
  milestone_kind: spendingMilestoneKind.nullable(),
  milestone_person_id: z.number().int().nullable(),
  milestone_age_years: z.number().int().nullable(),
  milestone_date: nullableDayText,
  milestone_account_uuid: z.uuid().nullable(),
  inflation_class: inflationClass,
  follows_curve: z.boolean(),
  include_one_offs: z.boolean(),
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
  milestone_account_id?: number | null;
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
  const account = row.milestone_account_id ?? null;
  if (row.milestone_kind === 'loan_payoff') {
    if (account === null) return { field: 'milestone_account_uuid', message: 'A loan payoff milestone needs milestone_account_uuid: the loan’s account.', missing: true };
    if (row.milestone_person_id !== null || row.milestone_age_years !== null || row.milestone_date !== null) {
      return { field: 'milestone_kind', message: 'A loan payoff milestone takes the loan’s account only: no person, age or date.' };
    }
    return null;
  }
  if (account !== null) return { field: 'milestone_account_uuid', message: 'milestone_account_uuid is only for a loan payoff milestone.' };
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
  every_n_years: wholeNumberInput(1, 100, 'Every N years must be a whole number from 1 to 100 (every_n_years)').nullable(),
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

/** The kinds of cash flow whose amount must be above zero: a pension or annuity of nothing is a mistake. */
const PAID_KINDS: readonly string[] = [cashFlowKind.enum.pension, cashFlowKind.enum.annuity];

/**
 * Why a cash flow's amount doesn't fit its kind, or null: a pension or an annuity pays more than
 * zero. The server checks it when a write sends the kind or the amount; a form checks it too.
 */
export function cashFlowAmountProblem(row: { kind: string; amount: number | string }): RetirementFieldProblem | null {
  if (PAID_KINDS.includes(row.kind) && !(Number(row.amount) > 0)) {
    return { field: 'amount', message: `A ${row.kind === cashFlowKind.enum.annuity ? 'annuity' : 'pension'} pays something: give its Amount, more than 0.` };
  }
  return null;
}

// ---------------------------------------------------------------------------
// One field of a scenario's row back to the base's:
// DELETE /api/retirement/plans/:uuid/{people|accounts|spending|cash-flows}/:rowUuid?fields=a,b

/** The names a field takes in the API that aren't its column's (a spending row's loan is named by its uuid). */
const FIELD_ALIASES: Partial<Record<ScenarioRowKind, Record<string, string>>> = {
  spending: { milestone_account_uuid: 'milestone_account_id' },
};

/**
 * `fields`: a comma-separated list of the kind's fields a scenario can override. Each takes the
 * fields it goes with (SCENARIO_FIELD_GROUPS: a fate with its milestone). Absent, the route
 * removes the whole row. Empty, or a name the kind doesn't have, is 400.
 */
function rowFieldsQuery(kind: ScenarioRowKind) {
  const aliases = FIELD_ALIASES[kind] ?? {};
  const known = new Set(scenarioFields(kind));
  const names = [...scenarioFields(kind).map((f) => Object.entries(aliases).find(([, column]) => column === f)?.[0] ?? f)];
  const message = `fields must be a comma-separated list of: ${names.join(', ')}`;
  const list = z
    .string({ error: message })
    .max(2_000, { error: message, abort: true })
    .transform((text) => text.split(',').map((f) => f.trim()).filter((f) => f.length > 0).map((f) => aliases[f] ?? f))
    .superRefine((fields, context) => {
      const unknown = fields.filter((f) => !known.has(f));
      if (fields.length === 0 || unknown.length > 0) {
        context.addIssue({ code: 'custom', message: unknown.length > 0 ? `${unknown.slice(0, 5).join(', ')}: not a field of this row. ${message}` : message });
      }
    });
  // Only an absent parameter means the whole row: an empty one (`?fields=`) names no field, and is refused.
  return z.object({ fields: list.optional() });
}

export const retirementPersonFieldsQuery = rowFieldsQuery('people');
export const retirementAccountFieldsQuery = rowFieldsQuery('accounts');
export const retirementSpendingFieldsQuery = rowFieldsQuery('spending');
export const retirementCashFlowFieldsQuery = rowFieldsQuery('cash_flows');
export type RetirementRowFieldsQuery = z.infer<typeof retirementPersonFieldsQuery>;

/** Every field a kind's `fields` takes, as the API names them (for a page's "use base" of one field). */
export function retirementResettableFields(kind: ScenarioRowKind): string[] {
  const aliases = FIELD_ALIASES[kind] ?? {};
  return (SCENARIO_FIELD_GROUPS[kind] as readonly (readonly string[])[]).flat().map((f) => Object.entries(aliases).find(([, column]) => column === f)?.[0] ?? f);
}

// ---------------------------------------------------------------------------
// Bulk edits: PUT /api/retirement/plans/:uuid/accounts, POST /api/retirement/plans/:uuid/cash-flows/bulk

/** The most accounts or cash flows one bulk edit may name. */
export const RETIREMENT_ROWS_BULK_MAX = 200;

const uuidList = (field: string, what: string) => {
  const message = `${field} must be the uuids of 1 to ${RETIREMENT_ROWS_BULK_MAX} ${what}, each once`;
  return z
    .array(z.uuid({ error: message }), { error: message })
    .min(1, message)
    .max(RETIREMENT_ROWS_BULK_MAX, message)
    .refine((uuids) => new Set(uuids.map((u) => u.toLowerCase())).size === uuids.length, message);
};

/**
 * PUT /api/retirement/plans/:uuid/accounts body: the same settings for several accounts of the
 * ledger, all or none. Each account's row is written as a single PUT of `settings` writes it (laid
 * over its row, or the base's in a scenario; the 40-account limit checked), one after another in
 * the order sent; the first that can't be saved refuses the lot, naming the account
 * (`account_uuid`). At least one setting.
 */
export const retirementAccountsBulkBodySchema = z.object({
  account_uuids: uuidList('account_uuids', 'accounts'),
  settings: retirementAccountSettingsBodySchema
    .omit({ if_updated_at: true })
    .refine((body) => Object.values(body).some((value) => value !== undefined), { error: 'Send at least one setting to apply', path: ['included'] }),
});
export type RetirementAccountsBulkBody = z.infer<typeof retirementAccountsBulkBodySchema>;

/** Its answer: how many accounts' rows it wrote. */
export const retirementAccountsBulkResponseSchema = z.object({ saved: z.number().int().nonnegative() });
export type RetirementAccountsBulkResult = z.infer<typeof retirementAccountsBulkResponseSchema>;

/** The timing a bulk change of cash flows may set: the start and the end, each with its person, age and date. */
export const retirementCashFlowTimingSchema = z
  .object({
    start_kind: cashFlowFields.start_kind,
    start_person_id: cashFlowFields.start_person_id,
    start_age_years: cashFlowFields.start_age_years,
    start_date: cashFlowFields.start_date,
    end_kind: cashFlowFields.end_kind,
    end_person_id: cashFlowFields.end_person_id,
    end_age_years: cashFlowFields.end_age_years,
    end_date: cashFlowFields.end_date,
  })
  .partial()
  .strict()
  .refine((body) => Object.values(body).some((value) => value !== undefined), { error: 'Send a start or an end to change', path: ['start_kind'] });

/**
 * POST /api/retirement/plans/:uuid/cash-flows/bulk body, all or none: `delete` takes the flows out
 * of the plan (in a base plan, deleted; in a scenario, its own additions deleted and the base's
 * flows, or its changes of them, left out of the scenario, as its Remove does); `update` sets their
 * start or end (`changes`; a start_kind or end_kind sent without the rest of its group clears the
 * rest), each flow as a single PUT sets it (in a scenario a base flow gets a change of its own).
 * Each uuid names a flow the plan reads: its own, or in a scenario one of the base's. The first
 * flow that can't be changed refuses the lot, naming it (`cash_flow_uuid`).
 */
export const retirementCashFlowsBulkBodySchema = z.discriminatedUnion(
  'action',
  [
    z.object({ action: z.literal('delete'), flow_uuids: uuidList('flow_uuids', 'cash flows') }).strict(),
    z.object({ action: z.literal('update'), flow_uuids: uuidList('flow_uuids', 'cash flows'), changes: retirementCashFlowTimingSchema }).strict(),
  ],
  { error: 'action must be delete or update' },
);
export type RetirementCashFlowsBulkBody = z.infer<typeof retirementCashFlowsBulkBodySchema>;

/** Its answer: how many flows it changed. */
export const retirementCashFlowsBulkResponseSchema = z.object({ changed: z.number().int().nonnegative() });
export type RetirementCashFlowsBulkResult = z.infer<typeof retirementCashFlowsBulkResponseSchema>;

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
  /**
   * The item's category (null: none): a top-level category or one under it. Its name has the
   * names between it and its top-level category before it ("Budget › Groceries").
   */
  category_uuid: string | null;
  category_name: string | null;
  /** The top-level category the item's category is under, at any depth (null when it is one). */
  parent_category_uuid: string | null;
  parent_category_name: string | null;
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
  /**
   * The months of its history left out of the actual figure as one-offs (a month more than
   * {@link ONE_OFF_MULTIPLE} times the item's median month and over {@link ONE_OFF_MIN_CENTS}):
   * each month ('YYYY-MM') and its spend, in cents. Left out unless the row's `include_one_offs`.
   */
  one_offs: { month: string; cents: number }[];
  /** The actual figure with the one-offs counted, today's dollars a month (the same as `actual_monthly_cents` with none). */
  actual_with_one_offs_monthly_cents: number;
  /** Whether the actual figure rests on fewer than 12 months of history. */
  short_history: boolean;
  /**
   * The loan or mortgage account the item pays (its transactions in the window are transfers
   * into it), with that loan's payoff: the item's default fate ends then (`loan_payoff`).
   */
  loan_account_uuid: string | null;
  /** The month the loan is paid off ('YYYY-MM-DD', its first), as derived; null when it can't be. */
  loan_payoff_date: string | null;
  /**
   * What the item's default fate changes it by then, in percent, when its payment has escrow in it
   * (taxes and insurance go on once the loan is paid off); null when it ends.
   */
  loan_change_percent: number | null;
}

/** A one-off month is more than this multiple of the item's median month … */
export const ONE_OFF_MULTIPLE = 3;
/** … and more than this, in cents. */
export const ONE_OFF_MIN_CENTS = 50_000;

/**
 * A loan, mortgage or line of credit the ledger owes on (a liability account with a balance), for
 * the Spending tab: what is owed, the average payment a month booked into it over the 12 months
 * (transfers and payments in), and when it is paid off at the pace the balance fell over those
 * months (the balance 12 months ago less today's, a month: so interest is in it); null when the
 * balance didn't fall.
 */
export interface RetirementLiabilityMeta {
  account_uuid: string;
  name: string;
  account_type: string;
  owed_cents: number;
  monthly_payment_cents: number;
  payoff_date: string | null;
  /** The Expense and Transfer: Payment budget items whose window transactions pay it. */
  budget_item_uuids: string[];
}

/**
 * What the spending figures leave out, for the Spending tab's "Spending basis" note and the
 * SPENDING_UNDERSTATED warning: over the window the actual figures average (12 complete months),
 * the transactions not yet reviewed (counted as filed, which may be under no item), the spend of
 * items archived since (no longer in the plan), and loan payments booked as transfers (in no
 * expense item, so not spending unless a loan's payment line is in the plan).
 */
export interface RetirementSpendingBasis {
  window_start: string;
  window_end: string;
  unreviewed: { count: number; cents: number };
  archived: { count: number; monthly_cents: number; names: string[] };
  loan_transfers: { count: number; monthly_cents: number };
}

/** An Income budget item, for the page to show beside the salary figure. */
export interface RetirementIncomeHint {
  budget_item_uuid: string;
  name: string;
  actual_monthly_cents: number;
  history_months: number;
  planned_monthly_cents: number;
}

/**
 * Why a paycheck hint has no year of pay: `not_paid_recently`, no job of theirs is current (none
 * paid within its own gap and 5 days, or 45 days when how often isn't known); `one_paycheck`, a
 * current job has one paycheck so far (and no pay period of 7 days or more to tell how often it
 * pays); `no_regular_pay`, their current jobs pay only bonuses, commissions or other earnings.
 */
export const PAYCHECK_ANNUAL_UNAVAILABLE = ['not_paid_recently', 'one_paycheck', 'no_regular_pay'] as const;
export type PaycheckAnnualUnavailable = (typeof PAYCHECK_ANNUAL_UNAVAILABLE)[number];

/**
 * One job of a person's (their paychecks from one employer) in the 12 months, as its paychecks
 * run now. Regular earnings are the line items of the categories that count as `regular_pay`,
 * and those that count as `commission_pay` when they came on at least 3 of the job's last 4
 * regular paydays (all of them, with fewer); irregular ones are those of the categories that
 * count as `irregular_pay`, and other commission. A category that counts as nothing, or as
 * `stock_vest_pay` (the plan counts vests from the stock grants), isn't pay here. A regular payday is a pay date with regular earnings (commission aside).
 */
export interface RetirementPaycheckJob {
  employer: { uuid: string; name: string };
  /** Its last pay date in the 12 months. */
  last_pay_date: string;
  regular_paydays: number;
  /**
   * How often it pays, from the last (up to) 4 gaps between its regular paydays, by their middle
   * gap (the upper middle of an even count): 7 days is 52; 13–16 days is 26 when the paydays are
   * on one two-week cycle (a day either way), else 24 (twice a month) when each is within 3 days
   * of one of two days of the month (the month's last day being one), else 24 or 26 by their mean
   * gap (14.6 days or more: 24); 26–35 days is 13 with two gaps or more whose mean is 27.5–28.5
   * days, else 12; another gap 365 ÷ it, rounded. With one, its pay period when it states one of
   * 7 days or more: a calendar month 12, half of one (1st–15th, 16th–last) 24, else by its days.
   * Null when it can't be told.
   */
  paychecks_a_year: number | null;
  /**
   * Still paid: today is within 365 ÷ paychecks_a_year + 5 days of its last regular payday (45
   * days with no schedule; from its last payday, with no regular one). A side job beside it
   * doesn't end it; after a change of job the old one counts until that has passed.
   */
  current: boolean;
  /** Its regular earnings a payday: the middle of its last (up to) 3 regular paydays' (the larger of two), so a raise shows after two. Null with no regular payday. */
  regular_per_payday_cents: number | null;
  /** regular_per_payday_cents × paychecks_a_year; null when either is unknown. */
  regular_annual_cents: number | null;
  /** Its irregular earnings in the 12 months; of the same type paid twice 330–400 days apart (a yearly bonus paid a little early), the later only. */
  irregular_cents: number;
  /**
   * The premiums (the categories that count as `health_premium`) it takes now, a month: the
   * middle of its last (up to) 3 paydays that took any × how often those paydays come ÷ 12: 24 for
   * a job paid every two weeks that takes none from a month's third payday and one from each
   * other, else by the rules of paychecks_a_year from their recent gaps (with one, its pay
   * period's, else the job's).
   * Null when it isn't current, or took none within max(2 of those gaps, 45 days) of its last payday.
   */
  premiums_monthly_cents: number | null;
}

/** One premium category's share of a hint's premiums a month (its name is the ledger's own). */
export interface RetirementPaycheckPremium {
  uuid: string;
  name: string;
  monthly_cents: number;
}

/**
 * What a household person's paychecks say, for the People (salary), Accounts (deferrals and the
 * match), Healthcare (premiums) and Spending tabs: one per person with a paycheck dated on or
 * before the household's today (later ones aren't counted anywhere here). A line item means what
 * its category counts as (PAYCHECK_COUNTS_AS), whatever the category or its group is called.
 * A run rate per job (RetirementPaycheckJob), from the 12 months: pay dates from the day after
 * today, 12 months back, to today. Money is integer cents, deductions as the positive amounts
 * taken from pay; days are 'YYYY-MM-DD'.
 */
export interface RetirementPaycheckHint {
  person_uuid: string;
  /** Their last paycheck's pay date. */
  last_pay_date: string;
  /** Their jobs paid in the 12 months, the last paid first. */
  jobs: RetirementPaycheckJob[];
  /**
   * A year's pay now: the current jobs' regular pay a year (each with a schedule), plus the current
   * jobs' bonuses, commissions and other earnings of the 12 months, once. Jobs no longer paid don't
   * count. `annual_cents` is null when no current job has a schedule (`unavailable` says why).
   */
  earnings: {
    window_start: string;
    window_end: string;
    annual_cents: number | null;
    regular_annual_cents: number;
    irregular_cents: number;
    unavailable: PaycheckAnnualUnavailable | null;
  };
  /**
   * This calendar year's paychecks (today's year, to today), every job's: their own deferrals to
   * workplace plans (PAYCHECK_DEFERRAL_COUNTS_AS, pre-tax and Roth together; `roth_cents` the Roth
   * part), against the year's elective-deferral (402(g)) limit with the catch-up for their age at
   * the year's end (contributionLimitsFor; `catch_up_cents` its catch-up part, `limit_year` the
   * year of the IRS table it is from), and the employer's match (`employer_retirement_match`).
   * `after_tax_cents` is their after-tax money (`after_tax_retirement_deferral`): not a deferral,
   * so not in the total, held only to the annual-additions limit (415(c)). Null when no paycheck
   * is dated this year.
   */
  deferrals: {
    year: number;
    total_cents: number;
    roth_cents: number;
    after_tax_cents: number;
    limit_cents: number;
    catch_up_cents: number;
    limit_year: number;
    employer_match_cents: number;
  } | null;
  /**
   * The premiums taken from their pay now, a month: their current jobs' (premiums_monthly_cents),
   * and each premium category's the same way (its uuid and name; those with a figure, in the
   * tree's order). Null when none takes any.
   */
  premiums: {
    monthly_cents: number;
    by_category: RetirementPaycheckPremium[];
  } | null;
  /**
   * Their own money into workplace plans by source, each calendar year: last year's and this
   * year's to today, every job's, the earlier year first; a year with none of it is left out. For
   * a workplace plan's amounts (the Accounts tab fills them from a year).
   */
  contributions_by_year: RetirementPaycheckContributionYear[];
}

/** A calendar year of a person's own money into workplace plans, from their paychecks, by source (positive cents). */
export interface RetirementPaycheckContributionYear {
  year: number;
  /** The year's last pay date: the year's figures run to it (this year's are so far). */
  through: string;
  pretax_cents: number;
  roth_cents: number;
  after_tax_cents: number;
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
   * so the last by name are left out. EARLY_WITHDRAWAL_PENALTY: the plan pays the 10% additional
   * tax on traditional money taken before 59½ (or the 20% on an HSA's for other than medical costs
   * before 65), its total said. SPENDING_UNDERSTATED: the spending figures leave things out
   * (RetirementSpendingBasis: unreviewed transactions, archived items, loan payments as transfers).
   * HEALTHCARE_DOUBLE_COUNTED: a budget item of a health-insurance category goes on after
   * retirement beside the plan's own healthcare premiums. SS_BENEFIT_MISSING: an adult of the plan
   * has no Social Security benefit, statement or benefit in payment, so the plan pays them none
   * (`person_uuid`). NO_CONTRIBUTIONS: a working adult has no contributions into any account. LOAN_END_UNSET: an
   * item that pays a loan continues for the whole plan, its payoff unknown. NOT_US_CURRENCY: the
   * ledger's currency isn't US dollars, and the plan's tax and Social Security are US federal rules.
   * INPUT_STALE: a figure typed by hand (a salary, a typed Social Security benefit or a statement,
   * an account's contributions) was last set over a year ago (`person_uuid` or `account_uuid`).
   * SS_EARNINGS_TEST: the earnings test withholds benefits of someone who claims before full
   * retirement age while earning (`person_uuid`). STOCK_PRICE_MISSING: a granted stock has
   * no price, so its vests count for nothing. STOCK_GRANTS_NOT_WORKING: someone with upcoming vests
   * the plan is set to count doesn't work in it, so none are (`person_uuid`). See retirementModelWarnings.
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
    | 'PLAN_ACCOUNT_LIMIT'
    | 'EARLY_WITHDRAWAL_PENALTY'
    | 'SPENDING_UNDERSTATED'
    | 'HEALTHCARE_DOUBLE_COUNTED'
    | 'SS_BENEFIT_MISSING'
    | 'NO_CONTRIBUTIONS'
    | 'LOAN_END_UNSET'
    | 'NOT_US_CURRENCY'
    | 'INPUT_STALE'
    | 'SS_EARNINGS_TEST'
    | 'STOCK_PRICE_MISSING'
    | 'STOCK_GRANTS_NOT_WORKING';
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
  /** What each household person's paychecks say (RetirementPaycheckHint): one per person with paychecks, in the people's order. */
  paycheck_hints: RetirementPaycheckHint[];
  cash_flows: RetirementModelCashFlowMeta[];
  removed_cash_flows: RetirementRemovedCashFlow[];
  warnings: RetirementModelWarning[];
  /** The loans the ledger owes on, with their payoff (RetirementLiabilityMeta). */
  liabilities: RetirementLiabilityMeta[];
  /** What the spending figures leave out (RetirementSpendingBasis). */
  spending_basis: RetirementSpendingBasis;
  /** The ledger's currency (General Settings), and whether the plan's US federal rules fit it (USD). */
  money: { currency: string; us: boolean };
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
  /**
   * The size and timing of the shortfalls: among the paths with one, the median total short over
   * the plan and the median first year short (with the age then, as `depletion` says ages); and the
   * share of all paths that first fall short before `early_age` (85), beside `shortfall_chance`.
   */
  shortfall: {
    median_total: string | null;
    median_first_year: number | null;
    median_first_person_uuid: string | null;
    median_first_name: string | null;
    median_first_age: number | null;
    before_age_chance: number;
    early_age: number;
  };
  /** Success rates closer than this many points are within the run's noise. */
  noise_points: number;
  /** How the paths are drawn, in a few sentences. */
  method: string;
  /** The single stocks given swings of their own beyond the market's, the largest first. */
  own_swing_stocks: OwnSwingStock[];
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
  /** The additional tax on early withdrawals, part of `taxes`. */
  early_withdrawal_penalty: string;
  /** The plan's own healthcare premiums for its people (a Marketplace plan before 65, then Medicare), part of `spending_total`. */
  healthcare: string;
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
  income: { salary: string; social_security: string; pension_annuity: string; /** Counted stock vests; absent with none that year. */ stock_vests?: string; other: string; total: string };
  spending: { essential: string; optional: string; total: string };
  withdrawals: TreatmentAmounts;
  /**
   * Social Security by in-plan person: their own, the spousal top-up, the survivor top-up, the
   * children's benefits on their record, and what the earnings test withholds of them (the plan's cut
   * applied); `total` is the four less the withheld.
   */
  social_security_by_person: { person_uuid: string; own: string; spousal: string; survivor: string; children: string; withheld: string; total: string }[];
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
  /** A benefit already in payment, a month, paid as typed from the plan's start (no claim factor); null: none. It replaces the others. */
  ss_benefit_in_payment: string | null;
  /**
   * The plan's own healthcare for them (null when left out): each premium a month in today's
   * dollars as the plan uses it now, and whether it is the default (the national averages) or their
   * own figure. The Marketplace premium is their age's today. An adult's runs from the end of work
   * to 65, then Medicare; a child's or dependent's (`cover_until_age`, the age it runs to; null for
   * an adult) from when no adult works, with no Medicare.
   */
  healthcare: { pre65_monthly: string; pre65_default: boolean; medicare_monthly: string; medicare_default: boolean; cover_until_age: number | null } | null;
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
   * the larger of their own and the survivor benefit, from `start_age_months`, as it starts; `top_up` is
   * its excess over their own once both are paid, after its recomputation for months the earnings test
   * withheld. Null when none is due (not married, they die first, or the spouse has no benefit).
   */
  ss_survivor: { start_age_months: number; start_year: number; monthly_benefit: string; top_up: string } | null;
  /** Their survivor claim age as set, in months (60 to 70); null: their own claim age. */
  ss_survivor_claim_age_months: number | null;
  /**
   * A benefit on a former spouse's record: a divorced spouse's (`spousal`, its top-up a month) or a
   * surviving divorced spouse's (`survivor`, the whole benefit), before the cut; null when none. With
   * `ineligible` the reason none is due (remarried in the plan, a marriage under 10 years).
   */
  ss_divorced: { kind: 'spousal' | 'survivor'; start_age_months: number; start_year: number; monthly_benefit: string } | null;
  ss_divorced_ineligible: 'married_in_plan' | 'marriage_too_short' | null;
  /** The children's benefits on their record: each child, while the parent is paid (`worker`) or after their death (`survivor`), a month at the start. */
  ss_children: { child_uuid: string; name: string; as: 'worker' | 'survivor'; start_year: number; end_year: number; monthly_benefit: string }[];
  /** Their record's family maximum a month, and whether it cuts the benefits on it; null without a benefit. */
  ss_family_maximum: { monthly: string; applied: boolean } | null;
  /** What the earnings test withholds of their benefits, by year, and their own benefit from full retirement age once recomputed; null when nothing is. */
  /**
   * What the earnings test withholds of their benefits, by year; their own benefit from full
   * retirement age once recomputed (`monthly_from_fra`), a survivor benefit's from their survivor full
   * retirement age (`survivor_monthly_from_fra`, null without one), and what the recomputations add a
   * month in all (`recomputed_rise`: own, spousal and survivor); null when nothing is withheld.
   */
  ss_earnings_test: {
    withheld: { year: number; amount: string; months: number }[];
    total: string;
    months: number;
    monthly_from_fra: string;
    survivor_monthly_from_fra: string | null;
    recomputed_rise: string;
    alive_at_fra: boolean;
  } | null;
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
  /**
   * The headline: the earliest retirement at the plan's target confidence on the market paths
   * (retirementConfidence), each working person's and, with two or more, all retiring together
   * (`joint`), with the steady-returns answers beside it (`steady`). `basis: steady_returns` when the
   * plan is too large to simulate: then the dates are the steady-returns ones, and say so.
   */
  confidence: RetirementConfidence;
  /** The most spending the plan supports at steady returns (see maxSustainableSpending); the simulation's `spending_supported` is at the target confidence. */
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
  /** The hypothetical legend every projection is shown with, and what the planner is and isn't (SCOPE_TEXT): not advice, US federal rules as of a date, what's left out. */
  disclosure: string;
  scope: string;
  /** Every default in force that drives the answer (assumedForYou), with the tab that changes it. */
  assumed: RetirementAssumedItem[];
  /**
   * The household's stock grants (null without any still to vest): how many shares and what they
   * are worth before tax at the plan's price, what the plan counts of them, and the plan's answer
   * with every upcoming vest its owner works to counted.
   */
  stock_grants: {
    count: RetirementPlanSettings['stock_grants']['count'];
    vests: { person_uuid: string; security_uuid: string; ticker: string; vest_date: string; shares: number; counted: string | null }[];
    counted_total: string;
    with_all: { counted_total: string; success: boolean; depletion_year: number | null; ending_balance: string };
  } | null;
  /** Every figure is in today's dollars (real terms, after inflation). */
  amounts_in: 'today';
  assumptions: {
    /** The effective settings: the defaults, the base's and the scenario's, merged. */
    settings: RetirementPlanSettings;
    /** The nominal returns the settings choose, in percent a year, before fees. */
    returns: RetirementReturns;
    return_set: { id: RetirementReturnSetId; label: string; as_of: string | null; source_url: string | null; source_note: string | null };
    /** The tax engine: the mode, the published tables' years and sources, and what isn't modelled. */
    tax: { mode: 'federal' | 'flat'; as_of: string; table_years: number[]; sources: { label: string; url: string; note: string }[]; not_modelled: string };
    /** The healthcare defaults: their date and sources (retirementHealthcare.ts). */
    healthcare: { as_of: string; medicare_monthly: string; aca_age_40_monthly: string; sources: { label: string; url: string; note: string }[] };
    /** Every built-in figure with its date and sources (RETIREMENT_FIGURES), and the oldest date: "Figures as of". */
    figures: { as_of: string; items: { id: string; label: string; as_of: string; sources: { label: string; url: string }[] }[] };
  };
}
