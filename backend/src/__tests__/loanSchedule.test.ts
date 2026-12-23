import { describe, expect, it } from 'vitest';
import {
  type LoanTerms,
  levelPaymentCents,
  loanMilestone,
  loanMilestones,
  loanPaymentDay,
  loanRateOn,
  loanTermsOf,
  loanYears,
  originalLoanSchedule,
  paymentToPayOffBy,
  planLoanPayoffs,
  projectLoan,
  refinanceLoan,
  scheduledOwedOn,
} from '@nuggets/shared';

/**
 * A loan's payoff math (@nuggets/shared's loanSchedule.ts). The mortgage, $320,000 at 6.5% over 30
 * years, has figures anyone can check with a loan calculator: a $2,022.62 payment, and $304,190.51
 * owed after 4 years.
 */
const mortgage = (changes: Partial<LoanTerms> = {}): LoanTerms => ({
  owedCents: 304_190_51,
  paymentCents: 2_022_62,
  nextPayment: '2027-01-01',
  rates: [{ effective_date: '2022-12-01', rate: 6.5 }],
  ...changes,
});

const flat = (owedCents: number, paymentCents: number, changes: Partial<LoanTerms> = {}): LoanTerms => ({
  owedCents,
  paymentCents,
  nextPayment: '2027-01-15',
  rates: [{ effective_date: '2026-01-01', rate: 0 }],
  ...changes,
});

describe('levelPaymentCents and the original schedule', () => {
  it('is the payment a loan calculator gives, with no interest too', () => {
    expect(levelPaymentCents(320_000_00, 6.5, 360)).toBe(2_022_62);
    expect(levelPaymentCents(1_200_00, 0, 12)).toBe(100_00);
    expect(levelPaymentCents(100_00, 0, 3)).toBe(33_34);
    // Rounded down, this one would take a month more.
    const refinanced = projectLoan({ ...flat(3_831_32, levelPaymentCents(3_831_32, 7.818, 180)), rates: [{ effective_date: '2026-01-01', rate: 7.818 }] });
    expect(refinanced.months).toHaveLength(180);
  });

  it('owes what the lender’s table says after 4 years, and nothing at the end', () => {
    const schedule = originalLoanSchedule({ originalCents: 320_000_00, startDate: '2022-12-01', termMonths: 360, rates: mortgage().rates });
    expect(schedule.paymentCents).toBe(2_022_62);
    expect(schedule.payoffDate).toBe('2052-12-01');
    expect(scheduledOwedOn(schedule, 320_000_00, '2026-12-23')).toBe(304_190_51);
    expect(scheduledOwedOn(schedule, 320_000_00, '2022-12-31')).toBe(320_000_00);
    expect(schedule.points).toHaveLength(360);
    expect(schedule.points.at(-1)).toEqual({ date: '2052-12-01', owedCents: 0 });
  });

  it('works the payment out again when an adjustable rate changes, over the months left', () => {
    const schedule = originalLoanSchedule({
      originalCents: 100_000_00,
      startDate: '2025-01-01',
      termMonths: 120,
      rates: [{ effective_date: '2025-01-01', rate: 4 }, { effective_date: '2027-01-01', rate: 7 }],
    });
    expect(schedule.points.at(-1)?.owedCents).toBe(0);
    // Interest from January 2027 is at 7%: more is owed then than a loan at 4% throughout.
    const steady = originalLoanSchedule({ originalCents: 100_000_00, startDate: '2025-01-01', termMonths: 120, rates: [{ effective_date: '2025-01-01', rate: 4 }] });
    expect(scheduledOwedOn(schedule, 0, '2026-12-31')).toBe(scheduledOwedOn(steady, 0, '2026-12-31'));
    expect(scheduledOwedOn(schedule, 0, '2030-01-01')).toBeGreaterThan(scheduledOwedOn(steady, 0, '2030-01-01'));
  });
});

describe('projectLoan', () => {
  it('pays the mortgage off when its term ends', () => {
    const { months, payoffDate, interestCents, coversInterest } = projectLoan(mortgage());
    expect(months).toHaveLength(312);
    expect(payoffDate).toBe('2052-12-01');
    expect(interestCents).toBe(326_864_37);
    expect(coversInterest).toBe(true);
    // Every cent paid is interest or off the balance.
    expect(months.reduce((sum, month) => sum + month.principalCents + month.extraCents, 0)).toBe(304_190_51);
  });

  it('ends sooner, for less interest, with $250 more a month', () => {
    const { months, interestCents } = projectLoan(mortgage({ paymentCents: 2_272_62 }));
    expect(months).toHaveLength(239);
    expect(interestCents).toBe(238_954_16);
  });

  it('makes the last payment only what is left', () => {
    const { months } = projectLoan(flat(250_00, 100_00));
    expect(months.map((month) => month.principalCents)).toEqual([100_00, 100_00, 50_00]);
  });

  // A payment rounded to the cent leaves a few dollars after a long term.
  it('puts a small rest on the last payment, not in a month of its own', () => {
    for (const months of [60, 120, 180, 240, 300, 360]) {
      const paymentCents = levelPaymentCents(250_000_00, 6.875, months);
      const projection = projectLoan(mortgage({ owedCents: 250_000_00, paymentCents, rates: [{ effective_date: '2026-01-01', rate: 6.875 }] }));
      expect(projection.months, String(months)).toHaveLength(months);
    }
    expect(projectLoan(flat(203_00, 100_00)).months.map((month) => month.principalCents)).toEqual([100_00, 100_00, 3_00]);
    expect(projectLoan(flat(201_00, 100_00)).months.map((month) => month.principalCents)).toEqual([100_00, 101_00]);
  });

  it('counts a one-time payment once, with the first payment due on or after its day', () => {
    const { months } = projectLoan(flat(1_000_00, 100_00, { oneTime: { date: '2027-02-16', cents: 300_00 } }));
    expect(months.map((month) => month.extraCents)).toEqual([0, 0, 300_00, 0, 0, 0, 0]);
    // One dated before the next payment goes with it.
    expect(projectLoan(flat(1_000_00, 100_00, { oneTime: { date: '2027-01-02', cents: 300_00 } })).months[0]?.extraCents).toBe(300_00);
  });

  it('counts a yearly payment in its month each year, and never more than is owed', () => {
    const { months, payoffDate } = projectLoan(flat(2_100_00, 100_00, { yearly: { month: 3, cents: 500_00 } }));
    expect(months.filter((month) => month.extraCents > 0).map((month) => [month.date, month.extraCents])).toEqual([['2027-03-15', 500_00], ['2028-03-15', 100_00]]);
    expect(payoffDate).toBe('2028-03-15');
    expect(months.at(-1)?.owedCents).toBe(0);
  });

  it('is never paid off when the payment doesn’t cover the interest', () => {
    const { payoffDate, interestCents, coversInterest } = projectLoan(mortgage({ paymentCents: 1_600_00 }));
    expect({ payoffDate, interestCents, coversInterest }).toEqual({ payoffDate: null, interestCents: null, coversInterest: false });
    // Exactly the interest: it stays as it is.
    expect(projectLoan({ ...flat(1_200_00, 10_00), rates: [{ effective_date: '2026-01-01', rate: 10 }] }).coversInterest).toBe(false);
  });

  it('charges each month at the rate that has started', () => {
    const rates = [{ effective_date: '2026-01-01', rate: 12 }, { effective_date: '2027-02-01', rate: 0 }];
    expect(projectLoan(flat(1_000_00, 510_00, { rates })).months.map((month) => month.interestCents)).toEqual([10_00, 0]);
    expect(loanRateOn(rates, '2025-01-01')).toBe(12);
    expect(loanRateOn([], '2025-01-01')).toBe(0);
  });

  it('owes nothing, and pays nothing, once paid off', () => {
    expect(projectLoan(flat(0, 100_00))).toEqual({ months: [], payoffDate: null, interestCents: 0, coversInterest: true });
  });

  it('keeps a due day of the 31st through the short months', () => {
    expect([0, 1, 2, 3].map((index) => loanPaymentDay('2027-01-31', index))).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    // The next payment falls in a short month: the bill's own day is still the 31st.
    expect(projectLoan(flat(300_00, 100_00, { nextPayment: '2027-02-28', dueDay: 31 })).months.map((month) => month.date)).toEqual(['2027-02-28', '2027-03-31', '2027-04-30']);
  });
});

describe('paymentToPayOffBy', () => {
  it('is the smallest payment that makes the date', () => {
    const payment = paymentToPayOffBy(mortgage(), '2042-01-01') ?? 0;
    expect(projectLoan(mortgage({ paymentCents: payment })).payoffDate! <= '2042-01-01').toBe(true);
    expect(projectLoan(mortgage({ paymentCents: payment - 1 }), { exact: true }).payoffDate! > '2042-01-01').toBe(true);
  });

  it('is all of it, with its interest, for the next payment, and nothing before then', () => {
    expect(paymentToPayOffBy(mortgage(), '2027-01-01')).toBe(304_190_51 + 1_647_70);
    expect(paymentToPayOffBy(mortgage(), '2026-12-31')).toBeNull();
  });
});

describe('refinanceLoan', () => {
  it('breaks even once the lower payment has paid the costs back', () => {
    const offer = refinanceLoan(mortgage(), { rate: 5.25, termMonths: 360, costsCents: 6_000_00 });
    expect(offer.paymentCents).toBe(levelPaymentCents(304_190_51, 5.25, 360));
    const saved = 2_022_62 - offer.paymentCents;
    expect(offer.breakEvenMonths).toBe(Math.ceil(6_000_00 / saved));
    expect(offer.savesCents).toBe(326_864_37 - (offer.interestCents ?? 0) - 6_000_00);
  });

  it('has no break-even when the payment goes up, though it may save interest', () => {
    const offer = refinanceLoan(mortgage(), { rate: 5.25, termMonths: 180, costsCents: 6_000_00 });
    expect(offer.breakEvenMonths).toBeNull();
    expect(offer.savesCents).toBeGreaterThan(0);
  });

  it('ends with its term', () => {
    for (const termMonths of [60, 120, 180, 240, 360]) {
      expect(refinanceLoan(mortgage(), { rate: 5.25, termMonths, costsCents: 0 }).payoffDate, String(termMonths)).toBe(loanPaymentDay('2027-01-01', termMonths - 1));
    }
  });
});

describe('milestones and years', () => {
  it('reaches a milestone at exactly its share', () => {
    expect([1_000_00, 750_01, 750_00, 500_00, 1, 0].map((owed) => loanMilestone(1_000_00, owed))).toEqual([0, 0, 25, 50, 75, 100]);
  });

  it('dates the ones ahead from the projection', () => {
    const { months } = projectLoan(flat(700_00, 100_00));
    expect(loanMilestones(1_000_00, 700_00, months)).toEqual([
      { percent: 25, reached: true, date: null },
      { percent: 50, reached: false, date: '2027-02-15' },
      { percent: 75, reached: false, date: '2027-05-15' },
      { percent: 100, reached: false, date: '2027-07-15' },
    ]);
  });

  it('adds each year’s interest and principal up to the whole loan’s', () => {
    const { months, interestCents } = projectLoan(mortgage());
    const years = loanYears(months);
    expect(years[0]?.year).toBe('2027');
    expect(years).toHaveLength(26);
    expect(years.reduce((sum, year) => sum + year.interestCents, 0)).toBe(interestCents);
    expect(years.reduce((sum, year) => sum + year.principalCents, 0)).toBe(304_190_51);
  });
});

describe('planLoanPayoffs', () => {
  const car = { uuid: 'car', owedCents: 18_420_00, paymentCents: 615_00, nextPayment: '2027-01-05', rates: [{ effective_date: '2025-01-01', rate: 5.4 }] };
  const student = { uuid: 'student', owedCents: 9_850_00, paymentCents: 280_00, nextPayment: '2027-01-20', rates: [{ effective_date: '2020-01-01', rate: 4.5 }] };

  it('puts the extra on the highest rate, or on the smallest balance', () => {
    const avalanche = planLoanPayoffs([car, student], 200_00, 'avalanche');
    const snowball = planLoanPayoffs([car, student], 200_00, 'snowball');
    expect(avalanche.loans.map((loan) => loan.uuid)).toEqual(['car', 'student']);
    expect(snowball.loans.map((loan) => loan.uuid)).toEqual(['student', 'car']);
    expect(avalanche.interestCents!).toBeLessThan(snowball.interestCents!);
    const alone = [car, student].reduce((sum, loan) => sum + projectLoan(loan).interestCents!, 0);
    expect(snowball.interestCents!).toBeLessThan(alone);
  });

  it('gives a paid-off loan’s payment to the next one, even with no extra', () => {
    const plan = planLoanPayoffs([car, student], 0, 'avalanche');
    expect(projectLoan(car).payoffDate).toBe('2029-09-05');
    expect(projectLoan(student).payoffDate).toBe('2030-02-20');
    expect(plan.loans[0]).toEqual({ uuid: 'car', payoffDate: '2029-09-05' });
    expect(plan.debtFreeDate! < '2030-02-20').toBe(true);
  });

  it('pays the cents it is given, no more and no fewer', () => {
    const plan = planLoanPayoffs([{ ...car, owedCents: 900_00, paymentCents: 100_00, rates: [] }, { ...student, owedCents: 300_00, paymentCents: 100_00, rates: [] }], 100_00, 'snowball');
    // 300 a month in all, 1,200 owed: four months, whatever the order.
    expect(plan).toEqual({
      loans: [{ uuid: 'student', payoffDate: '2027-02-20' }, { uuid: 'car', payoffDate: '2027-04-05' }],
      debtFreeDate: '2027-04-05',
      interestCents: 0,
    });
  });

  it('is each loan’s own projection for one loan and no extra', () => {
    for (const loan of [car, student, { ...mortgage(), uuid: 'mortgage' }]) {
      const alone = projectLoan(loan);
      expect(planLoanPayoffs([loan], 0, 'avalanche')).toMatchObject({ debtFreeDate: alone.payoffDate, interestCents: alone.interestCents });
    }
  });

  it('has no debt-free date when one loan is never paid off, and an empty plan for none', () => {
    const runaway = { ...car, uuid: 'runaway', paymentCents: 10_00 };
    expect(planLoanPayoffs([runaway], 0, 'avalanche')).toMatchObject({ debtFreeDate: null, interestCents: null });
    expect(planLoanPayoffs([], 100_00, 'snowball')).toEqual({ loans: [], debtFreeDate: null, interestCents: 0 });
  });
});

describe('loanTermsOf', () => {
  const plan = { uuid: '', name: 'Faster', in_use: true, monthly_payment: 700, one_time_amount: 500, one_time_date: '2027-03-01', yearly_amount: 100, yearly_month: 12 };
  const bill = { uuid: '', name: 'Car', monthly_amount: 700, next_payment_date: '2027-01-31', due_day: 31, archived: false };
  const loan = { owed: 1000.5, escrow_amount: 50, rates: [{ effective_date: '2026-01-01', rate: 5 }], bill, plans: [plan] };

  it('takes the escrow off the bill’s payment, and the payments on top from the plan in use', () => {
    expect(loanTermsOf(loan, '2026-12-23')).toMatchObject({
      owedCents: 1_000_50, paymentCents: 650_00, nextPayment: '2027-01-31', dueDay: 31,
      oneTime: { date: '2027-03-01', cents: 500_00 }, yearly: { month: 12, cents: 100_00 },
    });
  });

  it('leaves out a one-time payment whose day has passed: the balance has it', () => {
    expect(loanTermsOf(loan, '2027-03-02')?.oneTime).toBeNull();
  });

  it('has no terms without a bill, or a balance', () => {
    expect(loanTermsOf({ ...loan, bill: null }, '2026-12-23')).toBeNull();
    expect(loanTermsOf({ ...loan, owed: null }, '2026-12-23')).toBeNull();
  });
});
