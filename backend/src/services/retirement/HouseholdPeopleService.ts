import { sql } from 'kysely';
import { RETIREMENT_LIMITS, adultAgeProblem, isAdultRelationship, type HouseholdPersonCreateInput, type HouseholdPersonUpdateInput } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { createLogger } from '../../utils/logger.js';
import { invalidReferenceNamed, invalidRow, limitReached, personInUse, personNotFound, selfExists, type PersonUse } from './RetirementError.js';
import { personHasPaychecks } from '../paychecks/PaycheckError.js';
import { personHasStockGrants } from '../stockGrants/StockGrantError.js';
import { personHasTaxFilings } from '../taxFilings/TaxFilingError.js';
import { personHasW2s } from '../w2s/W2Error.js';
import { personHasClosedPayYears } from '../payYears/PayYearError.js';

const logger = createLogger({ service: 'HouseholdPeopleService' });

/** pg_advisory_xact_lock's class for a ledger's household people, while one is added ('HHPP'). */
const HOUSEHOLD_PEOPLE_LOCK_CLASS = 0x48485050;

/**
 * The household's people: the members, spouses and children a retirement plan models. Shared
 * household data on getDb() (RLS): any member reads and edits them. `user_id` is a label only, a
 * member of this ledger, never used for access; it is answered only while that user is still a
 * member of the ledger (one who has left is no one's label here, and their global id isn't shown).
 */

/** user_id while that user is a member of the current ledger, else null (tenant_users has no RLS: filtered here). */
const memberUserId = sql<number | null>`CASE WHEN EXISTS (
    SELECT 1 FROM tenant_users tu WHERE tu.tenant_id = current_tenant_id() AND tu.user_id = household_people.user_id
  ) THEN household_people.user_id END`.as('user_id');

const PERSON_COLUMNS = [
  'id',
  'uuid',
  'name',
  'birth_date',
  'relationship',
  'sex',
  'sort_order',
  'in_high_school',
  'former_spouse_benefit_at_fra',
  'former_spouse_birth_date',
  'former_spouse_marriage_years',
  'former_spouse_divorce_date',
  'former_spouse_death_date',
  'created_at',
  'updated_at',
] as const;

function personQuery() {
  return getDb().selectFrom('household_people').select([...PERSON_COLUMNS, memberUserId]);
}

type PersonRow = Awaited<ReturnType<typeof personById>>;

/** A person as the API answers them: the former spouse's columns as one object (null without one). */
export function householdPersonAnswer(row: PersonRow) {
  const {
    former_spouse_benefit_at_fra: benefit,
    former_spouse_birth_date: birthDate,
    former_spouse_marriage_years: years,
    former_spouse_divorce_date: divorceDate,
    former_spouse_death_date: deathDate,
    ...rest
  } = row;
  return {
    ...rest,
    former_spouse:
      benefit === null || birthDate === null || years === null
        ? null
        : { benefit_at_fra: String(benefit), birth_date: birthDate, marriage_years: years, divorce_date: divorceDate, death_date: deathDate },
  };
}

/**
 * The former spouse's columns for a write, refusing what doesn't fit: a former spouse only for an
 * adult (isAdultRelationship), in_high_school only for a child, and no date after the household's
 * today.
 */
async function familyColumns(input: HouseholdPersonUpdateInput, relationship: string) {
  if (input.in_high_school === true && relationship !== 'child') throw invalidRow({ field: 'in_high_school', message: 'Only a child can be marked still in high school.' });
  const former = input.former_spouse;
  if (former === undefined) return { ...(input.in_high_school !== undefined && { in_high_school: input.in_high_school }) };
  if (former !== null && !isAdultRelationship(relationship)) {
    throw invalidRow({ field: 'former_spouse', message: 'A former spouse is recorded for one of the household’s adults (self, spouse or partner).' });
  }
  if (former !== null) {
    const today = await appToday();
    for (const [field, day] of [
      ['birth_date', former.birth_date],
      ['divorce_date', former.divorce_date],
      ['death_date', former.death_date],
    ] as const) {
      if (day && day > today) throw invalidRow({ field: `former_spouse.${field}`, message: 'A former spouse’s dates can’t be after today.' });
    }
    // In order: born, then divorced, and a death after the birth.
    if (former.divorce_date && former.divorce_date < former.birth_date) throw invalidRow({ field: 'former_spouse.divorce_date', message: 'The divorce can’t be before the former spouse’s birth.' });
    if (former.death_date && former.death_date < former.birth_date) throw invalidRow({ field: 'former_spouse.death_date', message: 'The former spouse’s death can’t be before their birth.' });
  }
  return {
    ...(input.in_high_school !== undefined && { in_high_school: input.in_high_school }),
    former_spouse_benefit_at_fra: former?.benefit_at_fra ?? null,
    former_spouse_birth_date: former?.birth_date ?? null,
    former_spouse_marriage_years: former?.marriage_years ?? null,
    former_spouse_divorce_date: former?.divorce_date ?? null,
    former_spouse_death_date: former?.death_date ?? null,
  };
}

/** Refuse a user id that isn't a member of the current ledger (400 INVALID_REFERENCE, naming user_id). */
async function refuseNonMember(userId: number | null | undefined): Promise<void> {
  if (userId === undefined || userId === null) return;
  // tenant_users has no RLS: filtered on the current ledger here.
  const member = await getDb()
    .selectFrom('tenant_users')
    .select('user_id')
    .where('tenant_id', '=', sql<number>`current_tenant_id()`)
    .where('user_id', '=', userId)
    .executeTakeFirst();
  if (!member) throw invalidReferenceNamed('user_id', 'user_id does not name a member of this tenant');
}

/** Refuse a birth date after the household's today: no plan models someone not yet born (and its horizon stays bounded). */
async function refuseFutureBirth(birthDate: string | undefined): Promise<void> {
  if (birthDate === undefined) return;
  if (birthDate > (await appToday())) throw invalidRow({ field: 'birth_date', message: 'A birth date can’t be after today.' });
}

/** Refuse a self, spouse or partner younger than an adult of a plan on the household's today (adultAgeProblem). */
async function refuseChildAdult(birthDate: string, relationship: string): Promise<void> {
  const problem = adultAgeProblem(birthDate, relationship, await appToday());
  if (problem) throw invalidRow(problem);
}

/**
 * Refuse a second 'self' (409 SELF_EXISTS): the plans' "you" is one person. Under the household's
 * people lock, so two at once are counted one after the other.
 */
async function refuseSecondSelf(relationship: string, exceptId: number | null): Promise<void> {
  if (relationship !== 'self') return;
  await sql`SELECT pg_advisory_xact_lock(${HOUSEHOLD_PEOPLE_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb());
  let query = getDb().selectFrom('household_people').select('id').where('relationship', '=', 'self');
  if (exceptId !== null) query = query.where('id', '!=', exceptId);
  if (await query.executeTakeFirst()) throw selfExists();
}

export async function listHouseholdPeople() {
  const people = await personQuery().orderBy('sort_order').orderBy('birth_date').orderBy('id').execute();
  return { people: people.map(householdPersonAnswer) };
}

/**
 * The person a uuid names, or a 404. `lock`: FOR UPDATE, to change or delete them; `reference`:
 * FOR KEY SHARE, held until a row naming them is written, so a delete at the same time either
 * waits and then counts that row, or goes first and this answers 404.
 */
export async function personByUuid(uuid: string, { lock = false, reference = false } = {}) {
  const query = personQuery().where('uuid', '=', uuid);
  const person = await (lock ? query.forUpdate() : reference ? query.forKeyShare() : query).executeTakeFirst();
  if (!person) throw personNotFound();
  return person;
}

function personById(id: number) {
  return personQuery().where('id', '=', id).executeTakeFirstOrThrow();
}

/** Add a person: at most RETIREMENT_LIMITS.household_people in a household (409 HOUSEHOLD_PEOPLE_LIMIT), counted under a ledger-wide lock. */
export async function createHouseholdPerson(input: HouseholdPersonCreateInput, userId: number) {
  await refuseNonMember(input.user_id);
  await refuseFutureBirth(input.birth_date);
  await refuseChildAdult(input.birth_date, input.relationship);
  const family = await familyColumns(input, input.relationship);
  await sql`SELECT pg_advisory_xact_lock(${HOUSEHOLD_PEOPLE_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb());
  await refuseSecondSelf(input.relationship, null);
  const { count } = await getDb().selectFrom('household_people').select((eb) => eb.fn.countAll<string>().as('count')).executeTakeFirstOrThrow();
  const limit = RETIREMENT_LIMITS.household_people;
  if (Number(count) >= limit) {
    throw limitReached('HOUSEHOLD_PEOPLE_LIMIT', `A household has at most ${limit} people. Delete someone the plans no longer need first.`, limit);
  }
  const { id } = await getDb()
    .insertInto('household_people')
    .values({
      name: input.name,
      birth_date: input.birth_date,
      relationship: input.relationship,
      user_id: input.user_id ?? null,
      sex: input.sex ?? null,
      sort_order: input.sort_order ?? 0,
      ...family,
      created_by_user_id: userId,
      updated_by_user_id: userId,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  logger.info({ personId: id }, 'Household person created');
  return householdPersonAnswer(await personById(id));
}

export async function updateHouseholdPerson(uuid: string, input: HouseholdPersonUpdateInput, userId: number) {
  const person = await personByUuid(uuid, { lock: true });
  await refuseNonMember(input.user_id);
  await refuseFutureBirth(input.birth_date);
  const relationship = input.relationship ?? person.relationship;
  // An adult's age and the one self, when the write changes the birth date or the relationship.
  if (input.birth_date !== undefined || input.relationship !== undefined) await refuseChildAdult(input.birth_date ?? person.birth_date, relationship);
  if (input.relationship !== undefined && input.relationship !== person.relationship) await refuseSecondSelf(relationship, person.id);
  const family = await familyColumns(input, relationship);
  // A former spouse is an adult's, and still in high school a child's: a change of relationship takes off what no longer fits.
  const cleared = {
    ...(!isAdultRelationship(relationship) && input.former_spouse === undefined && person.former_spouse_benefit_at_fra !== null
      ? { former_spouse_benefit_at_fra: null, former_spouse_birth_date: null, former_spouse_marriage_years: null, former_spouse_divorce_date: null, former_spouse_death_date: null }
      : {}),
    ...(relationship !== 'child' && input.in_high_school === undefined && person.in_high_school ? { in_high_school: false } : {}),
  };
  await getDb()
    .updateTable('household_people')
    .set({
      ...(input.name !== undefined && { name: input.name }),
      ...(input.birth_date !== undefined && { birth_date: input.birth_date }),
      ...(input.relationship !== undefined && { relationship: input.relationship }),
      ...(input.user_id !== undefined && { user_id: input.user_id }),
      ...(input.sex !== undefined && { sex: input.sex }),
      ...(input.sort_order !== undefined && { sort_order: input.sort_order }),
      ...cleared,
      ...family,
      updated_by_user_id: userId,
    })
    .where('id', '=', person.id)
    .execute();
  return householdPersonAnswer(await personById(person.id));
}

/**
 * Where a person is used, as the plans read them: one of a plan's people, in the plan (a row kept
 * out of it, in_plan false as the plan reads it, only holds their figures, and goes with them); a
 * spending fate's milestone; a cash flow's start, end or owner. A scenario's row counts only for
 * the fields it overrides (its other columns are never read), and a scenario's removal of a base
 * flow not at all (it removes the flow, whatever it was written with).
 */
async function personUses(personId: number): Promise<PersonUse[]> {
  const { rows } = await sql<PersonUse>`
    SELECT p.uuid AS plan_uuid, p.name AS plan_name, p.parent_plan_id IS NOT NULL AS is_scenario, 'plan_person' AS kind, NULL::text AS name
      FROM retirement_plan_people r JOIN retirement_plans p ON p.id = r.plan_id
      LEFT JOIN retirement_plan_people b ON b.plan_id = p.parent_plan_id AND b.person_id = r.person_id
     WHERE r.person_id = ${personId}
       AND CASE WHEN p.parent_plan_id IS NULL OR 'in_plan' = ANY(r.overridden_fields) THEN r.in_plan ELSE COALESCE(b.in_plan, true) END
    UNION ALL
    SELECT p.uuid, p.name, p.parent_plan_id IS NOT NULL, 'spending', bi.name::text
      FROM retirement_spending_items r
      JOIN retirement_plans p ON p.id = r.plan_id
      JOIN budget_items bi ON bi.id = r.budget_item_id
     WHERE r.milestone_person_id = ${personId} AND (p.parent_plan_id IS NULL OR 'fate' = ANY(r.overridden_fields))
    UNION ALL
    SELECT p.uuid, p.name, p.parent_plan_id IS NOT NULL, 'cash_flow', f.name::text
      FROM retirement_cash_flows f JOIN retirement_plans p ON p.id = f.plan_id
     WHERE NOT f.excluded AND (
             (f.start_person_id = ${personId} AND (f.overrides_cash_flow_id IS NULL OR 'start_kind' = ANY(f.overridden_fields)))
          OR (f.end_person_id = ${personId} AND (f.overrides_cash_flow_id IS NULL OR 'end_kind' = ANY(f.overridden_fields)))
          OR (f.owner_person_id = ${personId} AND (f.overrides_cash_flow_id IS NULL OR 'owner_person_id' = ANY(f.overridden_fields))))
     ORDER BY 2, 1, 4, 5
  `.execute(getDb());
  return rows;
}

/** A group's fields, for taking them out of a removed flow's overrides with the reference. */
const START_FIELDS = sql`ARRAY['start_kind', 'start_person_id', 'start_age_years', 'start_date']::text[]`;
const END_FIELDS = sql`ARRAY['end_kind', 'end_person_id', 'end_age_years', 'end_date']::text[]`;

/**
 * The references to a person that nothing reads (see personUses), cleared before the delete, so
 * the keys don't refuse it: a scenario row's columns it doesn't override, and a removed flow's
 * (whose change loses that part, the flow being removed anyway). Rows are written so already
 * (neutralizeScenarioRow); this catches what an older write left.
 */
async function clearUnreadReferences(personId: number): Promise<void> {
  await sql`
    UPDATE retirement_spending_items r
       SET fate = 'continues', change_percent = NULL, milestone_kind = NULL, milestone_person_id = NULL, milestone_age_years = NULL, milestone_date = NULL
      FROM retirement_plans p
     WHERE p.id = r.plan_id AND p.parent_plan_id IS NOT NULL
       AND r.milestone_person_id = ${personId} AND NOT ('fate' = ANY(r.overridden_fields))
  `.execute(getDb());
  const unread = (lead: string) => sql`(f.overrides_cash_flow_id IS NOT NULL AND (f.excluded OR NOT (${lead}::text = ANY(f.overridden_fields))))`;
  await sql`
    UPDATE retirement_cash_flows f
       SET start_kind = 'now', start_person_id = NULL, start_age_years = NULL, start_date = NULL,
           overridden_fields = ARRAY(SELECT x FROM unnest(f.overridden_fields) x WHERE x <> ALL(${START_FIELDS}))
     WHERE f.start_person_id = ${personId} AND ${unread('start_kind')}
  `.execute(getDb());
  await sql`
    UPDATE retirement_cash_flows f
       SET end_kind = 'never', end_person_id = NULL, end_age_years = NULL, end_date = NULL,
           overridden_fields = ARRAY(SELECT x FROM unnest(f.overridden_fields) x WHERE x <> ALL(${END_FIELDS}))
     WHERE f.end_person_id = ${personId} AND ${unread('end_kind')}
  `.execute(getDb());
  await sql`
    UPDATE retirement_cash_flows f
       SET owner_person_id = NULL, overridden_fields = array_remove(f.overridden_fields, 'owner_person_id')
     WHERE f.owner_person_id = ${personId} AND ${unread('owner_person_id')}
  `.execute(getDb());
}

/**
 * Delete a person: refused (409 PERSON_IN_USE, naming where) while any plan uses them, as one of
 * its people, a milestone or a cash flow's start, end or owner (personUses), and (409
 * PERSON_HAS_PAYCHECKS, PERSON_HAS_W2S, PERSON_HAS_STOCK_GRANTS, PERSON_HAS_TAX_FILINGS, PERSON_HAS_CLOSED_PAY_YEARS) while
 * any paycheck, W-2, stock grant, tax filing of theirs alone or closed pay year is theirs. An account they own is left without an owner. The plans are locked
 * first, then the person, so a plan row added at the same time waits for the delete and then
 * fails its reference check, or the delete waits for it and counts it.
 */
export async function deleteHouseholdPerson(uuid: string): Promise<void> {
  // The plans first, as their writes and deletes take them (the base, then its scenarios), and
  // the person after, as a plan's write takes its person after its plan: the delete waits for a
  // plan write or a plan's delete in flight rather than meeting it in a deadlock.
  await sql`SELECT id FROM retirement_plans ORDER BY parent_plan_id NULLS FIRST, id FOR NO KEY UPDATE`.execute(getDb());
  const person = await personByUuid(uuid, { lock: true });
  const uses = await personUses(person.id);
  if (uses.length > 0) throw personInUse(uses);
  // Their paychecks and W-2s: records of pay, kept (the keys from paychecks and w2s are
  // RESTRICT). One written for them meanwhile holds their row FOR KEY SHARE, so the lock above
  // waits for it.
  const records = await sql<{ paychecks: number; w2s: number; grants: number; filings: number }>`
    SELECT (SELECT count(*)::int FROM paychecks WHERE person_id = ${person.id}) AS paychecks,
           (SELECT count(*)::int FROM w2s WHERE person_id = ${person.id}) AS w2s,
           (SELECT count(*)::int FROM stock_grants WHERE person_id = ${person.id}) AS grants,
           (SELECT count(*)::int FROM tax_filings WHERE person_id = ${person.id}) AS filings
  `.execute(getDb());
  const paycheckCount = records.rows[0]?.paychecks ?? 0;
  if (paycheckCount > 0) throw personHasPaychecks(paycheckCount);
  const w2Count = records.rows[0]?.w2s ?? 0;
  if (w2Count > 0) throw personHasW2s(w2Count);
  const grantCount = records.rows[0]?.grants ?? 0;
  if (grantCount > 0) throw personHasStockGrants(grantCount);
  const filingCount = records.rows[0]?.filings ?? 0;
  if (filingCount > 0) throw personHasTaxFilings(filingCount);
  // A closed pay year keeps them too (one with nothing in it can be closed): a ledger admin
  // reopens it first. A close at the same time holds their row FOR KEY SHARE, as above; a
  // reopened year's row is nothing but its history, and goes with them.
  const closedYears = await getDb()
    .selectFrom('pay_years')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('person_id', '=', person.id)
    .where('closed_at', 'is not', null)
    .executeTakeFirst();
  if ((closedYears?.n ?? 0) > 0) throw personHasClosedPayYears(closedYears?.n ?? 0);
  await getDb().deleteFrom('pay_years').where('person_id', '=', person.id).execute();
  await clearUnreadReferences(person.id);
  // The plans' rows that keep them out of the plan, with their figures: nothing models them.
  await getDb().deleteFrom('retirement_plan_people').where('person_id', '=', person.id).execute();
  await getDb().deleteFrom('household_people').where('id', '=', person.id).execute();
  logger.info({ personId: person.id }, 'Household person deleted');
}
