import { describe, expect, it } from 'vitest';
import { earliestRetirement, maxSustainableSpending, projectRetirement, splitCents, type ProjectionYear } from '@nuggets/shared';
import { account, cashFlow, model, person, spendingItem } from './retirementFixtures.js';

const yearOf = (years: readonly ProjectionYear[], year: number): ProjectionYear => {
  const row = years.find((y) => y.year === year);
  if (!row) throw new Error(`no ${year} in the projection`);
  return row;
};

describe('projectRetirement: growth', () => {
  it('grows a single account in closed form, at its real return', () => {
    // Born 1967, planning age 95: 2027 to 2062, 36 whole years.
    const projection = projectRetirement(model({ accounts: [account({ balance_cents: 100_000_000, tax_treatment: 'taxable', expected_return_percent: 7.4 })] }));
    expect(projection.years).toHaveLength(36);
    const real = 1.074 / 1.024 - 1;
    const expected = 100_000_000 * (1 + real) ** 36;
    // Rounded once a year: at most half a cent a year apart.
    expect(Math.abs(projection.summary.ending_balance_cents - expected)).toBeLessThanOrEqual(40);
    expect(projection.summary).toMatchObject({ depletion_year: null, total_shortfall_cents: 0, success: true });
  });

  it('takes the return from the allocation and the return set, less the fee', () => {
    const projection = projectRetirement(
      model({ accounts: [account({ balance_cents: 100_000_000, expected_return_percent: null, allocation: { stock: 0.6, bond: 0.4, cash: 0 }, fee_percent: 0.1 })] }),
    );
    // vanguard_2026_09: 0.6 × 5.8 + 0.4 × 4.3 = 5.2 nominal, 5.1 after the fee.
    const real = 1.051 / 1.024 - 1;
    expect(yearOf(projection.years, 2027).total_balance_cents).toBe(Math.round(100_000_000 * (1 + real)));
  });

  it('prorates the first year by the months left of it', () => {
    const projection = projectRetirement(
      model({
        start_date: '2026-11-16',
        accounts: [account({ balance_cents: 100_000_000, expected_return_percent: 7.4 })],
        spending: [spendingItem({ monthly_cents: 0 })],
        cash_flows: [cashFlow({ amount_cents: 1_200_000 })],
      }),
    );
    const first = yearOf(projection.years, 2026);
    expect(first.months).toBe(2);
    // An annual flow: 2 months of it.
    expect(first.spending.total_cents).toBe(200_000);
    const real = 1.074 / 1.024 - 1;
    expect(first.total_balance_cents).toBe(Math.round(99_800_000 * (1 + real) ** (2 / 12)));
    expect(yearOf(projection.years, 2027).months).toBe(12);
  });
});

describe('projectRetirement: spending and depletion', () => {
  it('runs out in the year the money does, with the shortfall unmet', () => {
    // $100,000 at a real 0, spending $12,000 a year: 2027–2034 take $96,000, 2035 finds $4,000 of $12,000.
    const projection = projectRetirement(model({ accounts: [account({ balance_cents: 10_000_000 })], spending: [spendingItem()] }));
    expect(yearOf(projection.years, 2034).total_balance_cents).toBe(400_000);
    expect(yearOf(projection.years, 2035).shortfall_cents).toBe(800_000);
    expect(yearOf(projection.years, 2036).shortfall_cents).toBe(1_200_000);
    expect(projection.summary.depletion_year).toBe(2035);
    expect(projection.summary.success).toBe(false);
    expect(projection.summary.ending_balance_cents).toBe(0);
  });

  it('grosses a withdrawal up by its treatment rate so its net covers the need', () => {
    const projection = projectRetirement(
      model({ accounts: [account({ balance_cents: 10_000_000, tax_treatment: 'traditional' })], cash_flows: [cashFlow({ amount_cents: 850_000 })] }),
    );
    const first = yearOf(projection.years, 2027);
    expect(first.withdrawals.traditional).toBe(1_000_000);
    expect(first.taxes_cents).toBe(150_000);
    expect(first.total_balance_cents).toBe(9_000_000);
  });

  it('withdraws conventionally: cash, then taxable, then traditional, Roth last', () => {
    const projection = projectRetirement(
      model({
        accounts: [
          account({ uuid: 'roth', tax_treatment: 'roth', balance_cents: 1_000_000 }),
          account({ uuid: 'trad', tax_treatment: 'traditional', balance_cents: 1_000_000 }),
          account({ uuid: 'cash', tax_treatment: 'cash', balance_cents: 500_000 }),
        ],
        settings: { effective_tax_percent: { traditional: 0 } },
        cash_flows: [cashFlow({ amount_cents: 1_200_000 })],
      }),
    );
    expect(yearOf(projection.years, 2027).withdrawals).toMatchObject({ cash: 500_000, traditional: 700_000, roth: 0 });
  });

  it('withdraws proportionally to the balances when asked', () => {
    const projection = projectRetirement(
      model({
        accounts: [account({ uuid: 'one', balance_cents: 3_000_000 }), account({ uuid: 'two', tax_treatment: 'roth', balance_cents: 1_000_000 })],
        settings: { withdrawal_order: 'proportional' },
        cash_flows: [cashFlow({ amount_cents: 400_000 })],
      }),
    );
    expect(yearOf(projection.years, 2027).withdrawals).toMatchObject({ cash: 300_000, roth: 100_000 });
  });

  it('saves a surplus into the first taxable account', () => {
    const projection = projectRetirement(
      model({
        people: [person({ retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000 })],
        accounts: [account({ uuid: 'cash' }), account({ uuid: 'brokerage', tax_treatment: 'taxable' })],
        spending: [spendingItem({ monthly_cents: 300_000 })],
      }),
    );
    const first = yearOf(projection.years, 2027);
    // $100,000 less 22 % tax, less $36,000 spending.
    expect(first.surplus_cents).toBe(10_000_000 - 2_200_000 - 3_600_000);
    expect(first.balances.taxable).toBe(4_200_000);
    expect(first.balances.cash).toBe(0);
  });
});

describe('projectRetirement: income and contributions', () => {
  // Born July 1967, retiring at 60: works January to June 2027.
  const worker = person({ birth_date: '1967-07-10', retirement_age_months: 60 * 12, annual_salary_cents: 12_000_000 });

  it('pays salary and contributions only to the month before retirement', () => {
    const projection = projectRetirement(
      model({
        people: [worker],
        accounts: [account({ tax_treatment: 'traditional', annual_contribution_cents: 1_200_000, annual_employer_contribution_cents: 600_000 })],
      }),
    );
    const first = yearOf(projection.years, 2027);
    expect(first.income.salary_cents).toBe(6_000_000);
    expect(first.contributions_cents).toBe(900_000);
    // Salary taxed less the pre-tax $6,000.
    expect(first.taxes_cents).toBe(Math.round((6_000_000 - 600_000) * 0.22));
    const second = yearOf(projection.years, 2028);
    expect(second.income.salary_cents).toBe(0);
    expect(second.contributions_cents).toBe(0);
  });

  it('pays Social Security from the claim month, factored and cut', () => {
    const base = { birth_date: '1962-05-10', ss_benefit_at_fra_cents: 200_050 };
    const early = projectRetirement(model({ people: [person({ ...base, ss_claim_age_months: 62 * 12 })], settings: { ss_cut: { enabled: true, from_year: 2033, percent: 22 } } }));
    expect(yearOf(early.years, 2027).income.social_security_cents).toBe(140_000 * 12);
    expect(yearOf(early.years, 2027).taxes_cents).toBe(Math.round(140_000 * 12 * 0.1));
    expect(yearOf(early.years, 2033).income.social_security_cents).toBe(Math.round(140_000 * 12 * 0.78));
    // At 70, attained May 9 2032: from June, seven months.
    const late = projectRetirement(model({ people: [person({ ...base, ss_claim_age_months: 70 * 12 })] }));
    expect(yearOf(late.years, 2031).income.social_security_cents).toBe(0);
    expect(yearOf(late.years, 2032).income.social_security_cents).toBe(248_000 * 7);
    // Unset claims at full retirement age (67: from June 2029).
    const atFra = projectRetirement(model({ people: [person(base)] }));
    expect(yearOf(atFra.years, 2029).income.social_security_cents).toBe(200_000 * 7);
  });

  it('shrinks a pension with no COLA in real terms', () => {
    const projection = projectRetirement(
      model({ cash_flows: [cashFlow({ direction: 'income', kind: 'pension', frequency: 'monthly', amount_cents: 100_000, cola_percent: 0 })] }),
    );
    expect(yearOf(projection.years, 2027).income.pension_annuity_cents).toBe(1_200_000);
    expect(yearOf(projection.years, 2028).income.pension_annuity_cents).toBe(Math.round(1_200_000 / 1.024));
    expect(yearOf(projection.years, 2027).taxes_cents).toBe(180_000);
  });
});

describe('projectRetirement: fates, curves and flows', () => {
  const retiree = person({ birth_date: '1967-07-10', retirement_age_months: 60 * 12, annual_salary_cents: 6_000_000 });
  const child = person({ uuid: 'child', name: 'Sam', birth_date: '2010-09-01', relationship: 'child', in_plan: false });

  it('ends an item when a child reaches an age', () => {
    const projection = projectRetirement(
      model({
        people: [retiree, child],
        spending: [spendingItem({ monthly_cents: 50_000, fate: 'ends', milestone: { kind: 'person_age', person_uuid: 'child', age_years: 18 } })],
      }),
    );
    expect(yearOf(projection.years, 2027).spending.total_cents).toBe(600_000);
    expect(yearOf(projection.years, 2028).spending.total_cents).toBe(400_000); // January to August
    expect(yearOf(projection.years, 2029).spending.total_cents).toBe(0);
    expect(projection.years[0]?.ages).toEqual([{ person_uuid: 'person-a', age_years: 60 }]);
  });

  it('starts an item at retirement and changes another by −30 %', () => {
    const projection = projectRetirement(
      model({
        people: [retiree],
        spending: [
          spendingItem({ budget_item_uuid: 'travel', fate: 'starts', milestone: { kind: 'retirement', person_uuid: null }, essential: false }),
          spendingItem({ budget_item_uuid: 'clothes', fate: 'changes', change_percent: -30, milestone: { kind: 'retirement', person_uuid: 'person-a' } }),
        ],
      }),
    );
    const first = yearOf(projection.years, 2027);
    expect(first.spending.optional_cents).toBe(600_000);
    expect(first.spending.essential_cents).toBe(600_000 + 420_000);
    expect(yearOf(projection.years, 2028).spending).toMatchObject({ optional_cents: 1_200_000, essential_cents: 840_000 });
  });

  it('grows healthcare by its extra inflation', () => {
    const projection = projectRetirement(model({ spending: [spendingItem({ inflation_class: 'healthcare' })] }));
    expect(yearOf(projection.years, 2028).spending.total_cents).toBe(Math.round(1_200_000 * (1.039 / 1.024)));
  });

  it('applies the phases curve after retirement, by the first person’s age', () => {
    const projection = projectRetirement(model({ people: [person({ birth_date: '1960-02-01' })], settings: { spending_curve: 'phases' }, spending: [spendingItem({ follows_curve: true })] }));
    expect(yearOf(projection.years, 2034).spending.total_cents).toBe(1_200_000);
    expect(yearOf(projection.years, 2035).spending.total_cents).toBe(1_080_000); // 75: −10 %
    expect(yearOf(projection.years, 2045).spending.total_cents).toBe(960_000); // 85: −20 %
  });

  it('applies the smile curve from the retirement year', () => {
    const projection = projectRetirement(model({ settings: { spending_curve: 'smile' }, spending: [spendingItem({ follows_curve: true }), spendingItem({ budget_item_uuid: 'flat' })] }));
    expect(yearOf(projection.years, 2027).spending.total_cents).toBe(2_400_000);
    expect(yearOf(projection.years, 2028).spending.total_cents).toBe(1_200_000 + Math.round(1_200_000 * 0.99));
    expect(yearOf(projection.years, 2047).spending.total_cents).toBe(1_200_000 + Math.round(1_200_000 * 0.99 ** 10 * 0.98 ** 10));
  });

  it('repeats a lump every N years from its start', () => {
    const projection = projectRetirement(
      model({ cash_flows: [cashFlow({ frequency: 'once', every_n_years: 8, amount_cents: 3_000_000, start: { kind: 'date', date: '2028-06-01' } })] }),
    );
    const lumps = projection.years.filter((y) => y.spending.total_cents > 0).map((y) => y.year);
    expect(lumps).toEqual([2028, 2036, 2044, 2052, 2060]);
  });

  it('pays a once flow in its start year, and never one already past', () => {
    const projection = projectRetirement(
      model({
        cash_flows: [
          cashFlow({ uuid: 'sale', direction: 'income', kind: 'windfall', taxable: false, frequency: 'once', end: null, amount_cents: 5_000_000, start: { kind: 'date', date: '2030-03-01' } }),
          cashFlow({ uuid: 'past', frequency: 'once', end: null, amount_cents: 999_999, start: { kind: 'date', date: '2020-03-01' } }),
        ],
      }),
    );
    expect(yearOf(projection.years, 2030).income.other_cents).toBe(5_000_000);
    expect(projection.years.reduce((sum, y) => sum + y.income.other_cents, 0)).toBe(5_000_000);
    expect(projection.years.every((y) => y.spending.total_cents === 0)).toBe(true);
  });
});

describe('projectRetirement: a mixed account (several sources in one balance)', () => {
  const mixed = (over = {}) =>
    account({ tax_treatment: 'mixed', balance_cents: 10_000_001, tax_split: { traditional: 0.55, roth: 0.35, taxable: 0.1 }, ...over });

  it('splits the balance into a bucket per part that sum to it exactly', () => {
    const projection = projectRetirement(model({ accounts: [mixed()] }));
    const first = yearOf(projection.years, 2027);
    expect(first.balances.traditional).toBe(5_500_001);
    expect(first.balances.roth).toBe(3_500_000);
    expect(first.balances.taxable).toBe(1_000_000);
    expect(first.total_balance_cents).toBe(10_000_001);
  });

  it('withdraws and taxes each part under its own treatment, in withdrawal order', () => {
    // Need $70,000: the taxable $10,000 nets $9,500 at 5 %, the traditional $55,000.01 at 15 %, the Roth the rest.
    const projection = projectRetirement(model({ accounts: [mixed()], cash_flows: [cashFlow({ amount_cents: 7_000_000 })] }));
    const first = yearOf(projection.years, 2027);
    const traditionalTax = Math.round(5_500_001 * 0.15);
    const taxableTax = Math.round(1_000_000 * 0.05);
    expect(first.withdrawals.taxable).toBe(1_000_000);
    expect(first.withdrawals.traditional).toBe(5_500_001);
    expect(first.withdrawals.roth).toBe(7_000_000 - (1_000_000 - taxableTax) - (5_500_001 - traditionalTax));
    expect(first.balances.taxable).toBe(0);
    expect(first.balances.traditional).toBe(0);
    expect(first.taxes_cents).toBe(traditionalTax + taxableTax);
  });

  it("splits the member's contribution by its own split, and puts a Roth match in the Roth part", () => {
    const projection = projectRetirement(
      model({
        people: [person({ retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000 })],
        accounts: [
          mixed({
            balance_cents: 0,
            tax_split: { traditional: 0.5, roth: 0.5 },
            contribution_split: { traditional: 0.25, roth: 0.75 },
            employer_contribution_treatment: 'roth',
            annual_contribution_cents: 2_000_000,
            annual_employer_contribution_cents: 500_000,
          }),
        ],
      }),
    );
    const first = yearOf(projection.years, 2027);
    expect(first.balances.traditional).toBe(500_000);
    expect(first.balances.roth).toBe(1_500_000 + 500_000);
    expect(first.contributions_cents).toBe(2_500_000);
    // Only the traditional $5,000 is pre-tax; the Roth match is income to the employee.
    expect(first.taxes_cents).toBe(Math.round((10_000_000 - 500_000 + 500_000) * 0.22));
  });

  it("splits the member's contribution by the account's split without its own, and keeps a pre-tax match traditional", () => {
    const projection = projectRetirement(
      model({
        people: [person({ retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000 })],
        accounts: [mixed({ balance_cents: 0, tax_split: { traditional: 0.6, roth: 0.4 }, annual_contribution_cents: 1_000_000, annual_employer_contribution_cents: 300_000 })],
      }),
    );
    const first = yearOf(projection.years, 2027);
    expect(first.balances.traditional).toBe(600_000 + 300_000);
    expect(first.balances.roth).toBe(400_000);
  });

  it('puts the rounding remainder on the largest part', () => {
    expect(splitCents(100, [['traditional', 1 / 3], ['roth', 1 / 3], ['taxable', 1 / 3]])).toEqual([34, 33, 33]);
    expect(splitCents(101, [['traditional', 0.5], ['roth', 0.5]]).reduce((a, b) => a + b, 0)).toBe(101);
    expect(splitCents(5, [['roth', 0.1], ['traditional', 0.9]])).toEqual([1, 4]);
  });
});

describe('earliestRetirement', () => {
  const household = (balance: number) =>
    model({
      people: [person({ birth_date: '1970-01-15', retirement_age_months: 67 * 12, annual_salary_cents: 10_000_000, ss_benefit_at_fra_cents: 250_000 })],
      accounts: [account({ tax_treatment: 'taxable', balance_cents: balance, expected_return_percent: 6 })],
      spending: [spendingItem({ monthly_cents: 500_000 })],
    });

  it('finds the first month that succeeds', () => {
    const plan = household(50_000_000);
    const [answer] = earliestRetirement(plan);
    expect(answer?.age_months).not.toBeNull();
    const age = answer?.age_months ?? 0;
    expect(age).toBeGreaterThan(57 * 12);
    expect(age).toBeLessThanOrEqual(75 * 12);
    const run = (months: number) => projectRetirement(plan, { retirement_override: { person_uuid: 'person-a', age_months: months } }).summary.success;
    expect(run(age)).toBe(true);
    expect(run(age - 1)).toBe(false);
    expect(answer?.date).toBe(`${1970 + Math.floor(age / 12)}-${String((age % 12) + 1).padStart(2, '0')}-15`);
  });

  it('answers today’s age when the plan already succeeds', () => {
    const [answer] = earliestRetirement(household(1_000_000_000));
    expect(answer?.age_months).toBe(57 * 12); // January 1970 to January 2027
  });

  it('answers null when not even 75 succeeds', () => {
    const plan = model({
      people: [person({ birth_date: '1970-01-15', retirement_age_months: 67 * 12, annual_salary_cents: 1_000_000 })],
      spending: [spendingItem({ monthly_cents: 1_000_000 })],
    });
    expect(earliestRetirement(plan)).toEqual([{ person_uuid: 'person-a', age_months: null, date: null }]);
  });

  it('searches one person, the others as planned', () => {
    const plan = model({
      people: [
        person({ retirement_age_months: 65 * 12, annual_salary_cents: 5_000_000 }),
        person({ uuid: 'person-b', retirement_age_months: 65 * 12, annual_salary_cents: 5_000_000 }),
        person({ uuid: 'child', in_plan: false }),
      ],
      accounts: [account({ balance_cents: 500_000_000 })],
    });
    expect(earliestRetirement(plan).map((a) => a.person_uuid)).toEqual(['person-a', 'person-b']);
    expect(earliestRetirement(plan, 'person-b').map((a) => a.person_uuid)).toEqual(['person-b']);
  });
});

describe('maxSustainableSpending', () => {
  // Born January 1960, planning age 70: 2027 to 2030, 48 months, from $120,000 at a real 0: $2,500 a month.
  const retired = (spending: Parameters<typeof spendingItem>[0][], settings = {}) =>
    model({ people: [person({ birth_date: '1960-01-15', planning_age_years: 70 })], accounts: [account({ balance_cents: 12_000_000 })], spending: spending.map(spendingItem), settings });

  it('scales optional spending with essential as planned', () => {
    const answer = maxSustainableSpending(retired([{ monthly_cents: 100_000 }, { budget_item_uuid: 'fun', monthly_cents: 100_000, essential: false }]));
    expect(answer.scope).toBe('optional');
    expect(answer.achievable).toBe(true);
    expect(answer.multiplier).toBeCloseTo(1.5, 2);
    expect(Math.abs(answer.monthly_spending_cents - 250_000)).toBeLessThanOrEqual(100);
  });

  it('scales all spending when essential spending alone fails', () => {
    const answer = maxSustainableSpending(retired([{ monthly_cents: 300_000 }, { budget_item_uuid: 'fun', monthly_cents: 50_000, essential: false }]));
    expect(answer.scope).toBe('all');
    expect(Math.abs(answer.monthly_spending_cents - 250_000)).toBeLessThanOrEqual(100);
  });

  it('says so when nothing succeeds', () => {
    expect(maxSustainableSpending(retired([{ monthly_cents: 100_000 }], { target: { min_ending_balance: '1000000' } }))).toEqual({
      scope: 'all',
      multiplier: 0,
      monthly_spending_cents: 0,
      year: 2027,
      achievable: false,
      capped: false,
    });
  });
});

describe('maxSustainableSpending: no false ceiling', () => {
  // $5,000,000 at a real 0, 2027 to 2062 (432 months), $1,000 a month essential: $4,568,000 left
  // for optional spending, $10,574.07 a month, a scale of over 10,574 on $1 a month. The search
  // used to stop doubling at 1024 and answer $2,024 a month as the most.
  const plan = model({
    accounts: [account({ balance_cents: 500_000_000 })],
    spending: [spendingItem({ monthly_cents: 100_000 }), spendingItem({ budget_item_uuid: 'fun', monthly_cents: 100, essential: false })],
  });

  it('keeps doubling until the plan fails, however large the scale', () => {
    const answer = maxSustainableSpending(plan);
    expect(answer).toMatchObject({ scope: 'optional', achievable: true, capped: false });
    expect(answer.multiplier).toBeGreaterThan(10_573);
    expect(answer.multiplier).toBeLessThan(10_575);
    expect(Math.abs(answer.monthly_spending_cents - (100_000 + 1_057_407))).toBeLessThanOrEqual(100);
    expect(projectRetirement(plan, { optional_multiplier: answer.multiplier }).summary.success).toBe(true);
    expect(projectRetirement(plan, { optional_multiplier: answer.multiplier * 1.001 }).summary.success).toBe(false);
  });
});

describe('maxSustainableSpending: no spending at all', () => {
  it('answers no spending, not a floor, when nothing in any year can be scaled', () => {
    expect(maxSustainableSpending(model({ accounts: [account({ balance_cents: 1_000_000 })] }))).toEqual({
      scope: 'all',
      multiplier: 1,
      monthly_spending_cents: 0,
      year: 2027,
      achievable: true,
      capped: false,
    });
  });
});

describe('projectRetirement: stop_at_shortfall', () => {
  it('ends the years at the first shortfall, the summary that far', () => {
    const plan = model({ accounts: [account({ balance_cents: 10_000_000 })], spending: [spendingItem()] });
    const full = projectRetirement(plan);
    const stopped = projectRetirement(plan, { stop_at_shortfall: true });
    expect(stopped.years.at(-1)?.year).toBe(2035);
    expect(stopped.years).toEqual(full.years.slice(0, stopped.years.length));
    expect(stopped.summary).toMatchObject({ depletion_year: 2035, success: false });
  });

  it('changes nothing for a plan without a shortfall', () => {
    const plan = model({ accounts: [account({ balance_cents: 100_000_000 })], spending: [spendingItem()] });
    expect(projectRetirement(plan, { stop_at_shortfall: true })).toEqual(projectRetirement(plan));
  });
});

describe('the household retirement: when the last working person retires', () => {
  // A works to 65 (March 2032); B stays at home (no retirement age): the household retires with A.
  const a = person({ retirement_age_months: 780, annual_salary_cents: 10_000_000 });
  const b = person({ uuid: 'person-b', name: 'Blake', relationship: 'spouse', retirement_age_months: null });

  it('ends an item at the household retirement when the last worker retires, not today', () => {
    const projection = projectRetirement(
      model({ people: [a, b], spending: [spendingItem({ monthly_cents: 50_000, fate: 'ends', milestone: { kind: 'retirement', person_uuid: null } })] }),
    );
    for (const year of [2027, 2028, 2029, 2031]) expect(yearOf(projection.years, year).spending.total_cents).toBe(600_000);
    expect(yearOf(projection.years, 2032).spending.total_cents).toBe(100_000); // January and February
    expect(yearOf(projection.years, 2033).spending.total_cents).toBe(0);
  });

  it('takes the latest of two working people, and today when no one works', () => {
    const later = person({ uuid: 'person-b', birth_date: '1970-03-15', retirement_age_months: 780, annual_salary_cents: 5_000_000 }); // March 2035
    const item = spendingItem({ monthly_cents: 50_000, fate: 'starts', milestone: null });
    const both = projectRetirement(model({ people: [a, later], spending: [item] }));
    expect(yearOf(both.years, 2034).spending.total_cents).toBe(0);
    expect(yearOf(both.years, 2035).spending.total_cents).toBe(500_000); // March to December
    const nobody = projectRetirement(model({ people: [person(), b], spending: [item] }));
    expect(yearOf(nobody.years, 2027).spending.total_cents).toBe(600_000);
  });

  it('starts the smile curve at the household retirement', () => {
    const projection = projectRetirement(model({ people: [a, b], settings: { spending_curve: 'smile' }, spending: [spendingItem({ follows_curve: true })] }));
    expect(yearOf(projection.years, 2031).spending.total_cents).toBe(1_200_000);
    expect(yearOf(projection.years, 2033).spending.total_cents).toBe(Math.round(1_200_000 * 0.99));
  });

  it("pays an unowned account's contributions until the household retirement", () => {
    const projection = projectRetirement(
      model({ people: [b, a], accounts: [account({ tax_treatment: 'taxable', annual_contribution_cents: 1_200_000 })] }),
    );
    expect(yearOf(projection.years, 2027).contributions_cents).toBe(1_200_000);
    expect(yearOf(projection.years, 2032).contributions_cents).toBe(200_000);
    expect(yearOf(projection.years, 2033).contributions_cents).toBe(0);
  });
});

describe('Social Security: from the first month the person is the claim age all month', () => {
  // Claiming at 62: a person attains an age the day before their birthday.
  const firstYearMonths = (birth_date: string) =>
    yearOf(projectRetirement(model({ people: [person({ birth_date, ss_benefit_at_fra_cents: 200_000, ss_claim_age_months: 62 * 12 })] })).years, 2027).income
      .social_security_cents;
  const monthly = 140_000; // 70 % of $2,000

  it('starts the month after the birthday month for a birth after the 2nd', () => {
    expect(firstYearMonths('1965-05-15')).toBe(monthly * 7); // June to December
  });

  it('starts in the birthday month for a birth on the 1st or the 2nd', () => {
    expect(firstYearMonths('1965-05-01')).toBe(monthly * 8); // attained April 30: May is the first whole month
    expect(firstYearMonths('1965-05-02')).toBe(monthly * 8); // attained May 1
    expect(firstYearMonths('1965-05-03')).toBe(monthly * 7);
  });
});

describe('earliestRetirement: a plan that succeeds early but not late', () => {
  it('finds retiring today when a later age fails (no binary search over a non-monotonic plan)', () => {
    const plan = model({
      people: [person({ birth_date: '1972-01-15', retirement_age_months: 60 * 12, annual_salary_cents: 100_000 })],
      accounts: [account({ balance_cents: 30_000_000 })],
      spending: [
        spendingItem({ monthly_cents: 50_000 }),
        spendingItem({ budget_item_uuid: 'commute', monthly_cents: 300_000, fate: 'ends', milestone: { kind: 'retirement', person_uuid: null } }),
      ],
    });
    const [answer] = earliestRetirement(plan);
    expect(answer?.age_months).toBe(55 * 12);
  });

  it('runs a two-person search quickly, every month scanned when none succeeds', () => {
    const plan = model({
      start_date: '2027-01-01',
      people: [
        person({ birth_date: '1995-01-15', retirement_age_months: 67 * 12, annual_salary_cents: 9_000_000, ss_benefit_at_fra_cents: 250_000 }),
        person({ uuid: 'person-b', birth_date: '1996-06-15', retirement_age_months: 67 * 12, annual_salary_cents: 7_000_000, ss_benefit_at_fra_cents: 200_000 }),
      ],
      accounts: [account({ tax_treatment: 'traditional', balance_cents: 20_000_000, expected_return_percent: 7, annual_contribution_cents: 2_000_000 })],
      // $30,000 a month: no age succeeds, so both scans run to 75 (about 530 projections each).
      spending: Array.from({ length: 30 }, (_, i) => spendingItem({ budget_item_uuid: `item-${i}`, monthly_cents: 100_000, follows_curve: true })),
      cash_flows: [cashFlow({ amount_cents: 3_000_000, frequency: 'once', every_n_years: 8, end: { kind: 'never' } })],
    });
    const started = performance.now();
    const answers = earliestRetirement(plan);
    const ms = performance.now() - started;
    expect(answers.map((a) => a.age_months)).toEqual([null, null]);
    console.info(`earliestRetirement, 2 people, age 31: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(250);
  });

  it('answers retiring today in a plan that later ages fail, started on the 1st', () => {
    const plan = model({
      start_date: '2027-01-01',
      people: [person({ birth_date: '1972-01-15', retirement_age_months: 60 * 12, annual_salary_cents: 100_000 })],
      accounts: [account({ balance_cents: 30_000_000 })],
      spending: [
        spendingItem({ monthly_cents: 50_000 }),
        spendingItem({ budget_item_uuid: 'commute', monthly_cents: 300_000, fate: 'ends', milestone: { kind: 'retirement', person_uuid: null } }),
      ],
    });
    expect(earliestRetirement(plan)[0]?.age_months).toBe(660);
  });
});

describe('earliestRetirement: the yearly scan and its monthly refinement', () => {
  /** Every month from today's age to 75, in order: what the two passes must agree with. */
  const monthByMonth = (plan: ReturnType<typeof model>, uuid: string, today: number): number | null => {
    for (let age = today; age <= 75 * 12; age += 1) {
      if (projectRetirement(plan, { retirement_override: { person_uuid: uuid, age_months: age } }).summary.success) return age;
    }
    return null;
  };

  const plans = [
    { balance: 20_000_000, salary: 8_000_000, spend: 400_000, birth: '1975-04-15' },
    { balance: 50_000_000, salary: 12_000_000, spend: 600_000, birth: '1980-09-20' },
    { balance: 5_000_000, salary: 6_000_000, spend: 300_000, birth: '1990-02-01' },
    { balance: 100_000_000, salary: 15_000_000, spend: 900_000, birth: '1968-11-30' },
    { balance: 1_000_000, salary: 4_000_000, spend: 350_000, birth: '1985-06-15' },
  ];

  it.each(plans)('answers the month a month-by-month scan does ($balance, $salary, $spend)', ({ balance, salary, spend, birth }) => {
    const plan = model({
      people: [person({ birth_date: birth, retirement_age_months: 67 * 12, annual_salary_cents: salary, ss_benefit_at_fra_cents: 220_000 })],
      accounts: [account({ tax_treatment: 'traditional', balance_cents: balance, expected_return_percent: 6.5, annual_contribution_cents: 1_500_000 })],
      spending: [
        spendingItem({ monthly_cents: spend }),
        spendingItem({ budget_item_uuid: 'commute', monthly_cents: 40_000, fate: 'ends', milestone: { kind: 'retirement', person_uuid: null } }),
        spendingItem({ budget_item_uuid: 'travel', monthly_cents: 80_000, essential: false, fate: 'starts', milestone: { kind: 'retirement', person_uuid: null } }),
      ],
    });
    const birthYear = Number(birth.slice(0, 4));
    const birthMonth = Number(birth.slice(5, 7)) - 1;
    const today = 2027 * 12 - (birthYear * 12 + birthMonth);
    expect(earliestRetirement(plan)[0]?.age_months ?? null).toBe(monthByMonth(plan, 'person-a', today));
  });

  it('refines to a month between the yearly ages', () => {
    // The first plan above: 52 years and 9 months today (621 months), the earliest 816, 16 years and
    // 3 months on: no yearly age, found by the monthly pass after 621 + 12 × 17 = 825 succeeds (813 fails).
    // (815 before the 10% early-withdrawal tax: the working years' small draws from the 401(k), before 59½, now pay it.)
    const plan = model({
      people: [person({ birth_date: '1975-04-15', retirement_age_months: 67 * 12, annual_salary_cents: 8_000_000, ss_benefit_at_fra_cents: 220_000 })],
      accounts: [account({ tax_treatment: 'traditional', balance_cents: 20_000_000, expected_return_percent: 6.5, annual_contribution_cents: 1_500_000 })],
      spending: [
        spendingItem({ monthly_cents: 400_000 }),
        spendingItem({ budget_item_uuid: 'commute', monthly_cents: 40_000, fate: 'ends', milestone: { kind: 'retirement', person_uuid: null } }),
        spendingItem({ budget_item_uuid: 'travel', monthly_cents: 80_000, essential: false, fate: 'starts', milestone: { kind: 'retirement', person_uuid: null } }),
      ],
    });
    expect(earliestRetirement(plan)[0]?.age_months).toBe(816);
  });
});

describe('maxSustainableSpending: optional spending that starts at retirement', () => {
  const plan = model({
    people: [person({ birth_date: '1965-01-15', retirement_age_months: 63 * 12, annual_salary_cents: 8_000_000 })],
    accounts: [account({ tax_treatment: 'taxable', balance_cents: 50_000_000 })],
    spending: [
      spendingItem({ monthly_cents: 100_000 }),
      spendingItem({ budget_item_uuid: 'travel', monthly_cents: 600_000, essential: false, fate: 'starts', milestone: { kind: 'retirement', person_uuid: null } }),
    ],
  });

  it('scales the optional spending, though none of it is in the first year', () => {
    const answer = maxSustainableSpending(plan);
    expect(answer.scope).toBe('optional');
    expect(answer.achievable).toBe(true);
    expect(answer.multiplier).toBeGreaterThan(0.02);
    expect(answer.multiplier).toBeLessThan(0.1);
  });

  it('answers the first full retirement year’s spending, and says which year', () => {
    const answer = maxSustainableSpending(plan);
    expect(answer.year).toBe(2028);
    const row = yearOf(projectRetirement(plan, { optional_multiplier: answer.multiplier }).years, 2028);
    expect(answer.monthly_spending_cents).toBe(Math.round(row.spending.total_cents / 12));
    expect(answer.monthly_spending_cents).toBeGreaterThan(100_000);
  });
});
