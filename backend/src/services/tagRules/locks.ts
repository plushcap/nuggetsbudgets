import { sql } from 'kysely';
import { getDb, withSavepoint } from '../../db/withTenant.js';
import { isLockConflictError } from '../../utils/apiError.js';
import { DomainError } from '../domainErrors.js';

/**
 * pg_advisory_xact_lock's class for a tenant's tag rules ('TGRL', 0x5447524c = 1413960268, the
 * number the migration's triggers write out: tagRuleLocks.test.ts checks they agree). Every change
 * of the rules (a rule written, reordered or deleted, a merge repointing them, a tag moved, made a
 * report root or deleted, a delete turning rules off) takes it whole; the queue triggers and the
 * settle of a write's tags before COMMIT take it shared. So a settle reads rules a change has
 * committed, and a change's run over the tenant sees every write before it.
 */
export const TAG_RULES_LOCK_CLASS = 0x5447524c;

/** How long a change of the rules tries for the lock, then how long it waits in the queue for it. */
export const TAG_RULES_LOCK_TRY_MS = 3_000;
export const TAG_RULES_LOCK_QUEUE_MS = 3_000;
const RETRY_MS = 50;

/** The tag rules couldn't be changed: writes of the tenant kept the lock all along. */
export const tagRulesBusy = (): DomainError =>
  new DomainError(
    409,
    'TAG_RULES_BUSY',
    'The tag rules couldn’t be changed just now: other changes were being saved the whole time (a bank sync, say). Nothing was saved; try again in a moment.'
  );

/**
 * The tenant's tag rule lock, whole, to the end of the transaction: a change of the rules.
 *
 * First it is tried, every 50 ms for TAG_RULES_LOCK_TRY_MS (pg_try_advisory_xact_lock), which
 * holds up nothing: a whole lock waiting in the queue holds up every write of the tenant behind
 * it (they take it shared). Writes that follow one another closely (a bank sync's accounts) leave
 * gaps too short to try into, so then it waits in the queue, for TAG_RULES_LOCK_QUEUE_MS at most
 * (lock_timeout, in a savepoint): the writes behind it wait that long at most. Refused with 409
 * TAG_RULES_BUSY when it never comes.
 */
export async function lockTagRules(): Promise<void> {
  const deadline = Date.now() + TAG_RULES_LOCK_TRY_MS;
  for (;;) {
    const { rows } = await sql<{ locked: boolean }>`
      SELECT pg_try_advisory_xact_lock(${TAG_RULES_LOCK_CLASS}::int, current_tenant_id()) AS locked
    `.execute(getDb());
    if (rows[0]?.locked) return;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
  const { rows } = await sql<{ timeout: string }>`SELECT current_setting('lock_timeout') AS timeout`.execute(getDb());
  const before = rows[0]?.timeout ?? '0';
  try {
    await withSavepoint(async () => {
      await sql`SELECT set_config('lock_timeout', ${`${TAG_RULES_LOCK_QUEUE_MS}ms`}, true)`.execute(getDb());
      await sql`SELECT pg_advisory_xact_lock(${TAG_RULES_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb());
    });
  } catch (err) {
    if (isLockConflictError(err)) throw tagRulesBusy();
    throw err;
  }
  // The savepoint kept the setting with the lock: back to the transaction's own.
  await sql`SELECT set_config('lock_timeout', ${before}, true)`.execute(getDb());
}

/** The tenant's tag rule lock, shared, to the end of the transaction: a settle of a write's tags. */
export async function lockTagRulesShared(): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock_shared(${TAG_RULES_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb());
}
