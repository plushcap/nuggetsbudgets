import {
  PAY_YEAR_ALL_KINDS_ROWS,
  PAY_YEAR_BOX12_CODES,
  PAY_YEAR_ROW_LABELS,
  paycheckAmount,
  ssaWageBase,
  type PaycheckCountsAs,
  type PayYearCheck,
  type PayYearCheckStatement,
  type PayYearEmployer,
  type PayYearEmployerStatement,
  type PayYearPaySource,
  type PayYearRow,
  type PayYearRowChange,
  type PayYearRowKey,
  type PayYearRowStatement,
  type PayYearStatement,
  type W2Box12Code,
} from '@nuggets/shared';

/**
 * A pay year's summary from its figures, and what two summaries differ in: no database here
 * (figures.ts reads the figures), so the rules are tested on their own.
 *
 * Each employer's comparison (PAY_YEAR_ROW_LABELS in @nuggets/shared says what each row
 * compares): the W-2s' figures, summed over the employer's W-2s for the year, beside what its
 * stubs on file make of them. Stub line items are pre-signed (a tax or a deduction negative,
 * what the employer pays positive), so a line the W-2 prints positive is negated. In whole cents
 * throughout; a row whose two sides are both zero is left out, but an "all kinds" row, which is
 * there exactly when the stubs have a line on its family's broad value.
 */

/** An employer as a summary names it. */
export interface EmployerRef {
  uuid: string;
  name: string;
}

/** What an employer's stubs for the year add up to, in cents. */
export interface StubFigures {
  paycheckCount: number;
  grossCents: number;
  /** The line items under a group that comes off net pay whose category is pre_tax. */
  preTaxCents: number;
  /** Those of them whose category counts as pretax_retirement_deferral. */
  preTaxRetirementCents: number;
  /** The line items by their category's counts_as (pre-signed), and how many there are. */
  byCountsAs: Partial<Record<PaycheckCountsAs, { cents: number; count: number }>>;
}

/** The W-2 boxes the comparison reads. */
export const COMPARED_BOXES = [
  'wages',
  'federal_income_tax',
  'social_security_wages',
  'social_security_tax',
  'medicare_wages',
  'medicare_tax',
  'dependent_care_benefits',
] as const;
export type ComparedBox = (typeof COMPARED_BOXES)[number];

/** What an employer's W-2s for the year add up to, in cents. */
export interface W2Figures {
  w2Count: number;
  boxes: Record<ComparedBox, number>;
  /** Box 12, by code. */
  box12: Partial<Record<W2Box12Code, number>>;
  /** Boxes 17 and 19, over every line of boxes 15-20. */
  stateIncomeTaxCents: number;
  localIncomeTaxCents: number;
}

export interface EmployerFigures {
  employer: EmployerRef;
  /** null: no paycheck from it in the year. */
  stubs: StubFigures | null;
  /** null: no W-2 from it for the year. */
  w2: W2Figures | null;
}

export interface YearFigures {
  taxYear: number;
  /** Whether 31 December of the year is before the household's today. */
  yearEnded: boolean;
  employers: readonly EmployerFigures[];
  /** The person's Social Security statement's Medicare earnings for the year; null when it doesn't have the year. */
  ssaMedicareCents: number | null;
}

/** An "all kinds" row's key: the rows a family's broad lines are added up in. */
export type AllKindsRowKey = keyof typeof PAY_YEAR_ALL_KINDS_ROWS;
const ALL_KINDS_ROW_KEYS = Object.keys(PAY_YEAR_ALL_KINDS_ROWS) as AllKindsRowKey[];

/** Under this far apart (cents), the W-2s' box 5 agrees with SSA's record, which keeps whole dollars. */
const SSA_ROUNDING_CENTS = 100;

const counted = (stubs: StubFigures, countsAs: PaycheckCountsAs): number => stubs.byCountsAs[countsAs]?.cents ?? 0;
const hasLines = (stubs: StubFigures, countsAs: PaycheckCountsAs): boolean => (stubs.byCountsAs[countsAs]?.count ?? 0) > 0;
const box12Sum = (w2: W2Figures, codes: readonly W2Box12Code[]): number => codes.reduce((sum, code) => sum + (w2.box12[code] ?? 0), 0);

/** The year's Social Security wage base, in cents. */
export const wageBaseCents = (taxYear: number): number => ssaWageBase(taxYear) * 100;

/**
 * An employer's rows: each the W-2s' figure (null without a W-2) and the stubs' (0 without
 * stubs), in PAY_YEAR_ROW_KEYS' order, the rows with both sides zero left out. An "all kinds" row
 * is there whenever the stubs have a line on its family's broad value, zero or not: it speaks for
 * the family's rows (spokenFor), so a broad refund that nets the family to nothing beside a W-2
 * of nothing shows as agreeing, not as kinds that differ.
 */
export function comparisonRows(figures: EmployerFigures, taxYear: number): PayYearRowStatement[] {
  const { stubs, w2 } = figures;
  const none: StubFigures = { paycheckCount: 0, grossCents: 0, preTaxCents: 0, preTaxRetirementCents: 0, byCountsAs: {} };
  const s = stubs ?? none;
  const fica = s.grossCents + s.preTaxCents - s.preTaxRetirementCents;
  const cap = wageBaseCents(taxYear);
  const capped = cap > 0 && fica > cap;
  const box = (key: ComparedBox) => (w2 ? w2.boxes[key] : null);
  const fromW2 = (read: (w: W2Figures) => number) => (w2 ? read(w2) : null);

  const candidates: Array<{ key: PayYearRowKey; w2: number | null; stub: number; cappedAt?: number; kept?: boolean }> = [
    { key: 'box_1', w2: box('wages'), stub: s.grossCents + s.preTaxCents },
    { key: 'box_2', w2: box('federal_income_tax'), stub: -counted(s, 'federal_income_tax') },
    { key: 'box_3', w2: box('social_security_wages'), stub: capped ? cap : fica, ...(capped ? { cappedAt: cap } : {}) },
    { key: 'box_4', w2: box('social_security_tax'), stub: -counted(s, 'social_security_tax') },
    { key: 'box_5', w2: box('medicare_wages'), stub: fica },
    { key: 'box_6', w2: box('medicare_tax'), stub: -counted(s, 'medicare_tax') },
    { key: 'box_10', w2: box('dependent_care_benefits'), stub: -counted(s, 'dependent_care_fsa_contribution') },
    { key: 'box_12_deferrals', w2: fromW2((w) => box12Sum(w, PAY_YEAR_BOX12_CODES.box_12_deferrals)), stub: -counted(s, 'pretax_retirement_deferral') },
    { key: 'box_12_roth', w2: fromW2((w) => box12Sum(w, PAY_YEAR_BOX12_CODES.box_12_roth)), stub: -counted(s, 'roth_retirement_deferral') },
    {
      key: 'box_12_hsa',
      w2: fromW2((w) => box12Sum(w, PAY_YEAR_BOX12_CODES.box_12_hsa)),
      stub: -counted(s, 'hsa_contribution') + counted(s, 'employer_hsa_contribution'),
    },
    { key: 'box_17', w2: fromW2((w) => w.stateIncomeTaxCents), stub: -counted(s, 'state_income_tax') },
    { key: 'box_19', w2: fromW2((w) => w.localIncomeTaxCents), stub: -counted(s, 'local_income_tax') },
  ];
  if (hasLines(s, 'income_tax')) {
    candidates.push({
      key: 'income_tax_all',
      kept: true,
      w2: fromW2((w) => w.boxes.federal_income_tax + w.stateIncomeTaxCents + w.localIncomeTaxCents),
      stub: -(counted(s, 'federal_income_tax') + counted(s, 'state_income_tax') + counted(s, 'local_income_tax') + counted(s, 'income_tax')),
    });
  }
  if (hasLines(s, 'payroll_tax')) {
    candidates.push({
      key: 'payroll_tax_all',
      kept: true,
      w2: fromW2((w) => w.boxes.social_security_tax + w.boxes.medicare_tax),
      stub: -(counted(s, 'social_security_tax') + counted(s, 'medicare_tax') + counted(s, 'payroll_tax')),
    });
  }
  return candidates
    .filter((row) => row.kept === true || (row.w2 ?? 0) !== 0 || row.stub !== 0)
    .map((row) => ({
      key: row.key,
      w2_cents: row.w2,
      // `|| 0`: a negated zero is 0, never -0.
      stub_cents: row.stub || 0,
      difference_cents: row.w2 === null ? null : row.w2 - row.stub || 0,
      capped_at_cents: row.cappedAt ?? null,
    }));
}

/** An employer's part of the summary: its pay ("Wages (W-2 box 5)", or its stubs' gross pay without a W-2) and its rows. */
export function employerStatement(figures: EmployerFigures, taxYear: number): PayYearEmployerStatement {
  const { stubs, w2 } = figures;
  return {
    employer: { uuid: figures.employer.uuid, name: figures.employer.name },
    pay_cents: w2 ? w2.boxes.medicare_wages : (stubs?.grossCents ?? 0),
    pay_source: w2 ? 'w2_box_5' : 'stubs',
    stub_gross_cents: stubs ? stubs.grossCents : null,
    paycheck_count: stubs?.paycheckCount ?? 0,
    w2_count: w2?.w2Count ?? 0,
    rows: comparisonRows(figures, taxYear),
  };
}

const check = (fields: Omit<PayYearCheckStatement, 'employer' | 'row_key' | 'w2_cents' | 'compared_cents' | 'difference_cents'> & Partial<PayYearCheckStatement>): PayYearCheckStatement => ({
  employer: null,
  row_key: null,
  w2_cents: null,
  compared_cents: null,
  difference_cents: null,
  ...fields,
});

/**
 * The rows an employer's "all kinds" rows speak for, each with its "all kinds" row: a family's
 * rows (PAY_YEAR_ALL_KINDS_ROWS) where the employer has that family's "all kinds" row, which it has
 * exactly where its stubs have a line on the family's broad value, even one that nets to zero
 * (comparisonRows). A broad line may be any of the kinds, so the kinds' own rows can't agree on
 * their own there: they raise no difference check, and say why (rowAnswer's note); the "all kinds"
 * row does both.
 */
export function spokenFor(rows: readonly Pick<PayYearRowStatement, 'key'>[]): Map<PayYearRowKey, AllKindsRowKey> {
  const present = new Set(rows.map((row) => row.key));
  const out = new Map<PayYearRowKey, AllKindsRowKey>();
  for (const all of ALL_KINDS_ROW_KEYS) if (present.has(all)) for (const key of PAY_YEAR_ALL_KINDS_ROWS[all]) out.set(key, all);
  return out;
}

/** A row's difference, for people: which way the W-2 and the stubs disagree, and what that usually means. */
function differenceMessage(row: PayYearRowStatement): string {
  const label = PAY_YEAR_ROW_LABELS[row.key];
  return (row.difference_cents ?? 0) > 0
    ? `${label}: the W-2 reports more than the stubs on file. A paystub may not be on file, or a line may be filed under a category that counts as something else.`
    : `${label}: the stubs on file have more than the W-2. A line may be filed under a category that counts as something else, or a paystub entered twice.`;
}

/**
 * The year's checks: whether it has ended (the one a close enforces), each employer with
 * paychecks but no W-2, each whose W-2s' box 5 is 0 while its stubs have gross pay (its pay reads
 * 0), the W-2s' box 5 beside the Social Security statement's Medicare earnings,
 * and each row of an employer with both stubs and W-2s whose sides differ, but a row its "all
 * kinds" row speaks for ({@link spokenFor}). An employer with W-2s but no stubs has nothing to
 * compare: its pay is its W-2s' box 5.
 */
export function yearChecks(figures: YearFigures, employers: readonly PayYearEmployerStatement[]): PayYearCheckStatement[] {
  const year = figures.taxYear;
  const checks: PayYearCheckStatement[] = [
    check({
      kind: 'year_ended',
      ok: figures.yearEnded,
      blocks_close: true,
      message: figures.yearEnded ? `${year} has ended.` : `${year} hasn’t ended yet: its pay year can be closed once 31 December has passed.`,
    }),
  ];
  for (const employer of employers) {
    if (employer.paycheck_count > 0 && employer.w2_count === 0) {
      checks.push(check({
        kind: 'missing_w2',
        ok: false,
        blocks_close: false,
        employer: employer.employer,
        message: `Paychecks in ${year}, but no W-2 for ${year} on file: this employer’s pay counts from the stubs’ gross pay.`,
      }));
    }
    // Pay comes from the W-2s' box 5 once there is a W-2: a box 5 of 0 beside stubs with pay
    // makes the employer's pay 0 (a Medicare-exempt job, a box not entered, a W-2 missing).
    const stubGross = employer.stub_gross_cents ?? 0;
    if (employer.w2_count > 0 && employer.pay_cents === 0 && stubGross > 0) {
      checks.push(check({
        kind: 'w2_without_medicare_wages',
        ok: false,
        blocks_close: false,
        employer: employer.employer,
        w2_cents: 0,
        compared_cents: stubGross,
        difference_cents: -stubGross,
        message: 'This employer’s W-2 shows no Medicare wages (box 5), so the year’s pay from it is 0. Check the W-2’s box 5, or whether a second W-2 is missing.',
      }));
    }
  }
  if (figures.ssaMedicareCents !== null) {
    const box5 = employers.reduce((sum, employer) => sum + (employer.w2_count > 0 ? employer.pay_cents : 0), 0);
    const difference = box5 - figures.ssaMedicareCents;
    const ok = Math.abs(difference) < SSA_ROUNDING_CENTS;
    checks.push(check({
      kind: 'ssa_medicare_earnings',
      ok,
      blocks_close: false,
      w2_cents: box5,
      compared_cents: figures.ssaMedicareCents,
      difference_cents: difference,
      message: ok
        ? `The W-2s’ Medicare wages (box 5) agree with the Social Security statement’s Medicare earnings for ${year}.`
        : `The W-2s’ Medicare wages (box 5) differ from the Social Security statement’s Medicare earnings for ${year}: a W-2 may not be on file, or SSA’s record may need correcting.`,
    }));
  }
  for (const employer of employers) {
    if (employer.paycheck_count === 0 || employer.w2_count === 0) continue;
    const allKinds = spokenFor(employer.rows);
    for (const row of employer.rows) {
      if (row.difference_cents === null || row.difference_cents === 0 || allKinds.has(row.key)) continue;
      checks.push(check({
        kind: 'box_difference',
        ok: false,
        blocks_close: false,
        employer: employer.employer,
        row_key: row.key,
        w2_cents: row.w2_cents,
        compared_cents: row.stub_cents,
        difference_cents: row.difference_cents,
        message: differenceMessage(row),
      }));
    }
  }
  return checks;
}

/** The year's pay source: every employer's the same, or mixed; null with no employer. */
function yearPaySource(employers: readonly PayYearEmployerStatement[]): PayYearPaySource | null {
  const sources = new Set(employers.map((employer) => employer.pay_source));
  if (sources.size === 0) return null;
  if (sources.size > 1) return 'mixed';
  return [...sources][0] ?? null;
}

/** The year's summary, as a close saves it: each employer (by name), the pay, the checks. */
export function yearStatement(figures: YearFigures): PayYearStatement {
  const employers = [...figures.employers]
    .sort((a, b) => a.employer.name.localeCompare(b.employer.name) || a.employer.uuid.localeCompare(b.employer.uuid))
    .map((employer) => employerStatement(employer, figures.taxYear));
  const withStubs = employers.filter((employer) => employer.stub_gross_cents !== null);
  return {
    version: 1,
    pay_cents: employers.reduce((sum, employer) => sum + employer.pay_cents, 0),
    pay_source: yearPaySource(employers),
    stub_gross_cents: withStubs.length > 0 ? withStubs.reduce((sum, employer) => sum + (employer.stub_gross_cents ?? 0), 0) : null,
    paycheck_count: employers.reduce((sum, employer) => sum + employer.paycheck_count, 0),
    w2_count: employers.reduce((sum, employer) => sum + employer.w2_count, 0),
    employers,
    checks: yearChecks(figures, employers),
  };
}

/** The information checks that found something (the year's end isn't one). */
export const issueCount = (checks: readonly PayYearCheckStatement[]): number => checks.filter((c) => !c.ok && !c.blocks_close).length;

// ---------------------------------------------------------------------------
// As answered
// ---------------------------------------------------------------------------

const amountOrNull = (cents: number | null): number | null => (cents === null ? null : paycheckAmount(cents));

/** `employer` with today's name, when today's figures have it (the saved summary keeps the name at the close). */
const named = (employer: EmployerRef, names: ReadonlyMap<string, string>): EmployerRef => ({ uuid: employer.uuid, name: names.get(employer.uuid) ?? employer.name });

/** The note on a row an "all kinds" row speaks for, by that row. */
const ALL_KINDS_NOTES: Readonly<Record<AllKindsRowKey, string>> = {
  income_tax_all: 'Some of this employer’s income tax is filed as “any kind”: see Income tax, all kinds.',
  payroll_tax_all: 'Some of this employer’s payroll tax is filed as “any kind”: see Payroll tax, all kinds.',
};

/** A row as answered; `allKinds`, the "all kinds" row that speaks for it (spokenFor), says so in its note. */
export function rowAnswer(row: PayYearRowStatement, allKinds?: AllKindsRowKey): PayYearRow {
  const notes = [
    row.capped_at_cents === null ? null : 'The stubs’ figure is cut to the year’s Social Security wage base, where Social Security wages stop.',
    allKinds === undefined ? null : ALL_KINDS_NOTES[allKinds],
  ].filter((note) => note !== null);
  return {
    key: row.key,
    label: PAY_YEAR_ROW_LABELS[row.key],
    w2_amount: amountOrNull(row.w2_cents),
    stub_amount: paycheckAmount(row.stub_cents),
    difference: amountOrNull(row.difference_cents),
    capped_at: amountOrNull(row.capped_at_cents),
    note: notes.length > 0 ? notes.join(' ') : null,
  };
}

export function employerAnswer(employer: PayYearEmployerStatement, names: ReadonlyMap<string, string> = new Map()): PayYearEmployer {
  const allKinds = spokenFor(employer.rows);
  return {
    employer: named(employer.employer, names),
    pay: paycheckAmount(employer.pay_cents),
    pay_source: employer.pay_source,
    stub_gross_pay: amountOrNull(employer.stub_gross_cents),
    paycheck_count: employer.paycheck_count,
    w2_count: employer.w2_count,
    rows: employer.rows.map((row) => rowAnswer(row, allKinds.get(row.key))),
  };
}

export function checkAnswer(check: PayYearCheckStatement, names: ReadonlyMap<string, string> = new Map()): PayYearCheck {
  return {
    kind: check.kind,
    ok: check.ok,
    blocks_close: check.blocks_close,
    employer: check.employer ? named(check.employer, names) : null,
    row_key: check.row_key,
    message: check.message,
    w2_amount: amountOrNull(check.w2_cents),
    compared_amount: amountOrNull(check.compared_cents),
    difference: amountOrNull(check.difference_cents),
  };
}

const figuresOf = (row: PayYearRowStatement) => ({
  w2_amount: amountOrNull(row.w2_cents),
  stub_amount: paycheckAmount(row.stub_cents),
  difference: amountOrNull(row.difference_cents),
});

/**
 * The rows today's comparison differs in from the saved one, by employer and row: a figure
 * changed (a category's counts_as or tax treatment changed since, say), a row new since (`saved`
 * null) or gone (`now` null). In the saved summary's order, then the new ones; empty when
 * nothing differs.
 */
export function rowChanges(saved: PayYearStatement, today: PayYearStatement): PayYearRowChange[] {
  const names = new Map(today.employers.map((employer) => [employer.employer.uuid, employer.employer.name]));
  const rowsOf = (statement: PayYearStatement) => {
    const out = new Map<string, { employer: EmployerRef; row: PayYearRowStatement }>();
    for (const employer of statement.employers) for (const row of employer.rows) out.set(`${employer.employer.uuid}|${row.key}`, { employer: employer.employer, row });
    return out;
  };
  const before = rowsOf(saved);
  const after = rowsOf(today);
  const changes: PayYearRowChange[] = [];
  const change = (employer: EmployerRef, key: PayYearRowKey, was: PayYearRowStatement | null, is: PayYearRowStatement | null): PayYearRowChange => ({
    employer: named(employer, names),
    key,
    label: PAY_YEAR_ROW_LABELS[key],
    saved: was ? figuresOf(was) : null,
    now: is ? figuresOf(is) : null,
  });
  for (const [id, { employer, row }] of before) {
    const now = after.get(id);
    if (!now) changes.push(change(employer, row.key, row, null));
    else if (now.row.w2_cents !== row.w2_cents || now.row.stub_cents !== row.stub_cents) changes.push(change(employer, row.key, row, now.row));
  }
  for (const [id, { employer, row }] of after) if (!before.has(id)) changes.push(change(employer, row.key, null, row));
  return changes;
}
