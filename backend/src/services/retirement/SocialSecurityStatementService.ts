import {
  SS_STATEMENT_STALE_DAYS,
  socialSecurityStatementEarningsSchema,
  socialSecurityStatementEstimatesSchema,
  statementCalibration,
  computePia,
  ssaFiguresOn,
  takesSocialSecurityStatement,
  type HouseholdRelationship,
  type SocialSecurityEstimateAnswer,
  type SocialSecurityStatementAnswer,
  type SocialSecurityStatementEarnings,
  type SocialSecurityStatementEstimates,
  type SsEarningsRecord,
} from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { daysBetween } from '../../utils/calendarDate.js';
import { createLogger } from '../../utils/logger.js';
import { centsToAmount, numericToCents } from '../../utils/money.js';
import { personByUuid } from './HouseholdPeopleService.js';
import { RetirementError } from './RetirementError.js';
import { parseSocialSecurityStatement, StatementParseError, type StatementEstimate } from './socialSecurityStatementXml.js';

const logger = createLogger({ service: 'SocialSecurityStatementService' });

/**
 * A household person's SSA Statement (social_security_statements): the latest one uploaded, parsed
 * on the server (socialSecurityStatementXml.ts), one per person. Shared household data on getDb()
 * (RLS): any member reads, replaces and removes it. A plan reads its earnings record
 * (statementRecordsByPerson) to compute the person's benefit.
 *
 * The record is a person's earnings: nothing of it (nor the file) is logged, only ids.
 */

const COLUMNS = [
  'id',
  'uuid',
  'person_id',
  'statement_date',
  'birth_date',
  'full_retirement_age_months',
  'full_retirement_estimate',
  'estimates',
  'earnings',
  'created_at',
  'updated_at',
] as const;

/** 400 SS_STATEMENT_INVALID: the file isn't one this reads. */
export const statementInvalid = (reason: string): RetirementError =>
  new RetirementError(
    400,
    'SS_STATEMENT_INVALID',
    `This isn’t a Social Security Statement data file we can read: ${reason}. Download it from my Social Security (ssa.gov/myaccount) with “Download Statement data” and upload that XML file as it is.`,
  );

/** 400 SS_STATEMENT_NOT_ADULT: a child's (or another's) statement isn't used by a plan. */
const notAnAdult = (): RetirementError =>
  new RetirementError(400, 'SS_STATEMENT_NOT_ADULT', 'Only an adult of the household (self, spouse or partner) has a Social Security statement in a plan.');

/** 404: the person has no statement. */
const noStatement = (): RetirementError => new RetirementError(404, 'NOT_FOUND', 'This person has no Social Security statement');

type Row = {
  id: number;
  uuid: string;
  person_id: number;
  statement_date: string;
  birth_date: string | null;
  full_retirement_age_months: number | null;
  full_retirement_estimate: string | null;
  estimates: unknown;
  earnings: unknown;
  created_at: Date | string;
  updated_at: Date | string;
};

const EMPTY_ESTIMATES: SocialSecurityStatementEstimates = {
  by_age: [],
  early: null,
  delayed: null,
  disability_cents: null,
  death_benefit_cents: null,
  survivors: { child_cents: null, family_cents: null, retired_spouse_cents: null, spouse_with_child_cents: null },
};

const estimatesOf = (stored: unknown): SocialSecurityStatementEstimates => {
  const parsed = socialSecurityStatementEstimatesSchema.safeParse(stored);
  return parsed.success ? parsed.data : EMPTY_ESTIMATES;
};

const earningsOf = (stored: unknown): SocialSecurityStatementEarnings => {
  const parsed = socialSecurityStatementEarningsSchema.safeParse(stored);
  return parsed.success ? parsed.data : [];
};

/** The plan's view of a stored statement: the posted Social Security earnings in cents, and SSA's estimate at full retirement age. */
export function recordOf(row: Pick<Row, 'statement_date' | 'full_retirement_estimate' | 'earnings'>): SsEarningsRecord {
  return {
    statement_date: row.statement_date,
    earnings: earningsOf(row.earnings)
      .filter((e) => e.fica !== null)
      .map((e) => ({ year: e.year, cents: numericToCents(e.fica) })),
    unposted_years: earningsOf(row.earnings)
      .filter((e) => e.fica === null)
      .map((e) => e.year),
    fra_estimate_cents: row.full_retirement_estimate === null ? null : numericToCents(row.full_retirement_estimate),
  };
}

const instantText = (value: Date | string): string => (value instanceof Date ? value.toISOString() : value);
const amountOrNull = (cents: number | null): string | null => (cents === null ? null : centsToAmount(cents));
const estimateAnswer = (estimate: { age_months: number; monthly_cents: number } | null): SocialSecurityEstimateAnswer | null =>
  estimate === null ? null : { age_months: estimate.age_months, monthly: centsToAmount(estimate.monthly_cents) };

async function answerOf(row: Row, person: { uuid: string; birth_date: string }): Promise<SocialSecurityStatementAnswer> {
  const today = await appToday();
  const estimates = estimatesOf(row.estimates);
  const record = recordOf(row);
  const ageDays = Math.max(0, daysBetween(row.statement_date, today));
  // The statement's own posted years by the figures of its date: the credits it shows. Checked
  // against SSA's estimate with the person's birth date, as the plan's projection is (a statement's
  // that differs is said on the page).
  const birthDate = person.birth_date;
  const posted = computePia(record.earnings, birthDate, ssaFiguresOn(row.statement_date));
  const calibration = statementCalibration(record, birthDate);
  return {
    uuid: row.uuid,
    person_uuid: person.uuid,
    statement_date: row.statement_date,
    age_days: ageDays,
    stale: ageDays > SS_STATEMENT_STALE_DAYS,
    birth_date: row.birth_date,
    birth_date_matches: row.birth_date === null ? null : row.birth_date === person.birth_date,
    full_retirement_age_months: row.full_retirement_age_months,
    full_retirement_estimate: row.full_retirement_estimate === null ? null : centsToAmount(numericToCents(row.full_retirement_estimate)),
    estimates: {
      by_age: estimates.by_age.map((e) => ({ age_months: e.age_months, monthly: centsToAmount(e.monthly_cents) })),
      early: estimateAnswer(estimates.early),
      delayed: estimateAnswer(estimates.delayed),
      disability: amountOrNull(estimates.disability_cents),
      death_benefit: amountOrNull(estimates.death_benefit_cents),
      survivors: {
        child: amountOrNull(estimates.survivors.child_cents),
        family: amountOrNull(estimates.survivors.family_cents),
        retired_spouse: amountOrNull(estimates.survivors.retired_spouse_cents),
        spouse_with_child: amountOrNull(estimates.survivors.spouse_with_child_cents),
      },
    },
    earnings: earningsOf(row.earnings),
    computed: {
      credits: posted.credits,
      insured: posted.insured,
      statement_assumption_benefit: centsToAmount(calibration.ours_cents),
      difference_percent: calibration.difference_percent === null ? null : Math.round(calibration.difference_percent * 100) / 100,
      differs: calibration.differs,
    },
    created_at: instantText(row.created_at),
    updated_at: instantText(row.updated_at),
  };
}

/** The person a statement is for, refused unless an adult. FOR KEY SHARE, so a delete at the same time waits or goes first (404). */
async function adultPerson(uuid: string) {
  const person = await personByUuid(uuid, { reference: true });
  if (!takesSocialSecurityStatement(person.relationship as HouseholdRelationship)) throw notAnAdult();
  return person;
}

/** The person's statement, or null. */
export async function getSocialSecurityStatement(personUuid: string): Promise<SocialSecurityStatementAnswer | null> {
  const person = await personByUuid(personUuid);
  const row = await getDb().selectFrom('social_security_statements').select(COLUMNS).where('person_id', '=', person.id).executeTakeFirst();
  return row ? answerOf(row, person) : null;
}

const storedEstimate = (estimate: StatementEstimate | null) => (estimate === null ? null : { age_months: estimate.age_months, monthly_cents: estimate.monthly_cents });

/**
 * Save a statement from its file's text, replacing the person's last one. Refused: a person not of
 * this ledger (404), not an adult (400 SS_STATEMENT_NOT_ADULT), a file this can't read (400
 * SS_STATEMENT_INVALID).
 */
export async function putSocialSecurityStatement(personUuid: string, xml: string, userId: number): Promise<SocialSecurityStatementAnswer> {
  const person = await adultPerson(personUuid);
  let parsed;
  try {
    parsed = parseSocialSecurityStatement(xml);
  } catch (err) {
    if (err instanceof StatementParseError) throw statementInvalid(err.reason);
    throw err;
  }
  // A date after the household's today would count later years as the statement's and never go stale.
  if (parsed.statement_date > (await appToday())) throw statementInvalid('it is dated after today');
  const estimates: SocialSecurityStatementEstimates = {
    by_age: parsed.by_age.map((e) => ({ age_months: e.age_months, monthly_cents: e.monthly_cents })),
    early: storedEstimate(parsed.early),
    delayed: storedEstimate(parsed.delayed),
    disability_cents: parsed.disability_cents,
    death_benefit_cents: parsed.death_benefit_cents,
    survivors: parsed.survivors,
  };
  const earnings: SocialSecurityStatementEarnings = parsed.earnings.map((e) => ({
    year: e.year,
    fica: e.fica_cents === null ? null : centsToAmount(e.fica_cents),
    medicare: e.medicare_cents === null ? null : centsToAmount(e.medicare_cents),
  }));
  const values = {
    statement_date: parsed.statement_date,
    birth_date: parsed.birth_date,
    full_retirement_age_months: parsed.full ? parsed.full.age_months : null,
    full_retirement_estimate: parsed.full ? centsToAmount(parsed.full.monthly_cents) : null,
    estimates: JSON.stringify(estimates),
    earnings: JSON.stringify(earnings),
    updated_by_user_id: userId,
  };
  const row = await getDb()
    .insertInto('social_security_statements')
    .values({ ...values, person_id: person.id, created_by_user_id: userId })
    .onConflict((oc) => oc.columns(['tenant_id', 'person_id']).doUpdateSet(values))
    .returning(COLUMNS)
    .executeTakeFirstOrThrow();
  logger.info({ personId: person.id, statementId: row.id }, 'Social Security statement saved');
  return answerOf(row, person);
}

/** Remove the person's statement (404 when they have none): the plan goes back to the typed benefit. */
export async function deleteSocialSecurityStatement(personUuid: string): Promise<void> {
  const person = await personByUuid(personUuid, { reference: true });
  const deleted = await getDb().deleteFrom('social_security_statements').where('person_id', '=', person.id).returning('id').executeTakeFirst();
  if (!deleted) throw noStatement();
  logger.info({ personId: person.id, statementId: deleted.id }, 'Social Security statement removed');
}

/**
 * The earnings records a plan reads, by person id: the adults' statements with posted earnings. One
 * with none (estimates only, or nothing posted yet) gives the plan nothing to compute from: the
 * typed benefit stays.
 */
export async function statementRecordsByPerson(): Promise<Map<number, SsEarningsRecord>> {
  const rows = await getDb()
    .selectFrom('social_security_statements as s')
    .innerJoin('household_people as p', 'p.id', 's.person_id')
    .select(['s.person_id', 's.statement_date', 's.full_retirement_estimate', 's.earnings', 'p.relationship'])
    .execute();
  return new Map(
    rows
      .filter((r) => takesSocialSecurityStatement(r.relationship as HouseholdRelationship))
      .map((r) => [r.person_id, recordOf(r)] as const)
      .filter(([, record]) => record.earnings.length > 0),
  );
}
