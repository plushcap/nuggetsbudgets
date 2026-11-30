import { sql } from 'kysely';
import {
  PAY_YEAR_TAX_YEARS,
  paycheckAmount,
  payYearStatementSchema,
  type PayYearListItem,
  type PayYearListQuery,
  type PayYearListResponse,
  type PayYearStatement,
  type PayYearSummary,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { createLogger } from '../../utils/logger.js';
import { personByUuid } from '../retirement/HouseholdPeopleService.js';
import { checkAnswer, employerAnswer, issueCount, rowChanges, yearStatement } from './comparison.js';
import { loadFigures, yearKey, type ScopedFigures } from './figures.js';
import { lockPayYear } from './locks.js';
import { payYearNotEnded } from './PayYearError.js';

const logger = createLogger({ service: 'PayYearService' });

/**
 * A household person's pay years (/api/pay-years): each tax year's pay, made complete from their
 * W-2s where paychecks are missing, compared with their paystubs box by box (comparison.ts), and
 * closable. Shared household data: any member reads them and closes an ended year; a ledger admin
 * reopens one. Every query runs on the request's tenant transaction (getDb(), RLS).
 *
 * A year is closed while its pay_years row's `closed_at` is set. Closing saves the year's summary
 * as it stood (`statement`, payYearStatementSchema), and a closed year answers that copy, with
 * what today's comparison differs in (`since_close`): the paychecks and W-2s can't change while
 * it is closed (locks.ts), but a category's counts_as or tax treatment can, and moves the stubs'
 * side. Reopening clears the close and its statement; closing again saves a new one.
 */

/** A pay_years row as the summary reads it, with who closed it. */
interface PayYearRow {
  closed_at: Date | null;
  closed_by_name: string | null;
  statement: unknown;
}

const userName = sql<string | null>`NULLIF(TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), '')`;

/** The person's row for the year (none until a first close), with its closer's name. */
async function payYearRow(personId: number, taxYear: number): Promise<PayYearRow | undefined> {
  return getDb()
    .selectFrom('pay_years as y')
    .leftJoin('users as u', 'u.id', 'y.closed_by_user_id')
    .select(['y.closed_at', 'y.statement', userName.as('closed_by_name')])
    .where('y.person_id', '=', personId)
    .where('y.tax_year', '=', taxYear)
    .executeTakeFirst();
}

/** Whether 31 December of `taxYear` is before `today` (the household's day). */
const endedBy = (taxYear: number, today: string): boolean => `${taxYear}-12-31` < today;

/** The year's summary as its figures stand, from figures already read (the list's) or read now. */
function statementFrom(figures: ScopedFigures, personId: number, taxYear: number, today: string): PayYearStatement {
  const key = yearKey(personId, taxYear);
  return yearStatement({
    taxYear,
    yearEnded: endedBy(taxYear, today),
    employers: figures.employers.get(key) ?? [],
    ssaMedicareCents: figures.ssaMedicare.get(key) ?? null,
  });
}

async function statementNow(personId: number, taxYear: number, today: string): Promise<PayYearStatement> {
  return statementFrom(await loadFigures({ personId, taxYear }), personId, taxYear, today);
}

/** A closed year's saved statement as read: `saved` null while open, or (`unreadable`) when what was saved doesn't read as one. */
interface SavedStatement {
  saved: PayYearStatement | null;
  unreadable: boolean;
}

/**
 * The statement a closed year saved. One that doesn't read as a statement is logged, by the
 * person's id, the year and the paths that don't read (never what was saved), and answered as
 * `statement_unreadable`: the year shows today's figures, and says so.
 */
function savedStatement(row: PayYearRow | undefined, where: { personId: number; taxYear: number }): SavedStatement {
  if (!row || row.closed_at === null) return { saved: null, unreadable: false };
  const parsed = payYearStatementSchema.safeParse(row.statement);
  if (!parsed.success) {
    logger.error(
      { ...where, issues: parsed.error.issues.map((issue) => issue.path.join('.')) },
      "A closed pay year's saved statement does not read as one; answering today's figures",
    );
    return { saved: null, unreadable: true };
  }
  return { saved: parsed.data, unreadable: false };
}

/** A list row's figures, from a summary (saved or today's). */
function listFigures(statement: PayYearStatement) {
  return {
    pay: paycheckAmount(statement.pay_cents),
    pay_source: statement.pay_source,
    stub_gross_pay: statement.stub_gross_cents === null ? null : paycheckAmount(statement.stub_gross_cents),
    w2_count: statement.w2_count,
    paycheck_count: statement.paycheck_count,
    employer_count: statement.employers.length,
    issue_count: issueCount(statement.checks),
  };
}

/**
 * The person's summary of the year: a closed year's saved one with what differs today (today's
 * rows that differ, and today's checks, every one), an open year's today's; a closed year whose
 * saved one doesn't read, today's, saying so (`statement_unreadable`).
 */
async function summaryFor(person: { id: number; uuid: string; name: string }, taxYear: number): Promise<PayYearSummary> {
  const today = await appToday();
  const row = await payYearRow(person.id, taxYear);
  const now = await statementNow(person.id, taxYear, today);
  const closedAt = row?.closed_at ?? null;
  const { saved, unreadable } = savedStatement(row, { personId: person.id, taxYear });
  const shown = saved ?? now;
  // The saved summary keeps each employer's name at the close; its answer has today's.
  const names = new Map(now.employers.map((employer) => [employer.employer.uuid, employer.employer.name]));
  const yearEnded = endedBy(taxYear, today);
  return {
    person: { uuid: person.uuid, name: person.name },
    tax_year: taxYear,
    status: closedAt ? 'closed' : 'open',
    closed_at: closedAt?.toISOString() ?? null,
    statement_unreadable: unreadable,
    closed_by_name: closedAt ? (row?.closed_by_name ?? null) : null,
    year_ended: yearEnded,
    ...listFigures(shown),
    can_close: !closedAt && yearEnded,
    employers: shown.employers.map((employer) => employerAnswer(employer, names)),
    checks: shown.checks.map((check) => checkAnswer(check, names)),
    since_close: saved ? { rows: rowChanges(saved, now), checks: now.checks.map((check) => checkAnswer(check)) } : null,
  };
}

/** GET /api/pay-years/:personUuid/:year: the summary (404 for a person not of this ledger). */
export async function getPayYear(personUuid: string, taxYear: number): Promise<PayYearSummary> {
  return summaryFor(await personByUuid(personUuid), taxYear);
}

/**
 * GET /api/pay-years: one row per person and year (1970 to 2100) with paychecks, W-2s or a close,
 * newest year first, then in the household's order; a person's alone with `person` (none for a
 * uuid that isn't this ledger's). A closed year's figures are its saved summary's.
 */
export async function listPayYears(query: PayYearListQuery): Promise<PayYearListResponse> {
  let personId: number | undefined;
  if (query.person !== undefined) {
    const person = await getDb().selectFrom('household_people').select('id').where('uuid', '=', query.person).executeTakeFirst();
    if (!person) return { pay_years: [] };
    personId = person.id;
  }
  const today = await appToday();
  const figures = await loadFigures(personId === undefined ? {} : { personId });
  let rowsQuery = getDb()
    .selectFrom('pay_years as y')
    .leftJoin('users as u', 'u.id', 'y.closed_by_user_id')
    .select(['y.person_id', 'y.tax_year', 'y.closed_at', 'y.statement', userName.as('closed_by_name')]);
  if (personId !== undefined) rowsQuery = rowsQuery.where('y.person_id', '=', personId);
  const rows = await rowsQuery.execute();
  const rowOf = new Map(rows.map((row) => [yearKey(row.person_id, row.tax_year), row]));

  // The years with paychecks or W-2s, and the closed ones (a reopened year with nothing in it has
  // nothing to show). Only years a pay year can be: a paycheck dated outside them (1800 to 2999
  // are dates) has no year to open or close.
  const years = new Map(figures.years.map((year) => [yearKey(year.personId, year.taxYear), year]));
  for (const row of rows) if (row.closed_at !== null) years.set(yearKey(row.person_id, row.tax_year), { personId: row.person_id, taxYear: row.tax_year });
  for (const [key, year] of years) if (year.taxYear < PAY_YEAR_TAX_YEARS.min || year.taxYear > PAY_YEAR_TAX_YEARS.max) years.delete(key);
  const personIds = [...new Set([...years.values()].map((year) => year.personId))];
  const people = personIds.length === 0
    ? []
    : await getDb().selectFrom('household_people').select(['id', 'uuid', 'name', 'sort_order']).where('id', 'in', personIds).execute();
  const personOf = new Map(people.map((person) => [person.id, person]));

  const items: Array<PayYearListItem & { order: [number, number] }> = [];
  for (const [key, { personId: id, taxYear }] of years) {
    const person = personOf.get(id);
    if (!person) continue;
    const row = rowOf.get(key);
    const closedAt = row?.closed_at ?? null;
    const { saved, unreadable } = savedStatement(row, { personId: id, taxYear });
    const statement = saved ?? statementFrom(figures, id, taxYear, today);
    items.push({
      person: { uuid: person.uuid, name: person.name },
      tax_year: taxYear,
      status: closedAt ? 'closed' : 'open',
      closed_at: closedAt?.toISOString() ?? null,
      statement_unreadable: unreadable,
      year_ended: endedBy(taxYear, today),
      ...listFigures(statement),
      order: [person.sort_order, person.id],
    });
  }
  items.sort((a, b) => b.tax_year - a.tax_year || a.order[0] - b.order[0] || a.order[1] - b.order[1]);
  return { pay_years: items.map(({ order: _order, ...item }) => item) };
}

/**
 * POST /api/pay-years/:personUuid/:year/close (any member): saves the year's summary and makes
 * its paychecks and W-2s read-only. Refused, nothing changed, until the year has ended (409
 * PAY_YEAR_NOT_ENDED: 31 December must be before the household's today). One already closed
 * stays as it is (it keeps who closed it, and when).
 *
 * The person first (FOR KEY SHARE, so their delete waits for this or goes first and this answers
 * 404), then the year's lock exclusive (locks.ts), so every write of the year under way has
 * committed, and is counted, before the summary is worked out.
 */
export async function closePayYear(personUuid: string, taxYear: number, userId: number): Promise<PayYearSummary> {
  const person = await personByUuid(personUuid, { reference: true });
  await lockPayYear({ personId: person.id, taxYear }, 'nothing was closed');
  const row = await payYearRow(person.id, taxYear);
  if (row?.closed_at) return summaryFor(person, taxYear);
  const today = await appToday();
  if (!endedBy(taxYear, today)) throw payYearNotEnded(taxYear);
  const statement = payYearStatementSchema.parse(await statementNow(person.id, taxYear, today));
  await sql`
    INSERT INTO pay_years (person_id, tax_year, closed_at, closed_by_user_id, statement, created_by_user_id, updated_by_user_id)
    VALUES (${person.id}, ${taxYear}, CURRENT_TIMESTAMP, ${userId}, ${JSON.stringify(statement)}::jsonb, ${userId}, ${userId})
    ON CONFLICT (tenant_id, person_id, tax_year) DO UPDATE
       SET closed_at = EXCLUDED.closed_at,
           closed_by_user_id = EXCLUDED.closed_by_user_id,
           statement = EXCLUDED.statement,
           updated_by_user_id = EXCLUDED.updated_by_user_id
  `.execute(getDb());
  logger.info({ personId: person.id, taxYear, closedBy: userId }, 'Pay year closed');
  return summaryFor(person, taxYear);
}

/**
 * POST /api/pay-years/:personUuid/:year/reopen (ledger admins): its paychecks and W-2s can
 * change again, and closing it again saves a new summary. One that is open stays as it is.
 * Under the year's lock, as a close.
 */
export async function reopenPayYear(personUuid: string, taxYear: number, userId: number): Promise<PayYearSummary> {
  const person = await personByUuid(personUuid, { reference: true });
  await lockPayYear({ personId: person.id, taxYear }, 'nothing was reopened');
  const reopened = await getDb()
    .updateTable('pay_years')
    .set({ closed_at: null, closed_by_user_id: null, statement: null, updated_by_user_id: userId })
    .where('person_id', '=', person.id)
    .where('tax_year', '=', taxYear)
    .where('closed_at', 'is not', null)
    .returning('id')
    .executeTakeFirst();
  if (reopened) logger.info({ personId: person.id, taxYear, reopenedBy: userId }, 'Pay year reopened');
  return summaryFor(person, taxYear);
}
