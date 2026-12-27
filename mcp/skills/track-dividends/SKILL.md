---
name: track-dividends
description: Find the dividends an investment account was paid in Nuggets, tell a reinvested one from a sale or a transfer, answer what Nuggets isn't sure of, and get the year's figures right for the tax estimate. Use when asked about dividends, dividend income for taxes, a 1099-DIV, qualified dividends, or deposits in an investment account that are named only for a fund.
---

# Track dividends

Goal: `get_dividend_year` counts every dividend of the taxable accounts once, and nothing that isn't one. Nuggets finds them by itself each time it is asked. You settle what it can't, and check what it found.

An answer you set counts as the user's own and beats anything Nuggets finds, so set one only from what the user or a statement says. When neither settles it, ask.

## What a dividend looks like

- **Often it never says "dividend".** Many brokerages send only the fund's name, shortened, and change it from year to year.
- **A reinvested dividend is two rows**: money in, and the same amount out for the shares, on the same day with the same fund's name. The money in is the dividend. The purchase isn't an expense, and it isn't another dividend. `dividend_pair_uuid` on each row names the other. The first such pair in an account, with no other dividend to compare it with, is asked about. A purchase made days later isn't linked, which changes nothing for taxes.
- **A cash dividend is one row**, a small amount every month or quarter.
- Reinvesting doesn't change the tax: in a taxable account the dividend counts either way.
- In a retirement account no dividend is taxed as it is paid. Those accounts show `taxable: false` and count for nothing.

What isn't a dividend, though it may look like one:

| Row | What it usually is |
|---|---|
| A fund's name with a large, irregular amount in | A sale of shares |
| The same amount out of another account that day | A transfer or a contribution |
| A fund's name with a large amount in and the same out that day, far above its other payments | A purchase the bank took back |
| Money out called a dividend | With a word such as "reversal", a dividend the bank took back: neither counts. Without one, perhaps the shares it bought, so the payment is asked about |
| Interest on cash, or a bank sweep's interest | Interest: `taxType` `interest` puts it on the estimate's own line for it |
| "Return of capital" | Mostly not taxed now: it lowers the cost basis |
| "Long-term capital gain" from a fund | A capital gain distribution, box 2a of the 1099-DIV: asked about, and `none` is the answer, since a yes counts it as an ordinary dividend. The purchase it was reinvested in stays out of the money reports either way |

## Check a year

1. `get_dividend_year` with the year. Look at `accounts` first: every taxable investment account is there, and one with `payments` 0 has no imported dividends that year, or none that match. If the account paid some, ask for its 1099-DIV. A retirement account shows only when something was found.
2. Go through `questions`, largest first. Each is one name in one account, and `count` says how many payments it stands for.
   - `kind: "dividend"`: is this money a dividend? Look at the rows around it with `list_transactions` for that account, and at what the account holds with `list_holdings`. Then ask the user, giving the name, the amount, the day and how many there are.
   - `kind: "security"`: it is a dividend, but which fund paid it? The answer decides how much is qualified.
3. Record the answer with `set_transaction_tax_type` on the question's `transaction_uuid`: `taxType` `dividend` or `none`, with `securityUuid` once the fund is known (not when the text only says "dividend": it names no fund, so the call is refused). With the fund given, one yes about the largest payment settles the others like it in that account, so read the year again before you go on. A yes without a fund, and a `none`, are about that one payment only.
4. Look for what was counted and shouldn't be: `list_transactions` with `taxType: "dividend"` and the year's dates. Two rows for one payment, such as a payout and its move to cash, count twice. Ask, then set `none` on the one that only moves money.

`list_transactions` with `taxType: "unsure"` lists every row that still needs an answer.

**Leave a `manual` answer alone.** `tax_type_source` says whose it is. If it looks wrong, say why and let the user decide. `taxType: null` takes one back, and Nuggets decides again.

`none` only keeps a payment out of the taxes. A dividend that isn't to be taxed is still one in the account's activity (see `track-investment-activity`).

Don't make a budget item, a category or a tag to mark dividends, and don't record imported ones again with `record_dividend_event`.

## Qualified or not

Qualified dividends are taxed at the lower long-term rates, so the split changes the estimate.

- `funds` shows each payer with its `qualified_percent`. With none set, a fund counts as 0% and a company's stock as 100%. For a stock fund, 0% overstates the tax, so say so.
- Fund companies publish each fund's percent early in the next year, often as "qualified dividend income". Take it from there or from a 1099-DIV, name the source, and set it with `update_security` and `qualifiedDividendPercent`. A bond or money market fund is usually 0%.
- The percent belongs to the fund and applies to every year. Tell the user when you change one that was set.
- Shares held for only a short time around the payment don't qualify, whatever the fund's percent is. Only the 1099-DIV shows that.

## When the 1099-DIV comes

It is what counts on the return, so it replaces what was found for that account and year.

1. Read it with `read_document`. Check the **tax year** and the account printed on it. A form marked corrected replaces the first one.
2. Record it with `record_dividend_statement`:

| Box | Argument |
|---|---|
| 1a, total ordinary dividends | `ordinaryDividends` |
| 1b, qualified dividends, a part of 1a | `qualifiedDividends` |
| 2a, total capital gain distributions | `capitalGainDistributions` |

3. Compare it with `found` for the account. A small gap is normal: a fund may move a January payment into the year before, or relabel part of one. A large gap means a payment is missing or something else was counted, so find it, because next year's estimate rests on the same matching.
4. Mark the form on the tax year: see the `prepare-tax-filing` skill.

Foreign tax paid (box 7), Section 199A dividends (box 5) and tax-exempt dividends (box 12) have no place here. Tell the user if they are more than a little.

If a dividend figure is typed on the tax year, it wins over all of this. The estimate's line then has `source` `entered`: ask whether it should stay.

## Report

Give the year's ordinary dividends and how much of them is qualified, how much was reinvested, and which accounts count. Say what is still unanswered and how much money that is, and which funds have no percent set. These are figures for an estimate, not tax advice: say so once.
