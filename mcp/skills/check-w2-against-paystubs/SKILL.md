---
name: check-w2-against-paystubs
description: Record a W-2 or W-2c in Nuggets, compare it with the year's paystubs, and get a pay year ready to close. Use when the user has a W-2, asks why a W-2 and their paystubs differ, or asks whether a pay year is complete in Nuggets.
---

# Check a W-2 against the paystubs

Goal: the W-2 is recorded exactly as printed, and each difference from the paystubs has a cause or is listed as open. Never change a paystub or a W-2 just to make the two agree.

## Record the W-2

1. Read the document. If it is already in Nuggets, use `list_documents` and `read_document`.
2. `list_w2s` for the person and year. It may be recorded already.
3. Find the person with `list_household_people`, and the employer with `list_employers`. Match the employer by the EIN in box b first, because the printed name can be a payroll company's. Ask before you create an employer.
4. `create_w2`, with every amount as printed. Leave blank boxes out. Copy box 12 codes, box 14 labels and each state row exactly.
5. `attach_w2_document`, or `link_document` if the file is already in Nuggets.
6. `get_w2`, and compare every box with the document.

**Never enter the Social Security number, home address or employee's name**, including in notes.

If you can't read a box, ask. A wrong W-2 makes every later comparison wrong.

- **`W2_ALREADY_RECORDED`**: open it with `get_w2`. If the figures differ from the document, show the user and correct it with `update_w2`. Don't add another.
- **A second W-2 from the same employer for the same year**: set `sequence` to 2.
- **A W-2c**: use `update_w2` with `corrected: true`. It replaces everything, so start from `get_w2` and send all boxes and lines, changed or not.

## Compare

`get_pay_year` with the person and year. In each row, `difference` is the W-2 minus the paystubs. First check that the stubs are complete: compare `paycheck_count` with the number of paydays, plus bonuses and stock vests. If only a few stubs are entered, every box will differ, and the only finding is that stubs are missing.

With complete stubs, look at the pattern:

| Pattern | Likely cause |
|---|---|
| The W-2 is higher in many boxes, by amounts that fit one paycheck | A missing stub |
| Boxes 1 and 5 are higher by the same amount, and the taxes match | A taxable benefit or earning that isn't on the stubs entered |
| Box 1 differs and box 5 matches | A retirement deduction filed under the wrong kind, such as Roth as traditional |
| The stubs are higher by the amount of one paycheck | A stub entered twice |
| The stubs show more tax than the W-2 | A tax refund or credit line that is missing or has the wrong sign |
| One box is off by the same amount another is off the other way | A line in the wrong paycheck category |
| A difference of cents | Rounding |

Two differences are normal. Box 3 stops at the yearly Social Security wage limit (`capped_at`). Gross pay on the stubs is usually higher than box 5, because some benefits come out before tax.

To find the cause, use `get_paycheck_summary` for the year, then `get_paycheck` on the pay dates that look wrong. Compare the last stub's year-to-date amounts with the W-2: if they agree, the W-2 is probably right and an entry in Nuggets is off.

## Fix with approval

Show the cause and the evidence. Then import the missing stub, or correct a line with `replace_paycheck_line_items`. It replaces every line, so start from `get_paycheck` and send them all. Changing a rule affects only later imports, never the lines already saved. Changing a category can affect many paychecks, so say how many before you do.

If the W-2 itself looks wrong, tell the user which box and why. Only the employer can correct it, with a W-2c.

## Closing the year

`get_pay_year` lists `checks`. Those with `blocks_close` must pass. Box differences don't block, but the user should know about them. There is no tool that closes or reopens a pay year. A person does that in the app. On `PAY_YEAR_CLOSED`, stop and tell the user which year. An admin can reopen it.

## Report

Say what you recorded, which boxes match, each difference with its cause or "unexplained", what you fixed, and whether the year is ready to close. This checks records. It isn't tax advice.
