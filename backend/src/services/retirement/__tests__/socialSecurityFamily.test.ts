import { describe, expect, it } from 'vitest';
import {
  claimFactor,
  earningsTestWithholding,
  familyMaximumBendPoints,
  familyMaximumCents,
  projectRetirement,
  retirementModelWarnings,
  socialSecurityPlans,
  type FormerSpouse,
  type PersonSocialSecurityPlan,
  type RetirementModelPerson,
} from '@nuggets/shared';
import { cashFlow, federalModel, model, person } from './retirementFixtures.js';

/**
 * The family's Social Security: a survivor's own claim age for the survivor benefit, the earnings
 * test, the family maximum, children's benefits and a divorced spouse's. Each figure is worked by
 * hand in the comment beside it, from the rules cited in socialSecurityFamily.ts.
 */

const START = '2026-11-17';
const plans = (people: RetirementModelPerson[]): Map<string, PersonSocialSecurityPlan> =>
  new Map(socialSecurityPlans({ ...model({ people }), start_date: START }).map((p) => [p.person_uuid, p]));
/** A month index as 'YYYY-MM'. */
const month = (index: number): string => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
const pays = (plan: PersonSocialSecurityPlan | undefined): string[] => (plan?.payments ?? []).map((p) => `${p.kind} ${month(p.start_index)}..${month(p.end_index)} ${p.monthly_cents}`);

describe('the family maximum', () => {
  it('has the bend points SSA publishes', () => {
    // SSA, "Formula for Family Maximum Benefit" (https://www.ssa.gov/oact/cola/familymax.html): 2022
    // $1,308 / $1,889 / $2,463; 2026 $1,643 / $2,371 / $3,093; and 2027 $1,712 / $2,471 / $3,223
    // (Federal Register 2026-21796, "Maximum Benefits Payable to a Family").
    expect(familyMaximumBendPoints(2022)).toEqual([1308, 1889, 2463]);
    expect(familyMaximumBendPoints(2026)).toEqual([1643, 2371, 3093]);
    expect(familyMaximumBendPoints(2027)).toEqual([1712, 2471, 3223]);
  });

  it('is 150/272/134/175 % of the PIA’s portions, down to a dime', () => {
    // Eligible 2027, PIA $2,000 (no COLA yet): 150% × 1,712 + 272% × (2,000 − 1,712) = 2,568 + 783.36
    // = $3,351.36, rounded down to $3,351.30.
    expect(familyMaximumCents(200_000, 2027)).toBe(335_130);
    // Above the third bend point: 150% × 1,712 + 272% × 759 + 134% × 752 + 175% × 777 = 2,568 +
    // 2,064.48 + 1,007.68 + 1,359.75 = $6,999.91 → $6,999.90 for a PIA of $4,000.
    expect(familyMaximumCents(400_000, 2027)).toBe(699_990);
  });

  it('shares what is left of it among the spouse and the children, in proportion, and ends a child’s at 18 (19 in high school)', () => {
    // Worker born 1960-06-15 (full retirement age 67, eligible 2022), PIA $2,000 in today's dollars,
    // claims at 67 (July 2027), dies at 75 (end of 2035). The family maximum (2022's bend points, the
    // PIA taken back to 2022 by the COLAs since and the maximum raised by them again) is $3,553.50:
    // $1,553.50 a month for the others while the worker is paid.
    const p = plans([
      person({ uuid: 'w', birth_date: '1960-06-15', ss_benefit_at_fra_cents: 200_000, ss_claim_age_months: 804, death_age_years: 75 }),
      person({ uuid: 's', relationship: 'spouse', birth_date: '1962-06-15', ss_benefit_at_fra_cents: 0, ss_claim_age_months: 804 }),
      person({ uuid: 'k1', relationship: 'child', birth_date: '2015-03-10', in_plan: false }),
      person({ uuid: 'k2', relationship: 'child', birth_date: '2018-05-20', in_plan: false, in_high_school: true }),
    ]);
    const worker = p.get('w');
    expect(worker?.family_maximum_cents).toBe(355_350);
    expect(worker?.family_maximum_applied).toBe(true);
    expect(pays(worker)).toEqual([
      'own 2027-07..2036-01 200000',
      // Two children at $1,000 each want $2,000 of $1,553.50: $776.75 each, $776 to the dollar.
      'children 2027-07..2029-07 155200',
      // The spouse claims at 67 (July 2029): three at $1,000 share it, $517.83 each.
      'children 2029-07..2033-03 103400',
      // The elder turns 18 in March 2033: the spouse and the younger, $776.75 each.
      'children 2033-03..2036-01 77600',
      // After the worker's death the survivors share all $3,553.50: the spouse's $2,000 and the
      // child's 75%, $1,500, are $3,500, within it; the younger, in high school, is paid to 19 (May 2037).
      'children 2036-01..2037-05 150000',
    ]);
    expect(pays(p.get('s'))).toEqual(['spousal 2029-07..2033-03 51700', 'spousal 2033-03..2036-01 77600', 'survivor 2036-01..2058-01 200000']);
  });

  it('leaves the spouse with a benefit of their own of half the worker’s or more off the record', () => {
    const p = plans([
      person({ uuid: 'w', birth_date: '1960-06-15', ss_benefit_at_fra_cents: 200_000, ss_claim_age_months: 804 }),
      person({ uuid: 's', relationship: 'spouse', birth_date: '1962-06-15', ss_benefit_at_fra_cents: 120_000, ss_claim_age_months: 804 }),
      person({ uuid: 'k1', relationship: 'child', birth_date: '2015-03-10', in_plan: false }),
    ]);
    // One child at $1,000 within the $1,553.50: paid in full, the spouse not counted.
    expect(pays(p.get('w'))).toContain('children 2027-07..2033-03 100000');
    expect(p.get('w')?.family_maximum_applied).toBe(false);
  });
});

describe('children’s benefits in the projection', () => {
  it('count as household income, and aren’t taxed to the parents', () => {
    const adult = person({ uuid: 'w', birth_date: '1958-06-15', ss_benefit_in_payment_cents: 200_000, ss_claim_age_months: 804 });
    const child = person({ uuid: 'k', relationship: 'child', birth_date: '2016-03-10', in_plan: false });
    // A pension large enough that some of the benefits are taxed.
    const pension = cashFlow({ direction: 'income', kind: 'pension', amount_cents: 400_000, frequency: 'monthly', owner_person_uuid: 'w' });
    const without = projectRetirement(federalModel({ start_date: '2027-01-01', people: [adult], cash_flows: [pension] }));
    const withChild = projectRetirement(federalModel({ start_date: '2027-01-01', people: [adult, child], cash_flows: [pension] }));
    const y = (p: typeof without) => p.years.find((row) => row.year === 2027);
    // 50% of the worker's PIA: $2,000 in payment from a claim at 67, 4 months after their full retirement age
    // of 66y8m (102.67%), is a PIA of $1,948.05; half, $974 to the dollar, a month.
    const row = y(withChild)?.social_security_by_person.find((r) => r.person_uuid === 'w');
    expect(row?.children_cents).toBe(12 * 97_400);
    expect(y(withChild)?.income.social_security_cents).toBe((y(without)?.income.social_security_cents ?? 0) + 12 * 97_400);
    expect(y(withChild)?.tax.taxable_social_security_cents).toBe(y(without)?.tax.taxable_social_security_cents);
  });
});

describe('a survivor’s own claim age for the survivor benefit', () => {
  // The worker (PIA $3,000) dies at 66, end of 2030, before claiming; the survivor, born 1966-06-15
  // (survivor full retirement age 67), PIA $2,500, claims their own at 70: $3,100.
  const worker = person({ uuid: 'w', birth_date: '1964-06-15', ss_benefit_at_fra_cents: 300_000, death_age_years: 66 });
  const survivor = (over: Parameters<typeof person>[0]) => person({ uuid: 's', relationship: 'spouse', birth_date: '1966-06-15', ss_benefit_at_fra_cents: 250_000, ss_claim_age_months: 840, ...over });

  it('takes it early and switches to their own at 70', () => {
    const p = plans([worker, survivor({ ss_survivor_claim_age_months: 720 })]);
    // From January 2031, at 64y6m: 30 of the 84 months from 60 to 67 early, 1 − 0.285 × 30/84 =
    // 89.82%, of $3,000: $2,694.64, $2,694 to the dollar. From 70 (July 2036) their own, larger.
    expect(pays(p.get('s'))).toEqual(['survivor 2031-01..2036-07 269400', 'own 2036-07..2062-01 310000']);
    expect(p.get('s')?.survivor).toMatchObject({ start_age_months: 774, monthly_cents: 269_400, top_up_cents: 0 });
  });

  it('without one, takes it at their own claim, as before: none, their own being larger', () => {
    expect(pays(plans([worker, survivor({})]).get('s'))).toEqual(['own 2036-07..2062-01 310000']);
  });

  it('takes their own first, reduced, and the survivor benefit whole at their survivor full retirement age', () => {
    const p = plans([worker, survivor({ ss_claim_age_months: 744, ss_survivor_claim_age_months: 804 })]);
    // Own at 62: 70% of $2,500, $1,750; from 67 (July 2033) the survivor's $3,000, $1,250 on top.
    expect(pays(p.get('s'))).toEqual(['own 2028-07..2062-01 175000', 'survivor 2033-07..2062-01 125000']);
  });
});

describe('the earnings test', () => {
  it('withholds $1 in $2 over the exempt amount before the year of full retirement age, and raises the benefit at it', () => {
    // Born 1965-03-15 (full retirement age 67: April 2032), PIA $2,000, claims at 62 (April 2027):
    // $1,400. Works to 64 (March 2029) at $60,000.
    const p = plans([person({ uuid: 'a', birth_date: '1965-03-15', ss_benefit_at_fra_cents: 200_000, ss_claim_age_months: 744, annual_salary_cents: 6_000_000, retirement_age_months: 768 })]);
    const test = p.get('a')?.earnings_test;
    // 2027: ($60,000 − $25,560) ÷ 2 = $17,220 due, more than the 9 months paid, $12,600: all withheld.
    // 2028: $17,220 due of $16,800: all 12 months. 2029: two months' pay, $10,000, under the amount,
    // and its months off are paid (the grace year).
    expect(test?.withheld).toMatchObject([
      { year: 2027, earnings_cents: 6_000_000, cents: 1_260_000, months: 9 },
      { year: 2028, earnings_cents: 6_000_000, cents: 1_680_000, months: 12 },
    ]);
    // At 67 the 21 months withheld count as claimed later: 39 months early, 1 − 36 × 5/9 % − 3 ×
    // 5/12 % = 78.75%: $1,575.
    expect(test?.months).toBe(21);
    expect(test?.own_monthly_from_fra_cents).toBe(157_500);
    expect(pays(p.get('a'))).toEqual(['own 2027-04..2032-04 140000', 'own 2032-04..2061-01 157500']);
    // The projection pays nothing in 2027 and 2028.
    const years = projectRetirement(model({ start_date: START, people: [person({ uuid: 'a', birth_date: '1965-03-15', ss_benefit_at_fra_cents: 200_000, ss_claim_age_months: 744, annual_salary_cents: 6_000_000, retirement_age_months: 768 })] })).years;
    const row = (year: number) => years.find((y) => y.year === year)?.social_security_by_person[0];
    expect(row(2027)).toMatchObject({ own_cents: 1_260_000, withheld_cents: 1_260_000, total_cents: 0 });
    expect(row(2029)?.withheld_cents).toBe(0);
    // 2032: three months at $1,400 and nine at $1,575.
    expect(row(2032)?.total_cents).toBe(3 * 140_000 + 9 * 157_500);
  });

  it('in the year of full retirement age, withholds $1 in $3 over the higher amount, counting the months before it', () => {
    // Born 1965-11-15 (full retirement age: December 2032), PIA $2,000, claims at 66 (December 2031):
    // $1,866. Works to 67 (November 2032) at $120,000.
    const p = plans([person({ uuid: 'a', birth_date: '1965-11-15', ss_benefit_at_fra_cents: 200_000, ss_claim_age_months: 792, annual_salary_cents: 12_000_000, retirement_age_months: 804 })]);
    const test = p.get('a')?.earnings_test;
    expect(test?.withheld).toMatchObject([
      // 2031: $47,220 due, one month paid: $1,866.
      { year: 2031, earnings_cents: 12_000_000, cents: 186_600, months: 1 },
      // 2032: ten months' pay before December, $100,000: ($100,000 − $67,920) ÷ 3 = $10,693.33, five whole months.
      { year: 2032, earnings_cents: 10_000_000, cents: 1_069_333, months: 5 },
    ]);
    // Six months: 6 months early, 96.67%: $1,933.
    expect(test?.own_monthly_from_fra_cents).toBe(193_300);
  });

  it('in a part first year, reads the calendar year’s earnings and withholds the plan’s months’ share', () => {
    // The plan starts in November 2027; they claimed at 62 in April 2027 ($1,400) and earn $60,000 all
    // year. The year's $17,220 due, two months of twelve in the plan: $2,870, more than November and
    // December pay ($2,800): both withheld. Counting only the plan's two months' pay ($10,000) would
    // withhold nothing.
    const p = new Map(
      socialSecurityPlans({
        ...model({ people: [person({ uuid: 'a', birth_date: '1965-03-15', ss_benefit_at_fra_cents: 200_000, ss_claim_age_months: 744, annual_salary_cents: 6_000_000, retirement_age_months: 768 })] }),
        start_date: '2027-11-01',
      }).map((x) => [x.person_uuid, x]),
    );
    expect(p.get('a')?.earnings_test?.withheld[0]).toMatchObject({ year: 2027, earnings_cents: 6_000_000, cents: 280_000, months: 2 });
  });

  it('withholds a survivor benefit taken before their own claim while they still work', () => {
    // A widow(er) born 1970-06-15 earns $100,000 to 67; the spouse (PIA $3,000) dies at 65 (end of
    // 2030). The survivor benefit from January 2031 ($2,206), their own at 70. ($100,000 − $25,560) ÷ 2
    // = $37,220 due each year: all twelve months withheld while they work.
    const p = new Map(
      socialSecurityPlans({
        ...model({
          people: [
            person({ uuid: 'a', birth_date: '1970-06-15', annual_salary_cents: 10_000_000, retirement_age_months: 804, ss_benefit_at_fra_cents: 150_000, ss_claim_age_months: 840, ss_survivor_claim_age_months: 720 }),
            person({ uuid: 'b', relationship: 'spouse', birth_date: '1965-06-15', ss_benefit_at_fra_cents: 300_000, ss_claim_age_months: 804, death_age_years: 65 }),
          ],
        }),
        start_date: '2030-07-01',
      }).map((x) => [x.person_uuid, x]),
    );
    const withheld = p.get('a')?.earnings_test?.withheld ?? [];
    expect(withheld[0]).toMatchObject({ year: 2031, earnings_cents: 10_000_000, cents: 12 * 220_600, months: 12, own_months: 0, spousal_months: 0 });
    // Their own benefit was never withheld: nothing to recompute.
    expect(p.get('a')?.earnings_test?.own_monthly_from_fra_cents).toBe(186_000);
    // The survivor benefit is: 72 months withheld (2031–2036), so from their survivor full retirement
    // age (67, July 2037) it is paid as if taken at 60y6m + 72 months = 66y6m: 1 − 0.285 × 6/84 =
    // 97.96% of $3,000, $2,938.
    expect(withheld.reduce((sum, w) => sum + w.survivor_months, 0)).toBe(72);
    expect(pays(p.get('a'))).toEqual(['survivor 2031-01..2037-07 220600', 'survivor 2037-07..2040-07 293800', 'own 2040-07..2066-01 186000', 'survivor 2040-07..2066-01 107800']);
  });

  it('counts a survivor benefit’s months withheld only before the survivor’s full retirement age', () => {
    // Born 1961-12-15: survivor full retirement age 66y10m (802), retirement full retirement age 67
    // (804). Survivor benefit from 65y11m (791), on $3,000; a salary rising 500% a year withholds it
    // to 67. Only the 10 months before 66y10m are a reduction to recompute: from then it is paid as
    // if taken at 801 months: 1 − 0.285 × 1/82 = 99.65%, $2,989, not $3,000.
    const p = plans([
      person({ uuid: 'a', birth_date: '1961-12-15', annual_salary_cents: 400_000, salary_growth_percent: 500, retirement_age_months: 804, ss_benefit_at_fra_cents: 100_000, ss_claim_age_months: 840, ss_survivor_claim_age_months: 791 }),
      person({ uuid: 'b', relationship: 'spouse', birth_date: '1960-01-15', ss_benefit_at_fra_cents: 300_000, ss_claim_age_months: 804, death_age_years: 66 }),
    ]);
    const test = p.get('a')?.earnings_test;
    expect(test?.withheld.reduce((sum, w) => sum + w.survivor_months, 0)).toBe(10);
    expect(test?.survivor_monthly_from_fra_cents).toBe(298_900);
    // The survivor top-up the answer says is after the recomputation.
    expect(p.get('a')?.survivor?.top_up_cents).toBe(298_900 - 124_000);
    expect(test?.recomputed_rise_cents).toBe(298_900 - (test?.survivor_monthly_cents ?? 0));
  });

  it('says a survivor’s withholding is paid back, and nothing is for someone who dies before full retirement age', () => {
    const survivor = federalModel({
      start_date: '2030-07-01',
      people: [
        person({ uuid: 'a', name: 'Avery', birth_date: '1970-06-15', annual_salary_cents: 10_000_000, retirement_age_months: 804, ss_benefit_at_fra_cents: 150_000, ss_claim_age_months: 840, ss_survivor_claim_age_months: 720 }),
        person({ uuid: 'b', name: 'Blake', relationship: 'spouse', birth_date: '1965-06-15', ss_benefit_at_fra_cents: 300_000, ss_claim_age_months: 804, death_age_years: 65 }),
      ],
    });
    const warning = retirementModelWarnings(survivor).find((w) => w.code === 'SS_EARNINGS_TEST');
    // The survivor benefit's recomputation: $2,206 to $2,938, $732 a month more.
    expect(warning?.message).toMatch(/the benefits are recomputed for the months withheld, \$732 a month more/);
    // In payment with no claim age, working, dying at 64: nothing is paid back, and SSA's raise isn't promised.
    const dies = federalModel({
      start_date: '2026-11-17',
      people: [person({ uuid: 'c', name: 'Casey', birth_date: '1965-03-15', ss_benefit_in_payment_cents: 150_000, annual_salary_cents: 5_000_000, retirement_age_months: 792, death_age_years: 64 })],
    });
    const message = retirementModelWarnings(dies).find((w) => w.code === 'SS_EARNINGS_TEST')?.message ?? '';
    expect(message).toMatch(/they die before full retirement age, so none of it is paid back/);
    expect(message).not.toMatch(/SSA raises the benefit/);
  });

  it('recomputes a spousal benefit only for the months it was withheld in', () => {
    // She claims her own ($800 PIA) at 62 and 1 month and works to 65 at $60,000: her own benefit is
    // withheld in 2028–2030, before the spousal benefit starts (his claim, February 2031). Her own
    // rises at full retirement age; the spousal benefit stays as it started ($563).
    const people = (salary: number) => [
      person({ uuid: 'a', birth_date: '1966-05-10', annual_salary_cents: salary, retirement_age_months: 780, ss_benefit_at_fra_cents: 80_000, ss_claim_age_months: 745 }),
      person({ uuid: 'h', relationship: 'spouse', birth_date: '1964-01-15', ss_benefit_at_fra_cents: 300_000, ss_claim_age_months: 804 }),
    ];
    const spousal = (salary: number) => (plans(people(salary)).get('a')?.payments ?? []).filter((x) => x.kind === 'spousal').map((x) => x.monthly_cents);
    expect(spousal(0)).toEqual([56_300]);
    expect(spousal(6_000_000)).toEqual([56_300]);
    const test = plans(people(6_000_000)).get('a')?.earnings_test;
    expect(test?.withheld.map((w) => [w.own_months, w.spousal_months])).toEqual([[6, 0], [12, 0], [12, 0]]);
  });

  it('recomputes a benefit in payment for the months withheld, by its claim age', () => {
    // $1,500 in payment from a claim at 62 and 1 month (born 1965-03-15: full retirement age 67);
    // work at $50,000 to 66 withholds whole months; from 67 the benefit rises by the factors.
    const p = plans([person({ uuid: 'a', birth_date: '1965-03-15', ss_benefit_in_payment_cents: 150_000, ss_claim_age_months: 745, annual_salary_cents: 5_000_000, retirement_age_months: 792 })]);
    const test = p.get('a')?.earnings_test;
    expect(test?.months).toBeGreaterThan(0);
    const later = Math.min(804, 745 + (test?.withheld.reduce((sum, w) => sum + w.own_months, 0) ?? 0));
    expect(test?.own_monthly_from_fra_cents).toBe(Math.floor((150_000 * claimFactor('1965-03-15', later)) / claimFactor('1965-03-15', 745) / 100) * 100);
    expect(test?.own_monthly_from_fra_cents).toBeGreaterThan(150_000);
  });

  it('has the 2026 and 2027 exempt amounts', () => {
    // SSA: $24,480 / $65,160 for 2026 and $25,560 / $67,920 for 2027 (Federal Register 2026-21796).
    expect(earningsTestWithholding(2_448_000 + 200, 2026, false)).toBe(100);
    expect(earningsTestWithholding(6_516_000 + 300, 2026, true)).toBe(100);
    expect(earningsTestWithholding(2_556_000 + 200, 2027, false)).toBe(100);
    expect(earningsTestWithholding(6_792_000 + 300, 2027, true)).toBe(100);
    expect(earningsTestWithholding(2_556_000, 2030, false)).toBe(0);
  });
});

describe('over random families', () => {
  it('pays whole cents, never withholds more than it pays, and adds up to the year’s Social Security', () => {
    let seed = 11;
    const next = () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);
    const day = (from: number, span: number) => `${from + Math.floor(next() * span)}-${String(1 + Math.floor(next() * 12)).padStart(2, '0')}-${String(1 + Math.floor(next() * 28)).padStart(2, '0')}`;
    let withChildren = 0;
    let withheldYears = 0;
    for (let i = 0; i < 120; i += 1) {
      const people = [
        person({
          uuid: 'a',
          birth_date: day(1958, 14),
          ss_benefit_at_fra_cents: Math.floor(next() * 400_000),
          ss_claim_age_months: 744 + Math.floor(next() * 97),
          annual_salary_cents: next() < 0.5 ? Math.floor(next() * 15_000_000) : 0,
          retirement_age_months: 744 + Math.floor(next() * 60),
          death_age_years: next() < 0.3 ? 64 + Math.floor(next() * 20) : null,
          former_spouse: next() < 0.2 ? { benefit_at_fra_cents: Math.floor(next() * 300_000), birth_date: day(1955, 15), marriage_years: 5 + Math.floor(next() * 20), divorce_date: null, death_date: next() < 0.5 ? null : '2020-06-01' } : null,
        }),
        ...(next() < 0.7
          ? [person({ uuid: 'b', relationship: next() < 0.8 ? 'spouse' : 'partner', birth_date: day(1958, 14), ss_benefit_at_fra_cents: Math.floor(next() * 300_000), ss_claim_age_months: 744 + Math.floor(next() * 97), ss_survivor_claim_age_months: next() < 0.5 ? null : 720 + Math.floor(next() * 121) })]
          : []),
        ...Array.from({ length: Math.floor(next() * 3) }, (_, k) => person({ uuid: `k${k}`, relationship: 'child', birth_date: day(2010, 16), in_plan: false, in_high_school: next() < 0.5 })),
      ];
      const projection = projectRetirement(model({ start_date: START, people, settings: { tax_mode: next() < 0.5 ? 'federal' : 'flat', ss_cut: { enabled: next() < 0.5 } } }));
      for (const year of projection.years) {
        let sum = 0;
        for (const row of year.social_security_by_person) {
          for (const cents of [row.own_cents, row.spousal_cents, row.survivor_cents, row.children_cents, row.withheld_cents, row.total_cents]) {
            expect(Number.isSafeInteger(cents) && cents >= 0).toBe(true);
          }
          expect(row.withheld_cents).toBeLessThanOrEqual(row.own_cents + row.spousal_cents + row.survivor_cents + row.children_cents);
          expect(row.total_cents).toBe(row.own_cents + row.spousal_cents + row.survivor_cents + row.children_cents - row.withheld_cents);
          if (row.children_cents > 0) withChildren += 1;
          if (row.withheld_cents > 0) withheldYears += 1;
          sum += row.total_cents;
        }
        expect(year.income.social_security_cents).toBe(sum);
      }
    }
    // The cases reached the new benefits.
    expect(withChildren).toBeGreaterThan(10);
    expect(withheldYears).toBeGreaterThan(10);
  });
});

describe('a divorced spouse', () => {
  const former = (over: Partial<FormerSpouse>): FormerSpouse => ({ benefit_at_fra_cents: 240_000, birth_date: '1962-01-15', marriage_years: 12, divorce_date: '2010-04-01', death_date: null, ...over });
  const self = (over: Partial<FormerSpouse>) => person({ uuid: 'a', birth_date: '1964-06-15', ss_benefit_at_fra_cents: 80_000, former_spouse: former(over) });

  it('is paid half the former spouse’s benefit less their own, from their claim', () => {
    // At 67: ½ × $2,400 − $800 = $400 on top of their own.
    expect(pays(plans([self({})]).get('a'))).toEqual(['own 2031-07..2060-01 80000', 'spousal 2031-07..2060-01 40000']);
  });

  it('after the former spouse’s death, a survivor’s benefit', () => {
    // The former spouse died at 58 before claiming: their $2,400 whole at the survivor's full
    // retirement age, $1,600 on top of their own $800.
    const p = plans([self({ death_date: '2020-05-10' })]);
    expect(pays(p.get('a'))).toEqual(['own 2031-07..2060-01 80000', 'survivor 2031-07..2060-01 160000']);
    expect(p.get('a')?.divorced).toMatchObject({ kind: 'survivor', monthly_cents: 240_000 });
  });

  it('needs a marriage of 10 years, and no spouse in the plan', () => {
    expect(plans([self({ marriage_years: 9 })]).get('a')).toMatchObject({ divorced: null, divorced_ineligible: 'marriage_too_short' });
    const married = plans([self({}), person({ uuid: 'b', relationship: 'spouse', birth_date: '1965-01-10', ss_benefit_at_fra_cents: 100_000 })]);
    expect(married.get('a')).toMatchObject({ divorced: null, divorced_ineligible: 'married_in_plan' });
  });

  it('waits two years after the divorce while the former spouse lives', () => {
    const p = plans([self({ divorce_date: '2030-12-20' })]);
    // Their claim is July 2031; the divorce is two years old in December 2032.
    expect(p.get('a')?.divorced?.start_index).toBe(2032 * 12 + 11);
  });
});
