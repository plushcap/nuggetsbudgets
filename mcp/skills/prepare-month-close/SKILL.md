---
name: prepare-month-close
description: Get a Nuggets budget period ready to close and list what still blocks it. Use at the end of a month, when asked to close or wrap up a month in Nuggets, or to check that a past month's budget is finished.
---

# Prepare a month for closing

Goal: a period with nothing left to decide, and a short list for the person who closes it. No tool closes a period. A person does that on the Close-Out page, and it makes the month read-only, so problems need finding first.

## Pick the period

`list_budget_periods`. Periods close oldest first. If an earlier one is still open, `close_first` names it: start there, or tell the user. Check that the period has ended. If it hasn't, you can still do the checks, but call the result a preview.

## Wait for the bank

Card charges can post several days after the month ends. For each account that syncs, check `import_last_sync`, `import_balance_date` and `import_last_error_code` in `list_accounts`. If the import is failing or stops before the period's last days, say that it is too early to close. Look at the first few days of the next month too, for charges that belong to this one.

## Run the checks

1. **Queue**: `list_tasks` has nothing left from this period. A part of a split transaction that still needs review blocks the close too, and is listed as a row of its own (`split_of` names the charge) unless the charge itself is listed. If a listed charge is split, some of its parts may be filed under this period even when the charge isn't: check `budget_period_id` and `review_status` on its `split_children` in `get_transaction`.
2. **Unfiled transactions**: `list_transactions` over the period's dates. Look for rows with no budget item, no period or no merchant. Transfers, payments, balance adjustments and split parents normally have no budget item.
3. **Wrong period**: rows dated in the month but filed in another, and the reverse. Some are on purpose, such as pay received on the last day for the next month. Read the item's `instructions` before you call it an error.
4. **Open questions**: `list_conversations` with `view: "open"` for questions about this month's transactions that nobody has answered.
5. **Income**: the expected paychecks arrived and are filed.
6. **Bills**: each monthly bill was paid. Confirm with its transactions, split parts included. `recurring_next_payment_date` is where its schedule starts, and doesn't move when it is paid.
7. **Duplicates**: the same amount, merchant and account within a few days. Ask, because two equal purchases can be real.
8. **Refunds and reimbursements**: money expected back that hasn't arrived. It doesn't have to block the close, but the user should know which month it will land in.
9. **Balances**: for each account, compare `calculated_balance` with `import_balance`, and explain any difference.
10. **Overspent items**: a `Monthly` expense or an `Envelope` with `calculated_remaining` below zero blocks the close, by a cent or more. The person decides how to cover it.
11. **Envelope accounts**: if any account has `is_envelope_account` set, the close needs those accounts to hold what the envelopes say, to the cent. No tool makes that comparison, so ask the user to check Reconcile envelopes on the Close-Out page.

Get every page, and check `pagination.total`.

## Accounts that must reach zero

An account with `require_zero_balance` set has to net to zero for the period. A balance left over is usually moved to the next month from the Close-Out page. That creates a pair of `transfer` rows with the merchant "Budget Period Transfer", one on the last day of the month and one on the first day of the next. They are part of closing. Don't delete, recategorize or report them as errors.

If the period's total doesn't match the account's, look for a split parent with no budget period. The parent still counts on the account, so it needs a period even though its parts carry the budget items.

A balance left over can also mean something real, such as a card payment that didn't cover the month's charges. Explain it before the user moves it.

## Look at the result

`list_budget_period_items` gives `totals` and `subtotals`, the same figures the Close-Out page shows. Note the items that went over, the largest differences from plan, and rollover items that carry a negative balance into the next month. An envelope can spend more than its monthly budget and still be fine if its carried balance covers it, so check `calculated_remaining`.

Also check that the next period exists and that its planned amounts look right.

## Fix or hand over

File what is clear, following the user's rules, and group the rest into a few questions. Get approval for a batch before you write it. Never enter an adjustment to force a zero.

After the close, that month's amounts, dates, filing and review status can't change. Notes, assignee, links, tags and documents still can. If a write returns `BUDGET_PERIOD_CLOSED`, don't retry it or file the transaction in another month.

## Report

Say first whether the month is ready to close, as far as the tools can show. The Close-Out page makes the final checks. Then list:

- What blocks it, with the date, merchant and amount of each item.
- What you fixed.
- What to know but needn't fix, such as refunds still expected.
- The month in brief: income, spending, and the items furthest from plan.

If it is ready, tell the user to close it on the Close-Out page.
