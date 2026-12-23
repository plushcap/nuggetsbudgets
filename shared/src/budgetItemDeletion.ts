import { z } from 'zod';
import { uniqueUuids } from './primitives.js';
import { dayText, instant, nullableInstant, responseAmount } from './responses.js';

/**
 * Deleting budget items that have history: the report of what a delete would do, the fixes
 * that clear what keeps it from running, and the delete itself (a ledger admin's).
 *
 *   GET  /api/budgets/item-deletion/report?items=<uuid>,<uuid>    the report (any member)
 *   POST /api/budgets/item-deletion                              the delete (ledger admins)
 *   POST /api/budgets/items/:uuid/deletion-fixes/<fix>           one fix for one item (any member)
 *
 * A delete takes one or several items. It runs only while nothing blocks it: no transaction
 * is filed under them, none of their history is in a closed month, no envelope among them has
 * money left, no attachment is on them, none pays a loan, and no budget move links them to an item outside the
 * delete. Everything else of theirs goes with them (`warnings`). Money is in amounts (numbers
 * with at most two decimals), as the other budget answers.
 */

/** The most budget items one report or delete takes. */
export const MAX_BUDGET_ITEMS_PER_DELETE = 50;
/** The most attachments or budget moves one fix takes. */
export const MAX_ROWS_PER_DELETION_FIX = 500;

/** The code of the 409 a delete answers while something blocks it, with the fresh report (`report`). */
export const BUDGET_ITEM_DELETE_BLOCKED = 'BUDGET_ITEM_DELETE_BLOCKED';
/**
 * The code of the 409 a delete answers when, under its own check, a closed month's figures
 * would have changed (`budget_period_uuid`, `budget_period_name`): something else went wrong,
 * and nothing was deleted.
 */
export const BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH = 'BUDGET_ITEM_DELETE_CHANGED_CLOSED_MONTH';
/** The code of the 400 a move of a budget move's side answers when the target is the item on its other side. */
export const BUDGET_MOVE_TO_OTHER_SIDE = 'BUDGET_MOVE_TO_OTHER_SIDE';
/** The code of the 404 a fix answers when a budget move it names isn't one of the item's. */
export const BUDGET_MOVE_NOT_FOUND = 'BUDGET_MOVE_NOT_FOUND';
/** The code of the 404 an attachment fix answers when an attachment it names isn't on the item. */
export const ATTACHMENT_NOT_ON_ITEM = 'ATTACHMENT_NOT_ON_ITEM';
/** The code of the 400 a balance move answers for an item that doesn't roll over. */
export const NOT_AN_ENVELOPE = 'NOT_AN_ENVELOPE';
/** The code of the 400 a fix answers when the target is the item itself. */
export const SAME_BUDGET_ITEM = 'SAME_BUDGET_ITEM';

const itemsMessage = `items must be 1 to ${MAX_BUDGET_ITEMS_PER_DELETE} budget item uuids`;

/**
 * GET /api/budgets/item-deletion/report: `items`, a comma-separated list of the budget items'
 * uuids (1 to {@link MAX_BUDGET_ITEMS_PER_DELETE}; one sent twice counts once).
 */
export const budgetItemDeletionReportQuery = z.object({
  items: z
    .string({ error: itemsMessage })
    .max(MAX_BUDGET_ITEMS_PER_DELETE * 40, { error: itemsMessage, abort: true })
    .transform((text) => text.split(',').map((part) => part.trim()).filter((part) => part.length > 0))
    .pipe(z.array(z.uuid({ error: itemsMessage })).min(1, itemsMessage).max(MAX_BUDGET_ITEMS_PER_DELETE, itemsMessage))
    .transform(uniqueUuids),
});
export type BudgetItemDeletionReportQuery = z.infer<typeof budgetItemDeletionReportQuery>;

/** POST /api/budgets/item-deletion body: the items to delete together (one sent twice counts once). */
export const budgetItemDeletionSchema = z.object({
  items: z
    .array(z.uuid({ error: itemsMessage }), { error: itemsMessage })
    .min(1, itemsMessage)
    .max(MAX_BUDGET_ITEMS_PER_DELETE, itemsMessage)
    .transform(uniqueUuids),
});
export type BudgetItemDeletionInput = z.input<typeof budgetItemDeletionSchema>;

const rowUuids = (what: string) => {
  const message = `${what} must be 1 to ${MAX_ROWS_PER_DELETION_FIX} uuids`;
  return z
    .array(z.uuid({ error: message }), { error: message })
    .min(1, message)
    .max(MAX_ROWS_PER_DELETION_FIX, message)
    .transform(uniqueUuids);
};

/**
 * POST /api/budgets/items/:uuid/deletion-fixes/reassign-transactions: move the item's
 * transactions to `into_uuid`, a budget item of the same kind (409 BUDGET_ITEM_KIND_MISMATCH
 * otherwise), each in the period it is in. The ones a closed month keeps stay.
 */
export const deletionReassignTransactionsSchema = z.object({
  into_uuid: z.uuid('Choose the budget item to move the transactions to.'),
});
export type DeletionReassignTransactionsInput = z.input<typeof deletionReassignTransactionsSchema>;

/**
 * POST /api/budgets/items/:uuid/deletion-fixes/move-balance: move the envelope's money left to
 * `into_uuid`, an envelope of the same kind, in the current open period. `preview`: answer
 * what it would do, and change nothing.
 */
export const deletionMoveBalanceSchema = z.object({
  into_uuid: z.uuid('Choose the envelope to move the money to.'),
  preview: z.boolean({ error: 'preview must be true or false' }).default(false),
});
export type DeletionMoveBalanceInput = z.input<typeof deletionMoveBalanceSchema>;

/** POST /api/budgets/items/:uuid/deletion-fixes/move-attachments: the attachments named, to `into_uuid` (any budget item). */
export const deletionMoveAttachmentsSchema = z.object({
  into_uuid: z.uuid('Choose the budget item to move the attachments to.'),
  attachment_uuids: rowUuids('attachment_uuids'),
});
export type DeletionMoveAttachmentsInput = z.input<typeof deletionMoveAttachmentsSchema>;

/**
 * POST /api/budgets/items/:uuid/deletion-fixes/delete-attachments: the attachments named, the
 * ones the page listed and the person confirmed. One also on a transaction, a merchant, a
 * holding event, a paycheck or a goal is only taken off the item and stays there.
 */
export const deletionDeleteAttachmentsSchema = z.object({
  attachment_uuids: rowUuids('attachment_uuids'),
});
export type DeletionDeleteAttachmentsInput = z.input<typeof deletionDeleteAttachmentsSchema>;

/**
 * POST /api/budgets/items/:uuid/deletion-fixes/move-transfers: the item's side of each budget
 * move named (`event_uuids`, the report's `moves[].event_uuid`) to `into_uuid`, an item of the
 * same kind, in the same period; never to the item on the move's other side (400
 * BUDGET_MOVE_TO_OTHER_SIDE). `preview`: answer what it would do, and change nothing.
 */
export const deletionMoveTransfersSchema = z.object({
  into_uuid: z.uuid('Choose the budget item to move the budget moves to.'),
  event_uuids: rowUuids('event_uuids'),
  preview: z.boolean({ error: 'preview must be true or false' }).default(false),
});
export type DeletionMoveTransfersInput = z.input<typeof deletionMoveTransfersSchema>;

// ---- The answers ------------------------------------------------------------------------------

/** A budget period, as the deletion answers name one: with its month, for a link to it. */
const periodRef = z.object({
  uuid: z.uuid(),
  name: z.string(),
  year: z.number().int(),
  month_number: z.number().int(),
});
const closedPeriodRef = periodRef.extend({ closed: z.boolean() });
const itemRef = z.object({ uuid: z.uuid(), name: z.string() });
const count = z.number().int();
const beforeAfter = z.object({ before: responseAmount, after: responseAmount });

/** The item's transactions in one month (the period they are filed under, null for none), oldest first. */
const transactionMonthSchema = z.object({
  period: closedPeriodRef.nullable(),
  count,
  /** Their amounts added, pre-signed. */
  amount: responseAmount,
  /** How many of them a closed month keeps as they are: their own, a split's, their parent's or a transfer's other side's. */
  locked: count,
});

/**
 * Blocker 1: the transactions filed under the item, split children and the sides of transfers
 * and savings moves included. `movable` of them can be moved to another item of the same kind,
 * or unfiled, now; the `locked` ones wait for their closed months to be reopened (blocker 2).
 */
const transactionsBlockerSchema = z.object({
  count,
  movable: count,
  locked: count,
  months: z.array(transactionMonthSchema),
});

/** Blocker 2: a closed month holding the item's history: its budget events there, and its transactions filed there. */
const closedMonthSchema = z.object({
  period: periodRef,
  events: count,
  transactions: count,
});

/**
 * Blocker 3: an envelope's money left, its balance in `period`, the current open period (an
 * open period after every closed one, today's if there is one), where the fix moves it. Null
 * `period`: there is no open period to move it in (the fix answers 409 NO_OPEN_BUDGET_PERIOD).
 */
const envelopeBlockerSchema = z.object({
  balance: responseAmount,
  period: periodRef.nullable(),
});

/** Blocker 4: an attachment on the item. `download_url` streams it; `also_linked`: it is on something else too, and stays there if deleted here. */
const attachmentSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  original_filename: z.string(),
  file_size: z.number().int().nullable(),
  mime_type: z.string().nullable(),
  date_uploaded: nullableInstant,
  download_url: z.string(),
  also_linked: z.boolean(),
});

/**
 * Blocker 5: a budget move between this item and one outside the delete (`other_item`): this
 * item's side of it (`event_uuid`), in `period`, `direction` in (money came to this item) or
 * out. The other item keeps its side; this side moves to another item of the same kind in the
 * same period (not while the period is closed), or `other_item` is deleted too.
 */
const moveSchema = z.object({
  event_uuid: z.uuid(),
  period: closedPeriodRef,
  amount: responseAmount,
  direction: z.enum(['in', 'out']),
  other_item: itemRef,
  description: z.string().nullable(),
  created_at: instant,
});

/** What goes with the item when it is deleted, each with its count. */
const itemWarningsSchema = z.object({
  /** Its lines on the Budget page, in every month; the closed months' (empty by then) included. */
  lines: z.object({ count, in_closed_months: count }),
  /**
   * Its planned amounts and starting-balance events in open months, which go with it: budget
   * events of those two kinds, no budget move's side (the report's `moves_between_deleted`
   * counts the moves; a move recorded before moves carried their transfer's uuid is a pair of
   * planned amounts pointing at each other, counted there too) and nothing in a closed month (a
   * blocker until reopened). A lone side of a move whose other side an earlier change removed
   * goes too, counted in neither.
   */
  plans_in_open_months: count,
  /** Its matching rules: deleted; a future import they would have matched goes to Tasks for review. */
  matching_rules: count,
  /**
   * Transactions whose record of the rule that matched them names one of its rules (wherever
   * they are filed now): the link is cleared with the rule (the database's ON DELETE SET NULL);
   * no figure moves.
   */
  rule_links: count,
  /** Its bill reminders: the due dates kept, and the ones coming (from today, the next twelve months). */
  bills: z.object({ occurrences: count, upcoming_due_dates: z.array(dayText) }),
  /** Its rows on the retirement plans' Spending tab, and the plans. */
  retirement_spending: z.object({ rows: count, plans: z.array(itemRef) }),
  /**
   * The tag rules that name it: deleting it turns them off (a rule is never loosened), and the
   * tags they gave come off; edit one to name another budget item first to keep it on.
   */
  tag_rules: z.array(itemRef),
  /** Tags on it, and notes on it or on its lines. */
  tags: count,
  notes: count,
  /** Its over-budget alert history. */
  alerts: count,
  /** The merchant suggestions it has been picked for (usage history). */
  merchant_suggestions: count,
  /** The notifications about it: deleted (they name it). */
  notifications: count,
  /** Rows of the goals migration's archive that name it: deleted; a goal's budget move with it keeps its row, its record of the item's line cleared. */
  archive_rows: count,
  /** Notes elsewhere that name it: their recorded change (`applied_ref`) cleared, and what names it taken out of their `meta`. */
  applied_refs: count,
});

/** One item of the report. `safe`: nothing blocks it. */
const deletionItemSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  archived: z.boolean(),
  /** Its kind: a fix moves its transactions, balance or budget moves only to an item of the same one. */
  kind: z.object({ expense_type: z.string().nullable(), type: z.string().nullable(), rollover: z.boolean() }),
  safe: z.boolean(),
  blockers: z.object({
    transactions: transactionsBlockerSchema.nullable(),
    /** Oldest first. */
    closed_months: z.array(closedMonthSchema),
    envelope: envelopeBlockerSchema.nullable(),
    attachments: z.array(attachmentSchema),
    moves: z.array(moveSchema),
    /** Blocker 6: the loan it pays. The loan takes another bill, or none, first. */
    loan: itemRef.nullable(),
  }),
  warnings: itemWarningsSchema,
});

/**
 * An open month the items have budget events in: their planned amounts and starting balance
 * there, and the month's planned expenses, planned income and "Left" (the Budget page's
 * actual remaining) with their lines and without them: what the delete changes in that month.
 */
const plannedMonthSchema = z.object({
  period: periodRef,
  items: z.array(z.object({ uuid: z.uuid(), planned: responseAmount, starting_balance: responseAmount })),
  planned_expenses: beforeAfter,
  planned_income: beforeAfter,
  left: beforeAfter,
});

/**
 * GET /api/budgets/item-deletion/report: what deleting the items would do. `can_delete`:
 * nothing blocks any of them, so a delete may run now; `may_delete`: the caller may run it (a
 * ledger admin). `reopen`: the closed months to reopen, newest first (the order Close-out
 * reopens them in), down to the earliest that holds their history (`holds_history`).
 */
export const budgetItemDeletionReportResponseSchema = z.object({
  items: z.array(deletionItemSchema),
  can_delete: z.boolean(),
  may_delete: z.boolean(),
  reopen: z.array(periodRef.extend({ holds_history: z.boolean() })),
  planned_months: z.array(plannedMonthSchema),
  /** How many budget moves are between two items of this delete: each goes, both its sides. Each move counts once. */
  moves_between_deleted: z.number().int(),
});
export type BudgetItemDeletionReport = z.infer<typeof budgetItemDeletionReportResponseSchema>;
export type BudgetItemDeletionReportItem = z.infer<typeof deletionItemSchema>;

/** POST /api/budgets/item-deletion: the items deleted, and how many of each thing went with them. */
export const budgetItemDeletedResponseSchema = z.object({
  deleted: z.array(itemRef),
  counts: z.object({
    events: count,
    lines: count,
    lines_in_closed_months: count,
    matching_rules: count,
    bill_occurrences: count,
    alerts: count,
    merchant_suggestions: count,
    retirement_spending: count,
    notifications: count,
    archive_rows: count,
    applied_refs: count,
    tags: count,
    notes: count,
  }),
});
export type BudgetItemDeleted = z.infer<typeof budgetItemDeletedResponseSchema>;

/** The reassign-transactions and unfile-transactions fixes: how many moved, and how many a closed month kept. */
export const deletionTransactionsFixResponseSchema = z.object({
  moved: count,
  left_in_closed_months: count,
});
export type DeletionTransactionsFixAnswer = z.infer<typeof deletionTransactionsFixResponseSchema>;

/** An envelope's planned amount and balance in the fix's period, before and after the move. */
const envelopeFiguresSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  planned: beforeAfter,
  balance: beforeAfter,
});

/** The move-balance fix (or its preview): the amount moved in `period`, and both envelopes before and after. */
export const deletionMoveBalanceResponseSchema = z.object({
  preview: z.boolean(),
  period: periodRef,
  amount: responseAmount,
  from: envelopeFiguresSchema,
  to: envelopeFiguresSchema,
});
export type DeletionMoveBalanceAnswer = z.infer<typeof deletionMoveBalanceResponseSchema>;

/** The move-attachments fix: how many moved. */
export const deletionMoveAttachmentsResponseSchema = z.object({ moved: count });

/** The delete-attachments fix: how many were deleted, and how many only taken off the item (they are on something else too). */
export const deletionDeleteAttachmentsResponseSchema = z.object({ deleted: count, detached: count });

/**
 * The move-transfers fix (or its preview): how many sides moved, and per month the receiving
 * item's planned amount and "Left" (its remaining on the Budget page) before and after.
 */
export const deletionMoveTransfersResponseSchema = z.object({
  preview: z.boolean(),
  moved: count,
  months: z.array(z.object({
    period: periodRef,
    into: z.object({ uuid: z.uuid(), name: z.string(), planned: beforeAfter, left: beforeAfter }),
  })),
});
export type DeletionMoveTransfersAnswer = z.infer<typeof deletionMoveTransfersResponseSchema>;
