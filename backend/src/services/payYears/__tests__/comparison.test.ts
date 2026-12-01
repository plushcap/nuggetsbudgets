import { describe, expect, it } from 'vitest';
import { payYearStatementSchema, ssaWageBase } from '@nuggets/shared';
import {
  COMPARED_BOXES,
  comparisonRows,
  employerAnswer,
  employerStatement,
  issueCount,
  rowChanges,
  yearStatement,
  type EmployerFigures,
  type StubFigures,
  type W2Figures,
} from '../comparison.js';

/**
 * The pay year comparison's rules on their own (no database): each row's two sides from an
 * employer's stub and W-2 figures, box 3's cap, the broad totals, the pay and its source, the
 * checks, and what two summaries differ in. Made-up figures, in cents.
 */

const ACME = { uuid: '019a3b2c-1d2e-7f00-8a00-000000000001', name: 'Acme Corp' };
const SIDE = { uuid: '019a3b2c-1d2e-7f00-8a00-000000000002', name: 'Side Gig LLC' };

const stubs = (overrides: Partial<StubFigures> = {}): StubFigures => ({
  paycheckCount: 2,
  grossCents: 20_000_000,
  preTaxCents: -2_940_000,
  preTaxRetirementCents: -2_000_000,
  byCountsAs: {
    federal_income_tax: { cents: -3_000_000, count: 2 },
    social_security_tax: { cents: -1_240_000, count: 2 },
    medicare_tax: { cents: -290_000, count: 2 },
    state_income_tax: { cents: -800_000, count: 2 },
    local_income_tax: { cents: -100_000, count: 2 },
    pretax_retirement_deferral: { cents: -2_000_000, count: 2 },
    roth_retirement_deferral: { cents: -400_000, count: 2 },
    hsa_contribution: { cents: -200_000, count: 2 },
    employer_hsa_contribution: { cents: 100_000, count: 2 },
    dependent_care_fsa_contribution: { cents: -500_000, count: 2 },
  },
  ...overrides,
});

const w2 = (overrides: Partial<W2Figures> = {}): W2Figures => ({
  w2Count: 1,
  boxes: {
    wages: 17_060_000,
    federal_income_tax: 3_100_000,
    social_security_wages: 16_860_000,
    social_security_tax: 1_240_000,
    medicare_wages: 19_060_000,
    medicare_tax: 290_000,
    dependent_care_benefits: 500_000,
  },
  box12: { D: 2_000_000, AA: 400_000, W: 300_000, DD: 240_000 },
  stateIncomeTaxCents: 800_000,
  localIncomeTaxCents: 100_000,
  ...overrides,
});

const rowsByKey = (figures: EmployerFigures, year = 2024) => Object.fromEntries(comparisonRows(figures, year).map((row) => [row.key, row]));

describe('the pay year comparison', () => {
  it('compares every box with what the stubs make of it, negating the deductions', () => {
    const rows = rowsByKey({ employer: ACME, stubs: stubs(), w2: w2() });
    // 200,000 gross less 29,400 pre-tax (the deferrals, the HSA, the dependent care FSA, the premiums).
    expect(rows.box_1).toEqual({ key: 'box_1', w2_cents: 17_060_000, stub_cents: 17_060_000, difference_cents: 0, capped_at_cents: null });
    expect(rows.box_2).toMatchObject({ w2_cents: 3_100_000, stub_cents: 3_000_000, difference_cents: 100_000 });
    expect(rows.box_4).toMatchObject({ w2_cents: 1_240_000, stub_cents: 1_240_000, difference_cents: 0 });
    // Box 5: the pre-tax lines but the 401(k) deferrals, uncapped.
    expect(rows.box_5).toMatchObject({ w2_cents: 19_060_000, stub_cents: 19_060_000, difference_cents: 0 });
    expect(rows.box_6).toMatchObject({ stub_cents: 290_000, difference_cents: 0 });
    expect(rows.box_10).toMatchObject({ w2_cents: 500_000, stub_cents: 500_000 });
    expect(rows.box_12_deferrals).toMatchObject({ w2_cents: 2_000_000, stub_cents: 2_000_000 });
    expect(rows.box_12_roth).toMatchObject({ w2_cents: 400_000, stub_cents: 400_000 });
    // The employee's HSA and the employer's both go in code W.
    expect(rows.box_12_hsa).toMatchObject({ w2_cents: 300_000, stub_cents: 300_000, difference_cents: 0 });
    expect(rows.box_17).toMatchObject({ w2_cents: 800_000, stub_cents: 800_000 });
    expect(rows.box_19).toMatchObject({ w2_cents: 100_000, stub_cents: 100_000 });
    // No broad lines on these stubs: no "all kinds" rows.
    expect(rows.income_tax_all).toBeUndefined();
    expect(rows.payroll_tax_all).toBeUndefined();
  });

  it('caps box 3’s stubs at the year’s Social Security wage base, and says so', () => {
    const rows = rowsByKey({ employer: ACME, stubs: stubs(), w2: w2() });
    expect(ssaWageBase(2024)).toBe(168_600);
    expect(rows.box_3).toEqual({ key: 'box_3', w2_cents: 16_860_000, stub_cents: 16_860_000, difference_cents: 0, capped_at_cents: 16_860_000 });
    // Under the base, no cap.
    const small = rowsByKey({ employer: ACME, stubs: stubs({ grossCents: 5_000_000 }), w2: null });
    expect(small.box_3).toMatchObject({ stub_cents: 5_000_000 - 940_000, capped_at_cents: null, w2_cents: null, difference_cents: null });
  });

  it('adds the broad income and payroll tax lines up with the kinds, only where the stubs have them', () => {
    const broad = stubs({
      byCountsAs: {
        federal_income_tax: { cents: -40_000, count: 1 },
        income_tax: { cents: -60_000, count: 1 },
        payroll_tax: { cents: -38_250, count: 1 },
      },
      preTaxCents: 0,
      preTaxRetirementCents: 0,
      grossCents: 500_000,
    });
    const rows = rowsByKey({
      employer: SIDE,
      stubs: broad,
      w2: w2({
        boxes: { wages: 500_000, federal_income_tax: 100_000, social_security_wages: 500_000, social_security_tax: 31_000, medicare_wages: 500_000, medicare_tax: 7_250, dependent_care_benefits: 0 },
        box12: {},
        stateIncomeTaxCents: 0,
        localIncomeTaxCents: 0,
      }),
    });
    expect(rows.box_2).toMatchObject({ w2_cents: 100_000, stub_cents: 40_000, difference_cents: 60_000 });
    expect(rows.income_tax_all).toMatchObject({ w2_cents: 100_000, stub_cents: 100_000, difference_cents: 0 });
    expect(rows.box_4).toMatchObject({ w2_cents: 31_000, stub_cents: 0, difference_cents: 31_000 });
    expect(rows.payroll_tax_all).toMatchObject({ w2_cents: 38_250, stub_cents: 38_250, difference_cents: 0 });
    // Both sides zero: left out.
    expect(rows.box_10).toBeUndefined();
    expect(rows.box_12_roth).toBeUndefined();
  });

  it('lets an “all kinds” row speak for its family: the kinds’ own rows stay, with a note, and raise no difference', () => {
    // Some federal income tax of its kind; the rest of the income tax, and all the payroll tax, under the broad values.
    const broad = stubs({
      paycheckCount: 1,
      grossCents: 500_000,
      preTaxCents: 0,
      preTaxRetirementCents: 0,
      byCountsAs: {
        federal_income_tax: { cents: -40_000, count: 1 },
        income_tax: { cents: -60_000, count: 1 },
        payroll_tax: { cents: -38_250, count: 1 },
      },
    });
    const sideW2 = w2({
      boxes: { wages: 500_000, federal_income_tax: 100_000, social_security_wages: 500_000, social_security_tax: 31_000, medicare_wages: 500_000, medicare_tax: 7_250, dependent_care_benefits: 0 },
      box12: {},
      stateIncomeTaxCents: 0,
      localIncomeTaxCents: 0,
    });
    const statement = yearStatement({ taxYear: 2024, yearEnded: true, ssaMedicareCents: null, employers: [{ employer: SIDE, stubs: broad, w2: sideW2 }] });
    const [side] = statement.employers;
    // Boxes 2, 4 and 6 differ on their own; their "all kinds" rows agree.
    expect(side.rows.filter((row) => row.difference_cents !== 0).map((row) => row.key)).toEqual(['box_2', 'box_4', 'box_6']);
    expect(statement.checks.map((c) => c.kind)).toEqual(['year_ended']);
    expect(issueCount(statement.checks)).toBe(0);
    // The rows stay, and say which "all kinds" row speaks for them.
    const notes = Object.fromEntries(employerAnswer(side).rows.map((row) => [row.key, row.note]));
    expect(notes).toEqual({
      box_1: null,
      box_2: 'Some of this employer’s income tax is filed as “any kind”: see Income tax, all kinds.',
      box_3: null,
      box_4: 'Some of this employer’s payroll tax is filed as “any kind”: see Payroll tax, all kinds.',
      box_5: null,
      box_6: 'Some of this employer’s payroll tax is filed as “any kind”: see Payroll tax, all kinds.',
      income_tax_all: null,
      payroll_tax_all: null,
    });
    // Without the broad lines, no "all kinds" rows and no notes.
    expect(employerAnswer(employerStatement({ employer: ACME, stubs: stubs(), w2: w2() }, 2024)).rows.every((row) => row.key === 'box_3' || row.note === null)).toBe(true);
  });

  it('still flags an “all kinds” row that differs, and the kinds of a family with no broad lines', () => {
    // Broad income tax lines short of boxes 2 and 17 together; the payroll tax all of its kinds, Medicare short.
    const short = stubs({
      paycheckCount: 1,
      grossCents: 500_000,
      preTaxCents: 0,
      preTaxRetirementCents: 0,
      byCountsAs: {
        income_tax: { cents: -90_000, count: 1 },
        social_security_tax: { cents: -31_000, count: 1 },
        medicare_tax: { cents: -7_000, count: 1 },
      },
    });
    const sideW2 = w2({
      boxes: { wages: 500_000, federal_income_tax: 100_000, social_security_wages: 500_000, social_security_tax: 31_000, medicare_wages: 500_000, medicare_tax: 7_250, dependent_care_benefits: 0 },
      box12: {},
      stateIncomeTaxCents: 20_000,
      localIncomeTaxCents: 0,
    });
    const statement = yearStatement({ taxYear: 2024, yearEnded: true, ssaMedicareCents: null, employers: [{ employer: SIDE, stubs: short, w2: sideW2 }] });
    expect(statement.checks.filter((c) => c.kind === 'box_difference').map((c) => [c.row_key, c.w2_cents, c.compared_cents, c.difference_cents])).toEqual([
      ['box_6', 7_250, 7_000, 250],
      ['income_tax_all', 120_000, 90_000, 30_000],
    ]);
    // Boxes 2 and 17 differ on their own (nothing of their kinds on the stubs), but their "all kinds" row speaks for them.
    expect(statement.employers[0].rows.filter((row) => ['box_2', 'box_17'].includes(row.key)).map((row) => row.difference_cents)).toEqual([100_000, 20_000]);
  });

  it('keeps an “all kinds” row that nets to zero on both sides, so the kinds it speaks for aren’t flagged', () => {
    // A FICA-exempt student: one stub withheld Social Security and Medicare, a later one refunded
    // both under the broad payroll tax. The W-2 reports neither.
    const refunded = stubs({
      paycheckCount: 2,
      grossCents: 200_000,
      preTaxCents: 0,
      preTaxRetirementCents: 0,
      byCountsAs: {
        social_security_tax: { cents: -6_200, count: 1 },
        medicare_tax: { cents: -1_450, count: 1 },
        payroll_tax: { cents: 7_650, count: 1 },
      },
    });
    const studentW2 = w2({
      boxes: { wages: 200_000, federal_income_tax: 0, social_security_wages: 0, social_security_tax: 0, medicare_wages: 0, medicare_tax: 0, dependent_care_benefits: 0 },
      box12: {},
      stateIncomeTaxCents: 0,
      localIncomeTaxCents: 0,
    });
    const statement = yearStatement({ taxYear: 2024, yearEnded: true, ssaMedicareCents: null, employers: [{ employer: SIDE, stubs: refunded, w2: studentW2 }] });
    const [student] = statement.employers;
    expect(student.rows.filter((row) => ['box_4', 'box_6', 'payroll_tax_all'].includes(row.key)).map((row) => [row.key, row.w2_cents, row.stub_cents, row.difference_cents])).toEqual([
      ['box_4', 0, 6_200, -6_200],
      ['box_6', 0, 1_450, -1_450],
      ['payroll_tax_all', 0, 0, 0],
    ]);
    // Boxes 4 and 6 raise nothing; the all-kinds row, there to point at, agrees.
    const flagged = statement.checks.filter((c) => c.kind === 'box_difference').map((c) => c.row_key);
    for (const key of ['box_4', 'box_6', 'payroll_tax_all'] as const) expect(flagged).not.toContain(key);
    const notes = Object.fromEntries(employerAnswer(student).rows.map((row) => [row.key, row.note]));
    expect(notes.box_4).toBe('Some of this employer’s payroll tax is filed as “any kind”: see Payroll tax, all kinds.');
    expect(notes.box_6).toBe(notes.box_4);
    // No broad income tax lines: no income tax "all kinds" row, even at zero.
    expect(student.rows.map((row) => row.key)).not.toContain('income_tax_all');
  });

  it('gives an employer without a W-2 no W-2 figures, and one without stubs stubs of 0', () => {
    const noW2 = rowsByKey({ employer: ACME, stubs: stubs(), w2: null });
    expect(noW2.box_2).toMatchObject({ w2_cents: null, stub_cents: 3_000_000, difference_cents: null });
    const noStubs = rowsByKey({ employer: ACME, stubs: null, w2: w2() });
    expect(noStubs.box_2).toMatchObject({ w2_cents: 3_100_000, stub_cents: 0, difference_cents: 3_100_000 });
    expect(Object.values(noStubs).every((row) => !Object.is(row.stub_cents, -0))).toBe(true);
  });

  it('takes each employer’s pay from its W-2s’ box 5, else its stubs’ gross, and says where it came from', () => {
    const statement = yearStatement({
      taxYear: 2024,
      yearEnded: true,
      ssaMedicareCents: null,
      employers: [
        { employer: SIDE, stubs: stubs({ grossCents: 120_000, preTaxCents: 0, preTaxRetirementCents: 0, byCountsAs: {}, paycheckCount: 1 }), w2: null },
        { employer: ACME, stubs: stubs(), w2: w2({ w2Count: 2 }) },
      ],
    });
    expect(payYearStatementSchema.parse(statement)).toEqual(statement);
    // By name.
    expect(statement.employers.map((e) => [e.employer.name, e.pay_cents, e.pay_source])).toEqual([
      ['Acme Corp', 19_060_000, 'w2_box_5'],
      ['Side Gig LLC', 120_000, 'stubs'],
    ]);
    expect(statement).toMatchObject({ pay_cents: 19_180_000, pay_source: 'mixed', stub_gross_cents: 20_120_000, paycheck_count: 3, w2_count: 2 });
    const only = (employers: EmployerFigures[]) => yearStatement({ taxYear: 2024, yearEnded: true, ssaMedicareCents: null, employers });
    expect(only([{ employer: ACME, stubs: null, w2: w2() }])).toMatchObject({ pay_source: 'w2_box_5', stub_gross_cents: null, pay_cents: 19_060_000 });
    expect(only([{ employer: ACME, stubs: stubs(), w2: null }])).toMatchObject({ pay_source: 'stubs', pay_cents: 20_000_000 });
    expect(only([])).toMatchObject({ pay_source: null, pay_cents: 0, stub_gross_cents: null, employers: [] });
  });

  it('checks the year’s end, a missing W-2, the Social Security statement and every box that differs', () => {
    const statement = yearStatement({
      taxYear: 2024,
      yearEnded: false,
      // 50 cents under the W-2s' box 5 (Acme's and Old Job's): SSA keeps whole dollars, so it agrees.
      ssaMedicareCents: 19_060_000,
      employers: [
        { employer: ACME, stubs: stubs(), w2: w2() },
        { employer: SIDE, stubs: stubs({ paycheckCount: 1 }), w2: null },
        // W-2s but no stubs: nothing to compare, and its box 5 counts.
        { employer: { uuid: '019a3b2c-1d2e-7f00-8a00-000000000003', name: 'Old Job' }, stubs: null, w2: w2({ boxes: { ...w2().boxes, medicare_wages: 50 } }) },
      ],
    });
    expect(statement.checks.map((c) => [c.kind, c.ok, c.blocks_close, c.employer?.name ?? null, c.row_key])).toEqual([
      ['year_ended', false, true, null, null],
      ['missing_w2', false, false, 'Side Gig LLC', null],
      ['ssa_medicare_earnings', true, false, null, null],
      ['box_difference', false, false, 'Acme Corp', 'box_2'],
    ]);
    expect(statement.checks[2]).toMatchObject({ w2_cents: 19_060_050, compared_cents: 19_060_000, difference_cents: 50 });
    expect(statement.checks[3]).toMatchObject({ w2_cents: 3_100_000, compared_cents: 3_000_000, difference_cents: 100_000 });
    // The year not ended isn't an issue; the missing W-2 and the box that differs are.
    expect(issueCount(statement.checks)).toBe(2);
    const apart = yearStatement({ taxYear: 2024, yearEnded: true, ssaMedicareCents: 19_000_000, employers: [{ employer: ACME, stubs: stubs(), w2: w2() }] });
    expect(apart.checks.find((c) => c.kind === 'ssa_medicare_earnings')).toMatchObject({ ok: false, difference_cents: 60_000 });
  });

  it('flags an employer whose W-2s show no box 5 beside stubs with pay, since its pay reads 0', () => {
    const noBox5 = w2({ boxes: { ...w2().boxes, medicare_wages: 0 } });
    const statement = yearStatement({ taxYear: 2024, yearEnded: true, ssaMedicareCents: null, employers: [{ employer: ACME, stubs: stubs(), w2: noBox5 }] });
    expect(statement.employers[0]).toMatchObject({ pay_cents: 0, pay_source: 'w2_box_5', stub_gross_cents: 20_000_000 });
    const flagged = statement.checks.filter((c) => c.kind === 'w2_without_medicare_wages');
    expect(flagged).toEqual([
      {
        kind: 'w2_without_medicare_wages',
        ok: false,
        blocks_close: false,
        employer: ACME,
        row_key: null,
        w2_cents: 0,
        compared_cents: 20_000_000,
        difference_cents: -20_000_000,
        message: 'This employer’s W-2 shows no Medicare wages (box 5), so the year’s pay from it is 0. Check the W-2’s box 5, or whether a second W-2 is missing.',
      },
    ]);
    // Information, counted as an issue: it and the box 5 row's difference.
    expect(issueCount(statement.checks)).toBe(statement.checks.filter((c) => c.kind === 'box_difference').length + 1);
    expect(statement.checks.map((c) => c.kind)).toContain('box_difference');
    // Not for a W-2 with box 5, nor for a W-2 with none but no stubs with pay.
    const fine = (employers: EmployerFigures[]) =>
      yearStatement({ taxYear: 2024, yearEnded: true, ssaMedicareCents: null, employers }).checks.some((c) => c.kind === 'w2_without_medicare_wages');
    expect(fine([{ employer: ACME, stubs: stubs(), w2: w2() }])).toBe(false);
    expect(fine([{ employer: ACME, stubs: null, w2: noBox5 }])).toBe(false);
    expect(fine([{ employer: ACME, stubs: stubs({ grossCents: 0 }), w2: noBox5 }])).toBe(false);
  });

  it('reads a statement saved before a check kind was added', () => {
    const saved = {
      version: 1,
      pay_cents: 120_000,
      pay_source: 'stubs',
      stub_gross_cents: 120_000,
      paycheck_count: 1,
      w2_count: 0,
      employers: [],
      checks: [
        { kind: 'year_ended', ok: true, blocks_close: true, employer: null, row_key: null, message: '2024 has ended.', w2_cents: null, compared_cents: null, difference_cents: null },
        { kind: 'missing_w2', ok: false, blocks_close: false, employer: ACME, row_key: null, message: 'No W-2.', w2_cents: null, compared_cents: null, difference_cents: null },
      ],
    };
    expect(payYearStatementSchema.parse(saved)).toEqual(saved);
  });

  it('says which rows differ between a saved summary and today’s', () => {
    const figures = { taxYear: 2024, yearEnded: true, ssaMedicareCents: null } as const;
    const saved = yearStatement({ ...figures, employers: [{ employer: ACME, stubs: stubs(), w2: w2() }] });
    expect(rowChanges(saved, saved)).toEqual([]);
    // The premiums made after-tax since: boxes 1 and 5 move; box 3 stays capped.
    const today = yearStatement({ ...figures, employers: [{ employer: { ...ACME, name: 'Acme Corporation' }, stubs: stubs({ preTaxCents: -2_700_000 }), w2: w2() }] });
    expect(rowChanges(saved, today)).toEqual([
      {
        employer: { uuid: ACME.uuid, name: 'Acme Corporation' },
        key: 'box_1',
        label: 'Box 1, wages',
        saved: { w2_amount: 170_600, stub_amount: 170_600, difference: 0 },
        now: { w2_amount: 170_600, stub_amount: 173_000, difference: -2_400 },
      },
      {
        employer: { uuid: ACME.uuid, name: 'Acme Corporation' },
        key: 'box_5',
        label: 'Box 5, Medicare wages',
        saved: { w2_amount: 190_600, stub_amount: 190_600, difference: 0 },
        now: { w2_amount: 190_600, stub_amount: 193_000, difference: -2_400 },
      },
    ]);
    // A row new since, and a figure moved: the dependent care FSA's lines filed as something else.
    const { dependent_care_fsa_contribution: _moved, ...others } = stubs().byCountsAs;
    const broad = yearStatement({
      ...figures,
      employers: [{ employer: ACME, stubs: stubs({ byCountsAs: { ...others, income_tax: { cents: -1, count: 1 } } }), w2: w2() }],
    });
    expect(rowChanges(saved, broad).map((change) => [change.key, change.saved === null, change.now === null])).toEqual([
      ['box_10', false, false],
      ['income_tax_all', true, false],
    ]);
  });

  it('reads every compared box', () => {
    expect(COMPARED_BOXES).toEqual(['wages', 'federal_income_tax', 'social_security_wages', 'social_security_tax', 'medicare_wages', 'medicare_tax', 'dependent_care_benefits']);
  });
});
