import { sql } from 'kysely';
import type { HouseholdPersonCreateInput, HouseholdPersonUpdateInput } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { invalidReferenceNamed, personInUse, personNotFound } from './RetirementError.js';

const logger = createLogger({ service: 'HouseholdPeopleService' });

const PERSON_COLUMNS = ['id', 'uuid', 'name', 'birth_date', 'relationship', 'user_id', 'sex', 'sort_order', 'created_at', 'updated_at'] as const;

/**
 * The household's people: the members, spouses and children a retirement plan models. Shared
 * household data on getDb() (RLS): any member reads and edits them. `user_id` is a label only, a
 * member of this ledger, never used for access.
 */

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

export async function listHouseholdPeople() {
  const people = await getDb().selectFrom('household_people').select(PERSON_COLUMNS).orderBy('sort_order').orderBy('birth_date').orderBy('id').execute();
  return { people };
}

/**
 * The person a uuid names, or a 404. `lock`: FOR UPDATE, to change or delete them; `reference`:
 * FOR KEY SHARE, held until a row naming them is written, so a delete at the same time either
 * waits and then counts that row, or goes first and this answers 404.
 */
export async function personByUuid(uuid: string, { lock = false, reference = false } = {}) {
  const query = getDb().selectFrom('household_people').select(PERSON_COLUMNS).where('uuid', '=', uuid);
  const person = await (lock ? query.forUpdate() : reference ? query.forKeyShare() : query).executeTakeFirst();
  if (!person) throw personNotFound();
  return person;
}

export async function createHouseholdPerson(input: HouseholdPersonCreateInput, userId: number) {
  await refuseNonMember(input.user_id);
  const person = await getDb()
    .insertInto('household_people')
    .values({
      name: input.name,
      birth_date: input.birth_date,
      relationship: input.relationship,
      user_id: input.user_id ?? null,
      sex: input.sex ?? null,
      sort_order: input.sort_order ?? 0,
      created_by_user_id: userId,
      updated_by_user_id: userId,
    })
    .returning(PERSON_COLUMNS)
    .executeTakeFirstOrThrow();
  logger.info({ personId: person.id }, 'Household person created');
  return person;
}

export async function updateHouseholdPerson(uuid: string, input: HouseholdPersonUpdateInput, userId: number) {
  const person = await personByUuid(uuid, { lock: true });
  await refuseNonMember(input.user_id);
  return getDb()
    .updateTable('household_people')
    .set({
      ...(input.name !== undefined && { name: input.name }),
      ...(input.birth_date !== undefined && { birth_date: input.birth_date }),
      ...(input.relationship !== undefined && { relationship: input.relationship }),
      ...(input.user_id !== undefined && { user_id: input.user_id }),
      ...(input.sex !== undefined && { sex: input.sex }),
      ...(input.sort_order !== undefined && { sort_order: input.sort_order }),
      updated_by_user_id: userId,
    })
    .where('id', '=', person.id)
    .returning(PERSON_COLUMNS)
    .executeTakeFirstOrThrow();
}

/**
 * Delete a person: refused (409 PERSON_IN_USE) while any plan names them, as one of its people, a
 * milestone or a cash flow's start, end or owner. An account they own is left without an owner.
 * Locked first, so a plan row added at the same time waits for the delete and then fails its
 * reference check, or the delete waits for it and counts it.
 */
export async function deleteHouseholdPerson(uuid: string): Promise<void> {
  const person = await personByUuid(uuid, { lock: true });
  const { rows } = await sql<{ uses: number }>`
    SELECT (SELECT count(*) FROM retirement_plan_people WHERE person_id = ${person.id})
         + (SELECT count(*) FROM retirement_spending_items WHERE milestone_person_id = ${person.id})
         + (SELECT count(*) FROM retirement_cash_flows
             WHERE start_person_id = ${person.id} OR end_person_id = ${person.id} OR owner_person_id = ${person.id}) AS uses
  `.execute(getDb());
  const uses = Number(rows[0]?.uses ?? 0);
  if (uses > 0) throw personInUse(uses);
  await getDb().deleteFrom('household_people').where('id', '=', person.id).execute();
  logger.info({ personId: person.id }, 'Household person deleted');
}
