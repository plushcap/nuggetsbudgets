---
name: record-stock-grants
description: Record stock grants (RSUs) and their vesting in Nuggets from a grant agreement, a stock plan page or a vest confirmation, and link each vest to its paystub. Use when given a grant document, when shares have vested, when someone leaves a job with unvested stock, or when asked what is still to vest.
---

# Record stock grants

Goal: each grant is in Nuggets once, with its whole vesting schedule as printed, and each vest that has happened says what it was worth and which paystub shows it.

The rule that matters most: **shares that haven't vested aren't the household's.** They can be lost with the job. Never add them to an account, a holding or net worth, and call their value an estimate every time you give it.

## Read the document

Three kinds arrive, and none has everything:

| Document | What it has |
|---|---|
| Grant agreement or award notice | The grant date, the shares granted, the grant number, the schedule |
| Stock plan page or statement | Every grant with the shares vested and still to vest, often as of a day |
| Vest or release confirmation | One vest: its day, shares, price a share, shares withheld for tax, shares delivered |

Look for these:

- **Shares, not dollars.** An offer letter often promises an amount of money. The grant is the number of shares it became. If a document gives only dollars, ask.
- **The grant date, not the start date or the acceptance date.** The schedule may count from another day, the vesting start date.
- **The schedule as days and share counts.** If it prints only percentages, work the shares out, check that they add up to the grant, and show the user before you save.
- **A stock split.** Shares on a document from before a split are the old shares. Compare with a newer statement, and record the shares as they are now.
- **The kind of award.** This is for shares given at vesting. A stock option has a price to pay and an expiry date, and an employee purchase plan is bought from pay: don't record either as a grant.

Don't write the participant's Social Security number or home address anywhere.

## Record a grant

1. `list_stock_grants`. The grant may be there: match the grant number, or the employer, day and shares.
2. Find the person with `list_household_people`, the employer with `list_employers`, and the stock with `list_securities` by its ticker. Ask before you create an employer.
3. `create_stock_grant` with every vest, past ones too.
4. Compare the answer with the document: the shares granted, the number of vests, the first and last day. `unscheduled_shares` above 0 means the vests don't cover the grant. Find the missing vest or say so.
5. Attach the document with `attach_stock_grant_document`. If it is in the library already, use `link_document` with `kind: "stock_grant"`.

On `GRANT_NUMBER_TAKEN`, open the grant it names and compare. Don't make a second one with a changed number.

To correct a grant, start from `get_stock_grant` and send it all back with `update_stock_grant`, each vest with its `uuid`. A vest you leave out is deleted, with what was recorded on it.

## Record a vest that has happened

A vest whose day has come counts as vested by itself. Add what happened, with `record_stock_vest`:

- **`price_per_share`**: what the employer valued the share at, from the confirmation or the paystub. It is what the tax is worked out from, so a market close from that day is not good enough.
- **`shares_withheld`**: the shares kept back for tax, as a count. Vested less withheld must be the shares delivered. If the employer sold shares instead, or took the tax in cash, enter 0 withheld and say so.
- **`paycheck_uuid`**: the paystub that shows the vest. It is often a stub of its own with a net pay of zero, and can come days or weeks after the vest. Match the amount, not only the day: shares × price should be close to its stock line. Two vests on one day can share a stub.
- **`holding_event_uuid`**: the event that brought the shares into the brokerage account. If there is none, see the `record-investments` skill. Only the delivered shares go in, at the vest price.

The answer offers paychecks and investment events near the day. They are suggestions, so check each one.

If the stub isn't in Nuggets, import it with the `import-paycheck` skill. Its stock line must be in a paycheck category that counts as stock vest pay. Under regular pay, it raises the salary the retirement plan and the tax estimate expect.

## When a job ends

`set_stock_grant_last_day` marks every later vest forfeited and keeps it for the history. Use it only when the user says the job has ended or has an end date, and first read the agreement: some keep vesting after retirement, disability or death. Never delete the vests. To try out a layoff, use a retirement scenario (the `plan-retirement` skill).

## Look for these when you review

- A vest whose day has passed, with no `price_per_share` or no `paycheck`.
- A paystub with a stock line that no vest names.
- Delivered shares that don't match the brokerage account's events.
- A price that is far from the stock's own that week. It may be from before a split.

## Report

Give the shares vested and still to vest, the next vest and its estimated value, what you recorded, and what is missing. Say that what is withheld at a vest is often less than the tax it brings: `get_tax_filing` estimates the gap for the year. This isn't tax advice.
