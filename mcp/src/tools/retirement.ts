import { z } from 'zod';
import {
  CASH_FLOW_DIRECTIONS,
  CASH_FLOW_END_KINDS,
  CASH_FLOW_FREQUENCIES,
  CASH_FLOW_KINDS,
  CASH_FLOW_START_KINDS,
  EMPLOYER_CONTRIBUTION_TREATMENTS,
  HOUSEHOLD_RELATIONSHIPS,
  HOUSEHOLD_SEXES,
  INFLATION_CLASSES,
  SPENDING_MILESTONE_KINDS,
  RETIREMENT_PROJECTION_DETAILS,
  RETIREMENT_ROUTE_SIMULATION_MAX_PATHS,
  SIMULATION_PATHS_MIN,
  SIMULATION_SEED_MAX,
  SPENDING_AMOUNT_BASES,
  SPENDING_FATES,
  SS_MAX_CLAIM_AGE_MONTHS,
  SS_STATEMENT_MAX_BYTES,
  SS_MIN_CLAIM_AGE_MONTHS,
  TAX_TREATMENTS,
  calendarDay,
  centsText,
  claimFactor,
  fullRetirementAgeMonths,
  monthlyBenefitCents,
  queryString,
  retirementAccountFieldsQuery,
  retirementCashFlowFieldsQuery,
  retirementPersonFieldsQuery,
  retirementProjectionQuery,
  retirementSpendingFieldsQuery,
} from '@nuggets/shared';
import { apiPath } from '../client.js';
import { booleanInput, decimalArg } from '../schemas.js';
import { defineTools } from './helpers.js';

/**
 * Retirement planning: the household's people, the base plan and its scenarios, a plan's people,
 * accounts, spending fates and cash flows, an account's tax facts, the plan's model and its
 * projection (worked out on the server by the engine the Retirement page runs), and a Social
 * Security claim-age helper worked out here from the same shared code.
 */

const uuid = z.string().uuid();
/** A numeric id of a row (a household person's `id`, a base cash flow's `id`). */
const rowId = () => z.coerce.number().int().positive();
const wholeNumber = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const AGES_IN_MONTHS =
  'Ages for retirement and the Social Security claim are in months: years × 12 + months (65 is 780, 66 and 6 months is 798, 67 is 804, 70 is 840).';
const TODAYS_DOLLARS = 'Amounts are in today’s money, in the ledger’s currency (get_general_settings): the projection is in real terms, and inflation is a setting.';
const SCENARIO_ROWS =
  'In a scenario, a scenario stores only the fields you send: they (with the fields they go with: a fate with its percent and milestone, a basis with its custom amount) are the row’s overridden_fields, and every other field follows the base plan’s row (or the defaults) as it is now and later. So send only what the scenario changes. Resetting (deleting) a scenario’s row means "use the base plan’s" again; in the base plan it goes back to the defaults.';

/**
 * The fields of a scenario's row to take back to the base plan's ("use base" for those fields only):
 * a list of names, or one text of names separated by commas, as models send either. At least one
 * name: fields that name nothing would send none, and the route would take the whole row back.
 */
const resetFieldsArg = () =>
  z
    .preprocess((v) => (typeof v === 'string' ? v.split(',').map((f) => f.trim()).filter((f) => f.length > 0) : v), z.array(z.string().trim().min(1).max(64)).min(1).max(40))
    .optional()
    .describe(
      'Only in a scenario: the fields to take back to the base plan’s, leaving the scenario’s other changes (each takes the fields it goes with: a fate with its milestone, a start with its person, age and date). Without it the whole row goes back. A row that then changes nothing is removed.',
    );
const fieldsText = (fields: readonly string[] | string | undefined): string | undefined =>
  fields === undefined ? undefined : (typeof fields === 'string' ? fields.split(',') : fields).map((f) => f.trim()).filter((f) => f.length > 0).join(',');

const SPLIT_DESCRIPTION =
  'A split by treatment, in percent: an object of taxable, traditional, roth, hsa, 529, cash and pension, each 0 to 100 with at most 2 decimals, summing to exactly 100, with at least two parts above zero (e.g. { "traditional": 70, "roth": 30 }).';

/**
 * A percent part of a split or a mix: a number, or a decimal number as text (as models send
 * numbers), sent on as a number.
 * Never coerced from anything else (z.coerce read null, '', false and [] as 0).
 */
const percentPartArg = () =>
  z.preprocess(
    (v) => (typeof v === 'string' && /^\s*\d+(?:\.\d+)?\s*$/.test(v) ? Number(v) : v),
    z.number({ error: 'each part must be a number, or a decimal number as text' }),
  );

/**
 * A key the tool no longer takes, refused with where it went (the tools' arguments are otherwise
 * not strict: an unknown key is dropped, which would quietly lose a mix sent the old way).
 */
const movedArg = (message: string) => z.never({ error: message }).optional().describe(`No longer taken: ${message}`);
const MIX_MOVED = 'the mix is the account’s now, the same in every plan: set it with set_account_retirement_facts (asset_mix).';

const CONTRIBUTION_SPLIT_DESCRIPTION =
  'How a mixed account’s own contribution (its deferrals) splits, in percent: as a balance split (taxable, traditional, roth, …, each 0 to 100, summing to exactly 100), but one part will do and each may have up to 6 decimals (e.g. pre-tax 23,500.00 and Roth 9,000.00 of 32,500.00: { "traditional": 72.307692, "roth": 27.692308 }; or { "roth": 100 }).';

/** A split's shape (the backend checks the sum and the parts). */
const taxSplitArg = () =>
  z
    .object({
      taxable: percentPartArg().optional(),
      traditional: percentPartArg().optional(),
      roth: percentPartArg().optional(),
      hsa: percentPartArg().optional(),
      '529': percentPartArg().optional(),
      cash: percentPartArg().optional(),
      pension: percentPartArg().optional(),
    })
    .strict();

const MIX_DESCRIPTION =
  'The account’s mix in percent, read off a statement: { "stock": 60, "bond": 35, "cash": 5 }, all three, each 0 to 100 with at most 2 decimals, summing to exactly 100. It needs its statement date (asset_mix_as_of) sent with it, or already stored; null clears it and its date.';

/** A mix's shape (the backend checks the sum and the parts). */
const assetMixArg = () => z.object({ stock: percentPartArg(), bond: percentPartArg(), cash: percentPartArg() }).strict();

/** The settings document, checked by the backend (retirementPlanSettingsPatchSchema). */
const SETTINGS_DESCRIPTION =
  'Plan settings, any of: inflation_percent (default 2.4), healthcare_extra_inflation_percent (1.5), education_extra_inflation_percent (1.5), ' +
  'return_set (vanguard_2026_09 | jpm_2027 | cautious | custom), custom_returns { stock_percent, bond_percent, cash_percent } (nominal, before fees; used with custom), ' +
  'withdrawal_order (conventional | proportional), ' +
  'tax_mode (federal, the default: the federal income tax by its brackets each year, with required minimum distributions from 72, 73 or 75 by birth year, a joint return while a married couple both live, the survivor single; flat: the flat effective rates and no required distributions), ' +
  'state_tax_percent (0 to 20, default 0: a flat state income tax on federal taxable income, federal mode), taxable_gains_share_percent (0 to 100, default 50: the long-term gains share of a taxable account’s withdrawals when its lots don’t say, federal mode), ' +
  'effective_tax_percent { traditional, taxable, roth, hsa, 529, cash, pension, salary, social_security } (flat effective rates, flat mode), ' +
  'ss_cut { enabled, from_year, percent } (Social Security benefits cut from a year), social_security_enabled (default true; false pays no one Social Security: a household outside the US system), spending_curve (flat | smile | phases), ' +
  'phases { slow_go_age, slow_go_percent, no_go_age, no_go_percent }, target { min_ending_balance } (decimal text: success also needs the ending balance at or above it), ' +
  'simulation { paths (100 to 5000, default 1000), seed (1 to 2147483647: the same seed gives the same run), target_success_percent (50 to 99, default 85: the confidence the spending supported is solved for), single_stock_swings (true, the default: one company’s stock that is 5% or more of the savings swings by itself too, by its own volatility; false: it moves only with the market) } (the market simulation). ' +
  'survivor_spending_percent (default 75: after the death of an adult of the plan, self, spouse or partner, at their death age or planning age, with another living on, budget-line and expense-flow spending is this percent of what it would have been, from the year after the death). ' +
  'stock_grants { count (none, the default: shares that haven’t vested are left out; until count_until; or all), count_until, last_days { person uuid: day after which their vests are lost }, price (lower_of_median_and_today, the default; median, average, today, or own with own_prices { security uuid: a share’s price as text }), after_vest (sell | keep), price_drops { security uuid: percent off its shares, held and unvested, from the plan’s start } } (each of its maps is replaced whole), ' +
  'layoff { enabled, person_uuid (null: the first person working), last_day, severance (decimal text), months_without_pay, next_salary (decimal text a year; null: the same salary; "0": no next job) } (pay, contributions and vests stop after last_day; try one in a scenario). ' +
  'Numbers are JSON numbers; unknown keys are refused.';

type Settings = Record<string, unknown>;
const isPlainObject = (v: unknown): v is Settings => !!v && typeof v === 'object' && !Array.isArray(v);

/** `patch` laid over `stored`, one nested object deep (the settings' depth). */
function mergeSettings(stored: Settings, patch: Settings): Settings {
  const out: Settings = { ...stored };
  for (const [key, value] of Object.entries(patch)) {
    const before = out[key];
    out[key] = isPlainObject(before) && isPlainObject(value) ? { ...before, ...value } : value;
  }
  return out;
}

/** Cents from an amount of at most 2 decimals, exactly; null when it isn't one. */
function exactCents(value: number | string): number | null {
  const text = String(value).trim();
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

const ageText = (months: number): string => `${Math.floor(months / 12)} years ${months % 12} months`;

const milestoneArgs = {
  milestone_kind: z.enum(SPENDING_MILESTONE_KINDS).nullable().optional(),
  milestone_person_id: rowId().nullable().optional(),
  milestone_age_years: wholeNumber(0, 120).nullable().optional(),
  milestone_date: calendarDay.nullable().optional(),
  milestone_account_uuid: uuid
    .nullable()
    .optional()
    .describe('For milestone_kind loan_payoff: the loan, mortgage or line of credit account (its uuid, from get_retirement_plan_model’s liabilities) whose payoff ends the item.'),
  include_one_offs: booleanInput.optional().describe('Count the item’s one-off months (over 3 times its median month and over 500) in its actual figure; they are left out by default.'),
};

const cashFlowArgs = {
  name: z.string().min(1).max(100).optional(),
  direction: z.enum(CASH_FLOW_DIRECTIONS).optional(),
  kind: z.enum(CASH_FLOW_KINDS).optional(),
  amount: decimalArg().optional().describe('In today’s money: a month for monthly, a year for annual, the lump for once. Zero or more.'),
  frequency: z.enum(CASH_FLOW_FREQUENCIES).optional(),
  every_n_years: wholeNumber(1, 100).nullable().optional().describe('For annual or once: a lump at the start and every N years after, until the end.'),
  start_kind: z.enum(CASH_FLOW_START_KINDS).optional().describe('now, retirement (start_person_id: whose; none: the household’s, when the last working person retires), person_age (start_person_id + start_age_years), or date (start_date).'),
  start_person_id: rowId().nullable().optional(),
  start_age_years: wholeNumber(0, 120).nullable().optional(),
  start_date: calendarDay.nullable().optional(),
  end_kind: z.enum(CASH_FLOW_END_KINDS).optional().describe('never, retirement, person_age or date, as start_kind. A one-time flow that doesn’t repeat ends never.'),
  end_person_id: rowId().nullable().optional(),
  end_age_years: wholeNumber(0, 120).nullable().optional(),
  end_date: calendarDay.nullable().optional(),
  inflation_class: z.enum(INFLATION_CLASSES).optional().describe('general (keeps pace with inflation), healthcare or education (faster), none (a fixed nominal amount, which shrinks in real terms).'),
  cola_percent: decimalArg().nullable().optional().describe('A nominal cost-of-living raise a year, for a pension or annuity; null follows inflation.'),
  essential: booleanInput.optional(),
  owner_person_id: rowId().nullable().optional(),
  taxable: booleanInput.optional().describe('For income: taxed at the salary rate.'),
  survivor_percent: decimalArg()
    .nullable()
    .optional()
    .describe('For a pension or annuity with an owner: the percent (0 to 100, at most 2 decimals) paid on after the owner’s death, a joint-and-survivor option; 0 for a single-life pension; null is unset, read as 0 (a married couple’s plan warns, PENSION_SURVIVOR_UNSET). Part-time income stops at its owner’s death; other income goes on.'),
  excluded: booleanInput.optional().describe('Only in a scenario, with overrides_cash_flow_id: removes that base flow from the scenario.'),
};

/**
 * Text in the retirement tools' results that people other than the user write: every name (a
 * person's, a plan's, a cash flow's, a budget item's, an account's, which defaults to the bank's
 * text), a category's, the warnings' messages (which repeat those names) and the people named in a
 * simulation's depletion. Marked untrusted, with UNTRUSTED_FIELDS (notes among them).
 */
const RETIREMENT_UNTRUSTED_FIELDS: readonly string[] = ['name', 'plan_name', 'category_name', 'parent_category_name', 'message', 'median_name', 'p10_name', 'median_first_name', 'text', 'names'];

/** What the planner is and isn't, said with every retirement answer (SCOPE_TEXT in @nuggets/shared). */
const NOT_ADVICE =
  'The retirement tools are a model, not financial, tax or legal advice; they follow US federal rules (tax, Social Security, required distributions, the early-withdrawal tax, Medicare) as of the tables’ date, and a ledger in another currency should use flat rates with Social Security off. Say so when you report an answer.';

export const RETIREMENT_TOOLS = defineTools({ untrustedFields: RETIREMENT_UNTRUSTED_FIELDS }, (tool) => {
  // ------------------------------------------------------------ household people
  tool({
    name: 'list_household_people',
    title: 'List household people',
    description:
      'Return the household’s people (the ledger’s, shared by every member): each with id (the numeric id other retirement tools take as *_person_id), uuid, name, birth_date, relationship (self, spouse, partner, child, dependent, other), sex, user_id (the member this person is: a label only, null once that user is no longer a member of the ledger), sort_order, in_high_school (a child’s Social Security benefit runs to 19) and former_spouse (a divorced adult’s former spouse, for Social Security; null for none). ' +
      'A retirement plan models some of them (see get_retirement_plan_model); the others are there for milestones (a child’s age, say).',
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/household-people'],
    handler: async (_args, { client }) => client.get('/api/household-people'),
  });

  tool({
    name: 'create_household_person',
    title: 'Create household person',
    description:
      'Add a person to the household. Required: name, birth_date (YYYY-MM-DD), relationship. Optional: sex, user_id (a member of this ledger it is: a label only), sort_order, in_high_school (a child of 18 still in high school: their Social Security child’s benefit runs to 19), former_spouse (for an adult: a former spouse whose Social Security record may pay a divorced spouse’s benefit: benefit_at_fra, their benefit a month at full retirement age; birth_date; marriage_years, at least 10 for any benefit; divorce_date, null for more than two years ago; death_date when they have died, for a surviving divorced spouse’s benefit; null removes it). ' +
      'Adding a person doesn’t put them in a plan: set_retirement_plan_person does (the base plan starts with the household’s self, spouse and partner).',
    inputSchema: {
      name: z.string().min(1).max(100),
      birth_date: calendarDay,
      relationship: z.enum(HOUSEHOLD_RELATIONSHIPS),
      sex: z.enum(HOUSEHOLD_SEXES).nullable().optional(),
      user_id: rowId().nullable().optional(),
      sort_order: z.coerce.number().int().optional(),
      in_high_school: booleanInput.optional(),
      former_spouse: z
        .object({
          benefit_at_fra: decimalArg(),
          birth_date: calendarDay,
          marriage_years: wholeNumber(0, 100),
          divorce_date: calendarDay.nullable().optional(),
          death_date: calendarDay.nullable().optional(),
        })
        .nullable()
        .optional(),
    },
    destructive: false,
    level: 3,
    routes: ['POST /api/household-people'],
    handler: async (args, { client }) => client.post('/api/household-people', args),
  });

  tool({
    name: 'update_household_person',
    title: 'Update household person',
    description: 'Change a household person by uuid: only the fields sent (name, birth_date, relationship, sex, user_id, sort_order, in_high_school, former_spouse). in_high_school (a child of 18 still in high school: their Social Security child’s benefit runs to 19), former_spouse (for an adult: a former spouse whose Social Security record may pay a divorced spouse’s benefit: benefit_at_fra, their benefit a month at full retirement age; birth_date; marriage_years, at least 10 for any benefit; divorce_date, null for more than two years ago; death_date when they have died, for a surviving divorced spouse’s benefit; null removes it).',
    inputSchema: {
      uuid,
      name: z.string().min(1).max(100).optional(),
      birth_date: calendarDay.optional(),
      relationship: z.enum(HOUSEHOLD_RELATIONSHIPS).optional(),
      sex: z.enum(HOUSEHOLD_SEXES).nullable().optional(),
      user_id: rowId().nullable().optional(),
      sort_order: z.coerce.number().int().optional(),
      in_high_school: booleanInput.optional(),
      former_spouse: z
        .object({
          benefit_at_fra: decimalArg(),
          birth_date: calendarDay,
          marriage_years: wholeNumber(0, 100),
          divorce_date: calendarDay.nullable().optional(),
          death_date: calendarDay.nullable().optional(),
        })
        .nullable()
        .optional(),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/household-people/:uuid'],
    handler: async ({ uuid, ...body }, { client }) => client.put(apiPath`/api/household-people/${uuid}`, body),
  });

  tool({
    name: 'delete_household_person',
    title: 'Delete household person',
    description:
      'Delete a household person by uuid. Refused (409 PERSON_IN_USE) while any plan models them (in_plan true) or a spending milestone or cash flow names them: take them out of those first. A plan’s row that keeps them out of the plan (in_plan false) goes with them. An account they own is left with no owner. Also refused while their paychecks, W-2s or a closed pay year are kept (409 PERSON_HAS_PAYCHECKS, PERSON_HAS_W2S, PERSON_HAS_CLOSED_PAY_YEARS), their stock grants (409 PERSON_HAS_STOCK_GRANTS), or a tax filing of theirs alone (409 PERSON_HAS_TAX_FILINGS).',
    inputSchema: { uuid },
    destructive: true,
    level: 4,
    routes: ['DELETE /api/household-people/:uuid'],
    handler: async ({ uuid }, { client }) => client.request('DELETE', apiPath`/api/household-people/${uuid}`),
  });

  // ------------------------------------------------------------ an adult's SSA Statement
  tool({
    untrustedFields: [],
    name: 'upload_social_security_statement',
    title: 'Upload Social Security statement',
    description:
      'Save a household adult’s (self, spouse or partner) SSA Statement from the text of its Statement data XML file (my Social Security at ssa.gov/myaccount → “Download Statement data”), replacing the one they had. ' +
      'The server keeps the statement’s date, the birth date on it, SSA’s estimates and the earnings record by year (not the name, not the file), and a retirement plan then computes their benefit at full retirement age from the earnings at the plan’s retirement age (stopping work early lowers it), in place of a typed ss_benefit_at_fra; spousal and survivor benefits follow. ' +
      'Refused: 400 SS_STATEMENT_INVALID for text that isn’t that file (a PDF’s text, an earnings table), 400 SS_STATEMENT_NOT_ADULT for a child. Answers the statement as get_social_security_statement does.',
    inputSchema: {
      uuid,
      xml: z.string().min(1).max(SS_STATEMENT_MAX_BYTES).describe('The whole Statement data XML file, as text.'),
    },
    destructive: true,
    level: 3,
    routes: ['POST /api/household-people/:uuid/social-security-statement'],
    handler: async ({ uuid, xml }, { client }) => client.post(apiPath`/api/household-people/${uuid}/social-security-statement`, { xml }),
  });

  tool({
    untrustedFields: [],
    name: 'get_social_security_statement',
    title: 'Get Social Security statement',
    description:
      'Return a household person’s SSA Statement (statement: null when they have none): statement_date, age_days and stale (over a year old: ask for a new one), birth_date and birth_date_matches (the person’s), full_retirement_age_months, full_retirement_estimate (SSA’s, a month: it assumes work goes on at the latest earnings until then), estimates (by claim age, disability, survivors, death benefit), earnings by year (fica and medicare; null: not posted yet) and computed: credits, insured (40 credits), statement_assumption_benefit (our computation of SSA’s estimate, to compare) and difference_percent. ' +
      'The benefit a plan uses with it is in get_retirement_projection’s people (ss_benefit_source statement, ss_benefit_at_fra).',
    inputSchema: { uuid },
    readOnly: true,
    routes: ['GET /api/household-people/:uuid/social-security-statement'],
    handler: async ({ uuid }, { client }) => client.get(apiPath`/api/household-people/${uuid}/social-security-statement`),
  });

  tool({
    untrustedFields: [],
    name: 'delete_social_security_statement',
    title: 'Delete Social Security statement',
    description: 'Remove a household person’s SSA Statement (404 when they have none): plans go back to their typed ss_benefit_at_fra.',
    inputSchema: { uuid },
    destructive: true,
    level: 4,
    routes: ['DELETE /api/household-people/:uuid/social-security-statement'],
    handler: async ({ uuid }, { client }) => client.request('DELETE', apiPath`/api/household-people/${uuid}/social-security-statement`),
  });

  // ------------------------------------------------------------ plans
  tool({
    name: 'list_retirement_plans',
    title: 'List retirement plans',
    description:
      'Return the household’s base retirement plan (null until one is started) and its scenarios, each with uuid, name, parent_plan_uuid (the base’s, for a scenario), settings (the stored document: the base’s whole, a scenario’s only what it changes) and notes. ' +
      'Use get_retirement_projection for a plan’s answers and get_retirement_plan_model for its inputs.',
    inputSchema: {},
    readOnly: true,
    routes: ['GET /api/retirement/plans'],
    handler: async (_args, { client }) => client.get('/api/retirement/plans'),
  });

  tool({
    name: 'create_retirement_plan',
    title: 'Create retirement plan or scenario',
    description:
      'Start the base plan (one per household; 409 BASE_PLAN_EXISTS when there is one), with the household’s self, spouse and partner in it; or, with parent_plan_uuid (the base plan’s uuid), a scenario of it: a what-if that starts as the base plan and changes only what you set on it (a scenario of a scenario is refused). ' +
      'With copy_from_plan_uuid (another scenario of that base) as well, the new scenario starts as a duplicate of it: its settings and every change it makes (code CANNOT_COPY_BASE for the base plan itself: leave it out for a scenario that starts as the base). ' +
      'Then set its people, accounts, spending and cash flows with the set_* tools, and read the answers with get_retirement_projection.',
    inputSchema: {
      name: z.string().min(1).max(100),
      parent_plan_uuid: uuid.nullable().optional(),
      notes: z.string().max(10_000).nullable().optional(),
      copy_from_plan_uuid: uuid.optional().describe('A scenario of the same base plan to duplicate (with parent_plan_uuid).'),
    },
    destructive: false,
    level: 3,
    routes: ['POST /api/retirement/plans'],
    handler: async (args, { client }) => client.post('/api/retirement/plans', args),
  });

  tool({
    name: 'update_retirement_plan',
    title: 'Update retirement plan',
    description:
      'Change a plan’s or scenario’s name, notes and settings. ' + SETTINGS_DESCRIPTION + ' ' +
      'By default (settings_mode merge) the settings sent are laid over the plan’s stored ones (one nested object deep: { "ss_cut": { "percent": 30 } } keeps ss_cut’s other keys), so a scenario keeps its other changes. ' +
      'settings_mode replace stores exactly what is sent: for a scenario, a key left out goes back to the base plan’s; for the base plan, to the default. The effective settings are in get_retirement_projection’s assumptions. ' +
      'A merge is refused with code STALE_WRITE when someone saved the plan between its read and its write: call it again to merge over their change.',
    inputSchema: {
      uuid,
      name: z.string().min(1).max(100).optional(),
      notes: z.string().max(10_000).nullable().optional(),
      settings: z.record(z.string(), z.unknown()).optional().describe(SETTINGS_DESCRIPTION),
      settings_mode: z.enum(['merge', 'replace']).optional().describe('merge (default) or replace.'),
    },
    destructive: true,
    level: 3,
    routes: ['GET /api/retirement/plans', 'PUT /api/retirement/plans/:uuid'],
    handler: async ({ uuid, settings, settings_mode, ...rest }, { client }) => {
      const body: Record<string, unknown> = { ...rest };
      if (settings !== undefined) {
        if (settings_mode === 'replace') {
          body.settings = settings;
        } else {
          const plans = await client.get<{
            base: { uuid: string; settings: Settings; updated_at?: string } | null;
            scenarios: { uuid: string; settings: Settings; updated_at?: string }[];
          }>('/api/retirement/plans');
          const plan = [plans.base, ...plans.scenarios].find((p) => p?.uuid === uuid);
          if (!plan) throw new Error(`No retirement plan ${uuid}: list_retirement_plans gives the plans' uuids.`);
          body.settings = mergeSettings(isPlainObject(plan.settings) ? plan.settings : {}, settings);
          // The settings as read: a change saved since is refused (409 STALE_WRITE), not overwritten.
          if (typeof plan.updated_at === 'string') body.if_updated_at = plan.updated_at;
        }
      }
      return client.put(apiPath`/api/retirement/plans/${uuid}`, body);
    },
  });

  tool({
    name: 'delete_retirement_plan',
    title: 'Delete retirement scenario',
    description:
      'Delete a scenario of the base plan by uuid: its changes go, and the base plan stays as it is. Nothing in the ledger (accounts, budget items) is touched. ' +
      'This tool can’t delete the base plan (code NOT_A_SCENARIO): that removes every scenario, setting and cash flow with no undo, so it takes a ledger admin, in the app (Retirement page, Plan menu).',
    inputSchema: { uuid },
    destructive: true,
    level: 4,
    routes: ['DELETE /api/retirement/scenarios/:uuid'],
    handler: async ({ uuid }, { client }) => client.request('DELETE', apiPath`/api/retirement/scenarios/${uuid}`),
  });

  tool({
    name: 'get_retirement_plan_model',
    title: 'Get retirement plan model (inputs)',
    description:
      'Return everything a plan projects from, the scenario merged over the base: model (the engine’s input: people, accounts with balance, treatment, allocation, fee and contributions, spending lines with fate and monthly amount, cash flows, the effective settings, start_date) and, beside it, ' +
      'people / accounts / spending (each with source: base, scenario or default, which says where its row comes from, and for a scenario’s row its overridden_fields, the fields it changes; accounts with tax_treatment as stored, suggested_tax_treatment, allocation_source (account: the account’s own asset_mix, from a statement; look_through: its holdings by their securities’ compositions, or types where a security has none, used only when the account’s use_look_through is on and it has priced holdings; default: neither, by treatment, cash all cash and others 60/40, with an ASSET_MIX_MISSING warning to set the mix), allocation_as_of (for account, the mix’s statement date; for look_through, the oldest price or composition date it rests on: say when it is stale), prices_as_of (the holdings’ oldest price date, which also dates the fee), has_holdings, asset_mix, asset_mix_as_of, use_look_through, look_through_unavailable (look-through chosen but no priced holdings, so the mix or the default was used), in_model and the settings row; spending with actual_monthly_cents (the last 12 months’ average, or the bill schedule, or the plan amount: actual_source), planned_monthly_cents and the fate row), ' +
      'income_items (Income budget items, a hint for salaries: take-home pay), paycheck_hints (per household person with paychecks: last_pay_date; jobs, each employer paid in the 12 months with paychecks_a_year (how often it pays, from the last four gaps between its regular paydays), current (still paid: within its own gap and 5 days of its last regular payday), regular_per_payday_cents (the middle of its last three), regular_annual_cents, irregular_cents (bonuses and commissions, a yearly one once; commission on most paychecks counts as regular pay) and premiums_monthly_cents; earnings.annual_cents, a year’s pay now: the current jobs’ regular pay a year plus their bonuses and commissions of the 12 months once, null with unavailable saying why (one_paycheck, not_paid_recently, no_regular_pay); deferrals, this year’s 401(k)/403(b) deferrals (the categories that count as pretax_retirement_deferral or roth_retirement_deferral) with roth_cents against limit_cents, the 402(g) limit with the catch-up for their age, after_tax_cents (after_tax_retirement_deferral: not a deferral, held only to the 415(c) limit) and employer_match_cents, null with no paycheck this year; contributions_by_year, last year’s and this year’s own money into workplace plans by source (year, through: the year’s last pay date, pretax_cents, roth_cents, after_tax_cents); premiums, what the current jobs take a month for the paycheck categories that count as health_premium (monthly_cents, and by_category: each one’s uuid, name and monthly_cents), null with none: hints only, the plan’s salaries and contributions are its own), cash_flows (source, the base flow a scenario’s changes, and overridden_fields: the fields it changes), removed_cash_flows (base flows a scenario removes) and warnings. ' +
      'Spending items also carry one_offs (months left out of the actual figure as one-offs, with actual_with_one_offs_monthly_cents, the figure with them), short_history (fewer than 12 months), and loan_account_uuid / loan_payoff_date / loan_change_percent (the loan an item pays, when it is paid off, and what its default fate changes it by then: null when it ends, a percent below 0 when its payment has escrow in it, which goes on). ' +
      'liabilities: the loans, mortgages and lines of credit owed on, with owed_cents, monthly_payment_cents (the last 12 months’ payments into it), payoff_date (at the pace the balance fell; null when it didn’t) and the budget items that pay them. ' +
      'spending_basis: what the spending figures leave out over their 12-month window (unreviewed transactions, archived items’ spending, loan payments booked as transfers under no item). money: the ledger’s currency, and us false when it isn’t USD. ' +
      'Money here is integer cents (*_cents) in today’s money, unlike get_retirement_projection’s decimal amounts. The ids the set_* tools take (people’s, accounts’ and budget items’ uuids) are here.',
    inputSchema: { uuid },
    readOnly: true,
    routes: ['GET /api/retirement/plans/:uuid/model'],
    handler: async ({ uuid }, { client }) => client.get(apiPath`/api/retirement/plans/${uuid}/model`),
  });

  tool({
    // A strategy's summary names the household's people.
    untrustedFields: [...RETIREMENT_UNTRUSTED_FIELDS, 'summary'],
    name: 'get_retirement_claiming_suggestions',
    title: 'Suggest Social Security claim ages',
    description:
      'The claiming optimizer for a plan: the Social Security claim ages (62 to 70, by month) for its adults, each alone and the couple together, that let the plan spend the most for life at steady returns (the higher ending balance breaking a tie), and for a married survivor in the plan the age they take the survivor benefit at (60 to 70: survivor-first strategies). ' +
      'Answers best, top (the best and up to two other choices), each (each person alone, the others at their plan ages) and current (the plan as it stands), each with ages (person_uuid, claim_age_months, survivor_claim_age_months), monthly_spending, ending_balance, gain_monthly and gain_ending against the plan now, and summary in words ("Claim at 70 and 67: +512 a month for life, about 4% more", in the ledger’s money); the amounts are whole units; top holds only other choices (a year or more apart, or another survivor claim) that beat the plan as it stands, so it may have fewer than three; people (whom it moved, and the ages searched); complete false when it stopped at its work budget (then the best found so far); reason when there is no one to search. ' +
      'A suggestion only: nothing changes. To apply one, set ss_claim_age_months (and ss_survivor_claim_age_months) with set_retirement_plan_person, in the plan or in a new scenario (create_retirement_plan with parent_plan_uuid), after the user agrees. ' +
      TODAYS_DOLLARS + ' It takes a second or a few; one runs at a time for a user, with get_retirement_projection (429 PROJECTION_IN_PROGRESS while another runs).',
    inputSchema: { uuid },
    readOnly: true,
    routes: ['GET /api/retirement/plans/:uuid/claiming'],
    handler: async ({ uuid }, { client }) => client.get(apiPath`/api/retirement/plans/${uuid}/claiming`),
  });

  tool({
    name: 'get_retirement_projection',
    title: 'Run retirement projection',
    description:
      'Run a plan’s (or scenario’s) projection on the server, with the engine the Retirement page runs, and return its answers: summary (success: no shortfall and the ending balance at or above the target; depletion_year: the first year with a shortfall; ending_balance; total_shortfall), ' +
      'confidence (THE HEADLINE: the earliest retirement at the plan’s target confidence, target_success_percent, default 85, solved on the market paths: earliest per working person with the others at their plans, joint when two or more work: the first month all of them retiring together holds, with each one’s age; success_rate, the plan as planned on those paths; steady, the same at steady median returns. basis steady_returns means the plan was too large to simulate and the dates are the steady ones: say so. Lead with the confidence date and give the steady-returns date as the secondary figure, never alone), ' +
      'earliest_retirement (the steady-returns answer: for each working person, the earliest retirement age in months up to 75 at which the plan succeeds at steady returns, and its date; null means no date was found by 75 with these inputs, often incomplete ones: see assumed), sustainable_spending (at steady returns: the most spending the plan supports: monthly_spending a month in today’s money in year, the first full calendar year of the household’s retirement, when the last working person has retired; scope optional means essential spending kept and optional scaled by multiplier, all means everything scaled; capped true means the plan supports more than monthly_spending, which is then a floor; simulation.spending_supported is the one at the target confidence), ' +
      'assumed (every default in force that drives the answer, nobody’s choice: name them when you report), scope (not advice; US federal rules as of a date; what is left out), amounts_in today (every amount is in today’s money, real terms), ' +
      'people (each one’s full retirement age, the claim age used, the claim factor and Social Security benefit a month; ss_benefit_source, statement when the benefit at full retirement age (ss_benefit_at_fra) is computed from their uploaded SSA Statement’s earnings at their planned retirement age, else typed or none, with ss_typed_benefit_at_fra and ss_statement: its date, SSA’s estimate, our computation of that estimate, credits, insured and the AIME; death_age_years and death_year, the end of the year they die in; spouse_eligibility: spouse for a married self and spouse, partner_not_eligible for an unmarried couple, whom Social Security pays no spousal or survivor benefit; ss_spousal, the spousal top-up on their own benefit and when it starts; ss_survivor, the benefit after their spouse’s death when it is larger than their own, and its top-up over it), ' +
      'years (each with alive per person, filing_status married or single, survivor_household when spending is at the survivor share, taxes, early_withdrawal_penalty (the 10% additional tax on traditional money before 59½, 20% on an HSA’s non-medical money before 65, part of taxes), healthcare (the plan’s own premiums: a Marketplace plan from the end of work to 65, then Medicare, and a covered child’s Marketplace premium once no adult works, part of spending), tax_mode, rmd (the required minimum distributions) and marginal_rate_percent (the federal ordinary-income bracket the next amount of ordinary income falls in: not the rate on long-term gains, the NIIT or state tax; null in flat mode); with detail summary, the default, a compact year-by-year series; with detail years, every figure: balances and withdrawals by treatment, income by source, Social Security by person as own, spousal and survivor, and tax: federal_ordinary, capital_gains, niit, state, payroll, total, taxable_social_security, rmd, agi, taxable_income, capital_gains_income (the long-term gains withdrawn), marginal_rate_percent and returns (one joint, or one or two single); in flat mode only its total is filled), warnings (the model’s, by code; among them DEATH_AGE_PASSED: a person’s death age, or planning age, is at or below their age today, so the plan has them die at the end of its first year or before, with person_uuid; PENSION_SURVIVOR_UNSET: a pension or annuity of one of a married couple has no survivor_percent, so it stops at its owner’s death, with cash_flow_uuid and person_uuid: ask whether it is joint-and-survivor, and set its percent, or 0 for single-life), the disclosure and the assumptions (the effective settings, the return set’s source and as-of date, and tax: the mode, the published tables’ years, their sources and what isn’t modelled). ' +
      'With simulate true it also runs the market simulation (Monte Carlo: lognormal, correlated yearly returns for stock, bonds and cash around the return set, seeded): simulation.spending_supported (the spending a month, scaled as sustainable_spending is, at which target_success_percent of the paths succeed: lead with this amount), success_rate and shortfall_chance (shares 0 to 1 of the paths: no shortfall and the target met; any year short, a cut), bands (the 10th to 90th percentiles of the total balance by year), ending_balance percentiles, depletion (the year by which half the paths, median_year, and one in ten, p10_year, run out, with the age then of the first person alive that year, median_name / p10_name; null when fewer paths run out), shortfall (among the paths that fall short: median_total short over the plan and median_first_year, with the age then; before_age_chance, the share that first fall short before early_age, 85: report these, a small late cut isn’t running dry), noise_points (success rates closer than this are within the run’s noise), own_swing_stocks (each stock that is a large part of the savings and so swings by itself: its share, 0 to 1, and volatility_percent, measured from its own prices or assumed), the method, and the volatility and correlation assumptions with their sources. ' +
      `paths and seed replace the plan’s (at most ${RETIREMENT_ROUTE_SIMULATION_MAX_PATHS} paths here; a plan set to more is capped, paths_capped; a run past the server’s time limit, or with too many running, is refused 503 SIMULATION_TIMED_OUT or SIMULATION_BUSY: try again later or with fewer paths). Report amounts first and the chance second, say results vary with each run (give the seed) and that it is hypothetical. ` +
      'Amounts are decimal text in today’s money, in the ledger’s currency (get_general_settings). The projection is hypothetical, not a guarantee: say so, with the disclosure, when you report it. ' + NOT_ADVICE + ' To compare a scenario with the base, call it for each.',
    inputSchema: {
      uuid,
      detail: z.enum(RETIREMENT_PROJECTION_DETAILS).optional().describe('summary (default) or years.'),
      simulate: booleanInput.optional().describe('true to add the market simulation (several seconds; longer for a long plan on a slow server). Default false.'),
      paths: z.coerce.number().int().min(SIMULATION_PATHS_MIN).max(RETIREMENT_ROUTE_SIMULATION_MAX_PATHS).optional().describe(`The simulation’s paths, ${SIMULATION_PATHS_MIN} to ${RETIREMENT_ROUTE_SIMULATION_MAX_PATHS}, in place of the plan’s.`),
      seed: z.coerce.number().int().min(1).max(SIMULATION_SEED_MAX).optional().describe('The simulation’s seed, in place of the plan’s: another seed is another run.'),
    },
    readOnly: true,
    routes: ['GET /api/retirement/plans/:uuid/projection'],
    handler: async ({ uuid, detail, simulate, paths, seed }, { client }) =>
      client.get(apiPath`/api/retirement/plans/${uuid}/projection`, queryString(retirementProjectionQuery, { detail, simulate, paths, seed })),
  });

  // ------------------------------------------------------------ a plan's people
  tool({
    name: 'set_retirement_plan_person',
    title: 'Set a plan person',
    description:
      'Put a household person in a plan, or change how the plan models them: in_plan (false takes them out of the plan and keeps their figures, true puts them back as they were; a person a scenario takes out stays in the base), retirement_age_months (null: already retired or not working; otherwise at least their age today and at most planning_age_years), annual_salary (gross, a year), salary_growth_percent (real, above inflation, a year, at most 10), ' +
      'ss_benefit_at_fra (Social Security a month at full retirement age, from their SSA Statement; null for none; not used while they have a statement uploaded with upload_social_security_statement, whose earnings record the plan computes it from), ss_claim_age_months (744 to 840, 62 to 70; null claims at full retirement age), planning_age_years (50 to 120: how long the plan runs for them, and the age they die at, at the end of that year, unless death_age_years says otherwise), death_age_years (0 to 120: the age they die at, at the end of that year, for a scenario of an early death; null is their planning age; the plan runs on to the last survivor’s). ' +
      'A married self and spouse get the spousal top-up (up to half the other’s benefit at full retirement age, less their own, reduced if started early, from the later of the two claims) and, after a death, the survivor benefit; an unmarried partner gets neither. ' +
      'ss_benefit_in_payment (a benefit already being paid, a month, for someone past their claim: paid as typed from the plan’s start with no claim factor, in place of the others; null for none). ' +
      'ss_survivor_claim_age_months (720 to 840, 60 to 70: the age a married survivor takes the survivor benefit at after their spouse’s death, reduced to 71.5% at 60, so they can take it before their own and switch later, or the reverse; null at their own claim age). ' +
      'salary_as_of and ss_benefit_as_of (YYYY-MM-DD: the day the salary and the typed benefit were last set; set to today when they change unless sent; the plan warns when one is over a year old). ' +
      'healthcare_included (default true: the plan buys an adult healthcare after work, a Marketplace plan from the end of employer cover to 65 at the national benchmark for their age, then Medicare: Part B’s standard premium, Part D’s base premium and an average Medigap Plan G premium, the 2026 US figures; false for a person covered otherwise, a retiree plan in the budget, say), healthcare_pre65_monthly and healthcare_medicare_monthly (their own premiums a month in place of those defaults; null for the default). ' +
      'A child or dependent in the plan with healthcare_included gets a Marketplace premium (healthcare_pre65_monthly, null: the benchmark for their age) from the month the household’s employer cover ends (the last working adult’s retirement; the plan’s start when no adult works) to the month before healthcare_cover_until_age (0 to 30; null: 26, the ACA’s limit); while an adult works they cost the plan nothing. ' +
      AGES_IN_MONTHS + ' ' + TODAYS_DOLLARS + ' Only the fields sent change. ' + SCENARIO_ROWS + ' estimate_social_security_benefit shows the benefit at each claim age.',
    inputSchema: {
      plan_uuid: uuid,
      person_uuid: uuid,
      in_plan: booleanInput.optional(),
      retirement_age_months: wholeNumber(0, 1440).nullable().optional(),
      annual_salary: decimalArg().optional(),
      salary_growth_percent: decimalArg().optional(),
      ss_benefit_at_fra: decimalArg().nullable().optional(),
      ss_claim_age_months: wholeNumber(SS_MIN_CLAIM_AGE_MONTHS, SS_MAX_CLAIM_AGE_MONTHS).nullable().optional(),
      planning_age_years: wholeNumber(50, 120).optional(),
      death_age_years: wholeNumber(0, 120).nullable().optional(),
      ss_benefit_in_payment: decimalArg().nullable().optional(),
      healthcare_included: booleanInput.optional(),
      healthcare_pre65_monthly: decimalArg().nullable().optional(),
      healthcare_medicare_monthly: decimalArg().nullable().optional(),
      ss_survivor_claim_age_months: wholeNumber(720, SS_MAX_CLAIM_AGE_MONTHS).nullable().optional(),
      healthcare_cover_until_age: wholeNumber(0, 30).nullable().optional(),
      salary_as_of: calendarDay.nullable().optional(),
      ss_benefit_as_of: calendarDay.nullable().optional(),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/retirement/plans/:uuid/people/:personUuid'],
    handler: async ({ plan_uuid, person_uuid, ...body }, { client }) =>
      client.put(apiPath`/api/retirement/plans/${plan_uuid}/people/${person_uuid}`, body),
  });

  tool({
    name: 'reset_retirement_plan_person',
    title: 'Reset a plan person',
    description:
      'Delete a plan’s row for a person. In the base plan the person is no longer modelled and their figures there are gone (they stay in the household; to take them out of the plan but keep their figures, set in_plan false with set_retirement_plan_person); in a scenario the base plan’s row applies again ("use base"), or with fields only those fields.',
    inputSchema: { plan_uuid: uuid, person_uuid: uuid, fields: resetFieldsArg() },
    destructive: true,
    level: 3,
    routes: ['DELETE /api/retirement/plans/:uuid/people/:personUuid'],
    handler: async ({ plan_uuid, person_uuid, fields }, { client }) =>
      client.request('DELETE', apiPath`/api/retirement/plans/${plan_uuid}/people/${person_uuid}`, { query: queryString(retirementPersonFieldsQuery, { fields: fieldsText(fields) }) }),
  });

  // ------------------------------------------------------------ a plan's accounts
  tool({
    name: 'set_retirement_account_settings',
    title: 'Set a plan’s account settings',
    description:
      'Set how a plan uses an account: included, annual_contribution (the member’s own, a year: in a workplace plan their pre-tax and Roth deferrals, held together to the deferral limit, 402(g), with the catch-up), annual_employer_contribution (a year, on top of the salary), employer_contribution_treatment (traditional or roth), ' +
      'annual_after_tax_contribution (a workplace plan’s after-tax money from the member, a year, past the deferrals: held with the employer’s money to the plan’s annual-additions limit, 415(c), and cut first; 0 for none; refused for an account that isn’t a workplace plan: a mixed account, or a traditional or Roth 401(k), 403(b) or the like), ' +
      'after_tax_to_roth (true, the default: that after-tax money is converted to Roth, in the plan or rolled to a Roth IRA, a mega backdoor Roth; false: it stays after-tax money), ' +
      'contribution_split (for a mixed account only: how the member’s own contribution splits; null uses the account’s tax_split; ' + CONTRIBUTION_SPLIT_DESCRIPTION + '), expected_return_percent (a nominal return a year that overrides the allocation’s; null uses the return set: the way for a scenario to try another return), ' +
      'contribution_percent (the member’s own contribution as a percent of the owner’s salary, 0 to 100, in place of annual_contribution, so it grows with the salary; null for the amount), employer_match_percent with employer_match_limit_percent (an employer match on top of annual_employer_contribution: 50 and 6 is 50% of the member’s contribution on the part of it up to 6% of the salary; both or neither, null clears). Contributions stay within the IRS limits and the wages. contributions_as_of (YYYY-MM-DD: the day the contributions were last set; set to today when they change unless sent; the plan warns when it is over a year old). ' +
      TODAYS_DOLLARS + ' Only the fields sent change. ' + SCENARIO_ROWS + ' The account’s own tax treatment, owner, split and asset mix (and whether to use its holdings’ look-through) are facts of the account, the same in every plan and scenario: set_account_retirement_facts sets them.',
    inputSchema: {
      plan_uuid: uuid,
      account_uuid: uuid,
      included: booleanInput.optional(),
      annual_contribution: decimalArg().optional(),
      annual_employer_contribution: decimalArg().optional(),
      annual_after_tax_contribution: decimalArg().optional(),
      after_tax_to_roth: booleanInput.optional(),
      contribution_split: taxSplitArg().nullable().optional().describe(CONTRIBUTION_SPLIT_DESCRIPTION),
      employer_contribution_treatment: z.enum(EMPLOYER_CONTRIBUTION_TREATMENTS).optional(),
      expected_return_percent: decimalArg().nullable().optional(),
      contribution_percent: decimalArg().nullable().optional(),
      employer_match_percent: decimalArg().nullable().optional(),
      employer_match_limit_percent: decimalArg().nullable().optional(),
      contributions_as_of: calendarDay.nullable().optional(),
      stock_percent: movedArg(MIX_MOVED),
      bond_percent: movedArg(MIX_MOVED),
      cash_percent: movedArg(MIX_MOVED),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/retirement/plans/:uuid/accounts/:accountUuid'],
    handler: async ({ plan_uuid, account_uuid, ...body }, { client }) =>
      client.put(apiPath`/api/retirement/plans/${plan_uuid}/accounts/${account_uuid}`, body),
  });

  tool({
    name: 'reset_retirement_account_settings',
    title: 'Reset a plan’s account settings',
    description:
      'Delete a plan’s settings for an account: in the base plan the defaults apply again; in a scenario the base plan’s settings ("use base"), or with fields only those fields. Refused (409 PLAN_ACCOUNT_LIMIT) when it would leave out an account the plan keeps at its 40-account limit.',
    inputSchema: { plan_uuid: uuid, account_uuid: uuid, fields: resetFieldsArg() },
    destructive: true,
    level: 3,
    routes: ['DELETE /api/retirement/plans/:uuid/accounts/:accountUuid'],
    handler: async ({ plan_uuid, account_uuid, fields }, { client }) =>
      client.request('DELETE', apiPath`/api/retirement/plans/${plan_uuid}/accounts/${account_uuid}`, { query: queryString(retirementAccountFieldsQuery, { fields: fieldsText(fields) }) }),
  });

  tool({
    name: 'set_account_retirement_facts',
    title: 'Set an account’s tax treatment, owner, split and mix',
    description:
      'Set an account’s retirement facts, shared by every plan: tax_treatment (taxable, traditional, roth, hsa, 529, cash, pension, mixed, or none to keep it out of plans; null is unset, and the plans use suggested_tax_treatment), owner_person_id (a household person’s numeric id, from list_household_people), ' +
      'tax_split and tax_split_as_of (the statement date it was read from: required with a split, cleared with it). A mixed account is a workplace plan with several sources in one balance (pre-tax, Roth, after-tax): it needs tax_split, and any other treatment needs tax_split null, so a change to or from mixed sends both. ' +
      SPLIT_DESCRIPTION + ' asset_mix and asset_mix_as_of (the statement date it was read from): ' + MIX_DESCRIPTION + ' A plan projects the account at this mix. ' +
      'use_look_through (default false): true takes the mix from the account’s holdings’ look-through (their funds’ compositions, at their latest prices) instead, when it has priced holdings; without, the mix (or the default 60/40) still applies. ' +
      'The fee comes from the holdings’ expense ratios whenever there are holdings, either way. Only the fields sent change; null clears one.',
    inputSchema: {
      account_uuid: uuid,
      tax_treatment: z.enum(TAX_TREATMENTS).nullable().optional(),
      owner_person_id: rowId().nullable().optional(),
      tax_split: taxSplitArg().nullable().optional().describe(SPLIT_DESCRIPTION),
      tax_split_as_of: calendarDay.nullable().optional(),
      asset_mix: assetMixArg().nullable().optional().describe(MIX_DESCRIPTION),
      asset_mix_as_of: calendarDay.nullable().optional(),
      use_look_through: booleanInput.optional(),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/accounts/:uuid/retirement'],
    handler: async ({ account_uuid, ...body }, { client }) => client.put(apiPath`/api/accounts/${account_uuid}/retirement`, body),
  });

  // ------------------------------------------------------------ a plan's spending
  tool({
    name: 'set_retirement_spending_fate',
    title: 'Set a budget item’s fate in a plan',
    description:
      'Set what happens to a budget item’s spending in a plan: fate continues, changes (by change_percent, e.g. -30 or 20, at a milestone), ends (at a milestone), starts (at a milestone) or excluded; ' +
      'amount_basis actual (the last 12 months’ average), planned (the item’s plan amount) or custom (custom_monthly_amount, in today’s money a month); ' +
      'milestone_kind retirement (milestone_person_id: whose; none: the household’s, when the last working person retires), person_age (milestone_person_id + milestone_age_years), date (milestone_date) or loan_payoff (milestone_account_uuid: the month that loan is paid off; an item that pays a loan defaults to it), needed by changes, ends and starts and taken by no other fate; ' +
      'include_one_offs (count the item’s one-off months in its actual figure); ' +
      'inflation_class general, healthcare, education or none; follows_curve (applies the plan’s spending curve after retirement). ' +
      'Only the fields sent change and the row is then checked whole (a custom basis needs its amount; change_percent only with changes). ' + SCENARIO_ROWS,
    inputSchema: {
      plan_uuid: uuid,
      budget_item_uuid: uuid,
      fate: z.enum(SPENDING_FATES).optional(),
      amount_basis: z.enum(SPENDING_AMOUNT_BASES).optional(),
      custom_monthly_amount: decimalArg().nullable().optional(),
      change_percent: decimalArg().nullable().optional(),
      ...milestoneArgs,
      inflation_class: z.enum(INFLATION_CLASSES).optional(),
      follows_curve: booleanInput.optional(),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/retirement/plans/:uuid/spending/:budgetItemUuid'],
    handler: async ({ plan_uuid, budget_item_uuid, ...body }, { client }) =>
      client.put(apiPath`/api/retirement/plans/${plan_uuid}/spending/${budget_item_uuid}`, body),
  });

  tool({
    name: 'reset_retirement_spending_fate',
    title: 'Reset a budget item’s fate in a plan',
    description: 'Delete a plan’s fate for a budget item: in the base plan the default fate applies again; in a scenario the base plan’s ("use base"), or with fields only those fields.',
    inputSchema: { plan_uuid: uuid, budget_item_uuid: uuid, fields: resetFieldsArg() },
    destructive: true,
    level: 3,
    routes: ['DELETE /api/retirement/plans/:uuid/spending/:budgetItemUuid'],
    handler: async ({ plan_uuid, budget_item_uuid, fields }, { client }) =>
      client.request('DELETE', apiPath`/api/retirement/plans/${plan_uuid}/spending/${budget_item_uuid}`, { query: queryString(retirementSpendingFieldsQuery, { fields: fieldsText(fields) }) }),
  });

  tool({
    name: 'set_retirement_spending_fates',
    title: 'Set one fate for several budget items in a plan',
    description:
      'Apply the same fate fields to several expense budget items of a plan at once (1 to 500 budget_item_uuids), all or none: the fields are set_retirement_spending_fate’s, laid over each item’s row as that tool lays them, and each item’s row is then checked whole; ' +
      'the first item that can’t be saved refuses the lot (400 VALIDATION_ERROR with its budget_item_uuid and field), and a uuid that isn’t an expense item of the ledger (an income or archived item) refuses it with 400 INVALID_REFERENCE. ' +
      'Send at least one field. In a scenario only the fields sent are stored as each item’s overrides (the rest keep following the base plan). Answers { saved }.',
    inputSchema: {
      plan_uuid: uuid,
      budget_item_uuids: z.array(uuid).min(1).max(500),
      fate: z.enum(SPENDING_FATES).optional(),
      amount_basis: z.enum(SPENDING_AMOUNT_BASES).optional(),
      custom_monthly_amount: decimalArg().nullable().optional(),
      change_percent: decimalArg().nullable().optional(),
      ...milestoneArgs,
      inflation_class: z.enum(INFLATION_CLASSES).optional(),
      follows_curve: booleanInput.optional(),
    },
    destructive: true,
    level: 3,
    routes: ['PUT /api/retirement/plans/:uuid/spending'],
    handler: async ({ plan_uuid, ...body }, { client }) => client.put(apiPath`/api/retirement/plans/${plan_uuid}/spending`, body),
  });

  tool({
    name: 'reset_retirement_spending_fates',
    title: 'Reset several budget items’ fates in a plan',
    description:
      'Delete a plan’s fates for several expense budget items at once (1 to 500 budget_item_uuids), all or none: in the base plan the default fate applies again; in a scenario the base plan’s ("use base"). ' +
      'An item the plan has no fate for is left as it is. Answers { reset, unchanged }.',
    inputSchema: { plan_uuid: uuid, budget_item_uuids: z.array(uuid).min(1).max(500) },
    destructive: true,
    level: 3,
    routes: ['POST /api/retirement/plans/:uuid/spending/reset'],
    handler: async ({ plan_uuid, budget_item_uuids }, { client }) =>
      client.post(apiPath`/api/retirement/plans/${plan_uuid}/spending/reset`, { budget_item_uuids }),
  });

  // ------------------------------------------------------------ a plan's cash flows
  tool({
    name: 'list_retirement_cash_flows',
    title: 'List a plan’s cash flows',
    description:
      'Return a plan’s own cash flows (pensions, annuities, rental or part-time income, windfalls, one-off or recurring expenses), each with id and uuid. ' +
      'A scenario’s are only its changes: a row with overrides_cash_flow_id changes the fields of that base flow listed in its overridden_fields (excluded: true removes it), one without adds a flow. get_retirement_plan_model has the merged list.',
    inputSchema: { plan_uuid: uuid },
    readOnly: true,
    routes: ['GET /api/retirement/plans/:uuid/cash-flows'],
    handler: async ({ plan_uuid }, { client }) => client.get(apiPath`/api/retirement/plans/${plan_uuid}/cash-flows`),
  });

  tool({
    name: 'create_retirement_cash_flow',
    title: 'Create a plan cash flow',
    description:
      'Add a cash flow to a plan. A new flow needs name, direction (income or expense), kind, amount and frequency (once, monthly, annual). ' + TODAYS_DOLLARS + ' ' +
      'In a scenario, overrides_cash_flow_id (a base flow’s numeric id, from list_retirement_cash_flows on the base plan) changes that base flow in the scenario: a scenario stores only the fields you send (a start or an end with its person, age and date, a frequency with every_n_years), and the fields not sent follow the base flow, later changes included; with excluded: true the scenario leaves it out. ' +
      'Person ids (start_person_id, end_person_id, owner_person_id) are household people’s numeric ids.',
    inputSchema: {
      plan_uuid: uuid,
      ...cashFlowArgs,
      overrides_cash_flow_id: rowId().nullable().optional(),
    },
    destructive: false,
    level: 3,
    routes: ['POST /api/retirement/plans/:uuid/cash-flows'],
    handler: async ({ plan_uuid, ...body }, { client }) => client.post(apiPath`/api/retirement/plans/${plan_uuid}/cash-flows`, body),
  });

  tool({
    name: 'update_retirement_cash_flow',
    title: 'Update a plan cash flow',
    description:
      'Change a plan’s cash flow (by its uuid, under the plan it belongs to): only the fields sent, and the row is then checked whole (a monthly flow takes no every_n_years; a flow can’t end before it starts). In a scenario’s change of a base flow, the fields sent join the fields it changes; the rest keep following the base flow. ' + TODAYS_DOLLARS,
    inputSchema: { plan_uuid: uuid, cash_flow_uuid: uuid, ...cashFlowArgs },
    destructive: true,
    level: 3,
    routes: ['PUT /api/retirement/plans/:uuid/cash-flows/:flowUuid'],
    handler: async ({ plan_uuid, cash_flow_uuid, ...body }, { client }) =>
      client.put(apiPath`/api/retirement/plans/${plan_uuid}/cash-flows/${cash_flow_uuid}`, body),
  });

  tool({
    name: 'delete_retirement_cash_flow',
    title: 'Delete a plan cash flow',
    description:
      'Delete a plan’s cash flow. In a scenario, deleting its change to a base flow (a replacement or an exclusion) brings the base flow back ("use base"); with fields, only those fields of its change go back to the base flow’s (code NO_BASE_ROW for a scenario’s own flow, which changes no base flow). Deleting a base flow deletes the scenarios’ changes to it with it.',
    inputSchema: { plan_uuid: uuid, cash_flow_uuid: uuid, fields: resetFieldsArg() },
    destructive: true,
    level: 4,
    routes: ['DELETE /api/retirement/plans/:uuid/cash-flows/:flowUuid'],
    handler: async ({ plan_uuid, cash_flow_uuid, fields }, { client }) =>
      client.request('DELETE', apiPath`/api/retirement/plans/${plan_uuid}/cash-flows/${cash_flow_uuid}`, { query: queryString(retirementCashFlowFieldsQuery, { fields: fieldsText(fields) }) }),
  });

  // ------------------------------------------------------------ Social Security
  tool({
    name: 'estimate_social_security_benefit',
    title: 'Social Security claim-age helper',
    description:
      'Work out a US Social Security benefit by claim age, with the rules the plans use (SSA’s full retirement age by year of birth and the early and delayed claim factors): given birth_date and benefit_at_fra (the monthly benefit at full retirement age, from the person’s SSA Statement, in today’s money), ' +
      'return the full retirement age and, for claim_age_months (744 to 840, 62 to 70) or else each year from 62 to 70 and full retirement age, the factor and the monthly benefit (rounded down to a whole unit, as SSA does). ' +
      AGES_IN_MONTHS + ' Nothing is read or stored; set_retirement_plan_person records a claim age.',
    inputSchema: {
      birth_date: calendarDay,
      benefit_at_fra: z.coerce.number().min(0),
      claim_age_months: wholeNumber(SS_MIN_CLAIM_AGE_MONTHS, SS_MAX_CLAIM_AGE_MONTHS).optional(),
    },
    readOnly: true,
    routes: [],
    handler: async ({ birth_date, benefit_at_fra, claim_age_months }) => {
      const cents = exactCents(benefit_at_fra);
      if (cents === null) throw new Error('benefit_at_fra must be an amount of zero or more with at most 2 decimals');
      const fra = fullRetirementAgeMonths(birth_date);
      const ages =
        claim_age_months !== undefined
          ? [claim_age_months]
          : [...new Set([...Array.from({ length: 9 }, (_, i) => (62 + i) * 12), fra])].sort((a, b) => a - b);
      return {
        birth_date,
        benefit_at_fra: centsText(cents),
        full_retirement_age_months: fra,
        full_retirement_age: ageText(fra),
        claims: ages.map((months) => {
          const monthly = monthlyBenefitCents(cents, birth_date, months);
          return {
            claim_age_months: months,
            claim_age: ageText(months),
            factor: claimFactor(birth_date, months),
            monthly_benefit: centsText(monthly),
            annual_benefit: centsText(monthly * 12),
          };
        }),
      };
    },
  });
});
