import { z } from 'zod';
import { amountCents, centsAmount } from './budgetTotals.js';
import { calendarDay, decimalInput, isNonNegativeDecimal, moneyInput, queryBoolean, queryCalendarDay, queryEnum, queryPage, queryUuid } from './primitives.js';
import { dayText, instant, nullableDayText, nullableResponseAmount, nullableResponseDecimal, responseAmount, responseCount } from './responses.js';

/**
 * Paychecks: each paystub's gross-to-net detail, kept apart from the accounts and the budget
 * (which see only the deposit of take-home pay). A paycheck is a person's, from an employer, on
 * a pay date; its lines say what made up gross pay and what came off it, each under one
 * category, so totals add up across people and employers.
 *
 * The categories are a tree of three levels:
 *  1. the group (PAYCHECK_LINE_GROUPS), fixed: it decides a line's arithmetic;
 *  2. the type: a built-in one (PAYCHECK_BUILTIN_TYPES, defined here, never stored) or a ledger's
 *     own (a paycheck_categories row with no parent);
 *  3. a detail, optional: a paycheck_categories row under a type (built-in or the ledger's).
 * The pages, and every message a person reads, name the levels Group › Category › Subcategory
 * (the type is a category there, a detail a subcategory).
 * Pre-tax or after-tax belongs to the category, never the line: a built-in type's is fixed or a
 * default; a ledger's type sets its own; a detail inherits its type's unless it sets one (and
 * can't where the type's is fixed).
 *
 * Amounts are pre-signed, as everywhere in the app: earnings positive, taxes and deductions
 * negative, employer-paid positive. The earnings lines add up to gross pay, and gross pay plus
 * the lines of the four deduction groups is net pay; employer-paid lines never count. The
 * database checks both at COMMIT (`paycheckTotals` is the same rule, for the form and the API's
 * refusal).
 */

// ---------------------------------------------------------------------------
// Vocabulary (the CHECK lists; vocabulary.ts names them for the vocabulary test)
// ---------------------------------------------------------------------------

/** paycheck_lines.line_group, paycheck_categories.line_group: the first level of the tree. */
export const PAYCHECK_LINE_GROUPS = ['earnings', 'taxes', 'retirement', 'health_benefits', 'other_deductions', 'employer_paid'] as const;
export const paycheckLineGroup = z.enum(PAYCHECK_LINE_GROUPS);
export type PaycheckLineGroup = z.infer<typeof paycheckLineGroup>;

/** Each group as the pages name it. */
export const PAYCHECK_LINE_GROUP_NAMES: Readonly<Record<PaycheckLineGroup, string>> = {
  earnings: 'Earnings',
  taxes: 'Taxes',
  retirement: 'Retirement',
  health_benefits: 'Health & benefits',
  other_deductions: 'Other deductions',
  employer_paid: 'Employer-paid',
};

/** The groups whose lines come off gross pay to make net pay. */
export const PAYCHECK_DEDUCTION_GROUPS = ['taxes', 'retirement', 'health_benefits', 'other_deductions'] as const satisfies readonly PaycheckLineGroup[];

/** The groups whose categories carry a tax treatment (taxes, earnings and employer-paid have none). */
export const PAYCHECK_TREATED_GROUPS = ['retirement', 'health_benefits', 'other_deductions'] as const satisfies readonly PaycheckLineGroup[];
export const isTreatedGroup = (group: PaycheckLineGroup): boolean => (PAYCHECK_TREATED_GROUPS as readonly string[]).includes(group);

/** paycheck_categories.tax_treatment: taken out before income tax, or after. */
export const PAYCHECK_TAX_TREATMENTS = ['pre_tax', 'after_tax'] as const;
export const paycheckTaxTreatment = z.enum(PAYCHECK_TAX_TREATMENTS);
export type PaycheckTaxTreatment = z.infer<typeof paycheckTaxTreatment>;

export interface PaycheckBuiltinType {
  key: string;
  group: PaycheckLineGroup;
  name: string;
  /** Null for a group without treatment. */
  treatment: PaycheckTaxTreatment | null;
  /** The treatment is the type's meaning (a Roth deferral is after-tax): a detail can't change it. */
  treatmentFixed: boolean;
}

const builtin = (key: string, group: PaycheckLineGroup, name: string, treatment: PaycheckTaxTreatment | null = null, treatmentFixed = false): PaycheckBuiltinType => ({
  key,
  group,
  name,
  treatment,
  treatmentFixed,
});

/**
 * The built-in types, in the order the pages list them. Their keys are what the reports and the
 * retirement plan read (a Roth 401(k) line counts toward the deferral limit as a Roth one), so a
 * key is never renamed or reused; the list only grows.
 */
export const PAYCHECK_BUILTIN_TYPES = [
  builtin('regular_pay', 'earnings', 'Regular pay'),
  builtin('overtime', 'earnings', 'Overtime'),
  builtin('bonus', 'earnings', 'Bonus'),
  builtin('commission', 'earnings', 'Commission'),
  builtin('paid_time_off', 'earnings', 'Paid time off'),
  builtin('other_earnings', 'earnings', 'Other earnings'),
  builtin('federal_income_tax', 'taxes', 'Federal income tax'),
  builtin('social_security', 'taxes', 'Social Security'),
  builtin('medicare', 'taxes', 'Medicare'),
  builtin('state_income_tax', 'taxes', 'State income tax'),
  builtin('local_income_tax', 'taxes', 'Local income tax'),
  builtin('state_disability_paid_leave', 'taxes', 'State disability or paid leave'),
  builtin('traditional_401k', 'retirement', 'Traditional 401(k)/403(b)', 'pre_tax', true),
  builtin('roth_401k', 'retirement', 'Roth 401(k)/403(b)', 'after_tax', true),
  builtin('after_tax_401k', 'retirement', 'After-tax 401(k)', 'after_tax', true),
  builtin('retirement_loan_repayment', 'retirement', '401(k) loan repayment', 'after_tax', true),
  builtin('hsa', 'health_benefits', 'HSA', 'pre_tax', true),
  builtin('health_fsa', 'health_benefits', 'Health FSA', 'pre_tax', true),
  builtin('dependent_care_fsa', 'health_benefits', 'Dependent care FSA', 'pre_tax', true),
  builtin('medical', 'health_benefits', 'Medical', 'pre_tax'),
  builtin('dental', 'health_benefits', 'Dental', 'pre_tax'),
  builtin('vision', 'health_benefits', 'Vision', 'pre_tax'),
  builtin('life_insurance', 'health_benefits', 'Life insurance', 'after_tax'),
  builtin('disability_insurance', 'health_benefits', 'Disability insurance', 'after_tax'),
  builtin('union_dues', 'other_deductions', 'Union dues', 'after_tax'),
  builtin('charity', 'other_deductions', 'Charity', 'after_tax'),
  builtin('garnishment', 'other_deductions', 'Garnishment', 'after_tax'),
  builtin('other_deduction', 'other_deductions', 'Other deduction', 'after_tax'),
  builtin('employer_401k_match', 'employer_paid', '401(k) match'),
  builtin('employer_hsa', 'employer_paid', 'Employer HSA'),
  builtin('employer_health_cost', 'employer_paid', 'Employer health cost'),
] as const satisfies readonly PaycheckBuiltinType[];

/** paycheck_lines.builtin_type, paycheck_categories.builtin_parent, paycheck_category_rules.builtin_type. */
export const PAYCHECK_BUILTIN_TYPE_KEYS = PAYCHECK_BUILTIN_TYPES.map((type) => type.key) as unknown as readonly [string, ...string[]];
export const paycheckBuiltinTypeKey = z.enum(PAYCHECK_BUILTIN_TYPE_KEYS, { error: 'Give a built-in paycheck category’s key.' });

const BUILTIN_BY_KEY: ReadonlyMap<string, PaycheckBuiltinType> = new Map(PAYCHECK_BUILTIN_TYPES.map((type) => [type.key, type]));
/** A built-in type by its key; undefined for one that isn't. */
export const paycheckBuiltinType = (key: string): PaycheckBuiltinType | undefined => BUILTIN_BY_KEY.get(key);

/** The built-in types whose lines are employee deferrals to a workplace plan (the IRS's 402(g) limit counts them). */
export const PAYCHECK_DEFERRAL_TYPES = ['traditional_401k', 'roth_401k'] as const;
/** The built-in types whose lines are premiums for coverage (the Healthcare tab's "what you pay now"). */
export const PAYCHECK_PREMIUM_TYPES = ['medical', 'dental', 'vision'] as const;

// ---------------------------------------------------------------------------
// Arithmetic
// ---------------------------------------------------------------------------

export interface PaycheckTotals {
  /** Each group's lines added up, in whole cents. */
  groupCents: Record<PaycheckLineGroup, number>;
  /** What gross pay must be: the earnings lines. */
  grossCents: number;
  /** What net pay must be: gross pay plus the deduction groups' (pre-signed) lines. */
  netCents: number;
}

/** A paycheck's totals from its lines: the one rule the database checks at COMMIT. */
export function paycheckTotals(lines: readonly { line_group: PaycheckLineGroup; amount: number | string }[]): PaycheckTotals {
  const groupCents = Object.fromEntries(PAYCHECK_LINE_GROUPS.map((group) => [group, 0])) as Record<PaycheckLineGroup, number>;
  for (const line of lines) groupCents[line.line_group] += amountCents(line.amount);
  const grossCents = groupCents.earnings;
  const netCents = grossCents + PAYCHECK_DEDUCTION_GROUPS.reduce((sum, group) => sum + groupCents[group], 0);
  return { groupCents, grossCents, netCents };
}

/** Whether a paycheck's gross and net pay agree with its lines, to the cent. */
export function paycheckTotalsMatch(paycheck: { gross_pay: number | string; net_pay: number | string }, lines: Parameters<typeof paycheckTotals>[0]): boolean {
  const totals = paycheckTotals(lines);
  return totals.grossCents === amountCents(paycheck.gross_pay) && totals.netCents === amountCents(paycheck.net_pay);
}

/** paycheck_category_rules.match_text holds at most this many characters. */
export const PAYCHECK_MATCH_TEXT_MAX = 200;

/**
 * paycheck_category_rules.match_text: a line's description as a rule compares it (lower case,
 * spaces collapsed, trimmed), cut to its first {@link PAYCHECK_MATCH_TEXT_MAX} characters (a
 * description of 200 can lower-case to more: "İ" is two), whole characters only, and trimmed again.
 */
export function paycheckMatchText(description: string): string {
  const text = description.trim().replace(/\s+/g, ' ').toLowerCase();
  if (text.length <= PAYCHECK_MATCH_TEXT_MAX) return text;
  let cut = '';
  for (const character of text) {
    if (cut.length + character.length > PAYCHECK_MATCH_TEXT_MAX) break;
    cut += character;
  }
  return cut.trimEnd();
}

/** An amount in whole cents as the API answers money (a number with at most two decimals). */
export const paycheckAmount = (cents: number): number => centsAmount(cents);

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const nameText = (what: string) => z.string().trim().min(1, `${what} is required.`).max(100, `${what} must be 100 characters or fewer.`);
const notesText = z.string().trim().max(1000, 'Notes must be 1000 characters or fewer.').nullable();

/** POST /api/employers. */
export const employerCreateSchema = z.object({ name: nameText('The employer’s name'), notes: notesText.optional() });
export type EmployerCreateBody = z.infer<typeof employerCreateSchema>;
/** PUT /api/employers/:uuid: what is given changes; `archived: true` hides it from the pickers. */
export const employerUpdateSchema = z.object({ name: nameText('The employer’s name').optional(), notes: notesText.optional(), archived: z.boolean().optional() });
export type EmployerUpdateBody = z.infer<typeof employerUpdateSchema>;

/**
 * POST /api/paycheck-categories (ledger admins). A type of the ledger's own: a group, no parent,
 * and a treatment when its group has them. A detail: a parent, either a built-in type
 * (`parent_type_key`) or the ledger's type (`parent_uuid`); its group is its parent's; a
 * treatment of its own, or null to inherit.
 */
export const paycheckCategoryCreateSchema = z
  .object({
    name: nameText('The category’s name'),
    line_group: paycheckLineGroup.optional(),
    parent_type_key: paycheckBuiltinTypeKey.optional(),
    parent_uuid: z.uuid().optional(),
    tax_treatment: paycheckTaxTreatment.nullable().optional(),
  })
  .refine((body) => [body.parent_type_key, body.parent_uuid].filter((parent) => parent !== undefined).length <= 1, {
    message: 'Give one parent: parent_type_key or parent_uuid.',
  })
  .refine((body) => body.parent_type_key !== undefined || body.parent_uuid !== undefined || body.line_group !== undefined, {
    message: 'A category needs its group (line_group); a subcategory needs its parent (parent_type_key or parent_uuid).',
  });
export type PaycheckCategoryCreateBody = z.infer<typeof paycheckCategoryCreateSchema>;

/** PUT /api/paycheck-categories/:uuid (ledger admins): rename, change the treatment, or move a detail under another type of its group. */
export const paycheckCategoryUpdateSchema = z.object({
  name: nameText('The category’s name').optional(),
  tax_treatment: paycheckTaxTreatment.nullable().optional(),
  parent_type_key: paycheckBuiltinTypeKey.optional(),
  parent_uuid: z.uuid().optional(),
});
export type PaycheckCategoryUpdateBody = z.infer<typeof paycheckCategoryUpdateSchema>;

/** A category as a line or a rule names it: a built-in type by key, or the ledger's type or detail by uuid. Exactly one. */
const categoryRef = {
  type_key: paycheckBuiltinTypeKey.optional(),
  category_uuid: z.uuid().optional(),
};
const oneCategory = (body: { type_key?: string | undefined; category_uuid?: string | undefined }) => (body.type_key === undefined) !== (body.category_uuid === undefined);
const ONE_CATEGORY = 'Give one category: type_key (a built-in category’s key) or category_uuid.';

/** POST /api/paycheck-categories/:uuid/merge (ledger admins): move its lines and rules into another category of its group, then delete it. */
export const paycheckCategoryMergeSchema = z.object(categoryRef).refine(oneCategory, { message: ONE_CATEGORY });
export type PaycheckCategoryMergeBody = z.infer<typeof paycheckCategoryMergeSchema>;

/** POST /api/paycheck-category-rules. */
export const paycheckCategoryRuleCreateSchema = z
  .object({ employer_uuid: z.uuid(), description: z.string().trim().min(1, 'The description is required.').max(200, 'The description must be 200 characters or fewer.'), ...categoryRef })
  .refine(oneCategory, { message: ONE_CATEGORY });
export type PaycheckCategoryRuleCreateBody = z.infer<typeof paycheckCategoryRuleCreateSchema>;
/** PUT /api/paycheck-category-rules/:uuid: file the description under another category. */
export const paycheckCategoryRuleUpdateSchema = z.object(categoryRef).refine(oneCategory, { message: ONE_CATEGORY });
export type PaycheckCategoryRuleUpdateBody = z.infer<typeof paycheckCategoryRuleUpdateSchema>;

/**
 * One line of a paycheck in a request. Hours and rate only on an earnings line (the server refuses
 * them elsewhere). A rate is never negative: a reversal line's hours or amount carry its sign.
 */
export const paycheckLineInputSchema = z
  .object({
    ...categoryRef,
    description: z.string().trim().max(200, 'A line’s description must be 200 characters or fewer.').default(''),
    amount: moneyInput('A line’s amount must be a number with at most 2 decimals.'),
    ytd_amount: moneyInput('A line’s year-to-date amount must be a number with at most 2 decimals.').nullable().optional(),
    hours: decimalInput(2, 'Hours must be a number with at most 2 decimals.', { precision: 9 }).nullable().optional(),
    rate: decimalInput(4, 'A rate must be a number with at most 4 decimals.', { precision: 12 })
      .refine(isNonNegativeDecimal, 'A rate is never negative: a reversal line’s hours or amount carry its sign.')
      .nullable()
      .optional(),
  })
  .refine(oneCategory, { message: ONE_CATEGORY });
export type PaycheckLineInput = z.infer<typeof paycheckLineInputSchema>;

/** 1 for the day's first check from the employer; 2 for a second (a bonus check), and so on. */
const paycheckSequence = z.number().int().min(1).max(99);

const paycheckHeader = {
  person_uuid: z.uuid(),
  employer_uuid: z.uuid(),
  pay_date: calendarDay,
  period_start: calendarDay.nullable().optional(),
  period_end: calendarDay.nullable().optional(),
  /** 1 when not given. */
  sequence: paycheckSequence.default(1),
  gross_pay: moneyInput('Gross pay must be a number with at most 2 decimals.'),
  net_pay: moneyInput('Net pay must be a number with at most 2 decimals.'),
  notes: notesText.optional(),
};

const periodInOrder = (body: { period_start?: string | null | undefined; period_end?: string | null | undefined }) =>
  !body.period_start || !body.period_end || body.period_start <= body.period_end;

/** POST /api/paychecks, and each of POST /api/paychecks/bulk's: a paycheck with every line, and the deposits it went to. */
export const paycheckCreateSchema = z
  .object({
    ...paycheckHeader,
    lines: z.array(paycheckLineInputSchema).min(1, 'A paycheck needs its lines.').max(100),
    deposit_transaction_uuids: z.array(z.uuid()).max(10).default([]),
  })
  .refine(periodInOrder, { message: 'The pay period must start on or before its end.', path: ['period_end'] });
export type PaycheckCreateBody = z.infer<typeof paycheckCreateSchema>;

/** PUT /api/paychecks/:uuid: the header and every line, replaced (deposits are set apart); without `sequence`, it keeps its own. */
export const paycheckUpdateSchema = z
  .object({ ...paycheckHeader, sequence: paycheckSequence.optional(), lines: z.array(paycheckLineInputSchema).min(1, 'A paycheck needs its lines.').max(100) })
  .refine(periodInOrder, { message: 'The pay period must start on or before its end.', path: ['period_end'] });
export type PaycheckUpdateBody = z.infer<typeof paycheckUpdateSchema>;

/** POST /api/paychecks/bulk: up to 100, each saved whole or not at all. */
export const paycheckBulkCreateSchema = z.object({ paychecks: z.array(paycheckCreateSchema).min(1).max(100) });
export type PaycheckBulkCreateBody = z.infer<typeof paycheckBulkCreateSchema>;

/**
 * PUT /api/paychecks/:uuid/lines: every line replaced, with gross and net pay given again (they
 * must agree with the lines). POST adds lines, with the new gross and net pay.
 */
export const paycheckLinesSchema = z.object({
  lines: z.array(paycheckLineInputSchema).min(1).max(100),
  gross_pay: moneyInput('Gross pay must be a number with at most 2 decimals.'),
  net_pay: moneyInput('Net pay must be a number with at most 2 decimals.'),
});
export type PaycheckLinesBody = z.infer<typeof paycheckLinesSchema>;

/** PUT /api/paychecks/:uuid/deposits: the deposits (this ledger's transactions) the paycheck went to; [] unlinks them all. */
export const paycheckDepositsSchema = z.object({ transaction_uuids: z.array(z.uuid()).max(10) });
export type PaycheckDepositsBody = z.infer<typeof paycheckDepositsSchema>;

/** POST /api/paychecks/:uuid/attachments/base64: a document for a client that can't send a form (an agent's tool). */
export const paycheckAttachmentBase64Schema = z.object({
  file_name: z.string().trim().min(1).max(255),
  /** The file's bytes, base64; at most the upload limit once decoded (the server checks). */
  content_base64: z.string().min(1).max(7_000_000),
  notes: notesText.optional(),
});
export type PaycheckAttachmentBase64Body = z.infer<typeof paycheckAttachmentBase64Schema>;

/** GET /api/paychecks. */
export const paycheckListQuery = z.object({
  ...queryPage({ defaultLimit: 50, maxLimit: 200 }),
  person: queryUuid(),
  employer: queryUuid(),
  from: queryCalendarDay(),
  to: queryCalendarDay(),
  /** Only paychecks without a linked deposit (for the agent linking them). */
  unlinked: queryBoolean({ default: false }),
});
export type PaycheckListQuery = z.infer<typeof paycheckListQuery>;

/** GET /api/paychecks/latest: the person's last paycheck from the employer (to copy). */
export const paycheckLatestQuery = z.object({ person: queryUuid(), employer: queryUuid() });
export type PaycheckLatestQuery = z.infer<typeof paycheckLatestQuery>;

export const PAYCHECK_SUMMARY_PERIODS = ['month', 'year'] as const;
/** GET /api/paychecks/summary. */
export const paycheckSummaryQuery = z.object({
  period: queryEnum(PAYCHECK_SUMMARY_PERIODS, { default: 'month' }),
  person: queryUuid(),
  employer: queryUuid(),
  from: queryCalendarDay(),
  to: queryCalendarDay(),
});
export type PaycheckSummaryQuery = z.infer<typeof paycheckSummaryQuery>;

/** GET /api/paycheck-category-rules. */
export const paycheckCategoryRuleListQuery = z.object({ employer: queryUuid() });
export type PaycheckCategoryRuleListQuery = z.infer<typeof paycheckCategoryRuleListQuery>;

/** GET /api/employers. */
export const employerListQuery = z.object({ include_archived: queryBoolean({ default: false }) });
export type EmployerListQuery = z.infer<typeof employerListQuery>;

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

/** An employer (GET /api/employers, and on a paycheck). */
export const employerResponseSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  notes: z.string().nullable(),
  archived: z.boolean(),
  paycheck_count: responseCount,
  created_at: instant,
  updated_at: instant,
});
export type EmployerResponse = z.infer<typeof employerResponseSchema>;

/**
 * A node of the category tree (GET /api/paycheck-categories): a built-in type (`builtin: true`,
 * `key` set, no uuid), the ledger's type, or a detail (`parent` names its type). `tax_treatment`
 * is the node's own (null for a detail that inherits); `effective_treatment` the one its lines get.
 */
export const paycheckCategoryNodeSchema = z.object({
  /** The built-in type's key; null for the ledger's own rows. */
  key: z.string().nullable(),
  /** The ledger's row; null for a built-in type. */
  uuid: z.uuid().nullable(),
  builtin: z.boolean(),
  level: z.enum(['type', 'detail']),
  line_group: paycheckLineGroup,
  name: z.string(),
  /** "Health & benefits › Medical › Anthem PPO". */
  path: z.string(),
  tax_treatment: paycheckTaxTreatment.nullable(),
  effective_treatment: paycheckTaxTreatment.nullable(),
  treatment_fixed: z.boolean(),
  /** A detail's type: a built-in key or the ledger's type's uuid. */
  parent: z.object({ key: z.string().nullable(), uuid: z.uuid().nullable() }).nullable(),
  line_count: responseCount,
});
export type PaycheckCategoryNode = z.infer<typeof paycheckCategoryNodeSchema>;

/** GET /api/paycheck-categories: every node, in tree order (group, type, its details). */
export const paycheckCategoryTreeSchema = z.object({ categories: z.array(paycheckCategoryNodeSchema) });
export type PaycheckCategoryTree = z.infer<typeof paycheckCategoryTreeSchema>;

/** A category as a line, a rule or a summary row names it. */
export const paycheckCategoryRefSchema = z.object({
  key: z.string().nullable(),
  uuid: z.uuid().nullable(),
  line_group: paycheckLineGroup,
  /** The type's name; for a detail, its type's. */
  type_name: z.string(),
  /** The detail's name; null on a type. */
  detail_name: z.string().nullable(),
  path: z.string(),
  effective_treatment: paycheckTaxTreatment.nullable(),
});
export type PaycheckCategoryRef = z.infer<typeof paycheckCategoryRefSchema>;

/** A category rule (GET /api/paycheck-category-rules). `match_text` is a line description as compared (untrusted: the employer's payroll wrote it). */
export const paycheckCategoryRuleResponseSchema = z.object({
  uuid: z.uuid(),
  employer: z.object({ uuid: z.uuid(), name: z.string() }),
  match_text: z.string(),
  category: paycheckCategoryRefSchema,
  created_at: instant,
  updated_at: instant,
});
export type PaycheckCategoryRuleResponse = z.infer<typeof paycheckCategoryRuleResponseSchema>;

export const paycheckLineResponseSchema = z.object({
  uuid: z.uuid(),
  line_group: paycheckLineGroup,
  category: paycheckCategoryRefSchema,
  /** As printed on the stub (untrusted: the employer's payroll wrote it). */
  description: z.string(),
  amount: responseAmount,
  ytd_amount: nullableResponseAmount,
  hours: nullableResponseDecimal,
  rate: nullableResponseDecimal,
  position: z.number().int(),
});
export type PaycheckLineResponse = z.infer<typeof paycheckLineResponseSchema>;

/** A deposit a paycheck went to: the ledger's transaction. */
export const paycheckDepositResponseSchema = z.object({
  transaction_uuid: z.uuid(),
  transaction_date: dayText,
  amount: responseAmount,
  account_name: z.string().nullable(),
  /** The bank's text (untrusted). */
  description: z.string().nullable(),
});
export type PaycheckDepositResponse = z.infer<typeof paycheckDepositResponseSchema>;

const groupTotals = z.object(Object.fromEntries(PAYCHECK_LINE_GROUPS.map((group) => [group, responseAmount])) as Record<PaycheckLineGroup, typeof responseAmount>);

/** A paycheck in a list (GET /api/paychecks). */
export const paycheckListItemSchema = z.object({
  uuid: z.uuid(),
  person: z.object({ uuid: z.uuid(), name: z.string() }),
  employer: z.object({ uuid: z.uuid(), name: z.string() }),
  pay_date: dayText,
  period_start: nullableDayText,
  period_end: nullableDayText,
  sequence: z.number().int(),
  gross_pay: responseAmount,
  net_pay: responseAmount,
  /** Each group's lines added up (pre-signed). */
  totals: groupTotals,
  /** The linked deposits added up; 0 with none. */
  deposits_total: responseAmount,
  deposit_count: responseCount,
  attachment_count: responseCount,
  created_at: instant,
  updated_at: instant,
});
export type PaycheckListItem = z.infer<typeof paycheckListItemSchema>;

/** One paycheck (GET /api/paychecks/:uuid; what a create or an update answers). */
export const paycheckResponseSchema = paycheckListItemSchema.extend({
  notes: z.string().nullable(),
  lines: z.array(paycheckLineResponseSchema),
  deposits: z.array(paycheckDepositResponseSchema),
});
export type PaycheckResponse = z.infer<typeof paycheckResponseSchema>;

/** GET /api/paychecks: a page, newest pay date first. */
export const paycheckListResponseSchema = z.object({
  paychecks: z.array(paycheckListItemSchema),
  pagination: z.object({ page: z.number().int(), limit: z.number().int(), total: responseCount }),
});
export type PaycheckListResponse = z.infer<typeof paycheckListResponseSchema>;

/** One row of POST /api/paychecks/bulk's answer, in the order sent. `exists`: that person, employer, pay date and sequence were already there (nothing changed). */
export const paycheckBulkResultSchema = z.object({
  index: z.number().int(),
  status: z.enum(['created', 'exists', 'refused']),
  uuid: z.uuid().nullable(),
  code: z.string().nullable(),
  error: z.string().nullable(),
});
export const paycheckBulkResponseSchema = z.object({ results: z.array(paycheckBulkResultSchema), created: z.number().int(), exists: z.number().int(), refused: z.number().int() });
export type PaycheckBulkResponse = z.infer<typeof paycheckBulkResponseSchema>;

/** GET /api/paychecks/summary: each period's lines by category, and its gross and net pay. */
export const paycheckReportSchema = z.object({
  period: z.enum(PAYCHECK_SUMMARY_PERIODS),
  /** 'YYYY-MM' or 'YYYY', oldest first. */
  periods: z.array(
    z.object({
      period: z.string(),
      paycheck_count: responseCount,
      gross_pay: responseAmount,
      net_pay: responseAmount,
      totals: groupTotals,
    }),
  ),
  rows: z.array(
    z.object({
      period: z.string(),
      category: paycheckCategoryRefSchema,
      amount: responseAmount,
      /** Earnings lines' hours added up; null when none gave hours. */
      hours: nullableResponseDecimal,
    }),
  ),
});
export type PaycheckReport = z.infer<typeof paycheckReportSchema>;

/** Refusal codes the paycheck routes answer (DomainError codes). */
export const PAYCHECK_ERROR_CODES = [
  'PAYCHECK_TOTALS_MISMATCH',
  'PAYCHECK_NOT_FOUND',
  'DUPLICATE_PAYCHECK',
  'HOURS_ON_NON_EARNINGS',
  'CATEGORY_GROUP_MISMATCH',
  'CATEGORY_IN_USE',
  'CATEGORY_TREATMENT_FIXED',
  'CATEGORY_TREATMENT_REQUIRED',
  'CATEGORY_NAME_TAKEN',
  'EMPLOYER_NAME_TAKEN',
  'EMPLOYER_HAS_PAYCHECKS',
  'PERSON_HAS_PAYCHECKS',
  'RULE_EXISTS',
  'INVALID_REFERENCE',
  'PAYCHECK_NOT_SAVED',
] as const;
export type PaycheckErrorCode = (typeof PAYCHECK_ERROR_CODES)[number];
