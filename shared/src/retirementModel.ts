import { z } from 'zod';
import type { RetirementPlanSettings } from './retirementSettings.js';
import type { SsEarningsRecord } from './socialSecurityEarnings.js';

/**
 * The retirement engine's input and output. The backend builds a {@link RetirementModel} for a
 * plan (the scenario merged, the defaults applied); the engine (`retirementEngine.ts`) projects it,
 * in the browser and on the server alike.
 *
 * Money is integer cents, in today's dollars. Dates are 'YYYY-MM-DD'. People and rows are named by
 * uuid, never by numeric id.
 */

// The CHECK lists of the retirement tables, so the schemas, the vocabulary test and the engine read one list.

export const HOUSEHOLD_RELATIONSHIPS = ['self', 'spouse', 'partner', 'child', 'dependent', 'other'] as const;
export const householdRelationship = z.enum(HOUSEHOLD_RELATIONSHIPS);
export type HouseholdRelationship = z.infer<typeof householdRelationship>;
/** The relationships whose person is one of a plan's adults (their ages, work and deaths drive it): self, spouse and partner. */
export const ADULT_RELATIONSHIPS: readonly HouseholdRelationship[] = Object.freeze(['self', 'spouse', 'partner']);
/** Whether `relationship` is one of a plan's adults' ({@link ADULT_RELATIONSHIPS}). */
export const isAdultRelationship = (relationship: string): boolean => (ADULT_RELATIONSHIPS as readonly string[]).includes(relationship);

export const HOUSEHOLD_SEXES = ['female', 'male'] as const;
export const householdSex = z.enum(HOUSEHOLD_SEXES);
export type HouseholdSex = z.infer<typeof householdSex>;

/**
 * accounts.tax_treatment. `mixed` is a workplace plan with several sources in one balance (pre-tax,
 * Roth, after-tax): its `tax_split` says how much is each. `none` keeps an account out of a plan.
 */
export const TAX_TREATMENTS = ['taxable', 'traditional', 'roth', 'hsa', '529', 'cash', 'pension', 'mixed', 'none'] as const;
export const taxTreatment = z.enum(TAX_TREATMENTS);
export type TaxTreatment = z.infer<typeof taxTreatment>;
/** The treatments money is taxed by, a bucket each in a projection: all but `mixed` (a split of these) and `none`. */
export type ModelTaxTreatment = Exclude<TaxTreatment, 'none' | 'mixed'>;
export const MODEL_TAX_TREATMENTS: readonly ModelTaxTreatment[] = ['taxable', 'traditional', 'roth', 'hsa', '529', 'cash', 'pension'];
/** An account's treatment in a projection: one of the buckets, or `mixed` with its split. */
export type ModelAccountTreatment = ModelTaxTreatment | 'mixed';

/** retirement_account_settings.employer_contribution_treatment: an employer's money goes in pre-tax, or as Roth (SECURE 2.0). */
export const EMPLOYER_CONTRIBUTION_TREATMENTS = ['traditional', 'roth'] as const;
export const employerContributionTreatment = z.enum(EMPLOYER_CONTRIBUTION_TREATMENTS);
export type EmployerContributionTreatment = z.infer<typeof employerContributionTreatment>;

/**
 * A split of a mixed account's money by treatment, in percent: each part 0 to 100 with at most 2
 * decimals, summing to exactly 100, at least two parts above zero. Stored as this object
 * (accounts.tax_split, retirement_account_settings.contribution_split).
 */
export type TaxSplit = { [K in ModelTaxTreatment]?: number | undefined };

/**
 * Whether a percent has at most 2 decimals in its shortest decimal form (JavaScript's own,
 * String(value)): 33.33 has, 33.3300000001 hasn't (nor has 1e-7). Such a value is stored exactly,
 * as money is, never rounded.
 */
const atMostTwoDecimals = (value: number): boolean => /^\d+(?:\.\d{1,2})?$/.test(String(value));

/**
 * A split's kind and its rules. An account's balance split (`balance`) has at least two parts (one
 * part is just that treatment), each with at most 2 decimals. A mixed account's split of the
 * member's own contribution (`contribution`) may have one (all of it Roth, say), each with at most
 * 6 decimals, so a split worked out from pre-tax and Roth amounts gives them back to the cent.
 */
export type TaxSplitKind = 'balance' | 'contribution';
const SPLIT_RULES: Readonly<Record<TaxSplitKind, { minParts: 1 | 2; decimals: number; shape: RegExp }>> = {
  balance: { minParts: 2, decimals: 2, shape: /^\d+(?:\.\d{1,2})?$/ },
  contribution: { minParts: 1, decimals: 6, shape: /^\d+(?:\.\d{1,6})?$/ },
};

/** Why a split of its kind can't be used, or null. */
export function taxSplitProblem(split: TaxSplit, kind: TaxSplitKind = 'balance'): string | null {
  const { minParts, decimals, shape } = SPLIT_RULES[kind];
  const scale = 10 ** decimals;
  let units = 0;
  let parts = 0;
  for (const value of Object.values(split)) {
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < 0 || value > 100) return 'Each part of a split is a percent from 0 to 100.';
    if (!shape.test(String(value))) return `Each part of a split has at most ${decimals} decimals.`;
    const u = Math.round(value * scale);
    units += u;
    if (u > 0) parts += 1;
  }
  if (minParts === 2 && parts < 2) return 'A split has at least two parts above zero (one part is just that treatment).';
  if (parts < 1) return 'A split has a part above zero.';
  if (units !== 100 * scale) return 'The parts of a split add up to 100.';
  return null;
}

const splitPart = z.number({ error: 'each part of a split must be a number' });

/** A split's shape: an object of the bucket treatments, each a number. */
export const taxSplitShapeSchema = z.strictObject({
  taxable: splitPart.optional(),
  traditional: splitPart.optional(),
  roth: splitPart.optional(),
  hsa: splitPart.optional(),
  '529': splitPart.optional(),
  cash: splitPart.optional(),
  pension: splitPart.optional(),
});

/** A split of its kind as a body sends it: the shape, and {@link taxSplitProblem} as a refinement. */
const splitSchemaOf = (kind: TaxSplitKind): z.ZodType<TaxSplit, unknown> =>
  taxSplitShapeSchema.superRefine((split, context) => {
    const problem = taxSplitProblem(split, kind);
    if (problem) context.addIssue({ code: 'custom', message: problem });
  });

/** An account's balance split. */
export const taxSplitSchema = splitSchemaOf('balance');

/** A mixed account's split of the member's own contribution. */
export const contributionSplitSchema = splitSchemaOf('contribution');

/** A split in percent as fractions summing to 1 (each part ÷ 100), zero parts left out. */
export function splitFractions(split: TaxSplit): Partial<Record<ModelTaxTreatment, number>> {
  const out: Partial<Record<ModelTaxTreatment, number>> = {};
  for (const treatment of MODEL_TAX_TREATMENTS) {
    const value = split[treatment];
    if (value !== undefined && value > 0) out[treatment] = value / 100;
  }
  return out;
}

/**
 * An account's mix of stock, bonds and cash, in percent: each 0 to 100 with at most 2 decimals,
 * all three given, summing to exactly 100. Stored as this object (accounts.asset_mix), read off a
 * statement on a date (accounts.asset_mix_as_of).
 */
export interface AssetMix {
  stock: number;
  bond: number;
  cash: number;
}

/** Why a mix can't be used, or null. */
export function assetMixProblem(mix: AssetMix): string | null {
  let hundredths = 0;
  for (const value of [mix.stock, mix.bond, mix.cash]) {
    if (!Number.isFinite(value) || value < 0 || value > 100) return 'Each part of a mix is a percent from 0 to 100.';
    if (!atMostTwoDecimals(value)) return 'Each part of a mix has at most 2 decimals.';
    const h = Math.round(value * 100);
    hundredths += h;
  }
  if (hundredths !== 10_000) return 'Stock, bonds and cash add up to 100.';
  return null;
}

const mixPart = z.number({ error: 'stock, bond and cash must each be a number' });

/** A mix's shape: stock, bond and cash, each a number, and nothing else. */
export const assetMixShapeSchema = z.strictObject({ stock: mixPart, bond: mixPart, cash: mixPart });

/** A mix as a body sends it: the shape, and {@link assetMixProblem} as a refinement. */
export const assetMixSchema: z.ZodType<AssetMix, unknown> = assetMixShapeSchema.superRefine((mix, context) => {
  const problem = assetMixProblem(mix);
  if (problem) context.addIssue({ code: 'custom', message: problem });
});

export const SPENDING_FATES =['continues', 'changes', 'ends', 'starts', 'excluded'] as const;
export const spendingFate = z.enum(SPENDING_FATES);
export type SpendingFate = z.infer<typeof spendingFate>;

export const SPENDING_AMOUNT_BASES = ['actual', 'planned', 'custom'] as const;
export const spendingAmountBasis = z.enum(SPENDING_AMOUNT_BASES);
export type SpendingAmountBasis = z.infer<typeof spendingAmountBasis>;

export const MILESTONE_KINDS = ['retirement', 'person_age', 'date'] as const;
export const milestoneKind = z.enum(MILESTONE_KINDS);
export type MilestoneKind = z.infer<typeof milestoneKind>;

/** A spending fate's milestones: the cash flows' and `loan_payoff`, the month a loan account is paid off. */
export const SPENDING_MILESTONE_KINDS = [...MILESTONE_KINDS, 'loan_payoff'] as const;
export const spendingMilestoneKind = z.enum(SPENDING_MILESTONE_KINDS);
export type SpendingMilestoneKind = z.infer<typeof spendingMilestoneKind>;

/** A cash flow's start: a milestone, or `now`. */
export const CASH_FLOW_START_KINDS = ['now', ...MILESTONE_KINDS] as const;
export const cashFlowStartKind = z.enum(CASH_FLOW_START_KINDS);
export type CashFlowStartKind = z.infer<typeof cashFlowStartKind>;

/** A cash flow's end: a milestone, or `never`. */
export const CASH_FLOW_END_KINDS = ['never', ...MILESTONE_KINDS] as const;
export const cashFlowEndKind = z.enum(CASH_FLOW_END_KINDS);
export type CashFlowEndKind = z.infer<typeof cashFlowEndKind>;

export const INFLATION_CLASSES = ['general', 'healthcare', 'education', 'none'] as const;
export const inflationClass = z.enum(INFLATION_CLASSES);
export type InflationClass = z.infer<typeof inflationClass>;

export const CASH_FLOW_DIRECTIONS = ['income', 'expense'] as const;
export const cashFlowDirection = z.enum(CASH_FLOW_DIRECTIONS);
export type CashFlowDirection = z.infer<typeof cashFlowDirection>;

export const CASH_FLOW_KINDS = ['expense', 'pension', 'annuity', 'rental', 'part_time', 'windfall', 'other'] as const;
export const cashFlowKind = z.enum(CASH_FLOW_KINDS);
export type CashFlowKind = z.infer<typeof cashFlowKind>;

export const CASH_FLOW_FREQUENCIES = ['once', 'monthly', 'annual'] as const;
export const cashFlowFrequency = z.enum(CASH_FLOW_FREQUENCIES);
export type CashFlowFrequency = z.infer<typeof cashFlowFrequency>;

/**
 * When something happens. `retirement` with a null person is the household's retirement: when
 * the last of the plan's working people (those with a retirement age) retires, or today when none
 * works; `person_age` is the month that person reaches the age.
 */
export type RetirementMilestone =
  | { kind: 'retirement'; person_uuid: string | null }
  | { kind: 'person_age'; person_uuid: string; age_years: number }
  | { kind: 'date'; date: string };

export type CashFlowStart = { kind: 'now' } | RetirementMilestone;
export type CashFlowEnd = { kind: 'never' } | RetirementMilestone;

export interface RetirementModelPerson {
  uuid: string;
  name: string;
  birth_date: string;
  relationship: HouseholdRelationship;
  /** Whether the plan models this person (a `retirement_plan_people` row). Others, children say, are here for milestones. */
  in_plan: boolean;
  /** Age at retirement in months; null when already retired or not working. Read only when `in_plan`. */
  retirement_age_months: number | null;
  /** Gross, a year. */
  annual_salary_cents: number;
  /** Real, above inflation, a year. */
  salary_growth_percent: number;
  /** Monthly, at full retirement age, in today's dollars, as typed; null for none. Not read when `ss_earnings` is set. */
  ss_benefit_at_fra_cents: number | null;
  /**
   * The earnings record from their SSA Statement, when one was uploaded (adults only): the plan then
   * computes the benefit at full retirement age from it at the retirement age it projects
   * (`benefitAtFraCents`, socialSecurityEarnings.ts) in place of `ss_benefit_at_fra_cents`.
   */
  ss_earnings?: SsEarningsRecord | null;
  /** 744 (62) to 840 (70); null claims at full retirement age. */
  ss_claim_age_months: number | null;
  planning_age_years: number;
  /**
   * The age they die at, in years (a scenario's "dies at" lever): the projection has them die at the
   * end of the year they reach it. Null: at their planning age.
   */
  death_age_years: number | null;
  /**
   * A benefit already being paid, a month, in today's dollars, as on their latest payment notice
   * (a person past their claim): paid as typed from the plan's start, no claim-age factor applied,
   * in place of `ss_benefit_at_fra_cents` and the statement. Null or absent: none in payment.
   */
  ss_benefit_in_payment_cents?: number | null | undefined;
  /**
   * The cover the plan buys them after work ends (retirementHealthcare.ts): before 65 a premium a
   * month (null: the ACA benchmark by age), from 65 Medicare (null: Part B, Part D and a Medigap
   * plan's figures). Null or absent: the plan buys them none (excluded, or a model built by hand).
   */
  healthcare?: PersonHealthcare | null | undefined;
  /**
   * A child's or dependent's: the age in years the plan covers their healthcare until (a Marketplace
   * premium from the end of the household's employer cover to the month before it). Null or absent:
   * 26, the ACA's limit (DEFAULT_CHILD_COVER_UNTIL_AGE). Not read for an adult.
   */
  healthcare_cover_until_age?: number | null | undefined;
  /**
   * The age a married survivor takes the survivor benefit at, in months (720, 60, to 840, 70),
   * after their spouse's death: a survivor can take it before their own claim (reduced, to 71.5% at
   * 60) and switch to their own later, or the reverse. Null or absent: at their own claim age.
   */
  ss_survivor_claim_age_months?: number | null | undefined;
  /** A child of 18 still in high school: their Social Security child's benefit runs to 19, not 18. Absent: false. */
  in_high_school?: boolean | undefined;
  /** A former spouse whose record may pay them a divorced spouse's or surviving divorced spouse's benefit; null or absent: none. */
  former_spouse?: FormerSpouse | null | undefined;
  /** The day their salary was last set ('YYYY-MM-DD'); null or absent: unknown. The model's warnings say when it is over a year old. */
  salary_as_of?: string | null | undefined;
  /** The day their typed Social Security benefit (at full retirement age, or in payment) was last set, as `salary_as_of`. */
  ss_benefit_as_of?: string | null | undefined;
}

/**
 * A former spouse, as Social Security reads a divorced person's claim on their record (42 USC
 * 402(b)(1), 402(e)(1), 416(d)): a marriage of at least 10 years, the person not remarried.
 */
export interface FormerSpouse {
  /** Their benefit at full retirement age (PIA), a month in today's dollars, in cents. */
  benefit_at_fra_cents: number;
  birth_date: string;
  /** How long the marriage lasted, in whole years. */
  marriage_years: number;
  /** When the divorce was final; null: long enough ago (more than two years). */
  divorce_date: string | null;
  /** The day they died; null: alive. */
  death_date: string | null;
}

/** A person's healthcare in a plan: each premium a month in today's dollars, or null for the default. */
export interface PersonHealthcare {
  pre65_monthly_cents: number | null;
  medicare_monthly_cents: number | null;
}

/** An account's mix: fractions that sum to 1. */
export interface RetirementAllocation {
  stock: number;
  bond: number;
  cash: number;
}

export interface RetirementModelAccount {
  uuid: string;
  name: string;
  balance_cents: number;
  tax_treatment: ModelAccountTreatment;
  owner_person_uuid: string | null;
  /** The engine leaves out an account that isn't. */
  included: boolean;
  /** The member's own, a year; out of the household's cash flow. */
  annual_contribution_cents: number;
  /** A year, on top of the salary. */
  annual_employer_contribution_cents: number;
  /**
   * A workplace plan's after-tax (not Roth) money from the member, a year, out of the household's
   * cash flow: held to the annual-additions limit (415(c)) after the deferrals and the employer's
   * money, never to the deferral limit. Read only under a workplace plan's limit. Absent: none.
   */
  annual_after_tax_contribution_cents?: number | undefined;
  /** Whether that after-tax money is converted to Roth (counted as the account's Roth money); false: its after-tax money. Absent: true. */
  after_tax_to_roth?: boolean | undefined;
  allocation: RetirementAllocation;
  /** The holdings' value-weighted expense ratio, in percent a year. */
  fee_percent: number;
  /** A nominal override of the allocation's return, in percent; null uses the plan's return set. */
  expected_return_percent: number | null;
  /**
   * A `mixed` account's balance by treatment, fractions summing to 1 (null for any other). The
   * engine makes a bucket of each part, taxed, withdrawn and reported under its own treatment.
   */
  tax_split: Partial<Record<ModelTaxTreatment, number>> | null;
  /** The statement date the split was read from; for display only. */
  tax_split_as_of: string | null;
  /** A mixed account's split of the member's own contribution, fractions summing to 1; null uses `tax_split`. */
  contribution_split: Partial<Record<ModelTaxTreatment, number>> | null;
  /**
   * Where an employer's contribution goes in a mixed, traditional or Roth account (another account
   * type takes it under its own treatment).
   */
  employer_contribution_treatment: EmployerContributionTreatment;
  /**
   * The share of a withdrawal from the account's taxable money that is long-term gains, 0 to 1:
   * its open lots' unrealized gain over its value (the balance, or the lots' market value when
   * larger), for an account with priced lots; null for one without (the plan's
   * `taxable_gains_share_percent` applies). Read in the `federal` tax mode.
   */
  gains_fraction: number | null;
  /**
   * For a traditional or Roth account, which IRS contribution limit applies: an IRA's, a SEP's, or
   * a workplace plan's (401(k), 403(b), 457(b)); contributionLimitOfSubtype reads it from the
   * account's kind. Null: an account of no known kind, held to the wages only (no IRS limit).
   * `inherited`: an inherited (beneficiary) account, which takes no contributions. Absent: a
   * workplace plan's (a model built by hand).
   */
  contribution_limit?: 'workplace' | 'ira' | 'sep' | 'inherited' | null | undefined;
  /**
   * The member's own contribution as a percent of the owner's salary (the owner's, else the first
   * in-plan person's), in place of `annual_contribution_cents`: it follows the salary as it grows.
   * Null or absent: the fixed amount.
   */
  contribution_percent?: number | null | undefined;
  /**
   * An employer match on top of `annual_employer_contribution_cents`: `percent` of the member's
   * contribution, on the part of it up to `up_to_percent` of the salary (50% up to 6%, say).
   */
  employer_match?: { percent: number; up_to_percent: number } | null | undefined;
  /**
   * Withdrawals never owe the 10% additional tax before 59½: a 457(b)'s (26 USC 72(t) doesn't
   * reach a 457(b) plan's own money). Absent: false.
   */
  early_withdrawal_exempt?: boolean | undefined;
  /** The day its contributions were last set ('YYYY-MM-DD'); null or absent: unknown. The model's warnings say when it is over a year old. */
  contributions_as_of?: string | null | undefined;
  /**
   * Whether the rule of 55 can free it from the 10%: a workplace plan (earlyAccessOfSubtype), not an
   * IRA. Absent: a mixed account or one the limits read as a workplace plan's.
   */
  rule_of_55?: boolean | undefined;
}

/** Whether an account takes money while its owner works: the member's (an amount, a percent or after-tax money) or an employer's. */
export function accountContributes(account: RetirementModelAccount): boolean {
  return (
    account.annual_contribution_cents > 0 ||
    account.annual_employer_contribution_cents > 0 ||
    (account.annual_after_tax_contribution_cents ?? 0) > 0 ||
    (account.contribution_percent ?? 0) > 0 ||
    (account.employer_match?.percent ?? 0) > 0
  );
}

export interface RetirementModelSpendingItem {
  budget_item_uuid: string;
  name: string;
  /** By the item's basis (actual, planned or custom), today's dollars a month, as a positive figure. */
  monthly_cents: number;
  essential: boolean;
  fate: SpendingFate;
  /** For `changes`: e.g. -30 or 20. */
  change_percent: number | null;
  /** For `changes`, `ends` and `starts`. */
  milestone: RetirementMilestone | null;
  inflation_class: InflationClass;
  /** Applies the plan's spending curve after retirement. */
  follows_curve: boolean;
}

export interface RetirementModelCashFlow {
  uuid: string;
  name: string;
  direction: CashFlowDirection;
  kind: CashFlowKind;
  /** Today's dollars: a month for `monthly`, a year for `annual`, the lump for `once`. */
  amount_cents: number;
  frequency: CashFlowFrequency;
  /** For `annual` or `once`: the lump repeats every N years from its start. */
  every_n_years: number | null;
  start: CashFlowStart;
  /** Null for a `once` flow that doesn't repeat. */
  end: CashFlowEnd | null;
  inflation_class: InflationClass;
  /** Nominal, for a pension or annuity; null follows inflation. */
  cola_percent: number | null;
  essential: boolean;
  owner_person_uuid: string | null;
  /** For income. */
  taxable: boolean;
  /**
   * For a pension or annuity with an owner: the share, in percent, that goes on after the owner's
   * death (a joint-and-survivor option). Null: 0 for one with an owner (a single-life pension); a
   * flow with no owner isn't changed by a death. Not read for other kinds.
   */
  survivor_percent: number | null;
}

/** A stock's price over the past year, in cents (which may have a fraction). */
export interface RetirementModelStockPrice {
  latest_cents: number;
  latest_date: string;
  median_cents: number;
  average_cents: number;
  /** How many days had a close, and the first of them. */
  closes: number;
  since: string;
}

/** The household's stock grants as a plan reads them (retirementStock.ts): what is still to vest, and each stock's price. The shares already held are single stocks' (RetirementModelSingleStock). */
export interface RetirementModelStockGrants {
  /** The stocks granted, each with its price; null without one. */
  securities: { uuid: string; ticker: string; name: string; price: RetirementModelStockPrice | null }[];
  /** The upcoming vests, by day: not the household's yet, so in no balance. */
  vests: { person_uuid: string; security_uuid: string; vest_date: string; shares: number }[];
}

/**
 * One company's stock held directly, or granted: what the plan's fall in its price takes
 * (retirementStock.ts), and what the market simulation's swings of its own move (retirementOwnStock.ts).
 */
export interface RetirementModelSingleStock {
  uuid: string;
  ticker: string;
  name: string;
  /** The standard deviation of its return, in percent a year, measured from its closes; null without enough of them. */
  volatility_percent: number | null;
  /** What each account holds of it, part of its balance. */
  holdings: { account_uuid: string; value_cents: number }[];
}

export interface RetirementModel {
  /** The household's today. */
  start_date: string;
  /** Every household person; the plan's have `in_plan`. The first in-plan person is the one the spending phases count age by. */
  people: RetirementModelPerson[];
  accounts: RetirementModelAccount[];
  spending: RetirementModelSpendingItem[];
  cash_flows: RetirementModelCashFlow[];
  /** The effective settings: the defaults, the base's and the scenario's, merged. */
  settings: RetirementPlanSettings;
  /** Absent: the household has no stock grants. */
  stock_grants?: RetirementModelStockGrants | undefined;
  /** Absent: no single company's stock is held or granted. */
  single_stocks?: RetirementModelSingleStock[] | undefined;
}

/** An amount for each treatment an account can have in a projection. */
export type TreatmentCents = Record<ModelTaxTreatment, number>;

/** A tax filing status, for the tax engine: `married` while a married couple (self and spouse) are both alive, else `single`. */
export type RetirementFilingStatus = 'married' | 'single';

/** One in-plan person's Social Security in a year, in cents (the plan's cut applied): their own, the spousal top-up, the survivor top-up. */
export interface PersonSocialSecurityYear {
  person_uuid: string;
  own_cents: number;
  /** On top of their own, while their spouse is alive and has claimed. */
  spousal_cents: number;
  /** On top of their own, after their spouse's death: the survivor benefit's excess over their own. */
  survivor_cents: number;
  /**
   * Paid on their record to the household's children (a child's benefit: household income, not
   * taxed to the parents), while they receive benefits or after their death.
   */
  children_cents: number;
  /** Withheld by the earnings test from what this row pays (own, spousal, survivor and the children's on their record). */
  withheld_cents: number;
  /** own + spousal + survivor + children − withheld. */
  total_cents: number;
}

/** A year's taxes by kind, in cents (the `federal` tax mode; in `flat` mode, only `mode` and `total_cents` are filled, the rest 0 or null). */
export interface ProjectionYearTax {
  mode: 'federal' | 'flat';
  federal_ordinary_cents: number;
  capital_gains_cents: number;
  niit_cents: number;
  state_cents: number;
  /** Social Security and Medicare on wages (the employee's share). */
  payroll_cents: number;
  total_cents: number;
  /** The part of the Social Security benefits taxed (26 USC 86). */
  taxable_social_security_cents: number;
  /** The required minimum distributions taken from traditional money (part of `withdrawals.traditional`). */
  rmd_cents: number;
  agi_cents: number;
  taxable_income_cents: number;
  /** The long-term gains in the taxable withdrawals. */
  capital_gains_income_cents: number;
  /**
   * The federal ordinary-income bracket of the next dollar of ordinary income, in percent (the
   * highest of the year's returns); not the rate on long-term gains, the NIIT or the state's. Null in `flat` mode.
   */
  marginal_rate_percent: number | null;
  /** The returns filed: one joint, one single, or two single (an unmarried couple). */
  returns: number;
  /**
   * The additional tax on early withdrawals (26 USC 72(t), 223(f)(4)): 10% of traditional money
   * taken before 59½ that no exception covers, 20% of an HSA's taken for other than medical costs
   * before 65. Part of `total_cents`.
   */
  early_withdrawal_penalty_cents: number;
}

/** A person's healthcare premiums in a projection year (ProjectionYear.healthcare_by_person). */
export interface PersonHealthcareYear {
  person_uuid: string;
  /** Months of a Marketplace premium (before 65, or a child's), and their cents. */
  pre65_months: number;
  pre65_cents: number;
  /** Months of Medicare (from 65), and their cents. */
  medicare_months: number;
  medicare_cents: number;
}

export interface ProjectionYear {
  year: number;
  /** 12, or the months left of the start year. */
  months: number;
  /** Each in-plan person's age at their birthday this year. */
  ages: { person_uuid: string; age_years: number }[];
  /** Each in-plan person: alive this year (a person dies at the end of the year they reach their death age). */
  alive: { person_uuid: string; alive: boolean }[];
  filing_status: RetirementFilingStatus;
  /** Whether the household's spending is at the survivor share this year (an adult of the plan, self, spouse or partner, has died and another lives on). */
  survivor_household: boolean;
  /** Social Security by in-plan person; their totals sum to `income.social_security_cents`. */
  social_security_by_person: PersonSocialSecurityYear[];
  /** At the year's end, after growth. */
  balances: TreatmentCents;
  total_balance_cents: number;
  income: {
    /** With a layoff's severance. */
    salary_cents: number;
    social_security_cents: number;
    pension_annuity_cents: number;
    other_cents: number;
    /** The stock grants' vests the plan counts (retirementStock.ts), before tax. Absent: none this year. */
    stock_vests_cents?: number | undefined;
    total_cents: number;
  };
  /**
   * `healthcare_cents`: the plan's own healthcare premiums for its people (retirementHealthcare.ts),
   * part of the essential spending; `medical_cents`: the medical costs an HSA pays first, tax-free:
   * the healthcare budget lines and expense flows, and of those premiums Medicare's Parts B and D
   * (not a Medigap or a Marketplace premium: IRS Publication 969).
   */
  spending: { essential_cents: number; optional_cents: number; total_cents: number; healthcare_cents: number; medical_cents: number };
  /**
   * The plan's own healthcare premiums by person, for each in-plan person it buys cover for this
   * year (an adult's Marketplace months and Medicare's, a child's Marketplace months): the months
   * of each and their cents, which sum to `spending.healthcare_cents`.
   */
  healthcare_by_person: PersonHealthcareYear[];
  /** Members' and employers' contributions into the accounts. */
  contributions_cents: number;
  withdrawals: TreatmentCents;
  withdrawals_total_cents: number;
  /** On income and withdrawals: in `federal` mode the sum of `tax`'s federal, state and payroll parts. */
  taxes_cents: number;
  /** The year's taxes in parts, and the required distributions. */
  tax: ProjectionYearTax;
  /** Net income left after spending, saved into an account. */
  surplus_cents: number;
  /** Spending no account could pay for. */
  shortfall_cents: number;
}

export interface ProjectionSummary {
  /** The first year with a shortfall; null when there is none. */
  depletion_year: number | null;
  ending_balance_cents: number;
  total_shortfall_cents: number;
  /** The settings' target, in cents. */
  target_ending_cents: number;
  /** No shortfall, and the ending balance at or above the target. */
  success: boolean;
}

export interface RetirementProjection {
  years: ProjectionYear[];
  summary: ProjectionSummary;
}

/** `earliestRetirement`'s answer for one person. */
export interface EarliestRetirement {
  person_uuid: string;
  /** Null when no age up to 75 succeeds. */
  age_months: number | null;
  /** The day the person reaches that age ('YYYY-MM-DD'), or null. */
  date: string | null;
}

/** `maxSustainableSpending`'s answer. */
export interface SustainableSpending {
  /** `optional`: essential spending as planned and optional scaled; `all`: everything scaled. */
  scope: 'optional' | 'all';
  /** The scale on that spending: 1 is the plan as it is. */
  multiplier: number;
  /**
   * The spending at that scale a month, in today's dollars, in `year`: the first full calendar year
   * of the household's retirement (the last year projected when the plan ends before one).
   */
  monthly_spending_cents: number;
  /** The year `monthly_spending_cents` is from; null when the projection has no years. */
  year: number | null;
  /** Whether any scale succeeds (false: not even no spending at all). */
  achievable: boolean;
  /**
   * The search stopped at its bound with the plan still succeeding: the plan supports more than
   * this (the answer is a floor, not the most). Shown as "more than".
   */
  capped: boolean;
}
