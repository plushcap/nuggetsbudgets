import { addMonthsToDay, monthIndexOf } from './retirementDates.js';
import type {
  EarliestRetirement,
  ModelTaxTreatment,
  PersonSocialSecurityYear,
  PersonHealthcareYear,
  ProjectionYear,
  ProjectionYearRothLayers,
  ProjectionYearTax,
  RetirementFilingStatus,
  RetirementMilestone,
  RetirementModel,
  RetirementModelAccount,
  RetirementModelCashFlow,
  RetirementModelPerson,
  RetirementProjection,
  RothOrdering,
  SustainableSpending,
  TreatmentCents,
} from './retirementModel.js';
import { MODEL_TAX_TREATMENTS } from './retirementModel.js';
import { settingsReturns, type RetirementPlanSettings } from './retirementSettings.js';
import { deathMonthIndex, marriedCouple, socialSecurityPlans, type PersonSocialSecurityPlan } from './retirementSocialSecurity.js';
import { additionalMedicareTax, payrollTax, requiredDistributionCents, returnTax, taxYearParams, type ReturnTax, type TaxYearParams } from './retirementTax.js';
import { SEP_WAGE_SHARE, contributionLimitsFor } from './retirementContributionLimits.js';
import { personWorks } from './retirementWork.js';
import { CHILD_HEALTHCARE_RELATIONSHIPS, DEFAULT_CHILD_COVER_UNTIL_AGE, DEFAULT_MEDICARE_MONTHLY_CENTS, HSA_QUALIFIED_MEDICARE_SHARE, MEDICARE_AGE_MONTHS, defaultPre65MonthlyCents } from './retirementHealthcare.js';
import { flowRealRate, flowSpan, flowYearCents, milestoneMonthIndex, modelTiming, realRate } from './retirementTiming.js';

/**
 * The deterministic retirement projection, and the two solvers built on it. Pure: the same model
 * gives the same answer, in the browser (on every edit) and on the server.
 *
 * Assumptions:
 * - **Real dollars.** Everything is in today's dollars. An account grows at its real return,
 *   (1 + nominal − fee) / (1 + inflation) − 1, the nominal from its override or its allocation and
 *   the plan's return set. General spending stays level; healthcare and education grow by their
 *   extra inflation, (1 + i + extra) / (1 + i) − 1; an `inflation_class` of `none` is a fixed
 *   nominal amount, so it shrinks. A flow with a nominal COLA grows by (1 + cola) / (1 + i) − 1
 *   (below inflation, it shrinks). Social Security is real (its COLA is inflation), cut by the
 *   plan's `ss_cut` from that year. Salaries grow by their real growth; contributions are level.
 *   An expense flow's growth counts from the start year, as its amount is today's. An income
 *   flow's amount is today's dollars at its own start (a pension's figure from its statement), so
 *   its growth (a COLA, or a fixed amount's shrinking) counts from the year it starts.
 * - **Annual steps by calendar year,** from the start date's year through the year the last
 *   adult of the plan (self, spouse or partner; any in-plan person when there is none) reaches
 *   their death age. The first year has only the months left of it
 *   (the start month counts), so its flows are those months' and its growth is
 *   (1 + r)^(months / 12) − 1. Within a year, timing is by month: salary to the month before
 *   retirement, Social Security from the claim month, a fate's change from its milestone's month.
 *   Ages go by months from the birth month (the day of the month is ignored), but for Social
 *   Security, which starts in the first month the person is the claim age throughout (SSA counts
 *   an age reached the day before the birthday: the birthday month for a birth on the 1st or 2nd,
 *   else the month after).
 * - **Who works** (personWorks): an in-plan person with a retirement age and wages to retire
 *   from, a salary above 0 or part-time work of their own. One without wages (at home, say) is not
 *   working, whatever their retirement age: they don't hold back the household's retirement and
 *   their accounts take no contributions, and the earliest-retirement solver leaves them out.
 * - **Deaths:** each in-plan person dies at the end of the year they reach their death age (a
 *   scenario's `death_age_years`, else their planning age); the projection runs to the last
 *   adult's death: the household is its adults, and a child left alone spends nothing of the plan's.
 *   Their salary, contributions and part-time income stop at it (a working person who dies is
 *   retired by it); their Social Security stops, and a married survivor's turns to the survivor
 *   benefit (retirementSocialSecurity.ts, with the spousal top-up while both live); a pension or
 *   annuity they own goes on at its `survivor_percent` (0 when unset); their accounts pass to the
 *   survivor unchanged. From the year after the death of an adult of the plan (self, spouse or
 *   partner), while another lives on, budget lines and expense flows are the settings'
 *   `survivor_spending_percent` of what they would have been. Deaths at the planning age count:
 *   a couple's survivor years run at that share too. The filing status is `married` while a married couple both live, else `single`.
 *   A death age at or below the person's age at the start (retirementModelWarnings says so,
 *   DEATH_AGE_PASSED) has them die at the end of the start year or before it. When no adult of the
 *   plan is alive in a year (every death age already passed: then the start year is the only
 *   one), that year has no income, spending, contributions or tax: the accounts only grow.
 * - **Each year:** income (salary, Social Security, income flows); spending (budget lines by fate,
 *   with the curve, and expense flows); the members' contributions, paid from the household's
 *   income, and the employers', on top, each within the IRS limits and the person's wages
 *   (retirementContributionLimits.ts; what they cut is reported for CONTRIBUTION_CAPPED); then
 *   taxes and the net. A debt (an included balance below 0) is paid first, out of the surplus or
 *   with the withdrawal; what the year can't pay stays a debt, which doesn't grow, never a
 *   shortfall. A surplus goes into the first taxable account of its own, else the first cash one
 *   (never a mixed account's part); with neither, into an implicit cash bucket, "Unallocated
 *   savings" (UNALLOCATED_SAVINGS_UUID), kept at the cash return and drawn on as cash
 *   (SURPLUS_NO_ACCOUNT says so). A shortfall is withdrawn in the withdrawal order, grossed up so
 *   its net covers the need. What no account can cover is the year's shortfall. Last, growth on
 *   the year-end balance.
 * - **Taxes, `federal` mode** (the default; retirementTax.ts has the tax itself): first the year's
 *   required minimum distributions from traditional money (a traditional account's, or a mixed
 *   account's traditional part), from the owner's start age (73 born 1951–1959, 75 from 1960): the
 *   bucket's balance at the start of the year (the prior year-end's) ÷ the Uniform Lifetime divisor
 *   at the owner's age that year, a part first year its months' share. The owner is the account's
 *   in-plan owner, else the first in-plan person. After their death a spouse rolls it over (the
 *   spouse's own age governs); anyone else (an unmarried partner) inherits it under the 10-year
 *   rule: drawn evenly over the ten years after the death (each year the start-of-year balance over
 *   the years left), all of it by the tenth. A distribution is income, taxed as ordinary; what isn't
 *   needed is saved as a surplus, after its tax. Then the tax on the year's income and the
 *   withdrawal: the withdrawal is solved so that its net, after the tax it adds, covers the need (a
 *   fixed-point iteration on the gross: each step adds what is still short, so it rises to the
 *   least gross that covers it; the tax only grows with the gross, at a marginal rate below 100%).
 *   A taxable account's withdrawal is its `gains_fraction` (else the plan's gains share) long-term
 *   gains; a mixed account's after-tax part's is that share of ordinary income (a workplace plan's
 *   after-tax earnings); traditional and pension money is ordinary income; HSA, 529 and cash
 *   are untaxed. Roth money with no layers recorded is untaxed too, at any age; an account with
 *   layers (`roth_layers`) has its withdrawals taken in the IRS's order (an IRA's contributions,
 *   then conversions oldest first, then earnings; a workplace plan's designated Roth money pro rata
 *   between its basis and earnings, and within the basis by layer): contributions free; a
 *   conversion owes the 10% if taken within five tax years of its own (the conversion year the
 *   first) before 59½; earnings are income unless taken from 59½ once five tax years have passed
 *   since the first Roth contribution's, and owe the 10% before 59½. A workplace plan's exceptions
 *   (a 457(b)'s, the rule of 55) cover its Roth money as its traditional. Growth goes to the
 *   earnings (the balance less the basis), new Roth contributions (the member's and an employer's)
 *   add to the contributions. In the flat mode taxable earnings are taxed at the traditional rate. An employer's Roth contribution is the employee's ordinary income (not wages for
 *   payroll tax). Payroll tax is on each person's wages (salary and part-time pay) less their HSA
 *   contributions. A part first year is taxed as its months' share of a whole year at its pace:
 *   the recurring income made annual, the tax times months / 12; a lump (a once or every-N-years
 *   flow, and the part of the withdrawal that pays for one) is not made annual but taxed whole, at
 *   what it adds on top of that annual income (see taxWith). The filing status is the year's: a
 *   joint return while a married couple both live, else single (an unmarried couple two single
 *   returns, the income split evenly).
 * - **Taxes, `flat` mode:** the flat effective rates, salary (and a Roth match) taxed less the
 *   pre-tax (traditional, HSA) contributions, each withdrawal grossed up by its treatment's rate.
 *   No required distributions.
 * - **Withdrawal order:** `conventional` is cash, taxable, traditional, pension, Roth, 529, HSA,
 *   accounts in their given order within a treatment; `proportional` takes from every account in
 *   proportion to its balance. A traditional account with a Roth part is two buckets from the
 *   start, each withdrawn, taxed and reported by its own treatment.
 * - **Spending:** a fate's milestone, when missing, is the household's retirement: when the
 *   last in-plan person who works retires, or the start when no one works (see
 *   householdRetirementIndex). The curve applies after that retirement: `smile` is −1% real a
 *   year for the first ten years and −2% for the next ten, then level, counted from that
 *   retirement (a household already retired: from the latest past retirement age of its adults,
 *   else the start); `phases` steps by the age of the first adult of the plan alive that year. The
 *   contributions of an account with no owner in the plan run to it.
 * - **Cash flows:** `monthly` for each month it runs; `annual` spread over the months it runs;
 *   `once` a lump in its start's month (one already past never happens); with `every_n_years`, an
 *   annual or once flow is a lump at its start and every N years after, until its end.
 * - **Money** is integer cents, rounded at each step; rates are floats applied with Math.round.
 */

/** What a solver varies: one person's retirement age, and scales on spending. */
export interface ProjectionOptions {
  retirement_override?: { person_uuid: string; age_months: number };
  /** Scales budget lines and expense flows marked essential. Default 1. */
  essential_multiplier?: number;
  /** Scales the others. Default 1. */
  optional_multiplier?: number;
  /**
   * For the solvers, which only ask whether a plan succeeds: stop after the first year with a
   * shortfall. The years then end there and the summary is that far (`success` false, as it would
   * be anyway). Default false.
   */
  stop_at_shortfall?: boolean;
  /**
   * One market path for a simulation (retirementSimulation.ts): each asset class's real return,
   * as a fraction, in each year from the start year (index 0; the first, part year's as an
   * annual rate). It replaces the return set's constant returns in the growth step; see
   * {@link accountPathRate}. A year past a list's end grows at the constant return. Absent, the
   * projection is the deterministic one.
   */
  returns_path?: RetirementReturnsPath;
  /**
   * Filled in as the projection runs, for the model's warnings (retirementWarnings.ts): what went
   * into the implicit savings bucket, and each contribution the limits cut.
   */
  report?: ProjectionReport;
}

/** What a projection noticed on the way: see {@link ProjectionOptions.report}. */
export interface ProjectionReport {
  /** Cents saved into the implicit "Unallocated savings" bucket over the plan (no taxable or cash account to save in). */
  unallocated_saved_cents: number;
  /** Contributions cut, each year: by an IRS limit or by the person's wages. */
  capped: CappedContribution[];
  /** The additional tax on early withdrawals over the plan (EARLY_WITHDRAWAL_PENALTY), and its first and last years. */
  early_withdrawal_penalty_cents?: number;
  early_withdrawal_years?: number[];
  /**
   * Accounts whose Roth money the plan takes while its holder is under 59½ with no layers recorded
   * (ROTH_BASIS_MISSING): the plan takes it free of tax and the 10%, as if all contributions.
   */
  roth_basis_missing_account_uuids?: string[];
}

export interface CappedContribution {
  year: number;
  account_uuid: string;
  /** The person whose limits applied (the owner, else the first in-plan person); null with none. */
  person_uuid: string | null;
  /** The member's and the employer's contributions asked for, and what the plan paid in. */
  asked_cents: number;
  paid_cents: number;
  reason: 'irs_limit' | 'wages';
}

/** Real annual returns by asset class and year, as fractions: `stock[0]` is the start year's. */
export interface RetirementReturnsPath {
  stock: ArrayLike<number>;
  bond: ArrayLike<number>;
  cash: ArrayLike<number>;
}

const WITHDRAWAL_RANK: Record<ModelTaxTreatment, number> = { cash: 0, taxable: 1, traditional: 2, pension: 3, roth: 4, '529': 5, hsa: 6 };

const LATEST_RETIREMENT_MONTHS = 75 * 12;

/** 59½, in months of age: traditional money taken before it owes the 10% additional tax (26 USC 72(t)) unless an exception applies. */
export const EARLY_ACCESS_AGE_MONTHS = 59 * 12 + 6;
/** The additional tax on an early traditional withdrawal, and on an HSA's taken for other than medical costs before 65 (26 USC 223(f)(4)). */
export const EARLY_WITHDRAWAL_PENALTY = 0.1;
export const HSA_NON_MEDICAL_PENALTY = 0.2;
/** The rule of 55: a workplace plan of an employer left in or after the year the person turns 55 pays out without the 10% (26 USC 72(t)(2)(A)(v)). */
export const RULE_OF_55_AGE_YEARS = 55;

/** The implicit savings bucket's account uuid: a surplus with no taxable or cash account to go to. */
export const UNALLOCATED_SAVINGS_UUID = 'unallocated-savings';

/** A non-spouse beneficiary's inherited traditional money is all out by the tenth year after the death (SECURE Act). */
const INHERITED_YEARS = 10;

/**
 * Which IRS limit an account's contributions are under: a mixed account is a workplace plan; a
 * traditional or Roth account the kind the model says (`contribution_limit`: an IRA's, a SEP's, a
 * workplace plan's; absent, a workplace plan's; null, none but the wages: `wages`); an HSA its
 * own; any other kind none.
 */
function contributionLimitKind(account: RetirementModelAccount): 'workplace' | 'ira' | 'sep' | 'hsa' | 'wages' | 'inherited' | null {
  // An inherited account takes no contributions, whatever its treatment.
  if (account.contribution_limit === 'inherited') return 'inherited';
  switch (account.tax_treatment) {
    case 'mixed':
      return 'workplace';
    case 'traditional':
    case 'roth':
      return account.contribution_limit === undefined ? 'workplace' : (account.contribution_limit ?? 'wages');
    case 'hsa':
      return 'hsa';
    default:
      return null;
  }
}

/** The household's adults, whose deaths turn its spending to the survivor share, and whose last death ends the plan. */
const ADULT_RELATIONSHIPS: ReadonlySet<string> = new Set(['self', 'spouse', 'partner']);

// Who works: retirementWork.ts (Social Security's earnings record reads it too).
export { personWorks } from './retirementWork.js';

/** A split's parts above zero, largest first (ties in treatment order). */
function partsOf(split: Partial<Record<ModelTaxTreatment, number>>): [ModelTaxTreatment, number][] {
  const parts: [ModelTaxTreatment, number][] = [];
  for (const treatment of MODEL_TAX_TREATMENTS) {
    const fraction = split[treatment];
    if (fraction !== undefined && fraction > 0) parts.push([treatment, fraction]);
  }
  return parts.sort((a, b) => b[1] - a[1]);
}

/** An account's parts: a mixed account's split (taxable, should one be missing), else its one treatment. */
function accountParts(account: RetirementModelAccount): [ModelTaxTreatment, number][] {
  if (account.tax_treatment !== 'mixed') return [[account.tax_treatment, 1]];
  const parts = account.tax_split ? partsOf(account.tax_split) : [];
  return parts.length > 0 ? parts : [['taxable', 1]];
}

/**
 * `cents` split by the parts' fractions, each rounded, the rounding's remainder put on the largest
 * part (the first: partsOf sorts them), so the shares sum to `cents` exactly.
 */
export function splitCents(cents: number, parts: readonly (readonly [ModelTaxTreatment, number])[]): number[] {
  const total = parts.reduce((sum, [, fraction]) => sum + fraction, 0);
  if (parts.length === 0 || total <= 0) return parts.map(() => 0);
  const shares = parts.map(([, fraction]) => Math.round((cents * fraction) / total));
  const remainder = cents - shares.reduce((sum, share) => sum + share, 0);
  let largest = 0;
  parts.forEach(([, fraction], i) => {
    if (fraction > (parts[largest]?.[1] ?? 0)) largest = i;
  });
  shares[largest] = (shares[largest] ?? 0) + remainder;
  return shares;
}

interface Bucket {
  treatment: ModelTaxTreatment;
  balance: number;
  /** Real annual return. */
  rate: number;
  /** Withdrawal tax, as a fraction. */
  tax: number;
  index: number;
  account: RetirementModelAccount;
  /** A Roth bucket's layers, when its account has them recorded (roth_layers). */
  roth?: RothState;
}

/**
 * A Roth bucket's layers as the projection runs: what is left of its contributions and of each
 * conversion; the rest of the balance is earnings, so growth (and a loss) is the earnings' without
 * a step of its own. The rates are the year's, set before its withdrawal.
 */
interface RothState {
  ordering: RothOrdering;
  contributions: number;
  /**
   * The conversions left, oldest first: the tax year of each, its cents, and of them the part that
   * was taxable when converted (only that owes the 10% within the five years: 26 USC
   * 408A(d)(3)(F)), which comes out of the conversion first (Treas. Reg. 1.408A-6, Q&A 8).
   */
  convYears: number[];
  convCents: number[];
  convTaxable: number[];
  /** The tax year the five-year clock of the earnings starts in. */
  firstYear: number;
  /** This year: the share of the earnings taken that is taxed as income (not a qualified distribution). */
  earningsOrdinary: number;
  /** This year: the additional tax's rate on earnings, and on a conversion inside its five years, taken early with no exception. */
  earlyPenalty: number;
}

/** A conversion owes the 10% on what is taken within five tax years of its own, the conversion year the first (26 USC 408A(d)(3)(F)). */
const CONVERSION_YEARS = 5;
/** Earnings are a qualified distribution from 59½ once five tax years have passed since the first Roth contribution's (26 USC 408A(d)(2)). */
const QUALIFIED_YEARS = 5;

/** A place in a year's withdrawal order: a bucket, or a layered Roth bucket's free part (`freeOnly`) or its rest. */
interface YearSlot {
  bucket: Bucket;
  freeOnly: boolean;
  rank: number;
}

interface PersonState {
  person: RetirementModelPerson;
  birthIndex: number;
  birthYear: number;
  /** The first month not worked. */
  retireIndex: number;
  /** In the plan with a retirement age: working, or retired by that age. */
  works: boolean;
  /** The first month after the year they die in (their death age, else their planning age). */
  endIndex: number;
  /** Their Social Security: own, spousal and survivor. */
  ss: PersonSocialSecurityPlan | undefined;
  /**
   * The month the rule of 55 frees their workplace plans from the 10% early-withdrawal tax: the
   * month they leave work, when that is in or after the year they turn 55 (an already retired
   * person's stored retirement age counts); null when it doesn't apply.
   */
  ruleOf55Index: number | null;
}

const zeroTreatments = (): TreatmentCents => ({ taxable: 0, traditional: 0, roth: 0, hsa: 0, '529': 0, cash: 0, pension: 0 });

/** Months of [from, to) inside [yearStart, yearEnd). */
const overlap = (yearStart: number, yearEnd: number, from: number, to: number): number => Math.max(0, Math.min(yearEnd, to) - Math.max(yearStart, from));

/** Cents from a decimal amount ('1234.5'): the settings' target. */
function decimalCents(text: string): number {
  const [whole = '0', fraction = ''] = text.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2));
}

/** An account's real return a year: its nominal (its override, or its allocation at the plan's return set), less its fee, over inflation. */
function accountRealRate(account: RetirementModelAccount, settings: RetirementPlanSettings): number {
  const returns = settingsReturns(settings);
  const nominal =
    account.expected_return_percent ??
    account.allocation.stock * returns.stock_percent + account.allocation.bond * returns.bond_percent + account.allocation.cash * returns.cash_percent;
  return (1 + (nominal - account.fee_percent) / 100) / (1 + settings.inflation_percent / 100) - 1;
}

/**
 * An account's real return in one year of a returns path: each class's real return made nominal
 * at the plan's inflation, weighted by the account's allocation, less its fee, made real again. An
 * account with a return override keeps its override as the mean and moves with its allocation's
 * classes: the override plus the year's allocation-weighted nominal return less the allocation's
 * expected one. So a path at the return set's own returns gives the constant rate (to rounding).
 */
function accountPathRate(account: RetirementModelAccount, settings: RetirementPlanSettings, path: RetirementReturnsPath, elapsed: number): number {
  const i = settings.inflation_percent / 100;
  const real = (list: ArrayLike<number>, fallback: number): number => (elapsed < list.length ? (list[elapsed] ?? fallback) : fallback);
  const returns = settingsReturns(settings);
  const expected = { stock: (1 + returns.stock_percent / 100) / (1 + i) - 1, bond: (1 + returns.bond_percent / 100) / (1 + i) - 1, cash: (1 + returns.cash_percent / 100) / (1 + i) - 1 };
  const nominalOf = (r: number): number => ((1 + r) * (1 + i) - 1) * 100;
  const { allocation } = account;
  const pathNominal =
    allocation.stock * nominalOf(real(path.stock, expected.stock)) + allocation.bond * nominalOf(real(path.bond, expected.bond)) + allocation.cash * nominalOf(real(path.cash, expected.cash));
  const nominal =
    account.expected_return_percent === null
      ? pathNominal
      : account.expected_return_percent +
        pathNominal -
        (allocation.stock * returns.stock_percent + allocation.bond * returns.bond_percent + allocation.cash * returns.cash_percent);
  // A draw far down, with a fee or an override below the set's, can fall past −100%: a total loss at worst.
  return Math.max(-1, (1 + (nominal - account.fee_percent) / 100) / (1 + i) - 1);
}

/** Taking `gross` from a bucket taxed at `tax`: what reaches the household. */
const netOf = (gross: number, tax: number): number => gross - Math.round(gross * tax);

/**
 * The household's retirement for a model as a month index (months since year 0), as the projection
 * counts it (modelTiming, retirementTiming.ts): when the last in-plan person who works stops; the
 * start when no one does. The latest, not the earliest: while one adult still works the household
 * is still earning. The default milestone (a fate's, a cash flow's `retirement` with no person), the
 * curve's start and the contributions of an account with no owner all count from it.
 */
export function householdRetirementMonthIndex(model: RetirementModel, options: ProjectionOptions = {}): number {
  return modelTiming(model, options.retirement_override).householdRetireIndex;
}

/**
 * Each spending line's amount a month as the household retires (householdRetirementMonthIndex),
 * by its fate alone, keyed by budget item uuid: the line's `monthly_cents` while it goes on then
 * (continues; ends at a later milestone; starts at that month or before), the changed amount once
 * a change has come (changes, at that month or before), and 0 when it is excluded, has ended or
 * hasn't started. Today's dollars, as `monthly_cents` is: before the line's inflation class, the
 * spending curve and any scaling the projection does, which its years add.
 */
export function spendingAtRetirementCents(model: RetirementModel, options: ProjectionOptions = {}): Map<string, number> {
  const timing = modelTiming(model, options.retirement_override);
  const retire = timing.householdRetireIndex;
  const out = new Map<string, number>();
  for (const item of model.spending) {
    const milestone = milestoneMonthIndex(timing, item.milestone);
    const reached = milestone <= retire;
    let cents: number;
    switch (item.fate) {
      case 'excluded':
        cents = 0;
        break;
      case 'ends':
        cents = reached ? 0 : item.monthly_cents;
        break;
      case 'starts':
        cents = reached ? item.monthly_cents : 0;
        break;
      case 'changes':
        cents = reached ? Math.round(item.monthly_cents * Math.max(0, 1 + (item.change_percent ?? 0) / 100)) : item.monthly_cents;
        break;
      default:
        cents = item.monthly_cents;
    }
    out.set(item.budget_item_uuid, cents);
  }
  return out;
}

/** The least gross whose net is at least `need`. */
function grossFor(need: number, tax: number): number {
  let gross = Math.ceil(need / (1 - tax));
  while (netOf(gross, tax) < need) gross += 1;
  while (gross > 0 && netOf(gross - 1, tax) >= need) gross -= 1;
  return gross;
}

/** The federal tax mode's combined answer over a year's returns. */
interface YearTax {
  total: number;
  federal_ordinary: number;
  capital_gains: number;
  niit: number;
  state: number;
  taxable_social_security: number;
  agi: number;
  taxable_income: number;
  marginal_rate_percent: number;
}

const ZERO_YEAR_TAX: YearTax = { total: 0, federal_ordinary: 0, capital_gains: 0, niit: 0, state: 0, taxable_social_security: 0, agi: 0, taxable_income: 0, marginal_rate_percent: 0 };

/** The year's returns' tax on household income split evenly over them. */
function householdTax(returns: readonly { params: TaxYearParams; filers65: number }[], ordinary: number, socialSecurity: number, gains: number, statePercent: number): YearTax {
  const n = returns.length;
  if (n === 0) return ZERO_YEAR_TAX;
  if (n === 1) {
    const only = returns[0] as { params: TaxYearParams; filers65: number };
    return yearTaxOf(returnTax({ ordinary, social_security: socialSecurity, gains, filers_65: only.filers65 }, only.params, statePercent));
  }
  const out: YearTax = { ...ZERO_YEAR_TAX };
  for (const r of returns) {
    const t = returnTax({ ordinary: ordinary / n, social_security: socialSecurity / n, gains: gains / n, filers_65: r.filers65 }, r.params, statePercent);
    out.total += t.total;
    out.federal_ordinary += t.federal_ordinary;
    out.capital_gains += t.capital_gains;
    out.niit += t.niit;
    out.state += t.state;
    out.taxable_social_security += t.taxable_social_security;
    out.agi += t.agi;
    out.taxable_income += t.taxable_income;
    out.marginal_rate_percent = Math.max(out.marginal_rate_percent, t.marginal_rate_percent);
  }
  return out;
}

const yearTaxOf = (t: ReturnTax): YearTax => ({
  total: t.total,
  federal_ordinary: t.federal_ordinary,
  capital_gains: t.capital_gains,
  niit: t.niit,
  state: t.state,
  taxable_social_security: t.taxable_social_security,
  agi: t.agi,
  taxable_income: t.taxable_income,
  marginal_rate_percent: t.marginal_rate_percent,
});

/** The most steps the withdrawal's fixed point takes; it settles in a few dozen at the most. */
const GROSS_UP_MAX_STEPS = 500;

const FLAT_YEAR_TAX: ProjectionYearTax = {
  mode: 'flat',
  federal_ordinary_cents: 0,
  capital_gains_cents: 0,
  niit_cents: 0,
  state_cents: 0,
  payroll_cents: 0,
  total_cents: 0,
  taxable_social_security_cents: 0,
  rmd_cents: 0,
  agi_cents: 0,
  taxable_income_cents: 0,
  capital_gains_income_cents: 0,
  marginal_rate_percent: null,
  returns: 0,
  early_withdrawal_penalty_cents: 0,
};

export function projectRetirement(model: RetirementModel, options: ProjectionOptions = {}): RetirementProjection {
  const { settings } = model;
  const startIndex = monthIndexOf(model.start_date);
  const startYear = Math.floor(startIndex / 12);
  const essentialScale = options.essential_multiplier ?? 1;
  const optionalScale = options.optional_multiplier ?? 1;
  const targetCents = decimalCents(settings.target.min_ending_balance);

  // People. Social Security pays from the first month the person is the claim age throughout
  // (retirementSocialSecurity.ts): SSA counts an age attained the day before the birthday.
  // Social Security off (a household outside the US system): no one is paid any.
  const ssPlans = new Map(settings.social_security_enabled === false ? [] : socialSecurityPlans(model, options.retirement_override).map((plan) => [plan.person_uuid, plan]));
  // When things happen: one definition (retirementTiming.ts: each person's retirement, whether
  // they work, their death, the household's retirement), which the earnings record reads too.
  const timing = modelTiming(model, options.retirement_override);
  const states = new Map<string, PersonState>();
  for (const person of model.people) {
    const t = timing.people.get(person.uuid);
    if (!t) continue;
    states.set(person.uuid, {
      person,
      birthIndex: t.birthIndex,
      birthYear: Math.floor(t.birthIndex / 12),
      retireIndex: t.retireIndex,
      works: t.works,
      endIndex: t.endIndex,
      ss: ssPlans.get(person.uuid),
      ruleOf55Index: ((): number | null => {
        const left = t.works ? t.retireIndex : person.retirement_age_months !== null ? t.birthIndex + person.retirement_age_months : null;
        return left !== null && Math.floor(left / 12) >= Math.floor(t.birthIndex / 12) + RULE_OF_55_AGE_YEARS ? left : null;
      })(),
    });
  }
  const planStates = [...states.values()].filter((state) => state.person.in_plan);
  const firstPlan = planStates[0];
  const adultStates = planStates.filter((state) => ADULT_RELATIONSHIPS.has(state.person.relationship));
  const householdRetireIndex = timing.householdRetireIndex;
  // The household's employer cover, which keeps its children covered: it ends when the last working
  // adult of the plan retires; at the plan's start when no adult works (retirementHealthcare.ts).
  const workingAdults = adultStates.filter((state) => state.works);
  const familyCoverEnd = workingAdults.length ? Math.max(startIndex, ...workingAdults.map((state) => state.retireIndex)) : startIndex;
  const childStates = planStates.filter((state) => CHILD_HEALTHCARE_RELATIONSHIPS.has(state.person.relationship));
  const householdRetireYear = Math.floor(Math.max(householdRetireIndex, startIndex) / 12);
  // The household is its adults: the plan runs to the last adult's death (a child left alone spends
  // nothing of the plan's); with no adult in the plan, to the last in-plan person's.
  const lifeStates = adultStates.length > 0 ? adultStates : planStates;
  const lastYear = planStates.length ? Math.max(startYear, ...lifeStates.map((state) => state.endIndex / 12 - 1)) : startYear - 1;
  const couple = marriedCouple(model);
  const survivorSpending = Math.max(0, settings.survivor_spending_percent / 100);
  const federal = settings.tax_mode === 'federal';
  const gainsShare = Math.min(1, Math.max(0, settings.taxable_gains_share_percent / 100));
  // The smile counts its years from the household's retirement: while someone works, that's the
  // household retirement; a household already retired counts from the latest retirement age of its
  // adults that is already past (when they retired), else from the start.
  const smileOrigin = ((): number => {
    if (planStates.some((state) => state.works)) return householdRetireYear;
    const past = adultStates
      .filter((state) => state.person.retirement_age_months !== null)
      .map((state) => state.birthIndex + (state.person.retirement_age_months ?? 0))
      .filter((index) => index <= startIndex);
    return Math.floor((past.length ? Math.max(...past) : startIndex) / 12);
  })();
  // An HSA's family limit for a household of more than one person (see retirementContributionLimits.ts).
  const familyHsa = model.people.length > 1;
  const report = options.report;

  const milestoneIndex = (milestone: RetirementMilestone | null): number => milestoneMonthIndex(timing, milestone);

  // Accounts, as buckets: one per treatment, so a mixed account is one bucket per part of its split.
  const taxRate = (treatment: ModelTaxTreatment): number => settings.effective_tax_percent[treatment] / 100;
  const buckets: Bucket[] = [];
  const contributionsByAccount: {
    account: RetirementModelAccount;
    /** The first month it isn't paid: the owner's retirement, or the household's. */
    untilIndex: number;
    member: number;
    employer: number;
    /** Where the member's money goes, by fraction. */
    memberParts: [Bucket, number][];
    employerBucket: Bucket;
    /** The in-plan owner, whose wages an HSA contribution is taken from (free of payroll tax); null with none. */
    ownerUuid: string | null;
    /** Whose IRS limits apply: the in-plan owner, else the first in-plan person. */
    limitHolder: PersonState | undefined;
    /** Which limit: a workplace plan's, an IRA's, an HSA's; null for an account with none (taxable, cash, 529, pension). */
    limit: 'workplace' | 'ira' | 'sep' | 'hsa' | 'wages' | 'inherited' | null;
  }[] = [];
  for (const account of model.accounts) {
    if (!account.included) continue;
    const rate = accountRealRate(account, settings);
    const own = new Map<ModelTaxTreatment, Bucket>();
    const bucketOf = (treatment: ModelTaxTreatment): Bucket => {
      let bucket = own.get(treatment);
      if (!bucket) {
        bucket = { treatment, balance: 0, rate, tax: taxRate(treatment), index: buckets.length, account };
        buckets.push(bucket);
        own.set(treatment, bucket);
      }
      return bucket;
    };
    const split = accountParts(account);
    const shares = splitCents(account.balance_cents, split);
    split.forEach(([treatment], i) => {
      bucketOf(treatment).balance += shares[i] ?? 0;
    });
    const memberSplit = account.tax_treatment === 'mixed' && account.contribution_split ? partsOf(account.contribution_split) : split;
    // An employer's money: the plan's choice in a workplace account (mixed, traditional or Roth); any other kind takes it as its own.
    const workplace = account.tax_treatment === 'mixed' || account.tax_treatment === 'traditional' || account.tax_treatment === 'roth';
    const employerTreatment: ModelTaxTreatment = workplace ? account.employer_contribution_treatment : (split[0]?.[0] ?? 'taxable');
    // An owner's contributions stop when they retire; an account with no owner in the plan pays in
    // until the household retires (someone is still working until then).
    const owner = account.owner_person_uuid === null ? undefined : states.get(account.owner_person_uuid);
    const inPlanOwner = owner?.person.in_plan ? owner : undefined;
    contributionsByAccount.push({
      account,
      untilIndex: inPlanOwner ? inPlanOwner.retireIndex : householdRetireIndex,
      member: account.annual_contribution_cents,
      employer: account.annual_employer_contribution_cents,
      memberParts: memberSplit.map(([treatment, fraction]) => [bucketOf(treatment), fraction]),
      employerBucket: bucketOf(employerTreatment),
      ownerUuid: inPlanOwner ? inPlanOwner.person.uuid : null,
      limitHolder: inPlanOwner ?? firstPlan,
      limit: contributionLimitKind(account),
    });
    // The Roth bucket's layers, when the account has them (made above, by the balance or a contribution).
    const layers = account.roth_layers;
    const rothBucket = own.get('roth');
    if (layers && rothBucket) {
      const conversions = [...layers.conversions].filter((c) => c.cents > 0).sort((a, b) => a.tax_year - b.tax_year);
      rothBucket.roth = {
        ordering: layers.ordering,
        contributions: Math.max(0, layers.contributions_cents),
        convYears: conversions.map((c) => c.tax_year),
        convCents: conversions.map((c) => c.cents),
        convTaxable: conversions.map((c) => Math.min(c.cents, Math.max(0, c.taxable_cents ?? c.cents))),
        firstYear: layers.first_tax_year ?? startYear,
        earningsOrdinary: 1,
        earlyPenalty: 0,
      };
    }
  }
  // Where a surplus is saved: the first taxable account of its own, else the first cash account (never a
  // mixed account's part). With neither, an implicit cash bucket keeps it ("Unallocated savings"),
  // growing at the cash return and drawn on as cash; the model's warnings say so (SURPLUS_NO_ACCOUNT).
  let savingsBucket =
    buckets.find((bucket) => bucket.treatment === 'taxable' && bucket.account.tax_treatment === 'taxable') ??
    buckets.find((bucket) => bucket.treatment === 'cash' && bucket.account.tax_treatment === 'cash');
  const implicitSavings = savingsBucket === undefined;
  if (!savingsBucket) {
    const account: RetirementModelAccount = {
      uuid: UNALLOCATED_SAVINGS_UUID,
      name: 'Unallocated savings',
      balance_cents: 0,
      tax_treatment: 'cash',
      owner_person_uuid: null,
      included: true,
      annual_contribution_cents: 0,
      annual_employer_contribution_cents: 0,
      allocation: { stock: 0, bond: 0, cash: 1 },
      fee_percent: 0,
      expected_return_percent: null,
      tax_split: null,
      tax_split_as_of: null,
      contribution_split: null,
      employer_contribution_treatment: 'traditional',
      gains_fraction: null,
    };
    savingsBucket = { treatment: 'cash', balance: 0, rate: accountRealRate(account, settings), tax: taxRate('cash'), index: buckets.length, account };
    buckets.push(savingsBucket);
  }
  const savings: Bucket = savingsBucket;
  /** Save `cents` (a surplus): into the savings bucket, noted when it is the implicit one. */
  const save = (cents: number): void => {
    if (cents <= 0) return;
    savings.balance += cents;
    if (implicitSavings && report) report.unallocated_saved_cents += cents;
  };
  const withdrawalOrder = [...buckets].sort((a, b) => WITHDRAWAL_RANK[a.treatment] - WITHDRAWAL_RANK[b.treatment] || a.index - b.index);
  /** The in-plan person a bucket's money belongs to: its account's in-plan owner, else the first in-plan person. */
  const holderOf = (bucket: Bucket): PersonState | undefined => {
    const owner = bucket.account.owner_person_uuid === null ? undefined : states.get(bucket.account.owner_person_uuid);
    return owner?.person.in_plan ? owner : firstPlan;
  };
  /** The Roth buckets with layers, and whether any account has them (the years then carry their breakdown). */
  const rothBuckets = buckets.filter((bucket) => bucket.roth !== undefined);
  const anyLayers = rothBuckets.length > 0;
  /** The Roth buckets without layers: the plan can't tell what their early withdrawals owe (ROTH_BASIS_MISSING). */
  const unlayeredRoth = buckets.filter((bucket) => bucket.treatment === 'roth' && bucket.roth === undefined && bucket.account.uuid !== UNALLOCATED_SAVINGS_UUID);
  const traditionalRate = taxRate('traditional');
  // Required distributions: each traditional bucket with the in-plan person whose age governs it (its owner, else the first in-plan person).
  const rmdBuckets = federal
    ? buckets
        .filter((bucket) => bucket.treatment === 'traditional')
        .map((bucket) => {
          const owner = bucket.account.owner_person_uuid === null ? undefined : states.get(bucket.account.owner_person_uuid);
          return { bucket, holder: owner?.person.in_plan ? owner : firstPlan };
        })
    : [];
  /**
   * A taxable withdrawal's split into gains and ordinary income: a taxable account's gains share is
   * long-term gains; a mixed account's after-tax part's is ordinary income (a workplace plan's
   * after-tax earnings are taxed as ordinary income when they come out, never as gains).
   */
  const gainsFractionOf = (bucket: Bucket): number => (bucket.treatment === 'taxable' ? Math.min(1, Math.max(0, bucket.account.gains_fraction ?? gainsShare)) : 0);
  const afterTaxEarnings = (bucket: Bucket): boolean => bucket.treatment === 'taxable' && bucket.account.tax_treatment === 'mixed';

  const spendingRates = model.spending.map((item) => realRate(settings, item.inflation_class));
  const healthcareRate = realRate(settings, 'healthcare');
  const spendingMilestones = model.spending.map((item) => milestoneIndex(item.milestone));
  const flowRates = model.cash_flows.map((flow) => flowRealRate(settings, flow));
  const flowSpans = model.cash_flows.map((flow) => flowSpan(timing, flow));

  const curveFactor = (year: number, phaseState: PersonState | undefined): number => {
    switch (settings.spending_curve) {
      case 'flat':
        return 1;
      case 'smile': {
        const t = Math.max(0, year - smileOrigin);
        return 0.99 ** Math.min(t, 10) * 0.98 ** Math.min(Math.max(t - 10, 0), 10);
      }
      case 'phases': {
        if (!phaseState) return 1;
        const age = year - phaseState.birthYear;
        const { phases } = settings;
        if (age >= phases.no_go_age) return Math.max(0, 1 + phases.no_go_percent / 100);
        if (age >= phases.slow_go_age) return Math.max(0, 1 + phases.slow_go_percent / 100);
        return 1;
      }
    }
  };

  /** Whether a flow's year is a lump (a once flow, or one every N years) rather than a run of months. */
  const isLump = (flow: RetirementModelCashFlow): boolean => flow.frequency === 'once' || (flow.every_n_years !== null && flow.every_n_years >= 1);

  /** A flow's cents in a year (flowYearCents, retirementTiming.ts). */
  const flowCents = (flow: RetirementModelCashFlow, f: number, year: number): number =>
    flowYearCents(flow, flowSpans[f] ?? { from: startIndex, to: Number.POSITIVE_INFINITY }, flowRates[f] ?? 0, year, timing);

  /** 6. Growth for a year: at the constant rate, or at the year's rate on the returns path. A debt (a balance below 0) doesn't grow. */
  const grow = (elapsed: number, months: number): void => {
    const path = options.returns_path;
    const pathRates = path ? new Map<RetirementModelAccount, number>() : null;
    for (const bucket of buckets) {
      if (bucket.balance <= 0) continue;
      let rate = bucket.rate;
      if (path && pathRates) {
        const known = pathRates.get(bucket.account);
        rate = known ?? accountPathRate(bucket.account, settings, path, elapsed);
        if (known === undefined) pathRates.set(bucket.account, rate);
      }
      bucket.balance += Math.round(bucket.balance * ((1 + rate) ** (months / 12) - 1));
    }
  };

  const years: ProjectionYear[] = [];
  for (let year = startYear; year <= lastYear; year += 1) {
    const yearStart = Math.max(year * 12, startIndex);
    const yearEnd = (year + 1) * 12;
    const months = yearEnd - yearStart;
    const elapsed = year - startYear;

    // Who lives this year: a person dies at the end of the year they reach their death age.
    const aliveOf = (state: PersonState): boolean => year * 12 < state.endIndex;
    // The household's adults: a child's death (one in the plan) changes no one's spending.
    const survivorHousehold = adultStates.some((state) => !aliveOf(state)) && adultStates.some(aliveOf);
    const householdScale = survivorHousehold ? survivorSpending : 1;

    // No household alive (every adult's death age already passed: then the start year is the only
    // one): no income, spending, contributions or tax; the accounts only grow.
    if (planStates.length > 0 && !lifeStates.some(aliveOf)) {
      grow(elapsed, months);
      const balances = zeroTreatments();
      for (const bucket of buckets) balances[bucket.treatment] += bucket.balance;
      years.push({
        year,
        months,
        ages: planStates.map((state) => ({ person_uuid: state.person.uuid, age_years: year - state.birthYear })),
        alive: planStates.map((state) => ({ person_uuid: state.person.uuid, alive: aliveOf(state) })),
        filing_status: 'single',
        survivor_household: false,
        social_security_by_person: planStates.map((state) => ({ person_uuid: state.person.uuid, own_cents: 0, spousal_cents: 0, survivor_cents: 0, children_cents: 0, withheld_cents: 0, total_cents: 0 })),
        balances,
        total_balance_cents: MODEL_TAX_TREATMENTS.reduce((sum, treatment) => sum + balances[treatment], 0),
        income: { salary_cents: 0, social_security_cents: 0, pension_annuity_cents: 0, other_cents: 0, total_cents: 0 },
        spending: { essential_cents: 0, optional_cents: 0, total_cents: 0, healthcare_cents: 0, medical_cents: 0 },
        healthcare_by_person: [],
        contributions_cents: 0,
        withdrawals: zeroTreatments(),
        withdrawals_total_cents: 0,
        taxes_cents: 0,
        tax: federal ? { ...FLAT_YEAR_TAX, mode: 'federal', marginal_rate_percent: 0 } : FLAT_YEAR_TAX,
        surplus_cents: 0,
        shortfall_cents: 0,
        ...(anyLayers ? { roth_layers: { contributions_cents: 0, conversions_cents: 0, earnings_cents: 0, taxable_earnings_cents: 0, penalty_cents: 0 } } : {}),
      });
      continue;
    }

    // 1. Income.
    let salary = 0;
    const wagesByPerson: number[] = [];
    let socialSecurity = 0;
    /** Of it, the children's benefits: household income, not taxed to the household. */
    let childSocialSecurity = 0;
    const ssByPerson: PersonSocialSecurityYear[] = [];
    const ssCut = settings.ss_cut.enabled && year >= settings.ss_cut.from_year ? 1 - settings.ss_cut.percent / 100 : 1;
    for (const state of planStates) {
      const worked = overlap(yearStart, yearEnd, Number.NEGATIVE_INFINITY, state.retireIndex);
      const wages = Math.round(((state.person.annual_salary_cents * (1 + state.person.salary_growth_percent / 100) ** elapsed) * worked) / 12);
      salary += wages;
      wagesByPerson.push(wages);
      // Each stretch of their benefits (retirementSocialSecurity.ts), less what the earnings test
      // withholds this year, the plan's cut on what is left.
      const ss = state.ss;
      const gross = { own: 0, spousal: 0, survivor: 0, children: 0 };
      for (const pay of ss?.payments ?? []) gross[pay.kind] += pay.monthly_cents * overlap(yearStart, yearEnd, pay.start_index, pay.end_index);
      const withheldUncut = ss?.earnings_test?.withheld.find((w) => w.year === year)?.cents ?? 0;
      const own = Math.round(gross.own * ssCut);
      const spousal = Math.round(gross.spousal * ssCut);
      const survivor = Math.round(gross.survivor * ssCut);
      const children = Math.round(gross.children * ssCut);
      const withheld = Math.min(own + spousal + survivor + children, Math.round(withheldUncut * ssCut));
      const total = own + spousal + survivor + children - withheld;
      ssByPerson.push({ person_uuid: state.person.uuid, own_cents: own, spousal_cents: spousal, survivor_cents: survivor, children_cents: children, withheld_cents: withheld, total_cents: total });
      socialSecurity += total;
      // A child's benefit is the child's income, not the parents' (26 USC 86 taxes the beneficiary's own): its share of what is left is untaxed.
      const grossAll = own + spousal + survivor + children;
      childSocialSecurity += grossAll > 0 ? Math.round((children * total) / grossAll) : 0;
    }
    let pensionAnnuity = 0;
    let otherIncome = 0;
    let flowIncomeTax = 0;
    /** Taxable income flows, ordinary income in the federal mode. */
    let flowTaxable = 0;
    /** Of those, and of the year's cash, what comes as lumps (a once or every-N-years flow): see the part-year tax. */
    let lumpTaxable = 0;
    let lumpCash = 0;
    /** Part-time pay by person (its owner, else the first in-plan person alive): wages, for payroll tax and the contribution limits. */
    const partTimeByPerson = planStates.map(() => 0);
    let essential = 0;
    let optional = 0;
    /** The plan's own healthcare premiums (part of essential), and all of the year's spending of the healthcare class: what an HSA pays first. */
    let healthcare = 0;
    let medical = 0;
    const healthcareByPerson: PersonHealthcareYear[] = [];

    // 2. Spending: budget lines by fate, with the curve after retirement (phases by the age of the first adult alive).
    const curve = curveFactor(year, adultStates.find(aliveOf) ?? adultStates[0] ?? firstPlan);
    model.spending.forEach((item, s) => {
      if (item.fate === 'excluded' || item.monthly_cents === 0) return;
      const milestone = spendingMilestones[s] ?? householdRetireIndex;
      const segments: [number, number, number][] =
        item.fate === 'ends'
          ? [[Number.NEGATIVE_INFINITY, milestone, 1]]
          : item.fate === 'starts'
            ? [[milestone, Number.POSITIVE_INFINITY, 1]]
            : item.fate === 'changes'
              ? [
                  [Number.NEGATIVE_INFINITY, milestone, 1],
                  [milestone, Number.POSITIVE_INFINITY, Math.max(0, 1 + (item.change_percent ?? 0) / 100)],
                ]
              : [[Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, 1]];
      let weightedMonths = 0;
      for (const [from, to, factor] of segments) {
        const before = overlap(yearStart, yearEnd, from, Math.min(to, householdRetireIndex));
        const after = overlap(yearStart, yearEnd, Math.max(from, householdRetireIndex), to);
        weightedMonths += before * factor + after * factor * (item.follows_curve ? curve : 1);
      }
      const scale = (item.essential ? essentialScale : optionalScale) * householdScale;
      const cents = Math.round(item.monthly_cents * weightedMonths * (1 + (spendingRates[s] ?? 0)) ** elapsed * scale);
      if (item.essential) essential += cents;
      else optional += cents;
      if (item.inflation_class === 'healthcare') medical += cents;
    });

    // The plan's own healthcare for each adult with cover (retirementHealthcare.ts): a Marketplace
    // premium from the end of employer cover to 65, then Medicare, at healthcare's inflation. Per
    // person, so no survivor share: it stops at their death.
    for (const state of adultStates) {
      const cover = state.person.healthcare;
      if (!cover) continue;
      // One who doesn't work is on the family's employer cover until the last working adult retires.
      const coverEnd = state.works ? state.retireIndex : familyCoverEnd;
      const medicareAt = state.birthIndex + MEDICARE_AGE_MONTHS;
      const pre65 = overlap(yearStart, yearEnd, coverEnd, Math.min(medicareAt, state.endIndex));
      const medicare = overlap(yearStart, yearEnd, Math.max(medicareAt, coverEnd), state.endIndex);
      if (pre65 + medicare === 0) continue;
      const pre65Monthly = cover.pre65_monthly_cents ?? defaultPre65MonthlyCents(year - state.birthYear);
      const medicareMonthly = cover.medicare_monthly_cents ?? DEFAULT_MEDICARE_MONTHLY_CENTS;
      const growth = (1 + healthcareRate) ** elapsed * essentialScale;
      const cents = Math.round((pre65Monthly * pre65 + medicareMonthly * medicare) * growth);
      essential += cents;
      healthcare += cents;
      const pre65Cents = Math.round(pre65Monthly * pre65 * growth);
      healthcareByPerson.push({ person_uuid: state.person.uuid, pre65_months: pre65, pre65_cents: pre65Cents, medicare_months: medicare, medicare_cents: cents - pre65Cents });
      // What an HSA may pay tax-free (IRS Pub 969): Medicare's premiums from 65, not a Medigap
      // plan's, nor a Marketplace plan's before 65. Of the Medicare figure, Parts B and D's share.
      medical += Math.round(medicareMonthly * medicare * HSA_QUALIFIED_MEDICARE_SHARE * growth);
    }
    // Each child or dependent with cover: a Marketplace premium at their age from the end of the
    // family's employer cover to the month before their cover-until age (never Medicare), at
    // healthcare's inflation. Not a medical cost an HSA pays tax-free (a premium; IRS Pub 969).
    for (const state of childStates) {
      const cover = state.person.healthcare;
      if (!cover) continue;
      const untilAge = state.person.healthcare_cover_until_age ?? DEFAULT_CHILD_COVER_UNTIL_AGE;
      const coverStop = Math.min(state.birthIndex + untilAge * 12, state.birthIndex + MEDICARE_AGE_MONTHS, state.endIndex);
      const months = overlap(yearStart, yearEnd, familyCoverEnd, coverStop);
      if (months === 0) continue;
      const monthly = cover.pre65_monthly_cents ?? defaultPre65MonthlyCents(year - state.birthYear);
      const cents = Math.round(monthly * months * (1 + healthcareRate) ** elapsed * essentialScale);
      essential += cents;
      healthcare += cents;
      healthcareByPerson.push({ person_uuid: state.person.uuid, pre65_months: months, pre65_cents: cents, medicare_months: 0, medicare_cents: 0 });
    }

    model.cash_flows.forEach((flow, f) => {
      let raw = flowCents(flow, f, year);
      if (raw === 0) return;
      const lump = isLump(flow);
      if (flow.direction === 'income') {
        // After its owner's death: a pension or annuity at its survivor share, part-time work stops, other income goes on.
        const owner = flow.owner_person_uuid === null ? undefined : states.get(flow.owner_person_uuid);
        if (owner?.person.in_plan && !aliveOf(owner)) {
          if (flow.kind === 'pension' || flow.kind === 'annuity') raw *= (flow.survivor_percent ?? 0) / 100;
          else if (flow.kind === 'part_time') raw = 0;
          if (raw === 0) return;
        }
        const cents = Math.round(raw);
        if (flow.kind === 'pension' || flow.kind === 'annuity') pensionAnnuity += cents;
        else otherIncome += cents;
        if (flow.kind === 'part_time') {
          const worker = owner?.person.in_plan ? owner : (planStates.find(aliveOf) ?? firstPlan);
          const at = worker ? planStates.indexOf(worker) : -1;
          if (at >= 0) partTimeByPerson[at] = (partTimeByPerson[at] ?? 0) + cents;
        }
        if (lump) lumpCash += cents;
        if (flow.taxable) {
          flowTaxable += cents;
          if (lump) lumpTaxable += cents;
          // A pension or annuity at the pension rate; other income is ordinary income, at the salary rate.
          const rate = flow.kind === 'pension' || flow.kind === 'annuity' ? settings.effective_tax_percent.pension : settings.effective_tax_percent.salary;
          flowIncomeTax += Math.round((cents * rate) / 100);
        }
      } else {
        const cents = Math.round(raw * (flow.essential ? essentialScale : optionalScale) * householdScale);
        if (flow.essential) essential += cents;
        else optional += cents;
        if (flow.inflation_class === 'healthcare') medical += cents;
        if (lump) lumpCash -= cents;
      }
    });
    /** Each in-plan person's wages: salary and part-time pay. */
    const earnedByPerson = planStates.map((_, i) => (wagesByPerson[i] ?? 0) + (partTimeByPerson[i] ?? 0));

    // The traditional buckets' balances at the start of the year, the prior year-end's: what required distributions are figured on.
    const rmdBases = rmdBuckets.map(({ bucket }) => bucket.balance);

    // 3. Contributions while the owner works, within the IRS limits and the wages (contributionLimitsFor).
    let memberContributions = 0;
    let pretaxContributions = 0;
    /** Employer contributions put in as Roth: income to the employee (SECURE 2.0), ordinary income, not wages for payroll tax. */
    let employerRoth = 0;
    /** HSA contributions by in-plan owner ('' for an account with none in the plan). */
    const hsaByOwner = new Map<string, number>();
    let contributions = 0;
    const yearShare = months / 12;
    const used = new Map<string, number>();
    const usedOf = (key: string): number => used.get(key) ?? 0;
    const use = (key: string, cents: number): void => {
      used.set(key, usedOf(key) + cents);
    };
    let householdWagesLeft = earnedByPerson.reduce((sum, wages) => sum + wages, 0);
    const wagesLeft = new Map(planStates.map((state, i) => [state.person.uuid, earnedByPerson[i] ?? 0]));
    // A SEP's quarter is of the gross wages (before any contribution), whatever else is paid in first.
    const grossWages = new Map(wagesLeft);
    const householdGrossWages = householdWagesLeft;
    for (const entry of contributionsByAccount) {
      const percentOfSalary = entry.account.contribution_percent ?? null;
      const match = entry.account.employer_match ?? null;
      if ((entry.member === 0 && entry.employer === 0 && !percentOfSalary && !match) || entry.limit === 'inherited') continue;
      const worked = overlap(yearStart, yearEnd, Number.NEGATIVE_INFINITY, entry.untilIndex);
      if (worked === 0) continue;
      const holder = entry.limitHolder;
      // A percent of salary is of the salary the owner is paid this year (to their retirement, with its growth).
      const at = holder ? planStates.indexOf(holder) : -1;
      const salaryWages = at >= 0 ? (wagesByPerson[at] ?? 0) : 0;
      let member = percentOfSalary !== null ? Math.round((salaryWages * percentOfSalary) / 100) : Math.round((entry.member * worked) / 12);
      let employer = Math.round((entry.employer * worked) / 12);
      // The match: a percent of the member's money, on the part of it up to a percent of the salary.
      if (match && match.percent > 0) employer += Math.round((Math.min(member, Math.round((salaryWages * match.up_to_percent) / 100)) * match.percent) / 100);
      if (entry.limit !== null && holder) {
        const asked = member + employer;
        const who = holder.person.uuid;
        const limits = contributionLimitsFor(year, startYear, settings.inflation_percent, year - holder.birthYear, familyHsa);
        const part = (cents: number): number => Math.round(cents * yearShare);
        const wageRoom = Math.max(0, entry.ownerUuid === null ? householdWagesLeft : Math.min(wagesLeft.get(entry.ownerUuid) ?? 0, householdWagesLeft));
        let byLimit: number;
        if (entry.limit === 'workplace') {
          byLimit = Math.min(member, Math.max(0, part(limits.deferral_cents) - usedOf(`deferral:${who}`)));
        } else if (entry.limit === 'ira') {
          byLimit = Math.min(member, Math.max(0, part(limits.ira_cents) - usedOf(`ira:${who}`)));
        } else if (entry.limit === 'sep') {
          // All of it employer money: the member's and the employer's together within 415(c) and a
          // quarter of the gross wages, less what the person's SEPs took this year (other plans' and
          // IRAs' money doesn't reduce it).
          const wages = entry.ownerUuid === null ? householdGrossWages : (grossWages.get(entry.ownerUuid) ?? 0);
          const room = Math.max(0, Math.min(part(limits.annual_additions_cents), Math.round(Math.max(0, wages) * SEP_WAGE_SHARE)) - usedOf(`sep:${who}`));
          byLimit = Math.min(member, room);
          employer = Math.min(employer, room - byLimit);
        } else if (entry.limit === 'wages') {
          byLimit = member;
        } else {
          // The employer's HSA money counts against the limit too: the member's is cut first.
          const key = familyHsa ? 'hsa:household' : `hsa:${who}`;
          const room = Math.max(0, part(limits.hsa_cents) - usedOf(key));
          employer = Math.min(employer, room);
          byLimit = Math.min(member, room - employer);
        }
        // A SEP is employer money: its cap is its quarter of the gross wages, not the wages other
        // contributions leave; and it leaves the wages as they are for the others.
        const sep = entry.limit === 'sep';
        const paidMember = sep ? byLimit : Math.min(byLimit, wageRoom);
        member = paidMember;
        if (entry.limit === 'workplace') {
          // 415(c): the member's and the employer's money together, the catch-up aside, and at most the wages.
          const additions = part(limits.annual_additions_cents) + Math.min(paidMember, part(limits.catch_up_cents));
          employer = Math.min(employer, Math.max(0, additions - paidMember), Math.max(0, (entry.ownerUuid === null ? householdWagesLeft : (wagesLeft.get(entry.ownerUuid) ?? 0)) - paidMember));
          use(`deferral:${who}`, paidMember);
        } else if (entry.limit === 'ira') {
          use(`ira:${who}`, paidMember);
        } else if (entry.limit === 'sep') {
          use(`sep:${who}`, paidMember + employer);
        } else if (entry.limit === 'wages') {
          // No IRS limit read: only the wages.
        } else {
          use(familyHsa ? 'hsa:household' : `hsa:${who}`, paidMember + employer);
        }
        if (!sep) {
          householdWagesLeft -= paidMember;
          if (entry.ownerUuid !== null) wagesLeft.set(entry.ownerUuid, (wagesLeft.get(entry.ownerUuid) ?? 0) - paidMember);
        }
        if (report && member + employer < asked) {
          report.capped.push({ year, account_uuid: entry.account.uuid, person_uuid: who, asked_cents: asked, paid_cents: member + employer, reason: paidMember < byLimit ? 'wages' : 'irs_limit' });
        }
      }
      const memberShares = splitCents(member, entry.memberParts.map(([bucket, fraction]) => [bucket.treatment, fraction]));
      entry.memberParts.forEach(([bucket], i) => {
        const cents = memberShares[i] ?? 0;
        bucket.balance += cents;
        if (bucket.roth) bucket.roth.contributions += cents;
        if (bucket.treatment === 'traditional' || bucket.treatment === 'hsa') pretaxContributions += cents;
        if (bucket.treatment === 'hsa') hsaByOwner.set(entry.ownerUuid ?? '', (hsaByOwner.get(entry.ownerUuid ?? '') ?? 0) + cents);
      });
      entry.employerBucket.balance += employer;
      if (entry.employerBucket.roth) entry.employerBucket.roth.contributions += employer;
      if (entry.employerBucket.treatment === 'roth') employerRoth += employer;
      memberContributions += member;
      contributions += member + employer;
    }

    const income = salary + socialSecurity + pensionAnnuity + otherIncome;
    const spending = essential + optional;
    const withdrawals = zeroTreatments();
    let surplus = 0;
    let shortfall = 0;
    let taxes = 0;
    const allAlive = (uuids: readonly string[]): boolean => uuids.every((uuid) => { const state = states.get(uuid); return state !== undefined && aliveOf(state); });
    const filingStatus: RetirementFilingStatus = couple !== null && allAlive(couple) ? 'married' : 'single';
    let yearTax: ProjectionYearTax;

    // A debt (an included balance below 0, an overdrawn cash account say) is paid first: out of the
    // year's surplus, or with the withdrawal. What can't be paid stays a debt (it doesn't grow), never a shortfall.
    const debts: [Bucket, number][] = [];
    for (const bucket of buckets) {
      if (bucket.balance < 0) {
        debts.push([bucket, -bucket.balance]);
        bucket.balance = 0;
      }
    }
    const debt = debts.reduce((sum, [, owed]) => sum + owed, 0);

    // Early access: the share of the year each bucket's withdrawals owe the additional tax. Its
    // holder (the in-plan owner, else the first in-plan person) under 59½ for traditional money, no
    // exception applying (a 457(b)'s; a workplace plan's after the holder left work in or after
    // the year they turned 55; an heir's, after the holder's death); under 65 for an HSA's taken
    // for other than medical costs. Penalized traditional money comes after every other source
    // but an HSA's (whose penalty is higher), so the plan takes the free money first.
    /** The share of the year the bucket's holder (alive) is under 59½, 65 for an HSA: 0 for a holder who died (an heir's money owes no 10%). */
    const underAgeShare = (bucket: Bucket): number => {
      const holder = holderOf(bucket);
      if (!holder || !aliveOf(holder)) return 0;
      return overlap(yearStart, yearEnd, Number.NEGATIVE_INFINITY, holder.birthIndex + (bucket.treatment === 'hsa' ? MEDICARE_AGE_MONTHS : EARLY_ACCESS_AGE_MONTHS)) / months;
    };
    /**
     * The share of the year a withdrawal from the bucket owes the additional tax: under its age (59½,
     * 65 for an HSA) with no exception. A workplace plan's money, pre-tax and Roth alike: a 457(b)'s
     * never owes it, and the rule of 55 frees it from the month its holder left work in or after the year they turned 55.
     */
    const earlyShareOf = (bucket: Bucket): number => {
      const holder = holderOf(bucket);
      if (!holder || !aliveOf(holder)) return 0;
      if (bucket.treatment === 'hsa') return underAgeShare(bucket);
      if (bucket.account.early_withdrawal_exempt) return 0;
      let until = holder.birthIndex + EARLY_ACCESS_AGE_MONTHS;
      if (holder.ruleOf55Index !== null && (bucket.account.rule_of_55 ?? contributionLimitKind(bucket.account) === 'workplace')) until = Math.min(until, holder.ruleOf55Index);
      return overlap(yearStart, yearEnd, Number.NEGATIVE_INFINITY, until) / months;
    };
    const penaltyShare = new Map<Bucket, number>();
    // A Roth bucket's year: the earnings are income until they are a qualified distribution (from
    // 59½ once five tax years have passed since the first Roth contribution's; after the holder's
    // death, once the five years have), and what owes the 10% owes it for the early share of the year.
    for (const bucket of rothBuckets) {
      const roth = bucket.roth as RothState;
      roth.earningsOrdinary = year >= roth.firstYear + QUALIFIED_YEARS ? underAgeShare(bucket) : 1;
      roth.earlyPenalty = earlyShareOf(bucket) * EARLY_WITHDRAWAL_PENALTY;
    }
    // A Roth bucket with no layers taken while its holder is under 59½: said, once each (ROTH_BASIS_MISSING).
    const unlayeredEarly = new Set<Bucket>(report ? unlayeredRoth.filter((bucket) => underAgeShare(bucket) > 0) : []);
    const noteUnlayered = (bucket: Bucket, take: number): void => {
      if (take <= 0 || !report || !unlayeredEarly.has(bucket)) return;
      const list = (report.roth_basis_missing_account_uuids ??= []);
      if (!list.includes(bucket.account.uuid)) list.push(bucket.account.uuid);
    };
    const rothYear: ProjectionYearRothLayers | undefined = anyLayers
      ? { contributions_cents: 0, conversions_cents: 0, earnings_cents: 0, taxable_earnings_cents: 0, penalty_cents: 0 }
      : undefined;
    /** What {@link rothTake} last worked out: the income tax's base and the additional tax, in cents. */
    let rothOrdinary = 0;
    let rothPenalty = 0;
    /**
     * Taking `take` from a Roth bucket with layers: an IRA's contributions first, then its
     * conversions oldest first, then earnings; a workplace plan's pro rata, its basis (and within it
     * each layer) by its share of the balance. Sets rothOrdinary (the earnings taxed as income) and
     * rothPenalty (the 10% on conversions inside their five years and on earnings, taken early);
     * `apply` takes the layers and counts the year's breakdown. Allocates nothing.
     */
    const rothTake = (bucket: Bucket, roth: RothState, take: number, apply: boolean): void => {
      rothOrdinary = 0;
      rothPenalty = 0;
      if (take <= 0) return;
      let fromContributions: number;
      let fromConversions = 0;
      let penaltyFloat = 0;
      let earnings: number;
      if (roth.ordering === 'ira') {
        let left = take;
        fromContributions = Math.min(left, Math.max(0, roth.contributions));
        left -= fromContributions;
        for (let i = 0; i < roth.convCents.length && left > 0; i += 1) {
          const piece = Math.min(left, roth.convCents[i] ?? 0);
          if (piece <= 0) continue;
          const taxable = Math.min(piece, roth.convTaxable[i] ?? 0);
          if (year < (roth.convYears[i] ?? 0) + CONVERSION_YEARS) penaltyFloat += taxable * roth.earlyPenalty;
          fromConversions += piece;
          left -= piece;
          if (apply) {
            roth.convCents[i] = (roth.convCents[i] ?? 0) - piece;
            roth.convTaxable[i] = (roth.convTaxable[i] ?? 0) - taxable;
          }
        }
        earnings = left;
      } else {
        let basis = Math.max(0, roth.contributions);
        for (let i = 0; i < roth.convCents.length; i += 1) basis += roth.convCents[i] ?? 0;
        const balance = Math.max(0, bucket.balance);
        const basisPart = basis <= 0 ? 0 : balance <= basis ? Math.min(take, basis) : Math.min(basis, Math.round((take * basis) / balance));
        for (let i = 0; i < roth.convCents.length; i += 1) {
          const cents = roth.convCents[i] ?? 0;
          if (cents <= 0) continue;
          const piece = Math.min(cents, basisPart - fromConversions, Math.round((basisPart * cents) / basis));
          if (piece <= 0) continue;
          const taxable = Math.min(piece, roth.convTaxable[i] ?? 0);
          if (year < (roth.convYears[i] ?? 0) + CONVERSION_YEARS) penaltyFloat += taxable * roth.earlyPenalty;
          fromConversions += piece;
          if (apply) {
            roth.convCents[i] = cents - piece;
            roth.convTaxable[i] = (roth.convTaxable[i] ?? 0) - taxable;
          }
        }
        fromContributions = Math.min(Math.max(0, roth.contributions), basisPart - fromConversions);
        earnings = take - fromContributions - fromConversions;
      }
      penaltyFloat += earnings * roth.earlyPenalty;
      rothOrdinary = Math.round(earnings * roth.earningsOrdinary);
      rothPenalty = Math.round(penaltyFloat);
      if (apply) {
        roth.contributions -= fromContributions;
        if (rothYear) {
          rothYear.contributions_cents += fromContributions;
          rothYear.conversions_cents += fromConversions;
          rothYear.earnings_cents += earnings;
          rothYear.taxable_earnings_cents += rothOrdinary;
          rothYear.penalty_cents += rothPenalty;
        }
      }
    };
    for (const bucket of buckets) {
      if (bucket.treatment !== 'traditional' && bucket.treatment !== 'hsa') continue;
      const early = earlyShareOf(bucket);
      if (early > 0) penaltyShare.set(bucket, early);
    }
    const penaltyRateOf = (bucket: Bucket): number => (penaltyShare.get(bucket) ?? 0) * (bucket.treatment === 'hsa' ? HSA_NON_MEDICAL_PENALTY : EARLY_WITHDRAWAL_PENALTY);
    // Layered Roth money that owes tax or the 10% this year is drawn with penalized traditional
    // money (5.5), after the free money; its free part, the basis that comes out first without
    // either (an IRA's contributions, then its conversions up to the first owing the 10%), keeps
    // the Roth's own place. Such a bucket has two slots in the year's order: its free part, capped
    // (rothFreePrefix), and the rest. A workplace plan's take is always part earnings: one slot, costly.
    const costlyRoth = new Set<Bucket>();
    for (const bucket of rothBuckets) {
      const roth = bucket.roth as RothState;
      if (roth.earlyPenalty > 0 || roth.earningsOrdinary > 0) costlyRoth.add(bucket);
    }
    const rankOf = (bucket: Bucket): number => (bucket.treatment === 'traditional' && penaltyShare.has(bucket) ? 5.5 : WITHDRAWAL_RANK[bucket.treatment]);
    const yearSlots: YearSlot[] =
      penaltyShare.size === 0 && costlyRoth.size === 0
        ? withdrawalOrder.map((bucket) => ({ bucket, freeOnly: false, rank: 0 }))
        : withdrawalOrder
            .flatMap((bucket): YearSlot[] => {
              if (!costlyRoth.has(bucket)) return [{ bucket, freeOnly: false, rank: rankOf(bucket) }];
              const rest: YearSlot = { bucket, freeOnly: false, rank: 5.5 };
              return (bucket.roth as RothState).ordering === 'ira' ? [{ bucket, freeOnly: true, rank: rankOf(bucket) }, rest] : [rest];
            })
            .sort((a, b) => a.rank - b.rank || a.bucket.index - b.bucket.index);
    /**
     * What of a layered Roth IRA comes out first free of tax and the 10% this year, as its layers
     * stand: its contributions, then each conversion in order up to the first whose taxable part
     * owes the 10% (a conversion's taxable part comes out first).
     */
    const rothFreePrefix = (roth: RothState): number => {
      let free = Math.max(0, roth.contributions);
      for (let i = 0; i < roth.convCents.length; i += 1) {
        const young = year < (roth.convYears[i] ?? 0) + CONVERSION_YEARS && roth.earlyPenalty > 0;
        if (young && (roth.convTaxable[i] ?? 0) > 0) break;
        free += roth.convCents[i] ?? 0;
      }
      return free;
    };
    const hsaBuckets = buckets.filter((bucket) => bucket.treatment === 'hsa');
    let penalty = 0;

    if (federal) {
      // The returns: one joint while the married couple live; else a single one for each living adult (or the first living in-plan person).
      const livingAdults = adultStates.filter(aliveOf);
      const filers: PersonState[][] =
        filingStatus === 'married'
          ? [livingAdults.filter((state) => couple?.includes(state.person.uuid))]
          : livingAdults.length > 0
            ? livingAdults.map((state) => [state])
            : [[planStates.find(aliveOf) ?? firstPlan].filter((state): state is PersonState => state !== undefined)];
      const params = taxYearParams(year, startYear, settings.inflation_percent, filingStatus);
      const returns = filers.map((people) => ({ params, filers65: people.filter((state) => year - state.birthYear >= 65).length }));

      const annual = 12 / months;
      const ofYear = (tax: number): number => (annual === 1 ? tax : Math.round(tax / annual));
      // Payroll tax on wages (salary and part-time pay): each person's, and the additional Medicare
      // tax on a return's; HSA contributions (through a cafeteria plan) are free of all of it, 401(k)
      // deferrals aren't. So the tax is on each person's wages less their HSA contributions (at most
      // their wages): an account's owner's, and one with no owner in the plan from the wages of the
      // first who has some left. Above the wage base that saves only the Medicare taxes, not Social Security's.
      const payrollWages = planStates.map((state, i) => Math.max(0, (earnedByPerson[i] ?? 0) - (hsaByOwner.get(state.person.uuid) ?? 0)));
      let unowned = hsaByOwner.get('') ?? 0;
      payrollWages.forEach((wages, i) => {
        const take = Math.min(wages, unowned);
        payrollWages[i] = wages - take;
        unowned -= take;
      });
      let payroll = payrollWages.reduce((sum, wages) => sum + ofYear(payrollTax(wages * annual, params)), 0);
      if (filingStatus === 'married') payroll += ofYear(additionalMedicareTax(payrollWages.reduce((sum, wages) => sum + wages, 0) * annual, params));
      else planStates.forEach((state, i) => { if (aliveOf(state)) payroll += ofYear(additionalMedicareTax((payrollWages[i] ?? 0) * annual, params)); });

      // Required minimum distributions, by the age of the person who holds the money this year. After
      // the holder's death a spouse rolls it over (their own age governs); anyone else (a partner) is a
      // non-spouse beneficiary under the 10-year rule: it is drawn evenly over the ten years after the
      // death (each year the start-of-year balance over the years left), all of it by the tenth.
      let rmd = 0;
      const rmdShare = months / 12;
      rmdBuckets.forEach(({ bucket, holder }, i) => {
        if (!holder) return;
        const base = rmdBases[i] ?? 0;
        let due: number;
        if (aliveOf(holder)) {
          due = Math.round(requiredDistributionCents(base, year - holder.birthYear, holder.birthYear) * rmdShare);
        } else {
          const heir = livingAdults[0];
          if (!heir) return;
          const spouse = couple !== null && couple.includes(holder.person.uuid) && couple.includes(heir.person.uuid);
          if (spouse) {
            due = Math.round(requiredDistributionCents(base, year - heir.birthYear, heir.birthYear) * rmdShare);
          } else {
            const yearsLeft = holder.endIndex / 12 - 1 + INHERITED_YEARS - year + 1;
            due = yearsLeft <= 1 ? Number.POSITIVE_INFINITY : Math.round((Math.max(0, base) / yearsLeft) * rmdShare);
          }
        }
        const take = Math.min(Math.max(0, bucket.balance), due);
        if (take <= 0) return;
        bucket.balance -= take;
        withdrawals.traditional += take;
        rmd += take;
      });

      const baseOrdinary = Math.max(0, salary - pretaxContributions) + employerRoth + flowTaxable + rmd;
      const base = income + rmd - spending - memberContributions - payroll - debt;
      const proportional = settings.withdrawal_order === 'proportional';
      const usable = proportional ? buckets.filter((bucket) => bucket.balance > 0) : [];
      const usableTotal = usable.reduce((sum, bucket) => sum + bucket.balance, 0);
      const available = proportional ? usableTotal : buckets.reduce((sum, bucket) => sum + Math.max(0, bucket.balance), 0);

      /** Each bucket's take for a gross of `gross` (at most what is there), in the withdrawal order or in proportion; `apply` takes it. */
      const allocate = (gross: number, apply: boolean): { taken: number; ordinary: number; gains: number; penalty: number } => {
        let taken = 0;
        let ordinary = 0;
        let gains = 0;
        let penaltyHere = 0;
        // What an HSA pays for this year's medical costs is tax-free; the rest of it is income.
        let medicalLeft = medical;
        const took = new Map<Bucket, number>();
        const takeFrom = (bucket: Bucket, take: number) => {
          if (take <= 0) return;
          taken += take;
          took.set(bucket, (took.get(bucket) ?? 0) + take);
          if (bucket.treatment === 'hsa') {
            const forMedical = Math.min(take, medicalLeft);
            medicalLeft -= forMedical;
            ordinary += take - forMedical;
            penaltyHere += Math.round((take - forMedical) * penaltyRateOf(bucket));
          } else if (bucket.treatment === 'traditional' || bucket.treatment === 'pension') {
            ordinary += take;
            penaltyHere += Math.round(take * penaltyRateOf(bucket));
          } else if (bucket.roth) {
            // Taken in one go after the slots (rothDeferred): its two slots are one take of its layers.
            return;
          } else if (afterTaxEarnings(bucket)) ordinary += Math.round(take * gainsFractionOf(bucket));
          else if (bucket.treatment === 'taxable') gains += Math.round(take * gainsFractionOf(bucket));
          if (apply) {
            bucket.balance -= take;
            withdrawals[bucket.treatment] += take;
            noteUnlayered(bucket, take);
          }
        };
        // What a bucket has left in this call: its balance less what this call took of it. Applied,
        // a take comes off the balance at once, but a layered Roth bucket's only after its slots
        // (rothDeferred), so what its first slot took is still to subtract for its second.
        const left_ = (bucket: Bucket): number => Math.max(0, bucket.balance - (apply && !bucket.roth ? 0 : (took.get(bucket) ?? 0)));
        if (proportional) {
          const share = usableTotal > 0 ? Math.min(1, gross / usableTotal) : 0;
          for (const bucket of usable) takeFrom(bucket, share >= 1 ? bucket.balance : Math.floor(bucket.balance * share));
        } else {
          let left = gross;
          // The HSA pays the year's medical costs first.
          for (const bucket of hsaBuckets) {
            if (left <= 0 || medicalLeft <= 0) break;
            const take = Math.min(left_(bucket), left, medicalLeft);
            takeFrom(bucket, take);
            left -= take;
          }
          for (const slot of yearSlots) {
            if (left <= 0) break;
            const { bucket } = slot;
            const cap = slot.freeOnly && bucket.roth ? Math.max(0, rothFreePrefix(bucket.roth) - (took.get(bucket) ?? 0)) : Number.POSITIVE_INFINITY;
            const take = Math.min(left_(bucket), left, cap);
            takeFrom(bucket, take);
            left -= take;
          }
        }
        // A layered Roth bucket's take, its slots together: its layers in order, taxed as they come out.
        for (const bucket of rothBuckets) {
          const take = took.get(bucket) ?? 0;
          if (take <= 0 || !bucket.roth) continue;
          rothTake(bucket, bucket.roth, take, apply);
          ordinary += rothOrdinary;
          penaltyHere += rothPenalty;
          if (apply) {
            bucket.balance -= take;
            withdrawals.roth += take;
          }
        }
        return { taken, ordinary, gains, penalty: penaltyHere };
      };
      const NO_TAKE = { taken: 0, ordinary: 0, gains: 0, penalty: 0 };
      const taxOf = (ordinary: number, gains: number): YearTax => householdTax(returns, ordinary, (socialSecurity - childSocialSecurity) * annual, gains, settings.state_tax_percent);

      /**
       * A part year (the first) is taxed as its months' share of a whole year at its pace: the
       * recurring income made annual, the tax on it, times months / 12. A lump (a once or every-N-
       * years flow, and the part of the withdrawal that pays for one) happens once in the year
       * whatever its months, so it isn't made annual: it is taxed whole, at the rate it adds on top
       * of the annual recurring income (the tax with it less the tax without it). `recurringGross` is
       * the withdrawal the recurring flows alone need; what the withdrawal takes beyond it is the lumps'.
       */
      const lumpy = annual !== 1 && (lumpCash !== 0 || lumpTaxable !== 0);
      const recurringOrdinary = baseOrdinary - (lumpy ? lumpTaxable : 0);
      const taxWith = (gross: number, recurringGross: number): YearTax => {
        const all = gross > 0 ? allocate(gross, false) : NO_TAKE;
        const rec = recurringGross >= gross ? all : recurringGross > 0 ? allocate(recurringGross, false) : NO_TAKE;
        const recurring = taxOf((recurringOrdinary + rec.ordinary) * annual, rec.gains * annual);
        if (annual === 1) return recurring;
        const lumpOrdinary = (lumpy ? lumpTaxable : 0) + all.ordinary - rec.ordinary;
        const lumpGains = all.gains - rec.gains;
        const whole = lumpOrdinary === 0 && lumpGains === 0 ? recurring : taxOf((recurringOrdinary + rec.ordinary) * annual + lumpOrdinary, rec.gains * annual + lumpGains);
        const part = (field: keyof Omit<YearTax, 'total' | 'marginal_rate_percent'>): number => ofYear(recurring[field]) + whole[field] - recurring[field];
        const tax: YearTax = {
          total: 0,
          federal_ordinary: part('federal_ordinary'),
          capital_gains: part('capital_gains'),
          niit: part('niit'),
          state: part('state'),
          taxable_social_security: part('taxable_social_security'),
          agi: part('agi'),
          taxable_income: part('taxable_income'),
          marginal_rate_percent: whole.marginal_rate_percent,
        };
        tax.total = tax.federal_ordinary + tax.capital_gains + tax.niit + tax.state;
        return tax;
      };
      /** The least gross whose cash, after the tax it adds, covers `cashAt`'s need: each step adds what is still short. */
      const solve = (cashAt: (gross: number) => number): number => {
        let gross = 0;
        let cash = cashAt(0);
        for (let step = 0; cash < 0 && gross < available && step < GROSS_UP_MAX_STEPS; step += 1) {
          gross = Math.min(available, gross - cash);
          cash = cashAt(gross);
        }
        return gross;
      };
      /** The part-year tax of the recurring income alone, with a withdrawal of `gross` (no lump, nor a lump's tax). */
      const recurringTax = (gross: number): number => {
        const all = gross > 0 ? allocate(gross, false) : NO_TAKE;
        const t = taxOf((recurringOrdinary + all.ordinary) * annual, all.gains * annual);
        return ofYear(t.federal_ordinary) + ofYear(t.capital_gains) + ofYear(t.niit) + ofYear(t.state) + all.penalty;
      };
      // The recurring flows' own need: without the lumps' cash or the lumps' tax, so the withdrawal
      // that pays a lump (or a lump's tax) is the lumps' and is never made annual.
      const recurringGross = lumpy
        ? solve((gross) => base - lumpCash + (gross > 0 ? allocate(gross, false).taken : 0) - recurringTax(gross))
        : Number.POSITIVE_INFINITY;
      const taxAt = (gross: number): { cash: number; tax: YearTax; penalty: number } => {
        const tax = taxWith(gross, recurringGross);
        const take = gross > 0 ? allocate(gross, false) : NO_TAKE;
        return { cash: base + take.taken - tax.total - take.penalty, tax, penalty: take.penalty };
      };

      let gainsTaken = 0;
      let at = taxAt(0);
      if (at.cash >= 0) {
        surplus = at.cash;
        save(at.cash);
      } else {
        const gross = solve((g) => taxAt(g).cash);
        at = taxAt(gross);
        gainsTaken = allocate(gross, true).gains;
        if (at.cash < 0) shortfall = -at.cash;
        else save(at.cash);
      }
      penalty = at.penalty;
      taxes = payroll + at.tax.total + penalty;
      yearTax = {
        mode: 'federal',
        federal_ordinary_cents: at.tax.federal_ordinary,
        capital_gains_cents: at.tax.capital_gains,
        niit_cents: at.tax.niit,
        state_cents: at.tax.state,
        payroll_cents: payroll,
        total_cents: taxes,
        taxable_social_security_cents: at.tax.taxable_social_security,
        rmd_cents: rmd,
        agi_cents: at.tax.agi,
        taxable_income_cents: at.tax.taxable_income,
        capital_gains_income_cents: gainsTaken,
        marginal_rate_percent: at.tax.marginal_rate_percent,
        returns: returns.length,
        early_withdrawal_penalty_cents: penalty,
      };
    } else {
      // 4. Taxes on income, at the flat rates (a Roth employer contribution as salary).
      taxes =
        Math.round((Math.max(0, salary - pretaxContributions) + employerRoth) * (settings.effective_tax_percent.salary / 100)) +
        Math.round((socialSecurity - childSocialSecurity) * (settings.effective_tax_percent.social_security / 100)) +
        flowIncomeTax;

      // 5. Surplus or shortfall.
      const net = income - taxes - spending - memberContributions - debt;
      // A bucket's rate: its flat rate with the early-withdrawal tax on top; an HSA's money for the
      // year's medical costs at none.
      let medicalLeft = medical;
      /**
       * A Roth bucket with layers: the rate on taking `take` from it, its flat rate with the
       * earnings taxed as income at the traditional rate and the 10% on what owes it.
       */
      const rothRate = (bucket: Bucket, roth: RothState, take: number): number => {
        if (take <= 0) return bucket.tax;
        rothTake(bucket, roth, take, false);
        return bucket.tax + (rothOrdinary * traditionalRate + rothPenalty) / take;
      };
      const rateOf = (bucket: Bucket): number => (bucket.roth ? rothRate(bucket, bucket.roth, Math.max(0, bucket.balance)) : bucket.tax + penaltyRateOf(bucket));
      const takeAt = (bucket: Bucket, take: number, rate: number, penaltyRate: number): number => {
        const got = netOf(take, rate);
        bucket.balance -= take;
        withdrawals[bucket.treatment] += take;
        taxes += take - got;
        penalty += Math.round(take * penaltyRate);
        noteUnlayered(bucket, take);
        return got;
      };
      /** Taking `take` from a Roth bucket with layers: what reaches the household, its taxes counted. */
      const rothTakeAt = (bucket: Bucket, roth: RothState, take: number): number => {
        rothTake(bucket, roth, take, true);
        const tax = Math.round(take * bucket.tax) + Math.round(rothOrdinary * traditionalRate) + rothPenalty;
        bucket.balance -= take;
        withdrawals.roth += take;
        taxes += tax;
        penalty += rothPenalty;
        return take - tax;
      };
      /** The next run of a Roth bucket with layers that is taxed at one rate: an IRA's next layer, or a workplace plan's whole balance (pro rata). */
      const rothPiece = (bucket: Bucket, roth: RothState): number => {
        const balance = Math.max(0, bucket.balance);
        if (roth.ordering === 'pro_rata') return balance;
        if (roth.contributions > 0) return Math.min(balance, roth.contributions);
        for (let i = 0; i < roth.convCents.length; i += 1) {
          const cents = roth.convCents[i] ?? 0;
          if (cents <= 0) continue;
          // A conversion's taxable part (first) and the rest are taxed at different rates.
          const taxable = roth.convTaxable[i] ?? 0;
          return Math.min(balance, taxable > 0 && taxable < cents ? taxable : cents);
        }
        return balance;
      };
      /** Withdraw a net `need` from a Roth bucket with layers, piece by piece (its free part only, with `freeOnly`); what is still needed. */
      const withdrawRoth = (bucket: Bucket, roth: RothState, need: number, freeOnly: boolean): number => {
        let left = need;
        for (let step = 0; left > 0 && bucket.balance > 0 && step <= roth.convCents.length + 4; step += 1) {
          const piece = freeOnly ? Math.min(rothPiece(bucket, roth), rothFreePrefix(roth)) : rothPiece(bucket, roth);
          if (piece <= 0) break;
          const rate = rothRate(bucket, roth, piece);
          if (rate >= 1) break;
          left -= rothTakeAt(bucket, roth, Math.min(piece, grossFor(left, rate)));
        }
        return left;
      };
      const withdrawFrom = (order: readonly YearSlot[], need: number, medicalFirst = true): number => {
        let left = need;
        if (medicalFirst) {
          for (const bucket of hsaBuckets) {
            if (left <= 0 || medicalLeft <= 0) break;
            const take = Math.min(Math.max(0, bucket.balance), left, medicalLeft);
            if (take <= 0) continue;
            medicalLeft -= take;
            left -= takeAt(bucket, take, 0, 0);
          }
        }
        for (const { bucket, freeOnly } of order) {
          if (left <= 0) break;
          if (bucket.roth) {
            left = withdrawRoth(bucket, bucket.roth, left, freeOnly);
            continue;
          }
          const available = Math.max(0, bucket.balance);
          const rate = rateOf(bucket);
          if (available === 0 || rate >= 1) continue;
          const take = Math.min(available, grossFor(left, rate));
          left -= takeAt(bucket, take, rate, penaltyRateOf(bucket));
        }
        return Math.max(0, left);
      };
      if (net >= 0) {
        surplus = net;
        save(net);
      } else if (settings.withdrawal_order === 'proportional') {
        const need = -net;
        const usable = buckets.filter((bucket) => bucket.balance > 0 && rateOf(bucket) < 1);
        const netAvailable = usable.reduce((sum, bucket) => sum + netOf(bucket.balance, rateOf(bucket)), 0);
        if (netAvailable <= need) {
          shortfall = withdrawFrom(yearSlots, need, false);
        } else {
          let share = need / netAvailable;
          // A Roth bucket with layers gives more of its first takes than its average rate says
          // (contributions come out first, untaxed): the share is found by the net each share
          // really gives, a few steps of need / net, so the year takes no more than it needs.
          if (usable.some((bucket) => bucket.roth)) {
            const netAt = (at: number): number =>
              usable.reduce((sum, bucket) => {
                const take = Math.floor(bucket.balance * at);
                return sum + (bucket.roth ? take - Math.round(take * rothRate(bucket, bucket.roth, take)) : netOf(take, rateOf(bucket)));
              }, 0);
            for (let step = 0; step < 8; step += 1) {
              const got = netAt(share);
              if (got <= 0 || Math.abs(got - need) < 1) break;
              share = Math.min(1, (share * need) / got);
            }
          }
          let got = 0;
          for (const bucket of usable) {
            const take = Math.floor(bucket.balance * share);
            if (bucket.roth) {
              got += rothTakeAt(bucket, bucket.roth, take);
            } else if (bucket.treatment === 'hsa' && take > 0) {
              // Its money for the year's medical costs owes no penalty; the rest does.
              const forMedical = Math.min(take, medicalLeft);
              medicalLeft -= forMedical;
              const penaltyRate = (penaltyRateOf(bucket) * (take - forMedical)) / take;
              got += takeAt(bucket, take, bucket.tax + penaltyRate, penaltyRate);
            } else {
              got += takeAt(bucket, take, rateOf(bucket), penaltyRateOf(bucket));
            }
          }
          // Rounding leaves a few cents either way: the rest in order, or the extra saved.
          if (got < need) shortfall = withdrawFrom(yearSlots, need - got, false);
          else save(got - need);
        }
      } else {
        shortfall = withdrawFrom(yearSlots, -net);
      }
      yearTax = { ...FLAT_YEAR_TAX, total_cents: taxes, early_withdrawal_penalty_cents: penalty };
    }

    // A debt the year couldn't pay goes back on its accounts: the spending was paid first.
    let unpaid = Math.min(shortfall, debt);
    shortfall -= unpaid;
    for (const [bucket, owed] of debts) {
      const back = Math.min(owed, unpaid);
      bucket.balance -= back;
      unpaid -= back;
    }

    // 6. Growth.
    grow(elapsed, months);

    const balances = zeroTreatments();
    for (const bucket of buckets) balances[bucket.treatment] += bucket.balance;
    years.push({
      year,
      months,
      ages: planStates.map((state) => ({ person_uuid: state.person.uuid, age_years: year - state.birthYear })),
      alive: planStates.map((state) => ({ person_uuid: state.person.uuid, alive: aliveOf(state) })),
      filing_status: filingStatus,
      survivor_household: survivorHousehold,
      social_security_by_person: ssByPerson,
      balances,
      total_balance_cents: MODEL_TAX_TREATMENTS.reduce((sum, treatment) => sum + balances[treatment], 0),
      income: {
        salary_cents: salary,
        social_security_cents: socialSecurity,
        pension_annuity_cents: pensionAnnuity,
        other_cents: otherIncome,
        total_cents: income,
      },
      spending: { essential_cents: essential, optional_cents: optional, total_cents: spending, healthcare_cents: healthcare, medical_cents: medical },
      healthcare_by_person: healthcareByPerson,
      contributions_cents: contributions,
      withdrawals,
      withdrawals_total_cents: MODEL_TAX_TREATMENTS.reduce((sum, treatment) => sum + withdrawals[treatment], 0),
      taxes_cents: taxes,
      tax: yearTax,
      surplus_cents: surplus,
      shortfall_cents: shortfall,
      ...(rothYear ? { roth_layers: rothYear } : {}),
    });
    if (report && penalty > 0) {
      report.early_withdrawal_penalty_cents = (report.early_withdrawal_penalty_cents ?? 0) + penalty;
      (report.early_withdrawal_years ??= []).push(year);
    }
    if (shortfall > 0 && options.stop_at_shortfall) break;
  }

  const endingBalance = years.length ? (years[years.length - 1]?.total_balance_cents ?? 0) : buckets.reduce((sum, bucket) => sum + bucket.balance, 0);
  const totalShortfall = years.reduce((sum, row) => sum + row.shortfall_cents, 0);
  return {
    years,
    summary: {
      depletion_year: years.find((row) => row.shortfall_cents > 0)?.year ?? null,
      ending_balance_cents: endingBalance,
      total_shortfall_cents: totalShortfall,
      target_ending_cents: targetCents,
      success: totalShortfall === 0 && endingBalance >= targetCents,
    },
  };
}

/**
 * The earliest retirement age, by month, at which the plan succeeds, for each working in-plan
 * person (one with a retirement age), the others at their plan ages; or for `personUuid` alone;
 * null when no age from the person's age today to 75 succeeds.
 *
 * Not a binary search: retiring later can hurt (spending that ends at retirement runs on), so
 * success isn't monotonic in the age, and a search could step over the earliest age that works.
 * Instead a scan, in two passes, so it stays fast enough for the page to run on every edit (a
 * projection a month from 30 to 75 is over 500): first a year apart (today's age, a year later,
 * …, and 75 itself), stopping at the first that succeeds; then each month between the last age
 * that failed and that one, the first that succeeds. Each projection stops at its first
 * shortfall. The trade-off: an age that succeeds only within a stretch of less than a year that
 * lies wholly between two failing yearly ages, before the first succeeding one, is passed over
 * (then a later age is answered). A plan's success changes with the age through its milestones
 * (an item that ends or starts at retirement, a salary, a claim), which don't make a window that
 * short in a normal plan; the month-by-month scan cost several hundred milliseconds a person.
 */
export function earliestRetirement(model: RetirementModel, personUuid?: string): EarliestRetirement[] {
  const startIndex = monthIndexOf(model.start_date);
  const working = model.people.filter((person) => personWorks(model, person) && (personUuid === undefined || person.uuid === personUuid));
  return working.map((person) => {
    // Dead before the plan starts (a death age already passed): no retirement to find.
    if (deathMonthIndex(person) <= startIndex) return { person_uuid: person.uuid, age_months: null, date: null };
    const succeeds = (ageMonths: number): boolean =>
      projectRetirement(model, { retirement_override: { person_uuid: person.uuid, age_months: ageMonths }, stop_at_shortfall: true }).summary.success;
    const answer = (age: number): EarliestRetirement => ({ person_uuid: person.uuid, age_months: age, date: addMonthsToDay(person.birth_date, age) });
    const today = Math.max(0, startIndex - monthIndexOf(person.birth_date));
    const latest = Math.max(today, LATEST_RETIREMENT_MONTHS);
    let failed: number | null = null;
    for (let age = today; ; age = Math.min(age + 12, latest)) {
      if (succeeds(age)) {
        for (let month = failed === null ? age : failed + 1; month < age; month += 1) if (succeeds(month)) return answer(month);
        return answer(age);
      }
      if (age === latest) break;
      failed = age;
    }
    return { person_uuid: person.uuid, age_months: null, date: null };
  });
}

/**
 * The year a spending answer is read in: the first whole calendar year of the household's
 * retirement (`fullYear`), as long as the spending scaled (`scope`: optional, or all of it) is in
 * it. When it isn't (optional spending that ends at retirement, say), the first retirement year
 * that has it, else the last year before retirement that has it: a figure of that spending, never
 * $0 a month of a scale that only moves other years. With none anywhere (or no scope), the first
 * whole retirement year, else the last year projected.
 */
export function spendingReportRow(years: readonly ProjectionYear[], fullYear: number, scope: SustainableSpending['scope'] | null): ProjectionYear | undefined {
  const fallback = years.find((row) => row.year >= fullYear && row.months === 12) ?? years[years.length - 1];
  if (scope === null) return fallback;
  const scoped = (row: ProjectionYear): number => (scope === 'optional' ? row.spending.optional_cents : row.spending.total_cents);
  const has = years.filter((row) => row.months > 0 && scoped(row) > 0);
  if (fallback && scoped(fallback) > 0) return fallback;
  return has.find((row) => row.year >= fullYear && row.months === 12) ?? has.find((row) => row.year >= fullYear) ?? has.filter((row) => row.year < fullYear).at(-1) ?? fallback;
}

/**
 * The most spending the plan supports: a scale on optional spending with essential as planned,
 * or, when essential spending alone fails (or there is no optional spending in any year), a scale
 * on all of it. Answered as the spending at that scale a month in the first full year of
 * retirement (the first whole calendar year from the household's retirement; the last year
 * projected when the plan ends before one), in today's dollars, with that year.
 *
 * The scale is doubled until a projection fails, then halved to within a dollar of the peak year's
 * spending. A scale whose spending over the whole plan is more than the plan could ever pay (every
 * starting balance, income and contribution, grown at the best account's return for every year)
 * can't succeed, so the doubling ends there at the latest; should a projection still succeed past
 * that bound, the answer is that scale with `capped`: the plan supports at least that much.
 */
export function maxSustainableSpending(model: RetirementModel): SustainableSpending {
  const run = (essential: number, optional: number, stop = false): RetirementProjection =>
    projectRetirement(model, { essential_multiplier: essential, optional_multiplier: optional, stop_at_shortfall: stop });
  const succeeds = (essential: number, optional: number): boolean => run(essential, optional, true).summary.success;
  // The first calendar year wholly in retirement: the retirement's own when it is in January.
  const fullYear = Math.ceil(householdRetirementMonthIndex(model) / 12);
  const reportYear = (projection: RetirementProjection): ProjectionYear | undefined => spendingReportRow(projection.years, fullYear, null);
  /** The answer at a scale: the spending a month in the year it is read in (spendingReportRow), and that year. */
  const answerAt = (projection: RetirementProjection, scope: SustainableSpending['scope']): { monthly: number; year: number | null } => {
    const row = spendingReportRow(projection.years, fullYear, scope);
    return { monthly: row && row.months > 0 ? Math.round(row.spending.total_cents / row.months) : 0, year: row?.year ?? null };
  };
  const sum = (projection: RetirementProjection, of: (row: ProjectionYear) => number): number => projection.years.reduce((total, row) => total + of(row), 0);
  /** The most spent in any one year: what the search's precision is measured against. */
  const peakSpending = (projection: RetirementProjection): number => projection.years.reduce((most, row) => Math.max(most, row.spending.total_cents), 0);
  const optionalAtOne = run(0, 1);
  const essentialAtOne = run(1, 0);
  const nothing = run(0, 0);
  // Optional spending anywhere in the horizon, not only in the first year: travel that starts at retirement is optional too.
  const optionalPeak = peakSpending(optionalAtOne);
  const year = reportYear(optionalAtOne)?.year ?? null;

  // The most the plan could ever pay for: everything that comes in, grown at the best return for every year.
  const included = model.accounts.filter((account) => account.included);
  const bestRate = included.reduce((best, account) => Math.max(best, accountRealRate(account, model.settings)), 0);
  const resources =
    (included.reduce((total, account) => total + Math.max(0, account.balance_cents), 0) +
      sum(nothing, (row) => row.income.total_cents + row.contributions_cents)) *
    (1 + bestRate) ** nothing.years.length;
  const optionalTotal = sum(optionalAtOne, (row) => row.spending.total_cents);
  const essentialTotal = sum(essentialAtOne, (row) => row.spending.total_cents);

  /**
   * The largest scale `test` passes, given it passes 0: doubling to bound it, then halving to
   * within a dollar of the peak year's spending. `spendAt` is the plan's whole spending at a scale.
   */
  const searchMax = (test: (scale: number) => boolean, spendAtOne: number, spendAt: (scale: number) => number): { scale: number; capped: boolean } => {
    // No spending to scale (none in any year): any scale is the same plan, and there is nothing to find.
    if (spendAt(1) <= 0) return { scale: 1, capped: false };
    let low = 0;
    let high = 1;
    while (test(high)) {
      low = high;
      // Past the bound, or so large the figures lose their cents: stop, and say it's a floor.
      if (spendAt(high) > resources || high >= 2 ** 40) return { scale: low, capped: true };
      high *= 2;
    }
    for (let i = 0; i < 60 && (high - low) * spendAtOne > 100; i += 1) {
      const middle = (low + high) / 2;
      if (test(middle)) low = middle;
      else high = middle;
    }
    return { scale: low, capped: false };
  };

  if (optionalPeak > 0 && essentialAtOne.summary.success) {
    const { scale, capped } = searchMax((m) => succeeds(1, m), optionalPeak, (m) => essentialTotal + m * optionalTotal);
    const at = answerAt(run(1, scale), 'optional');
    return { scope: 'optional', multiplier: scale, monthly_spending_cents: at.monthly, year: at.year ?? year, achievable: true, capped };
  }
  if (!nothing.summary.success) return { scope: 'all', multiplier: 0, monthly_spending_cents: 0, year, achievable: false, capped: false };
  const allAtOne = run(1, 1);
  const allTotal = sum(allAtOne, (row) => row.spending.total_cents);
  const { scale, capped } = searchMax((m) => succeeds(m, m), Math.max(peakSpending(allAtOne), 1), (m) => m * allTotal);
  const at = answerAt(run(scale, scale), 'all');
  return { scope: 'all', multiplier: scale, monthly_spending_cents: at.monthly, year: at.year ?? year, achievable: true, capped };
}
