---
name: manage-bills-and-envelopes
description: Work with recurring bills and savings envelopes in Nuggets. Use when asked which bills are coming up or unpaid, whether enough is set aside for a yearly bill, why an envelope is short, or to add a bill, change a budgeted amount or plan savings toward a date.
---

# Manage bills and envelopes

Goal: say which bills are really due, and whether the money set aside will cover them. Change plans only when the user asks.

## How items work

`list_budget_items` returns a lot of data. If you can run code, keep `name`, `uuid`, `instructions`, `isbill`, `rollover`, `type`, `subtype`, `default_budget_amount` and the `recurring_` and `rollover_target_` fields. Three common shapes:

- **Monthly bill**: `isbill` true, `rollover` false, frequency 1. It starts fresh each month.
- **Yearly or occasional bill**: `isbill` true, `rollover` true, frequency 12 or similar. A part is set aside each month and builds up.
- **Envelope**: `rollover` true and not a bill, such as gifts or car repairs. What isn't spent carries over.

`recurring_payment_frequency` is in months. It can be filled in on items that aren't bills, so check `isbill` first.

What is in an envelope now is `calculated_remaining` in `list_budget_period_items` for the current period, not that month's budget.

## Which bills are due?

`recurring_next_payment_date` is where the bill's schedule starts, not its next due date. Nuggets never moves it after a payment. The bill is due on that date and every `recurring_payment_frequency` months after it, on the same day of the month (or the month's last day, if it is shorter). So a date in the past is normal: **don't call a bill overdue because of it, and don't "correct" it.**

1. `list_bill_due_dates` gives a month's due dates, each with its status, what is expected and what was paid. Look at last month and this one, and next month if the user asks what is coming.
2. `overdue` means no payment was matched to it. `unplaced` lists payments in a bill that no due date took: one of them may be the payment. Months before the ledger tracked bills have no due dates.
3. A payment within 10 days of a due date pays it. If payments keep landing further away than that, the schedule itself may be wrong: tell the user what you see.
4. If a due date is overdue, look for a payment filed elsewhere: search by `merchantUuid`, or by the amount and dates. It may also be one part of a split, which `list_transactions` leaves out: check `split_children` in `get_transaction` for rows near the due date with `is_split_parent`. Also check that the account's import is current.
5. Only then report it as unpaid, and say what you checked. Some bills are paid from accounts that Nuggets doesn't track.

`resolve_bill_due_date` skips a due date, marks it paid by hand, or undoes either. Use it only on what the user tells you: a bill you can't find a payment for is not one to skip.

If `recurring_amount_varies` is true, use recent payments as the estimate and give a range.

## Is enough set aside?

For each rollover bill:

- **Needed each month** = (next bill − `calculated_remaining`) ÷ months left before it is due.
- `calculated_remaining` already includes this month's amount, so count only the months after this one. If the bill is due this month, there are none: what is short is the bill − `calculated_remaining`.
- Compare that with `default_budget_amount`.

Use what was last paid, not only `recurring_payment_amount`: prices rise. Common problems are a monthly amount times the frequency that is less than the bill, a bill due before the envelope can fill, and a `rollover_target_amount` that holds the monthly amount by mistake.

List the short ones by due date, with the amount short. If one envelope is short and another has more than it needs, you can point that out, but moving money is the user's choice.

## Change a plan

Be clear which one the user wants:

- **This month only**: `set_budget_period_item_budget`, with the row's `uuid` from `list_budget_period_items`.
- **From now on**: `update_budget_item` with `default_budget_amount`. It applies only to periods created later. Periods that already exist keep their amounts, so change those too if the user wants them to match.

If the bill pays a loan (`list_loans` names each loan's bill), its default amount is the loan's payment, so changing it moves the payoff date. `try_loan_payments` shows by how much without saving anything.

If the bill's **date or frequency** is wrong, `update_budget_item` changes the schedule: set `recurring_next_payment_date` to the day the money is taken. Unpaid due dates ahead that are off the new schedule go. Ones gone by stay and come back in `unpaid_due_dates`. Ask the user whether each was missed or was never due, and skip only those never due.

Budget amounts are positive for income and for spending. Closed periods can't change.

For a **new bill**, check first that no similar item exists. Agree on the name, amount, frequency, next date and whether it should roll over. Then `create_budget_item`, following its description for the shape you need. `BUDGET_ITEM_DEFINITION_LOCKED` means an item with history can't change its type or rollover. Tell the user the choice is to keep it or start a new item.

## Savings goals

Goals (`list_goals`, `get_goal`) are separate from envelopes. A goal follows account balances, and an envelope follows a budget item. Read the goal's `instructions`. A target date may already have passed, and a drop in the history can be the planned purchase rather than a loss. Say when the plan gets there from `plannedContributionDate`, and don't invent a date when it is null.

Money set aside in a savings account is recorded as a `savings move`, not as spending. The later purchase is the expense.

## Report

Start with what needs action soon: unpaid bills, then envelopes that will be short, with dates and amounts. Then list bill amounts that no longer match recent payments, and offer to correct them as a batch.
