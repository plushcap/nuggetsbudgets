import { z } from 'zod';
import { amountCents, centsAmount } from './budgetTotals.js';
import { calendarDay, decimalInput, isNonNegativeDecimal, moneyInput, queryBoolean, queryCalendarDay, queryEnum, queryPage, queryUuid } from './primitives.js';
import { dayText, instant, nullableDayText, nullableResponseAmount, nullableResponseDecimal, responseAmount, responseCount } from './responses.js';
import { einInput } from './w2s.js';

/**
 * Paychecks: each paystub's gross-to-net detail, kept apart from the accounts and the budget
 * (which see only the deposit of take-home pay). A paycheck is a person's, from an employer, on
 * a pay date; its line items say what made up gross pay and what came off it, each under one
 * category, so totals add up across people and employers.
 *
 * The classification is the ledger's own, two levels of rows (paycheck_categories), seeded with
 * a default set (paycheckCategoryDefaults.ts) that a ledger admin renames, extends or trims:
 *  1. a group (no parent): its effect on pay (PAYCHECK_EFFECTS) decides its line items'
 *     arithmetic;
 *  2. a category, under a group: what a line item is filed under. Its tax treatment (pre-tax or
 *     after-tax, only under a group that comes off net pay) and what it counts as
 *     (PAYCHECK_COUNTS_AS, optional) are the category's, never the line item's.
 * The pages, and every message a person reads, name the levels Group › Category.
 *
 * The only fixed lists here describe behaviour, never names: the effects, the tax treatments,
 * and the meanings a feature reads (the retirement plan's salary, deferrals and premiums).
 * Which meanings fit which effect is fixed here too ({@link PAYCHECK_COUNTS_AS_EFFECT}), and
 * some fix the treatment ({@link PAYCHECK_COUNTS_AS_TREATMENT}: a Roth deferral is after-tax).
 *
 * Amounts are pre-signed, as everywhere in the app: pay positive, taxes and deductions negative,
 * employer-paid positive. The line items whose group adds to gross pay add up to gross pay, and
 * gross pay plus the line items whose group comes off net pay is net pay; the others never
 * count. The database checks both at COMMIT (`paycheckTotals` is the same rule, for the form and
 * the API's refusal).
 */

// ---------------------------------------------------------------------------
// Vocabulary (the CHECK lists; vocabulary.ts names them for the vocabulary test)
// ---------------------------------------------------------------------------

/**
 * paycheck_categories.effect, set on groups: what its line items do to pay. `adds_to_gross`:
 * they make up gross pay; `comes_off_net`: they are taken from gross pay to make net pay;
 * `no_effect`: neither (what the employer pays on top: a 401(k) match).
 */
export const PAYCHECK_EFFECTS = ['adds_to_gross', 'comes_off_net', 'no_effect'] as const;
export const paycheckEffect = z.enum(PAYCHECK_EFFECTS);
export type PaycheckEffect = z.infer<typeof paycheckEffect>;

/** paycheck_categories.tax_treatment, set on categories under a group that comes off net pay: taken out before income tax, or after. */
export const PAYCHECK_TAX_TREATMENTS = ['pre_tax', 'after_tax'] as const;
export const paycheckTaxTreatment = z.enum(PAYCHECK_TAX_TREATMENTS);
export type PaycheckTaxTreatment = z.infer<typeof paycheckTaxTreatment>;

/**
 * paycheck_categories.counts_as, optional on a category: what its line items mean to the features
 * that read paychecks (the retirement plan reads pay, deferrals, the match and premiums). A
 * category without one is counted in its group's totals and nowhere else.
 *
 * Taxes and FSA contributions come in the kinds a W-2 reports apart (federal, state and local
 * income tax in boxes 2, 17 and 19; Social Security and Medicare in boxes 4 and 6; dependent care
 * in box 10), so a category says which box its line items belong to. The broad `income_tax`,
 * `payroll_tax` and `fsa_contribution` stay, for a category that is none of those kinds or doesn't
 * say which. Pay years (payYears.ts) read the kinds apart, box by box.
 */
export const PAYCHECK_COUNTS_AS = [
  'regular_pay',
  'irregular_pay',
  'commission_pay',
  'federal_income_tax',
  'state_income_tax',
  'local_income_tax',
  'income_tax',
  'social_security_tax',
  'medicare_tax',
  'state_disability_tax',
  'payroll_tax',
  'pretax_retirement_deferral',
  'roth_retirement_deferral',
  'after_tax_retirement_deferral',
  'retirement_loan_repayment',
  'employer_retirement_match',
  'hsa_contribution',
  'employer_hsa_contribution',
  'health_fsa_contribution',
  'dependent_care_fsa_contribution',
  'fsa_contribution',
  'health_premium',
] as const;
export const paycheckCountsAs = z.enum(PAYCHECK_COUNTS_AS);
export type PaycheckCountsAs = z.infer<typeof paycheckCountsAs>;

/**
 * The effect each counts-as value needs its category's group to have: pay adds to gross, taxes and
 * deductions come off net, what the employer pays has no effect.
 */
export const PAYCHECK_COUNTS_AS_EFFECT: Readonly<Record<PaycheckCountsAs, PaycheckEffect>> = {
  regular_pay: 'adds_to_gross',
  irregular_pay: 'adds_to_gross',
  commission_pay: 'adds_to_gross',
  federal_income_tax: 'comes_off_net',
  state_income_tax: 'comes_off_net',
  local_income_tax: 'comes_off_net',
  income_tax: 'comes_off_net',
  social_security_tax: 'comes_off_net',
  medicare_tax: 'comes_off_net',
  state_disability_tax: 'comes_off_net',
  payroll_tax: 'comes_off_net',
  pretax_retirement_deferral: 'comes_off_net',
  roth_retirement_deferral: 'comes_off_net',
  after_tax_retirement_deferral: 'comes_off_net',
  retirement_loan_repayment: 'comes_off_net',
  employer_retirement_match: 'no_effect',
  hsa_contribution: 'comes_off_net',
  employer_hsa_contribution: 'no_effect',
  health_fsa_contribution: 'comes_off_net',
  dependent_care_fsa_contribution: 'comes_off_net',
  fsa_contribution: 'comes_off_net',
  health_premium: 'comes_off_net',
};

/**
 * The tax treatment some counts-as values are: a Roth deferral is after-tax, a pre-tax deferral,
 * an HSA or an FSA contribution pre-tax, a tax has none (null). A category with one of these
 * has exactly that treatment; the others choose their own.
 */
export const PAYCHECK_COUNTS_AS_TREATMENT: Readonly<Partial<Record<PaycheckCountsAs, PaycheckTaxTreatment | null>>> = {
  federal_income_tax: null,
  state_income_tax: null,
  local_income_tax: null,
  income_tax: null,
  social_security_tax: null,
  medicare_tax: null,
  state_disability_tax: null,
  payroll_tax: null,
  pretax_retirement_deferral: 'pre_tax',
  roth_retirement_deferral: 'after_tax',
  after_tax_retirement_deferral: 'after_tax',
  retirement_loan_repayment: 'after_tax',
  hsa_contribution: 'pre_tax',
  health_fsa_contribution: 'pre_tax',
  dependent_care_fsa_contribution: 'pre_tax',
  fsa_contribution: 'pre_tax',
};

/** The counts-as values a category of a group with `effect` may have. */
export const countsAsFor = (effect: PaycheckEffect): PaycheckCountsAs[] => PAYCHECK_COUNTS_AS.filter((value) => PAYCHECK_COUNTS_AS_EFFECT[value] === effect);

/** Whether a category under a group with `effect` may have a tax treatment: only where its line items come off net pay. */
export const treatmentAllowed = (effect: PaycheckEffect): boolean => effect === 'comes_off_net';

/** The treatment `countsAs` fixes (null: none, a tax's), or undefined where the category chooses its own. */
export function fixedTreatment(countsAs: PaycheckCountsAs | null): PaycheckTaxTreatment | null | undefined {
  if (countsAs === null || !Object.hasOwn(PAYCHECK_COUNTS_AS_TREATMENT, countsAs)) return undefined;
  return PAYCHECK_COUNTS_AS_TREATMENT[countsAs] ?? null;
}

/** The counts-as values the retirement plan reads as an employee's deferrals to a workplace plan (the IRS's 402(g) limit counts them). */
export const PAYCHECK_DEFERRAL_COUNTS_AS = ['pretax_retirement_deferral', 'roth_retirement_deferral'] as const satisfies readonly PaycheckCountsAs[];

// ---------------------------------------------------------------------------
// Arithmetic
// ---------------------------------------------------------------------------

export interface PaycheckTotals {
  /** The line items of each effect added up, in whole cents. */
  effectCents: Record<PaycheckEffect, number>;
  /** What gross pay must be: the line items that add to gross. */
  grossCents: number;
  /** What net pay must be: gross pay plus the (pre-signed) line items that come off net. */
  netCents: number;
}

/** A paycheck's totals from its line items, each with its group's effect: the one rule the database checks at COMMIT. */
export function paycheckTotals(lineItems: readonly { effect: PaycheckEffect; amount: number | string }[]): PaycheckTotals {
  const effectCents: Record<PaycheckEffect, number> = { adds_to_gross: 0, comes_off_net: 0, no_effect: 0 };
  for (const item of lineItems) effectCents[item.effect] += amountCents(item.amount);
  const grossCents = effectCents.adds_to_gross;
  return { effectCents, grossCents, netCents: grossCents + effectCents.comes_off_net };
}

/** Whether a paycheck's gross and net pay agree with its line items, to the cent. */
export function paycheckTotalsMatch(paycheck: { gross_pay: number | string; net_pay: number | string }, lineItems: Parameters<typeof paycheckTotals>[0]): boolean {
  const totals = paycheckTotals(lineItems);
  return totals.grossCents === amountCents(paycheck.gross_pay) && totals.netCents === amountCents(paycheck.net_pay);
}

/** paycheck_category_rules.match_text holds at most this many characters. */
export const PAYCHECK_MATCH_TEXT_MAX = 200;

/**
 * paycheck_category_rules.match_text: a line item's description as a rule compares it (lower
 * case, spaces collapsed, trimmed), cut to its first {@link PAYCHECK_MATCH_TEXT_MAX} characters
 * (a description of 200 can lower-case to more: "İ" is two), whole characters only, and trimmed
 * again.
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

/** How the pages name a category's place: "Taxes › Federal income tax". */
export const paycheckCategoryPath = (groupName: string, categoryName: string): string => `${groupName} › ${categoryName}`;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const nameText = (what: string) => z.string().trim().min(1, `${what} is required.`).max(100, `${what} must be 100 characters or fewer.`);
const notesText = z.string().trim().max(1000, 'Notes must be 1000 characters or fewer.').nullable();

/** POST /api/employers. `ein`: its employer identification number as its W-2s print it (box b), to match a W-2 to it by. */
export const employerCreateSchema = z.object({ name: nameText('The employer’s name'), ein: einInput.nullable().optional(), notes: notesText.optional() });
export type EmployerCreateBody = z.infer<typeof employerCreateSchema>;
/** PUT /api/employers/:uuid: what is given changes (`ein: null` clears it); `archived: true` hides it from the pickers. */
export const employerUpdateSchema = z.object({
  name: nameText('The employer’s name').optional(),
  ein: einInput.nullable().optional(),
  notes: notesText.optional(),
  archived: z.boolean().optional(),
});
export type EmployerUpdateBody = z.infer<typeof employerUpdateSchema>;

/**
 * POST /api/paycheck-categories (ledger admins): a group (`name` and `effect`) or a category
 * (`name` and `group_uuid`, with its `tax_treatment` and `counts_as` when it has them). A
 * category whose counts-as fixes its treatment gets that one when `tax_treatment` is left out.
 */
export const paycheckCategoryCreateSchema = z
  .object({
    name: nameText('The name'),
    effect: paycheckEffect.optional(),
    group_uuid: z.uuid().optional(),
    tax_treatment: paycheckTaxTreatment.nullable().optional(),
    counts_as: paycheckCountsAs.nullable().optional(),
  })
  .refine((body) => (body.effect === undefined) !== (body.group_uuid === undefined), {
    message: 'Give a group its effect (effect), or a category its group (group_uuid): one of the two.',
  })
  .refine((body) => body.group_uuid !== undefined || (body.tax_treatment == null && body.counts_as == null), {
    message: 'A group has no tax treatment and counts as nothing: its categories do.',
    path: ['effect'],
  });
export type PaycheckCategoryCreateBody = z.infer<typeof paycheckCategoryCreateSchema>;

/**
 * PUT /api/paycheck-categories/:uuid (ledger admins): what is given changes. A group's `name` and
 * `effect`; a category's `name`, `tax_treatment`, `counts_as`, and its group (`group_uuid`, a move).
 * Changing a group's effect, or moving a category to a group of another effect, is refused while
 * line items are filed under it (409 CATEGORY_EFFECT_LOCKED): it would change saved totals.
 */
export const paycheckCategoryUpdateSchema = z.object({
  name: nameText('The name').optional(),
  effect: paycheckEffect.optional(),
  group_uuid: z.uuid().optional(),
  tax_treatment: paycheckTaxTreatment.nullable().optional(),
  counts_as: paycheckCountsAs.nullable().optional(),
});
export type PaycheckCategoryUpdateBody = z.infer<typeof paycheckCategoryUpdateSchema>;

/**
 * POST /api/paycheck-categories/:uuid/merge (ledger admins): a category into another category of a
 * group with the same effect (its line items and rules move, and it is deleted), or a group into
 * another group of the same effect (its categories move under it, each merged into a category of
 * the same name there, and the group is deleted).
 */
export const paycheckCategoryMergeSchema = z.object({ into_uuid: z.uuid() });
export type PaycheckCategoryMergeBody = z.infer<typeof paycheckCategoryMergeSchema>;

/** PUT /api/paycheck-categories/order (ledger admins): every group, or every category of one group, in their new order. */
export const paycheckCategoryOrderSchema = z.object({
  uuids: z
    .array(z.uuid())
    .min(1)
    .max(200)
    .refine((uuids) => new Set(uuids).size === uuids.length, 'Name each one once.'),
});
export type PaycheckCategoryOrderBody = z.infer<typeof paycheckCategoryOrderSchema>;

/** POST /api/paycheck-category-rules. */
export const paycheckCategoryRuleCreateSchema = z.object({
  employer_uuid: z.uuid(),
  description: z.string().trim().min(1, 'The description is required.').max(200, 'The description must be 200 characters or fewer.'),
  category_uuid: z.uuid(),
});
export type PaycheckCategoryRuleCreateBody = z.infer<typeof paycheckCategoryRuleCreateSchema>;
/** PUT /api/paycheck-category-rules/:uuid: file the description under another category. */
export const paycheckCategoryRuleUpdateSchema = z.object({ category_uuid: z.uuid() });
export type PaycheckCategoryRuleUpdateBody = z.infer<typeof paycheckCategoryRuleUpdateSchema>;

/**
 * One line item of a paycheck in a request, filed under a category (never a group). Hours and
 * rate only under a group that adds to gross pay (the server refuses them elsewhere). A rate is
 * never negative: a reversal's hours or amount carry its sign.
 */
export const paycheckLineItemInputSchema = z.object({
  category_uuid: z.uuid(),
  description: z.string().trim().max(200, 'A line item’s description must be 200 characters or fewer.').default(''),
  amount: moneyInput('A line item’s amount must be a number with at most 2 decimals.'),
  ytd_amount: moneyInput('A line item’s year-to-date amount must be a number with at most 2 decimals.').nullable().optional(),
  hours: decimalInput(2, 'Hours must be a number with at most 2 decimals.', { precision: 9 }).nullable().optional(),
  rate: decimalInput(4, 'A rate must be a number with at most 4 decimals.', { precision: 12 })
    .refine(isNonNegativeDecimal, 'A rate is never negative: a reversal’s hours or amount carry its sign.')
    .nullable()
    .optional(),
});
export type PaycheckLineItemInput = z.infer<typeof paycheckLineItemInputSchema>;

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

const lineItems = z.array(paycheckLineItemInputSchema).min(1, 'A paycheck needs its line items.').max(100);

/** POST /api/paychecks, and each of POST /api/paychecks/bulk's: a paycheck with every line item, and the deposits it went to. */
export const paycheckCreateSchema = z
  .object({
    ...paycheckHeader,
    line_items: lineItems,
    deposit_transaction_uuids: z.array(z.uuid()).max(10).default([]),
  })
  .refine(periodInOrder, { message: 'The pay period must start on or before its end.', path: ['period_end'] });
export type PaycheckCreateBody = z.infer<typeof paycheckCreateSchema>;

/** PUT /api/paychecks/:uuid: the header and every line item, replaced (deposits are set apart); without `sequence`, it keeps its own. */
export const paycheckUpdateSchema = z
  .object({ ...paycheckHeader, sequence: paycheckSequence.optional(), line_items: lineItems })
  .refine(periodInOrder, { message: 'The pay period must start on or before its end.', path: ['period_end'] });
export type PaycheckUpdateBody = z.infer<typeof paycheckUpdateSchema>;

/** POST /api/paychecks/bulk: up to 100, each saved whole or not at all. */
export const paycheckBulkCreateSchema = z.object({ paychecks: z.array(paycheckCreateSchema).min(1).max(100) });
export type PaycheckBulkCreateBody = z.infer<typeof paycheckBulkCreateSchema>;

/**
 * PUT /api/paychecks/:uuid/line-items: every line item replaced, with gross and net pay given
 * again (they must agree with the line items). POST adds line items, with the new gross and net pay.
 */
export const paycheckLineItemsSchema = z.object({
  line_items: z.array(paycheckLineItemInputSchema).min(1).max(100),
  gross_pay: moneyInput('Gross pay must be a number with at most 2 decimals.'),
  net_pay: moneyInput('Net pay must be a number with at most 2 decimals.'),
});
export type PaycheckLineItemsBody = z.infer<typeof paycheckLineItemsSchema>;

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

/** An employer (GET /api/employers, and on a paycheck). `ein` is box b of its W-2s, as printed; not unique. */
export const employerResponseSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  ein: z.string().nullable(),
  notes: z.string().nullable(),
  archived: z.boolean(),
  paycheck_count: responseCount,
  w2_count: responseCount,
  created_at: instant,
  updated_at: instant,
});
export type EmployerResponse = z.infer<typeof employerResponseSchema>;

/** A group as a category, a total or a summary row names it. */
export const paycheckGroupRefSchema = z.object({ uuid: z.uuid(), name: z.string(), effect: paycheckEffect });
export type PaycheckGroupRef = z.infer<typeof paycheckGroupRefSchema>;

/** A category as a line item, a rule or a summary row names it: with its group, and its place ("Taxes › Federal income tax"). */
export const paycheckCategoryRefSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  /** "Group › Category", as the pages show it. */
  path: z.string(),
  group: paycheckGroupRefSchema,
  tax_treatment: paycheckTaxTreatment.nullable(),
  counts_as: paycheckCountsAs.nullable(),
});
export type PaycheckCategoryRef = z.infer<typeof paycheckCategoryRefSchema>;

/**
 * A category of the tree (GET /api/paycheck-categories). `default_key` names the default it was
 * seeded or restored as (null for one the ledger made), whatever it is called now: "Restore
 * defaults" adds back the defaults whose key is missing. `line_count` counts the line items filed
 * under it, `rule_count` its employers' rules.
 */
export const paycheckCategoryNodeSchema = paycheckCategoryRefSchema.extend({
  level: z.literal('category'),
  default_key: z.string().nullable(),
  position: z.number().int(),
  line_count: responseCount,
  rule_count: responseCount,
});
export type PaycheckCategoryNode = z.infer<typeof paycheckCategoryNodeSchema>;

/** A group of the tree, with its categories in their order. `line_count` counts its categories' line items. */
export const paycheckGroupNodeSchema = z.object({
  level: z.literal('group'),
  uuid: z.uuid(),
  name: z.string(),
  effect: paycheckEffect,
  default_key: z.string().nullable(),
  position: z.number().int(),
  line_count: responseCount,
  categories: z.array(paycheckCategoryNodeSchema),
});
export type PaycheckGroupNode = z.infer<typeof paycheckGroupNodeSchema>;

/** GET /api/paycheck-categories (and PUT …/order's answer): every group, in order, each with its categories. */
export const paycheckCategoryTreeSchema = z.object({ groups: z.array(paycheckGroupNodeSchema) });
export type PaycheckCategoryTree = z.infer<typeof paycheckCategoryTreeSchema>;

/** What POST /api/paycheck-categories and PUT /api/paycheck-categories/:uuid answer: the group or the category, as the tree has it. */
export const paycheckCategoryWriteResponseSchema = z.discriminatedUnion('level', [paycheckGroupNodeSchema, paycheckCategoryNodeSchema]);
export type PaycheckCategoryWriteResponse = z.infer<typeof paycheckCategoryWriteResponseSchema>;

/** POST /api/paycheck-categories/:uuid/merge's answer. `categories_moved`: a group's categories now under the other (0 for a category). */
export const paycheckCategoryMergeResponseSchema = z.object({
  merged: z.literal(true),
  line_items_moved: z.number().int(),
  rules_moved: z.number().int(),
  categories_moved: z.number().int(),
});
export type PaycheckCategoryMergeResponse = z.infer<typeof paycheckCategoryMergeResponseSchema>;

/** Why "Restore defaults" left a missing default out: a group or category of that name is there, or its group's effect isn't the default's any more. */
export const PAYCHECK_RESTORE_SKIP_REASONS = ['name_taken', 'effect_differs'] as const;

/** POST /api/paycheck-categories/restore-defaults' answer: what it added (nothing there changes), and the missing defaults it couldn't. */
export const paycheckRestoreDefaultsResponseSchema = z.object({
  groups_added: z.number().int(),
  categories_added: z.number().int(),
  skipped: z.array(z.object({ default_key: z.string(), name: z.string(), reason: z.enum(PAYCHECK_RESTORE_SKIP_REASONS) })),
});
export type PaycheckRestoreDefaultsResponse = z.infer<typeof paycheckRestoreDefaultsResponseSchema>;

/** A category rule (GET /api/paycheck-category-rules). `match_text` is a line item description as compared (untrusted: the employer's payroll wrote it). */
export const paycheckCategoryRuleResponseSchema = z.object({
  uuid: z.uuid(),
  employer: z.object({ uuid: z.uuid(), name: z.string() }),
  match_text: z.string(),
  category: paycheckCategoryRefSchema,
  created_at: instant,
  updated_at: instant,
});
export type PaycheckCategoryRuleResponse = z.infer<typeof paycheckCategoryRuleResponseSchema>;

export const paycheckLineItemResponseSchema = z.object({
  uuid: z.uuid(),
  category: paycheckCategoryRefSchema,
  /** As printed on the stub (untrusted: the employer's payroll wrote it). */
  description: z.string(),
  amount: responseAmount,
  ytd_amount: nullableResponseAmount,
  hours: nullableResponseDecimal,
  rate: nullableResponseDecimal,
  position: z.number().int(),
});
export type PaycheckLineItemResponse = z.infer<typeof paycheckLineItemResponseSchema>;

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

/** A group's line items added up (pre-signed), on a paycheck or in a summary period. */
export const paycheckGroupTotalSchema = z.object({ group: paycheckGroupRefSchema, amount: responseAmount });
export type PaycheckGroupTotal = z.infer<typeof paycheckGroupTotalSchema>;

/** The line items of each effect added up (pre-signed): `adds_to_gross` is gross pay's, `comes_off_net` the deductions', `no_effect` what the employer paid on top. */
export const paycheckEffectTotalsSchema = z.object({ adds_to_gross: responseAmount, comes_off_net: responseAmount, no_effect: responseAmount });
export type PaycheckEffectTotals = z.infer<typeof paycheckEffectTotalsSchema>;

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
  /** Each group with line items on it, added up, in the groups' order. */
  totals: z.array(paycheckGroupTotalSchema),
  effect_totals: paycheckEffectTotalsSchema,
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
  line_items: z.array(paycheckLineItemResponseSchema),
  deposits: z.array(paycheckDepositResponseSchema),
});
export type PaycheckResponse = z.infer<typeof paycheckResponseSchema>;

/** GET /api/paychecks: a page, newest pay date first. */
export const paycheckListResponseSchema = z.object({
  paychecks: z.array(paycheckListItemSchema),
  pagination: z.object({ page: z.number().int(), limit: z.number().int(), total: responseCount }),
});
export type PaycheckListResponse = z.infer<typeof paycheckListResponseSchema>;

/**
 * One row of POST /api/paychecks/bulk's answer, in the order sent. `exists`: that person, employer,
 * pay date and sequence were already there (nothing changed). A row `refused` with PAY_YEAR_CLOSED
 * names the closed pay year, as the refusal of one paycheck does (`person_uuid`, `tax_year`); both
 * are null on every other row.
 */
export const paycheckBulkResultSchema = z.object({
  index: z.number().int(),
  status: z.enum(['created', 'exists', 'refused']),
  uuid: z.uuid().nullable(),
  code: z.string().nullable(),
  error: z.string().nullable(),
  person_uuid: z.uuid().nullable(),
  tax_year: z.number().int().nullable(),
});
export const paycheckBulkResponseSchema = z.object({ results: z.array(paycheckBulkResultSchema), created: z.number().int(), exists: z.number().int(), refused: z.number().int() });
export type PaycheckBulkResponse = z.infer<typeof paycheckBulkResponseSchema>;

/** GET /api/paychecks/summary: each period's line items by category, and its gross and net pay. */
export const paycheckReportSchema = z.object({
  period: z.enum(PAYCHECK_SUMMARY_PERIODS),
  /** 'YYYY-MM' or 'YYYY', oldest first. */
  periods: z.array(
    z.object({
      period: z.string(),
      paycheck_count: responseCount,
      gross_pay: responseAmount,
      net_pay: responseAmount,
      totals: z.array(paycheckGroupTotalSchema),
      effect_totals: paycheckEffectTotalsSchema,
    }),
  ),
  /** Each category's line items added up in a period: by period, then in the tree's order. */
  rows: z.array(
    z.object({
      period: z.string(),
      category: paycheckCategoryRefSchema,
      amount: responseAmount,
      /** Its line items' hours added up; null when none gave hours. */
      hours: nullableResponseDecimal,
    }),
  ),
});
export type PaycheckReport = z.infer<typeof paycheckReportSchema>;

/**
 * Refusal codes the paycheck routes answer (DomainError codes). PAY_YEAR_CLOSED: the paycheck's
 * year (its pay date's) is a closed pay year of its person (payYears.ts), RECORD_BUSY that year
 * was being closed or reopened at the same time.
 */
export const PAYCHECK_ERROR_CODES = [
  'PAYCHECK_TOTALS_MISMATCH',
  'PAYCHECK_NOT_FOUND',
  'DUPLICATE_PAYCHECK',
  'HOURS_NOT_ALLOWED',
  'GROUP_NOT_CATEGORY',
  'CATEGORY_NOT_GROUP',
  'CATEGORY_IN_USE',
  'CATEGORY_EFFECT_LOCKED',
  'CATEGORY_EFFECT_MISMATCH',
  'CATEGORY_COUNTS_AS_MISMATCH',
  'CATEGORY_TREATMENT_FIXED',
  'CATEGORY_TREATMENT_NOT_ALLOWED',
  'CATEGORY_NAME_TAKEN',
  'EMPLOYER_NAME_TAKEN',
  'EMPLOYER_HAS_PAYCHECKS',
  'PERSON_HAS_PAYCHECKS',
  'RULE_EXISTS',
  'INVALID_REFERENCE',
  'PAYCHECK_NOT_SAVED',
  'PAY_YEAR_CLOSED',
  'RECORD_BUSY',
] as const;
export type PaycheckErrorCode = (typeof PAYCHECK_ERROR_CODES)[number];
