import { z } from 'zod';
import { moneyInput, rowIdInput } from './primitives.js';
import { pairTransactionType } from './transactions.js';
import { budgetExpenseType } from './vocabulary.js';

/** The two sides of a pair a savings move's budget item may be on: the account it leaves (from) or the one it reaches (to). */
export const TRANSFER_BUDGET_SIDES = ['from', 'to'] as const;
export const transferBudgetSide = z.enum(TRANSFER_BUDGET_SIDES);
export type TransferBudgetSide = z.infer<typeof transferBudgetSide>;

const budgetItemIdInput = (side: TransferBudgetSide) =>
  rowIdInput(`${side}_budget_item_id must be a budget item id (a whole number)`).nullish();
const budgetItemUuidInput = (side: TransferBudgetSide) =>
  z.uuid({ error: `${side}_budget_item_uuid must be a uuid` }).nullish();

/**
 * The budget item types a savings move's side isn't filed under: a Transfer line ('Transfer',
 * 'Transfer: Payment'). The side counts in its item's actual, and the budget's totals
 * (calculateActualRemaining: "Left this month", the plan check) read an income or an expense
 * line's actual but never a Transfer line's, so there it would count in no total. The server
 * refuses one (400 SAVINGS_MOVE_ITEM_KIND), and the pickers leave them out.
 */
export const SAVINGS_MOVE_REFUSED_ITEM_TYPES: readonly string[] = budgetExpenseType.extract(['Transfer', 'Transfer: Payment']).options;

/** Whether a savings move's side may be filed under a budget item of this `expense_type`: not a Transfer line's. */
export const savingsMoveTakesItemType = (expenseType: string | null | undefined): boolean =>
  !SAVINGS_MOVE_REFUSED_ITEM_TYPES.includes(expenseType ?? '');

/** Whether a transfer body names a budget item for `side`, by id or by uuid. */
export const namesTransferBudgetItem = (
  body: { from_budget_item_id?: unknown; from_budget_item_uuid?: unknown; to_budget_item_id?: unknown; to_budget_item_uuid?: unknown },
  side: TransferBudgetSide,
): boolean => (side === 'from' ? body.from_budget_item_id ?? body.from_budget_item_uuid : body.to_budget_item_id ?? body.to_budget_item_uuid) != null;

/**
 * POST /api/transfer body. Validates amount (> 0), transaction_date, and type
 * up front; the source/destination account presence + same-account check stay
 * in the handler because accounts may be supplied by id OR uuid (resolved
 * there). Loose so the other fields pass through.
 *
 * A savings move (type 'savings move') may name one budget item, by id or by uuid, for the side
 * it files under: `from_budget_item_*` for the source account's side, `to_budget_item_*` for the
 * destination's. That side counts in the item's actual, as an expense or an income does; the
 * other side, and a pair with none, are ignored by the budget, as a transfer is. Both sides is a
 * 400 (they would cancel out), and so is a budget item on a transfer or a payment, which the
 * budget never counts. Whether the item is the ledger's, and the period, are the handler's checks.
 */
export const transferCreateSchema = z
  .looseObject({
    // A number or decimal text, as sent, which createTransfer reads in whole cents:
    // coerced, "1e2" was 100, "" was 0 and "12.3400000000000001" was 12.34.
    amount: moneyInput('Amount must be greater than zero').refine((v) => Number(v) > 0, 'Amount must be greater than zero'),
    transaction_date: z.string({ error: 'Transaction date is required' }).min(1, 'Transaction date is required'),
    type: z.enum(pairTransactionType.options, { error: 'Type must be payment, transfer or savings move' }),
    from_budget_item_id: budgetItemIdInput('from'),
    from_budget_item_uuid: budgetItemUuidInput('from'),
    to_budget_item_id: budgetItemIdInput('to'),
    to_budget_item_uuid: budgetItemUuidInput('to'),
  })
  .superRefine((body, context) => {
    const from = namesTransferBudgetItem(body, 'from');
    const to = namesTransferBudgetItem(body, 'to');
    if (!from && !to) return;
    // The field the body named it by (an id wins, as the handler reads it).
    const field = (side: TransferBudgetSide) =>
      `${side}_budget_item_${(side === 'from' ? body.from_budget_item_id : body.to_budget_item_id) != null ? 'id' : 'uuid'}`;
    if (body.type !== pairTransactionType.enum['savings move']) {
      context.addIssue({
        code: 'custom',
        path: [field(from ? 'from' : 'to')],
        message: 'Only a savings move is filed under a budget item: the budget counts no transfer or payment.',
      });
    } else if (from && to) {
      context.addIssue({
        code: 'custom',
        path: [field('to')],
        message: 'A savings move is filed under a budget item on one side at most, the from side or the to side: on both they would cancel out.',
      });
    }
  });
export type TransferCreateInput = z.infer<typeof transferCreateSchema>;

/**
 * POST /api/transfer/period body ("move balance to next period"): a same-account transfer
 * from one budget period to the next (unlike the account-to-account transfer above, which
 * moves money between two accounts in one period). movePeriodBalance looks the account and
 * the period up, and finds the next period.
 */
export const budgetPeriodTransferSchema = z.object({
  account_uuid: z.string().min(1, 'Account is required'),
  source_period_uuid: z.string().min(1, 'Source period is required'),
  // Signed balance to move forward (defaults to the period balance in the UI): a number or
  // decimal text, as sent, which movePeriodBalance reads in whole cents. Coerced, '1e2'
  // was 100 and 0.004 got past the zero check, to be rounded to a 0.00 pair.
  amount: moneyInput('amount must be a non-zero number').refine((v) => Number(v) !== 0, 'Amount cannot be zero'),
  description: z.string().optional(),
});
export type BudgetPeriodTransferInput = z.infer<typeof budgetPeriodTransferSchema>;

/** The two sides of a pair written, by uuid. */
const pairWrittenSchema = z.object({
  success: z.literal(true),
  source_transaction_uuid: z.uuid(),
  destination_transaction_uuid: z.uuid(),
});

/**
 * POST /api/transfer: the two sides written, by uuid, and which of them is filed under a budget
 * item: a savings move's `from` (source) or `to` (destination) side, or null (a transfer, a
 * payment, or a savings move with none).
 */
export const transferResponseSchema = pairWrittenSchema.extend({
  budget_item_side: transferBudgetSide.nullable(),
});
export type TransferResponse = z.infer<typeof transferResponseSchema>;

/** POST /api/transfer/period: the two sides written, and the period the balance moved to. */
export const budgetPeriodTransferResponseSchema = pairWrittenSchema.extend({ next_period_name: z.string() });
export type BudgetPeriodTransferResponse = z.infer<typeof budgetPeriodTransferResponseSchema>;
