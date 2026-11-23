import { describe, expect, it } from 'vitest';
import { depositParts, expectedYearly, namedSource, ordinaryContribution } from '../depositSplit.js';

/**
 * A workplace deposit's split: first into the member's part and the employer's, in proportion to
 * what each pays in a year by the base plan's settings, then the member's by their split and the
 * employer's by its treatment. Made-up figures.
 */

describe('expectedYearly', () => {
  it('reads the member’s amount, the employer’s and a match on the salary', () => {
    // 6% of 100,000 = 6,000; the match is 50% of it up to 4% of the salary (4,000): 2,000, plus 1,000 fixed.
    expect(
      expectedYearly({ annual_contribution: '0.00', contribution_percent: '6', annual_employer_contribution: '1000.00', employer_match_percent: '50', employer_match_limit_percent: '4', employer_contribution_treatment: 'traditional' }, 10_000_000),
    ).toEqual({ memberCents: 600_000, employerCents: 300_000, employerTreatment: 'traditional' });
    expect(
      expectedYearly({ annual_contribution: '23000.00', contribution_percent: null, annual_employer_contribution: '0.00', employer_match_percent: null, employer_match_limit_percent: null, employer_contribution_treatment: 'roth' }, null),
    ).toEqual({ memberCents: 2_300_000, employerCents: 0, employerTreatment: 'roth' });
  });

  it('can’t say without the salary a percent or a match reads', () => {
    expect(
      expectedYearly({ annual_contribution: '0.00', contribution_percent: '6', annual_employer_contribution: '0.00', employer_match_percent: null, employer_match_limit_percent: null, employer_contribution_treatment: 'traditional' }, null),
    ).toBeNull();
    expect(
      expectedYearly({ annual_contribution: '5000.00', contribution_percent: null, annual_employer_contribution: '0.00', employer_match_percent: '100', employer_match_limit_percent: '3', employer_contribution_treatment: 'traditional' }, null),
    ).toBeNull();
  });
});

describe('depositParts', () => {
  it('splits the member’s part by their split and the employer’s pre-tax match as the employer’s', () => {
    // The member pays 6,000 a year all Roth, the employer 3,000 pre-tax: a 900 deposit is 600 Roth and 300 the employer's.
    const result = depositParts(90_000, [['roth', 1]], { memberCents: 600_000, employerCents: 300_000, employerTreatment: 'traditional' });
    expect(result).toEqual({ parts: [['roth', 60_000], ['employer', 30_000]], confirm: false });
  });

  it('puts an employer’s Roth money with the member’s Roth part', () => {
    const result = depositParts(100_000, [['pre_tax', 0.5], ['roth', 0.5]], { memberCents: 800_000, employerCents: 200_000, employerTreatment: 'roth' });
    expect(result.parts).toEqual([['pre_tax', 40_000], ['roth', 60_000]]);
    expect(result.confirm).toBe(false);
  });

  it('without plan settings, splits the whole by the member’s split and asks to confirm', () => {
    expect(depositParts(50_000, [['roth', 1]], null)).toEqual({ parts: [['roth', 50_000]], confirm: true });
    expect(depositParts(50_000, [['roth', 1]], { memberCents: 0, employerCents: 0, employerTreatment: 'traditional' })).toEqual({ parts: [['roth', 50_000]], confirm: true });
  });

  it('adds up to the deposit to the cent', () => {
    const { parts } = depositParts(10_001, [['pre_tax', 0.75], ['roth', 0.25]], { memberCents: 333_333, employerCents: 111_111, employerTreatment: 'traditional' });
    expect(parts.reduce((sum, [, cents]) => sum + cents, 0)).toBe(10_001);
  });
});

describe('which deposits the plan’s split may tag, and the source a description names', () => {
  const deposit = (description: string, over: Partial<Parameters<typeof ordinaryContribution>[0]> = {}) => ({
    type: 'income',
    counterpart_account_id: null,
    description,
    import_description: null,
    ...over,
  });

  it('takes a description that says contribution, and nothing else', () => {
    for (const d of ['Payroll Contribution', 'PAYROLL CONTRIB', 'Salary Deferral', 'Employer Match', 'ER Profit Sharing', 'Safe Harbor Nonelective', 'Employer True-Up', 'EE PRE-TAX', 'Roth Deferral']) {
      expect(ordinaryContribution(deposit(d)), d).toBe(true);
    }
    for (const d of [
      'Earnings',
      'Investment Earnings',
      'Loan Repayment',
      'In-Plan Roth Conversion',
      'Transferred In',
      'TRANSFR IN',
      'TRNSFR FROM PLAN',
      'Roll-over',
      'Exchange In',
      'Fund Exchange',
      'Contribution Adjustment',
      'Contribution Reversal',
      'Recharacterization of contribution',
      'Forfeiture credit',
      'Contribution redeposit',
      'Matching gift contribution',
      'Appreciation',
      'Change in Market Value',
    ]) {
      expect(ordinaryContribution(deposit(d)), d).toBe(false);
    }
    expect(ordinaryContribution(deposit('Payroll Contribution', { counterpart_account_id: 7 }))).toBe(false);
    expect(ordinaryContribution(deposit('Payroll Contribution', { type: 'transfer' }))).toBe(false);
    // A savings move is a transfer here: money moved in, even unpaired.
    expect(ordinaryContribution(deposit('Payroll Contribution', { type: 'savings move' }))).toBe(false);
  });

  it('tags a description that names its source that source, the employer’s by where its money goes', () => {
    expect(namedSource(['Roth Deferral'], 'traditional')).toBe('roth');
    expect(namedSource(['After-Tax Contribution'], 'traditional')).toBe('after_tax');
    expect(namedSource(['after tax contrib'], 'traditional')).toBe('after_tax');
    expect(namedSource(['EE PRE-TAX'], 'traditional')).toBe('pre_tax');
    expect(namedSource(['Pretax deferral'], 'traditional')).toBe('pre_tax');
    expect(namedSource(['Employer Match'], 'traditional')).toBe('employer');
    expect(namedSource(['Employer Match'], 'roth')).toBe('roth');
    expect(namedSource(['ER Profit Sharing'], 'traditional')).toBe('employer');
    expect(namedSource(['Safe Harbor Nonelective'], 'traditional')).toBe('employer');
    expect(namedSource(['Employer True-Up'], 'traditional')).toBe('employer');
    // The employer's Roth money: the employer's, as its money goes.
    expect(namedSource(['Roth Employer Match'], 'traditional')).toBe('employer');
    // Nothing named, or two members' sources: the split.
    expect(namedSource(['Payroll Contribution'], 'traditional')).toBeNull();
    expect(namedSource(['Roth and Pre-tax Contribution'], 'traditional')).toBeNull();
  });
});
