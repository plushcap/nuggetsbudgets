import { describe, expect, it } from 'vitest';
import {
  SIMULATION_METHOD_TEXT,
  UNALLOCATED_SAVINGS_UUID,
  contributionLimitKind,
  contributionLimitOfSubtype,
  contributionLimitsFor,
  earliestRetirement,
  householdRetirementMonthIndex,
  maxSustainableSpending,
  personWorks,
  projectRetirement,
  retirementModelWarnings,
  takesAfterTaxMoney,
  type ProjectionReport,
  type ProjectionYear,
  type RetirementModel,
} from '@nuggets/shared';
import { account, cashFlow, federalModel, model, person, spendingItem } from './retirementFixtures.js';

/**
 * The engine's answers in ordinary situations it used to get wrong: a lump in a short first year,
 * a surplus with nowhere to go, a non-earning adult, a pension's COLA, a household of children, a
 * partner's inheritance, and the smaller ones (part-time payroll tax, debts, the curve's ages, Roth
 * matches, a mixed account's after-tax money, contribution limits, the spending answer's year).
 */

const yearOf = (years: readonly ProjectionYear[], year: number): ProjectionYear => {
  const row = years.find((y) => y.year === year);
  if (!row) throw new Error(`no ${year} in the projection`);
  return row;
};

const codes = (plan: RetirementModel): string[] => retirementModelWarnings(plan).map((w) => w.code);

describe('a lump in a short first year', () => {
  // Alex, 60 in 2027, retired, single, with no other income: the lump is the year's whole income.
  const retiree = person({ birth_date: '1967-03-15' });

  const firstYearTax = (startDate: string, over: Parameters<typeof federalModel>[0]) =>
    projectRetirement(federalModel({ start_date: startDate, people: [retiree], ...over })).years[0]?.tax.total_cents ?? 0;

  it('taxes a $50,000 one-off from a traditional account the same in two months as in a whole year', () => {
    const over = {
      accounts: [account({ uuid: 'ira', tax_treatment: 'traditional' as const, balance_cents: 50_000_000 })],
      cash_flows: [cashFlow({ frequency: 'once' as const, end: null, amount_cents: 5_000_000 })],
    };
    const whole = firstYearTax('2027-01-01', over);
    const twoMonths = firstYearTax('2027-11-01', over);
    // It used to be taxed as a sixth of six times the lump: $17,286 against $3,243.
    expect(whole).toBeGreaterThan(300_000);
    expect(whole).toBeLessThan(500_000);
    expect(Math.abs(twoMonths - whole)).toBeLessThanOrEqual(Math.round(whole * 0.02));
  });

  it('doesn’t make annual the withdrawal that pays a taxable lump’s tax', () => {
    // A $50,000 one-off expense and a $50,000 taxable windfall: the windfall pays the expense, and
    // the withdrawal pays the windfall's tax. That withdrawal was counted as recurring: $12,156
    // against $4,264.
    const over = {
      accounts: [account({ uuid: 'ira', tax_treatment: 'traditional' as const, balance_cents: 100_000_000 })],
      cash_flows: [
        cashFlow({ uuid: 'buy', frequency: 'once' as const, end: null, amount_cents: 5_000_000 }),
        cashFlow({ uuid: 'gift', direction: 'income' as const, kind: 'windfall' as const, frequency: 'once' as const, end: null, amount_cents: 5_000_000 }),
      ],
    };
    const whole = firstYearTax('2027-01-01', over);
    const twoMonths = firstYearTax('2027-11-01', over);
    expect(whole).toBeGreaterThan(0);
    expect(Math.abs(twoMonths - whole)).toBeLessThanOrEqual(Math.round(whole * 0.05));
  });

  it('taxes a $200,000 taxable windfall the same in two months as in a whole year', () => {
    const over = {
      accounts: [account({ uuid: 'cash' })],
      cash_flows: [cashFlow({ direction: 'income' as const, kind: 'windfall' as const, frequency: 'once' as const, end: null, amount_cents: 20_000_000 })],
    };
    const whole = firstYearTax('2027-01-01', over);
    const twoMonths = firstYearTax('2027-11-01', over);
    // It used to be $65,540 against $36,242.
    expect(whole).toBeGreaterThan(3_000_000);
    expect(Math.abs(twoMonths - whole)).toBeLessThanOrEqual(Math.round(whole * 0.02));
  });

  it('still makes recurring income annual: a two-month salary is taxed as two months of the year’s', () => {
    const worker = person({ birth_date: '1980-03-15', retirement_age_months: 65 * 12, annual_salary_cents: 12_000_000 });
    const tax = (start: string) =>
      projectRetirement(federalModel({ start_date: start, people: [worker], accounts: [account()], cash_flows: [cashFlow({ frequency: 'once', end: null, amount_cents: 100_000 })] })).years[0]?.tax
        .federal_ordinary_cents ?? 0;
    expect(Math.abs(tax('2027-11-01') - Math.round(tax('2027-01-01') / 6))).toBeLessThanOrEqual(100);
  });
});

describe('a surplus with no taxable or cash account', () => {
  // A salary of $200,000, $3,000 a month of spending and a 401(k): about $113,000 a year left over.
  const worker = person({ birth_date: '1980-01-15', retirement_age_months: 67 * 12, annual_salary_cents: 20_000_000, ss_benefit_at_fra_cents: 250_000 });
  const plan = (accounts: Parameters<typeof account>[0][]) =>
    federalModel({
      people: [worker],
      accounts: accounts.map(account),
      spending: [spendingItem({ monthly_cents: 300_000 })],
    });
  const k401 = { uuid: '401k', name: '401(k)', tax_treatment: 'traditional' as const, balance_cents: 5_000_000, expected_return_percent: null, allocation: { stock: 0.6, bond: 0.4, cash: 0 } };
  const emptyCash = { uuid: 'cash', name: 'Savings', tax_treatment: 'cash' as const, expected_return_percent: null, allocation: { stock: 0, bond: 0, cash: 1 } };

  it('is saved, not dropped, and the plan holds as it does with an empty cash account', () => {
    const alone = projectRetirement(plan([k401]));
    const withCash = projectRetirement(plan([k401, emptyCash]));
    expect(yearOf(alone.years, 2027).surplus_cents).toBeGreaterThan(10_000_000);
    // Saved as cash, then grown at the cash return.
    expect(yearOf(alone.years, 2027).balances.cash).toBeGreaterThan(yearOf(alone.years, 2027).surplus_cents);
    expect(yearOf(alone.years, 2027).balances).toEqual(yearOf(withCash.years, 2027).balances);
    expect(alone.summary.success).toBe(true);
    expect(alone.summary.ending_balance_cents).toBe(withCash.summary.ending_balance_cents);
    const [earliest] = earliestRetirement(plan([k401]));
    expect(earliest?.age_months).not.toBeNull();
    expect(earliest?.age_months).toBe(earliestRetirement(plan([k401, emptyCash]))[0]?.age_months);
  });

  it('is warned of, and only when there is a surplus and no account to save it in', () => {
    expect(codes(plan([k401]))).toContain('SURPLUS_NO_ACCOUNT');
    expect(codes(plan([k401, emptyCash]))).not.toContain('SURPLUS_NO_ACCOUNT');
    // No surplus in any year: nothing to say.
    expect(codes(model({ people: [person()], accounts: [account({ tax_treatment: 'traditional', balance_cents: 100_000_000 })], spending: [spendingItem()] }))).not.toContain('SURPLUS_NO_ACCOUNT');
    expect(UNALLOCATED_SAVINGS_UUID).toBe('unallocated-savings');
  });

  it('goes to a cash account ahead of a mixed 401(k)’s after-tax part, in the flat mode too', () => {
    const mixed = { uuid: 'mixed', name: '401(k)', tax_treatment: 'mixed' as const, balance_cents: 1_000_000, tax_split: { traditional: 0.5, taxable: 0.5 } };
    const flat = projectRetirement(
      model({
        people: [person({ retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000 })],
        accounts: [account(mixed), account({ uuid: 'cash' })],
        spending: [spendingItem({ monthly_cents: 300_000 })],
      }),
    );
    const first = yearOf(flat.years, 2027);
    expect(first.balances.taxable).toBe(500_000);
    expect(first.balances.cash).toBe(first.surplus_cents);
    // A mixed account's part is no savings account: the warning stands.
    expect(codes(model({ people: [person({ retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000 })], accounts: [account(mixed)] }))).toContain('SURPLUS_NO_ACCOUNT');
  });
});

describe('an adult with no salary', () => {
  // Alex works to 65 (March 2032); Blair, at home, has the seeded retirement age of 67 but no salary.
  const alex = person({ retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000 });
  const blair = person({ uuid: 'person-b', name: 'Blair', relationship: 'spouse', birth_date: '1972-05-15', retirement_age_months: 67 * 12 });
  const plan = (over: Parameters<typeof model>[0] = {}) =>
    model({
      people: [alex, blair],
      accounts: [account({ uuid: 'ira', tax_treatment: 'traditional', owner_person_uuid: 'person-b', annual_contribution_cents: 500_000 }), account({ uuid: 'cash' })],
      spending: [spendingItem({ monthly_cents: 50_000, fate: 'ends', milestone: { kind: 'retirement', person_uuid: null } })],
      ...over,
    });

  it('isn’t working: the household retires with the one who earns, and the solver leaves them out', () => {
    expect(personWorks(plan(), blair)).toBe(false);
    expect(personWorks(plan(), alex)).toBe(true);
    // March 2032, not May 2039.
    expect(householdRetirementMonthIndex(plan())).toBe(2032 * 12 + 2);
    const projection = projectRetirement(plan());
    expect(yearOf(projection.years, 2032).spending.total_cents).toBe(100_000);
    expect(yearOf(projection.years, 2033).spending.total_cents).toBe(0);
    expect(earliestRetirement(plan()).map((a) => a.person_uuid)).toEqual(['person-a']);
  });

  it('pays nothing into their accounts, and says so', () => {
    expect(yearOf(projectRetirement(plan()).years, 2027).contributions_cents).toBe(0);
    const warning = retirementModelWarnings(plan()).find((w) => w.code === 'CONTRIBUTION_CAPPED' && w.account_uuid === 'ira');
    expect(warning).toMatchObject({ person_uuid: 'person-b' });
    expect(warning?.message).toContain('isn’t working');
  });

  it('works with part-time pay of their own', () => {
    const partTime = cashFlow({ uuid: 'shop', direction: 'income', kind: 'part_time', amount_cents: 2_000_000, owner_person_uuid: 'person-b' });
    expect(personWorks(plan({ cash_flows: [partTime] }), blair)).toBe(true);
    expect(householdRetirementMonthIndex(plan({ cash_flows: [partTime] }))).toBe(2039 * 12 + 4);
  });
});

describe('a pension’s cost-of-living increase', () => {
  // $2,000 a month in today's dollars from January 2047, twenty years on.
  const pension = (cola: number) =>
    projectRetirement(
      model({
        cash_flows: [cashFlow({ direction: 'income', kind: 'pension', frequency: 'monthly', amount_cents: 200_000, cola_percent: cola, start: { kind: 'date', date: '2047-01-01' } })],
      }),
    ).years;

  it('starts at its amount in today’s dollars, and its COLA runs from its start', () => {
    // It used to be $1,215 a month with no COLA and $2,261 with 3%: grown from today.
    expect(yearOf(pension(0), 2047).income.pension_annuity_cents).toBe(2_400_000);
    expect(yearOf(pension(0), 2048).income.pension_annuity_cents).toBe(Math.round(2_400_000 / 1.024));
    expect(yearOf(pension(3), 2047).income.pension_annuity_cents).toBe(2_400_000);
    expect(yearOf(pension(3), 2048).income.pension_annuity_cents).toBe(Math.round((2_400_000 * 1.03) / 1.024));
  });
});

describe('a household of children only', () => {
  it('ends with the last adult: no spending once only a child is left', () => {
    const plan = model({
      people: [person({ death_age_years: 73 }), person({ uuid: 'kid', name: 'Sam', relationship: 'child', birth_date: '2015-06-01' })],
      accounts: [account({ balance_cents: 100_000_000 })],
      spending: [spendingItem()],
    });
    const projection = projectRetirement(plan);
    // Alex dies at the end of 2040.
    expect(projection.years.at(-1)?.year).toBe(2040);
    expect(projection.years.every((y) => y.spending.total_cents === 1_200_000)).toBe(true);
  });
});

describe('an inherited traditional account', () => {
  // Alex (born 1967) dies at the end of 2037 with $1,000,000 of traditional money; no spending.
  const plan = (relationship: 'spouse' | 'partner') =>
    federalModel({
      people: [person({ death_age_years: 70 }), person({ uuid: 'person-b', name: 'Blair', relationship, birth_date: '1970-03-15' })],
      accounts: [account({ uuid: 'ira', tax_treatment: 'traditional', owner_person_uuid: 'person-a', balance_cents: 100_000_000 }), account({ uuid: 'cash' })],
    });

  it('is drawn evenly over ten years by a partner (the 10-year rule), taxed', () => {
    const { years } = projectRetirement(plan('partner'));
    for (let year = 2038; year <= 2047; year += 1) expect(yearOf(years, year).withdrawals.traditional).toBe(10_000_000);
    expect(yearOf(years, 2047).balances.traditional).toBe(0);
    expect(yearOf(years, 2038).tax.federal_ordinary_cents).toBeGreaterThan(0);
  });

  it('is rolled over by a spouse: nothing until their own required distributions', () => {
    const { years } = projectRetirement(plan('spouse'));
    expect(yearOf(years, 2038).withdrawals.traditional).toBe(0);
    // Born 1970: from 75, in 2045.
    expect(yearOf(years, 2045).withdrawals.traditional).toBeGreaterThan(0);
  });
});

describe('the spending supported, read in a year that has it', () => {
  it('isn’t $0 a month when the only optional spending ends at retirement', () => {
    const plan = model({
      people: [person({ birth_date: '1965-01-15', retirement_age_months: 63 * 12, annual_salary_cents: 8_000_000 })],
      accounts: [account({ tax_treatment: 'taxable', balance_cents: 50_000_000 })],
      spending: [spendingItem({ budget_item_uuid: 'commute', monthly_cents: 100_000, essential: false, fate: 'ends', milestone: { kind: 'retirement', person_uuid: null } })],
    });
    const answer = maxSustainableSpending(plan);
    expect(answer.scope).toBe('optional');
    expect(answer.multiplier).toBeGreaterThan(1);
    // Retired from January 2028: its spending is read in 2027, the last year it has.
    expect(answer.year).toBe(2027);
    expect(answer.monthly_spending_cents).toBe(Math.round(yearOf(projectRetirement(plan, { optional_multiplier: answer.multiplier }).years, 2027).spending.total_cents / 12));
    expect(answer.monthly_spending_cents).toBeGreaterThan(100_000);
  });
});

describe('payroll tax on part-time pay', () => {
  it('is charged on it as on wages', () => {
    const plan = federalModel({
      people: [person()],
      accounts: [account()],
      cash_flows: [cashFlow({ direction: 'income', kind: 'part_time', amount_cents: 3_000_000, owner_person_uuid: 'person-a' })],
    });
    expect(yearOf(projectRetirement(plan).years, 2027).tax.payroll_cents).toBe(Math.round(3_000_000 * 0.0765));
    // Unowned: the first in-plan person's.
    const unowned = federalModel({ people: [person()], accounts: [account()], cash_flows: [cashFlow({ direction: 'income', kind: 'part_time', amount_cents: 3_000_000 })] });
    expect(yearOf(projectRetirement(unowned).years, 2027).tax.payroll_cents).toBe(Math.round(3_000_000 * 0.0765));
  });
});

describe('a balance below zero', () => {
  it('is a debt paid out of the first surplus, which doesn’t grow', () => {
    const plan = model({
      people: [person({ retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000 })],
      accounts: [account({ uuid: 'overdrawn', balance_cents: -1_000_000, expected_return_percent: 7.4 }), account({ uuid: 'brokerage', tax_treatment: 'taxable' })],
      spending: [spendingItem({ monthly_cents: 300_000 })],
    });
    const first = yearOf(projectRetirement(plan).years, 2027);
    // $100,000 less 22 % tax, less $36,000 spending: $42,000, of which $10,000 pays the debt.
    expect(first.balances.cash).toBe(0);
    expect(first.balances.taxable).toBe(3_200_000);
    expect(codes(plan)).toContain('NEGATIVE_BALANCE');
  });

  it('is paid with the withdrawal when there is no surplus', () => {
    const plan = model({
      accounts: [account({ uuid: 'overdrawn', balance_cents: -1_000_000 }), account({ uuid: 'brokerage', tax_treatment: 'taxable', balance_cents: 10_000_000 })],
    });
    const first = yearOf(projectRetirement(plan).years, 2027);
    expect(first.balances.cash).toBe(0);
    expect(first.shortfall_cents).toBe(0);
    expect(first.withdrawals.taxable).toBeGreaterThanOrEqual(1_000_000);
  });

  it('stays a debt, not a shortfall, when nothing can pay it, and doesn’t compound', () => {
    const plan = model({ accounts: [account({ uuid: 'overdrawn', balance_cents: -1_000_000, expected_return_percent: 7.4 })] });
    const projection = projectRetirement(plan);
    expect(projection.summary.total_shortfall_cents).toBe(0);
    expect(projection.summary.ending_balance_cents).toBe(-1_000_000);
  });
});

describe('the spending curve by the household’s ages', () => {
  it('takes the phases by the age of the adult alive, not one who has died', () => {
    // Alex (born 1960) dies at the end of 2035 at 75; Blair (born 1970) lives on.
    const plan = model({
      people: [person({ birth_date: '1960-02-01', death_age_years: 75 }), person({ uuid: 'person-b', name: 'Blair', relationship: 'spouse', birth_date: '1970-02-01' })],
      settings: { spending_curve: 'phases', survivor_spending_percent: 100 },
      spending: [spendingItem({ follows_curve: true })],
    });
    const { years } = projectRetirement(plan);
    expect(yearOf(years, 2035).spending.total_cents).toBe(1_080_000); // Alex is 75: slow-go
    expect(yearOf(years, 2040).spending.total_cents).toBe(1_200_000); // Blair is 70
    expect(yearOf(years, 2045).spending.total_cents).toBe(1_080_000); // Blair is 75
  });

  it('counts the smile from a retirement already past', () => {
    // Retired at 65 in March 2022: 2027 is the smile's fifth year.
    const plan = model({ people: [person({ birth_date: '1957-03-15', retirement_age_months: 65 * 12 })], settings: { spending_curve: 'smile' }, spending: [spendingItem({ follows_curve: true })] });
    expect(yearOf(projectRetirement(plan).years, 2027).spending.total_cents).toBe(Math.round(1_200_000 * 0.99 ** 5));
  });
});

describe('a Roth match', () => {
  it('is taxable income to the employee, but not wages for payroll tax', () => {
    const plan = (treatment: 'traditional' | 'roth') =>
      federalModel({
        people: [person({ birth_date: '1980-03-15', retirement_age_months: 65 * 12, annual_salary_cents: 10_000_000 })],
        accounts: [account({ uuid: '401k', tax_treatment: 'traditional', employer_contribution_treatment: treatment, annual_employer_contribution_cents: 1_000_000 }), account()],
      });
    const roth = yearOf(projectRetirement(plan('roth')).years, 2027).tax;
    const pretax = yearOf(projectRetirement(plan('traditional')).years, 2027).tax;
    expect(roth.agi_cents - pretax.agi_cents).toBe(1_000_000);
    expect(roth.payroll_cents).toBe(pretax.payroll_cents);
  });
});

describe('a mixed account’s after-tax money', () => {
  it('has its earnings taxed as ordinary income when it comes out, not as gains', () => {
    const plan = federalModel({
      accounts: [account({ uuid: 'mixed', tax_treatment: 'mixed', balance_cents: 20_000_000, tax_split: { traditional: 0.5, taxable: 0.5 }, gains_fraction: 0.5 }), account()],
      cash_flows: [cashFlow({ amount_cents: 2_000_000 })],
    });
    const first = yearOf(projectRetirement(plan).years, 2027);
    expect(first.withdrawals.taxable).toBeGreaterThan(0);
    expect(first.withdrawals.traditional).toBe(0);
    expect(first.tax.capital_gains_income_cents).toBe(0);
    expect(first.tax.agi_cents).toBe(Math.round(first.withdrawals.taxable * 0.5));
  });
});

describe('contribution limits', () => {
  const at = (birth: string, over: Parameters<typeof account>[0], salary = 30_000_000, people = 1) => {
    const report: ProjectionReport = { unallocated_saved_cents: 0, capped: [] };
    const plan = model({
      people: [person({ birth_date: birth, retirement_age_months: 67 * 12, annual_salary_cents: salary }), ...Array.from({ length: people - 1 }, (_, i) => person({ uuid: `kid-${i}`, relationship: 'child', in_plan: false }))],
      accounts: [account({ uuid: 'acct', owner_person_uuid: 'person-a', ...over }), account({ uuid: 'cash' })],
    });
    return { year: yearOf(projectRetirement(plan, { report }).years, 2027), report, plan };
  };

  it('caps a 401(k) at the 2027 deferral limit and catch-ups, and the employer’s at 415(c)', () => {
    expect(at('1982-03-15', { tax_treatment: 'traditional', annual_contribution_cents: 4_000_000 }).year.contributions_cents).toBe(2_550_000);
    // 50 to 59: $8,500 more; 60 to 63: $11,750 more; 64: $8,500 again.
    expect(at('1972-03-15', { tax_treatment: 'traditional', annual_contribution_cents: 4_000_000 }).year.contributions_cents).toBe(3_400_000);
    expect(at('1966-03-15', { tax_treatment: 'traditional', annual_contribution_cents: 4_000_000 }).year.contributions_cents).toBe(3_725_000);
    expect(at('1963-03-15', { tax_treatment: 'roth', annual_contribution_cents: 4_000_000 }).year.contributions_cents).toBe(3_400_000);
    // $75,000 of annual additions: the employer's $60,000 cut to $49,500 beside $25,500.
    const big = at('1982-03-15', { tax_treatment: 'mixed', tax_split: { traditional: 0.5, roth: 0.5 }, annual_contribution_cents: 2_550_000, annual_employer_contribution_cents: 6_000_000 });
    expect(big.year.contributions_cents).toBe(7_500_000);
    expect(big.report.capped.filter((c) => c.year === 2027)).toEqual([expect.objectContaining({ year: 2027, account_uuid: 'acct', asked_cents: 8_550_000, paid_cents: 7_500_000, reason: 'irs_limit' })]);
  });

  it('holds a 401(k)’s after-tax money to 415(c) only, after the deferrals and the employer’s, never to 402(g)', () => {
    const plan401k = { tax_treatment: 'traditional' as const, annual_contribution_cents: 2_550_000, annual_employer_contribution_cents: 1_000_000 };
    // 45: the $25,500 of deferrals and $30,000 after tax, past 402(g), fit in the $75,000.
    const fits = at('1982-03-15', { ...plan401k, annual_after_tax_contribution_cents: 3_000_000 });
    expect(fits.year.contributions_cents).toBe(2_550_000 + 1_000_000 + 3_000_000);
    expect(fits.report.capped.filter((c) => c.year === 2027)).toEqual([]);
    // $40,000 after tax: cut to the $39,500 left beside the deferrals and the employer’s $10,000, which stays whole.
    const over = at('1982-03-15', { ...plan401k, annual_after_tax_contribution_cents: 4_000_000 });
    expect(over.year.contributions_cents).toBe(7_500_000);
    expect(over.report.capped.filter((c) => c.year === 2027)).toEqual([expect.objectContaining({ asked_cents: 7_550_000, paid_cents: 7_500_000, reason: 'irs_limit' })]);
  });

  it('leaves the catch-up out of 415(c) only when it is used', () => {
    const afterTax = { tax_treatment: 'mixed' as const, tax_split: { traditional: 0.5, roth: 0.5 }, annual_employer_contribution_cents: 1_000_000, annual_after_tax_contribution_cents: 6_000_000 };
    // 55, deferring $34,000 (the $25,500 and the $8,500 catch-up): $49,500 of the $75,000 left, $39,500 after the employer’s.
    expect(at('1972-03-15', { ...afterTax, annual_contribution_cents: 3_400_000 }).year.contributions_cents).toBe(3_400_000 + 1_000_000 + 3_950_000);
    // 55, deferring $20,000 (no catch-up used): $55,000 left, $45,000 after the employer’s.
    expect(at('1972-03-15', { ...afterTax, annual_contribution_cents: 2_000_000 }).year.contributions_cents).toBe(7_500_000);
  });

  it('puts after-tax money in the account’s Roth when converted, else in its after-tax part, out of take-home pay', () => {
    const with401k = (afterTaxCents: number, toRoth: boolean) =>
      projectRetirement(
        federalModel({
          people: [person({ birth_date: '1982-03-15', retirement_age_months: 67 * 12, annual_salary_cents: 30_000_000 })],
          accounts: [
            account({ uuid: 'acct', owner_person_uuid: 'person-a', tax_treatment: 'traditional', annual_contribution_cents: 2_000_000, annual_after_tax_contribution_cents: afterTaxCents, after_tax_to_roth: toRoth }),
            account({ uuid: 'cash' }),
          ],
        }),
      ).years[0];
    const converted = with401k(2_000_000, true);
    expect(converted?.balances.traditional).toBe(2_000_000);
    expect(converted?.balances.roth).toBe(2_000_000);
    expect(converted?.balances.taxable).toBe(0);
    const left = with401k(2_000_000, false);
    expect(left?.balances.roth).toBe(0);
    expect(left?.balances.taxable).toBe(2_000_000);
    // Not pre-tax: the year's income tax is the same as without it.
    expect(converted?.tax.agi_cents).toBe(with401k(0, true)?.tax.agi_cents);
  });

  it('holds after-tax money to the wages the deferrals leave, and ignores it outside a workplace plan', () => {
    const low = at('1982-03-15', { tax_treatment: 'traditional', annual_contribution_cents: 2_550_000, annual_after_tax_contribution_cents: 4_000_000 }, 6_000_000);
    expect(low.year.contributions_cents).toBe(6_000_000);
    expect(low.report.capped[0]).toMatchObject({ paid_cents: 6_000_000, reason: 'wages' });
    expect(at('1982-03-15', { tax_treatment: 'traditional', contribution_limit: 'ira', annual_contribution_cents: 750_000, annual_after_tax_contribution_cents: 4_000_000 }).year.contributions_cents).toBe(750_000);
  });

  it('caps an IRA at $7,500, $8,600 from 50, and an HSA by the household', () => {
    expect(at('1982-03-15', { tax_treatment: 'traditional', contribution_limit: 'ira', annual_contribution_cents: 1_000_000 }).year.contributions_cents).toBe(750_000);
    expect(at('1972-03-15', { tax_treatment: 'roth', contribution_limit: 'ira', annual_contribution_cents: 1_000_000 }).year.contributions_cents).toBe(860_000);
    expect(at('1982-03-15', { tax_treatment: 'hsa', annual_contribution_cents: 1_000_000 }).year.contributions_cents).toBe(450_000);
    expect(at('1982-03-15', { tax_treatment: 'hsa', annual_contribution_cents: 1_000_000 }, 30_000_000, 3).year.contributions_cents).toBe(900_000);
    expect(at('1970-03-15', { tax_treatment: 'hsa', annual_contribution_cents: 1_000_000 }).year.contributions_cents).toBe(550_000);
  });

  it('caps the member’s own at their wages', () => {
    const low = at('1982-03-15', { tax_treatment: 'traditional', annual_contribution_cents: 2_400_000 }, 2_000_000);
    expect(low.year.contributions_cents).toBe(2_000_000);
    expect(low.report.capped[0]?.reason).toBe('wages');
  });

  it('leaves a taxable account’s alone, and warns of a cap', () => {
    expect(at('1982-03-15', { tax_treatment: 'taxable', annual_contribution_cents: 10_000_000 }).year.contributions_cents).toBe(10_000_000);
    const warned = retirementModelWarnings(at('1982-03-15', { tax_treatment: 'traditional', annual_contribution_cents: 4_000_000 }).plan).find((w) => w.code === 'CONTRIBUTION_CAPPED');
    expect(warned).toMatchObject({ account_uuid: 'acct', person_uuid: 'person-a' });
    expect(warned?.message).toContain('$40,000');
    expect(warned?.message).toContain('$25,500');
  });

  it('holds the last published limits in real terms, and brings later ones to the start year’s dollars', () => {
    expect(contributionLimitsFor(2040, 2027, 2.4, 45, false).deferral_cents).toBe(2_550_000);
    expect(contributionLimitsFor(2027, 2026, 2.4, 45, false).deferral_cents).toBe(Math.round(2_550_000 / 1.024));
    expect(contributionLimitsFor(2026, 2026, 2.4, 45, false).deferral_cents).toBe(2_450_000);
    expect(contributionLimitOfSubtype('Roth IRA')).toBe('ira');
    expect(contributionLimitOfSubtype('401k')).toBe('workplace');
    expect(contributionLimitOfSubtype(null)).toBeNull();
  });

  it('takes after-tax money in a workplace plan only, as the engine pays it: never in an inherited one, mixed or not', () => {
    expect(takesAfterTaxMoney({ tax_treatment: 'mixed', subtype: null })).toBe(true);
    expect(takesAfterTaxMoney({ tax_treatment: 'traditional', subtype: '401k' })).toBe(true);
    expect(takesAfterTaxMoney({ tax_treatment: 'roth', subtype: 'Roth 403(b)' })).toBe(true);
    expect(takesAfterTaxMoney({ tax_treatment: 'mixed', subtype: 'Inherited 401(k)' })).toBe(false);
    expect(takesAfterTaxMoney({ tax_treatment: 'traditional', subtype: 'Traditional IRA' })).toBe(false);
    expect(takesAfterTaxMoney({ tax_treatment: 'taxable', subtype: '401k' })).toBe(false);
    // The engine's own reading of an inherited mixed account: no limit's money at all.
    expect(contributionLimitKind({ tax_treatment: 'mixed', contribution_limit: contributionLimitOfSubtype('Inherited 401(k)') })).toBe('inherited');
  });

  it('holds a SEP IRA to 415(c) and a quarter of the wages, with no deferral limit', () => {
    expect(contributionLimitOfSubtype('SEP IRA')).toBe('sep');
    // $300,000 of wages: 25% is $75,000, the 415(c) limit too; past the $25,500 a 401(k) would take.
    const sep = at('1982-03-15', { tax_treatment: 'traditional', contribution_limit: 'sep', annual_contribution_cents: 4_000_000, annual_employer_contribution_cents: 5_000_000 });
    expect(sep.year.contributions_cents).toBe(7_500_000);
    // $100,000 of wages: $25,000.
    expect(at('1982-03-15', { tax_treatment: 'traditional', contribution_limit: 'sep', annual_contribution_cents: 4_000_000 }, 10_000_000).year.contributions_cents).toBe(2_500_000);
  });

  it('gives a SEP a quarter of the gross wages, whatever is paid in before it, shared by the person’s SEPs', () => {
    const paid = (accounts: NonNullable<Parameters<typeof account>[0]>[], salary = 10_000_000) => {
      const plan = model({
        people: [person({ birth_date: '1982-03-15', retirement_age_months: 67 * 12, annual_salary_cents: salary })],
        accounts: [...accounts.map((a) => account({ owner_person_uuid: 'person-a', ...a })), account({ uuid: 'cash' })],
      });
      const report: ProjectionReport = { unallocated_saved_cents: 0, capped: [] };
      projectRetirement(plan, { report });
      const asked = (uuid: string) => accounts.find((a) => a.uuid === uuid)?.annual_contribution_cents ?? 0;
      const cut = (uuid: string) => report.capped.find((c) => c.year === 2027 && c.account_uuid === uuid)?.paid_cents;
      return (uuid: string) => cut(uuid) ?? asked(uuid);
    };
    const k401 = { uuid: 'k', tax_treatment: 'traditional' as const, contribution_limit: 'workplace' as const, annual_contribution_cents: 2_000_000 };
    const sep = { uuid: 'sep', tax_treatment: 'traditional' as const, contribution_limit: 'sep' as const, annual_contribution_cents: 2_500_000 };
    const ira = { uuid: 'ira', tax_treatment: 'roth' as const, contribution_limit: 'ira' as const, annual_contribution_cents: 700_000 };
    // $100,000 of wages: the 401(k)'s $20,000 first or after, the SEP takes its $25,000.
    expect(paid([k401, sep])('sep')).toBe(2_500_000);
    expect(paid([sep, k401])('sep')).toBe(2_500_000);
    expect(paid([ira, sep])('sep')).toBe(2_500_000);
    // Two SEPs share the quarter: $20,000 and $5,000.
    const two = paid([{ ...sep, uuid: 'sep1', annual_contribution_cents: 2_000_000 }, { ...sep, uuid: 'sep2', annual_contribution_cents: 2_000_000 }]);
    expect([two('sep1'), two('sep2')]).toEqual([2_000_000, 500_000]);
    // Employer money, not held to the wages the other contributions leave: $20,000 of wages, a
    // $20,000 401(k) and a $5,000 SEP, the SEP is $5,000 either order.
    const small = { ...sep, annual_contribution_cents: 500_000 };
    expect(paid([k401, small], 2_000_000)('sep')).toBe(500_000);
    expect(paid([small, k401], 2_000_000)('sep')).toBe(500_000);
    expect(paid([small, k401], 2_000_000)('k')).toBe(2_000_000);
  });

  it.each([
    ['Inherited IRA', 'inherited'],
    ['Beneficiary Roth IRA', 'inherited'],
    ['inherited 401(k)', 'inherited'],
    ['SEP IRA', 'sep'],
    ['Roth SEP', 'sep'],
    ['SARSEP', 'sep'],
    ['sep-ira', 'sep'],
    ['SIMPLE IRA', 'workplace'],
    ['Solo 401(k)', 'workplace'],
    ['Individual 401k', 'workplace'],
    ['SIMPLE 401(k)', 'workplace'],
    ['401(k)', 'workplace'],
    ['Roth 401k', 'workplace'],
    ['403(b)', 'workplace'],
    ['403(b)(7)', 'workplace'],
    ['457(b)', 'workplace'],
    ['TSP', 'workplace'],
    ['Roth TSP', 'workplace'],
    ['401(a)', 'workplace'],
    ['IRA', 'ira'],
    ['Rollover IRA', 'ira'],
    ['Traditional IRA', 'ira'],
    ['roth  ira', 'ira'],
    ['Rollover IRA 401k', 'ira'],
    ['Roth IRA conversion from 401(k)', 'ira'],
    ['Non-inherited IRA', 'ira'],
    ['IRA-BDA', 'inherited'],
    ['Non-bene IRA', 'ira'],
    ['IRA non-BDA', 'ira'],
    ['Inherited IRA non-BDA', 'inherited'],
    ['Non-bene Beneficiary IRA', 'inherited'],
    ['Thrift Savings Plan', 'workplace'],
    ['Cash balance plan', null],
    ['Brokerage', null],
    ['', null],
  ] as const)('reads the subtype %j as %j', (subtype, kind) => {
    expect(contributionLimitOfSubtype(subtype)).toBe(kind);
  });

  it('pays nothing into an inherited account, and says so', () => {
    const inherited = at('1982-03-15', { tax_treatment: 'traditional', contribution_limit: 'inherited', annual_contribution_cents: 500_000 });
    expect(inherited.year.contributions_cents).toBe(0);
    expect(retirementModelWarnings(inherited.plan).find((w) => w.account_uuid === 'acct')?.message).toContain('inherited account');
  });

  it('reads an IRA by any name, and holds an account of no known kind to the wages only', () => {
    expect(contributionLimitOfSubtype('Rollover IRA')).toBe('ira');
    expect(contributionLimitOfSubtype('Traditional IRA')).toBe('ira');
    expect(contributionLimitOfSubtype('403b')).toBe('workplace');
    expect(contributionLimitOfSubtype('SIMPLE IRA')).toBe('workplace');
    expect(contributionLimitOfSubtype('Cash balance plan')).toBeNull();
    // No IRS limit read: $40,000 asked, $40,000 paid, at most the wages.
    expect(at('1982-03-15', { tax_treatment: 'traditional', contribution_limit: null, annual_contribution_cents: 4_000_000 }).year.contributions_cents).toBe(4_000_000);
    expect(at('1982-03-15', { tax_treatment: 'traditional', contribution_limit: null, annual_contribution_cents: 4_000_000 }, 3_000_000).year.contributions_cents).toBe(3_000_000);
  });
});

describe('the simulation’s method', () => {
  it('says a mixed account’s median grows faster than the steady line, not at the set’s figure', () => {
    expect(SIMULATION_METHOD_TEXT).toMatch(/each class/i);
    expect(SIMULATION_METHOD_TEXT).toMatch(/mix/i);
  });
});
