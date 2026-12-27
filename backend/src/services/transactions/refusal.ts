import { SPLIT_PAYS_BILL_CODE } from '@nuggets/shared';
import { violates } from '../../utils/errors.js';
import { DomainError, refusalFromBody, type RefusalBody } from '../domainErrors.js';
import { missingReferenceError, type TenantReferenceField } from '../tenantReferences.js';
import { INCOME_ON_LIABILITY_CODE, INCOME_ON_LIABILITY_ERROR } from './rules.js';

/**
 * A request the transaction services refuse: a {@link DomainError}, written
 * as the answer body it has always had.
 *
 * The services check what a request names and whether the ledger's rules allow it, in
 * the order the routes always did, and throw one of these for the first thing wrong. The
 * route wrapper answers it with `status` and the body, `{ error }` plus any detail the
 * answer has always carried (`code`, `field`, `expected`/`actual`) and `message`; the
 * code is the status's (BAD_REQUEST, NOT_FOUND) when the body names none. The request's
 * transaction rolls back, as for any answer of 400 or more.
 */
export class TransactionRefusal extends DomainError {
  constructor(status: 400 | 404 | 409, body: RefusalBody) {
    super(...refusalFromBody(status, body));
  }
}

export const notFound = (error: string) => new TransactionRefusal(404, { error });
export const badRequest = (error: string, detail: Record<string, unknown> = {}) =>
  new TransactionRefusal(400, { error, ...detail });

/** A numeric id in the body that names no row of this ledger. */
export const invalidReference = (field: TenantReferenceField) => new TransactionRefusal(400, missingReferenceError(field));
/**
 * A category set on a split transaction itself: the money flow counts each of its splits under
 * the split's own category, never the parent, so it would be a category nothing reads. 409.
 */
export const splitParentCategoryRefused = () =>
  new TransactionRefusal(409, {
    error: 'A split transaction takes no category of its own',
    code: 'SPLIT_PARENT_CATEGORY',
    message: 'This transaction is split, and each split has its own category. Set the category on the splits instead.',
  });
/** A transaction's category (`category_uuid`) that names no category of this ledger: 400 INVALID_REFERENCE. */
export const invalidCategoryReference = () =>
  new TransactionRefusal(400, { error: 'category_uuid does not name a category in this tenant', code: 'INVALID_REFERENCE', field: 'category_uuid' });
/** A tag id or uuid (a transaction's or a split's) that names no tag of this ledger: 400 INVALID_REFERENCE, naming the list. */
export const invalidTagReference = (field: 'tag_ids' | 'tag_uuids') =>
  new TransactionRefusal(400, { error: `${field} names a tag that isn't in this tenant`, code: 'INVALID_REFERENCE', field });
/** A uuid in a bulk tagging's lists that names no transaction, or no tag, of this ledger: 400 INVALID_REFERENCE, naming the list. */
export const invalidBulkTagReference = (field: 'transactionUuids' | 'tagUuids') =>
  new TransactionRefusal(400, {
    error: `${field} names ${field === 'transactionUuids' ? 'a transaction' : 'a tag'} that isn't in this tenant`,
    code: 'INVALID_REFERENCE',
    field,
    message: `One of these ${field === 'transactionUuids' ? 'transactions' : 'tags'} is no longer there, so nothing was tagged. Reload the page and try again.`,
  });
/**
 * A split's budget item or period uuid, or a savings move's budget item uuid, that names no row
 * of this ledger: 400 INVALID_REFERENCE, naming the field.
 */
export const invalidUuidReference = (field: 'budget_item_uuid' | 'budget_period_uuid' | 'from_budget_item_uuid' | 'to_budget_item_uuid') =>
  new TransactionRefusal(400, {
    error: `${field} names ${field === 'budget_period_uuid' ? 'a budget period' : 'a budget item'} that isn't in this tenant`,
    code: 'INVALID_REFERENCE',
    field,
  });
/** The keys from a transaction to its budget item and to that item's line in its period. */
const BUDGET_ITEM_KEYS = ['transactions_budget_item_id_fkey', 'transactions_budget_period_item_id_fkey'];

/** The fields a write names a transaction's budget item by. */
export type BudgetItemField = 'budget_item_id' | 'from_budget_item_id' | 'to_budget_item_id' | 'budget_item_uuid' | 'from_budget_item_uuid' | 'to_budget_item_uuid';

/**
 * Run `write`, which files transactions under a budget item it has checked is the ledger's. The
 * item can still be deleted before the write commits: its key check waits for the delete's lock
 * on the item's row (FOR UPDATE), then finds the row gone, and the database refuses the write
 * (23503 on the key to the item, or to its line). That is the item not being there: the 400
 * INVALID_REFERENCE a missing item answers, naming `field`, the field the request named it by;
 * never a 500. Any other error is as it was. The failed statement aborted the request's
 * transaction, which the refusal rolls back.
 */
export async function filingUnderBudgetItem<T>(field: BudgetItemField, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (!violates(err, 'foreignKey', BUDGET_ITEM_KEYS)) throw err;
    throw field === 'budget_item_uuid' || field === 'from_budget_item_uuid' || field === 'to_budget_item_uuid'
      ? invalidUuidReference(field)
      : invalidReference(field);
  }
}

/** An assignee who can't see this ledger. */
export const invalidAssignee = () =>
  badRequest('assigned_to must be a user with access to this tenant', { code: 'INVALID_ASSIGNEE' });
/** An income on a liability account, which the database refuses (rules.ts). */
export const incomeOnLiability = (error: string = INCOME_ON_LIABILITY_ERROR) => badRequest(error, { code: INCOME_ON_LIABILITY_CODE });
/** A transfer whose two sides would be 0: an edit to 0, or a period move of 0. */
export const transferAmountZero = (error = "A transfer's amount can't be 0. Enter the amount that moved, or delete the transfer.") =>
  badRequest(error, { code: 'TRANSFER_AMOUNT_ZERO' });

/**
 * A split asked of a side of a transfer, refused by design: a
 * transfer's sides move money between two accounts, not across budget items, and a split one
 * read as several moves on one side and one on the other. A side split before the rule keeps
 * its splits, and can be unsplit.
 */
export const transferSplitRefused = () =>
  new TransactionRefusal(409, {
    error: "A transfer can't be split",
    code: 'TRANSFER_SPLIT_REFUSED',
    message:
      'This transaction is one side of a transfer, which moves money between two accounts and isn\'t split across budget items. Record the parts as separate transactions instead.',
  });

/** A split asked of the adjustment an activity import adds beside a row (services/activity/offsets.ts): it follows that row's amount. */
export const offsetSplitRefused = () =>
  new TransactionRefusal(409, {
    error: "This adjustment can't be split",
    code: 'ACTIVITY_OFFSET_SPLIT_REFUSED',
    message: "This adjustment keeps the balance beside a transaction an import added, and follows its amount. Split that transaction instead.",
  });

/**
 * A split asked of one split of a transaction: splits are one level deep. A
 * split's split wrote rows two levels under the transaction, which the balances, the budget
 * and the money rules read as one level (a transfer side's split's split, too). The
 * transaction's own splits are edited instead, or it is unsplit.
 */
export const splitOfSplitRefused = () =>
  new TransactionRefusal(409, {
    error: "A split can't be split again",
    code: 'SPLIT_OF_SPLIT_REFUSED',
    message:
      "This transaction is one split of another, and splits are one level deep. Edit the splits on that transaction instead, or unsplit it first.",
  });

/**
 * A re-split that names, by uuid, a split the transaction doesn't have: split again or unsplit
 * since the caller read it, most likely. Taken for a new split, it would lose what it had.
 */
export const splitsChanged = () =>
  new TransactionRefusal(409, {
    error: "A split's uuid names no split of this transaction",
    code: 'SPLITS_CHANGED',
    field: 'uuid',
    message: "This transaction's splits have changed since you opened them, so nothing was saved. Reload it and try again.",
  });

/**
 * A split that paid a bill would be removed, and the request doesn't say (`unlink_bills`) that the
 * person knows: the bill would be unpaid again without a word. Names the bills.
 */
export const splitPaysBill = (bills: { name: string; due_date: string }[]) =>
  new TransactionRefusal(409, {
    error: 'A split this removes paid a bill, and unlink_bills is not true',
    code: SPLIT_PAYS_BILL_CODE,
    bills,
    message: `This removes a split that paid a bill, which would lose the payment: ${bills.map((bill) => `${bill.name}, due ${bill.due_date}`).join('; ')}. Nothing was saved.`,
  });

/**
 * A savings move asked of one transaction on its own (a create, or a type change of one that is no
 * pair's side): a savings move is money moved between two accounts, made as a pair (POST
 * /api/transfer). On its own, filed under a budget item, it would count as spending or income
 * that every other reader takes for money moved.
 */
export const savingsMovePairOnly = (detail: { transaction_uuid?: string } = {}) =>
  badRequest('A savings move is made as a pair between two accounts', {
    code: 'SAVINGS_MOVE_PAIR_ONLY',
    field: 'type',
    ...detail,
    message:
      'A savings move moves money between two of your accounts, so it is made as a pair, with the transfer form. Record this one as an expense, an income or a transfer instead.',
  });

/**
 * A savings move isn't split, as a transfer's side isn't (transferSplitRefused, the same code):
 * its money moves between two accounts. One left without its other side (the other side deleted
 * on its own) is no pair's side, and its splits, taking its type, would each be a savings move
 * with no pair, which the database refuses at COMMIT.
 */
export const savingsMoveSplitRefused = () =>
  new TransactionRefusal(409, {
    error: "A savings move can't be split",
    code: 'TRANSFER_SPLIT_REFUSED',
    message:
      "This is a savings move, which moves money between two accounts and isn't split across budget items. Change its type to an expense or an income to split it, or record the parts as separate transactions.",
  });

/**
 * A pair whose two sides are on one account (a balance carried into the next period, POST
 * /api/transfer/period) made a savings move: no money leaves the account, so its budget side
 * would count spending or income that never happened. POST /api/transfer refuses one account
 * for both sides already.
 */
export const savingsMoveSameAccount = () =>
  badRequest('A savings move is between two different accounts', {
    code: 'SAVINGS_MOVE_SAME_ACCOUNT',
    field: 'type',
    message:
      'Both sides of this pair are on the same account (a balance carried into the next month), so no money moves between accounts. It can be a transfer, not a savings move.',
  });

/** A savings move's budget item without the budget period its side is filed under: the budget counts a side by its period. */
export const savingsMovePeriodRequired = () =>
  badRequest('A savings move filed under a budget item needs a budget period', {
    code: 'BUDGET_PERIOD_REQUIRED',
    field: 'budget_period_uuid',
    message:
      "Choose the budget period the savings move counts in: the budget counts a budget item's transactions by the period they are filed under.",
  });

/**
 * A savings move filed under a budget item on both sides, refused: the budget counts the side
 * under an item as an expense or an income, and the two would cancel out (the money counted out
 * of one line and back into another). An edit that sets a side's budget item while the other
 * side has one, or makes a pair whose two sides have one a savings move, is refused; the
 * database refuses it too, at COMMIT (assert_savings_move_one_side). `transaction_uuid` is the
 * side the request would file, `other_transaction_uuid` the side already filed.
 */
export const savingsMoveOneSide = (sides: { transaction_uuid: string; other_transaction_uuid: string }) =>
  new TransactionRefusal(409, {
    error: 'A savings move is filed under a budget item on one side at most',
    code: 'SAVINGS_MOVE_ONE_SIDE',
    field: 'budget_item_id',
    ...sides,
    message:
      "The other side of this savings move is already filed under a budget item, and only one side counts in the budget. Clear the other side's budget item first, or leave this side without one.",
  });

/**
 * A savings move's side filed under a Transfer line ('Transfer', 'Transfer: Payment';
 * SAVINGS_MOVE_REFUSED_ITEM_TYPES in @nuggets/shared), refused: the side counts in its item's
 * actual, and the budget's totals never read a Transfer line's, so it would count in none. A
 * create that names one (`field` is the side's budget item field as the body named it), an edit
 * that sets one on a savings move's side, and a type change that makes a side filed under one a
 * savings move (`field` 'budget_item_id', `transaction_uuid` the side filed under it).
 */
export const savingsMoveItemKind = (
  field: 'from_budget_item_id' | 'from_budget_item_uuid' | 'to_budget_item_id' | 'to_budget_item_uuid' | 'budget_item_id',
  detail: { transaction_uuid?: string } = {},
) =>
  badRequest("A savings move isn't filed under a transfer line", {
    code: 'SAVINGS_MOVE_ITEM_KIND',
    field,
    ...detail,
    message: "A savings move counts in the budget under an income or expense line. Transfer lines don't count in its totals.",
  });
