---
name: clean-up-merchants
description: Keep the Nuggets merchant list clean by renaming messy imported names, merging duplicates and adding matching rules so future imports link correctly. Use when asked to tidy, rename, merge or deduplicate merchants, or to set up merchant matching rules in Nuggets.
---

# Clean up merchants

Goal: one merchant for each real business, with a name a person would recognize. Merging can't be undone, so spend your care there.

## Find what needs work

- `search_merchants` with a short, distinctive word from the name. A whole bank string rarely matches.
- `list_merchants` shows transaction and rule counts, 100 a page at most. `lite: true` is faster but leaves the counts out.

Signs of a messy name: a store number, a city or state, a phone number, a processor prefix such as `SQ *` or `TST*`, all capitals, or a word cut off. For example, "SQ *EXAMPLE CAFE 0042 SPRINGFIELD" should be "Example Cafe".

## Choose the smallest fix

1. **The business already has a clean merchant**: move the transactions to it (`classify_transaction` with `merchantId`, one at a time; `bulk_classify` doesn't change merchants), or merge if the messy one is plainly a duplicate.
2. **The messy merchant is the only one**: rename it with `update_merchant`. Its history and rules stay.
3. **There is no merchant yet**: `create_merchant` with the clean name.

If you can't tell which business a name refers to, leave it and say so. Look at the transactions behind it before you give up: amounts, dates and accounts often settle it.

## Merge duplicates

`merge_merchants` moves everything from the source to the target, then **deletes the source for good**. It needs access level 4.

Before merging, be sure of both of these:

- **It is the same business.** Two locations of one shop: yes. Two services of one company: usually no. A marketplace, its subscription and its grocery store are different kinds of spending and should stay apart, even though the names start alike. Merchants that share a processor prefix are not related.
- **You chose the right survivor.** Keep the one with the history and the rules (`list_merchants` counts and `list_merchant_rules`), even when the other has the better name.

Then:

1. `get_merchant` on both, and read their `instructions` and `notes`. Copy anything worth keeping onto the target.
2. Show the user the pairs, source → target, with their transaction counts. Merge once they agree. In an unattended run, propose the pairs in Agent Chat (`start_conversation` with `kind: "question"`) and merge only after a person says yes.
3. `merge_merchants` with `sourceUuid` (deleted) and `targetUuid` (kept). Check the direction twice.
4. If the target needs the cleaner name, rename it with `update_merchant` after the merge. Names must be unique, so the name isn't free until the duplicate is gone.

## Add merchant matching rules

A rule links future imports to the merchant. Many merchants don't need one: when the bank feed's payee is exactly the merchant's name, Nuggets links it without a rule.

1. `get_transaction` on an example. If `import_payee` is set, rules are tested against it. If it is empty, they are tested against the bank description. Write the rule for the one that will be used.
2. `list_merchant_rules`, so you don't add a duplicate.
3. `create_merchant_rule` with `method: "contains"` and a short, stable part of the text. Leave out store numbers, cities and dates. Avoid `exact`, which breaks on small variations.
4. Check that the text can't match another business. "SHELL" also matches "SHELLY'S BAKERY". Punctuation counts too.
5. `test_merchant_rules` lists the existing transactions that match. If any are wrong, fix the rule with `update_merchant_rule`.
6. To link the correct matches now, call `apply_merchant_rules` with only those transaction ids. This changes past transactions, so show the user the count first.

## Merchants that always mean one budget item

Offer a budget rule: `create_budget_matching_rule` with `method: "merchant_exact"`, `merchantUuid` and `budgetItemUuid`. Check `list_budget_matching_rules` first. Never make one for a merchant that sells many kinds of things, such as Amazon, Target, Walmart, Costco or DoorDash.

## Report

List the renames (old → new), merges (source → target), new rules and what each one matches, and the names you couldn't identify.
