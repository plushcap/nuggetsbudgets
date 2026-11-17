import { addMonthsToDay, monthIndexOf } from './retirementDates.js';
import type {
  EarliestRetirement,
  ModelTaxTreatment,
  PersonSocialSecurityYear,
  ProjectionYear,
  RetirementMilestone,
  RetirementModel,
  RetirementModelAccount,
  RetirementModelCashFlow,
  RetirementModelPerson,
  RetirementModelSpendingItem,
  RetirementProjection,
  SustainableSpending,
  TreatmentCents,
} from './retirementModel.js';
import { MODEL_TAX_TREATMENTS } from './retirementModel.js';
import { settingsReturns, type RetirementPlanSettings } from './retirementSettings.js';
import { deathMonthIndex, marriedCouple, socialSecurityPlans, type PersonSocialSecurityPlan } from './retirementSocialSecurity.js';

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
 *   A flow's growth counts from the start year, as its amount is today's.
 * - **Annual steps by calendar year,** from the start date's year through the year the last
 *   in-plan person reaches their planning age. The first year has only the months left of it
 *   (the start month counts), so its flows are those months' and its growth is
 *   (1 + r)^(months / 12) − 1. Within a year, timing is by month: salary to the month before
 *   retirement, Social Security from the claim month, a fate's change from its milestone's month.
 *   Ages go by months from the birth month (the day of the month is ignored), but for Social
 *   Security, which starts in the first month the person is the claim age throughout (SSA counts
 *   an age reached the day before the birthday: the birthday month for a birth on the 1st or 2nd,
 *   else the month after).
 * - **Deaths:** each in-plan person dies at the end of the year they reach their death age (a
 *   scenario's `death_age_years`, else their planning age); the projection runs to the last death.
 *   Their salary, contributions and part-time income stop at it (a working person who dies is
 *   retired by it); their Social Security stops, and a married survivor's turns to the survivor
 *   benefit (retirementSocialSecurity.ts, with the spousal top-up while both live); a pension or
 *   annuity they own goes on at its `survivor_percent` (0 when unset); their accounts pass to the
 *   survivor unchanged. From the year after the death of an adult of the plan (self, spouse or
 *   partner), while another lives on, budget lines and expense flows are the settings'
 *   `survivor_spending_percent` of what they would have been. Deaths at the planning age count:
 *   a couple's survivor years run at that share too. The filing status is `married` while a married couple both live, else `single`.
 * - **Each year:** income (salary, Social Security, income flows); spending (budget lines by fate,
 *   with the curve, and expense flows); the members' contributions, paid from the household's
 *   income, and the employers', on top; taxes at the flat effective rates, salary taxed less the
 *   pre-tax (traditional, HSA) contributions; then the net: a surplus goes into the first taxable
 *   account, else the first cash one (else it is spent), and a shortfall is withdrawn in the
 *   withdrawal order, each withdrawal grossed up by its treatment's rate so its net covers the
 *   need. What no account can cover is the year's shortfall. Last, growth on the year-end balance.
 * - **Withdrawal order:** `conventional` is cash, taxable, traditional, pension, Roth, 529, HSA,
 *   accounts in their given order within a treatment; `proportional` takes from every account in
 *   proportion to its balance. A traditional account with a Roth part is two buckets from the
 *   start, each withdrawn, taxed and reported by its own treatment.
 * - **Spending:** a fate's milestone, when missing, is the household's retirement: when the
 *   last in-plan person with a retirement age retires, or the start when no one works (see
 *   householdRetirementIndex). The curve applies after that retirement: `smile` is −1% real a
 *   year for the first ten years and −2% for the next ten, then level; `phases` steps by the first
 *   in-plan person's age. The contributions of an account with no owner in the plan run to it.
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
}

/** Real annual returns by asset class and year, as fractions: `stock[0]` is the start year's. */
export interface RetirementReturnsPath {
  stock: ArrayLike<number>;
  bond: ArrayLike<number>;
  cash: ArrayLike<number>;
}

const WITHDRAWAL_RANK: Record<ModelTaxTreatment, number> = { cash: 0, taxable: 1, traditional: 2, pension: 3, roth: 4, '529': 5, hsa: 6 };

const LATEST_RETIREMENT_MONTHS = 75 * 12;

/** The household's adults, whose deaths turn its spending to the survivor share. */
const ADULT_RELATIONSHIPS: ReadonlySet<string> = new Set(['self', 'spouse', 'partner']);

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
}

const zeroTreatments = (): TreatmentCents => ({ taxable: 0, traditional: 0, roth: 0, hsa: 0, '529': 0, cash: 0, pension: 0 });

/** Months of [from, to) inside [yearStart, yearEnd). */
const overlap = (yearStart: number, yearEnd: number, from: number, to: number): number => Math.max(0, Math.min(yearEnd, to) - Math.max(yearStart, from));

/** Cents from a decimal amount ('1234.5'): the settings' target. */
function decimalCents(text: string): number {
  const [whole = '0', fraction = ''] = text.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2));
}

/** The real growth a year of an inflation class, or of a nominal COLA. */
function realRate(settings: RetirementPlanSettings, inflationClass: RetirementModelSpendingItem['inflation_class'], colaPercent: number | null = null): number {
  const i = settings.inflation_percent / 100;
  if (colaPercent !== null) return (1 + colaPercent / 100) / (1 + i) - 1;
  switch (inflationClass) {
    case 'general':
      return 0;
    case 'healthcare':
      return (1 + i + settings.healthcare_extra_inflation_percent / 100) / (1 + i) - 1;
    case 'education':
      return (1 + i + settings.education_extra_inflation_percent / 100) / (1 + i) - 1;
    case 'none':
      return 1 / (1 + i) - 1;
  }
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
 * The household's retirement, as a month index: when the last in-plan person who works (one with a
 * retirement age) stops; the start when no one does. The latest, not the earliest: while one adult
 * still works the household is still earning, and a person who isn't working at all (at home, or
 * retired already) has no retirement of their own that could start it. The default milestone (a
 * fate's, a cash flow's `retirement` with no person), the curve's start and the contributions of an
 * account with no owner all count from it.
 */
function householdRetirementIndex(planStates: readonly { works: boolean; retireIndex: number }[], startIndex: number): number {
  const working = planStates.filter((state) => state.works);
  return working.length ? Math.max(startIndex, ...working.map((state) => state.retireIndex)) : startIndex;
}

/** The household's retirement for a model as a month index (months since year 0), as the projection counts it (see householdRetirementIndex). */
export function householdRetirementMonthIndex(model: RetirementModel, options: ProjectionOptions = {}): number {
  const startIndex = monthIndexOf(model.start_date);
  const states = model.people
    .filter((person) => person.in_plan)
    .map((person) => {
      const override = options.retirement_override?.person_uuid === person.uuid ? options.retirement_override.age_months : undefined;
      const months = override ?? person.retirement_age_months;
      // A death before the retirement ends the work.
      return { works: months !== null, retireIndex: months !== null ? Math.min(monthIndexOf(person.birth_date) + months, deathMonthIndex(person)) : startIndex - 1 };
    });
  return householdRetirementIndex(states, startIndex);
}

/** The least gross whose net is at least `need`. */
function grossFor(need: number, tax: number): number {
  let gross = Math.ceil(need / (1 - tax));
  while (netOf(gross, tax) < need) gross += 1;
  while (gross > 0 && netOf(gross - 1, tax) >= need) gross -= 1;
  return gross;
}

export function projectRetirement(model: RetirementModel, options: ProjectionOptions = {}): RetirementProjection {
  const { settings } = model;
  const startIndex = monthIndexOf(model.start_date);
  const startYear = Math.floor(startIndex / 12);
  const essentialScale = options.essential_multiplier ?? 1;
  const optionalScale = options.optional_multiplier ?? 1;
  const targetCents = decimalCents(settings.target.min_ending_balance);

  // People. Social Security pays from the first month the person is the claim age throughout
  // (retirementSocialSecurity.ts): SSA counts an age attained the day before the birthday.
  const ssPlans = new Map(socialSecurityPlans(model).map((plan) => [plan.person_uuid, plan]));
  const states = new Map<string, PersonState>();
  for (const person of model.people) {
    const birthIndex = monthIndexOf(person.birth_date);
    const birthYear = Math.floor(birthIndex / 12);
    const override = options.retirement_override?.person_uuid === person.uuid ? options.retirement_override.age_months : undefined;
    const retirementMonths = override ?? person.retirement_age_months;
    const endIndex = deathMonthIndex(person);
    // Already retired, or not working: a month before the start. A death before the retirement ends the work.
    const retireIndex = person.in_plan && retirementMonths !== null ? Math.min(birthIndex + retirementMonths, endIndex) : startIndex - 1;
    states.set(person.uuid, {
      person,
      birthIndex,
      birthYear,
      retireIndex,
      works: person.in_plan && retirementMonths !== null,
      endIndex,
      ss: ssPlans.get(person.uuid),
    });
  }
  const planStates = [...states.values()].filter((state) => state.person.in_plan);
  const firstPlan = planStates[0];
  const householdRetireIndex = householdRetirementIndex(planStates, startIndex);
  const householdRetireYear = Math.floor(Math.max(householdRetireIndex, startIndex) / 12);
  const lastYear = planStates.length ? Math.max(startYear, ...planStates.map((state) => state.endIndex / 12 - 1)) : startYear - 1;
  const couple = marriedCouple(model);
  const adultStates = planStates.filter((state) => ADULT_RELATIONSHIPS.has(state.person.relationship));
  const survivorSpending = Math.max(0, settings.survivor_spending_percent / 100);

  const milestoneIndex = (milestone: RetirementMilestone | null): number => {
    if (milestone === null) return householdRetireIndex;
    switch (milestone.kind) {
      case 'retirement': {
        const state = milestone.person_uuid === null ? undefined : states.get(milestone.person_uuid);
        return state?.person.in_plan ? state.retireIndex : householdRetireIndex;
      }
      case 'person_age': {
        const state = states.get(milestone.person_uuid);
        return state ? state.birthIndex + milestone.age_years * 12 : Number.POSITIVE_INFINITY;
      }
      case 'date':
        return monthIndexOf(milestone.date);
    }
  };

  // Accounts, as buckets: one per treatment, so a mixed account is one bucket per part of its split.
  const taxRate = (treatment: ModelTaxTreatment): number => settings.effective_tax_percent[treatment] / 100;
  const buckets: Bucket[] = [];
  const contributionsByAccount: {
    /** The first month it isn't paid: the owner's retirement, or the household's. */
    untilIndex: number;
    member: number;
    employer: number;
    /** Where the member's money goes, by fraction. */
    memberParts: [Bucket, number][];
    employerBucket: Bucket;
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
    contributionsByAccount.push({
      untilIndex: owner?.person.in_plan ? owner.retireIndex : householdRetireIndex,
      member: account.annual_contribution_cents,
      employer: account.annual_employer_contribution_cents,
      memberParts: memberSplit.map(([treatment, fraction]) => [bucketOf(treatment), fraction]),
      employerBucket: bucketOf(employerTreatment),
    });
  }
  const withdrawalOrder = [...buckets].sort((a, b) => WITHDRAWAL_RANK[a.treatment] - WITHDRAWAL_RANK[b.treatment] || a.index - b.index);
  const surplusBucket = buckets.find((bucket) => bucket.treatment === 'taxable') ?? buckets.find((bucket) => bucket.treatment === 'cash');

  const spendingRates = model.spending.map((item) => realRate(settings, item.inflation_class));
  const spendingMilestones = model.spending.map((item) => milestoneIndex(item.milestone));
  const flowRates = model.cash_flows.map((flow) => realRate(settings, flow.inflation_class, flow.direction === 'income' ? flow.cola_percent : null));
  const flowStarts = model.cash_flows.map((flow) => (flow.start.kind === 'now' ? startIndex : milestoneIndex(flow.start)));
  const flowEnds = model.cash_flows.map((flow) => (flow.end === null || flow.end.kind === 'never' ? Number.POSITIVE_INFINITY : milestoneIndex(flow.end)));

  const curveFactor = (year: number): number => {
    switch (settings.spending_curve) {
      case 'flat':
        return 1;
      case 'smile': {
        const t = Math.max(0, year - householdRetireYear);
        return 0.99 ** Math.min(t, 10) * 0.98 ** Math.min(Math.max(t - 10, 0), 10);
      }
      case 'phases': {
        if (!firstPlan) return 1;
        const age = year - firstPlan.birthYear;
        const { phases } = settings;
        if (age >= phases.no_go_age) return Math.max(0, 1 + phases.no_go_percent / 100);
        if (age >= phases.slow_go_age) return Math.max(0, 1 + phases.slow_go_percent / 100);
        return 1;
      }
    }
  };

  /** A flow's cents in a year: months it runs for monthly and annual, its lumps for once and every N years. */
  const flowCents = (flow: RetirementModelCashFlow, f: number, year: number, yearStart: number, yearEnd: number): number => {
    const from = flowStarts[f] ?? startIndex;
    const to = flowEnds[f] ?? Number.POSITIVE_INFINITY;
    const growth = (1 + (flowRates[f] ?? 0)) ** (year - startYear);
    if (flow.frequency === 'monthly') return flow.amount_cents * overlap(yearStart, yearEnd, from, to) * growth;
    const every = flow.every_n_years !== null && flow.every_n_years >= 1 ? flow.every_n_years : null;
    if (flow.frequency === 'annual' && every === null) return ((flow.amount_cents * overlap(yearStart, yearEnd, from, to)) / 12) * growth;
    if (!Number.isFinite(from)) return 0;
    const firstYear = Math.floor(from / 12);
    if (year < firstYear) return 0;
    if (every === null ? year !== firstYear : (year - firstYear) % every !== 0) return 0;
    const occurs = from + (year - firstYear) * 12;
    return occurs >= startIndex && occurs < to ? flow.amount_cents * growth : 0;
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

    // 1. Income.
    let salary = 0;
    let socialSecurity = 0;
    const ssByPerson: PersonSocialSecurityYear[] = [];
    const ssCut = settings.ss_cut.enabled && year >= settings.ss_cut.from_year ? 1 - settings.ss_cut.percent / 100 : 1;
    for (const state of planStates) {
      const worked = overlap(yearStart, yearEnd, Number.NEGATIVE_INFINITY, state.retireIndex);
      salary += Math.round(((state.person.annual_salary_cents * (1 + state.person.salary_growth_percent / 100) ** elapsed) * worked) / 12);
      const ss = state.ss;
      const own = ss ? Math.round(ss.own_monthly_cents * overlap(yearStart, yearEnd, ss.claim_index, state.endIndex) * ssCut) : 0;
      const spousal = ss?.spousal ? Math.round(ss.spousal.monthly_cents * overlap(yearStart, yearEnd, ss.spousal.start_index, ss.spousal.end_index) * ssCut) : 0;
      const survivor = ss?.survivor ? Math.round(ss.survivor.top_up_cents * overlap(yearStart, yearEnd, ss.survivor.start_index, state.endIndex) * ssCut) : 0;
      ssByPerson.push({ person_uuid: state.person.uuid, own_cents: own, spousal_cents: spousal, survivor_cents: survivor, total_cents: own + spousal + survivor });
      socialSecurity += own + spousal + survivor;
    }
    let pensionAnnuity = 0;
    let otherIncome = 0;
    let flowIncomeTax = 0;
    let essential = 0;
    let optional = 0;

    // 2. Spending: budget lines by fate, with the curve after retirement.
    const curve = curveFactor(year);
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
    });

    model.cash_flows.forEach((flow, f) => {
      let raw = flowCents(flow, f, year, yearStart, yearEnd);
      if (raw === 0) return;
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
        if (flow.taxable) {
          // A pension or annuity at the pension rate; other income is ordinary income, at the salary rate.
          const rate = flow.kind === 'pension' || flow.kind === 'annuity' ? settings.effective_tax_percent.pension : settings.effective_tax_percent.salary;
          flowIncomeTax += Math.round((cents * rate) / 100);
        }
      } else {
        const cents = Math.round(raw * (flow.essential ? essentialScale : optionalScale) * householdScale);
        if (flow.essential) essential += cents;
        else optional += cents;
      }
    });

    // 3. Contributions while the owner works.
    let memberContributions = 0;
    let pretaxContributions = 0;
    let contributions = 0;
    for (const entry of contributionsByAccount) {
      if (entry.member === 0 && entry.employer === 0) continue;
      const worked = overlap(yearStart, yearEnd, Number.NEGATIVE_INFINITY, entry.untilIndex);
      if (worked === 0) continue;
      const member = Math.round((entry.member * worked) / 12);
      const employer = Math.round((entry.employer * worked) / 12);
      const memberShares = splitCents(member, entry.memberParts.map(([bucket, fraction]) => [bucket.treatment, fraction]));
      entry.memberParts.forEach(([bucket], i) => {
        const cents = memberShares[i] ?? 0;
        bucket.balance += cents;
        if (bucket.treatment === 'traditional' || bucket.treatment === 'hsa') pretaxContributions += cents;
      });
      entry.employerBucket.balance += employer;
      memberContributions += member;
      contributions += member + employer;
    }

    // 4. Taxes on income.
    let taxes =
      Math.round(Math.max(0, salary - pretaxContributions) * (settings.effective_tax_percent.salary / 100)) +
      Math.round(socialSecurity * (settings.effective_tax_percent.social_security / 100)) +
      flowIncomeTax;
    const income = salary + socialSecurity + pensionAnnuity + otherIncome;
    const spending = essential + optional;

    // 5. Surplus or shortfall.
    const withdrawals = zeroTreatments();
    let surplus = 0;
    let shortfall = 0;
    const net = income - taxes - spending - memberContributions;
    const withdrawFrom = (order: readonly Bucket[], need: number): number => {
      let left = need;
      for (const bucket of order) {
        if (left <= 0) break;
        const available = Math.max(0, bucket.balance);
        if (available === 0 || bucket.tax >= 1) continue;
        const take = Math.min(available, grossFor(left, bucket.tax));
        const got = netOf(take, bucket.tax);
        bucket.balance -= take;
        withdrawals[bucket.treatment] += take;
        taxes += take - got;
        left -= got;
      }
      return Math.max(0, left);
    };
    if (net >= 0) {
      surplus = net;
      if (surplusBucket) surplusBucket.balance += net;
    } else if (settings.withdrawal_order === 'proportional') {
      const need = -net;
      const usable = buckets.filter((bucket) => bucket.balance > 0 && bucket.tax < 1);
      const netAvailable = usable.reduce((sum, bucket) => sum + netOf(bucket.balance, bucket.tax), 0);
      if (netAvailable <= need) {
        shortfall = withdrawFrom(withdrawalOrder, need);
      } else {
        const share = need / netAvailable;
        let got = 0;
        for (const bucket of usable) {
          const take = Math.floor(bucket.balance * share);
          const gotHere = netOf(take, bucket.tax);
          bucket.balance -= take;
          withdrawals[bucket.treatment] += take;
          taxes += take - gotHere;
          got += gotHere;
        }
        // Rounding leaves a few cents either way: the rest in order, or the extra saved.
        if (got < need) shortfall = withdrawFrom(withdrawalOrder, need - got);
        else if (got > need && surplusBucket) surplusBucket.balance += got - need;
      }
    } else {
      shortfall = withdrawFrom(withdrawalOrder, -net);
    }

    // 6. Growth: at the constant rate, or at the year's rate on the returns path.
    const path = options.returns_path;
    const pathRates = path ? new Map<RetirementModelAccount, number>() : null;
    for (const bucket of buckets) {
      let rate = bucket.rate;
      if (path && pathRates) {
        const known = pathRates.get(bucket.account);
        rate = known ?? accountPathRate(bucket.account, settings, path, elapsed);
        if (known === undefined) pathRates.set(bucket.account, rate);
      }
      bucket.balance += Math.round(bucket.balance * ((1 + rate) ** (months / 12) - 1));
    }

    const balances = zeroTreatments();
    for (const bucket of buckets) balances[bucket.treatment] += bucket.balance;
    years.push({
      year,
      months,
      ages: planStates.map((state) => ({ person_uuid: state.person.uuid, age_years: year - state.birthYear })),
      alive: planStates.map((state) => ({ person_uuid: state.person.uuid, alive: aliveOf(state) })),
      filing_status: couple !== null && couple.every((uuid) => { const state = states.get(uuid); return state !== undefined && aliveOf(state); }) ? 'married' : 'single',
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
      spending: { essential_cents: essential, optional_cents: optional, total_cents: spending },
      contributions_cents: contributions,
      withdrawals,
      withdrawals_total_cents: MODEL_TAX_TREATMENTS.reduce((sum, treatment) => sum + withdrawals[treatment], 0),
      taxes_cents: taxes,
      surplus_cents: surplus,
      shortfall_cents: shortfall,
    });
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
  const working = model.people.filter((person) => person.in_plan && person.retirement_age_months !== null && (personUuid === undefined || person.uuid === personUuid));
  return working.map((person) => {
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
  const reportYear = (projection: RetirementProjection): ProjectionYear | undefined =>
    projection.years.find((row) => row.year >= fullYear && row.months === 12) ?? projection.years[projection.years.length - 1];
  const monthly = (projection: RetirementProjection): number => {
    const row = reportYear(projection);
    return row && row.months > 0 ? Math.round(row.spending.total_cents / row.months) : 0;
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
    return { scope: 'optional', multiplier: scale, monthly_spending_cents: monthly(run(1, scale)), year, achievable: true, capped };
  }
  if (!nothing.summary.success) return { scope: 'all', multiplier: 0, monthly_spending_cents: 0, year, achievable: false, capped: false };
  const allAtOne = run(1, 1);
  const allTotal = sum(allAtOne, (row) => row.spending.total_cents);
  const { scale, capped } = searchMax((m) => succeeds(m, m), Math.max(peakSpending(allAtOne), 1), (m) => m * allTotal);
  return { scope: 'all', multiplier: scale, monthly_spending_cents: monthly(run(scale, scale)), year, achievable: true, capped };
}
