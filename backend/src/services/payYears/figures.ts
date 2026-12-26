import { sql, type RawBuilder } from 'kysely';
import {
  paycheckCountsAs,
  paycheckEffect,
  paycheckTaxTreatment,
  socialSecurityStatementEarningsSchema,
  w2Box12Code,
  w2LineBox,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { numericToCents, toCents } from '../../utils/money.js';
import { COMPARED_BOXES, type EmployerFigures, type StubFigures, type W2Figures } from './comparison.js';

const logger = createLogger({ service: 'PayYearFigures' });

/**
 * A pay year's figures as the comparison reads them (comparison.ts), from the ledger's paychecks,
 * W-2s and Social Security statements, for one person's year or for every (person, year) at once
 * (the list). Every query runs on the request's tenant transaction (getDb(), RLS), and adds up in
 * the database: each employer's stubs by their line items' categories (counts_as, and whether a
 * pre-tax line comes off net pay), its W-2s by box and box 12 code.
 */

/** Which years: one person's or everyone's, one year or every year. */
export interface FiguresScope {
  personId?: number;
  taxYear?: number;
}

/** A person's year, by the person's id: `${personId}:${taxYear}`. */
export const yearKey = (personId: number, taxYear: number): string => `${personId}:${taxYear}`;

/** The figures of each (person, year) in scope, by {@link yearKey}, each employer's. */
export interface ScopedFigures {
  employers: Map<string, EmployerFigures[]>;
  /** The Social Security statement's Medicare earnings by {@link yearKey}, in cents, where it has the year. */
  ssaMedicare: Map<string, number>;
  /** Every (person, year) with paychecks or W-2s. */
  years: Array<{ personId: number; taxYear: number }>;
}

/** The conditions on paychecks `p` for the scope (the pay dates of the year, not a function of them). */
function paycheckWhere(scope: FiguresScope): RawBuilder<unknown> {
  const conditions: RawBuilder<unknown>[] = [sql`true`];
  if (scope.personId !== undefined) conditions.push(sql`p.person_id = ${scope.personId}`);
  if (scope.taxYear !== undefined) {
    conditions.push(sql`p.pay_date >= ${`${scope.taxYear}-01-01`}::date AND p.pay_date <= ${`${scope.taxYear}-12-31`}::date`);
  }
  return sql.join(conditions, sql` AND `);
}

function w2Where(scope: FiguresScope): RawBuilder<unknown> {
  const conditions: RawBuilder<unknown>[] = [sql`true`];
  if (scope.personId !== undefined) conditions.push(sql`w.person_id = ${scope.personId}`);
  if (scope.taxYear !== undefined) conditions.push(sql`w.tax_year = ${scope.taxYear}`);
  return sql.join(conditions, sql` AND `);
}

const employerKey = (personId: number, taxYear: number, employerId: number) => `${personId}:${taxYear}:${employerId}`;

const emptyStubs = (): StubFigures => ({ paycheckCount: 0, grossCents: 0, preTaxCents: 0, preTaxRetirementCents: 0, byCountsAs: {} });
const emptyW2 = (): W2Figures => ({
  w2Count: 0,
  boxes: Object.fromEntries(COMPARED_BOXES.map((box) => [box, 0])) as W2Figures['boxes'],
  box12: {},
  stateIncomeTaxCents: 0,
  localIncomeTaxCents: 0,
});

/** Whether a pay line comes off taxable pay, by its category `c` and that one's group `g`. */
export const preTaxLineSql = sql`g.effect = ${paycheckEffect.enum.comes_off_net} AND c.tax_treatment IS NOT DISTINCT FROM ${paycheckTaxTreatment.enum.pre_tax}`;

/** Every figure of the years in scope. */
export async function loadFigures(scope: FiguresScope): Promise<ScopedFigures> {
  const paychecks = await sql<{ person_id: number; tax_year: number; employer_id: number; n: number; gross: string }>`
    SELECT p.person_id, EXTRACT(YEAR FROM p.pay_date)::int AS tax_year, p.employer_id, count(*)::int AS n, sum(p.gross_pay) AS gross
      FROM paychecks p
     WHERE ${paycheckWhere(scope)}
     GROUP BY 1, 2, 3
  `.execute(getDb());
  const lines = await sql<{ person_id: number; tax_year: number; employer_id: number; counts_as: string | null; pre_tax: boolean; amount: string; n: number }>`
    SELECT p.person_id, EXTRACT(YEAR FROM p.pay_date)::int AS tax_year, p.employer_id, c.counts_as,
           (${preTaxLineSql}) AS pre_tax,
           sum(l.amount) AS amount, count(*)::int AS n
      FROM paycheck_line_items l
      JOIN paychecks p ON p.id = l.paycheck_id
      JOIN paycheck_categories c ON c.id = l.category_id
      JOIN paycheck_categories g ON g.id = c.parent_id
     WHERE ${paycheckWhere(scope)}
     GROUP BY 1, 2, 3, 4, 5
  `.execute(getDb());
  const w2s = await sql<{ person_id: number; tax_year: number; employer_id: number; n: number } & Record<(typeof COMPARED_BOXES)[number], string>>`
    SELECT w.person_id, w.tax_year::int AS tax_year, w.employer_id, count(*)::int AS n,
           sum(w.wages) AS wages, sum(w.federal_income_tax) AS federal_income_tax,
           sum(w.social_security_wages) AS social_security_wages, sum(w.social_security_tax) AS social_security_tax,
           sum(w.medicare_wages) AS medicare_wages, sum(w.medicare_tax) AS medicare_tax,
           sum(w.dependent_care_benefits) AS dependent_care_benefits
      FROM w2s w
     WHERE ${w2Where(scope)}
     GROUP BY 1, 2, 3
  `.execute(getDb());
  const w2Lines = await sql<{ person_id: number; tax_year: number; employer_id: number; box: string; code: string | null; amount: string | null; state_income_tax: string | null; local_income_tax: string | null }>`
    SELECT w.person_id, w.tax_year::int AS tax_year, w.employer_id, l.box, l.code,
           sum(l.amount) AS amount, sum(l.state_income_tax) AS state_income_tax, sum(l.local_income_tax) AS local_income_tax
      FROM w2_lines l
      JOIN w2s w ON w.id = l.w2_id
     WHERE ${w2Where(scope)}
     GROUP BY 1, 2, 3, 4, 5
  `.execute(getDb());

  const stubsOf = new Map<string, StubFigures>();
  const stubs = (personId: number, taxYear: number, employerId: number) => {
    const key = employerKey(personId, taxYear, employerId);
    const found = stubsOf.get(key) ?? emptyStubs();
    stubsOf.set(key, found);
    return found;
  };
  for (const row of paychecks.rows) {
    const s = stubs(row.person_id, row.tax_year, row.employer_id);
    s.paycheckCount = row.n;
    s.grossCents = numericToCents(row.gross);
  }
  for (const row of lines.rows) {
    const s = stubs(row.person_id, row.tax_year, row.employer_id);
    const cents = numericToCents(row.amount);
    const countsAs = row.counts_as === null ? null : (paycheckCountsAs.safeParse(row.counts_as).data ?? null);
    if (row.pre_tax) {
      s.preTaxCents += cents;
      if (countsAs === paycheckCountsAs.enum.pretax_retirement_deferral) s.preTaxRetirementCents += cents;
    }
    if (countsAs !== null) {
      const was = s.byCountsAs[countsAs] ?? { cents: 0, count: 0 };
      s.byCountsAs[countsAs] = { cents: was.cents + cents, count: was.count + row.n };
    }
  }

  const w2Of = new Map<string, W2Figures>();
  const w2 = (personId: number, taxYear: number, employerId: number) => {
    const key = employerKey(personId, taxYear, employerId);
    const found = w2Of.get(key) ?? emptyW2();
    w2Of.set(key, found);
    return found;
  };
  for (const row of w2s.rows) {
    const w = w2(row.person_id, row.tax_year, row.employer_id);
    w.w2Count = row.n;
    for (const box of COMPARED_BOXES) w.boxes[box] = numericToCents(row[box]);
  }
  for (const row of w2Lines.rows) {
    // A W-2 with lines has its own row in w2s (the lines' parent), so `w2Of` has it already.
    const w = w2(row.person_id, row.tax_year, row.employer_id);
    if (row.box === w2LineBox.enum.box_12) {
      const code = w2Box12Code.safeParse(row.code).data;
      if (code !== undefined) w.box12[code] = (w.box12[code] ?? 0) + numericToCents(row.amount);
    } else if (row.box === w2LineBox.enum.state_local) {
      w.stateIncomeTaxCents += numericToCents(row.state_income_tax);
      w.localIncomeTaxCents += numericToCents(row.local_income_tax);
    }
  }

  // Each employer's ref, by id: the employers the years name.
  const employerIds = [...new Set([...paychecks.rows, ...w2s.rows].map((row) => row.employer_id))];
  const employerRows = employerIds.length === 0
    ? []
    : await getDb().selectFrom('employers').select(['id', 'uuid', 'name']).where('id', 'in', employerIds).execute();
  const employerRef = new Map(employerRows.map((row) => [row.id, { uuid: row.uuid, name: row.name }]));

  // Each (person, year)'s employers, by id: every one with a paycheck or a W-2 in it.
  const byYear = new Map<string, Map<number, EmployerFigures>>();
  const years = new Map<string, { personId: number; taxYear: number }>();
  for (const row of [...paychecks.rows, ...w2s.rows]) {
    const key = yearKey(row.person_id, row.tax_year);
    years.set(key, { personId: row.person_id, taxYear: row.tax_year });
    const ofYear = byYear.get(key) ?? new Map<number, EmployerFigures>();
    byYear.set(key, ofYear);
    if (ofYear.has(row.employer_id)) continue;
    const ref = employerRef.get(row.employer_id);
    if (!ref) throw new Error('A pay year names an employer that is not there');
    const at = employerKey(row.person_id, row.tax_year, row.employer_id);
    ofYear.set(row.employer_id, { employer: ref, stubs: stubsOf.get(at) ?? null, w2: w2Of.get(at) ?? null });
  }
  const employers = new Map([...byYear].map(([key, ofYear]) => [key, [...ofYear.values()]]));

  return { employers, ssaMedicare: await ssaMedicareEarnings(scope), years: [...years.values()] };
}

/**
 * The Social Security statements' Medicare earnings in scope, by {@link yearKey}, in cents: a
 * year the statement posts (its `medicare` not null). One that doesn't read is logged and left out.
 */
async function ssaMedicareEarnings(scope: FiguresScope): Promise<Map<string, number>> {
  let query = getDb().selectFrom('social_security_statements').select(['id', 'person_id', 'earnings']);
  if (scope.personId !== undefined) query = query.where('person_id', '=', scope.personId);
  const out = new Map<string, number>();
  for (const row of await query.execute()) {
    const parsed = socialSecurityStatementEarningsSchema.safeParse(row.earnings);
    if (!parsed.success) {
      logger.error({ statementId: row.id }, 'A Social Security statement’s earnings do not read; leaving it out of the pay years');
      continue;
    }
    for (const year of parsed.data) {
      if (scope.taxYear !== undefined && year.year !== scope.taxYear) continue;
      const cents = year.medicare === null ? null : toCents(year.medicare);
      if (cents !== null) out.set(yearKey(row.person_id, year.year), cents);
    }
  }
  return out;
}
