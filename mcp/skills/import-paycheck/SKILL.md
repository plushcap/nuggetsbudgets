---
name: import-paycheck
description: Record a paystub in Nuggets as one paycheck with every earning, tax and deduction, then attach the stub and link the bank deposit. Use when given a pay stub, bonus check or stock-vest stub to import, log or record in Nuggets.
---

# Import a paycheck

One stub becomes one paycheck record: a header (dates, gross, net) and one line item for each line on the stub. Paychecks are separate from the budget, so don't create transactions, merchants or budget items for them.

The rule that matters most: **numbers that don't add up are never written.** If something is off, stop and show it. Never add a line to make it balance.

## 1. Read the stub

For this pay period, collect:

- Pay date, period start and end, gross pay, net pay, and the check or advice number.
- Every earning, tax and deduction: its label exactly as printed, its amount, its year-to-date amount, and hours and rate where shown.

Take care with these:

- Skip lines with no amount this period.
- Skip the direct-deposit lines. They show where net pay went and are not deductions.
- Keep both halves of imputed or non-cash pay: the earning and the matching deduction.
- A refund printed among the deductions is positive.
- If the file is a scan, read the image itself. Don't trust its text layer.
- If you can't read a figure, ask. Don't work it out from the others.

## 2. Find the person and employer

`list_household_people` and `list_employers`. If the employer isn't there, confirm the name with the user, then `create_employer`.

## 3. Check it isn't already there

`list_paychecks` with the person, the employer and the pay date. If one has the same gross and net, stop and say so. A second, different check on the same day, such as a bonus, is fine: give it `sequence: 2`.

## 4. File each line under a category

1. `list_paycheck_category_rules` for the employer. If the label has a rule, use its category.
2. Otherwise, look in `list_paycheck_categories`. Use a category, never a group.
3. If a label has no rule, ask the user which category it belongs in, and offer your best match. The first paycheck to use a label creates the rule that later imports follow, so a guess would repeat itself.

A rule matches the label only, not the sign. If a stub prints one label twice, once added and once taken off, the rule fits only one of them. File the other by what it is.

Each group has an effect that decides the arithmetic:

- `adds_to_gross`: earnings, positive. Only these take hours and rate.
- `comes_off_net`: taxes and deductions, negative.
- `no_effect`: what the employer pays on top, such as a retirement match, positive. It counts in neither total.

Year-to-date amounts take the same sign as the amount.

## 5. Check the arithmetic

With code if you can, to the cent:

- Lines that add to gross = gross pay.
- Gross pay + lines that come off net = net pay.

If either fails, look for a line you missed, a direct-deposit line you included, or a wrong sign. If it still fails, stop and show the user the lines and the difference.

Net pay can be zero, for example on a stock-vest stub.

## 6. Find the deposit

`list_transactions` on the account where pay arrives, from about 3 days before the pay date to 5 days after. The deposit equals net pay, or several deposits add up to it. Don't change those transactions.

If it hasn't arrived yet, carry on without it. Link it later: `list_paychecks` with `unlinked: true`, then `link_paycheck_deposits` with every deposit of that paycheck, because the call replaces the whole list.

## 7. Save

`create_paychecks` with the header, `line_items`, and `deposit_transaction_uuids` if you found the deposit. Put the check or advice number in `notes`.

- `created`: done.
- `exists`: it was already there and nothing changed.
- `refused` with `PAYCHECK_TOTALS_MISMATCH`: compare `expected_gross_pay` and `expected_net_pay` with the stub to find the wrong line.
- `refused` with `PAY_YEAR_CLOSED`: tell the user which year is closed. Don't retry.

Running it again is safe, because a repeat answers `exists`.

Then attach the stub with `attach_paycheck_document` (5 MB at most). If it is already in the document library, use `link_document` with `kind: "paycheck"`.

For a stock-vest stub, look in `list_stock_grants` for the vest on that day. If there is one, offer to record its price and the shares withheld, and to link this paycheck, with `record_stock_vest`.

## 8. Verify and report

`get_paycheck`. Check gross, net, the number of lines, the attachment, and that `deposits_total` equals net pay.

Report the pay date, gross, net, the total for each group, whether the deposit is linked, and any label the user had to classify.
