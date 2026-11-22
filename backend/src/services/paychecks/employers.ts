import { sql } from 'kysely';
import type { EmployerCreateBody, EmployerListQuery, EmployerResponse, EmployerUpdateBody } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { errorCode, errorConstraint } from '../../utils/errors.js';
import { employerHasPaychecks, employerNameTaken, employerNotFound } from './PaycheckError.js';

/**
 * Who pays a household's paychecks (/api/employers): listed, added, renamed and archived by any
 * member (an import makes them). One with paychecks is archived rather than deleted (409
 * EMPLOYER_HAS_PAYCHECKS; the key from paychecks is RESTRICT); its category rules go with it.
 * Every query runs on the request's tenant transaction (getDb(), RLS).
 */

/** UNIQUE (tenant_id, name_key), name_key being lower(btrim(name)), stored. */
const EMPLOYER_NAME_KEY = 'employers_tenant_id_name_key_key';

const EMPLOYER_SELECT = sql`
  SELECT e.id, e.uuid, e.name, e.notes, e.archived_at, e.created_at, e.updated_at,
         (SELECT count(*)::int FROM paychecks p WHERE p.employer_id = e.id) AS paycheck_count
    FROM employers e`;

interface EmployerRow {
  id: number;
  uuid: string;
  name: string;
  notes: string | null;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
  paycheck_count: number;
}

const employerAnswer = (row: EmployerRow): EmployerResponse => ({
  uuid: row.uuid,
  name: row.name,
  notes: row.notes,
  archived: row.archived_at !== null,
  paycheck_count: row.paycheck_count,
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
});

async function employerById(id: number): Promise<EmployerResponse> {
  const result = await sql<EmployerRow>`${EMPLOYER_SELECT} WHERE e.id = ${id}`.execute(getDb());
  const row = result.rows[0];
  if (!row) throw employerNotFound();
  return employerAnswer(row);
}

/** The employer a uuid names, for a paycheck or a rule to name it (FOR KEY SHARE, held until the row naming it is written), or undefined. */
export async function employerIdByUuid(uuid: string): Promise<number | undefined> {
  const row = await getDb().selectFrom('employers').select('id').where('uuid', '=', uuid).forKeyShare().executeTakeFirst();
  return row?.id;
}

/** GET /api/employers: by name; the archived ones only when asked for. */
export async function listEmployers(query: EmployerListQuery): Promise<{ employers: EmployerResponse[] }> {
  const result = await sql<EmployerRow>`
    ${EMPLOYER_SELECT}
     WHERE ${query.include_archived} OR e.archived_at IS NULL
     ORDER BY e.name_key, e.id
  `.execute(getDb());
  return { employers: result.rows.map(employerAnswer) };
}

const nameTaken = async (name: string, self: number | null): Promise<boolean> => {
  const result = await sql<{ id: number }>`
    SELECT id FROM employers WHERE name_key = lower(btrim(${name}::text)) AND id IS DISTINCT FROM ${self}::int LIMIT 1
  `.execute(getDb());
  return result.rows.length > 0;
};

const isNameTaken = (err: unknown) => errorCode(err) === '23505' && errorConstraint(err) === EMPLOYER_NAME_KEY;

/** POST /api/employers: a name no other employer of the ledger has (409 EMPLOYER_NAME_TAKEN, ignoring case and the spaces around it). */
export async function createEmployer(body: EmployerCreateBody, userId: number): Promise<EmployerResponse> {
  if (await nameTaken(body.name, null)) throw employerNameTaken();
  try {
    const row = await getDb()
      .insertInto('employers')
      .values({ name: body.name, notes: body.notes ?? null, created_by_user_id: userId, updated_by_user_id: userId })
      .returning('id')
      .executeTakeFirstOrThrow();
    return employerById(row.id);
  } catch (err) {
    if (isNameTaken(err)) throw employerNameTaken();
    throw err;
  }
}

/** PUT /api/employers/:uuid: what is given changes; `archived` hides it from the pickers (its paychecks stay). */
export async function updateEmployer(uuid: string, body: EmployerUpdateBody, userId: number): Promise<EmployerResponse> {
  const row = await getDb().selectFrom('employers').select(['id', 'archived_at']).where('uuid', '=', uuid).forUpdate().executeTakeFirst();
  if (!row) throw employerNotFound();
  if (body.name !== undefined && (await nameTaken(body.name, row.id))) throw employerNameTaken();
  try {
    await getDb()
      .updateTable('employers')
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        ...(body.archived !== undefined ? { archived_at: body.archived ? (row.archived_at ?? sql<Date>`now()`) : null } : {}),
        updated_by_user_id: userId,
      })
      .where('id', '=', row.id)
      .execute();
  } catch (err) {
    if (isNameTaken(err)) throw employerNameTaken();
    throw err;
  }
  return employerById(row.id);
}

/** DELETE /api/employers/:uuid: only one no paycheck names (409 EMPLOYER_HAS_PAYCHECKS: archive it instead). */
export async function deleteEmployer(uuid: string): Promise<void> {
  // FOR UPDATE: a paycheck being written for it holds its key (FOR KEY SHARE), so this waits
  // for it and counts it, or the paycheck waits and then finds the employer gone.
  const row = await getDb().selectFrom('employers').select('id').where('uuid', '=', uuid).forUpdate().executeTakeFirst();
  if (!row) throw employerNotFound();
  const used = await sql<{ n: number }>`SELECT count(*)::int AS n FROM paychecks WHERE employer_id = ${row.id}`.execute(getDb());
  const count = used.rows[0]?.n ?? 0;
  if (count > 0) throw employerHasPaychecks(count);
  await getDb().deleteFrom('employers').where('id', '=', row.id).execute();
}
