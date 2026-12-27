---
name: record-investments
description: Record trades, dividends, fees, splits and opening tax lots in Nuggets from a broker's statement or export. Use when asked to enter or import buys, sells, dividends, reinvestments, stock vests, transferred shares or lots, or when holdings don't match a brokerage account.
---

# Record investments

Goal: Nuggets shows the same shares, cost and dates as the broker. Work from the broker's own record. If it doesn't show a figure, ask, or mark it as estimated.

## Before you record

1. `get_token_access`. Buys, sells, dividends and fees need level 2. Lot imports, splits, mergers, spinoffs and returns of capital need level 3.
2. Find the account in `list_accounts`, and read its `instructions`.
3. Find each security in `list_securities` by ticker or name. If it isn't there, `create_security`. On `SECURITY_EXISTS`, use the uuid it returns.
4. `list_holding_events` for that account and security, all pages. Look for events that are already recorded, so you don't enter them twice.
5. `get_holding_lots` for the share count now.

## Choose how to record it

- **Opening position or history without every trade**: `batch_import_lots`, one row per lot, with its original purchase date and cost.
- **Buy**: `record_buy_event`. Set `acquisitionMethod` when the shares came another way, such as `transfer_in`, `gift_received`, `inheritance`, `employer_match` or `espp`.
- **Sell**: `record_sell_event`.
- **Dividend paid in cash**: `record_dividend_event`.
- **Dividend reinvested**: the same tool with `reinvest: true` and the `pricePerShare` paid. If it bought a different security, add `reinvestIntoSecurityUuid`. Don't also record a buy.
- **Fee paid by selling shares**: `record_fee_event`, and `record_sell_event` for the shares, with the same `externalReference`.
- **Fee the bank already brought in as a transaction**: leave it. The fee reports count it from the transaction. Record a fee event only for one that isn't there.
- **Split, spinoff, merger or return of capital**: the matching `record_..._event` tool. Never imitate one with buys and sells, because that loses the dates and cost.

Transferred shares keep their original date and cost. Recording the transfer as a new purchase at today's price makes every later gain wrong.

## Record in date order

1. Sort the events oldest first. A sale can only use lots bought on or before its date.
2. Give every buy, sell, dividend and fee an `externalReference`, and every imported lot an `external_reference`: the broker's transaction id, or a stable one built from date, action and shares. Splits, spinoffs, mergers and returns of capital take none, so check `list_holding_events` right before you record one.
3. Run each with `dryRun: true`. `record_fee_event` has no dry run.
4. Show the user the list and what the dry run says: shares, realized gain, and any `wash_sale` effect. Get approval for the batch.
5. Record them for real. Get it right the first time: there is no tool to delete an event once it is recorded.
6. If a call times out, check `list_holding_events` before you send it again.

## Sales

Use the lots the broker used. If the statement lists them, pass `method: specific_id` with `specificLots`. Otherwise use the account's usual method at that broker, and ask if you don't know it. `set_cost_basis_method` changes the setting for later sales, so change it only when the user asks.

If the broker's cost or gain differs from the dry run, stop and find out why before recording. Common causes are a missing older lot, a wash sale the broker applied, or an unrecorded split.

## Traps

- **Splits**: broker history often shows old trades already adjusted for later splits. If the split is recorded in Nuggets, an earlier event is refused with `EVENT_BEFORE_RECORDED_CORPORATE_ACTION`. Set `adjustedForSplits: true` only if the shares and price you are entering are already adjusted.
- **Unknown cost or date**: import the lot with the matching `data_quality` flag, such as `imputed_basis` or `imputed_date`, and tell the user which lots are estimates.
- **Stock from an employer**: the cost is normally the market value on the vest date. Shares withheld for tax never reached the account, so enter only the shares delivered, unless the broker shows the withholding as a sale.
- **Money movement**: these tools record holdings. They don't replace the account's cash transactions. Check how the account handles its balance (`import_account_rebalance`) before adding any transaction beside an event.

## Check and report

`get_holding_lots` again: total shares and cost should equal the broker's, to the fraction of a share. `get_account_allocation` then compares holdings with the balance. A difference can be cash or a stale price rather than a missing lot.

Report what you recorded, what was already there, which lots are estimates, the share count on each side, and anything that still doesn't match.
