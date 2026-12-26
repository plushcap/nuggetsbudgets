import { z } from 'zod';
import { calendarDay, isPositiveDecimal } from './primitives.js';
import { RETIREMENT_TAX_MODES, type RetirementTaxMode } from './retirementTax.js';

/**
 * A retirement plan's settings: the `retirement_plans.settings` document. Rates, ages and choices;
 * the one amount is the target's threshold, a decimal string (a threshold, not a record).
 *
 * The base plan's document and a scenario's are both read through
 * {@link retirementPlanSettingsPatchSchema}: every key optional. The effective settings are the
 * defaults, then the base's, then the scenario's ({@link mergeRetirementSettings}), so a base
 * stored before a setting existed reads its default.
 */

/** The named return assumptions, and `custom` for the plan's own. */
export const RETIREMENT_RETURN_SET_IDS = ['vanguard_2026_09', 'jpm_2027', 'cautious', 'custom'] as const;
export const retirementReturnSetId = z.enum(RETIREMENT_RETURN_SET_IDS);
export type RetirementReturnSetId = z.infer<typeof retirementReturnSetId>;

export const RETIREMENT_WITHDRAWAL_ORDERS = ['conventional', 'proportional'] as const;
export const retirementWithdrawalOrder = z.enum(RETIREMENT_WITHDRAWAL_ORDERS);
export type RetirementWithdrawalOrder = z.infer<typeof retirementWithdrawalOrder>;

export const retirementTaxMode = z.enum(RETIREMENT_TAX_MODES);

export const RETIREMENT_SPENDING_CURVES = ['flat', 'smile', 'phases'] as const;
export const retirementSpendingCurve = z.enum(RETIREMENT_SPENDING_CURVES);
export type RetirementSpendingCurve = z.infer<typeof retirementSpendingCurve>;

/** Which unvested shares a plan counts: none, those vesting by a date, or all. */
export const STOCK_GRANT_COUNTS = ['none', 'until', 'all'] as const;
/** The price a share is taken to have: its year's median or today's when that is lower, or one of them, its year's average or one's own. */
export const STOCK_GRANT_PRICES = ['lower_of_median_and_today', 'median', 'average', 'today', 'own'] as const;
/** What becomes of a counted vest: sold as it comes (its cash joins the year's money), or its shares kept. */
export const STOCK_GRANT_AFTER_VEST = ['sell', 'keep'] as const;

export interface RetirementReturns {
  /** Nominal annual returns, in percent, before fees. */
  stock_percent: number;
  bond_percent: number;
  cash_percent: number;
}

export interface RetirementReturnSet extends RetirementReturns {
  label: string;
  /** The day the forecast is as of, 'YYYY-MM-DD'. */
  as_of: string;
  source_url: string;
  source_note: string;
}

/** The named sets: nominal, before fees. Figures marked approximate in their note are read off a chart or a range, not a published table. */
export const RETIREMENT_RETURN_SETS: Readonly<Record<Exclude<RetirementReturnSetId, 'custom'>, RetirementReturnSet>> = {
  vanguard_2026_09: {
    label: 'Vanguard VCMM stock figure, September 2026 (bond and cash approximate)',
    as_of: '2026-09-30',
    source_url: 'https://corporate.vanguard.com/content/corporatesite/us/en/corp/vemo/vemo-return-forecasts.html',
    source_note:
      'Vanguard’s figure: US equities, the 10-year median of its Capital Markets Model (September 30, 2026). Approximate, not Vanguard’s published figures: the bond and cash returns. The volatilities the simulation uses are Vanguard’s from March 2026. A 10-year outlook, applied here to every year of the plan.',
    stock_percent: 5.8,
    bond_percent: 4.3,
    cash_percent: 3.0,
  },
  jpm_2027: {
    label: 'J.P. Morgan 2027 LTCMA stock and bond figures (cash approximate)',
    as_of: '2026-09-30',
    source_url: 'https://am.jpmorgan.com/us/en/asset-management/adv/insights/portfolio-insights/ltcma/',
    source_note:
      'J.P. Morgan’s figures: US large cap and intermediate Treasuries, its 2027 Long-Term Capital Market Assumptions (a 10- to 15-year outlook). Approximate: the cash return. The volatilities the simulation uses are Vanguard’s from March 2026.',
    stock_percent: 7.5,
    bond_percent: 4.6,
    cash_percent: 3.1,
  },
  cautious: {
    label: 'Cautious (our own low set)',
    as_of: '2026-11-01',
    source_url: 'https://interactive.researchaffiliates.com/asset-allocation',
    source_note:
      'Not any forecaster’s figures: a low set chosen near the bottom of the published forecasts for US equities (Research Affiliates’ among them). The bond and cash figures are approximate. The volatilities the simulation uses are Vanguard’s from March 2026.',
    stock_percent: 4.0,
    bond_percent: 3.5,
    cash_percent: 2.5,
  },
};

/** The hypothetical legend every projection is shown with. */
export const DISCLOSURE_TEXT =
  'These projections are hypothetical, do not reflect actual investment results and are not guarantees of future results. Results change as your data and assumptions change.';

/** The tax rules' date the scope text names (retirementTax.ts's tables are as of it). */
export const RETIREMENT_RULES_AS_OF = 'November 2026';

/**
 * What the planner is and isn't, beside the legend: on the page's footer, in the CSV, in the MCP
 * server's instructions and the retirement tools, and in the projection answer.
 */
export const SCOPE_TEXT =
  `Not financial, tax or legal advice: a model of your own figures and assumptions. It follows US federal rules (income tax, Social Security, required distributions, the early-withdrawal tax, Medicare) as of ${RETIREMENT_RULES_AS_OF}, and a flat state rate you set. ` +
  'Left out: state tax rules beyond that rate, premium tax credits and IRMAA, Roth conversions, 72(t) payments and Roth ladders, long-term care, and tax rules outside the US.';

const PHASES_ORDER_MESSAGE = 'phases.slow_go_age must be below phases.no_go_age';

const percent = (min: number, max: number) => z.number().finite().min(min).max(max);
const age = z.number().int().min(50).max(120);
/** A non-negative amount with at most 2 decimals, as text. */
const thresholdAmount = z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/, 'min_ending_balance must be an amount with at most 2 decimals');

const returnsShape = {
  stock_percent: percent(-50, 50),
  bond_percent: percent(-50, 50),
  cash_percent: percent(-50, 50),
};

const taxShape = {
  traditional: percent(0, 100),
  taxable: percent(0, 100),
  roth: percent(0, 100),
  hsa: percent(0, 100),
  '529': percent(0, 100),
  cash: percent(0, 100),
  pension: percent(0, 100),
  salary: percent(0, 100),
  social_security: percent(0, 100),
};

const ssCutShape = {
  enabled: z.boolean(),
  from_year: z.number().int().min(2000).max(2200),
  percent: percent(0, 100),
};

const phasesShape = {
  slow_go_age: age,
  slow_go_percent: percent(-100, 100),
  no_go_age: age,
  no_go_percent: percent(-100, 100),
};

const targetShape = { min_ending_balance: thresholdAmount };

/** The simulation's limits: paths a run, the seed's range (a positive 31-bit whole number, JSON-safe), the target confidence. */
export const SIMULATION_PATHS_MIN = 100;
export const SIMULATION_PATHS_MAX = 5_000;
export const SIMULATION_SEED_MAX = 2_147_483_647;
export const SIMULATION_TARGET_MIN = 50;
export const SIMULATION_TARGET_MAX = 99;

/** A price per share, above zero, with at most 4 decimals, as text. */
const sharePrice = z.string().regex(/^\d{1,8}(?:\.\d{1,4})?$/, 'A price per share must be a number with at most 4 decimals').refine(isPositiveDecimal, 'A price per share must be more than 0');
const planAmount = (what: string) => z.string().regex(/^\d{1,10}(?:\.\d{1,2})?$/, `${what} must be an amount with at most 2 decimals`);

const stockGrantsShape = {
  count: z.enum(STOCK_GRANT_COUNTS),
  count_until: calendarDay.nullable(),
  last_days: z.record(z.uuid(), calendarDay),
  price: z.enum(STOCK_GRANT_PRICES),
  own_prices: z.record(z.uuid(), sharePrice),
  after_vest: z.enum(STOCK_GRANT_AFTER_VEST),
  price_drops: z.record(z.uuid(), percent(0, 100)),
};

/** The most months without pay a layoff can have. */
export const LAYOFF_GAP_MONTHS_MAX = 120;

const layoffShape = {
  enabled: z.boolean(),
  person_uuid: z.uuid().nullable(),
  last_day: calendarDay.nullable(),
  severance: planAmount('Severance'),
  months_without_pay: z.number().int().min(0).max(LAYOFF_GAP_MONTHS_MAX),
  next_salary: planAmount('The next salary').nullable(),
};

const simulationShape = {
  paths: z.number().int().min(SIMULATION_PATHS_MIN).max(SIMULATION_PATHS_MAX),
  seed: z.number().int().min(1).max(SIMULATION_SEED_MAX),
  target_success_percent: percent(SIMULATION_TARGET_MIN, SIMULATION_TARGET_MAX),
  single_stock_swings: z.boolean(),
};

export interface RetirementPlanSettings {
  inflation_percent: number;
  /** Above general inflation. */
  healthcare_extra_inflation_percent: number;
  education_extra_inflation_percent: number;
  return_set: RetirementReturnSetId;
  /** Used when `return_set` is `custom`. */
  custom_returns: RetirementReturns;
  withdrawal_order: RetirementWithdrawalOrder;
  /**
   * How taxes are worked out: `federal`, the federal income tax by its brackets (retirementTax.ts),
   * with required minimum distributions, and a flat state rate; or `flat`, the flat effective rates
   * of `effective_tax_percent` (and no required distributions).
   */
  tax_mode: RetirementTaxMode;
  /** In `federal` mode: a flat state income tax, in percent of federal taxable income. */
  state_tax_percent: number;
  /**
   * In `federal` mode: the share of a taxable account's withdrawals that is long-term gains, in
   * percent, for an account whose lots don't say (the model's `gains_fraction` is used when they do).
   */
  taxable_gains_share_percent: number;
  /** Flat effective rates, in percent (the `flat` tax mode): by account treatment for withdrawals, and for salary and Social Security. */
  effective_tax_percent: {
    traditional: number;
    /** The gains share of a taxable withdrawal, as a rate on the whole of it. */
    taxable: number;
    roth: number;
    hsa: number;
    '529': number;
    cash: number;
    pension: number;
    salary: number;
    social_security: number;
  };
  /** The trust-fund shortfall: benefits cut by `percent` from `from_year`. */
  ss_cut: { enabled: boolean; from_year: number; percent: number };
  /** Whether the plan pays Social Security at all: off for a household outside the US system (a new plan of a ledger not in US dollars starts with it off). */
  social_security_enabled: boolean;
  spending_curve: RetirementSpendingCurve;
  phases: { slow_go_age: number; slow_go_percent: number; no_go_age: number; no_go_percent: number };
  /** Success also needs the ending balance at or above this, in today's dollars. */
  target: { min_ending_balance: string };
  /**
   * The market simulation (retirementSimulation.ts): how many paths, the seed they are drawn from
   * (the same seed gives the same run), and the success rate the "spending supported at X%
   * confidence" is solved for.
   */
  simulation: {
    paths: number;
    seed: number;
    target_success_percent: number;
    /** Whether one company's stock that is a large part of the savings swings by itself too (retirementOwnStock.ts). */
    single_stock_swings: boolean;
  };
  /**
   * After the death of an adult of the plan (self, spouse or partner), with another living on: the
   * household's spending (budget lines and expense cash flows) as a percent of what it would have
   * been, from the year after the death.
   */
  survivor_spending_percent: number;
  /** Stock grants (RSUs; retirementStock.ts). The maps are by person or by security, and a scenario's replaces the base's whole. */
  stock_grants: {
    count: (typeof STOCK_GRANT_COUNTS)[number];
    /** For `until`: vests on or before it count. */
    count_until: string | null;
    /** A person's last day at the job, after which their vests are lost: absent, they work to retirement. */
    last_days: Record<string, string>;
    price: (typeof STOCK_GRANT_PRICES)[number];
    /** For `own`: a price per share by security, as text. One without is priced as by default. */
    own_prices: Record<string, string>;
    after_vest: (typeof STOCK_GRANT_AFTER_VEST)[number];
    /** "What if the price falls?": percent off a stock's shares, held and unvested, from the plan's start. */
    price_drops: Record<string, number>;
  };
  /**
   * "What if I'm laid off?" (retirementWork.ts): one person's pay, contributions and vests stop
   * after the last day; the severance is paid as wages that month; after the months without pay
   * the next job's salary runs to retirement (null: the same salary; '0': no next job). Their
   * contributions don't start again: a next job's own plan is unknown.
   */
  layoff: { enabled: boolean; person_uuid: string | null; last_day: string | null; severance: string; months_without_pay: number; next_salary: string | null };
}

export const DEFAULT_RETIREMENT_SETTINGS: RetirementPlanSettings = {
  inflation_percent: 2.4,
  healthcare_extra_inflation_percent: 1.5,
  education_extra_inflation_percent: 1.5,
  return_set: 'vanguard_2026_09',
  custom_returns: { stock_percent: 5.8, bond_percent: 4.3, cash_percent: 3.0 },
  withdrawal_order: 'conventional',
  tax_mode: 'federal',
  state_tax_percent: 0,
  taxable_gains_share_percent: 50,
  effective_tax_percent: {
    traditional: 15,
    taxable: 5,
    roth: 0,
    hsa: 0,
    '529': 0,
    cash: 0,
    pension: 15,
    salary: 22,
    social_security: 10,
  },
  ss_cut: { enabled: true, from_year: 2033, percent: 22 },
  social_security_enabled: true,
  spending_curve: 'flat',
  phases: { slow_go_age: 75, slow_go_percent: -10, no_go_age: 85, no_go_percent: -20 },
  target: { min_ending_balance: '0.00' },
  simulation: { paths: 1_000, seed: 20_261_116, target_success_percent: 85, single_stock_swings: true },
  survivor_spending_percent: 75,
  stock_grants: { count: 'none', count_until: null, last_days: {}, price: 'lower_of_median_and_today', own_prices: {}, after_vest: 'sell', price_drops: {} },
  layoff: { enabled: false, person_uuid: null, last_day: null, severance: '0.00', months_without_pay: 6, next_salary: null },
};

/** A settings document with every key optional, nested ones too: a scenario's, or a base's as stored. Unknown keys are refused. */
export const retirementPlanSettingsPatchSchema = z.strictObject({
  inflation_percent: percent(-5, 20).optional(),
  healthcare_extra_inflation_percent: percent(-10, 20).optional(),
  education_extra_inflation_percent: percent(-10, 20).optional(),
  return_set: retirementReturnSetId.optional(),
  custom_returns: z.strictObject(returnsShape).partial().optional(),
  withdrawal_order: retirementWithdrawalOrder.optional(),
  tax_mode: retirementTaxMode.optional(),
  state_tax_percent: percent(0, 20).optional(),
  taxable_gains_share_percent: percent(0, 100).optional(),
  effective_tax_percent: z.strictObject(taxShape).partial().optional(),
  ss_cut: z.strictObject(ssCutShape).partial().optional(),
  social_security_enabled: z.boolean().optional(),
  spending_curve: retirementSpendingCurve.optional(),
  phases: z
    .strictObject(phasesShape)
    .partial()
    .refine((p) => p.slow_go_age === undefined || p.no_go_age === undefined || p.slow_go_age < p.no_go_age, {
      message: PHASES_ORDER_MESSAGE,
      path: ['slow_go_age'],
    })
    .optional(),
  target: z.strictObject(targetShape).partial().optional(),
  simulation: z.strictObject(simulationShape).partial().optional(),
  survivor_spending_percent: percent(0, 100).optional(),
  stock_grants: z.strictObject(stockGrantsShape).partial().optional(),
  layoff: z.strictObject(layoffShape).partial().optional(),
});
export type RetirementPlanSettingsPatch = z.infer<typeof retirementPlanSettingsPatchSchema>;

/** A full settings document: a stored or sent partial one, with the defaults filled in. */
export const retirementPlanSettingsSchema: z.ZodType<RetirementPlanSettings, unknown> = retirementPlanSettingsPatchSchema
  .transform((patch) => mergeRetirementSettings(DEFAULT_RETIREMENT_SETTINGS, patch))
  // One phase age sent, the other the default's: the order is checked on the merged document.
  .superRefine((settings, context) => {
    const problem = phasesProblem(settings);
    if (problem) context.addIssue({ code: 'custom', message: problem, path: ['phases', 'slow_go_age'] });
  });

/** Why a whole settings document's spending phases can't be used (slow-go must start before no-go), or null. */
export function phasesProblem(settings: Pick<RetirementPlanSettings, 'phases'>): string | null {
  return settings.phases.slow_go_age < settings.phases.no_go_age ? null : PHASES_ORDER_MESSAGE;
}

/** Copies the patch's defined keys over `base`, one nested object deep (the settings' depth). */
export function mergeRetirementSettings(base: RetirementPlanSettings, ...patches: readonly RetirementPlanSettingsPatch[]): RetirementPlanSettings {
  let out: RetirementPlanSettings = base;
  for (const patch of patches) {
    out = {
      inflation_percent: patch.inflation_percent ?? out.inflation_percent,
      healthcare_extra_inflation_percent: patch.healthcare_extra_inflation_percent ?? out.healthcare_extra_inflation_percent,
      education_extra_inflation_percent: patch.education_extra_inflation_percent ?? out.education_extra_inflation_percent,
      return_set: patch.return_set ?? out.return_set,
      custom_returns: overlay(out.custom_returns, patch.custom_returns),
      withdrawal_order: patch.withdrawal_order ?? out.withdrawal_order,
      tax_mode: patch.tax_mode ?? out.tax_mode,
      state_tax_percent: patch.state_tax_percent ?? out.state_tax_percent,
      taxable_gains_share_percent: patch.taxable_gains_share_percent ?? out.taxable_gains_share_percent,
      effective_tax_percent: overlay(out.effective_tax_percent, patch.effective_tax_percent),
      ss_cut: overlay(out.ss_cut, patch.ss_cut),
      social_security_enabled: patch.social_security_enabled ?? out.social_security_enabled,
      spending_curve: patch.spending_curve ?? out.spending_curve,
      phases: overlay(out.phases, patch.phases),
      target: overlay(out.target, patch.target),
      simulation: overlay(out.simulation, patch.simulation),
      survivor_spending_percent: patch.survivor_spending_percent ?? out.survivor_spending_percent,
      stock_grants: overlay(out.stock_grants, patch.stock_grants),
      layoff: overlay(out.layoff, patch.layoff),
    };
  }
  return out;
}

/** `base` with the patch's defined values over it, so an undefined one doesn't blank a base value. */
function overlay<T extends object>(base: T, patch: { [K in keyof T]?: T[K] | undefined } | undefined): T {
  if (!patch) return base;
  const out = { ...base };
  for (const key of Object.keys(patch) as (keyof T)[]) {
    const value = patch[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** The nominal returns a plan's settings choose. */
export function settingsReturns(settings: RetirementPlanSettings): RetirementReturns {
  if (settings.return_set === 'custom') return settings.custom_returns;
  const set = RETIREMENT_RETURN_SETS[settings.return_set];
  return { stock_percent: set.stock_percent, bond_percent: set.bond_percent, cash_percent: set.cash_percent };
}
