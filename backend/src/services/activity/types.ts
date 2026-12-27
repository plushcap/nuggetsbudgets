import { ACTIVITY_KINDS, ACTIVITY_KIND_INFO, activityGroupOf, activityKind, activityName, type ActivityKind, type ActivityKindRenameInput, type ActivitySource, type ActivityTypeCreateInput, type ActivityTypes } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { violates } from '../../utils/errors.js';
import { activityNameTaken, activityTypeMissing } from './activityErrors.js';

const logger = createLogger({ service: 'ActivityTypes' });

/**
 * The household's activity types (investment_activity_types): its names for the built-in kinds, and
 * its own types under them. A type counts as its kind everywhere, so its kind never changes.
 */

export interface ActivityNames {
  /** An own type by its id. */
  type(id: number | null): { uuid: string; name: string } | null;
  /** What a row of the kind, and own type, is called. */
  nameOf(kind: ActivityKind, typeId: number | null, sources?: readonly (ActivitySource | null)[]): string;
}

export async function activityNames(): Promise<ActivityNames> {
  const rows = await getDb().selectFrom('investment_activity_types').select(['id', 'uuid', 'kind', 'name', 'is_built_in']).execute();
  const kinds = new Map(rows.filter((row) => row.is_built_in).map((row) => [row.kind, row.name]));
  const types = new Map(rows.filter((row) => !row.is_built_in).map((row) => [row.id, { uuid: row.uuid, name: row.name }]));
  const type = (id: number | null) => (id === null ? null : (types.get(id) ?? null));
  return { type, nameOf: (kind, typeId, sources) => activityName(kind, type(typeId)?.name ?? kinds.get(kind) ?? null, sources) };
}

/** GET /api/activity-types: every kind in order, with the household's names and its own types under it. */
export async function listActivityTypes(): Promise<ActivityTypes> {
  const rows = await getDb()
    .selectFrom('investment_activity_types as own')
    .select((eb) => ['own.uuid', 'own.kind', 'own.name', 'own.is_built_in', eb.selectFrom('transaction_activities as used').select(eb.fn.countAll<string>().as('count')).whereRef('used.activity_type_id', '=', 'own.id').as('transactions')])
    .orderBy('own.name')
    .orderBy('own.id')
    .execute();
  return {
    kinds: ACTIVITY_KINDS.map((kind) => {
      const own = rows.filter((row) => row.kind === kind);
      const renamed = own.find((row) => row.is_built_in);
      return {
        kind,
        group: activityGroupOf(kind),
        name: renamed?.name ?? ACTIVITY_KIND_INFO[kind].label,
        renamed: renamed !== undefined,
        types: own.filter((row) => !row.is_built_in).map((row) => ({ uuid: row.uuid, name: row.name, transactions: Number(row.transactions ?? 0) })),
      };
    }),
  };
}

/** Refuses a name another type or kind goes by, so a report never has two rows that read the same. */
async function assertNameFree(name: string, except: { kind?: ActivityKind; uuid?: string }): Promise<void> {
  const wanted = name.toLowerCase();
  const { kinds } = await listActivityTypes();
  const taken = kinds.some((kind) => (kind.kind !== except.kind && kind.name.toLowerCase() === wanted) || kind.types.some((type) => type.uuid !== except.uuid?.toLowerCase() && type.name.toLowerCase() === wanted));
  if (taken) throw activityNameTaken(name);
}

/** The write, or the 409 for a name taken by one saved at the same moment. */
async function named<T>(name: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (violates(error, 'unique', 'idx_investment_activity_types_name')) throw activityNameTaken(name);
    throw error;
  }
}

/** What the household calls the kind from now on; null for its own name again. */
export async function renameActivityKind({ kind, name }: ActivityKindRenameInput): Promise<ActivityTypes> {
  if (name === null || name === ACTIVITY_KIND_INFO[kind].label) {
    await assertNameFree(ACTIVITY_KIND_INFO[kind].label, { kind });
    await getDb().deleteFrom('investment_activity_types').where('kind', '=', kind).where('is_built_in', '=', true).execute();
  } else {
    await assertNameFree(name, { kind });
    await named(name, () =>
      getDb()
        .insertInto('investment_activity_types')
        .values({ kind, name, is_built_in: true })
        .onConflict((oc) => oc.columns(['tenant_id', 'kind']).where('is_built_in', '=', true).doUpdateSet({ name }))
        .execute()
    );
  }
  logger.info({ kind, renamed: name !== null }, 'Activity kind renamed');
  return listActivityTypes();
}

export async function createActivityType({ kind, name }: ActivityTypeCreateInput): Promise<ActivityTypes> {
  await assertNameFree(name, {});
  await named(name, () => getDb().insertInto('investment_activity_types').values({ kind: activityKind.parse(kind), name }).execute());
  logger.info({ kind }, 'Activity type added');
  return listActivityTypes();
}

export async function renameActivityType(uuid: string, name: string): Promise<ActivityTypes> {
  await assertNameFree(name, { uuid });
  const row = await named(name, () => getDb().updateTable('investment_activity_types').set({ name }).where('uuid', '=', uuid).where('is_built_in', '=', false).returning('id').executeTakeFirst());
  if (!row) throw activityTypeMissing();
  logger.info({ activityTypeId: row.id }, 'Activity type renamed');
  return listActivityTypes();
}

/** Takes a type of the household's away: its transactions keep the kind it counted as. */
export async function deleteActivityType(uuid: string): Promise<ActivityTypes> {
  const row = await getDb().deleteFrom('investment_activity_types').where('uuid', '=', uuid).where('is_built_in', '=', false).returning('id').executeTakeFirst();
  if (!row) throw activityTypeMissing();
  logger.info({ activityTypeId: row.id }, 'Activity type deleted');
  return listActivityTypes();
}
