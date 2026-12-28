---
name: prepare-tax-filing
description: Keep a tax year in Nuggets complete - which forms are still missing, what was filed, paid and refunded, and what the estimate says is owed. Use when asked about taxes for a year, tax forms, a tax return, estimated or quarterly payments, a refund, or how much to set aside for taxes.
---

# Prepare a tax filing

Goal: the year in Nuggets has every form, payment and return it should, and the estimate rests on figures you can name. Nuggets doesn't prepare or send a return, and this isn't tax advice: say so once whenever you give an estimate.

**Never enter a Social Security number, a bank account number or a home address**, including in notes and file names.

## Open the year

`list_tax_filings`. The estimate covers two years: the one not filed yet and the next. If the year isn't there, offer to begin it with `create_tax_filing` from the `defaults` the list answers. Confirm the filing status, the state and the number of children first, because they change the estimate more than most figures do.

`get_tax_filing` then has it all: `forms`, `returns`, `payments`, `estimate` and `suggested_documents`.

## Find what is missing

`forms` is worked out from the year's paychecks, accounts and loans, so it can miss some and expect some that never come.

1. Go through `suggested_documents`. Read each with `read_document`, check the **tax year printed on it** and whose it is, and put it on the year with `link_document` and `kind: "tax_filing"`. A 2026 form arrives in 2027, so the day it was uploaded says little.
2. `list_documents` with `linked: false` finds others not on any record yet.
3. Mark each form you have with `mark_tax_form`. A W-2 is marked by recording it: see the `check-w2-against-paystubs` skill. A form listed twice, or added for the wrong year, is taken off with `remove_tax_form` when it was added by hand.
4. Ask about what the records can't show: a job, account or loan that isn't in Nuggets, health insurance forms, childcare, tuition, and forms from a partnership or trust, which come latest.

When the forms arrive:

- Most W-2s and bank forms are due by the end of January.
- A brokerage's combined 1099 is due in mid-February, and corrected ones often follow. If two are there for one account, use the later one, and say so.
- An account that earned very little interest may send no form. The interest still counts. Mark the form `not_needed` only when the user or the bank says so.

## Check the figures

In `estimate`, each of the `lines` has a `source`:

- `entered`: typed for the year. `instead_of` is what the records come to. If the two are far apart, find out why.
- `records`: worked out from Nuggets.
- `last_year`: carried over. Confirm it still holds.
- `none`: counted as 0. Check that 0 is true, not only unknown: interest, dividends, gains and gifts are often just not recorded.

Dividends come from the investment accounts' own transactions, or from a 1099-DIV once it is recorded. `get_dividend_year` shows them and what still needs an answer: see the `track-dividends` skill.

Interest, charitable gifts and property or vehicle taxes come from the transactions marked with that tax type (`set_transaction_tax_type`). Ask the user which transactions they are before you mark any, and leave out what a mortgage's escrow pays.

Look at `jobs` too. A job with no W-2 and few paystubs understates the pay and the tax withheld.

To type a figure, use `update_tax_filing`. It replaces how the year files and every typed figure, so start from `get_tax_filing` and send all of `amounts` back with your change. Type a figure only from a document or the user, never your own estimate.

## Read the estimate

- Lead with `without_vests`. `with_vests` adds stock still to vest, which isn't the household's yet. Give it second.
- `without_vests` and `with_vests` are in whole cents. The other amounts are in dollars.
- `vests.federal_gap` is the tax on the vests that withholding won't cover. It surprises people, so mention it.
- `underpayment` is `short` when a penalty is likely. `unknown` usually means last year's tax isn't entered.
- Say which rules were used when `federal_rules_year` or `state_rules_year` is before the tax year.

## Record payments and refunds

`list_tax_payment_candidates` lists transactions that look like a tax office's. Decide the **tax year** before you link one:

| When | What it usually is |
|---|---|
| April, June, September | An estimated payment for this year |
| January | The last estimated payment, for the year before |
| Around the April deadline | For the year before: the balance owed, or an extension payment. The first estimated payment for this year is due the same day |
| Spring to autumn, money in | The refund of the year before |

If the amount or the memo doesn't settle it, ask. Then `record_tax_payment` with the transaction. Don't record tax withheld from pay, a fee of a tax preparer, or property tax. A property tax bill belongs in the estimate's `property_taxes`: give its transaction the `property_tax` tax type.

## Record the return

When the user gives you the filed return, copy its main figures with `record_tax_return`, federal and state separately, and attach it with `attach_tax_filing_document`. The summary page tax software prints has them all. Copy its effective tax rate as printed and don't work one out: it may leave some taxes out. A draft isn't a filed return: ask whether it was sent, and which day. For an old return nobody knows the day of, leave `filed_on` out. The tool replaces the whole return, so when one is recorded already, send back its day and figures with your change. With only an extension, record that. It gives more time to file, not to pay.

Then compare the return with the last estimate. A large difference means a form or a figure is missing in Nuggets, and next year's estimate starts from it.

## Report

Say which forms are missing and who sends them, what the estimate comes to, federal and state, and the two or three things it depends on most. Then list what you recorded and what needs the user. If a payment is due, give the day.
