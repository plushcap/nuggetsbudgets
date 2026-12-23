import { describe, expect, it } from 'vitest';
import { loanTermsOf, projectLoan } from '@nuggets/shared';
import { loan } from '../../test/loanFixtures';
import { historyPoints, isOwedOn, loanTotals, paymentOfPlan, payoffDifference, planOfTried, presentPayment, projectionPoints, rateText, sameTried } from '../loans';

const plan = { uuid: '0190a000-0000-7000-8000-000000000001', name: 'Faster', in_use: true, monthly_payment: 2000, one_time_amount: 500, one_time_date: '2027-03-01', yearly_amount: null, yearly_month: null };

describe('historyPoints', () => {
  it('keeps the last balance of each month', () => {
    expect(historyPoints([{ date: '2026-10-31', owed: 300 }, { date: '2026-11-01', owed: 290 }, { date: '2026-11-15', owed: 200 }])).toEqual([
      { x: 'Oct 2026', y: 300 },
      { x: 'Nov 2026', y: 200 },
    ]);
  });
});

describe('projectionPoints', () => {
  const small = loan({ owed: 1000, escrow_amount: 0, rates: [{ effective_date: '2020-01-01', rate: 0 }], bill: { ...loan().bill!, monthly_amount: 400 } });

  it('starts at what is owed today and ends at 0, a point a month', () => {
    const months = projectLoan(loanTermsOf(small, '2026-11-15')!).months;
    expect(projectionPoints('2026-11-15', 1000, months)).toEqual([
      { x: 'Nov 2026', y: 1000 },
      { x: 'Dec 2026', y: 600 },
      { x: 'Jan 2027', y: 200 },
      { x: 'Feb 2027', y: 0 },
    ]);
  });

  it('is today’s point alone with nothing to project', () => {
    expect(projectionPoints('2026-11-15', 1000, [])).toEqual([{ x: 'Nov 2026', y: 1000 }]);
  });
});

describe('the calculator’s payment', () => {
  it('starts from the bill, with the extras of the plan in use', () => {
    expect(presentPayment(loan())).toMatchObject({ monthly: 1700, oneTimeAmount: 0, yearlyAmount: 0 });
    expect(presentPayment(loan({ plans: [plan] }))).toMatchObject({ monthly: 2000, oneTimeAmount: 500, oneTimeDate: '2027-03-01' });
  });

  it('counts a one-time payment only once it has its day', () => {
    const tried = { ...paymentOfPlan(loan(), null), oneTimeAmount: 500 };
    expect(planOfTried(tried)).toMatchObject({ one_time_amount: null, one_time_date: null });
    expect(sameTried(tried, presentPayment(loan()))).toBe(true);
    expect(planOfTried({ ...tried, oneTimeDate: '2027-01-05' })).toMatchObject({ one_time_amount: 500, one_time_date: '2027-01-05' });
  });
});

describe('payoffDifference', () => {
  it('says how much sooner or later, and nothing for the same month or no payoff', () => {
    expect(payoffDifference('2030-05-01', '2029-01-20')).toBe('1 year 4 months sooner');
    expect(payoffDifference('2030-05-01', '2030-07-01')).toBe('2 months later');
    expect(payoffDifference('2030-05-01', '2030-05-28')).toBeNull();
    expect(payoffDifference(null, '2030-05-28')).toBeNull();
  });
});

describe('loanTotals', () => {
  it('adds the loans still owed, and names the last payoff', () => {
    const car = loan({ owed: 0.1, bill: { ...loan().bill!, monthly_amount: 0.2 }, outlook: { ...loan().outlook!, payoff_date: '2027-01-01' } });
    const gone = loan({ paid_off: true, owed: 0, outlook: null });
    const put = loan({ status: 'archived' });
    expect(loanTotals([loan(), car, gone, put].filter(isOwedOn))).toEqual({ owed: 200000.1, monthly: 1700.2, debtFreeBy: '2044-08-01' });
  });

  it('has no debt-free day while one loan has none, whatever its place, and no total while one balance is unknown', () => {
    const noBill = loan({ bill: null, outlook: null });
    expect(loanTotals([noBill, loan()]).debtFreeBy).toBeNull();
    expect(loanTotals([loan(), noBill]).debtFreeBy).toBeNull();
    expect(loanTotals([loan(), loan({ owed: null })]).owed).toBeNull();
  });
});

it('writes a rate to 3 decimals at most', () => {
  expect(rateText(6.125)).toBe('6.125%');
  expect(rateText(5)).toBe('5%');
});
