---
name: plan-retirement
description: Answer retirement questions from a Nuggets retirement plan, and test what-ifs without changing the plan. Use when asked when someone can retire, how much they can spend, when to claim Social Security, or what happens if they save more, retire earlier, move or change spending.
---

# Plan retirement

Goal: give an answer the user can rely on, with the assumptions behind it. The plan is a model of the user's own figures. It is hypothetical and it isn't financial advice.

## Read the plan

1. `list_retirement_plans`: one base plan, and scenarios of it. Names can repeat, so read before you pick one. A scenario with empty `settings` can still change people, accounts, spending or cash flows.
2. `get_retirement_projection` for the plan. It is large, so if you can run code, keep `confidence`, `summary`, `sustainable_spending`, `assumed`, `warnings`, `disclosure` and `scope`.
3. `get_retirement_plan_model` only when you need the inputs. It is larger still. Its amounts are in cents, while the projection's are decimal text.

## Read the answer correctly

- **Lead with `confidence`.** Its `earliest` date holds in the target share of simulated markets (`target_success_percent`). Its `steady` date assumes the same return every year and can be years earlier. Give it second, and never alone.
- **`summary.success: true` isn't the headline.** It is the steady-return result. The same plan can have a `success_rate` well below its target.
- **`basis: steady_returns`** means the plan wasn't simulated. Say so.
- **Ages are in months** unless the field's name says years. Divide by 12.
- **Amounts are in today's money.**
- For how much they can spend at the target confidence, run it with `simulate: true` and read `spending_supported`. `sustainable_spending` is the steady-return figure.

## Check the inputs before you trust it

Read `warnings` and `assumed`, and tell the user which ones could change the answer. Look for:

- **Accounts with no mix of their own** (`ASSET_MIX_MISSING`): the plan assumes a standard mix. That can be far off for an account holding one stock.
- **Spending that is too low** (`SPENDING_UNDERSTATED`): unreviewed transactions or archived items are left out. Also check large `one_offs` and items with `short_history`.
- **Contributions over the legal limit** (`CONTRIBUTION_CAPPED`): the plan uses the lower amount.
- **Old facts**: the `_as_of` dates on mixes and tax splits, and the date on any Social Security statement. Ask for a new statement after a year.
- **Shares still to vest** (`settings.stock_grants.count`): `none` unless the user chose otherwise, because unvested shares can be lost with the job. Say which way the answer you give counts them. To compare, use a scenario that sets the other.
- **One stock that is a large part of the savings** (`own_swing_stocks` in the simulation): it swings by itself, which lowers the chance. Tell the user how much of the plan rests on it.
- **A benefit nobody entered**: no Social Security amount usually means missing, not zero.

An input that is wrong matters more than any what-if. Offer to fix it first.

## Test a what-if

Never change the base plan to answer a question.

1. Check whether a scenario for this already exists.
2. `create_retirement_plan` with `parent_plan_uuid` set to the base plan. Use a clear name, such as "Retire at 60". This needs level 3 and adds something the user will see, so tell them.
3. Change one thing, on the scenario's uuid: `set_retirement_plan_person` for ages and pay, `set_retirement_spending_fate` for a budget item, `create_retirement_cash_flow` for a one-time or recurring amount, `set_retirement_account_settings` for contributions, or `update_retirement_plan` for the assumptions, a layoff (`layoff`), or a fall in a stock's price (`stock_grants.price_drops`). Send only the fields that change.
4. Run the projection for the base and the scenario with `simulate: true` and the same `seed`, and compare the same fields.
5. `success_rate` is a share from 0 to 1, and `noise_points` is in percentage points. Multiply the difference in success by 100, and if it is within `noise_points`, say there is no real difference.

Take care with `set_account_retirement_facts`: it belongs to the account, so it changes every plan. On `STALE_WRITE`, read the plan again before you retry. Ask before `delete_retirement_plan`, even for a scenario you made.

## Social Security

`get_retirement_claiming_suggestions` compares claiming ages. Claiming later raises the monthly benefit but means more withdrawals first, and in a couple it can also raise what the survivor receives. If the plan has no benefit, use the user's own statement (`upload_social_security_statement` takes the XML file, not the PDF) or `estimate_social_security_benefit`, and label an estimate as one.

## If a projection doesn't run

`PROJECTION_IN_PROGRESS` and `SIMULATION_BUSY`: wait, then try once more. `SIMULATION_TIMED_OUT`: use the steady answer and say that it is one.

## Report

Give the date or amount first, then the chance of success, then the steady-return figure. Name the two or three assumptions that matter most, what `scope` says is left out, and that it is hypothetical. For a what-if, show both plans side by side. For decisions on taxes, Roth conversions or early withdrawals, suggest a professional.
