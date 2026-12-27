import { z } from 'zod';
import { ACTIVITY_GROUPS, ACTIVITY_KINDS, ACTIVITY_KIND_INFO, ACTIVITY_SOURCES, CHOOSABLE_ACTIVITY_KINDS } from './investmentActivity.js';
import { calendarDay, centsInput, decimalInput, optionalText } from './primitives.js';
import { dayText, nullableResponseAmount, nullableResponseDecimal, responseAmount, responseDecimal } from './responses.js';

/**
 * A transaction's activity type and its details, the household's own types
 * (/api/activity-types), the activity report and the import of an account's history.
 */

export const activityKind = z.enum(ACTIVITY_KINDS);
export const activitySource = z.enum(ACTIVITY_SOURCES);
export const activityGroup = z.enum(ACTIVITY_GROUPS);
/** A kind a person can give a transaction, or put a type of their own under. */
export const choosableKind = activityKind.refine((kind) => CHOOSABLE_ACTIVITY_KINDS.includes(kind), { message: `${ACTIVITY_KIND_INFO.realized_gain.label} is worked out from the shares sold, so it can’t be chosen.` });

/** Text without the NUL character, which Postgres doesn't keep. */
const storable = <T extends z.ZodType<string | null>>(text: T) => text.refine((value) => !value?.includes('\0'), { message: 'The text has a character that can’t be saved.' });

/** Who says so: a person of this row, a person of every row with its wording, or Nuggets. */
export const ACTIVITY_SET_BY = ['person', 'wording', 'found'] as const;

/** What a row's activity is made of: most have none or one; a bank row that adds several contributions has one each. */
export const activityDetailSchema = z.object({
  uuid: z.uuid(),
  source: activitySource.nullable(),
  investment: z.string().nullable(),
  shares: nullableResponseDecimal,
  /** What the reports count; null for the transaction's own amount. */
  amount: nullableResponseAmount,
});
export type ActivityDetail = z.infer<typeof activityDetailSchema>;

export const transactionActivitySchema = z.object({
  /** Null when nothing says what it is. */
  kind: activityKind.nullable(),
  /** The household's own type under `kind`, when it has one. */
  type_uuid: z.uuid().nullable(),
  name: z.string().nullable(),
  group: activityGroup.nullable(),
  set_by: z.enum(ACTIVITY_SET_BY).nullable(),
  /** What the reports count: the details' amounts, else the transaction's. */
  amount: responseAmount,
  /** Whether that goes the other way than the kind does, as a wrong sign from a bank. */
  sign_unusual: z.boolean(),
  /** Whether it is in a retirement account, whose rows have a source. */
  takes_source: z.boolean(),
  details: z.array(activityDetailSchema),
});
export type TransactionActivity = z.infer<typeof transactionActivitySchema>;

/** The activity field of the transaction answers: null outside an investment account, and on a split. */
export const transactionActivityResponseSchema = z.object({ activity: transactionActivitySchema.nullable() });
export type TransactionActivityResponse = z.infer<typeof transactionActivityResponseSchema>;

/**
 * PUT /api/transactions/:uuid/activity: a person's answer, or `kind` null to go back to what
 * Nuggets finds. `source` and `amount` change only when sent, on a row with at most one detail.
 */
export const transactionActivitySetSchema = z
  .object({
    kind: choosableKind.nullable(),
    type_uuid: z.uuid().nullable().optional(),
    source: activitySource.nullable().optional(),
    /** What the reports count when the bank's amount or sign is wrong; null for the transaction's own. */
    amount: centsInput('amount must be a number with at most 2 decimals.').nullable().optional(),
    /** Also for the account's other rows with this wording and direction, now and later; with kind null, no longer. */
    same_wording: z.boolean().default(false),
  })
  .refine((body) => body.kind !== null || !body.type_uuid, { path: ['type_uuid'], message: 'type_uuid goes with its kind.' });
export type TransactionActivitySetInput = z.input<typeof transactionActivitySetSchema>;
export type TransactionActivitySetBody = z.output<typeof transactionActivitySetSchema>;

// ---------------------------------------------------------------------------
// The household's types
// ---------------------------------------------------------------------------

const typeName = storable(z.string().trim().min(1, 'The name is required.').max(60, 'The name must be 60 characters or fewer.'));

/** GET /api/activity-types, and what its writes answer: every built-in kind, with the types under it. */
export const activityTypesSchema = z.object({
  kinds: z.array(
    z.object({
      kind: activityKind,
      group: activityGroup,
      /** What the household calls it. */
      name: z.string(),
      renamed: z.boolean(),
      types: z.array(z.object({ uuid: z.uuid(), name: z.string(), transactions: z.number().int() })),
    })
  ),
});
export type ActivityTypes = z.infer<typeof activityTypesSchema>;

/** PUT /api/activity-types/kinds: the household's name for a built-in kind; null for its own again. */
export const activityKindRenameSchema = z.object({ kind: activityKind, name: typeName.nullable() });
export type ActivityKindRenameInput = z.infer<typeof activityKindRenameSchema>;
/** POST /api/activity-types: a type of the household's under a kind it counts as, for good. */
export const activityTypeCreateSchema = z.object({ kind: choosableKind, name: typeName });
export type ActivityTypeCreateInput = z.infer<typeof activityTypeCreateSchema>;
/** PUT /api/activity-types/:uuid. */
export const activityTypeUpdateSchema = z.object({ name: typeName });
export type ActivityTypeUpdateInput = z.infer<typeof activityTypeUpdateSchema>;

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

/** GET /api/investments/reports/activity: totals by account, year, type and source. */
export const activityReportSchema = z.object({
  rows: z.array(
    z.object({
      account_uuid: z.uuid(),
      account_name: z.string(),
      year: z.number().int(),
      /** Null for the rows nothing says the type of. */
      kind: activityKind.nullable(),
      type_uuid: z.uuid().nullable(),
      name: z.string().nullable(),
      group: activityGroup.nullable(),
      source: activitySource.nullable(),
      count: z.number().int(),
      /** How many of them are transactions; the others are records that moved no money, or fees recorded by hand. */
      transactions: z.number().int(),
      amount: responseAmount,
      /** How many of them go the other way than their type does. */
      sign_unusual: z.number().int(),
    })
  ),
  /** The shares the imported rows add up to at the range's end, by investment and source. */
  shares: z.array(z.object({ account_uuid: z.uuid(), account_name: z.string(), investment: z.string(), source: activitySource.nullable(), shares: responseDecimal })),
});
export type ActivityReport = z.infer<typeof activityReportSchema>;
export type ActivityReportRow = ActivityReport['rows'][number];

// ---------------------------------------------------------------------------
// The import
// ---------------------------------------------------------------------------

export const ACTIVITY_IMPORT_MAX_ROWS = 3000;

export const activityImportRowSchema = z.object({
  date: calendarDay,
  kind: activityKind,
  source: activitySource.nullable().default(null),
  investment: storable(optionalText(200, 'investment must be 200 characters or fewer.').nullable()).default(null),
  shares: decimalInput(6, 'shares must be a number').nullable().default(null),
  /** Signed: money into the account above 0. */
  amount: centsInput('amount must be a number with at most 2 decimals.'),
  description: storable(optionalText(200, 'description must be 200 characters or fewer.').nullable()).default(null),
});
export type ActivityImportRow = z.output<typeof activityImportRowSchema>;

/**
 * POST /api/investments/activity/import: an account's history from its provider's file. A row the
 * bank already brought in gives that transaction its details; another is added; one that moves no
 * money is only recorded. Sending the same rows again adds nothing, but for a row
 * added before that the bank has posted since: its transaction takes the added one's place, unless a
 * person has changed or used that one (`counted_twice`). Rows
 * alike are told apart by their number in one request, so a day's rows go in one.
 */
export const activityImportSchema = z.object({
  account_uuid: z.uuid(),
  rows: z.array(activityImportRowSchema).min(1, 'There are no rows to import.').max(ACTIVITY_IMPORT_MAX_ROWS, `Import at most ${ACTIVITY_IMPORT_MAX_ROWS} rows at a time.`),
  /** Whether each added row gets an opposite balance adjustment that day, for an account that follows the bank's balance. */
  keep_balance: z.boolean().default(true),
  dry_run: z.boolean().default(false),
});
export type ActivityImportInput = z.input<typeof activityImportSchema>;
export type ActivityImportBody = z.output<typeof activityImportSchema>;

/** matched: the bank's row gets the details; added: a new transaction; recorded: no money moved; skipped: imported before. */
export const ACTIVITY_IMPORT_RESULTS = ['matched', 'added', 'recorded', 'skipped'] as const;
const importTransaction = z.object({ uuid: z.uuid(), date: dayText, amount: responseAmount, description: z.string() });
export const activityImportResultSchema = z.object({
  dry_run: z.boolean(),
  /** One for each row sent, in order. */
  rows: z.array(
    z.object({
      result: z.enum(ACTIVITY_IMPORT_RESULTS),
      /** The bank's transaction it matched. */
      transaction: importTransaction.nullable(),
    })
  ),
  counts: z.object({ matched: z.number().int(), added: z.number().int(), recorded: z.number().int(), skipped: z.number().int() }),
  /** What the added rows come to, and what the opposite adjustments do. */
  added_amount: responseAmount,
  adjusted_amount: responseAmount,
  /** The account's transactions of the file's days that look like contributions but fit no row: a person looks at them. */
  unmatched: z.array(importTransaction),
  /** The transactions an earlier import added that a person has changed or used since, and that the bank has posted too: a person moves what they added to the bank's and deletes these. */
  counted_twice: z.array(importTransaction),
});
export type ActivityImportResult = z.infer<typeof activityImportResultSchema>;
