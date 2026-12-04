import { z } from 'zod';
import { nullableDayText, nullableResponseAmount, nullableResponseDecimal, responseAmount, responseDecimal } from './responses.js';
import { costBasisMethod } from './investments.js';
import { TAX_TREATMENTS } from './retirementModel.js';

/**
 * An account's mix of stock, bonds and cash: the one definition (AccountAllocationService), which
 * the account page, Investments' Overview, the look-through report and the retirement plans read.
 *
 * - `look_through` when the account's `use_look_through` is on and it has priced holdings: the
 *   open lots at their latest price, each by its latest asset-class composition. A holding with no
 *   composition is **unknown** here; the plans, which need a whole mix, read it by its security type
 *   (a bond fund as bonds, a money market as cash, the rest stock): `plan_percent`. The balance not
 *   in a holding (calculate_account_balance less the holdings) is cash.
 * - else `typed`: the mix read off a statement (`asset_mix`, as of `asset_mix_as_of`), of the balance;
 * - else `none`.
 */

export const ACCOUNT_ALLOCATION_SOURCES = ['look_through', 'typed', 'none'] as const;
export const accountAllocationSource = z.enum(ACCOUNT_ALLOCATION_SOURCES);
export type AccountAllocationSource = z.infer<typeof accountAllocationSource>;

/** Stock, bond and cash shares, in percent. */
export const allocationPercentSchema = z.object({ stock: responseDecimal, bond: responseDecimal, cash: responseDecimal });
export type AllocationPercent = z.infer<typeof allocationPercentSchema>;

/** The account's (or the portfolio's) money by class, unknown included: amounts, and percents of their sum. */
export const allocationAmountsSchema = z.object({
  stock: responseAmount,
  bond: responseAmount,
  cash: responseAmount,
  unknown: responseAmount,
});
export type AllocationAmounts = z.infer<typeof allocationAmountsSchema>;

/**
 * What a holding lacks: a price (its value is unknown, so it isn't counted), an asset-class
 * composition (its value counts as unknown), or a recent price (its latest is over
 * PRICE_STALE_DAYS old: its value may be off).
 */
export const ALLOCATION_GAPS = ['no_price', 'no_composition', 'stale_price'] as const;
export const allocationGap = z.enum(ALLOCATION_GAPS);
export type AllocationGap = z.infer<typeof allocationGap>;

/** A price older than this many days is named as stale. */
export const PRICE_STALE_DAYS = 7;

export const accountAllocationHoldingSchema = z.object({
  security_uuid: z.uuid(),
  ticker: z.string(),
  name: z.string(),
  shares: responseDecimal,
  /** At its latest price; null without one. */
  market_value: nullableResponseAmount,
  /** Its open lots' remaining cost basis (what their sales take). */
  cost_basis: responseAmount,
  /** Market value less cost basis; null without a price. */
  unrealized_gain: nullableResponseAmount,
  /** Its share of the holdings' value, in percent; null without a price. */
  share_percent: nullableResponseDecimal,
  /** Its own mix, in percent, from its composition; null without one (unknown). */
  breakdown: allocationPercentSchema.nullable(),
  /** Its composition's largest asset class as recorded ("Domestic Stock"); null without one. */
  class_label: z.string().nullable(),
  price_date: nullableDayText,
  snapshot_date: nullableDayText,
  gaps: z.array(allocationGap),
  /** Its own cost-basis method in this account (an override of the account's), or null. */
  method_override: costBasisMethod.nullable(),
});
export type AccountAllocationHolding = z.infer<typeof accountAllocationHoldingSchema>;

export const accountAllocationResponseSchema = z.object({
  account_uuid: z.uuid(),
  source: accountAllocationSource,
  /** The account's money by class (the balance's: a look-through's cash is the balance not in a holding); null with `none`. */
  allocation: allocationAmountsSchema.nullable(),
  /** The same, in percent of their sum; null with `none`. */
  percent: z.object({ stock: responseDecimal, bond: responseDecimal, cash: responseDecimal, unknown: responseDecimal }).nullable(),
  /** The mix the retirement plans read (unknown by security type; a look-through's holdings only); null with `none`. */
  plan_percent: allocationPercentSchema.nullable(),
  /** The oldest price or composition snapshot used (look-through), or the statement's date (typed). */
  as_of: nullableDayText,
  /** The latest price day among the holdings. */
  prices_as_of: nullableDayText,
  use_look_through: z.boolean(),
  /** Whether the account has priced holdings (the look-through needs them). */
  has_holdings: z.boolean(),
  /** The account's own default cost-basis method (FIFO while none is set). */
  method: costBasisMethod,
  method_set: z.boolean(),
  holdings: z.array(accountAllocationHoldingSchema),
  /** The priced holdings' value, cost basis and unrealized gain. */
  totals: z.object({ holdings_value: responseAmount, cost_basis: responseAmount, unrealized_gain: responseAmount, securities: z.number().int().nonnegative() }),
  /**
   * The priced holdings' value against the account's balance (calculate_account_balance; null when
   * it can't be computed). A balance over the holdings is cash beside them; holdings over the balance
   * are flagged (`holdings_exceed_balance`, by `excess`): a sale not recorded, or a stale price.
   */
  reconciliation: z.object({
    holdings_value: responseAmount,
    balance: nullableResponseAmount,
    cash_beside_holdings: responseAmount,
    holdings_exceed_balance: z.boolean(),
    excess: responseAmount,
  }),
});
export type AccountAllocation = z.infer<typeof accountAllocationResponseSchema>;
/** The answer as the server writes it (money as text), before the schema reads it. */
export type AccountAllocationAnswer = z.input<typeof accountAllocationResponseSchema>;

/** GET /api/investments/overview: the investment accounts together. */
export const investmentsOverviewResponseSchema = z.object({
  /** The investment accounts' balances together. */
  value: responseAmount,
  /** Balances that couldn't be computed leave this false; the value then counts the rest. */
  balances_complete: z.boolean(),
  holdings_value: responseAmount,
  cost_basis: responseAmount,
  unrealized_gain: responseAmount,
  /** Every account's money by class, summed (a typed mix of its balance; no mix: unknown). */
  allocation: allocationAmountsSchema,
  /** Holdings with no composition, the largest first, and how much counts as unknown for each. */
  unknown_holdings: z.array(z.object({ security_uuid: z.uuid(), ticker: z.string(), value: responseAmount })),
  accounts: z.array(
    z.object({
      account_uuid: z.uuid(),
      name: z.string(),
      subtype: z.string().nullable(),
      owner_name: z.string().nullable(),
      /** How withdrawals are taxed: the account's, or the suggestion for its kind. */
      tax_treatment: z.enum(TAX_TREATMENTS),
      balance: nullableResponseAmount,
      source: accountAllocationSource,
      as_of: nullableDayText,
      /** Whether the base retirement plan includes it; null without a plan. */
      in_retirement_plan: z.boolean().nullable(),
    }),
  ),
  top_holdings: z.array(
    z.object({ security_uuid: z.uuid(), ticker: z.string(), name: z.string(), accounts: z.number().int().positive(), value: responseAmount }),
  ),
  securities: z.number().int().nonnegative(),
  /** The base retirement plan, if there is one. */
  retirement_plan: z.object({ uuid: z.uuid(), name: z.string() }).nullable(),
});
export type InvestmentsOverview = z.infer<typeof investmentsOverviewResponseSchema>;
export type InvestmentsOverviewAnswer = z.input<typeof investmentsOverviewResponseSchema>;

/** GET /api/accounts/:uuid/retirement-plan: the base plan's choices for the account ("In the retirement plan"). */
export const accountRetirementPlanResponseSchema = z.object({
  plan: z.object({ uuid: z.uuid(), name: z.string() }).nullable(),
  included: z.boolean(),
  annual_contribution: responseAmount,
  contribution_percent: nullableResponseDecimal,
  annual_employer_contribution: responseAmount,
  /** A workplace plan's after-tax money from the member, a year (0: none). */
  annual_after_tax_contribution: responseAmount,
  employer_match_percent: nullableResponseDecimal,
  employer_match_limit_percent: nullableResponseDecimal,
});
export type AccountRetirementPlan = z.infer<typeof accountRetirementPlanResponseSchema>;
