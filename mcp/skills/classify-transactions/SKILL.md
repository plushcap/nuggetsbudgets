---
name: classify-transactions
description: Classify Nuggets transactions by giving each one the right budget item, budget period and merchant, splitting mixed purchases and flagging unclear ones. Use when asked to categorize, review, clear or work through transactions, tasks or the "needs review" queue in Nuggets, including scheduled runs.
---

# Classify transactions

Goal: every transaction ends with the right budget item, budget period and merchant, or with a clear question for a person. A wrong guess marked "reviewed" is worse than an open item, because nobody looks at it again.

## Know which mode you are in

- **A person is present**: group similar transactions and show the batch as a table before writing: date, merchant, amount, proposed budget item, merchant change. Write after they agree.
- **Unattended or scheduled**: act on what is clear, open a question for what is not, and report at the end. Don't stop to ask.

In both modes, stay within the scope you were given. `assigned_to` shows whose transaction it is. If you were asked to do one person's queue, leave the others.

## 1. Load the rules

1. `list_budget_periods` with `openOnly: true`.
2. `list_budget_items`. Read each item's `instructions`: they are the source of truth for what belongs there. Skip archived items.
3. `list_tags`. Note any tag that marks agent work (such as "Agent") and any that asks for a person's review (such as "Needs Human Review").
4. `get_chat_inbox`. If people have answered earlier questions, act on those answers first, then reply in each conversation. Close the ones an agent started once they are done, never one a person started.

## 2. Pull the queue

`list_tasks` returns everything with `review_status` "needs review". Page until you have `pagination.total`.

A row may already have a budget item. **Treat it as a suggestion, not an answer.** The import often fills it from the merchant's history. `get_transaction` shows how it was chosen in `budget_matching_method` and `budget_matching_confidence`. For a merchant that sells many kinds of things, the suggestion is often wrong.

`get_transaction` also has fields the queue leaves out: `notes`, `import_payee`, `external_transaction_id` and `external_link`. Check them whenever the row alone doesn't settle the question.

Skip rows that already have an open question. `list_conversations` with `recordType: "transaction"` and `recordUuid` shows a transaction's conversations.

## 3. Decide

Work through these in order:

1. **Is it spending or income at all?** Card payments and moves between the household's own accounts are not. They take no budget item. When you are sure, mark them reviewed with `bulk_classify`, sending `budgetItemId: null` with `reviewStatus`, because the import may have filled one in. If one's type is `expense` or `income`, tell the user: it should be a `payment` or a `transfer`. A savings move is the exception: see the special cases below. Investment activity, such as reinvested dividends, usually has none either. Check the account's `instructions`.
2. **Who is the merchant?** Match the real business. If the merchant name is messy or a duplicate, fix that too.
3. **Does one budget item clearly fit?** Compare with the `instructions`, then with how the same merchant was filed before (`list_transactions` with `merchantUuid`). If one item fits, classify it.
4. **Does it cover several budget items?** Split it.
5. **Still unsure?** Flag it. Don't guess.

Watch for context that changes the answer: a work trip, a vacation, a known project, or a gift season. A restaurant charge in another city during a work trip may be a work expense, not dining out. Look at nearby charges, such as flights, hotels and rides.

Merchants that sell everything (Amazon, Target, Walmart, Costco, DoorDash) are decided per transaction from what was bought. `get_transaction_order` answers that when the household keeps the store's orders.

Read [references/special-cases.md](references/special-cases.md) for online orders, splits, refunds, reimbursements, gifts and savings.

## 4. Write

- **One transaction, confident**: `accept_task` with `budgetItemId`, `budgetPeriodId` and `merchantId`. It classifies and marks reviewed in one call.
- **Classified, but a person will review**: `classify_transaction`. It leaves the review status alone. Use it when the user wants to do their own reviewing.
- **Many with the same answer**: `bulk_classify` with `reviewStatus`. It doesn't change the merchant. If any one is in a closed period, none change.
- **Mixed purchase**: `split_transaction_by_order` when its order is linked, else `split_transaction`.

Give the period along with the budget item. Normally it is the open period that contains the transaction date. Keep the period the import assigned unless it is wrong.

These calls take numeric ids. `split_transaction` takes uuids.

Then add the agent tag, if the ledger has one, to every transaction you changed. `accept_task` and `bulk_classify` can't add tags, so call `add_tag_to_transaction` after them. `classify_transaction` accepts `tagUuids`. For a split, tag the children through `tagUuids` on each split.

## 5. Flag what is unclear

1. Leave the transaction in "needs review".
2. Add the ledger's human-review tag, if it has one.
3. Check `list_conversations` for the transaction. If a question is already open, don't open a second one.
4. `start_conversation` with `kind: "question"` and the transaction in `links`. In `body`, give the merchant, date and amount, the real budget items you were choosing between, and which you would pick and why, so that a thumbs up is an answer. Put an order's items in a `card`. Ask about transactions that need the same decision together.

A good question: "$42.10 at Example Outfitters on June 3. The order isn't itemized. Is this Clothing or Gifts?" A poor one: "Please review."

## 6. Offer rules that save work next time

- **Merchant rule**: only if the import didn't link the right merchant by itself. See `create_merchant_rule`.
- **Budget rule**: when a merchant always goes to one budget item, use `create_budget_matching_rule` with `method: "merchant_exact"` and `merchantUuid`. Check `list_budget_matching_rules` first so you don't add a duplicate.
- **Never** make a budget rule for a merchant that sells many kinds of things.

Suggest rules to a person who is present. Unattended, create them only if you were told you may.

## 7. Learn from a correction

When a person says a classification was wrong, fix the transaction, then what caused it:

- **The budget item's scope was unclear**: improve its `instructions` with `update_budget_item`. This replaces the whole field, so start from the current text and change as little as you can.
- **A rule caused it**: correct it with `update_merchant_rule` or `update_budget_matching_rule`, which can also turn a budget rule off (`isActive: false`).
- **It was a one-off**: change nothing else.

An answer about one transaction settles that one. Don't apply it to others unless the person says so. Quote any new wording when you reply. If your access level is too low, give the user the wording you suggest.

## 8. Report

Give the counts, then list what you filed by budget item, what you split, what you flagged with the question for each, and what you left alone and why. With nobody present, that is the run you log with `log_run`: the counts in `summary`, every transaction you filed or split in `records`, and the questions in `conversationUuids`.
