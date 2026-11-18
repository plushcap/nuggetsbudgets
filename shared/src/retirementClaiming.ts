import { monthIndexOf } from './retirementDates.js';
import { maxSustainableSpending, projectRetirement } from './retirementEngine.js';
import { centsText, planHorizonYears } from './retirementLimits.js';
import { collapseSpending } from './retirementSimulation.js';
import type { RetirementModel, RetirementModelPerson } from './retirementModel.js';
import { planBenefitAtFraCents, socialSecurityPlans } from './retirementSocialSecurity.js';
import { SS_MAX_CLAIM_AGE_MONTHS, SS_MIN_CLAIM_AGE_MONTHS, SS_SURVIVOR_MIN_AGE_MONTHS, fullRetirementAgeMonths, survivorFullRetirementAgeMonths } from './socialSecurity.js';

/**
 * The claiming optimizer: the Social Security claim ages (62 to 70, by month) for the plan's adults,
 * each alone and the couple together, that let the plan spend the most for life at steady returns
 * (maxSustainableSpending), the higher ending balance breaking a tie (within a dollar a month).
 * With a married survivor in the plan (one outlives the other, the deceased with a benefit), the
 * survivor's own claim age for the survivor benefit (60 to 70) is searched too: survivor-first
 * strategies, the survivor benefit early and their own at 70, or the reverse.
 *
 * The search: each person's claim years alone; every pair of claim years on a yearly grid, with a
 * survivor's survivor claim at the death, at their survivor full retirement age, at 70 or none (each
 * person in turn, two rounds, when the pairs don't fit the budget); then the survivor's claim years
 * with the best ages; then month by month
 * around the best (11 months either side, each person in turn). Every plan tried is a solve of the
 * spending the plan supports (some 25 projections), so the search stops at its work budget
 * ({@link CLAIMING_WORK_BUDGET}, in projection-years × the model's rows, as simulationPathWork):
 * the answer says when it stopped early (`complete` false), with the best found so far.
 *
 * Only a suggestion: nothing is changed; the People tab's Apply saves the ages to the plan (or a new
 * scenario). The method ignores taxes on the way (they are in the plan's projection, so in the
 * answer), mortality beyond the plan's death ages, and the chance of a benefit cut beyond the
 * plan's own setting.
 */

/**
 * The work one search may do, in projection-years × rows (each plan tried is about 25 projections).
 * Measured on a fast machine at about 0.007 to 0.02 µs a unit: a typical couple's whole search (some
 * 170 plans) in about a second, well inside it; the largest plan the limits allow (121 years, 8
 * people, 40 accounts, 200 cash flows) about 140 plans in 3 to 4 s, past which it stops.
 */
export const CLAIMING_WORK_BUDGET = 500_000_000;

/** Projections one plan tried costs (a spending solve and the ending balance), for the budget. */
const PROJECTIONS_PER_TRY = 26;

/** Spending is compared in whole dollars a month: the same dollar is a tie, which the ending balance decides (an order, so a chain of ties can't drift). */
const SPENDING_TIE_CENTS = 100;

/** One person's ages in a strategy. */
export interface ClaimingAges {
  person_uuid: string;
  claim_age_months: number;
  /** For a married survivor in the plan: the age they take the survivor benefit at; null: their own claim age. */
  survivor_claim_age_months: number | null;
}

export interface ClaimingStrategy {
  ages: ClaimingAges[];
  /** What the plan supports a month at these ages (maxSustainableSpending), today's dollars. */
  monthly_spending_cents: number;
  /** Whether any spending succeeds at these ages. */
  achievable: boolean;
  /** The ending balance at the plan's own spending, at steady returns. */
  ending_balance_cents: number;
  /** The change from the plan as it stands, a month (spending), and in the ending balance. */
  gain_monthly_cents: number;
  gain_ending_cents: number;
}

/** A person the search moves. */
export interface ClaimingPerson {
  person_uuid: string;
  name: string;
  /** The ages searched, in months: from 62 (or their age now) to 70. */
  min_claim_age_months: number;
  max_claim_age_months: number;
  /** Their survivor claim ages searched, when they are a married survivor in the plan; else null. */
  survivor_range: { min: number; max: number } | null;
}

export interface ClaimingAnswer {
  people: ClaimingPerson[];
  /** The plan as it stands. */
  current: ClaimingStrategy | null;
  /** The best found; null when there is no one to search (no adult with a benefit still to claim). */
  best: ClaimingStrategy | null;
  /** The best first, then at most two more that beat the plan and are other choices (meaningfullyDifferent): a year or more apart, or another survivor claim. */
  top: ClaimingStrategy[];
  /** For each person alone, the others at their plan ages: their best ages. */
  each: { person_uuid: string; best: ClaimingStrategy }[];
  /** Plans tried. */
  tries: number;
  /** False when the search stopped at its work budget: the answer is the best found by then. */
  complete: boolean;
  /** Why there is nothing to search, when there isn't. */
  reason: 'social_security_off' | 'no_one_to_claim' | null;
}

const ADULTS = new Set(['self', 'spouse', 'partner']);

/** A model's work a projection (its horizon's years × rows), as simulationPathWork counts it. */
function projectionWork(model: RetirementModel): number {
  const rows = 200 + model.people.length + 15 * model.accounts.filter((a) => a.included).length + model.cash_flows.length + 4 * model.spending.length;
  return Math.max(1, planHorizonYears(model)) * rows;
}

export interface ClaimingOptions {
  /** The work budget in place of CLAIMING_WORK_BUDGET (a test's). */
  work_budget?: number;
}

/** The people the search moves: in-plan adults with a benefit of their own still to claim (not one in payment), who can still claim by 70. */
export function claimingPeople(model: RetirementModel): ClaimingPerson[] {
  const startIndex = monthIndexOf(model.start_date);
  const plans = new Map(socialSecurityPlans(model).map((p) => [p.person_uuid, p]));
  const out: ClaimingPerson[] = [];
  for (const person of model.people) {
    if (!person.in_plan || !ADULTS.has(person.relationship)) continue;
    if ((person.ss_benefit_in_payment_cents ?? null) !== null) continue;
    if ((planBenefitAtFraCents(model, person) ?? 0) <= 0) continue;
    // Their age now, in months (the next whole month): no claim in the past.
    const now = startIndex - monthIndexOf(person.birth_date) + 1;
    const min = Math.max(SS_MIN_CLAIM_AGE_MONTHS, now);
    if (min > SS_MAX_CLAIM_AGE_MONTHS) continue;
    const plan = plans.get(person.uuid);
    // A married survivor (their spouse dies first, with a record) before 70: their survivor claim age matters.
    const spouse = plan?.spouse_uuid ? plans.get(plan.spouse_uuid) : undefined;
    let survivor: ClaimingPerson['survivor_range'] = null;
    if (plan?.eligibility === 'spouse' && spouse && spouse.death_index < plan.death_index) {
      const spousePerson = model.people.find((p) => p.uuid === spouse.person_uuid);
      // Their age (SSA's, the claim-month rule) in the month after the death.
      const deathAge = spouse.death_index - monthIndexOf(person.birth_date) - (Number(person.birth_date.slice(8, 10)) <= 2 ? 0 : 1);
      // A survivor claim age before the death is the same as at it: the range starts there. A death after 70 leaves nothing to choose.
      const sMin = Math.max(SS_SURVIVOR_MIN_AGE_MONTHS, now, deathAge);
      if (spousePerson && (planBenefitAtFraCents(model, spousePerson) ?? 0) > 0 && sMin < SS_MAX_CLAIM_AGE_MONTHS) survivor = { min: sMin, max: SS_MAX_CLAIM_AGE_MONTHS };
    }
    out.push({ person_uuid: person.uuid, name: person.name, min_claim_age_months: min, max_claim_age_months: SS_MAX_CLAIM_AGE_MONTHS, survivor_range: survivor });
  }
  return out;
}

/** The model with these ages in place. */
function withAges(model: RetirementModel, ages: readonly ClaimingAges[]): RetirementModel {
  const byUuid = new Map(ages.map((a) => [a.person_uuid, a]));
  return {
    ...model,
    people: model.people.map((p): RetirementModelPerson => {
      const a = byUuid.get(p.uuid);
      return a ? { ...p, ss_claim_age_months: a.claim_age_months, ss_survivor_claim_age_months: a.survivor_claim_age_months } : p;
    }),
  };
}

/** Whether `a` is better than `b`: achievable first, then more spending (beyond a dollar a month), then a higher ending balance. */
function better(a: Omit<ClaimingStrategy, 'gain_monthly_cents' | 'gain_ending_cents'>, b: Omit<ClaimingStrategy, 'gain_monthly_cents' | 'gain_ending_cents'>): boolean {
  if (a.achievable !== b.achievable) return a.achievable;
  const dollarsA = Math.round(a.monthly_spending_cents / SPENDING_TIE_CENTS);
  const dollarsB = Math.round(b.monthly_spending_cents / SPENDING_TIE_CENTS);
  if (dollarsA !== dollarsB) return dollarsA > dollarsB;
  return a.ending_balance_cents > b.ending_balance_cents;
}

export function optimizeClaiming(planModel: RetirementModel, options: ClaimingOptions = {}): ClaimingAnswer {
  // A plan of many budget lines is searched with its alike lines summed (the same spending to a cent a line).
  const model = collapseSpending(planModel);
  const empty = (reason: ClaimingAnswer['reason'], people: ClaimingPerson[] = []): ClaimingAnswer => ({ people, current: null, best: null, top: [], each: [], tries: 0, complete: true, reason });
  if (model.settings.social_security_enabled === false) return empty('social_security_off');
  const people = claimingPeople(model);
  if (people.length === 0) return empty('no_one_to_claim');

  const budget = options.work_budget ?? CLAIMING_WORK_BUDGET;
  const perTry = projectionWork(model) * PROJECTIONS_PER_TRY;
  const maxTries = Math.max(1, Math.floor(budget / perTry));
  type Scored = Omit<ClaimingStrategy, 'gain_monthly_cents' | 'gain_ending_cents'>;
  const tried = new Map<string, Scored>();
  let exhausted = false;
  const keyOf = (ages: readonly ClaimingAges[]): string => ages.map((a) => `${a.claim_age_months}/${a.survivor_claim_age_months ?? '-'}`).join(',');
  const evaluate = (raw: ClaimingAges[]): Scored | null => {
    // A survivor claim age at their own claim age is the same as none.
    const ages = raw.map((a) => (a.survivor_claim_age_months === a.claim_age_months ? { ...a, survivor_claim_age_months: null } : a));
    const key = keyOf(ages);
    const known = tried.get(key);
    if (known) return known;
    if (tried.size >= maxTries) {
      exhausted = true;
      return null;
    }
    const m = withAges(model, ages);
    const spending = maxSustainableSpending(m);
    const scored: Scored = {
      ages: ages.map((a) => ({ ...a })),
      monthly_spending_cents: spending.achievable ? spending.monthly_spending_cents : 0,
      achievable: spending.achievable,
      ending_balance_cents: projectRetirement(m).summary.ending_balance_cents,
    };
    tried.set(key, scored);
    return scored;
  };

  // The plan as it stands: each person's claim age (full retirement age without one), survivor claim as set.
  const personOf = new Map(model.people.map((p) => [p.uuid, p]));
  const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
  const currentAges: ClaimingAges[] = people.map((c) => {
    const p = personOf.get(c.person_uuid);
    const claim = p?.ss_claim_age_months ?? fullRetirementAgeMonths(p?.birth_date ?? model.start_date);
    const survivor = c.survivor_range ? (p?.ss_survivor_claim_age_months ?? null) : null;
    return {
      person_uuid: c.person_uuid,
      claim_age_months: clamp(claim, c.min_claim_age_months, c.max_claim_age_months),
      survivor_claim_age_months: survivor === null || !c.survivor_range ? null : clamp(survivor, c.survivor_range.min, c.survivor_range.max),
    };
  });
  // The plan exactly as it stands (a claim age already past included), to measure against; the search starts from its ages within the ranges.
  const asItStands = ((): Scored => {
    const spending = maxSustainableSpending(model);
    return {
      ages: people.map((c) => {
        const p = personOf.get(c.person_uuid);
        return {
          person_uuid: c.person_uuid,
          claim_age_months: p?.ss_claim_age_months ?? fullRetirementAgeMonths(p?.birth_date ?? model.start_date),
          survivor_claim_age_months: c.survivor_range ? (p?.ss_survivor_claim_age_months ?? null) : null,
        };
      }),
      monthly_spending_cents: spending.achievable ? spending.monthly_spending_cents : 0,
      achievable: spending.achievable,
      ending_balance_cents: projectRetirement(model).summary.ending_balance_cents,
    };
  })();
  const current: Scored = asItStands;
  let best: Scored | null = evaluate(currentAges);
  const consider = (ages: ClaimingAges[]): void => {
    const scored = evaluate(ages);
    if (scored && (best === null || better(scored, best))) best = scored;
  };
  /** Ages a year apart over a range, the range's ends included. */
  const yearly = (min: number, max: number): number[] => {
    const out: number[] = [];
    for (let age = Math.ceil(min / 12) * 12; age <= max; age += 12) out.push(age);
    if (out[0] !== min) out.unshift(min);
    if (out[out.length - 1] !== max) out.push(max);
    return out;
  };
  const vary = (base: readonly ClaimingAges[], index: number, change: Partial<ClaimingAges>): ClaimingAges[] => base.map((a, i) => (i === index ? { ...a, ...change } : a));
  const bestAges = (): ClaimingAges[] => (best ?? current)?.ages.map((a) => ({ ...a })) ?? currentAges;

  // Each person alone, the others at their plan ages (and the start of the joint search).
  const each: { person_uuid: string; best: Scored }[] = [];
  people.forEach((c, i) => {
    let alone: Scored | null = current;
    for (const age of yearly(c.min_claim_age_months, c.max_claim_age_months)) {
      const scored = evaluate(vary(currentAges, i, { claim_age_months: age }));
      if (scored && (alone === null || better(scored, alone))) alone = scored;
    }
    if (alone) each.push({ person_uuid: c.person_uuid, best: alone });
    if (alone && (best === null || better(alone, best))) best = alone;
  });

  // Together: every pair of claim years when they fit (with a survivor's few survivor claim ages:
  // at the death, at their survivor full retirement age, at 70, and none), else each in turn, twice.
  const grids = people.map((c) => yearly(c.min_claim_age_months, c.max_claim_age_months));
  const survivorOptions = people.map((c): (number | null)[] => {
    if (!c.survivor_range) return [null];
    const p = personOf.get(c.person_uuid);
    const fra = p ? survivorFullRetirementAgeMonths(p.birth_date) : c.survivor_range.max;
    return [null, ...new Set([c.survivor_range.min, Math.min(c.survivor_range.max, Math.max(c.survivor_range.min, fra)), c.survivor_range.max])];
  });
  const pairs = grids.reduce((n, g, i) => n * g.length * (survivorOptions[i]?.length ?? 1), 1);
  if ((people.length > 1 || people.some((c) => c.survivor_range)) && pairs <= maxTries / 2) {
    const walk = (i: number, ages: ClaimingAges[]): void => {
      if (i === people.length) return consider(ages);
      for (const age of grids[i] ?? []) {
        for (const survivor of survivorOptions[i] ?? [null]) walk(i + 1, vary(ages, i, { claim_age_months: age, survivor_claim_age_months: survivor }));
      }
    };
    walk(0, bestAges());
  } else if (people.length > 1) {
    for (let round = 0; round < 2; round += 1) {
      people.forEach((_, i) => {
        for (const age of grids[i] ?? []) consider(vary(bestAges(), i, { claim_age_months: age }));
      });
    }
  }
  // A survivor's own claim age for the survivor benefit, with the best ages; then their own claim again with it.
  people.forEach((c, i) => {
    if (!c.survivor_range) return;
    for (const age of [null, ...yearly(c.survivor_range.min, c.survivor_range.max)]) consider(vary(bestAges(), i, { survivor_claim_age_months: age }));
    for (const age of grids[i] ?? []) consider(vary(bestAges(), i, { claim_age_months: age }));
  });
  // Month by month around the best, each person in turn.
  people.forEach((c, i) => {
    const centre = bestAges()[i]?.claim_age_months ?? c.min_claim_age_months;
    for (let age = Math.max(c.min_claim_age_months, centre - 11); age <= Math.min(c.max_claim_age_months, centre + 11); age += 1) consider(vary(bestAges(), i, { claim_age_months: age }));
    const survivorCentre = bestAges()[i]?.survivor_claim_age_months ?? null;
    if (c.survivor_range && survivorCentre !== null) {
      for (let age = Math.max(c.survivor_range.min, survivorCentre - 11); age <= Math.min(c.survivor_range.max, survivorCentre + 11); age += 1) consider(vary(bestAges(), i, { survivor_claim_age_months: age }));
    }
  });

  const gain = (s: Scored): ClaimingStrategy => ({
    ...s,
    gain_monthly_cents: s.monthly_spending_cents - (current?.monthly_spending_cents ?? 0),
    gain_ending_cents: s.ending_balance_cents - (current?.ending_balance_cents ?? 0),
  });
  // The three best, each a different set of claim years (the best of each).
  const byYears = new Map<string, Scored>();
  for (const s of tried.values()) {
    const key = s.ages.map((a) => `${Math.floor(a.claim_age_months / 12)}/${a.survivor_claim_age_months === null ? '-' : Math.floor(a.survivor_claim_age_months / 12)}`).join(',');
    const held = byYears.get(key);
    if (!held || better(s, held)) byYears.set(key, s);
  }
  const ranked = [...byYears.values()].sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0));
  // Never worse than the plan as it stands: then it is the answer.
  const found = best as Scored | null;
  const finalBest = found === null || better(current, found) ? current : found;
  // The next best are other choices, not the best a month either way: each a year or more apart in
  // some person's claim age, or another survivor claim, from the best and each other; and only those
  // that beat the plan as it stands (none, when no other choice does).
  const top: Scored[] = finalBest ? [finalBest] : [];
  for (const s of ranked) {
    if (top.length >= 3) break;
    if (!better(s, current) || !top.every((t) => meaningfullyDifferent(s, t))) continue;
    top.push(s);
  }
  return {
    people,
    current: current ? gain(current) : null,
    best: finalBest ? gain(finalBest) : null,
    top: top.map(gain),
    each: each.map((e) => ({ person_uuid: e.person_uuid, best: gain(e.best) })),
    tries: tried.size,
    complete: !exhausted,
    reason: null,
  };
}

/**
 * Whether two strategies are different choices for someone: claim ages a year or more apart, or a
 * survivor claim taken where the other has none, or a year or more apart.
 */
export function meaningfullyDifferent(a: { ages: readonly ClaimingAges[] }, b: { ages: readonly ClaimingAges[] }): boolean {
  return a.ages.some((x, i) => {
    const y = b.ages[i];
    if (!y) return true;
    if (Math.abs(x.claim_age_months - y.claim_age_months) >= 12) return true;
    if ((x.survivor_claim_age_months === null) !== (y.survivor_claim_age_months === null)) return true;
    return x.survivor_claim_age_months !== null && y.survivor_claim_age_months !== null && Math.abs(x.survivor_claim_age_months - y.survivor_claim_age_months) >= 12;
  });
}


// ---------------------------------------------------------------------------
// The answer in dollars: GET /api/retirement/plans/:uuid/claiming, and the page's words.

/** Months of age as words: "67", "66 and 4 months". */
export function claimAgeText(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return rest === 0 ? `${years}` : `${years} and ${rest} ${rest === 1 ? 'month' : 'months'}`;
}

/** Whole dollars, signed: "+$512", "−$40". */
const signedDollars = (cents: number): string => `${cents < 0 ? '−' : '+'}$${Math.round(Math.abs(cents) / 100).toLocaleString('en-US')}`;

/**
 * A strategy in words: "Claim at 70 and 67: +$512 a month for life" (the people in the search's
 * order; a survivor's survivor claim age said after: "Sam takes the survivor benefit at 64 and 7
 * months"). With `baseMonthlyCents`, the spending the plan supports as it stands, the gain's share of
 * it too: "+$130 a month for life, about 1% more".
 */
export function claimingSummary(
  strategy: Pick<ClaimingStrategy, 'ages' | 'gain_monthly_cents'>,
  people: readonly Pick<ClaimingPerson, 'person_uuid' | 'name'>[],
  baseMonthlyCents?: number,
): string {
  const ages = strategy.ages.map((a) => claimAgeText(a.claim_age_months));
  const claim = ages.length === 2 ? `Claim at ${ages[0] ?? ''} and ${ages[1] ?? ''}` : `Claim at ${ages.join(', ')}`;
  const survivors = strategy.ages
    .filter((a) => a.survivor_claim_age_months !== null)
    .map((a) => `${people.find((p) => p.person_uuid === a.person_uuid)?.name ?? 'the survivor'} takes the survivor benefit at ${claimAgeText(a.survivor_claim_age_months ?? 0)}`);
  const dollars = Math.round(strategy.gain_monthly_cents / 100);
  const share = baseMonthlyCents !== undefined && baseMonthlyCents > 0 ? (Math.abs(strategy.gain_monthly_cents) / baseMonthlyCents) * 100 : null;
  const shareText = share === null ? '' : `, ${share < 0.5 ? 'under 1%' : `about ${Math.round(share)}%`} ${strategy.gain_monthly_cents > 0 ? 'more' : 'less'}`;
  const gain = dollars === 0 ? 'the same as the plan now' : `${signedDollars(strategy.gain_monthly_cents)} a month for life${shareText}`;
  return `${claim}${survivors.length ? ` (${survivors.join('; ')})` : ''}: ${gain}`;
}

export interface ClaimingStrategyAnswer {
  ages: ClaimingAges[];
  monthly_spending: string;
  achievable: boolean;
  ending_balance: string;
  gain_monthly: string;
  gain_ending: string;
  /** In words: "Claim at 70 and 67: +$512 a month for life, about 4% more". The amounts here are whole dollars. */
  summary: string;
}

/** GET /api/retirement/plans/:uuid/claiming: the optimizer's suggestions, in dollars (never applied). */
export interface RetirementClaimingAnswer {
  plan: { uuid: string; name: string; is_scenario: boolean; base_plan_uuid: string };
  people: ClaimingPerson[];
  current: ClaimingStrategyAnswer | null;
  best: ClaimingStrategyAnswer | null;
  top: ClaimingStrategyAnswer[];
  each: { person_uuid: string; best: ClaimingStrategyAnswer }[];
  tries: number;
  complete: boolean;
  reason: ClaimingAnswer['reason'];
  /** What the suggestions are and aren't. */
  method: string;
  amounts_in: 'today';
}

export const CLAIMING_METHOD_TEXT =
  'The claim ages (62 to 70, by month) that let the plan spend the most for life at steady returns, the higher ending balance breaking a tie; a married survivor’s age for the survivor benefit is searched too. A suggestion: nothing is changed until it is applied. It reads the plan’s own death ages and its benefit cut, not the chance of living longer or shorter.';

/** The optimizer's answer in dollars, for a plan. */
export function claimingInDollars(plan: RetirementClaimingAnswer['plan'], answer: ClaimingAnswer): RetirementClaimingAnswer {
  // Projected money in whole dollars, as the projection's pages show it: no more exact than that.
  const whole = (cents: number): string => centsText(Math.round(cents / 100) * 100);
  const inDollars = (s: ClaimingStrategy): ClaimingStrategyAnswer => ({
    ages: s.ages.map((a) => ({ ...a })),
    monthly_spending: whole(s.monthly_spending_cents),
    achievable: s.achievable,
    ending_balance: whole(s.ending_balance_cents),
    gain_monthly: whole(s.gain_monthly_cents),
    gain_ending: whole(s.gain_ending_cents),
    summary: claimingSummary(s, answer.people, answer.current?.monthly_spending_cents),
  });
  return {
    plan,
    people: answer.people.map((p) => ({ ...p })),
    current: answer.current ? inDollars(answer.current) : null,
    best: answer.best ? inDollars(answer.best) : null,
    top: answer.top.map(inDollars),
    each: answer.each.map((e) => ({ person_uuid: e.person_uuid, best: inDollars(e.best) })),
    tries: answer.tries,
    complete: answer.complete,
    reason: answer.reason,
    method: CLAIMING_METHOD_TEXT,
    amounts_in: 'today',
  };
}
