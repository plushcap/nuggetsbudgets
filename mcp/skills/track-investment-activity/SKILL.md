---
name: track-investment-activity
description: Sort an investment account's transactions into contributions, fees, dividends, exchanges and transfers in Nuggets, record which part of a 401(k) or IRA they belong to, and import a provider's transaction history. Use when asked what went into or came out of an investment account, about 401(k) contributions, employer match, Roth or pre-tax money, investment fees, or to import a retirement plan's history file.
---

# Track investment activity

Goal: every transaction of an investment account says what it is, and a retirement account's also says which part of the plan it belongs to, so that `get_investment_activity_report` and `get_fees_summary` are right.

Nuggets works out most types from the bank's wording each time it is asked, and saves only what a person says. Your answers are saved as the user's own, so set one only from what the user or a statement says.

## The two fields

- **Activity type** (`kind`): what the row is. Each kind belongs to one group: money in, money out, earnings, costs or internal moves. The group follows from the kind, so you never choose it.
- **Source**: which part of a retirement account the money is in, such as pre-tax, Roth, after-tax or employer match. Other accounts have none. A contribution whose source is an employer match is shown as Employer match.

Neither changes an amount, the balance or the budget. One thing reaches the taxes: calling a payment in a taxable account a dividend, or not one, changes the dividends the tax estimate counts. The rest of the taxes go by a separate tax type: see the `track-dividends` skill.

## Easily confused

| Row | Type |
|---|---|
| Money from pay, or from the user's bank account | `contribution` |
| Money from another retirement plan | `rollover` |
| Money from the user's own account at another broker | `transfer` |
| After-tax money moved to Roth inside the plan | `roth_conversion`, on both rows. It isn't new money, so it is never a contribution |
| One fund swapped for another | `exchange`, on both rows |
| Shares bought with a dividend that day | `dividend_reinvestment`. The money in is the `dividend` |
| A "dividend" of shares for no money | `stock_split` |
| Tax taken out of a stock vest | `tax_withheld`. It is already on the paystub |
| Market gains and losses, brought in line with the bank | `balance_adjustment` |

## Sort an account's rows

1. `get_investment_activity_report` for the account. Rows with `kind` null have no type, and `sign_unusual` counts rows whose money goes the wrong way for their type.
2. `list_transactions` with `activity: "none"`, then with `activity: "sign"`.
3. Ask the user about each wording once, giving an example and how many rows have it. Then `set_transaction_activity` with `sameWording: true` settles the others in that account that say the same, now and later. Leave it out when the wording covers different things, such as only a fund's name.
4. For a wrong sign, check a statement. If the bank's sign is wrong, set `amount` to the right figure: the reports count it, and the transaction and balance stay as the bank has them.

A row whose `set_by` is `person` already has an answer. If it looks wrong, say why and let the user decide.

## Import a provider's history

In the app, Investments › Activity report › Import reads a Fidelity NetBenefits file. For another provider's file, or when asked to do it yourself:

1. Read the whole file, and account for every column and every type of row before you map any. Tell the user what you will leave out.
2. Map each row to a `kind`, `source`, `investment`, signed `shares` and signed `amount`. Keep the provider's words in `description`. Look out for conversions and splits, which files often call transfers and dividends.
3. `import_investment_activity` with `dryRun: true`. Show the user what is matched, what would be added, and `unmatched`: contributions the bank brought in that fit no row of the file.
4. `keepBalance` stays true for an account whose balance follows the bank: the balance already holds this money, so each added row gets an opposite adjustment, which follows it. Set it false only for an account whose balance comes from its own transactions.
5. Once the user says yes, send the same rows without `dryRun`. Sending them again adds nothing, as long as their text is the same. Do it once the bank has posted what the file had first: those rows then match the bank's, instead of counting twice.
6. Check it: the report's `shares`, by investment and source, should equal the provider's statement for `endDate`. If they don't, a row is missing or has the wrong sign.

An import never moves a closed month's budget, because its rows are under no budget period.

## Report

Give contributions by source, what the employer put in, fees, and earnings, for the years asked. Say how many rows still have no type. Market growth isn't here: it isn't a transaction.
