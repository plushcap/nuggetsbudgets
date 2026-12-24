---
name: explain-budget-numbers
description: Explain a figure in the Nuggets budget, such as why a budget item is overspent, why a transaction is missing from a total, or how a month is going. Use for questions about spending, remaining amounts, envelopes, rollover, or a number that looks wrong in Nuggets.
---

# Explain budget numbers

Goal: tell the person what the number is made of, and find the cause if it is wrong. Investigating only reads data. Don't change anything until they have seen the explanation.

## Get the figures

1. Find the period with `list_budget_periods`. "This month" follows the ledger's time zone.
2. `get_budget_period_summary` with the period's uuid gives one small row for each budget item. `list_budget_period_items` has the same rows in more detail, plus the period's `totals` and `subtotals` as the Budget page shows them. Use those totals rather than adding up your own.
3. For one item, pull its transactions: `list_transactions` with `budgetItemUuid` and `budgetPeriodId`. Get every page. It leaves out the parts of split transactions, which do count in the item. To find those, list the period's transactions, and for each row with `is_split_parent` read `split_children` from `get_transaction`.

## How the numbers work

- **Budget** is the planned amount, positive for income and expenses.
- **Actual** is negative for spending. Refunds and reimbursements raise it, so an expense item can have a positive actual.
- **Budget already includes money moved** to or from other budget items. The transfers figure shows how much of it was moved, so don't add it again.
- **Remaining**, for an expense item, is budget + actual, plus anything carried over.
- **Carry-over is not shown separately.** An item with rollover on (`rolloverEnabled`) brings its balance from earlier periods. `startingAmount` can read 0 even so. Work it out: remaining − budget − actual, or for an income item, remaining − actual + budget.
- **Income items**: remaining is actual − budget, so a negative figure is income that hasn't arrived.
- **Transfers and payments don't count** as spending. A savings move counts only on the side filed under a budget item.

Example: budget 350, actual −120, remaining 400. The item carried in 170 (400 − 350 + 120), so it is well ahead even though it has spent money this month.

An envelope that spends more than one month's budget is not a problem if it saved up for it. A yearly bill looks like that every year. Say "overspent" only when remaining is below zero.

## When a number looks wrong

Check these in order. The first ones are the most common:

1. **Wrong type.** A reimbursement or refund entered as a `transfer` is left out of actual. In an asset account it should be `income` under the expense item it offsets. A liability account, such as a credit card, takes no `income`.
2. **Wrong period.** The transaction is filed under another month, often near a month boundary. Search by date rather than by period.
3. **Wrong or missing budget item.** Look in `list_tasks`, and search by merchant or amount across all items.
4. **Split.** A split parent has no budget item. The money counts through its splits, which may sit under different items.
5. **Not imported yet.** The bank feed can be a few days behind. Compare the account's `import_last_sync` and `import_balance_date` in `get_account`.
6. **Entered twice**, once by hand and once by the import.
7. **The plan is off, not the spending.** Compare the budget with the last few months' actuals.

Show that the cause accounts for the whole difference. If it explains only part of it, say how much is left.

## Report

Lead with the answer in one sentence, then the arithmetic, then the few transactions that matter most. Name the period, and use the ledger's currency.

If something needs fixing, propose the exact change and what the number becomes afterwards. Then wait for approval. Changing a type means creating a new entry and deleting the old one, and deleting is permanent. After the fix, fetch the figure again and confirm it.

Example: "Work Travel is $34 overspent because a $500 reimbursement was entered as a transfer, which the budget ignores. Entered as income, it would leave $466 remaining. Shall I replace it?"
