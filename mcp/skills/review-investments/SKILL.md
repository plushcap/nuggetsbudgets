---
name: review-investments
description: Answer questions about a portfolio held in Nuggets, such as allocation, concentration, gains, performance, fees, tax-loss harvesting, and what a sale would cost in tax. Use when asked how investments are doing, whether a position is too large, which lots to sell, or before quoting any investment figure from Nuggets.
---

# Review investments

Goal: answer the question with figures the ledger can support, and say how old and how complete they are. This skill only reads. To record a trade, use the `record-investments` skill.

## Check the data first

Nuggets values a holding at its latest stored price. It doesn't warn you in every answer when that price is months old. So before you quote a figure:

1. `get_account_allocation` for the accounts in question. Read `prices_as_of`, the holdings' `gaps` (`no_price`, `stale_price`, `no_composition`) and `reconciliation`.
2. For the whole portfolio, `get_data_freshness_report`. Leave `minHoldingValue` out: it also drops holdings that have no price. The report is long and mostly lists securities nobody holds now. Keep the rows where `is_held` is true, and look at `price_age_days` and `never_recorded`.

If a holding that matters is stale or unpriced, say so before the answer. Offer to update it: `update_security_prices_bulk` for prices, `update_fund_composition` for what a fund holds, `update_expense_ratio` for its fee. Use a published source, name it and its date, and get the user's approval. Never estimate a price.

## Know what is missing

- **An unpriced holding** has a null `market_value` and gain. Null means unknown, not zero.
- **An account with a balance but no holdings entered**, often a workplace plan, is left out of concentration and gains. Compare `list_accounts` with the accounts that have holdings. Leaving out a large account can make a position look much bigger or smaller than it is.
- **`portfolioPct`** in `get_concentration_risk` is a share of the priced holdings only. `netWorthPct` can be null.
- **`get_reconciliation_status`** shows `flagged: false` and `difference: 0` for an account that follows its imported balance, with a `reason`. Nothing was compared, so that isn't a pass. Compare `holdings_value` with `imported_balance` yourself. A gap means a stale price, missing lots, or cash.
- **`get_portfolio_performance`** returns null returns when a security has no price for the period's start or end, and counts them in `unpriced_securities`. Say it can't be worked out. Don't build your own return from balances, because deposits would count as gains.

## Pick the tool for the question

| Question | Tool |
|---|---|
| What do I own? | `list_holdings`, `get_account_allocation` |
| Is one position too large? | `get_concentration_risk`, then `find_underlying_exposure` for the same company inside funds |
| What is my real mix of stocks and bonds? | `get_lookthrough_allocation` |
| What have I gained? | `get_unrealized_gain_loss`, `get_realized_gain_loss` |
| What do I pay in fees? | `get_fees_summary`, `get_total_cost_of_ownership` |
| What did I, or my employer, put in? | `get_investment_activity_report` and the `track-investment-activity` skill |
| What do I receive in dividends? | `get_dividend_history`; for a tax year, `get_dividend_year` and the `track-dividends` skill |
| What could I sell at a loss? | `find_tax_loss_harvest_candidates` |

## What would a sale cost?

1. `get_holding_lots` with `accountUuid`. Lots of the same security in different accounts are separate, and only taxable accounts owe tax on a sale.
2. Ask the user for the current price, or use a published one, and pass it as `pricePerShare`. The default is the stored price.
3. Ask for their short-term and long-term tax rates. Don't guess them. Include state tax only if they give it.
4. `suggest_lot_selection` ranks lots by goal, such as `minimize_gain` or `longest_held`.
5. `preview_sell_tax_impact` shows the lots used, the gain and the estimated tax. It saves nothing. Without a `method` it uses the holding's setting, then the account's, then first in, first out. A holding set to specific lots needs a `method`.

Point out lots that turn long-term soon: waiting may lower the tax. Check that the broker will sell the same lots. The person has to choose them at the broker, because Nuggets places no trades.

## Harvesting a loss

A `wash_sale` of null isn't clearance. The loss is disallowed if the same or a substantially identical security is bought within 30 days before or after the sale, in any of the household's accounts, including IRAs and a spouse's. Reinvested dividends and automatic investments count. Look for them with `list_holding_events`, and ask about accounts that Nuggets doesn't track. `get_wash_sale_report` shows what is already recorded.

## Report

Lead with the answer. Then give the price date, any accounts or holdings left out, and the assumptions you used. Call tax figures estimates, and suggest a tax professional for a large sale. Describe trade-offs rather than telling the user to buy or sell.
