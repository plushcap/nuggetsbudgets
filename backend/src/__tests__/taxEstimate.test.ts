import { describe, expect, it } from 'vitest';
import { estimateTax, estimateYears, supplementalWithholding, type TaxEstimateInput } from '@nuggets/shared';

/** The tax estimate (@nuggets/shared taxEstimate.ts), each figure worked out by hand from the year's published brackets and rules. Made-up households. */

const $ = (dollars: number) => Math.round(dollars * 100);
const input = (overrides: Partial<TaxEstimateInput> = {}): TaxEstimateInput => ({
  year: 2026,
  status: 'married',
  filers_65: 0,
  children: 0,
  state: null,
  state_rate_percent: null,
  jobs: [],
  other_wages: 0,
  interest: 0,
  dividends: 0,
  qualified_dividends: 0,
  short_term_gains: 0,
  long_term_gains: 0,
  other_income: 0,
  adjustments: 0,
  mortgage_interest: 0,
  property_taxes: 0,
  charitable_gifts: 0,
  other_itemized: 0,
  federal_credits: 0,
  state_subtractions: 0,
  state_credits: 0,
  federal_withheld: 0,
  state_withheld: 0,
  federal_payments: 0,
  federal_late_payments: 0,
  state_payments: 0,
  state_paid_in_year: 0,
  prior_year_tax: null,
  prior_year_agi: null,
  ...overrides,
});
const wages = (dollars: number) => [{ wages: $(dollars), medicare_wages: $(dollars) }];

describe('estimateTax', () => {
  it('taxes a joint return’s wages by the brackets, over the standard deduction', () => {
    const tax = estimateTax(input({ jobs: wages(150_000), federal_withheld: $(16_000) }));
    // 150,000 − 32,200 = 117,800: 10% of 24,800, 12% of the next 76,000, 22% of the last 17,000.
    expect(tax).toMatchObject({ agi: $(150_000), taxable_income: $(117_800), income_tax: $(15_340), total_tax: $(15_340), refund: $(660), marginal_rate_percent: 22 });
    expect(tax.deduction).toMatchObject({ kind: 'standard', amount: $(32_200) });
  });

  it('itemizes when it comes to more, with state tax to its cap and gifts over 0.5% of income', () => {
    const tax = estimateTax(input({ jobs: wages(200_000), state_withheld: $(10_000), property_taxes: $(8_000), mortgage_interest: $(20_000), charitable_gifts: $(3_000) }));
    expect(tax.deduction).toMatchObject({ kind: 'itemized', state_and_local: $(18_000), charity: $(2_000), itemized: $(40_000), amount: $(40_000) });
    const capped = estimateTax(input({ jobs: wages(300_000), state_withheld: $(40_000), property_taxes: $(20_000) }));
    expect(capped.deduction).toMatchObject({ state_and_local: $(40_400), state_and_local_paid: $(60_000) });
    // Sent after the year: toward its state tax, deducted in the next.
    const late = estimateTax(input({ jobs: wages(200_000), state: 'SC', state_withheld: $(5_000), state_payments: $(3_000), state_paid_in_year: $(1_000) }));
    expect(late).toMatchObject({ deduction: { state_and_local_paid: $(6_000) }, state: { paid: $(8_000) } });
    // $100,000 over the threshold takes 30% of it off the cap.
    expect(estimateTax(input({ jobs: wages(605_000), state_withheld: $(40_000) })).deduction.state_and_local).toBe($(10_400));
  });

  it('taxes qualified dividends and long-term gains at their own rates, and limits a net loss', () => {
    const gains = estimateTax(input({ jobs: wages(150_000), dividends: $(5_000), qualified_dividends: $(4_000), long_term_gains: $(6_000) }));
    // The $10,000 at 15%; the $1,000 of ordinary dividends at 22%.
    expect(gains).toMatchObject({ gains_tax: $(1_500), income_tax: $(15_560), net_gains: $(6_000) });
    expect(estimateTax(input({ jobs: wages(150_000), long_term_gains: $(-9_000), short_term_gains: $(1_000) })).net_gains).toBe($(-3_000));
  });

  it('takes the child credit off, less $50 for each $1,000 over $400,000', () => {
    expect(estimateTax(input({ jobs: wages(150_000), children: 2 }))).toMatchObject({ child_credit: $(4_400), total_tax: $(10_940) });
    expect(estimateTax(input({ jobs: wages(410_500), children: 1 })).child_credit).toBe($(2_200 - 11 * 50));
    expect(estimateTax(input({ year: 2027, jobs: wages(150_000), children: 1 })).child_credit).toBe($(2_300));
    // Never below no tax.
    expect(estimateTax(input({ jobs: wages(40_000), children: 3 })).total_tax).toBe(0);
  });

  it('adds the additional Medicare tax over the couple’s line, and counts what one employer held back over $200,000', () => {
    const tax = estimateTax(input({ jobs: [...wages(260_000), ...wages(40_000)] }));
    expect(tax.additional_medicare_tax).toBe($(450)); // 0.9% of 50,000
    expect(tax.paid).toBe($(540)); // 0.9% of 60,000
  });

  it('adds 3.8% on investment income over the line', () => {
    expect(estimateTax(input({ jobs: wages(245_000), interest: $(10_000) })).investment_tax).toBe($(190));
  });

  it('works out South Carolina’s tax from federal income, without its own deduction where income is high', () => {
    const tax = estimateTax(input({ jobs: wages(200_000), state: 'SC', state_withheld: $(9_000) }));
    // 5.21% of 200,000 less 966: 1.99% counts to 30,000.
    expect(tax.state).toMatchObject({ method: 'rules', deduction: 0, taxable_income: $(200_000), total_tax: $(9_454), refund: $(-454) });
    const less = estimateTax(input({ jobs: wages(80_000), state: 'SC' }));
    expect(less.state).toMatchObject({ deduction: $(30_000), taxable_income: $(50_000), total_tax: $(1_639) });
  });

  it('uses a typed rate for a state it has no rules for, none for one without the tax, and nothing without either', () => {
    expect(estimateTax(input({ jobs: wages(150_000), state: 'NC', state_rate_percent: 4 })).state).toMatchObject({ method: 'rate', total_tax: $(4_712) });
    expect(estimateTax(input({ jobs: wages(150_000), state: 'TX' })).state).toMatchObject({ method: 'no_tax', total_tax: 0 });
    expect(estimateTax(input({ jobs: wages(150_000), state: 'NC' })).state).toMatchObject({ method: 'none', refund: 0 });
  });

  it('checks the underpayment penalty by 90% of this year’s tax or last year’s', () => {
    const jobs = wages(150_000); // $15,340 of tax
    const check = (paid: number, tax: number | null, agi: number | null) => estimateTax(input({ jobs, federal_withheld: $(paid), prior_year_tax: tax === null ? null : $(tax), prior_year_agi: agi === null ? null : $(agi) })).underpayment;
    expect(check(14_500, null, null)).toMatchObject({ status: 'safe', needed: null });
    expect(check(12_000, null, null)).toMatchObject({ status: 'unknown', needed: $(13_806) });
    expect(check(12_000, 11_500, 140_000)).toMatchObject({ status: 'safe', needed: $(11_500) });
    expect(check(12_000, 11_500, 160_000)).toMatchObject({ status: 'short', needed: $(12_650) });
    // Under $1,000 left counts what was withheld, not what was sent in: $1,840 is left here.
    const sent = estimateTax(input({ jobs, federal_withheld: $(13_500), federal_payments: $(1_200), prior_year_tax: $(50_000), prior_year_agi: $(400_000) }));
    expect(sent.underpayment).toEqual({ status: 'safe', needed: $(13_806), paid: $(14_700) });
    const short = estimateTax(input({ jobs: wages(82_400), federal_payments: $(4_800), prior_year_tax: $(20_000), prior_year_agi: $(200_000) }));
    // $5,528 of tax, $4,800 of it sent: 90% is $4,975.
    expect(short).toMatchObject({ total_tax: $(5_528), underpayment: { status: 'short', needed: $(4_975.2), paid: $(4_800) } });
    // Sent with an extension: toward the tax, but after the year the check is of.
    const late = estimateTax(input({ jobs, federal_withheld: $(12_000), federal_late_payments: $(5_000) }));
    expect(late).toMatchObject({ paid: $(17_000), underpayment: { status: 'unknown', needed: $(13_806) } });
  });
});

it('withholds 22% of a vest, and 37% of a year’s over $1 million', () => {
  expect(supplementalWithholding($(10_000))).toBe($(2_200));
  expect(supplementalWithholding($(100_000), $(950_000))).toBe($(11_000 + 18_500));
  expect(supplementalWithholding($(1_000), $(2_000_000))).toBe($(370));
});

it('estimates last year until it is filed or its extension has run out, and the year after', () => {
  expect(estimateYears('2026-12-26', [])).toEqual([2026, 2027]);
  expect(estimateYears('2027-02-01', [])).toEqual([2026, 2027]);
  expect(estimateYears('2027-04-02', [2026])).toEqual([2027, 2028]);
  expect(estimateYears('2027-10-16', [])).toEqual([2027, 2028]);
});
