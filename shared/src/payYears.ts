import { z } from 'zod';
import { queryUuid } from './primitives.js';
import { nullableInstant, nullableResponseAmount, responseAmount, responseCount } from './responses.js';
import { W2_TAX_YEARS } from './w2s.js';

/**
 * Pay years: a household person's pay for one tax year, made complete from their W-2s where
 * paychecks are missing, compared with their paystubs box by box, and closable.
 *
 * **The year's pay**, per employer: where the person has a W-2 from that employer for the year,
 * its box 5 (Medicare wages), summed over its W-2s ("Wages (W-2 box 5)"); otherwise the stubs'
 * gross pay. The year's pay is the sum over employers, and each employer's figure says where it
 * came from (`pay_source`). A paycheck's year is its pay date's, a W-2's its tax year.
 *
 * **The comparison**, per employer with stubs or W-2s in the year: each row a W-2 figure beside
 * what the stubs on file make of it (their line items are pre-signed, so a tax or a deduction is
 * negated where the W-2 prints it positive), and the difference, W-2 minus stubs: positive when
 * the W-2 reports more than the stubs on file (a stub not on file), negative when the stubs have
 * more (a line filed under a category that counts as something else, a stub entered twice). An
 * employer with stubs but no W-2 has no W-2 figures (null); one with W-2s but no stubs, stubs of
 * 0. A row whose two sides are both zero is left out, but an "all kinds" row: it is there exactly
 * where the stubs have a line on its family's broad value. {@link PAY_YEAR_ROW_LABELS} says what
 * each row compares.
 *
 * **Closing** a year (any member, once it has ended: 31 December before the household's today)
 * saves its summary as it stood ({@link payYearStatementSchema}) and makes its paychecks and W-2s
 * read-only (409 PAY_YEAR_CLOSED) until a ledger admin reopens it. A closed year answers its saved
 * summary, with what today's comparison differs in (`since_close`: a category's counts_as or tax
 * treatment changed since, or a merge filed its line items under another category, say).
 */

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export const PAY_YEAR_STATUSES = ['open', 'closed'] as const;
export const payYearStatus = z.enum(PAY_YEAR_STATUSES);
export type PayYearStatus = z.infer<typeof payYearStatus>;

/** Where an employer's pay for the year comes from: its W-2s' box 5, or (with no W-2) its stubs' gross pay. */
export const PAY_YEAR_EMPLOYER_PAY_SOURCES = ['w2_box_5', 'stubs'] as const;
export const payYearEmployerPaySource = z.enum(PAY_YEAR_EMPLOYER_PAY_SOURCES);
export type PayYearEmployerPaySource = z.infer<typeof payYearEmployerPaySource>;

/** Where the year's pay comes from: every employer's from W-2s, every one's from stubs, or some of each. */
export const PAY_YEAR_PAY_SOURCES = ['w2_box_5', 'stubs', 'mixed'] as const;
export const payYearPaySource = z.enum(PAY_YEAR_PAY_SOURCES);
export type PayYearPaySource = z.infer<typeof payYearPaySource>;

/** How the pages and tools name the year's pay. */
export const PAY_YEAR_PAY_LABEL = 'Wages (W-2 box 5)';

/** The rows of an employer's comparison, in the form's order, then the "all kinds" totals. */
export const PAY_YEAR_ROW_KEYS = [
  'box_1',
  'box_2',
  'box_3',
  'box_4',
  'box_5',
  'box_6',
  'box_10',
  'box_12_deferrals',
  'box_12_roth',
  'box_12_hsa',
  'box_17',
  'box_19',
  'income_tax_all',
  'payroll_tax_all',
] as const;
export const payYearRowKey = z.enum(PAY_YEAR_ROW_KEYS);
export type PayYearRowKey = z.infer<typeof payYearRowKey>;

/**
 * Each row's label, and what it compares (the stubs' side by the line items' categories:
 * their group's effect, tax treatment and counts_as):
 *
 *   box_1             W-2 box 1 vs gross pay + every pre-tax line (a pre_tax category under a group that comes off net pay)
 *   box_2             box 2 vs −(federal_income_tax lines)
 *   box_3             box 3 vs gross pay + the pre-tax lines but pretax_retirement_deferral, capped at the year's Social Security wage base
 *   box_4             box 4 vs −(social_security_tax lines)
 *   box_5             box 5 vs box 3's stubs, uncapped
 *   box_6             box 6 vs −(medicare_tax lines)
 *   box_10            box 10 vs −(dependent_care_fsa_contribution lines)
 *   box_12_deferrals  box 12 codes D, E, F, G, H and S vs −(pretax_retirement_deferral lines)
 *   box_12_roth       box 12 codes AA, BB and EE vs −(roth_retirement_deferral lines)
 *   box_12_hsa        box 12 code W vs −(hsa_contribution lines) + employer_hsa_contribution lines
 *   box_17            boxes 17 (every state line) vs −(state_income_tax lines)
 *   box_19            boxes 19 (every local line) vs −(local_income_tax lines)
 *   income_tax_all    boxes 2 + 17 + 19 vs every income tax line, of a kind or the broad income_tax (exactly where the stubs have broad ones, zero or not)
 *   payroll_tax_all   boxes 4 + 6 vs Social Security, Medicare and the broad payroll_tax lines (exactly where the stubs have broad ones, zero or not)
 *
 * Where an employer's stubs file some of a family's tax under the broad value, its "all kinds" row
 * speaks for the family ({@link PAY_YEAR_ALL_KINDS_ROWS}): the kinds' own rows stay, with a note
 * saying so, and raise no `box_difference` check, since a broad line may be any of them.
 */
export const PAY_YEAR_ROW_LABELS: Readonly<Record<PayYearRowKey, string>> = {
  box_1: 'Box 1, wages',
  box_2: 'Box 2, federal income tax',
  box_3: 'Box 3, Social Security wages',
  box_4: 'Box 4, Social Security tax',
  box_5: 'Box 5, Medicare wages',
  box_6: 'Box 6, Medicare tax',
  box_10: 'Box 10, dependent care benefits',
  box_12_deferrals: 'Box 12, elective deferrals (D, E, F, G, H, S)',
  box_12_roth: 'Box 12, Roth deferrals (AA, BB, EE)',
  box_12_hsa: 'Box 12, HSA (W)',
  box_17: 'Box 17, state income tax',
  box_19: 'Box 19, local income tax',
  income_tax_all: 'Income tax, all kinds (boxes 2, 17, 19)',
  payroll_tax_all: 'Payroll tax, all kinds (boxes 4, 6)',
};

/**
 * Each "all kinds" row and the rows of its family: where an employer's stubs have lines on the
 * broad value (and so the "all kinds" row), it speaks for them.
 */
export const PAY_YEAR_ALL_KINDS_ROWS = {
  income_tax_all: ['box_2', 'box_17', 'box_19'],
  payroll_tax_all: ['box_4', 'box_6'],
} as const satisfies Partial<Record<PayYearRowKey, readonly PayYearRowKey[]>>;

/** The box 12 codes each box 12 row adds up. */
export const PAY_YEAR_BOX12_CODES = {
  box_12_deferrals: ['D', 'E', 'F', 'G', 'H', 'S'],
  box_12_roth: ['AA', 'BB', 'EE'],
  box_12_hsa: ['W'],
} as const;

/**
 * What a year's checks look at. `year_ended` is the one a close enforces (`blocks_close`); the
 * others are information: `missing_w2` an employer with paychecks in the year but no W-2 (its pay
 * counts from the stubs), `w2_without_medicare_wages` an employer whose W-2s' box 5 adds up to 0
 * while its stubs have gross pay (its pay reads 0: a box 5 not entered, or a second W-2 missing),
 * `ssa_medicare_earnings` the person's W-2s' box 5 beside their Social
 * Security statement's Medicare earnings for the year (when the statement has the year; SSA
 * records whole dollars, so under a dollar apart agrees), `box_difference` a row of an employer
 * with both stubs and W-2s whose two sides differ (but a row its "all kinds" row speaks for:
 * {@link PAY_YEAR_ALL_KINDS_ROWS}).
 */
export const PAY_YEAR_CHECK_KINDS = ['year_ended', 'missing_w2', 'w2_without_medicare_wages', 'ssa_medicare_earnings', 'box_difference'] as const;
export const payYearCheckKind = z.enum(PAY_YEAR_CHECK_KINDS);
export type PayYearCheckKind = z.infer<typeof payYearCheckKind>;

/** The tax years a pay year may be (a W-2's): the path refuses any other, 400. */
export const PAY_YEAR_TAX_YEARS = W2_TAX_YEARS;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** GET /api/pay-years: every person's, or one person's. */
export const payYearListQuery = z.object({ person: queryUuid() });
export type PayYearListQuery = z.infer<typeof payYearListQuery>;

/** /api/pay-years/:personUuid/:year's year: four digits, 1970 to 2100. */
export const payYearPathYear = z
  .string()
  .regex(/^\d{4}$/, 'A pay year is a four-digit year, such as 2025.')
  .transform(Number)
  .pipe(
    z
      .number()
      .int()
      .min(PAY_YEAR_TAX_YEARS.min, `A pay year is from ${PAY_YEAR_TAX_YEARS.min} to ${PAY_YEAR_TAX_YEARS.max}.`)
      .max(PAY_YEAR_TAX_YEARS.max, `A pay year is from ${PAY_YEAR_TAX_YEARS.min} to ${PAY_YEAR_TAX_YEARS.max}.`),
  );

// ---------------------------------------------------------------------------
// The statement a close saves (money in whole cents)
// ---------------------------------------------------------------------------

const cents = z.number().int();
/** A uuid as the statement copied it: any text, so one Postgres took can't make a close fail. */
const storedUuid = z.string().min(1);
const storedEmployer = z.object({ uuid: storedUuid, name: z.string() });

/** One row of an employer's comparison, in cents: the W-2's (null without a W-2), the stubs', W-2 minus stubs, and box 3's cap when it applied. */
export const payYearRowStatementSchema = z.object({
  key: payYearRowKey,
  w2_cents: cents.nullable(),
  stub_cents: cents,
  difference_cents: cents.nullable(),
  /** Box 3: the year's Social Security wage base, when the stubs' figure was cut to it; null otherwise. */
  capped_at_cents: cents.nullable(),
});
export type PayYearRowStatement = z.infer<typeof payYearRowStatementSchema>;

export const payYearEmployerStatementSchema = z.object({
  employer: storedEmployer,
  /** Its W-2s' box 5 summed, or (with no W-2) its stubs' gross pay. */
  pay_cents: cents,
  pay_source: payYearEmployerPaySource,
  /** Its stubs' gross pay in the year; null with no stubs. */
  stub_gross_cents: cents.nullable(),
  paycheck_count: z.number().int().nonnegative(),
  w2_count: z.number().int().nonnegative(),
  rows: z.array(payYearRowStatementSchema),
});
export type PayYearEmployerStatement = z.infer<typeof payYearEmployerStatementSchema>;

export const payYearCheckStatementSchema = z.object({
  kind: payYearCheckKind,
  ok: z.boolean(),
  /** Whether a close waits for it: only `year_ended`. */
  blocks_close: z.boolean(),
  /** The employer it is about (missing_w2, w2_without_medicare_wages, box_difference); null for the year's own. */
  employer: storedEmployer.nullable(),
  /** The row it is about (box_difference); null otherwise. */
  row_key: payYearRowKey.nullable(),
  /** A sentence for people, without names or amounts (the page puts the employer's name before it). */
  message: z.string(),
  /** The W-2 side (box_difference: the row's; ssa_medicare_earnings and w2_without_medicare_wages: the W-2s' box 5). */
  w2_cents: cents.nullable(),
  /**
   * What it is compared with (box_difference: the stubs'; ssa_medicare_earnings: the statement's
   * Medicare earnings; w2_without_medicare_wages: the stubs' gross pay).
   */
  compared_cents: cents.nullable(),
  difference_cents: cents.nullable(),
});
export type PayYearCheckStatement = z.infer<typeof payYearCheckStatementSchema>;

/**
 * A pay year's summary as a close saves it (`pay_years.statement`), money in whole cents.
 * `version` is the shape's: a new shape is a new version, and the readers keep reading the old.
 */
export const payYearStatementSchema = z.object({
  version: z.literal(1),
  pay_cents: cents,
  /** null with no employer in the year. */
  pay_source: payYearPaySource.nullable(),
  /** The year's stubs' gross pay; null with no stubs. */
  stub_gross_cents: cents.nullable(),
  paycheck_count: z.number().int().nonnegative(),
  w2_count: z.number().int().nonnegative(),
  employers: z.array(payYearEmployerStatementSchema),
  checks: z.array(payYearCheckStatementSchema),
});
export type PayYearStatement = z.infer<typeof payYearStatementSchema>;

// ---------------------------------------------------------------------------
// Answers (money as the app answers it: a number with at most two decimals)
// ---------------------------------------------------------------------------

const personRef = z.object({ uuid: z.uuid(), name: z.string() });
/** An employer as a pay year names it (`name` is untrusted: the employer's own). */
const employerRef = z.object({ uuid: z.string(), name: z.string() });

export const payYearRowSchema = z.object({
  key: payYearRowKey,
  label: z.string(),
  /** The W-2s' figure; null when the employer has no W-2 for the year. */
  w2_amount: nullableResponseAmount,
  /** What the stubs on file make of it (0 with no stubs). */
  stub_amount: responseAmount,
  /** W-2 minus stubs: positive, the W-2 reports more than the stubs on file; null without a W-2. */
  difference: nullableResponseAmount,
  /** Box 3: the Social Security wage base the stubs' figure was cut to; null when it wasn't. */
  capped_at: nullableResponseAmount,
  /** A line about the row (box 3's cap); null with nothing to say. */
  note: z.string().nullable(),
});
export type PayYearRow = z.infer<typeof payYearRowSchema>;

export const payYearEmployerSchema = z.object({
  employer: employerRef,
  /** "Wages (W-2 box 5)": its W-2s' box 5, or (with no W-2) its stubs' gross pay. */
  pay: responseAmount,
  pay_source: payYearEmployerPaySource,
  /** Its stubs' gross pay in the year; null with no stubs. */
  stub_gross_pay: nullableResponseAmount,
  paycheck_count: responseCount,
  w2_count: responseCount,
  rows: z.array(payYearRowSchema),
});
export type PayYearEmployer = z.infer<typeof payYearEmployerSchema>;

export const payYearCheckSchema = z.object({
  kind: payYearCheckKind,
  ok: z.boolean(),
  blocks_close: z.boolean(),
  employer: employerRef.nullable(),
  row_key: payYearRowKey.nullable(),
  message: z.string(),
  w2_amount: nullableResponseAmount,
  compared_amount: nullableResponseAmount,
  difference: nullableResponseAmount,
});
export type PayYearCheck = z.infer<typeof payYearCheckSchema>;

/** A pay year in the list (GET /api/pay-years); a closed one's figures are its saved summary's (but see `statement_unreadable`). */
export const payYearListItemSchema = z.object({
  person: personRef,
  tax_year: z.number().int(),
  status: payYearStatus,
  closed_at: nullableInstant,
  /**
   * A closed year whose saved summary couldn't be read: its figures are today's, not the ones
   * saved at the close (a ledger admin can reopen it and close it again to save them anew). False
   * otherwise.
   */
  statement_unreadable: z.boolean(),
  /** Whether 31 December of the year is before the household's today. */
  year_ended: z.boolean(),
  /** "Wages (W-2 box 5)": each employer's W-2s' box 5, or its stubs' gross pay, added up. */
  pay: responseAmount,
  /** null with no employer in the year (a year closed with nothing in it). */
  pay_source: payYearPaySource.nullable(),
  /** The year's stubs' gross pay; null with no stubs. */
  stub_gross_pay: nullableResponseAmount,
  w2_count: responseCount,
  paycheck_count: responseCount,
  employer_count: responseCount,
  /** The information checks that found something (a missing W-2, a box that differs, the SSA statement). */
  issue_count: responseCount,
});
export type PayYearListItem = z.infer<typeof payYearListItemSchema>;

/** GET /api/pay-years: one row per person and year (1970 to 2100) with paychecks, W-2s or a close, newest year first, then by person. */
export const payYearListResponseSchema = z.object({ pay_years: z.array(payYearListItemSchema) });
export type PayYearListResponse = z.infer<typeof payYearListResponseSchema>;

const rowFigures = z.object({ w2_amount: nullableResponseAmount, stub_amount: responseAmount, difference: nullableResponseAmount });

/** A row whose figures today differ from the saved summary's: `saved` null for a row new since, `now` null for one gone. */
export const payYearRowChangeSchema = z.object({
  employer: employerRef,
  key: payYearRowKey,
  label: z.string(),
  saved: rowFigures.nullable(),
  now: rowFigures.nullable(),
});
export type PayYearRowChange = z.infer<typeof payYearRowChangeSchema>;

/**
 * GET /api/pay-years/:personUuid/:year, and what closing or reopening it answers: the year's
 * pay, each employer's comparison and the checks. A closed year answers the summary saved at the
 * close (its employers and checks as they stood then), and `since_close`: the rows today's
 * comparison differs in, and today's checks (every one, to set beside the saved `checks`); null
 * while open. A closed year whose saved summary can't be read answers today's figures, with
 * `statement_unreadable` true and `since_close` null.
 */
export const payYearSummarySchema = payYearListItemSchema.extend({
  closed_by_name: z.string().nullable(),
  /** Open and ended: a close would be taken. */
  can_close: z.boolean(),
  employers: z.array(payYearEmployerSchema),
  checks: z.array(payYearCheckSchema),
  since_close: z.object({ rows: z.array(payYearRowChangeSchema), checks: z.array(payYearCheckSchema) }).nullable(),
});
export type PayYearSummary = z.infer<typeof payYearSummarySchema>;

/**
 * Refusal codes the pay year routes answer, and the paycheck and W-2 writes for a closed year
 * (PAY_YEAR_CLOSED, details: person_uuid and tax_year). NOT_FOUND is an unknown person;
 * VALIDATION_ERROR a year outside 1970 to 2100; RECORD_BUSY a lock not had in time (try again).
 * PERSON_HAS_CLOSED_PAY_YEARS refuses a household person's delete.
 */
export const PAY_YEAR_ERROR_CODES = [
  'PAY_YEAR_CLOSED',
  'PAY_YEAR_NOT_ENDED',
  'PERSON_HAS_CLOSED_PAY_YEARS',
  'NOT_FOUND',
  'VALIDATION_ERROR',
  'RECORD_BUSY',
] as const;
export type PayYearErrorCode = (typeof PAY_YEAR_ERROR_CODES)[number];
