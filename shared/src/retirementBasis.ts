import { z } from 'zod';
import { calendarDay, moneyInput, wholeNumberInput } from './primitives.js';
import { instant } from './responses.js';
import { ROTH_ORDERINGS, type TaxTreatment } from './retirementModel.js';
import { regexRuleProblem } from './rulePattern.js';

/**
 * What a retirement account's money counts as for tax: the tax entries beside its transactions
 * (retirement_basis_entries), the rules the bank sync tags its new transactions by
 * (retirement_basis_rules), and the Roth layers the retirement plan reads from them
 * (`roth_layers` on a model account). A transaction stays the record of money moving; an entry
 * says what it was (pre-tax, Roth, the employer's, after-tax; a contribution, a conversion, a
 * rollover, a distribution) and for which tax year, and never changes the transaction.
 */

// The CHECK lists of the two tables (vocabulary.ts names them for the vocabulary test).

/** retirement_basis_entries.kind. `opening` and `correction` (and a conversion or rollover inside the account) have no transaction. */
export const BASIS_ENTRY_KINDS = ['contribution', 'conversion', 'rollover_in', 'distribution', 'opening', 'correction'] as const;
export const basisEntryKind = z.enum(BASIS_ENTRY_KINDS);
export type BasisEntryKind = z.infer<typeof basisEntryKind>;

/** retirement_basis_entries.source: the member's pre-tax money, their Roth money, the employer's (pre-tax), after-tax money. */
export const BASIS_SOURCES = ['pre_tax', 'roth', 'employer', 'after_tax'] as const;
export const basisSource = z.enum(BASIS_SOURCES);
export type BasisSource = z.infer<typeof basisSource>;

/** retirement_basis_entries.origin: who said it. A rule never replaces a member's (or an agent's). */
export const BASIS_ORIGINS = ['rule', 'default_split', 'member', 'agent'] as const;
export const basisOrigin = z.enum(BASIS_ORIGINS);
export type BasisOrigin = z.infer<typeof basisOrigin>;

/** retirement_basis_rules.direction: a deposit (above 0) or a withdrawal. */
export const BASIS_RULE_DIRECTIONS = ['in', 'out'] as const;
export const basisRuleDirection = z.enum(BASIS_RULE_DIRECTIONS);
export type BasisRuleDirection = z.infer<typeof basisRuleDirection>;

/** retirement_basis_rules.match_method: the description contains the text (ignoring case), or matches a regular expression. */
export const BASIS_MATCH_METHODS = ['contains', 'regex'] as const;
export const basisMatchMethod = z.enum(BASIS_MATCH_METHODS);
export type BasisMatchMethod = z.infer<typeof basisMatchMethod>;

/** retirement_basis_rules.result_kind: what a rule tags a transaction as (a deposit: the first three; a withdrawal: a distribution). */
export const BASIS_RULE_KINDS = ['contribution', 'conversion', 'rollover_in', 'distribution'] as const;
export const basisRuleKind = z.enum(BASIS_RULE_KINDS);
export type BasisRuleKind = z.infer<typeof basisRuleKind>;

/** retirement_basis_rules.result_source: a source, or `plan_split`, the base plan's contribution split of the account. */
export const BASIS_RULE_SOURCES = [...BASIS_SOURCES, 'plan_split'] as const;
export const basisRuleSource = z.enum(BASIS_RULE_SOURCES);
export type BasisRuleSource = z.infer<typeof basisRuleSource>;

/** retirement_basis_rules.tax_year_rule: the transaction's year; or that year, asked about when it is dated January 1 to April 15 (an IRA's prior-year contribution window). */
export const BASIS_TAX_YEAR_RULES = ['date_year', 'ask_if_before_april_15'] as const;
export const basisTaxYearRule = z.enum(BASIS_TAX_YEAR_RULES);
export type BasisTaxYearRule = z.infer<typeof basisTaxYearRule>;

/** The tax treatments of a retirement account, whose money has a tax source worth recording. */
export const RETIREMENT_BASIS_TREATMENTS = ['traditional', 'roth', 'mixed', 'hsa', '529', 'pension'] as const satisfies readonly TaxTreatment[];
export const isRetirementBasisTreatment = (treatment: TaxTreatment | null | undefined): boolean =>
  treatment !== null && treatment !== undefined && (RETIREMENT_BASIS_TREATMENTS as readonly string[]).includes(treatment);

/** The words of a description that is never basis: investment income, a market move, a fee. */
const NOT_BASIS_WORDS = 'dividends?|div|interest|reinvest(ed|ment)?|capital gains?|cap gains?|fees?|market value|change in value|gains?|loss(es)?|unrealized|realized';

/**
 * Whether a description reads as investment income, a market move or a fee, which is never basis:
 * a dividend, its reinvestment, interest, a gain or a loss, a change in market value, a fee. The
 * bank sync's default split and the to-tag list leave such transactions out (the SQL says the
 * same: NOT_BASIS_SQL_PATTERN).
 */
export const NOT_BASIS_DESCRIPTION = new RegExp(`\\b(${NOT_BASIS_WORDS})\\b`, 'i');
/** {@link NOT_BASIS_DESCRIPTION} as a Postgres regular expression (`~*`), word bounds as \m and \M. */
export const NOT_BASIS_SQL_PATTERN = `\\m(${NOT_BASIS_WORDS})\\M`;

/**
 * Whether a description says the deposit is a contribution: the only deposits the plan's split
 * may tag on its own (an allowlist: a description it doesn't know is listed for a member to tag).
 */
export const CONTRIBUTION_DESCRIPTION =
  /\b(contributions?|contrib|payroll|deferrals?|deferred comp(ensation)?|match(ing)?|employer|profit[ -]?sharing|safe[ -]?harbou?r|non-?elective|true[ -]?up)\b/i;

/**
 * Whether a description reads as something else besides (or instead of) a contribution: a
 * rollover, a transfer, an exchange, a conversion, a loan, earnings, or a correction of one
 * ("Contribution Adjustment", "Contribution Reversal"). Such a deposit is never split by the plan:
 * it waits for a member (or a rule) to say what it is.
 */
export const NOT_CONTRIBUTION_DESCRIPTION =
  /\b(roll[ -]?overs?|rolled over|transfe?rr?(ed|s)?|transfr|trnsfr|xfer|trf|exchanges?|conversions?|converted|recharacteri[sz](ation|ed)s?|loans?|earnings?|adjust(ment|ed)?s?|adj|reversals?|reversed|corrections?|refunds?|returned|excess|forfeitures?|forfeited|re-?deposits?|matching gifts?)\b/i;

/**
 * The source a contribution's description names, or null: Roth, after-tax, pre-tax, or the
 * employer's (a match, profit sharing, safe harbor, a nonelective contribution, a true-up). A
 * description that names one is tagged that source whole, not by the member's split.
 */
export const CONTRIBUTION_SOURCE_WORDS: readonly (readonly [BasisSource | 'employer_money', RegExp])[] = [
  ['roth', /\broth\b/i],
  ['after_tax', /\bafter[ -]?tax\b/i],
  ['pre_tax', /\bpre[ -]?tax\b/i],
  ['employer_money', /\b(match(ing)?|employer|er|profit[ -]?sharing|safe[ -]?harbou?r|non-?elective|true[ -]?up)\b/i],
];

/** The earliest tax year an entry may count for (IRAs began in 1974). */
export const BASIS_MIN_TAX_YEAR = 1974;
/** The first Roth contribution's year: Roth IRAs began in 1998. */
export const ROTH_MIN_TAX_YEAR = 1998;
/** The most entries one transaction may be split into. */
export const BASIS_MAX_ENTRIES_PER_TRANSACTION = 12;
/** The most conversions an opening basis may list. */
export const BASIS_MAX_OPENING_CONVERSIONS = 60;
/** The untagged deposits the basis answer names. */
export const BASIS_UNTAGGED_SHOWN = 5;
/** The most rules an account may have. */
export const BASIS_MAX_RULES_PER_ACCOUNT = 50;

const taxYearInput = wholeNumberInput(BASIS_MIN_TAX_YEAR, 2999, `tax_year must be a year from ${BASIS_MIN_TAX_YEAR} to 2999`);
const notesInput = z.string().trim().max(1000, 'notes can be up to 1,000 characters').nullable();

/** POST /api/retirement-basis/accounts/:accountUuid/entries: an entry without a transaction (an opening basis, a correction, a conversion or rollover inside the account). */
/** A conversion's taxable part (only that owes the 10% within its five years); absent: all of it. */
const taxableInput = moneyInput('taxable_amount must be an amount').optional();

export const basisEntryCreateSchema = z.strictObject({
  kind: z.enum(['opening', 'correction', 'conversion', 'rollover_in']),
  source: basisSource,
  tax_year: taxYearInput,
  amount: moneyInput('amount must be an amount'),
  /** For a conversion's Roth side: the part that was taxable when converted (absent: all of it). */
  taxable_amount: taxableInput,
  entry_date: calendarDay,
  notes: notesInput.optional(),
});
export type BasisEntryCreateBody = z.infer<typeof basisEntryCreateSchema>;

/** PATCH /api/retirement-basis/entries/:uuid: its source, year, amount, date or notes; `needs_confirmation: false` confirms the year a rule gave. */
export const basisEntryUpdateSchema = z
  .strictObject({
    source: basisSource.optional(),
    tax_year: taxYearInput.optional(),
    amount: moneyInput('amount must be an amount').optional(),
    entry_date: calendarDay.optional(),
    /** A conversion's Roth side: the part that was taxable when converted (null: all of it). */
    taxable_amount: moneyInput('taxable_amount must be an amount').nullable().optional(),
    notes: notesInput.optional(),
    needs_confirmation: z.literal(false).optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'Give at least one field to change.');
export type BasisEntryUpdateBody = z.infer<typeof basisEntryUpdateSchema>;

/** One part of a transaction's split by source. */
export const basisTransactionEntrySchema = z.strictObject({
  kind: basisRuleKind,
  source: basisSource,
  tax_year: taxYearInput,
  amount: moneyInput('amount must be an amount'),
  /** For a conversion's Roth side: the part that was taxable when converted (absent: all of it). */
  taxable_amount: taxableInput,
  notes: notesInput.optional(),
});
export type BasisTransactionEntryBody = z.infer<typeof basisTransactionEntrySchema>;

/** PUT /api/retirement-basis/transactions/:transactionUuid: the transaction's entries, all of them (an empty list clears them). */
export const basisTransactionEntriesSchema = z.strictObject({
  entries: z.array(basisTransactionEntrySchema).max(BASIS_MAX_ENTRIES_PER_TRANSACTION, `A transaction takes at most ${BASIS_MAX_ENTRIES_PER_TRANSACTION} entries.`),
});
export type BasisTransactionEntriesBody = z.infer<typeof basisTransactionEntriesSchema>;

/** POST /api/retirement-basis/accounts/:accountUuid/conversions: pre-tax money converted to Roth inside the account (two entries, no transaction). */
export const basisConversionSchema = z.strictObject({
  amount: moneyInput('amount must be an amount above 0'),
  tax_year: taxYearInput,
  entry_date: calendarDay,
  /** What was converted: the member's pre-tax money (the default), the employer's, or after-tax money (a backdoor Roth: none of it taxable). */
  from_source: z.enum(['pre_tax', 'employer', 'after_tax']).optional(),
  /** The part that was taxable when converted; absent: all of it from pre-tax money, none from after-tax. */
  taxable_amount: taxableInput,
  notes: notesInput.optional(),
});
export type BasisConversionBody = z.infer<typeof basisConversionSchema>;

/**
 * PUT /api/retirement-basis/accounts/:accountUuid/opening: the account's basis before its history
 * in the ledger, replacing the opening basis set before: its Roth contributions as of a day, each
 * conversion by tax year, its after-tax basis, and the first Roth contribution's year.
 */
export const basisOpeningSchema = z.strictObject({
  as_of: calendarDay,
  roth_contributions: moneyInput('roth_contributions must be an amount'),
  after_tax_basis: moneyInput('after_tax_basis must be an amount').optional(),
  conversions: z
    .array(z.strictObject({ tax_year: taxYearInput, amount: moneyInput('a conversion’s amount must be an amount'), taxable_amount: taxableInput }))
    .max(BASIS_MAX_OPENING_CONVERSIONS, `An opening basis lists at most ${BASIS_MAX_OPENING_CONVERSIONS} conversions.`),
  first_tax_year: wholeNumberInput(ROTH_MIN_TAX_YEAR, 2999, `first_tax_year must be a year from ${ROTH_MIN_TAX_YEAR}`).nullable(),
});
export type BasisOpeningBody = z.infer<typeof basisOpeningSchema>;

/** A rule's fields, as a body sends them. */
const ruleFields = {
  name: z.string().trim().min(1, 'name is required').max(100, 'name can be up to 100 characters'),
  priority: wholeNumberInput(0, 1000, 'priority must be a whole number from 0 to 1000'),
  is_active: z.boolean(),
  direction: basisRuleDirection,
  counterpart_account_uuid: z.uuid().nullable(),
  match_method: basisMatchMethod.nullable(),
  match_text: z.string().trim().min(1, 'match_text can’t be empty').max(200, 'match_text can be up to 200 characters').nullable(),
  result_kind: basisRuleKind,
  result_source: basisRuleSource,
  tax_year_rule: basisTaxYearRule,
};

/** What a rule as a whole can't be, or null: a withdrawal is a distribution and a deposit isn't; a match method goes with its text; a regex the matcher may run. */
export function basisRuleProblem(rule: {
  direction: BasisRuleDirection;
  result_kind: BasisRuleKind;
  match_method: BasisMatchMethod | null;
  match_text: string | null;
  result_source: BasisRuleSource;
}): { field: string; message: string } | null {
  if ((rule.direction === 'out') !== (rule.result_kind === 'distribution')) {
    return { field: 'result_kind', message: 'A withdrawal (out) is tagged as a distribution, and a deposit (in) as a contribution, conversion or rollover.' };
  }
  if ((rule.match_method === null) !== (rule.match_text === null)) {
    return { field: 'match_text', message: 'A description match takes both its method and its text (or neither).' };
  }
  if (rule.match_method === 'regex' && rule.match_text !== null) {
    const problem = regexRuleProblem(rule.match_text);
    if (problem) return { field: 'match_text', message: problem };
  }
  if (rule.result_source === 'plan_split' && rule.result_kind !== 'contribution') {
    return { field: 'result_source', message: 'The plan’s contribution split is for contributions.' };
  }
  return null;
}

/** POST /api/retirement-basis/accounts/:accountUuid/rules. */
export const basisRuleCreateSchema = z
  .strictObject({
    ...ruleFields,
    priority: ruleFields.priority.optional(),
    is_active: ruleFields.is_active.optional(),
    counterpart_account_uuid: ruleFields.counterpart_account_uuid.optional(),
    match_method: ruleFields.match_method.optional(),
    match_text: ruleFields.match_text.optional(),
    tax_year_rule: ruleFields.tax_year_rule.optional(),
  })
  .superRefine((rule, context) => {
    const problem = basisRuleProblem({ ...rule, match_method: rule.match_method ?? null, match_text: rule.match_text ?? null });
    if (problem) context.addIssue({ code: 'custom', message: problem.message, path: [problem.field] });
  });
export type BasisRuleCreateBody = z.infer<typeof basisRuleCreateSchema>;

/** PATCH /api/retirement-basis/rules/:uuid: any of its fields; the rule as changed is checked whole (basisRuleProblem). */
export const basisRuleUpdateSchema = z
  .strictObject({
    name: ruleFields.name.optional(),
    priority: ruleFields.priority.optional(),
    is_active: ruleFields.is_active.optional(),
    direction: ruleFields.direction.optional(),
    counterpart_account_uuid: ruleFields.counterpart_account_uuid.optional(),
    match_method: ruleFields.match_method.optional(),
    match_text: ruleFields.match_text.optional(),
    result_kind: ruleFields.result_kind.optional(),
    result_source: ruleFields.result_source.optional(),
    tax_year_rule: ruleFields.tax_year_rule.optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'Give at least one field to change.');
export type BasisRuleUpdateBody = z.infer<typeof basisRuleUpdateSchema>;

// ---------------------------------------------------------------------------
// Answers

/** One tax entry. Money as decimal text. */
export const basisEntryResponseSchema = z.object({
  uuid: z.string(),
  account_uuid: z.string(),
  transaction_uuid: z.string().nullable(),
  /** The transaction's description, for the lists; null without one. Text a bank wrote. */
  transaction_description: z.string().nullable(),
  transaction_amount: z.string().nullable(),
  entry_date: z.string(),
  kind: basisEntryKind,
  source: basisSource,
  tax_year: z.number().int(),
  amount: z.string(),
  /** A conversion's Roth side: the part that was taxable when converted; null: all of it (or not a conversion). */
  taxable_amount: z.string().nullable(),
  origin: basisOrigin,
  rule_uuid: z.string().nullable(),
  /** The rule's name, when a rule made it. */
  rule_name: z.string().nullable(),
  needs_confirmation: z.boolean(),
  opening: z.boolean(),
  /** Its transaction's amount or sign changed since: the entries no longer fit it, and don't count until fixed. */
  stale: z.boolean(),
  notes: z.string().nullable(),
  created_at: instant,
  updated_at: instant,
});
export type BasisEntry = z.infer<typeof basisEntryResponseSchema>;

export const basisRuleResponseSchema = z.object({
  uuid: z.string(),
  account_uuid: z.string(),
  name: z.string(),
  priority: z.number().int(),
  is_active: z.boolean(),
  direction: basisRuleDirection,
  counterpart_account_uuid: z.string().nullable(),
  counterpart_account_name: z.string().nullable(),
  match_method: basisMatchMethod.nullable(),
  match_text: z.string().nullable(),
  result_kind: basisRuleKind,
  result_source: basisRuleSource,
  tax_year_rule: basisTaxYearRule,
  created_at: instant,
  updated_at: instant,
});
export type BasisRule = z.infer<typeof basisRuleResponseSchema>;

/**
 * An account's Roth layers as of a day, in cents, worked out from its entries (the service's
 * `layers`): what is left of its Roth contributions and of each conversion after its
 * distributions (an IRA's in the IRS's order, a workplace plan's pro rata), its after-tax basis,
 * the Roth balance (the whole balance of a Roth account; a mixed account's Roth share of it), and
 * the earnings, the Roth balance less the basis left (never below 0: a basis above the balance is
 * `basis_over_balance_cents`, a reconciliation problem). `untagged` counts the deposits no entry
 * describes; `to_confirm` the entries whose tax year a rule asks to confirm.
 */
export const rothLayersResponseSchema = z.object({
  ordering: z.enum(ROTH_ORDERINGS),
  /** The first Roth contribution's tax year: the account's, else the earliest Roth entry's; null with neither. */
  first_tax_year: z.number().int().nullable(),
  /** The account's own (accounts.roth_first_tax_year), null when it isn't set. */
  first_tax_year_set: z.number().int().nullable(),
  contributions_cents: z.number().int(),
  /** The tax years the Roth contributions recorded span (opening basis, contributions, rollovers in); null with none. */
  contribution_years: z.object({ first: z.number().int(), last: z.number().int() }).nullable(),
  /** By tax year, oldest first; `taxable_cents` of each was taxable when converted (only that owes the 10% within the five years). */
  conversions: z.array(z.object({ tax_year: z.number().int(), cents: z.number().int(), taxable_cents: z.number().int() })),
  basis_cents: z.number().int(),
  after_tax_basis_cents: z.number().int(),
  /** The pre-tax money recorded (the member's and the employer's), net of distributions and conversions. */
  pre_tax_recorded_cents: z.number().int(),
  roth_balance_cents: z.number().int().nullable(),
  earnings_cents: z.number().int().nullable(),
  basis_over_balance_cents: z.number().int(),
  untagged: z.object({ count: z.number().int(), cents: z.number().int() }),
  to_confirm: z.number().int(),
  /** Transactions whose entries no longer fit them (the transaction's amount or sign changed since): they don't count until they're fixed. */
  stale: z.number().int(),
  entry_count: z.number().int(),
  /**
   * Whether the account's basis before its history here is recorded (an opening basis, or a first
   * Roth year a member set). Without it the entries cover only the history the ledger has, and the
   * plan reads no layers for the account (ROTH_BASIS_MISSING says so when that matters).
   */
  opening_recorded: z.boolean(),
});
export type RothLayersAnswer = z.infer<typeof rothLayersResponseSchema>;

/** GET /api/retirement-basis/accounts/:accountUuid: the account, its layers today, its entries (newest first) and rules. */
export const retirementBasisResponseSchema = z.object({
  account: z.object({
    uuid: z.string(),
    name: z.string(),
    /** Its tax treatment, or the one suggested for it when unset. */
    tax_treatment: z.string(),
    /** A workplace plan (pro rata Roth withdrawals, the plan's contribution split for its deposits). */
    workplace: z.boolean(),
  }),
  as_of: z.string(),
  layers: rothLayersResponseSchema,
  /** The untagged transactions (layers.untagged: deposits and withdrawals), newest first, at most BASIS_UNTAGGED_SHOWN: what of each isn’t said yet, in its sign, and the other account of a transfer. */
  untagged_transactions: z.array(
    z.object({ transaction_uuid: z.string(), transaction_date: z.string(), amount: z.string(), from_account_name: z.string().nullable() }),
  ),
  entries: z.array(basisEntryResponseSchema),
  rules: z.array(basisRuleResponseSchema),
});
export type RetirementBasisAnswer = z.infer<typeof retirementBasisResponseSchema>;

/** GET/PUT /api/retirement-basis/transactions/:transactionUuid: the transaction, whether its account takes entries, and its entries. */
export const transactionBasisResponseSchema = z.object({
  transaction_uuid: z.string(),
  account_uuid: z.string(),
  account_name: z.string(),
  /** Whether the account is a retirement account, whose transactions take entries. */
  eligible: z.boolean(),
  /** Why the transaction takes none, when it doesn't (a balance adjustment, a split part, an amount of 0). */
  ineligible_reason: z.string().nullable(),
  workplace: z.boolean(),
  amount: z.string(),
  transaction_date: z.string(),
  entries: z.array(basisEntryResponseSchema),
  /** The rule that filled the entries in, while they are still its own; null otherwise. */
  rule: basisRuleResponseSchema.nullable(),
});
export type TransactionBasisAnswer = z.infer<typeof transactionBasisResponseSchema>;

/** POST /api/retirement-basis/accounts/:accountUuid/apply-rules: how many transactions the account's rules (and split) tagged. */
export const basisApplyRulesResponseSchema = z.object({ tagged: z.number().int(), entries: z.number().int() });
export type BasisApplyRulesAnswer = z.infer<typeof basisApplyRulesResponseSchema>;
