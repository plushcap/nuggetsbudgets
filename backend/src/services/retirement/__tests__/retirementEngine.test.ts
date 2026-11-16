import { describe, expect, it } from 'vitest';
import { earliestRetirement, maxSustainableSpending, projectRetirement, type ProjectionYear } from '@nuggets/shared';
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
    // At 70, from May 2032: eight months.
    const late = projectRetirement(model({ people: [person({ ...base, ss_claim_age_months: 70 * 12 })] }));
    expect(yearOf(late.years, 2031).income.social_security_cents).toBe(0);
    expect(yearOf(late.years, 2032).income.social_security_cents).toBe(248_000 * 8);
    // Unset claims at full retirement age (67: May 2029).
    const atFra = projectRetirement(model({ people: [person(base)] }));
    expect(yearOf(atFra.years, 2029).income.social_security_cents).toBe(200_000 * 8);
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
  const retiree = person({ birth_date: '1967-07-10', retirement_age_months: 60 * 12 });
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

describe('projectRetirement: an account with a traditional and a Roth part', () => {
  const split = (over = {}) => account({ tax_treatment: 'traditional', balance_cents: 10_000_001, roth_fraction: 0.4, ...over });

  it('splits the balance into two buckets that sum to it', () => {
    const projection = projectRetirement(model({ accounts: [split()] }));
    const first = yearOf(projection.years, 2027);
    expect(first.balances.roth).toBe(4_000_000);
    expect(first.balances.traditional).toBe(6_000_001);
    expect(first.total_balance_cents).toBe(10_000_001);
  });

  it('withdraws the traditional part before the Roth part, each at its own rate', () => {
    // Need $70,000: the traditional $60,000.01 nets $51,000.01 at 15 %, the Roth gives the rest.
    const projection = projectRetirement(model({ accounts: [split()], cash_flows: [cashFlow({ amount_cents: 7_000_000 })] }));
    const first = yearOf(projection.years, 2027);
    expect(first.withdrawals.traditional).toBe(6_000_001);
    expect(first.withdrawals.roth).toBe(7_000_000 - (6_000_001 - Math.round(6_000_001 * 0.15)));
    expect(first.balances.traditional).toBe(0);
    expect(first.taxes_cents).toBe(Math.round(6_000_001 * 0.15));
  });

  it('splits the member’s contribution; the employer’s stays traditional', () => {
    const projection = projectRetirement(
      model({
        people: [person({ retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000 })],
        accounts: [split({ balance_cents: 0, roth_fraction: 0, roth_contribution_fraction: 0.25, annual_contribution_cents: 2_000_000, annual_employer_contribution_cents: 500_000 })],
      }),
    );
    const first = yearOf(projection.years, 2027);
    expect(first.balances.roth).toBe(500_000);
    expect(first.balances.traditional).toBe(1_500_000 + 500_000);
    // Only the traditional $15,000 is pre-tax.
    expect(first.taxes_cents).toBe(Math.round((10_000_000 - 1_500_000) * 0.22));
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
      achievable: false,
    });
  });
});
