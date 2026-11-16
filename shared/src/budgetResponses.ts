import { z } from 'zod';
import {
  dayText,
  instant,
  nullableDayText,
  nullableInstant,
  nullableResponseAmount,
  nullableResponseDecimal,
  responseAmount,
  storedValue,
} from './responses.js';
import { accountGroup, accountType } from './primitives.js';
import {
  BUDGET_EVENT_TRANSACTION_TYPES,
  BUDGET_EVENT_TYPES,
  BUDGET_EXPENSE_TYPES,
  BUDGET_PRIORITIES,
  TRANSACTION_TYPES,
  budgetItemStatus,
} from './vocabulary.js';
import { budgetItemMatchingRuleMethod } from './budgets.js';

/**
 * The budget, budget-period and goal answers. Each names every field
 * its route answers, so a parse checks each and one the schema doesn't name fails the
 * route tests (`answerProblem`); NUMERIC columns are read as numbers. The request schemas
 * are in budgets.ts and goals.ts.
 */

/** A count pg sends as text (COUNT(*) is a bigint), read as a number. */
const countText = z
  .union([z.number().int(), z.string().regex(/^\d+$/)])
  .transform(Number);

/** budget_items.expense_type and .priority: today's values, or one an item kept from before them. */
const expenseType = storedValue(BUDGET_EXPENSE_TYPES).nullable();
const priority = storedValue(BUDGET_PRIORITIES).nullable();

/**
 * A budget item (the template) as `GET /api/budgets/items` lists it (with its category's
 * name) and the create and update answers carry it.
 */
export const budgetItemResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  tenant_id: z.number().int(),
  name: z.string(),
  description: z.string().nullable(),
  expense_type: expenseType,
  priority,
  /** Free text: the MCP tools take any label here. */
  type: z.string().nullable(),
  subtype: z.string().nullable(),
  status: budgetItemStatus.nullable(),
  rollover: z.boolean(),
  isbill: z.boolean(),
  recurring_payment: z.boolean(),
  recurring_amount_varies: z.boolean(),
  default_budget_amount: nullableResponseAmount,
  rollover_starting_balance: nullableResponseAmount,
  rollover_starting_balance_date: nullableDayText,
  rollover_target_amount: nullableResponseAmount,
  rollover_target_date: nullableDayText,
  recurring_payment_frequency: z.number().int().nullable(),
  recurring_payment_amount: nullableResponseAmount,
  recurring_last_payment_date: nullableDayText,
  recurring_next_payment_date: nullableDayText,
  goal_target_amount: nullableResponseAmount,
  goal_target_date: nullableDayText,
  notes: z.string().nullable(),
  instructions: z.string().nullable(),
  color: z.string().nullable(),
  icon: z.string().nullable(),
  image_path: z.string().nullable(),
  merchant_id: z.number().int().nullable(),
  category_id: z.number().int().nullable(),
  transaction_auto_tag_id: z.number().int().nullable(),
  created_at: instant,
  updated_at: nullableInstant,
  /** The list only. */
  category_name: z.string().nullable().optional(),
  /**
   * Whether its history fixes its definition: a change of expense_type, type or rollover is
   * refused, 409 BUDGET_ITEM_DEFINITION_LOCKED. The pages disable those controls by it.
   */
  definition_locked: z.boolean().optional(),
  /**
   * On a create or an update that changed an envelope's starting balance while the period it
   * is in (or one after it) is closed: the difference (signed) was filed in the current open
   * period instead, so the closed months keep their figures.
   */
  starting_balance_correction: z
    .object({
      amount: responseAmount,
      closed_period_name: z.string(),
      closed_period_uuid: z.uuid(),
      filed_in_period_name: z.string(),
      filed_in_period_uuid: z.uuid(),
    })
    .optional(),
});
export type BudgetItemResponse = z.infer<typeof budgetItemResponseSchema>;

/** A budget period: `GET /api/budgets/periods` lists them, oldest first. */
export const budgetPeriodResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  tenant_id: z.number().int(),
  name: z.string(),
  month: z.string(),
  year: z.number().int(),
  month_number: z.number().int(),
  start_date: dayText,
  end_date: dayText,
  status: storedValue(['active', 'closed', 'upcoming'] as const).nullable(),
  /** When a member archived it, which hides it from the period pickers; null while it is shown. */
  archived_at: nullableInstant,
  /** When it was closed, which makes its budget and transactions read-only; null while it is open. */
  closed_at: nullableInstant.optional(),
  closed_by: z.number().int().nullable().optional(),
  /** Whether it was closed as it was, without its close-out checks. */
  closed_unchecked: z.boolean().optional(),
  /** When an admin last reopened it; null when it never was. */
  reopened_at: nullableInstant.optional(),
  reopened_by: z.number().int().nullable().optional(),
  created_at: instant,
  updated_at: nullableInstant,
});
export type BudgetPeriodResponse = z.infer<typeof budgetPeriodResponseSchema>;
export const budgetPeriodListResponseSchema = z.array(budgetPeriodResponseSchema);

/**
 * A budget period item, with its item's fields and the event-sourced figures computed from
 * the budget event log (never stored): `GET /api/budgets/periods/:uuid/items` (`data`).
 */
export const budgetPeriodItemResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  tenant_id: z.number().int(),
  budget_period_id: z.number().int(),
  budget_item_id: z.number().int(),
  budget_item_uuid: z.uuid(),
  budget_item_name: z.string(),
  starting: nullableResponseAmount,
  calculated_budget: responseAmount,
  calculated_actual: responseAmount,
  calculated_transfers: responseAmount,
  calculated_remaining: responseAmount,
  expense_type: expenseType,
  priority,
  type: z.string().nullable(),
  subtype: z.string().nullable(),
  status: budgetItemStatus.nullable(),
  rollover: z.boolean(),
  rollover_target_amount: nullableResponseAmount,
  isbill: z.boolean(),
  goal_target_amount: nullableResponseAmount,
  goal_target_date: nullableDayText,
  image_path: z.string().nullable(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  category_name: z.string().nullable(),
  created_at: instant,
  updated_at: nullableInstant,
});
export type BudgetPeriodItemResponse = z.infer<typeof budgetPeriodItemResponseSchema>;
export const budgetPeriodItemsResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(budgetPeriodItemResponseSchema),
});

/** One item of `GET /api/budgets/periods/:uuid/summary` (camelCase computed amounts). */
export const budgetPeriodSummaryResponseSchema = z.object({
  budgetItemId: z.number().int(),
  budgetItemName: z.string(),
  rolloverEnabled: z.boolean(),
  startingAmount: responseAmount,
  budgetAmount: responseAmount,
  actualAmount: responseAmount,
  transfersAmount: responseAmount,
  remainingAmount: responseAmount,
});
export type BudgetPeriodSummaryResponse = z.infer<typeof budgetPeriodSummaryResponseSchema>;
export const budgetPeriodSummaryListResponseSchema = z.object({ summary: z.array(budgetPeriodSummaryResponseSchema) });

/** An account linked to a goal, as one goal (`GET /api/goals/:uuid`) lists them. */
export const goalAccountResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  name: z.string(),
  account_type: storedValue(accountType.options),
  account_group: storedValue(accountGroup.options),
  subtype: z.string().nullable(),
  icon: z.string().nullable(),
  /** null when the balance couldn't be computed (`balance_unavailable`): "Unavailable", never $0. */
  calculated_balance: nullableResponseAmount,
  balance_unavailable: z.boolean(),
  associated_at: instant,
  /** The day the link counts from (goal links have valid_from/valid_to). */
  linked_since: dayText,
});

/** An envelope linked to a goal, as one goal lists them. */
export const goalBudgetItemResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  name: z.string(),
  color: z.string().nullable(),
  icon: z.string().nullable(),
  rollover_starting_balance: nullableResponseAmount,
  associated_at: instant,
  linked_since: dayText,
});

/** A goal's progress at the end of one day, computed when it is read: decimal text. */
export const goalProgressSnapshotResponseSchema = z.object({
  snapshot_date: dayText,
  total_from_accounts: z.string(),
  total_from_budget_items: z.string(),
  total_progress: z.string(),
});

/**
 * When a goal's target is reached at its past pace and at its planned contribution. The months
 * are calendar months, counted as `monthsToSaveIn` counts the months to the target date: one
 * monthly amount in each budget month, this month's first. A date is the first day of the month
 * after them (the target date itself, when one amount this month meets a date in this month), so
 * it is on or before the goal's target date exactly when the months are no more than
 * `monthsToSaveIn(today, target_date)`: the goal is on pace.
 */
export const goalProjectionResponseSchema = z.object({
  currentProgress: responseAmount,
  /** null for a goal with no target (one made through the budget item routes), and then so are the rest. */
  targetAmount: nullableResponseAmount,
  remainingAmount: nullableResponseAmount,
  pastPerformanceMonths: z.number().int().nullable(),
  plannedContributionMonths: z.number().int().nullable(),
  pastPerformanceDate: nullableDayText,
  plannedContributionDate: nullableDayText,
});

/**
 * A goal as the list (`GET /api/goals`: with its progress, link counts and projected date),
 * one goal (`GET /api/goals/:uuid`: with its progress, links, history and projection) and
 * the create and update answers (the row alone) carry it.
 */
export const goalResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  /**
   * null for a goal made through the budget item routes (`POST /api/budgets/items` with
   * Savings/Goal, or an item changed to one), which set no target or date. The
   * goal routes require both. With no target, progress_percentage, remaining_amount and the
   * projection's figures are null too.
   */
  target_amount: nullableResponseAmount,
  target_date: nullableDayText,
  estimated_monthly_contribution: nullableResponseAmount,
  image_path: z.string().nullable(),
  status: budgetItemStatus,
  created_at: instant,
  updated_at: nullableInstant,
  // Computed when a goal is read (the list and one goal; the create and update answers are the bare row).
  current_progress: responseAmount.optional(),
  total_from_accounts: responseAmount.optional(),
  total_from_budget_items: responseAmount.optional(),
  /** Of the target, 0 to 100 (or more), not rounded to cents; null without a target. */
  progress_percentage: nullableResponseDecimal.optional(),
  remaining_amount: nullableResponseAmount.optional(),
  // The list.
  account_count: countText.optional(),
  budget_item_count: countText.optional(),
  projected_completion_date: nullableDayText.optional(),
  // One goal.
  associated_accounts: z.array(goalAccountResponseSchema).optional(),
  associated_budget_items: z.array(goalBudgetItemResponseSchema).optional(),
  progress_history: z.array(goalProgressSnapshotResponseSchema).optional(),
  projection: goalProjectionResponseSchema.optional(),
});
export type GoalResponse = z.infer<typeof goalResponseSchema>;
export const goalListResponseSchema = z.object({ goals: z.array(goalResponseSchema) });
export const goalOneResponseSchema = z.object({ goal: goalResponseSchema });

// ---- The other budget, budget-period, goal and Close-Out answers -------------------------

/** A `{ message }` answer: an item archived, restored or deleted, an account or envelope linked to a goal or unlinked. */
export const messageResponseSchema = z.object({ message: z.string() });

/** A goal that links a budget item, now or before; `deleted` once DELETE /api/goals/:uuid archived it. */
export const linkedGoalResponseSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  deleted: z.boolean(),
});
export type LinkedGoal = z.infer<typeof linkedGoalResponseSchema>;

/** GET /api/budgets/items/:uuid/usage: what archiving, deleting or merging an item touches. */
export const budgetItemUsageResponseSchema = z.object({
  transactions: z.number().int(),
  first_transaction_date: nullableDayText,
  last_transaction_date: nullableDayText,
  rules: z.number().int(),
  budget_periods: z.number().int(),
  /** Receipts and documents attached to it: they keep it from being deleted. */
  attachments: z.number().int(),
  /** An envelope's balance now; 0 for an item that doesn't roll over. Archiving needs 0. */
  balance: responseAmount,
  archived: z.boolean(),
  /** Nothing references it, so it can be deleted outright. */
  can_delete: z.boolean(),
  /**
   * It has history (a transaction, money moved or a starting balance, a planned amount in more
   * than one period or in one that is closed or over, a goal that counts it), so its kind
   * (expense_type, type) and whether it rolls over can't change: 409
   * BUDGET_ITEM_DEFINITION_LOCKED.
   */
  definition_locked: z.boolean(),
  /**
   * An envelope whose starting balance is in a closed period (or has a closed period after it):
   * a change of the starting balance is filed in `filed_in_period_name` instead, the current
   * open period, so the closed months keep their figures; null there when no open period
   * can take it (the change is refused, 409 NO_OPEN_BUDGET_PERIOD). Null when the change goes
   * where the starting balance is, and for an item that doesn't roll over.
   */
  starting_balance_filing: z
    .object({ closed_period_name: z.string(), filed_in_period_name: z.string().nullable() })
    .nullable(),
  /**
   * Which changes of an envelope's starting balance date the server allows (one definition,
   * StartingDateRule; null for an item that doesn't roll over). A new date moves the starting
   * balance to the date's period, so none may be set while its period, or one between its
   * periods, is closed (`can_set` false); else any day from `earliest` to `latest` (null: no
   * limit that way), with no closed period between it and the starting balance. With no starting
   * balance yet, any date. Clearing the date leaves the starting balance where it is, so it is
   * always allowed. `closed_period_name` names the closed period that limits it, null when none
   * does. Any other date is refused, 409 BUDGET_PERIOD_CLOSED.
   */
  starting_balance_date: z
    .object({
      can_set: z.boolean(),
      can_clear: z.boolean(),
      earliest: nullableDayText,
      latest: nullableDayText,
      closed_period_name: z.string().nullable(),
    })
    .nullable(),
  /**
   * The goals that link it, now or before (any range), each once, by name: while there are any,
   * a merge into an item that doesn't roll over is refused, 409 MERGE_UNLINKS_GOALS (for an
   * envelope such a merge is refused anyway, as one into another kind).
   */
  linked_goals: z.array(linkedGoalResponseSchema),
  /**
   * Its kind: the three fields its history is counted by. It merges only into an item whose
   * three are the same ({@link sameBudgetItemKind}); any other merge is refused, 409
   * BUDGET_ITEM_KIND_MISMATCH. The merge dialog offers its targets by this.
   */
  kind: z.object({
    expense_type: z.string().nullable(),
    type: z.string().nullable(),
    rollover: z.boolean(),
  }),
});
export type BudgetItemUsage = z.infer<typeof budgetItemUsageResponseSchema>;

/** The fields that make a budget item's kind: the ones its history fixes (the definition lock's). */
export const BUDGET_ITEM_KIND_FIELDS = ['expense_type', 'type', 'rollover'] as const;
export type BudgetItemKindField = (typeof BUDGET_ITEM_KIND_FIELDS)[number];
/** A budget item's kind, as its row holds it. */
export interface BudgetItemKind {
  expense_type?: string | null | undefined;
  type?: string | null | undefined;
  rollover?: boolean | null | undefined;
}

/**
 * The kind fields two budget items differ in. The stored values are compared as they are, as
 * the figures and the pages read them (`expense_type = 'Income'`, `type === 'Envelope'`):
 * the text exactly, case and spelling included, a missing one equal only to a missing one;
 * `rollover` as on or not on. So two items holding the same older `type` (`Fixed`, say) are
 * one kind, and an older spelling is another kind than today's word for it (`Non-Monthly`
 * and `Envelope`): the Budget page files the two in different sections.
 */
export function budgetItemKindDifferences(a: BudgetItemKind, b: BudgetItemKind): BudgetItemKindField[] {
  return BUDGET_ITEM_KIND_FIELDS.filter((field) =>
    field === 'rollover' ? (a.rollover === true) !== (b.rollover === true) : (a[field] ?? null) !== (b[field] ?? null));
}

/** Whether two budget items are of one kind, so one may be merged into the other. */
export function sameBudgetItemKind(a: BudgetItemKind, b: BudgetItemKind): boolean {
  return budgetItemKindDifferences(a, b).length === 0;
}

/**
 * The words of a MERGE_UNLINKS_GOALS refusal, which the merge dialog shows before the person
 * confirms, from the goals that count the item. A goal counts only envelopes, so
 * the item merges only into one; that is always the way through. A deleted goal (DELETE
 * /api/goals/:uuid archives it and keeps its links) keeps its history too, so it counts as well,
 * and unlinking a goal doesn't help: its past readings keep the link.
 */
export function mergeUnlinksGoalsMessage(itemName: string, intoName: string, goals: readonly LinkedGoal[]): string {
  const one = goals.length === 1;
  const names = goals.map((goal) => (goal.deleted ? `${goal.name} (deleted)` : goal.name)).join(', ');
  const deleted = goals.some((goal) => goal.deleted);
  return (
    `${itemName} counts toward ${one ? 'the goal' : 'the goals'} ${names}, and ${intoName} isn’t an envelope, which a goal can’t count. ` +
    `Merging would take its money out of ${one ? 'that goal’s' : 'those goals’'} history, so merge it into an envelope instead.` +
    (deleted
      ? ` A deleted goal keeps its history, so it counts as well; unlinking a goal doesn’t help either, since its past readings keep the link.`
      : ` Unlinking ${one ? 'the goal' : 'the goals'} doesn’t help: ${one ? 'its' : 'their'} past readings keep the link.`)
  );
}

/** POST /api/budgets/items/:uuid/merge: how many transactions and rules moved. */
export const budgetItemMergeResponseSchema = z.object({
  transactions: z.number().int(),
  rules: z.number().int(),
});

/** A budget item's figures in one period, from the event-sourced calculate_* functions (decimal text). */
export const budgetItemPeriodFiguresResponseSchema = z.object({
  period_uuid: z.uuid(),
  period_name: z.string(),
  month: z.string(),
  month_number: z.number().int(),
  year: z.number().int(),
  start_date: dayText,
  end_date: dayText,
  status: storedValue(['active', 'closed', 'upcoming'] as const).nullable(),
  budget: responseAmount,
  actual: responseAmount,
  transfers: responseAmount,
  remaining: responseAmount,
});
export type BudgetItemPeriodFigures = z.infer<typeof budgetItemPeriodFiguresResponseSchema>;

/** GET /api/budget-items/:uuid/history: the item's figures over its recent periods, and in the current one. */
export const budgetItemHistoryResponseSchema = z.object({
  budget_item_uuid: z.uuid(),
  /** The item's figures in the ledger's last N periods, oldest first (by start_date). */
  periods: z.array(budgetItemPeriodFiguresResponseSchema),
  /** Its figures in the period holding the household's today; null when it has no row there. */
  current: budgetItemPeriodFiguresResponseSchema.nullable(),
});
export type BudgetItemHistory = z.infer<typeof budgetItemHistoryResponseSchema>;
/** The history as the backend sends it (its figures as decimal text). */
export type BudgetItemHistoryAnswer = z.input<typeof budgetItemHistoryResponseSchema>;

/** POST /api/budgets/periods: the new period's row, and how many of its items were created. */
export const budgetPeriodCreatedResponseSchema = budgetPeriodResponseSchema.extend({
  budgetItemsCreated: z.number().int(),
});

/**
 * A period as the order of closing names it: budget periods are closed oldest first and
 * reopened newest first, so a refusal or a status names the period to close or reopen first,
 * with its month for a link to it.
 */
export const budgetPeriodInOrderSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  year: z.number().int(),
  month_number: z.number().int(),
});
export type BudgetPeriodInOrder = z.infer<typeof budgetPeriodInOrderSchema>;

/** One period of `GET /api/budget-periods/management`, with its counts (COUNT(*), sent as text). */
export const budgetPeriodManagementRowResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  name: z.string(),
  year: z.number().int(),
  month_number: z.number().int(),
  start_date: dayText,
  end_date: dayText,
  archived_at: nullableInstant,
  /** When it was closed (read-only since); null while it is open. */
  closed_at: nullableInstant.optional(),
  /** Whether it was closed as it was, without its close-out checks. */
  closed_unchecked: z.boolean().optional(),
  /** Whether its last day has passed (the household's today is after it). */
  ended: z.boolean().optional(),
  /** For an open period: the earliest open period before it, which is closed first; null when it is the next to close. */
  close_first: budgetPeriodInOrderSchema.nullable().optional(),
  /** For a closed period: the newest closed period after it, which is reopened first; null when it is the next to reopen. */
  reopen_first: budgetPeriodInOrderSchema.nullable().optional(),
  /** How many open periods before it "close all earlier months" would close (ended ones, oldest first). */
  earlier_closable: z.number().int().optional(),
  transaction_count: countText,
  budget_item_count: countText,
  budget_transaction_count: countText,
});
export type BudgetPeriodManagement = z.infer<typeof budgetPeriodManagementRowResponseSchema>;

/** GET /api/budget-periods/management: every period with its counts, and their span (null years without periods). */
export const budgetPeriodManagementResponseSchema = z.object({
  periods: z.array(budgetPeriodManagementRowResponseSchema),
  /** Whether the person asking may close earlier months as they are (an admin of the ledger). */
  may_close_earlier: z.boolean().optional(),
  stats: z.object({
    total_periods: countText,
    earliest_year: z.number().int().nullable(),
    latest_year: z.number().int().nullable(),
  }),
});
export type BudgetPeriodsManagementResponse = z.infer<typeof budgetPeriodManagementResponseSchema>;

/** POST /api/budget-periods: the period made, its items, and the transactions it took in. */
export const budgetPeriodManagedCreatedResponseSchema = z.object({
  success: z.literal(true),
  message: z.string(),
  period_id: z.number().int(),
  budget_items_created: z.number().int(),
  transactions_associated: z.number().int(),
});
export type CreateManagedBudgetPeriodResult = z.infer<typeof budgetPeriodManagedCreatedResponseSchema>;

/** DELETE /api/budget-periods/:uuid: what went with the period. */
export const budgetPeriodDeletedResponseSchema = z.object({
  success: z.literal(true),
  message: z.string(),
  budget_items_deleted: z.number().int(),
  budget_transactions_deleted: z.number().int(),
});

/** POST /api/budget-periods/:uuid/archive and …/restore: the period's row as it now is. */
export const budgetPeriodArchiveResponseSchema = z.object({
  success: z.literal(true),
  message: z.string(),
  period: budgetPeriodResponseSchema,
});

/** GET /api/budgets/periods/:uuid/envelope-transfers (`data`): the envelope account's transfers in the period. */
export const envelopeTransfersResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    envelope_account: z.object({ id: z.number().int(), uuid: z.uuid(), name: z.string() }),
    /** Pre-signed: positive into the envelopes, negative out. */
    net_transfer_amount: responseAmount,
    transfer_count: z.number().int(),
    transfers: z.array(z.object({
      uuid: z.uuid(),
      date: dayText,
      amount: responseAmount,
      description: z.string().nullable(),
      /** The envelope account's name, and the account the money came from. */
      account_name: z.string().nullable(),
      source_account_name: z.string().nullable(),
    })),
  }),
});
export type EnvelopeTransferData = z.infer<typeof envelopeTransfersResponseSchema>['data'];

/**
 * GET /api/budgets/periods/:uuid/envelope-balance (`data`): each envelope account's money
 * through the period, counted as its envelopes are (by the period a transaction is filed
 * under), which Close-Out and the Budget page reconcile them against. Not the account's
 * balance today.
 */
export const envelopeBalanceResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    accounts: z.array(z.object({ uuid: z.uuid(), balance: responseAmount })),
  }),
});
export type EnvelopeBalanceData = z.infer<typeof envelopeBalanceResponseSchema>['data'];

/** PUT /api/budgets/period-items/:uuid/budget: the budget event recorded (the difference from the budget before). */
export const budgetAmountUpdatedResponseSchema = z.object({
  success: z.literal(true),
  eventUuid: z.uuid(),
});

/** POST /api/budget-periods/:periodUuid/transfer: the transfer event, and the two items' names. */
export const budgetItemTransferResponseSchema = z.object({
  success: z.literal(true),
  message: z.string(),
  transferUuid: z.uuid(),
  fromItem: z.string(),
  toItem: z.string(),
  /** The amount as sent (a number or decimal text), read as a number. */
  amount: responseAmount,
});

const budgetEventTypeValue = storedValue(BUDGET_EVENT_TYPES);
const budgetEventTransactionTypeValue = storedValue(BUDGET_EVENT_TRANSACTION_TYPES);

/** One budget event of a period item: GET /api/budget-periods/items/:uuid/budget-activity lists them, newest first. */
export const budgetItemActivityEntryResponseSchema = z.object({
  id: z.number().int(),
  type: budgetEventTypeValue,
  transaction_type: budgetEventTransactionTypeValue,
  /** Its size: never negative; transaction_type says which way it went. */
  amount: responseAmount,
  description: z.string().nullable(),
  created_at: instant,
  budget_item_name: z.string(),
});
export type BudgetItemActivityEntry = z.infer<typeof budgetItemActivityEntryResponseSchema>;
export const budgetItemActivityResponseSchema = z.array(budgetItemActivityEntryResponseSchema);

/** One transaction of a period item: GET /api/budget-periods/items/:uuid/transactions lists them, newest first. */
export const budgetItemAssignedTransactionResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  description: z.string().nullable(),
  /** Pre-signed. */
  amount: responseAmount,
  date: dayText,
  account_name: z.string(),
  type: storedValue(TRANSACTION_TYPES),
});
export type BudgetItemAssignedTransaction = z.infer<typeof budgetItemAssignedTransactionResponseSchema>;
export const budgetItemAssignedTransactionsResponseSchema = z.array(budgetItemAssignedTransactionResponseSchema);

/** One event of the budget event log (GET /api/budgets/events `data`), camelCase as BudgetService answers it. */
export const budgetEventHistoryEntryResponseSchema = z.object({
  eventId: z.number().int(),
  timestamp: instant,
  budgetItemName: z.string(),
  /** 'Unknown' for an event outside every period. */
  periodName: z.string(),
  eventType: budgetEventTypeValue,
  transactionType: budgetEventTransactionTypeValue,
  amount: responseAmount,
  description: z.string().nullable(),
  /** Who recorded it: their name, else their email, else 'System'. */
  userName: z.string(),
});
export type BudgetEventHistory = z.infer<typeof budgetEventHistoryEntryResponseSchema>;
export const budgetEventHistoryResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(budgetEventHistoryEntryResponseSchema),
});

/** A budget item matching rule, as the create and update answers carry it. */
export const budgetItemMatchingRuleResponseSchema = z.object({
  id: z.number().int(),
  uuid: z.uuid(),
  budget_item_id: z.number().int().nullable(),
  merchant_id: z.number().int().nullable(),
  method: budgetItemMatchingRuleMethod,
  matching_text: z.string().nullable(),
  amount_min: nullableResponseAmount,
  amount_max: nullableResponseAmount,
  priority: z.number().int().nullable(),
  is_active: z.boolean(),
  notes: z.string().nullable(),
  created_at: instant,
  updated_at: nullableInstant,
});

/** A rule as GET /api/budgets/item-matching-rules lists it, with its item's and merchant's names. */
export const budgetItemMatchingRuleListEntryResponseSchema = budgetItemMatchingRuleResponseSchema.extend({
  budget_item_name: z.string().nullable(),
  budget_item_uuid: z.uuid().nullable(),
  budget_item_icon: z.string().nullable(),
  budget_item_color: z.string().nullable(),
  merchant_name: z.string().nullable(),
});
export type BudgetItemMatchingRule = z.infer<typeof budgetItemMatchingRuleListEntryResponseSchema>;
export const budgetItemMatchingRuleListResponseSchema = z.array(budgetItemMatchingRuleListEntryResponseSchema);

/**
 * Why a regex rule's transactions weren't counted: the regex worker couldn't compile the pattern,
 * it ran past its time, or it wasn't run (a rule that doesn't run, beyond the patterns a count runs).
 */
export const ruleCountSkip = z.enum(['invalid_pattern', 'too_slow', 'not_counted']);
export type RuleCountSkip = z.infer<typeof ruleCountSkip>;

/** One rule's counts over the window. */
export const budgetItemMatchingRuleCountResponseSchema = z.object({
  uuid: z.uuid(),
  /** The transactions the rule matches on its own (its merchant, amount range and text); null when not counted. */
  matches: z.number().int().nullable(),
  /** The transactions it would file, the first matching rule winning as an import tries them; null for a rule that doesn't run (paused, its item archived) or wasn't counted. */
  wins: z.number().int().nullable(),
  skipped: ruleCountSkip.nullable(),
});
export type BudgetItemMatchingRuleCount = z.infer<typeof budgetItemMatchingRuleCountResponseSchema>;

/**
 * GET /api/budgets/item-matching-rules/match-counts: every rule, in the order an import tries
 * them, tried on the ledger's transactions of the window (the latest `limit` of them when it
 * has more: `truncated`).
 */
export const budgetItemMatchingRuleCountsResponseSchema = z.object({
  window: z.object({ start_date: dayText, end_date: dayText, days: z.number().int() }),
  /** The transactions tried. */
  transactions: z.number().int(),
  /** The most transactions counted: fewer when the time ran out first. */
  limit: z.number().int(),
  truncated: z.boolean(),
  /** The transactions some rule would file. */
  matched: z.number().int(),
  /** With a budget item named: the transactions its own rules would file. */
  item_matched: z.number().int().nullable(),
  /** Some running regex rule couldn't be counted, so `matched` and the wins leave out what it would take. */
  incomplete: z.boolean(),
  rules: z.array(budgetItemMatchingRuleCountResponseSchema),
});
export type BudgetItemMatchingRuleCounts = z.infer<typeof budgetItemMatchingRuleCountsResponseSchema>;

/** GET /api/goals/:uuid/progress-history: the goal's progress at each month end of the range, and today. */
export const goalProgressHistoryResponseSchema = z.object({ history: z.array(goalProgressSnapshotResponseSchema) });

/** One step of a goal's balance history. */
const goalBalancePoint = z.object({ date: dayText, balance: responseAmount });

/** GET /api/goals/:uuid/balance-history: its linked accounts' total at each step. */
export const goalBalanceHistoryResponseSchema = z.object({ history: z.array(goalBalancePoint) });

/** GET /api/goals/:uuid/account-balance-history: each linked account's balance at each step. */
export const goalAccountBalanceHistoryResponseSchema = z.object({
  accounts: z.array(z.object({
    account_id: z.number().int(),
    account_uuid: z.uuid(),
    account_name: z.string(),
    history: z.array(goalBalancePoint),
  })),
});

/** POST /api/goals/:uuid/image: where the picture is stored. */
export const goalImageResponseSchema = z.object({ message: z.string(), image_path: z.string() });

// POST /api/transfer/period (Close-Out's "Budget Period Transfer") answers transfers.ts's
// budgetPeriodTransferResponseSchema.

// ---- Closing a period ---------------------------------------------------------------------

/** One close-out check, as the server worked it out: the Close-out page shows it, and closing enforces it. */
export const closeOutStepResponseSchema = z.object({
  key: z.enum(['statement', 'accounts', 'envelopes']),
  title: z.string(),
  complete: z.boolean(),
  note: z.string(),
});
export type CloseOutStepResponse = z.infer<typeof closeOutStepResponseSchema>;

/** An amount in whole cents (pre-signed where the figure is). */
const cents = z.number().int();
/**
 * An account's uuid as the statement copied it: any text, not checked as RFC 9562, so a uuid
 * Postgres took but the stricter check refuses can't make a close fail.
 */
const storedUuid = z.string().min(1);

/**
 * A closed period's close-out statement, as it stood when the period was closed: what its
 * Close-out page showed then. Saved in the same transaction as the close (by a single close and
 * by "close all earlier months as they are", which saves the checks as they stood without
 * enforcing them) and shown for the closed month instead of figures worked out again, which
 * move with what closing doesn't lock: an unfiled transaction dated in the month, or an
 * account made (or no longer) an envelope or zero-balance account, hidden or closed. Stored
 * as `budget_period_close_statements.statement`; money in whole cents. `version` is the
 * shape's: a new shape is a new version, and the readers keep reading the old ones.
 */
export const closeOutStatementSchema = z.object({
  version: z.literal(1),
  /** The close-out checks as they stood at the close (for one closed without them, not enforced). */
  steps: z.array(closeOutStepResponseSchema),
  /** The period statement (calculateActualRemaining of its items); null when it had none. */
  statement: z.object({
    actual_income_cents: cents,
    monthly_actual_cents: cents,
    envelope_budget_cents: cents,
    savings_budget_cents: cents,
    actual_remaining_cents: cents,
    fixed_remaining_cents: cents,
    estimated_remaining_cents: cents,
  }).nullable(),
  /** The zero-balance accounts then (the audit's), each with its sum for the period and its balance at the close. */
  zero_balance: z.array(z.object({
    uuid: storedUuid,
    name: z.string(),
    account_type: z.string(),
    icon: z.string(),
    /** The account's accounts.type ('Asset' or 'Liability'; '' when it had none). */
    color: z.string(),
    period_balance_cents: cents,
    balance_cents: cents,
  })),
  /** The envelope reconciliation: the envelope accounts then, each with its money through the period, and the envelopes' side. */
  envelope: z.object({
    accounts: z.array(z.object({ uuid: storedUuid, name: z.string(), icon: z.string().nullable(), balance_cents: cents })),
    /** null when there was nothing to reconcile (no envelope account, or no budget items). */
    reconciliation: z.object({
      actual_cents: cents,
      expected_cents: cents,
      envelope_items_count: z.number().int(),
      budgeted_cents: cents,
      spent_cents: cents,
      variance_cents: cents,
      status: z.enum(['balanced', 'overfunded', 'underfunded']),
      percentage: z.number(),
    }).nullable(),
  }),
  /** The envelope savings transfer: what the envelopes should have sent the envelope account, and what was transferred to it. */
  savings_transfer: z.object({
    /** The envelope account the transfers were counted on; null when there was none. */
    account: z.object({ uuid: storedUuid, name: z.string() }).nullable(),
    transferred_cents: cents,
    transfer_count: z.number().int(),
    envelope_budget_cents: cents,
    envelope_spending_cents: cents,
  }),
});
export type CloseOutStatement = z.infer<typeof closeOutStatementSchema>;

/**
 * `GET /api/budget-periods/:uuid/close-out`, and what closing or reopening the period answers:
 * the checks, whether the period is closed (by whom, since when), and why it can't be closed yet.
 */
export const closeOutStatusResponseSchema = z.object({
  period: z.object({
    uuid: z.uuid(),
    name: z.string(),
    start_date: dayText,
    end_date: dayText,
    closed_at: nullableInstant,
    closed_by_name: z.string().nullable(),
    /** Whether it was closed as it was, without these checks (an admin closing every earlier month). */
    closed_unchecked: z.boolean(),
    reopened_at: nullableInstant,
    reopened_by_name: z.string().nullable(),
  }),
  closed: z.boolean(),
  /** The checks: for a closed period with a saved statement, as they stood at the close; otherwise as they stand. */
  steps: z.array(closeOutStepResponseSchema),
  steps_complete: z.boolean(),
  /**
   * A closed period's statement as it stood at the close, which the page shows for it; null
   * while it is open, and for a period closed before statements were kept (its figures are today's).
   */
  statement: closeOutStatementSchema.nullable(),
  /**
   * For a closed period with a saved statement, what has changed since: a line each, written for
   * people (empty when nothing has), and the checks as they stand today. null otherwise.
   */
  since_close: z.object({
    lines: z.array(z.string()),
    steps: z.array(closeOutStepResponseSchema),
  }).nullable(),
  /** Whether the period's last day has passed. */
  ended: z.boolean(),
  can_close: z.boolean(),
  /** Why it can't be closed, one line each; empty when it can be, or is closed. The order's line comes first. */
  blockers: z.array(z.string()),
  /** The earliest open period before it, which is closed first; null when there is none, or it is closed. */
  close_first: budgetPeriodInOrderSchema.nullable(),
  /** How many periods before it are open. */
  earlier_open: z.number().int(),
  /** How many of them "close all earlier months" would close: the ended ones, oldest first, up to the first still running. */
  earlier_closable: z.number().int(),
  /** Whether the person asking may close them as they are (an admin of the ledger, with some to close). */
  can_close_earlier: z.boolean(),
  /** The newest closed period after it, which is reopened first; null when there is none, or it is open. */
  reopen_first: budgetPeriodInOrderSchema.nullable(),
  /** Why a closed period can't be reopened yet, in a line; null when it can be, or is open. */
  reopen_blocker: z.string().nullable(),
  /**
   * Whether the person asking may reopen it now: it is closed, no later period is closed, and
   * they are an admin of the ledger.
   */
  can_reopen: z.boolean(),
  /** Whether the person asking is one who reopens periods (an admin of the ledger), whatever this one's state. */
  may_reopen: z.boolean(),
});
export type CloseOutStatusResponse = z.infer<typeof closeOutStatusResponseSchema>;

/** `POST /api/budget-periods/:uuid/close-earlier`: the chosen period's status, and the periods closed as they were, oldest first. */
export const closeEarlierPeriodsResponseSchema = closeOutStatusResponseSchema.extend({
  closed_periods: z.array(z.object({ uuid: z.uuid(), name: z.string() })),
});
export type CloseEarlierPeriodsResponse = z.infer<typeof closeEarlierPeriodsResponseSchema>;

/** `GET /api/budget-periods/closed-review-count`: the transactions needing review that came into a closed month after it was closed. */
export const closedPeriodReviewCountResponseSchema = z.object({ count: z.number().int() });
export type ClosedPeriodReviewCountResponse = z.infer<typeof closedPeriodReviewCountResponseSchema>;

/** The `code` of the 409 closing a period answers while an earlier one is open (`close_first` names it). */
export const EARLIER_PERIOD_OPEN_CODE = 'EARLIER_PERIOD_OPEN';
/** The `code` of the 409 reopening a period answers while a later one is closed (`reopen_first` names it). */
export const LATER_PERIOD_CLOSED_CODE = 'LATER_PERIOD_CLOSED';
/** The `code` of the 409 creating a period answers when a later period is closed. */
export const PERIOD_BEFORE_CLOSED_CODE = 'PERIOD_BEFORE_CLOSED';

/** The `code` of the 409 a write to a closed budget period answers. */
export const BUDGET_PERIOD_CLOSED_CODE = 'BUDGET_PERIOD_CLOSED';
