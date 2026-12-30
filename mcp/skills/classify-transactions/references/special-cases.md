# Special cases when classifying

## Online orders and other itemized purchases

The bank line rarely says what was bought. Find the items before you choose:

1. `get_transaction_order`. If an order is linked, its products are the answer: file by them. Each product's `suggested_budget_item` is where it went last time; check it against the budget items' `instructions`. When the products belong under several budget items, `split_transaction_by_order` works out the shares.
2. Look at `notes`, `external_transaction_id` (often the order number) and `external_link` on the transaction. Another process may have matched the order already. If so, trust that link and don't redo it.
3. Look at the attached documents: `list_documents` with `kind: "transaction"` and `recordUuid`.
4. If you have another source of order history, save the order with `import_orders` (the save-store-orders skill) rather than copy it into notes. Without a store to save it to, match on the exact amount and a date within a few days. The bank date is often a day or two after the order's charge date, and sometimes more.

One order can be charged in several parts, so the order total often differs from the bank amount. Look for the items that add up to this charge, allowing for tax and shipping. If two orders fit equally well, flag it.

A very recent charge with no order details may just be early. In a recurring run, leave it for the next run rather than opening a question.

When no order can be saved and you add details yourself with `update_transaction`, put the item summary in `notes`, the order number in `externalTransactionId`, and the link in `externalLink`. Leave the bank's `description` as it is.

## Splits

- Use `split_transaction` when one charge covers more than one budget item.
- The amounts must add up to the parent exactly, to the cent, with the parent's sign. Put any rounding difference on the largest split.
- Spread tax and shipping in proportion to the items.
- Give each split a `budgetItemUuid` and the `budgetPeriodUuid`.
- To change an existing split, send all of its splits, each with its `uuid`. One you leave out is deleted. `tagUuids` on a split is its full list of tags, so include the ones it already has.
- Splits take the parent's review status, so they start as "needs review". If you are confident, mark the parent reviewed with `bulk_classify`, sending only `reviewStatus`: its splits that need review are marked with it, and a flagged one stays flagged. A row of `list_tasks` with `split_of` is one split left to review: file it and mark it reviewed by its own `uuid`.
- `SPLIT_PAYS_BILL` means the charge is recorded as a bill's payment, and splitting would undo that. Ask the user before you send `unlinkBills`.
- A split parent has no budget item of its own. It should still have a budget period. If it doesn't, tell the user, because account and period totals can then disagree.
- One side of a transfer can't be split.
- If the division involved judgement, say how you divided it when you report.

## Refunds

File a refund under the same budget item as the purchase, so that it offsets it. If the purchase is in an earlier period, the refund normally goes in the period when it arrived.

On a credit card, the import may bring a refund in as a positive amount. Keep the type it came with, and don't re-enter it.

## Reimbursements

Money from outside the household that pays back an expense, such as an FSA, an employer or an insurer, belongs under the **expense item it offsets** and, in an asset account such as checking, must have type `income`. Entered as a `transfer`, it is left out of the item's actual spending, and the item looks overspent.

If one is already entered as a transfer, tell the user. The fix is to create an `income` entry with the same account, date, amount and period, then delete the transfer. Get their approval first.

Don't file reimbursements under a paycheck income item, even when the same employer sends both.

## Payroll deposits

A paycheck deposit is income under the paycheck item. The gross pay, taxes and deductions are kept on a separate paycheck record, not as budget transactions.

## Gift seasons

In the weeks before a major holiday or a family birthday, ordinary purchases may be gifts: toys, books, candy, clothing, gadgets, decor. If an item could plausibly be a gift, ask and offer the ledger's gift item as one of the choices. Groceries, medicine and restaurants are usually safe to file.

## Money moved to or from savings

- Moving money the budget should ignore: `transfer`.
- Money the budget should show as saved, or as drawn from savings: `savings move`, with a budget item on one side only.
- `SAVINGS_MOVE_ONE_SIDE` means the other side is already filed. Don't retry. Tell the user which side has the budget item.

## Possible duplicates

Two charges with the same merchant, date and amount may both be real, such as two coffees or two tickets. A pending charge can also appear beside its settled one. Point it out, and let the user choose. Never delete one on your own.
