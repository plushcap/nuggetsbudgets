import { sql } from 'kysely';
import { isAdultRelationship, paycheckCountsAs, type TaxEstimateJobAnswer } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { addDays, addMonths } from '../../utils/calendarDate.js';
import { numericToCents } from '../../utils/money.js';
import { loadFigures, preTaxLineSql, yearKey } from '../payYears/figures.js';
import { paycheckHintsOf } from '../retirement/paycheckHints.js';

/**
 * A year's pay as a tax estimate counts it, by person and employer: the W-2 once it is in; else the
 * paychecks on file, and in a year not over the regular ones still to come, each at the job's latest.
 */

export interface TaxPerson {
  id: number;
  uuid: string;
  name: string;
  birth_date: string;
  relationship: string;
}

/** One job's year, in cents. */
export interface JobYear {
  person: { id: number; uuid: string; name: string };
  employer: { uuid: string; name: string };
  source: TaxEstimateJobAnswer['source'];
  wages: number;
  medicareWages: number;
  federalWithheld: number;
  stateWithheld: number;
  /** Bonuses, commissions and vests paid so far, which the 37% withholding rate counts from. */
  supplemental: number;
  toCome: number;
}

/** A job with no pay in the year yet, only pay to come. */
export const emptyJobYear = (person: JobYear['person'], employer: JobYear['employer']): JobYear => ({
  person,
  employer,
  source: 'expected',
  wages: 0,
  medicareWages: 0,
  federalWithheld: 0,
  stateWithheld: 0,
  supplemental: 0,
  toCome: 0,
});

/** How many of a job's latest regular paydays its next ones are read from. */
const RECENT_PAYDAYS = 3;

interface Payday {
  /** Every check of the job's with regular pay, of the last year. */
  checks: PayCheck[];
  wages: number;
  medicareWages: number;
  federalWithheld: number;
  stateWithheld: number;
}

/** A day with regular pay on file, and how much, in cents. */
interface PayCheck {
  day: string;
  cents: number;
}

/**
 * A job's paydays, in order, at `perYear` a year: of two checks closer than its paydays come (a
 * correction, or a vest's with a line of regular pay), the larger. One entered ahead of its day
 * is among them, so it isn't counted again as one to come.
 */
export function paydaysOf(checks: readonly PayCheck[], perYear: number): string[] {
  const apart = Math.floor((365 / perYear) * 0.6);
  const paydays: string[] = [];
  const bySize = [...checks].sort((a, b) => b.cents - a.cents || b.day.localeCompare(a.day));
  const middle = bySize[Math.floor(bySize.length / 2)]?.cents ?? 0;
  for (const { day, cents } of bySize) {
    if (cents * 10 < middle) continue; // a token line of regular pay, on a payday's day or not
    if (!paydays.some((other) => other >= addDays(day, -apart) && other <= addDays(day, apart))) paydays.push(day);
  }
  return paydays.sort();
}

const jobKey = (personId: number, employerUuid: string): string => `${personId}:${employerUuid}`;

/** What a regular payday takes and withholds, by job: the middle of its last few with no bonus or vest on them. */
async function typicalPaydays(today: string): Promise<Map<string, Payday>> {
  const counts = paycheckCountsAs.enum;
  const { rows } = await sql<{ person_id: number; employer_uuid: string; checks: { pay_date: string; regular: string }[]; gross: string; pre_tax: string; pre_tax_retirement: string; federal: string; state: string }>`
    WITH stubs AS (
      SELECT p.id, p.person_id, e.uuid AS employer_uuid, p.gross_pay AS gross, p.pay_date,
             COALESCE(sum(l.amount) FILTER (WHERE c.counts_as = ${counts.regular_pay}), 0) AS regular,
             COALESCE(sum(l.amount) FILTER (WHERE ${preTaxLineSql}), 0) AS pre_tax,
             COALESCE(sum(l.amount) FILTER (WHERE ${preTaxLineSql} AND c.counts_as = ${counts.pretax_retirement_deferral}), 0) AS pre_tax_retirement,
             -COALESCE(sum(l.amount) FILTER (WHERE c.counts_as = ${counts.federal_income_tax}), 0) AS federal,
             -COALESCE(sum(l.amount) FILTER (WHERE c.counts_as = ${counts.state_income_tax}), 0) AS state
        FROM paychecks p
        JOIN employers e ON e.id = p.employer_id
        JOIN paycheck_line_items l ON l.paycheck_id = p.id
        JOIN paycheck_categories c ON c.id = l.category_id
        JOIN paycheck_categories g ON g.id = c.parent_id
       WHERE p.pay_date > ${addMonths(today, -12)}::date
       GROUP BY p.id, e.uuid
      HAVING bool_or(c.counts_as = ${counts.regular_pay})
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY person_id, employer_uuid ORDER BY
               EXISTS (SELECT 1 FROM paycheck_line_items l JOIN paycheck_categories c ON c.id = l.category_id
                        WHERE l.paycheck_id = stubs.id AND l.amount > 0 AND c.counts_as IN (${counts.stock_vest_pay}, ${counts.irregular_pay}, ${counts.commission_pay})),
               pay_date DESC, id DESC) AS nth
        FROM stubs
    )
    SELECT person_id, employer_uuid,
           (SELECT json_agg(json_build_object('pay_date', s.pay_date::text, 'regular', s.regular::text)) FROM stubs s WHERE s.person_id = ranked.person_id AND s.employer_uuid = ranked.employer_uuid) AS checks,
           gross, pre_tax, pre_tax_retirement, federal, state FROM ranked WHERE nth <= ${RECENT_PAYDAYS}
  `.execute(getDb());
  const byJob = new Map<string, Payday[]>();
  for (const row of rows) {
    const [gross, taken, retirement] = [numericToCents(row.gross), numericToCents(row.pre_tax), numericToCents(row.pre_tax_retirement)];
    const day = { checks: row.checks.map((check) => ({ day: check.pay_date, cents: numericToCents(check.regular) })), wages: gross + taken, medicareWages: gross + taken - retirement, federalWithheld: numericToCents(row.federal), stateWithheld: numericToCents(row.state) };
    const key = jobKey(row.person_id, row.employer_uuid);
    byJob.set(key, [...(byJob.get(key) ?? []), day]);
  }
  // One whole payday, the middle one by its wages, so its parts belong together.
  return new Map([...byJob].flatMap(([key, days]) => {
    const middle = days.sort((a, b) => a.wages - b.wages)[Math.floor(days.length / 2)];
    return middle === undefined ? [] : [[key, middle] as const];
  }));
}

const WEEKLY_STEPS: Readonly<Record<number, number>> = { 52: 7, 26: 14, 13: 28 };

/** Two paydays this far apart or less, with one a half month after the other. */
const HALF_MONTH_DAYS = 20;

/** Whether a job paid twice a month was paid on the second of its month's two days: the one before it was that month's too. */
function secondOfItsMonth(paydays: readonly string[], last: string): boolean {
  const previous = paydays[paydays.length - 2];
  if (previous !== undefined && previous >= addDays(last, -HALF_MONTH_DAYS)) return previous.slice(0, 7) === last.slice(0, 7);
  return Number(last.slice(8)) > 15;
}

/**
 * Whether a job pays on the 1st, which a weekend or a holiday moves to the end of the month before,
 * so January's always comes in December. Not one with a payday on the days just after (the 3rd's
 * moved back, or the 1st's moved on), nor one that dates January's January 1.
 */
function paidOnTheFirst(paydays: readonly string[]): boolean {
  const count = (from: number, to: number) => paydays.filter((date) => Number(date.slice(8)) >= from && Number(date.slice(8)) <= to).length;
  const firsts = count(1, 1);
  return firsts > 0 && firsts >= count(28, 31) && count(2, 5) === 0 && !paydays.some((date) => date.endsWith('-01-01'));
}

/** The paydays left in its year after `last`, for a job paid monthly or twice a month. */
function leftByTheMonth(paydays: readonly string[], last: string, perYear: 12 | 24): number {
  const [month, day] = [Number(last.slice(5, 7)), Number(last.slice(8))];
  if (paidOnTheFirst(paydays)) {
    const onFirst = perYear === 12 || day === 1 || day >= 28;
    const paidFor = month + (day >= 28 ? 1 : 0);
    if (perYear === 12) return 13 - paidFor;
    return onFirst ? 2 * (13 - paidFor) : 25 - 2 * month;
  }
  return perYear === 12 ? 12 - month : 2 * (12 - month) + (secondOfItsMonth(paydays, last) ? 0 : 1);
}

/** The paydays of `year` after a job's last one of `paydays` (in order), at `perYear` a year. */
export function paydaysToCome(paydays: readonly string[], perYear: number, year: number): number {
  const last = paydays[paydays.length - 1];
  if (last === undefined) return perYear;
  const lastYear = Number(last.slice(0, 4));
  // Paid by the month, a year has its 12 or 24, whatever the days of the month.
  if (perYear === 12 || perYear === 24) return year === lastYear ? leftByTheMonth(paydays, last, perYear) : year > lastYear ? perYear : 0;
  // Paid by the week, a year isn't a whole number of paydays, and one due on January 1 comes the day before.
  const step = WEEKLY_STEPS[perYear] ?? 365.25 / perYear;
  let count = 0;
  for (let k = 1; k <= perYear * 3; k++) {
    const due = addDays(last, Math.round(k * step));
    const day = due.endsWith('-01-01') ? addDays(due, -1) : due;
    if (day > `${year}-12-31`) break;
    if (day >= `${year}-01-01`) count += 1;
  }
  return count;
}

/** The people whose pay a return counts: its one person, or the household's adults. */
export const peopleOn = (people: readonly TaxPerson[], personId: number | null): TaxPerson[] =>
  people.filter((person) => (personId === null ? isAdultRelationship(person.relationship) : person.id === personId));

/** Each year's pay from `years`, of everyone in `people`, by year. */
export async function payOfYears(years: readonly number[], people: readonly TaxPerson[], today: string): Promise<Map<number, JobYear[]>> {
  const thisYear = Number(today.slice(0, 4));
  const ahead = years.some((year) => year >= thisYear);
  const hints = ahead && people.length > 0 ? await paycheckHintsOf(today, people) : [];
  const typical = ahead ? await typicalPaydays(today) : new Map<string, Payday>();
  const names = new Map(people.map((person) => [person.id, { id: person.id, uuid: person.uuid, name: person.name }]));

  const result = new Map<number, JobYear[]>();
  for (const year of years) {
    const figures = await loadFigures({ taxYear: year });
    const jobs = new Map<string, JobYear>();
    for (const [personId, person] of names) {
      for (const { employer, stubs, w2 } of figures.employers.get(yearKey(personId, year)) ?? []) {
        const counted = (kind: 'federal_income_tax' | 'state_income_tax' | 'irregular_pay' | 'commission_pay' | 'stock_vest_pay') => stubs?.byCountsAs[kind]?.cents ?? 0;
        const wages = (stubs?.grossCents ?? 0) + (stubs?.preTaxCents ?? 0);
        jobs.set(jobKey(personId, employer.uuid), {
          person,
          employer,
          source: w2 ? 'w2' : 'paychecks',
          wages: w2 ? w2.boxes.wages : wages,
          medicareWages: w2 ? w2.boxes.medicare_wages : wages - (stubs?.preTaxRetirementCents ?? 0),
          federalWithheld: w2 ? w2.boxes.federal_income_tax : 0 - counted('federal_income_tax'),
          stateWithheld: w2 ? w2.stateIncomeTaxCents : 0 - counted('state_income_tax'),
          supplemental: counted('irregular_pay') + counted('commission_pay') + counted('stock_vest_pay'),
          toCome: 0,
        });
      }
    }
    if (year >= thisYear) {
      for (const hint of hints) {
        const person = people.find((one) => one.uuid === hint.person_uuid);
        if (!person) continue;
        for (const job of hint.jobs) {
          const key = jobKey(person.id, job.employer.uuid);
          const payday = typical.get(key);
          const had = jobs.get(key);
          if (!job.current || job.paychecks_a_year === null || !payday || had?.source === 'w2') continue;
          const toCome = paydaysToCome(paydaysOf(payday.checks, job.paychecks_a_year), job.paychecks_a_year, year);
          const start = had ?? emptyJobYear({ id: person.id, uuid: person.uuid, name: person.name }, { uuid: job.employer.uuid, name: job.employer.name });
          jobs.set(key, {
            ...start,
            wages: start.wages + payday.wages * toCome,
            medicareWages: start.medicareWages + payday.medicareWages * toCome,
            federalWithheld: start.federalWithheld + payday.federalWithheld * toCome,
            stateWithheld: start.stateWithheld + payday.stateWithheld * toCome,
            toCome,
          });
        }
      }
    }
    result.set(year, [...jobs.values()].sort((a, b) => b.wages - a.wages || a.employer.name.localeCompare(b.employer.name)));
  }
  return result;
}
