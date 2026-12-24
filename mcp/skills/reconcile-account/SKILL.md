---
name: reconcile-account
description: Compare a Nuggets account with its bank, card statement or CSV export and find what explains any difference. Use when a balance looks wrong, when asked to reconcile or check an account in Nuggets, or to find missing or duplicate transactions.
---

# Reconcile an account

Goal: explain the difference to the cent, or say exactly how much is still unexplained. Never close a gap with an adjustment just to make the numbers agree.

## Check whether there is a real gap

`get_account` for the account. Compare:

- `calculated_balance`: the balance from Nuggets' transactions.
- `import_balance`: what the bank reported, as of `import_balance_date`.

Then rule these out:

- **`import_account_rebalance` is true**: Nuggets follows the bank's balance with adjustments, so the two agree by design and that proves nothing. Compare the transactions with a statement instead.
- **It is an investment account**: `get_reconciliation_status` compares its holdings and cash with the broker's balance. An account that follows the bank's balance isn't compared there either (`calculated_value` is null, with a `reason`).
- **The import is old or failing**: check `import_last_sync` and `import_last_error_code`.
- **Payments and transfers entered ahead of the bank**: people often record a card payment in Nuggets the day they schedule it. Look for recent `payment`, `transfer` and `savings move` rows that the bank doesn't show yet. They are often `pending`, and they already count in Nuggets.

Often these explain the whole gap, and there is nothing to fix.

## Compare with a statement or CSV

1. Settle the date range. Pull that range with `list_transactions` using `accountUuid`, `dateFrom` and `dateTo`, a few days wider at each end. Get every page.
2. Put both sides on the same sign. In Nuggets, spending is negative. Many card exports show charges as positive.
3. Compare money the bank would see. Leave out splits (rows with a `parent_transaction_id`) and compare their parent. Set aside `balance adjustment` and `starting balance` rows, and pairs that move a balance from one budget period to the next.
4. Match on exact amount and date, using code if you can. Then match what is left on exact amount within a few days.
5. Match each row only once. Two equal amounts on one day need two partners.

## Differences that are usually harmless

- **Payments** often post at the card company 1 to 3 days after Nuggets records them. Match them by amount.
- **The last few days of an export** can include pending charges that the bank feed hasn't sent. Don't enter them by hand. They will import, and you would have duplicates.
- **A month-end balance** can look far off on that one day because of a pair that moves the balance into the next period. The pair nets to zero.
- **Tips, fuel and hotel holds** can settle at a different amount from the pending charge.

## Explain what is left

Sort the leftovers into groups:

- **On the statement, not in Nuggets**: a gap in the import, or an account that isn't synced.
- **In Nuggets, not on the statement**: entered by hand, a duplicate, or on the wrong account.
- **Same transaction, different amount.**

Add up each group and show that together they equal the difference. A gap equal to one transaction suggests it is missing or extra. A gap of twice a transaction suggests its sign is wrong.

## Fix only with approval

Show the list first, then make the changes the user approves:

- **Missing from an account with no bank feed, or older than the feed covers**: `create_transactions` with `dryRun: true`, then for real. Give every row an `externalTransactionId` from the statement so that a second run skips it. A refund on a card can't be entered this way: an `expense` is always saved as a charge, and a card takes no `income`. Report it.
- **Missing from a synced account**: wait for the next sync before adding anything recent.
- **Duplicate**: ask which copy to keep. If the bank's copy is deleted, the next sync links to the hand-entered one when the amounts match and the dates are close; otherwise the bank's copy comes back. Deleting one side of a transfer deletes the other. `delete_transaction` can't be undone.
- **Unexplained remainder**: report it. Use `adjust_account_balance` only if the user asks for it knowing the amount is unexplained.

A transaction in a closed period can't be changed. Report it instead.

## Report

Give both balances and their dates, the difference, what explains each part, what you fixed, and what is still open. If everything matched, say how many transactions you checked and over which dates.
