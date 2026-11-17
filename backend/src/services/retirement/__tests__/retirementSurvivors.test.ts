import { describe, expect, it } from 'vitest';
import {
  earliestRetirement,
  projectRetirement,
  retirementModelWarnings as allModelWarnings,
  socialSecurityPlans,
  spousalFactor,
  spousalTopUpCents,
  survivorBenefitCents,
  survivorFactor,
  survivorFullRetirementAgeMonths,
  type ProjectionYear,
} from '@nuggets/shared';
import { account, cashFlow, federalModel, model, person, spendingItem } from './retirementFixtures.js';

/** Hand-computed spousal and survivor Social Security, and a household after a death. */

const yearOf = (years: readonly ProjectionYear[], year: number): ProjectionYear => {
  const row = years.find((y) => y.year === year);
  if (!row) throw new Error(`no ${year} in the projection`);
  return row;
};

// Born 1965: full retirement age 67, survivor full retirement age 67.
const FRA67 = '1965-05-10';


/** The model's warnings but the silent zeros (no Social Security, no contributions), which these plans have and other tests cover. */
const retirementModelWarnings = (m: Parameters<typeof allModelWarnings>[0]) => allModelWarnings(m).filter((w) => w.code !== 'SS_BENEFIT_MISSING' && w.code !== 'NO_CONTRIBUTIONS');

describe('spousal benefit', () => {
  it('at full retirement age is half the worker’s benefit less the spouse’s own', () => {
    expect(spousalTopUpCents(0, 200_000, FRA67, 67 * 12)).toBe(100_000);
    expect(spousalTopUpCents(60_000, 200_000, FRA67, 67 * 12)).toBe(40_000);
    // Own benefit above half the worker's: no top-up.
    expect(spousalTopUpCents(120_000, 200_000, FRA67, 67 * 12)).toBe(0);
  });

  it('at 62 with full retirement age 67 is 32.5% of the worker’s benefit', () => {
    // 60 months early: 36 × 25/36 % + 24 × 5/12 % = 35 %, so 50 % × 65 % = 32.5 %.
    expect(spousalFactor(FRA67, 62 * 12)).toBe(0.65);
    expect(spousalTopUpCents(0, 200_000, FRA67, 62 * 12)).toBe(65_000);
  });

  it('three years early is 75% of the excess, and earns no delayed credits', () => {
    expect(spousalFactor(FRA67, 64 * 12)).toBe(0.75);
    expect(spousalFactor(FRA67, 70 * 12)).toBe(1);
    expect(spousalTopUpCents(0, 200_000, FRA67, 70 * 12)).toBe(100_000);
  });
});

describe('survivor benefit', () => {
  it('has the survivor full retirement age table', () => {
    expect(survivorFullRetirementAgeMonths('1939-06-01')).toBe(65 * 12);
    expect(survivorFullRetirementAgeMonths('1942-06-01')).toBe(65 * 12 + 6);
    expect(survivorFullRetirementAgeMonths('1945-06-01')).toBe(66 * 12);
    expect(survivorFullRetirementAgeMonths('1956-06-01')).toBe(66 * 12);
    expect(survivorFullRetirementAgeMonths('1957-06-01')).toBe(66 * 12 + 2);
    expect(survivorFullRetirementAgeMonths('1961-06-01')).toBe(66 * 12 + 10);
    expect(survivorFullRetirementAgeMonths('1962-06-01')).toBe(67 * 12);
    // The day before the birthday: Jan 1 1957 counts as 1956.
    expect(survivorFullRetirementAgeMonths('1957-01-01')).toBe(66 * 12);
  });

  it('is reduced to 71.5% at 60, in a line to 100% at the survivor full retirement age', () => {
    expect(survivorFactor(FRA67, 60 * 12)).toBe(0.715);
    expect(survivorFactor(FRA67, 67 * 12)).toBe(1);
    expect(survivorFactor(FRA67, 72 * 12)).toBe(1);
    // Halfway (42 of 84 months early): 1 − 0.285 / 2.
    expect(survivorFactor(FRA67, 63 * 12 + 6)).toBeCloseTo(0.8575, 10);
    const atFra = { benefit_at_fra_cents: 200_000, birth_date: FRA67, claim_age_months: 67 * 12, death_age_months: 75 * 12 };
    expect(survivorBenefitCents(atFra, FRA67, 60 * 12)).toBe(143_000);
  });

  it('of an early claimer is at least 82.5% of the deceased’s benefit at full retirement age', () => {
    // Claimed at 62: $1,400 of a $2,000 benefit; the survivor gets max($1,400, $1,650).
    const early = { benefit_at_fra_cents: 200_000, birth_date: FRA67, claim_age_months: 62 * 12, death_age_months: 75 * 12 };
    expect(survivorBenefitCents(early, FRA67, 67 * 12)).toBe(165_000);
    // Claimed a year early ($1,866.66 → $1,866): above the floor, so their own.
    expect(survivorBenefitCents({ ...early, claim_age_months: 66 * 12 }, FRA67, 67 * 12)).toBe(186_600);
    // Taken at 60, reduced first: $1,430, under the limit.
    expect(survivorBenefitCents(early, FRA67, 60 * 12)).toBe(143_000);
  });

  it('of a delayer has the delayed credits', () => {
    const late = { benefit_at_fra_cents: 200_000, birth_date: FRA67, claim_age_months: 70 * 12, death_age_months: 80 * 12 };
    expect(survivorBenefitCents(late, FRA67, 67 * 12)).toBe(248_000);
  });

  it('of one who died unclaimed is the benefit at full retirement age, with the credits earned after it', () => {
    const unclaimed = { benefit_at_fra_cents: 200_000, birth_date: FRA67, claim_age_months: null, death_age_months: 64 * 12 };
    expect(survivorBenefitCents(unclaimed, FRA67, 67 * 12)).toBe(200_000);
    // Died at 68, unclaimed: 12 months × 2/3 % = 8 %.
    expect(survivorBenefitCents({ ...unclaimed, death_age_months: 68 * 12 }, FRA67, 67 * 12)).toBe(216_000);
  });
});

describe('a married couple in the projection', () => {
  // Both born mid-June 1960 (full retirement age 67): a claim at 67 pays from July 2027.
  const alex = person({ uuid: 'alex', birth_date: '1960-06-15', relationship: 'self', ss_benefit_at_fra_cents: 200_000, ss_claim_age_months: 67 * 12 });
  const blake = person({ uuid: 'blake', name: 'Blake', birth_date: '1960-06-15', relationship: 'spouse', ss_benefit_at_fra_cents: null, ss_claim_age_months: 67 * 12 });
  const cash = account({ balance_cents: 1_000_000_000 });

  it('pays the spouse with no record of their own half the worker’s benefit', () => {
    const projection = projectRetirement(model({ people: [alex, blake], accounts: [cash] }));
    const y2028 = yearOf(projection.years, 2028);
    expect(y2028.social_security_by_person).toEqual([
      { person_uuid: 'alex', own_cents: 2_400_000, spousal_cents: 0, survivor_cents: 0, children_cents: 0, withheld_cents: 0, total_cents: 2_400_000 },
      { person_uuid: 'blake', own_cents: 0, spousal_cents: 1_200_000, survivor_cents: 0, children_cents: 0, withheld_cents: 0, total_cents: 1_200_000 },
    ]);
    expect(y2028.income.social_security_cents).toBe(3_600_000);
    // 2027: July to December.
    expect(yearOf(projection.years, 2027).income.social_security_cents).toBe(6 * 300_000);
    expect(y2028.filing_status).toBe('married');
  });

  it('starts the spousal part no earlier than the worker’s claim, reduced by the age it starts at', () => {
    // Blake claims at 62 (own $600 × 0.7 = $420); Alex at 70.
    const b = { ...blake, ss_benefit_at_fra_cents: 60_000, ss_claim_age_months: 62 * 12 };
    const a = { ...alex, ss_claim_age_months: 70 * 12 };
    const [planA, planB] = socialSecurityPlans(model({ people: [a, b] }));
    expect(planA?.spousal).toBeNull();
    // Blake's spousal part starts with Alex's claim (age 70 and a month): past full retirement age, so the full $400.
    expect(planB?.own_monthly_cents).toBe(42_000);
    expect(planB?.spousal).toMatchObject({ start_index: planA?.claim_index, monthly_cents: 40_000 });
  });

  it('turns the survivor’s benefit to the deceased’s when one dies, and the spousal part ends', () => {
    // Alex dies at the end of 2030 (age 70); Blake, 70 in 2031, takes Alex's $2,000 from January.
    const projection = projectRetirement(model({ people: [{ ...alex, death_age_years: 70 }, blake], accounts: [cash] }));
    const y2030 = yearOf(projection.years, 2030);
    const y2031 = yearOf(projection.years, 2031);
    expect(y2030.alive).toEqual([
      { person_uuid: 'alex', alive: true },
      { person_uuid: 'blake', alive: true },
    ]);
    expect(y2030.filing_status).toBe('married');
    expect(y2031.alive).toEqual([
      { person_uuid: 'alex', alive: false },
      { person_uuid: 'blake', alive: true },
    ]);
    expect(y2031.filing_status).toBe('single');
    expect(y2031.social_security_by_person).toEqual([
      { person_uuid: 'alex', own_cents: 0, spousal_cents: 0, survivor_cents: 0, children_cents: 0, withheld_cents: 0, total_cents: 0 },
      { person_uuid: 'blake', own_cents: 0, spousal_cents: 0, survivor_cents: 2_400_000, children_cents: 0, withheld_cents: 0, total_cents: 2_400_000 },
    ]);
    // The horizon still runs to Blake's planning age (95 in 2055).
    expect(projection.years.at(-1)?.year).toBe(2055);
  });

  it('keeps a survivor’s own benefit when it is the larger', () => {
    const b = { ...blake, ss_benefit_at_fra_cents: 250_000 };
    const plans = socialSecurityPlans(model({ people: [{ ...alex, death_age_years: 70 }, b] }));
    // Blake's own $2,500 is above Alex's $2,000: no survivor top-up (and no spousal part).
    expect(plans[1]?.survivor).toBeNull();
    expect(plans[1]?.spousal).toBeNull();
  });

  it('waits for the survivor’s own claim when the death comes before it', () => {
    // Alex dies at 63 (end of 2023, before the plan); Blake files at 67 in July 2027: Alex's full $2,000 (died unclaimed before 67).
    const plans = socialSecurityPlans(model({ people: [{ ...alex, death_age_years: 63 }, blake] }));
    expect(plans[1]?.survivor).toMatchObject({ start_index: plans[1]?.claim_index, monthly_cents: 200_000, top_up_cents: 200_000 });
  });

  it('pays a partner neither spousal nor survivor benefits', () => {
    const partner = { ...blake, relationship: 'partner' as const };
    const plans = socialSecurityPlans(model({ people: [{ ...alex, death_age_years: 70 }, partner] }));
    expect(plans.map((p) => p.eligibility)).toEqual(['partner_not_eligible', 'partner_not_eligible']);
    expect(plans[1]?.spousal).toBeNull();
    expect(plans[1]?.survivor).toBeNull();
    const projection = projectRetirement(model({ people: [alex, partner], accounts: [cash] }));
    expect(yearOf(projection.years, 2028).filing_status).toBe('single');
  });

  it('applies the Social Security cut to every part', () => {
    const projection = projectRetirement(model({ people: [alex, blake], accounts: [cash], settings: { ss_cut: { enabled: true, from_year: 2028, percent: 20 } } }));
    expect(yearOf(projection.years, 2028).social_security_by_person[1]?.spousal_cents).toBe(960_000);
  });
});

describe('the household after a death', () => {
  const alex = person({ uuid: 'alex', birth_date: '1960-06-15', relationship: 'self', death_age_years: 70 });
  const blake = person({ uuid: 'blake', name: 'Blake', birth_date: '1960-06-15', relationship: 'spouse' });
  const cash = account({ balance_cents: 1_000_000_000 });

  it('drops spending to the survivor share from the year after the death', () => {
    const projection = projectRetirement(
      model({ people: [alex, blake], accounts: [cash], spending: [spendingItem()], cash_flows: [cashFlow({ amount_cents: 1_200_000 })] }),
    );
    // $1,000 a month and $12,000 a year: $24,000, then 75 %.
    expect(yearOf(projection.years, 2030).spending.total_cents).toBe(2_400_000);
    expect(yearOf(projection.years, 2030).survivor_household).toBe(false);
    expect(yearOf(projection.years, 2031).spending.total_cents).toBe(1_800_000);
    expect(yearOf(projection.years, 2031).survivor_household).toBe(true);
  });

  it('takes the plan’s survivor spending share', () => {
    const projection = projectRetirement(model({ people: [alex, blake], accounts: [cash], spending: [spendingItem()], settings: { survivor_spending_percent: 60 } }));
    expect(yearOf(projection.years, 2031).spending.total_cents).toBe(720_000);
  });

  it('pays on a pension at its survivor share, stops part-time work, and keeps other income', () => {
    const pension = cashFlow({ uuid: 'pension', direction: 'income', kind: 'pension', amount_cents: 100_000, frequency: 'monthly', owner_person_uuid: 'alex', survivor_percent: 50 });
    const single = cashFlow({ uuid: 'single', direction: 'income', kind: 'annuity', amount_cents: 100_000, frequency: 'monthly', owner_person_uuid: 'alex' });
    const work = cashFlow({ uuid: 'work', direction: 'income', kind: 'part_time', amount_cents: 100_000, frequency: 'monthly', owner_person_uuid: 'alex' });
    const rent = cashFlow({ uuid: 'rent', direction: 'income', kind: 'rental', amount_cents: 100_000, frequency: 'monthly', owner_person_uuid: 'alex' });
    const shared = cashFlow({ uuid: 'shared', direction: 'income', kind: 'pension', amount_cents: 100_000, frequency: 'monthly' });
    const run = (flow: ReturnType<typeof cashFlow>) => projectRetirement(model({ people: [alex, blake], accounts: [cash], cash_flows: [flow] }));
    const income = (flow: ReturnType<typeof cashFlow>, year: number) => {
      const row = yearOf(run(flow).years, year);
      return row.income.pension_annuity_cents + row.income.other_cents;
    };
    expect(income(pension, 2030)).toBe(1_200_000);
    expect(income(pension, 2031)).toBe(600_000);
    expect(income(single, 2031)).toBe(0);
    expect(income(work, 2031)).toBe(0);
    expect(income(rent, 2031)).toBe(1_200_000);
    expect(income(shared, 2031)).toBe(1_200_000);
  });

  it('ends a salary at a death before retirement', () => {
    const worker = { ...alex, retirement_age_months: 75 * 12, annual_salary_cents: 12_000_000 };
    const projection = projectRetirement(model({ people: [worker, blake], accounts: [cash] }));
    expect(yearOf(projection.years, 2030).income.salary_cents).toBe(12_000_000);
    expect(yearOf(projection.years, 2031).income.salary_cents).toBe(0);
  });

  it('ends the plan at a single person’s death', () => {
    const projection = projectRetirement(model({ people: [{ ...alex, death_age_years: 80 }], accounts: [cash], spending: [spendingItem()] }));
    expect(projection.years.at(-1)?.year).toBe(2040);
    expect(projection.years.every((y) => !y.survivor_household)).toBe(true);
  });
});

describe('whose death changes the household', () => {
  const cash = account({ balance_cents: 1_000_000_000 });

  it('takes a couple’s survivor years at the planning age too', () => {
    // Alex (born 1960) reaches 95 in 2055; Blake, born 1965, lives to 2060 at the survivor share.
    const projection = projectRetirement(
      model({ people: [person({ uuid: 'alex', birth_date: '1960-06-15' }), person({ uuid: 'blake', birth_date: '1965-06-15', relationship: 'spouse' })], accounts: [cash], spending: [spendingItem()] }),
    );
    expect(yearOf(projection.years, 2055).spending.total_cents).toBe(1_200_000);
    expect(yearOf(projection.years, 2056).spending.total_cents).toBe(900_000);
    expect(projection.years.at(-1)?.year).toBe(2060);
  });

  it('leaves the spending alone when a child in the plan dies', () => {
    const child = person({ uuid: 'kid', birth_date: '2000-06-15', relationship: 'child', planning_age_years: 50, death_age_years: 30 });
    const projection = projectRetirement(model({ people: [person({ uuid: 'alex', birth_date: '1960-06-15' }), child], accounts: [cash], spending: [spendingItem()] }));
    expect(yearOf(projection.years, 2031).spending.total_cents).toBe(1_200_000);
    expect(yearOf(projection.years, 2031).survivor_household).toBe(false);
  });
});

describe('death ages already passed', () => {
  // The fixtures' plan starts 2027-01-01; Alex is born 1967-03-15, 60 that year (59 on the day).
  const spouse = person({ uuid: 'person-b', name: 'Blair', relationship: 'spouse', birth_date: '1966-03-15' });

  it('are named in a warning, a planning age too', () => {
    const plan = model({ people: [person({ death_age_years: 59 }), { ...spouse, planning_age_years: 55 }] });
    const warnings = retirementModelWarnings(plan);
    expect(warnings.map((w) => [w.code, w.person_uuid])).toEqual([
      ['DEATH_AGE_PASSED', 'person-a'],
      ['DEATH_AGE_PASSED', 'person-b'],
    ]);
    expect(warnings[0]?.message).toContain('Alex’s death age, 59');
    expect(warnings[0]?.message).toContain('end of 2026, before it starts');
    expect(warnings[1]?.message).toContain('Blair’s planning age, 55');
    // By the calendar year, as the engine: dying at 60 is dying at the end of 2027, the plan's first year.
    expect(retirementModelWarnings(model({ people: [person({ death_age_years: 60 })] }))[0]?.message).toContain('end of 2027, its first year');
    expect(retirementModelWarnings(model({ people: [person({ birth_date: '1967-12-20', death_age_years: 60 })] })).map((w) => w.code)).toEqual(['DEATH_AGE_PASSED']);
    // A death age past this year's age is no warning.
    expect(retirementModelWarnings(model({ people: [person({ death_age_years: 61 })] }))).toEqual([]);
  });

  it('leave a plan with nobody alive with no spending, income or tax', () => {
    const plan = federalModel({
      people: [person({ death_age_years: 50, ss_benefit_at_fra_cents: 200_000 }), { ...spouse, death_age_years: 50 }],
      accounts: [account({ uuid: 'b', tax_treatment: 'taxable', balance_cents: 10_000_000 })],
      spending: [spendingItem({ monthly_cents: 500_000 })],
      cash_flows: [cashFlow({ direction: 'income', kind: 'other', name: 'Rent', amount_cents: 1_200_000 })],
    });
    const { years, summary } = projectRetirement(plan);
    expect(years).toHaveLength(1);
    const [only] = years;
    expect(only?.alive.every((a) => !a.alive)).toBe(true);
    expect(only?.spending.total_cents).toBe(0);
    expect(only?.income.total_cents).toBe(0);
    expect(only?.taxes_cents).toBe(0);
    expect(only?.shortfall_cents).toBe(0);
    // At a real zero return the balance is as it was.
    expect(summary.ending_balance_cents).toBe(10_000_000);
    // And no one to retire.
    const working = federalModel({ people: [person({ death_age_years: 50, retirement_age_months: 65 * 12, annual_salary_cents: 5_000_000 })] });
    expect(earliestRetirement(working)).toEqual([{ person_uuid: 'person-a', age_months: null, date: null }]);
  });
});

describe('a married couple’s pension with no survivor percent', () => {
  // With a cash account to save the pension's surplus in: else SURPLUS_NO_ACCOUNT says so too.
  const saving = (over: Parameters<typeof model>[0]) => model({ accounts: [account()], ...over });
  // Younger than its owner (born 1967), so outlives them at the same planning age.
  const spouse = person({ uuid: 'person-b', name: 'Blair', relationship: 'spouse', birth_date: '1970-03-15' });
  const pension = cashFlow({ uuid: 'pension', name: 'Teachers’ pension', direction: 'income', kind: 'pension', amount_cents: 300_000, frequency: 'monthly', owner_person_uuid: 'person-a' });

  it('is warned of: it stops at its owner’s death', () => {
    const warnings = retirementModelWarnings(saving({ people: [person(), spouse], cash_flows: [pension] }));
    expect(warnings).toEqual([expect.objectContaining({ code: 'PENSION_SURVIVOR_UNSET', cash_flow_uuid: 'pension', person_uuid: 'person-a' })]);
    expect(warnings[0]?.message).toContain('Teachers’ pension stops at Alex’s death');
  });

  it('isn’t, with a survivor percent, without an owner, for a single person or an unmarried couple', () => {
    const partner = { ...spouse, relationship: 'partner' as const };
    expect(retirementModelWarnings(saving({ people: [person(), spouse], cash_flows: [{ ...pension, survivor_percent: 0 }] }))).toEqual([]);
    expect(retirementModelWarnings(saving({ people: [person(), spouse], cash_flows: [{ ...pension, owner_person_uuid: null }] }))).toEqual([]);
    expect(retirementModelWarnings(saving({ people: [person()], cash_flows: [pension] }))).toEqual([]);
    expect(retirementModelWarnings(saving({ people: [person(), partner], cash_flows: [pension] }))).toEqual([]);
    // An owner dead before the plan starts: no year loses it (their death age is warned of instead).
    expect(retirementModelWarnings(saving({ people: [person({ death_age_years: 50 }), spouse], cash_flows: [pension] })).map((w) => w.code)).toEqual(['DEATH_AGE_PASSED']);
    // Part-time work stops at a death by design: no warning.
    expect(retirementModelWarnings(saving({ people: [person(), spouse], cash_flows: [{ ...pension, kind: 'part_time' }] }))).toEqual([]);
  });

  it('isn’t, when the spouse doesn’t outlive the owner: there are no survivor years to lose it in', () => {
    // The spouse dead before the plan starts.
    expect(retirementModelWarnings(saving({ people: [person(), { ...spouse, death_age_years: 50 }], cash_flows: [pension] })).map((w) => w.code)).toEqual(['DEATH_AGE_PASSED']);
    // The spouse dying first.
    expect(retirementModelWarnings(saving({ people: [person({ death_age_years: 95 }), { ...spouse, death_age_years: 70 }], cash_flows: [pension] }))).toEqual([]);
  });
});
