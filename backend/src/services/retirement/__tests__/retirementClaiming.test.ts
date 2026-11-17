import { describe, expect, it } from 'vitest';
import { claimingInDollars, claimingSummary, maxSustainableSpending, meaningfullyDifferent, optimizeClaiming, type RetirementModel } from '@nuggets/shared';
import { account, model, person, spendingItem } from './retirementFixtures.js';

/**
 * The claiming optimizer: the claim ages that let the plan spend the most for life at steady
 * returns. Each case's answer is known from the rules: a long life pays delaying, a short one
 * claiming early, and a survivor whose own benefit at 70 is the larger takes the survivor benefit
 * first.
 */

const START = '2026-11-17';
const withMoney = (people: RetirementModel['people'], over: Partial<RetirementModel> = {}): RetirementModel =>
  model({
    start_date: START,
    people,
    accounts: [account({ balance_cents: 60_000_000, tax_treatment: 'roth' })],
    spending: [spendingItem({ monthly_cents: 300_000 }), spendingItem({ budget_item_uuid: 'item-b', name: 'Travel', essential: false, monthly_cents: 100_000 })],
    ...over,
  });

describe('optimizeClaiming', () => {
  it('has a long-lived single person claim at 70, and says what it gains', () => {
    const m = withMoney([person({ uuid: 'a', birth_date: '1966-04-15', ss_benefit_at_fra_cents: 250_000, ss_claim_age_months: 744, planning_age_years: 100 })]);
    const answer = optimizeClaiming(m);
    expect(answer.complete).toBe(true);
    expect(answer.best?.ages).toEqual([{ person_uuid: 'a', claim_age_months: 840, survivor_claim_age_months: null }]);
    // The gain is the spending at 70 less the spending at 62 (the plan as it stands).
    const at = (claim: number) => maxSustainableSpending({ ...m, people: m.people.map((p) => ({ ...p, ss_claim_age_months: claim })) }).monthly_spending_cents;
    expect(answer.current?.monthly_spending_cents).toBe(at(744));
    expect(answer.best?.gain_monthly_cents).toBe(at(840) - at(744));
    expect(answer.best?.gain_monthly_cents).toBeGreaterThan(0);
    expect(answer.top).toHaveLength(3);
    expect(answer.top[0]).toEqual(answer.best);
  });

  it('has a person who dies young claim at 62', () => {
    const m = withMoney([person({ uuid: 'a', birth_date: '1966-04-15', ss_benefit_at_fra_cents: 250_000, planning_age_years: 70 })]);
    expect(optimizeClaiming(m).best?.ages[0]?.claim_age_months).toBe(744);
  });

  it('finds the survivor-first strategy: the survivor benefit early, their own at 70', () => {
    // The worker (PIA $3,000) dies at 66 (end of 2030); the survivor (born 1966, PIA $2,500) lives to 95.
    const m = withMoney([
      person({ uuid: 'w', birth_date: '1964-06-15', ss_benefit_at_fra_cents: 300_000, death_age_years: 66, planning_age_years: 66 }),
      person({ uuid: 's', relationship: 'spouse', birth_date: '1966-06-15', ss_benefit_at_fra_cents: 250_000, ss_claim_age_months: 804, planning_age_years: 95 }),
    ]);
    const answer = optimizeClaiming(m);
    const survivor = answer.best?.ages.find((a) => a.person_uuid === 's');
    expect(answer.people.find((p) => p.person_uuid === 's')?.survivor_range).not.toBeNull();
    // Their own at 70 ($3,100) is more than the survivor benefit ($3,000): the survivor benefit first, from the death.
    expect(survivor?.claim_age_months).toBe(840);
    expect(survivor?.survivor_claim_age_months).not.toBeNull();
    expect(survivor?.survivor_claim_age_months ?? 840).toBeLessThan(804);
    expect(answer.best?.gain_monthly_cents).toBeGreaterThan(0);
    // At least as good as the reverse strategy worked by hand: their own at 62, the survivor benefit whole at 67.
    const reverse = maxSustainableSpending({ ...m, people: m.people.map((p) => (p.uuid === 's' ? { ...p, ss_claim_age_months: 744, ss_survivor_claim_age_months: 804 } : p)) });
    expect(answer.best?.monthly_spending_cents ?? 0).toBeGreaterThanOrEqual(reverse.monthly_spending_cents);
  });

  it('never answers worse than the plan as it stands', () => {
    const m = withMoney([
      person({ uuid: 'a', birth_date: '1968-01-20', ss_benefit_at_fra_cents: 280_000, ss_claim_age_months: 840 }),
      person({ uuid: 'b', relationship: 'spouse', birth_date: '1969-09-02', ss_benefit_at_fra_cents: 90_000, ss_claim_age_months: 744 }),
    ]);
    const answer = optimizeClaiming(m);
    expect(answer.best?.gain_monthly_cents).toBeGreaterThanOrEqual(0);
    expect(answer.each.map((e) => e.person_uuid)).toEqual(['a', 'b']);
    for (const s of answer.top) expect(s.monthly_spending_cents).toBeLessThanOrEqual(answer.best?.monthly_spending_cents ?? 0);
  });

  it('measures against the plan exactly as it stands, a claim age already past included, and never answers worse', () => {
    // Born 1960-03-15 with a claim age of 66 already past: the search can only claim from now, so the
    // plan as it stands is the comparison, and it stays the answer when nothing beats it.
    const m = withMoney([person({ uuid: 'a', birth_date: '1960-03-15', ss_benefit_at_fra_cents: 250_000, ss_claim_age_months: 792 })]);
    const answer = optimizeClaiming(m);
    expect(answer.current?.monthly_spending_cents).toBe(maxSustainableSpending(m).monthly_spending_cents);
    expect(answer.current?.ages[0]?.claim_age_months).toBe(792);
    expect(answer.best?.gain_monthly_cents).toBeGreaterThanOrEqual(0);
    // Over random plans, the best applied is never below the plan as it stands.
    let seed = 7;
    const next = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
    for (let i = 0; i < 12; i += 1) {
      const birth = `${1958 + Math.floor(next() * 12)}-${String(1 + Math.floor(next() * 12)).padStart(2, '0')}-${String(1 + Math.floor(next() * 27)).padStart(2, '0')}`;
      const plan = withMoney(
        [
          person({ uuid: 'a', birth_date: birth, ss_benefit_at_fra_cents: 100_000 + Math.floor(next() * 300_000), ss_claim_age_months: 744 + Math.floor(next() * 97), planning_age_years: 75 + Math.floor(next() * 25) }),
          person({ uuid: 'b', relationship: 'spouse', birth_date: '1964-07-20', ss_benefit_at_fra_cents: Math.floor(next() * 200_000), ss_claim_age_months: 804, ss_survivor_claim_age_months: next() < 0.5 ? null : 760 }),
        ],
        { accounts: [account({ balance_cents: Math.floor(next() * 120_000_000), tax_treatment: 'roth' })] },
      );
      const found = optimizeClaiming(plan);
      expect(found.current?.monthly_spending_cents).toBe(maxSustainableSpending(plan).monthly_spending_cents);
      const applied = maxSustainableSpending({ ...plan, people: plan.people.map((p) => {
        const ages = found.best?.ages.find((a) => a.person_uuid === p.uuid);
        return ages ? { ...p, ss_claim_age_months: ages.claim_age_months, ss_survivor_claim_age_months: ages.survivor_claim_age_months } : p;
      }) });
      expect(Math.round(applied.monthly_spending_cents / 100)).toBeGreaterThanOrEqual(Math.round(maxSustainableSpending(plan).monthly_spending_cents / 100));
    }
  }, 60_000);

  it('picks next best that are other choices, a year or more apart or another survivor claim, and answers whole dollars', () => {
    const m = withMoney([
      person({ uuid: 'a', birth_date: '1966-04-15', ss_benefit_at_fra_cents: 250_000, ss_claim_age_months: 744, planning_age_years: 100 }),
      person({ uuid: 'b', relationship: 'spouse', birth_date: '1967-09-02', ss_benefit_at_fra_cents: 180_000, ss_claim_age_months: 744, planning_age_years: 100 }),
    ]);
    const answer = optimizeClaiming(m);
    for (let i = 0; i < answer.top.length; i += 1) {
      for (let j = 0; j < i; j += 1) expect(meaningfullyDifferent(answer.top[i]!, answer.top[j]!)).toBe(true);
      if (i > 0) expect(answer.top[i]!.gain_monthly_cents).toBeGreaterThan(0);
    }
    const dollars = claimingInDollars({ uuid: 'p', name: 'P', is_scenario: false, base_plan_uuid: 'p' }, answer);
    for (const s of [dollars.best, dollars.current, ...dollars.top]) {
      for (const amount of [s?.monthly_spending, s?.ending_balance, s?.gain_monthly, s?.gain_ending]) expect(amount).toMatch(/^-?\d+\.00$/);
    }
    expect(dollars.best?.summary).toMatch(/a month for life, (about \d+%|under 1%) more$/);
  });

  it('says a gain with its share of the plan’s spending', () => {
    const ages = [{ person_uuid: 'a', claim_age_months: 840, survivor_claim_age_months: null }];
    const people = [{ person_uuid: 'a', name: 'Alex' }];
    expect(claimingSummary({ ages, gain_monthly_cents: 13_000 }, people, 1_200_000)).toBe('Claim at 70: +$130 a month for life, about 1% more');
    expect(claimingSummary({ ages, gain_monthly_cents: 4_000 }, people, 1_200_000)).toBe('Claim at 70: +$40 a month for life, under 1% more');
    expect(claimingSummary({ ages, gain_monthly_cents: 40 }, people, 1_200_000)).toBe('Claim at 70: the same as the plan now');
    expect(claimingSummary({ ages, gain_monthly_cents: 13_000 }, people)).toBe('Claim at 70: +$130 a month for life');
  });

  it('stops at its work budget with the best found so far, and says so', () => {
    const m = withMoney([person({ uuid: 'a', birth_date: '1966-04-15', ss_benefit_at_fra_cents: 250_000, planning_age_years: 100 })]);
    const answer = optimizeClaiming(m, { work_budget: 1 });
    expect(answer.complete).toBe(false);
    expect(answer.tries).toBe(1);
    expect(answer.best).toEqual(answer.current);
  });

  it('has nothing to search with Social Security off, or only a benefit in payment, or no one under 70', () => {
    const off = withMoney([person({ ss_benefit_at_fra_cents: 200_000 })]);
    expect(optimizeClaiming({ ...off, settings: { ...off.settings, social_security_enabled: false } }).reason).toBe('social_security_off');
    expect(optimizeClaiming(withMoney([person({ ss_benefit_in_payment_cents: 200_000 })])).reason).toBe('no_one_to_claim');
    expect(optimizeClaiming(withMoney([person({ birth_date: '1950-01-10', ss_benefit_at_fra_cents: 200_000 })])).reason).toBe('no_one_to_claim');
    // A person already 64 claims from now, not in the past.
    const answer = optimizeClaiming(withMoney([person({ uuid: 'a', birth_date: '1962-03-10', ss_benefit_at_fra_cents: 200_000 })]));
    expect(answer.people[0]?.min_claim_age_months).toBe(2026 * 12 + 10 - (1962 * 12 + 2) + 1);
  });
});
