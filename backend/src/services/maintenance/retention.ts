/**
 * Retention: what the daily maintenance job deletes.
 *
 * These tables, and the uploads directory, grew for ever. Only what nothing reads any more
 * goes, and nothing a household entered or that counts money (accounts, transactions,
 * budgets, balances, net-worth history) is touched:
 *
 * | What | Deleted once | Setting (default) |
 * |---|---|---|
 * | `sessions` (global) | expired or revoked that long ago | RETENTION_SESSION_DAYS (30) |
 * | `notifications` (per ledger) | sent or failed and created that long ago; never pending or processing ones | RETENTION_NOTIFICATION_DAYS (90) |
 * | `notification_deliveries` (per ledger) | created that long ago | RETENTION_NOTIFICATION_DELIVERY_DAYS (365, at least 120) |
 * | `import_sync_log` (per ledger) | started that long ago, except the ledger's newest | RETENTION_SYNC_LOG_DAYS (180) |
 * | `organization_price_sync_runs` (per organization) | started that long ago, except the organization's newest | RETENTION_SYNC_LOG_DAYS (180) |
 * | `stored_images` (per ledger) | nothing points at it, a day after it was stored | — |
 * | `backup_runs` (global) | its file gone from the backup directory for a year (a failed run, which made none: run a year ago) | — |
 * | attachment files (the uploads directory, every ledger's) | no `attachments` row names it, a day after it was last written | — |
 *
 * - A notification delivery is what stops the same alert going twice: its subject (a
 *   budget item in the current month, a transaction added in the last week, a bill due
 *   within 60 days, a review reminder at most 30 days apart) can't come round again
 *   after about 90 days, hence the 120-day floor.
 * - Agent Chat's conversations and agents' runs have no job: they are what the household and its agents said, and
 *   a record of what was done, which stays readable once closed.
 * - The sync logs are the Bank Import and price-sync history pages; the newest row is
 *   kept so they still show when a sync last ran.
 * - An image counts as pointed at when one of the ledger's accounts, goals, loans,
 *   merchants or institutions names its `/api/images/<uuid>` (ImageService.tenantImageReferences, which
 *   replacing an image checks too). The day's grace covers an upload whose row is written
 *   in a later statement. Profile pictures aren't stored_images
 *   (user_profile_images, one per user, deleted with the user).
 * - An attachment's file goes with its row when a person deletes the attachment, or the
 *   paycheck or W-2 it is a document of. A row deleted with what it hangs off (a
 *   transaction, its splits, an account's or a security's holding events: ON DELETE
 *   CASCADE) leaves it, as do a crash between a delete's commit and its file's removal and
 *   a crashed upload's temporary file: the sweep removes those. An upload's file takes its
 *   row's name before the row commits, hence the day's grace.
 *
 * Each job deletes in batches of `batchSize` rows, each in a transaction of its own, and
 * at most `maxBatches` of them per run, so a first run over a long backlog neither holds
 * locks for long nor runs for ever: the rest goes the next day. Ledger jobs run in that
 * ledger's transaction (getDb(), RLS-scoped), the organization job in that
 * organization's (withOrganization, RLS-scoped), and the global ones on globalDb. The files go
 * one at a time, as many a run at most, after every ledger's rows have been read.
 */

import { promises as fsp } from 'fs';
import { setTimeout as sleep } from 'timers/promises';
import { sql, type RawBuilder } from 'kysely';
import { getDb, globalDb, withOrganization, withTenant } from '../../db/withTenant.js';
import { getAllOrganizationIds } from '../../db/forEachTenant.js';
import { refuseSetting } from '../../utils/productionConfig.js';
import { createLogger } from '../../utils/logger.js';
import { strictSetting } from '../../config.js';
import { tenantImageReferences } from '../ImageService.js';
import { storedFilePath } from '../attachments/AttachmentService.js';
import { isAttachmentFileName } from '../attachments/uploadChecks.js';
import { errorCode } from '../../utils/errors.js';

const logger = createLogger({ service: 'Retention' });

export interface RetentionPolicy {
  sessionDays: number;
  notificationDays: number;
  notificationDeliveryDays: number;
  syncLogDays: number;
}

export interface RetentionLimits {
  /** Rows per DELETE, each in its own transaction. */
  batchSize: number;
  /** Batches per job (per ledger, for the ledger jobs) per run. */
  maxBatches: number;
}

export const DEFAULT_LIMITS: RetentionLimits = { batchSize: 500, maxBatches: 50 };

/** An image, or an attachment's file, nothing points at is kept this long after it was stored. */
const ORPHAN_GRACE_HOURS = 24;

/**
 * While a backup is being made, the attachment files' job looks this often whether it has been,
 * and leaves the files for the next run after this long: a backup that hangs would otherwise
 * keep this run going, and the next ones from starting.
 */
const BACKUP_POLL_MS = 1000;
const BACKUP_WAIT_MS = 2 * 3_600_000;

/** The retention settings (see the module comment); checked at startup too (index.ts). */
export function retentionPolicy(env: NodeJS.ProcessEnv = process.env): RetentionPolicy {
  return {
    // Defaults and ranges (up to 36500 days) are in config.ts.
    sessionDays: strictSetting('RETENTION_SESSION_DAYS', env, refuseSetting),
    notificationDays: strictSetting('RETENTION_NOTIFICATION_DAYS', env, refuseSetting),
    notificationDeliveryDays: strictSetting('RETENTION_NOTIFICATION_DELIVERY_DAYS', env, refuseSetting),
    syncLogDays: strictSetting('RETENTION_SYNC_LOG_DAYS', env, refuseSetting),
  };
}

export interface RetentionOptions {
  limits?: RetentionLimits;
  /** Checked between batches: true stops the run (the scheduler is stopping). */
  shouldStop?: () => boolean;
  /** The ledgers runRetention's per-ledger jobs cover (default, or undefined: every ledger). */
  tenantIds?: number[] | undefined;
  /** The organizations the per-organization job covers (default, or undefined: every organization). */
  organizationIds?: number[] | undefined;
  /**
   * The backups in the backup directory, by file name (BackupService.listBackupFileNames):
   * the backup_runs job keeps the record of each. It throws when the directory can't be
   * read, and that job deletes nothing. Without it the job doesn't run.
   */
  backupFileNames?: (() => Promise<readonly string[]>) | undefined;
  /** The attachments' directory (UPLOAD_DIR), for the attachment_files job. Without it the job doesn't run. */
  attachmentUploadDir?: string | undefined;
  /**
   * Whether a backup is being made (BackupService.isBackupInProgress): the attachment_files job
   * waits until it has been (two hours at most), since a backup starts again when a file it
   * listed goes before it is read, and fails after a few times.
   */
  backupRunning?: (() => boolean) | undefined;
}

/** Rows (or files) deleted, by job. */
export type RetentionCounts = Record<string, number>;

const daysAgo = (days: number) => sql`now() - make_interval(days => ${days})`;

/** Run `runBatch` until it deletes fewer than a batch, the bound is reached, or we must stop. */
async function inBatches(
  job: string,
  options: ResolvedOptions,
  runBatch: (limit: number) => Promise<number>,
  context: Record<string, unknown> = {}
): Promise<number> {
  const { batchSize, maxBatches } = options.limits;
  let total = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    if (options.shouldStop()) break;
    const deleted = await runBatch(batchSize);
    total += deleted;
    if (deleted < batchSize) return total;
  }
  if (!options.shouldStop()) {
    logger.info({ job, ...context, deleted: total, maxBatches }, 'Retention stopped at its bound for this run; the rest goes next run');
  }
  return total;
}

const affected = (result: { numAffectedRows?: bigint }) => Number(result.numAffectedRows ?? 0n);

/**
 * DELETE the rows of `table` whose ids `pick` selects; `pick` has the batch's LIMIT. The
 * pick is a MATERIALIZED CTE, so it runs once. Written as `WHERE id IN (SELECT … LIMIT n
 * FOR UPDATE SKIP LOCKED)` the planner may rescan the subquery for each row, and every
 * rescan skips the rows the statement already deleted and picks the next ones: under RLS
 * a batch of one deleted every row that qualified.
 */
const deleteBatch = (table: string, pick: RawBuilder<unknown>) =>
  sql`WITH batch AS MATERIALIZED (${pick}) DELETE FROM ${sql.table(table)} t USING batch WHERE t.id = batch.id`;

/**
 * Every ledger, whatever its or its organization's status: a suspended ledger's old rows
 * are as dead as an active one's (tenants is control-plane, no RLS).
 */
async function allTenantIds(): Promise<number[]> {
  return (await globalDb.selectFrom('tenants').select('id').orderBy('id').execute()).map((t) => t.id);
}

type ResolvedOptions = RetentionOptions & Required<Pick<RetentionOptions, 'limits' | 'shouldStop'>>;

const withDefaults = (options: RetentionOptions): ResolvedOptions => ({
  ...options,
  limits: options.limits ?? DEFAULT_LIMITS,
  shouldStop: options.shouldStop ?? (() => false),
});

// ---------------------------------------------------------------------------------------
// Global tables

/**
 * Sessions that ended (expired, or were revoked) more than sessionDays ago. A session
 * revoked by rotation stays usable for a minute; one rotated into points at it
 * (rotated_from_session_id, set to NULL by the foreign key, indexed).
 */
export async function purgeEndedSessions(policy: RetentionPolicy, options: RetentionOptions = {}): Promise<number> {
  return inBatches('sessions', withDefaults(options), async (limit) =>
    affected(
      await deleteBatch('sessions', sql`
        SELECT id FROM sessions
         WHERE expires_at < ${daysAgo(policy.sessionDays)}
            OR (is_revoked AND COALESCE(revoked_at, last_activity_at, created_at) < ${daysAgo(policy.sessionDays)})
         ORDER BY id
         LIMIT ${limit}
         FOR UPDATE SKIP LOCKED`).execute(globalDb)
    )
  );
}

/** The record of a backup is kept this long after its file is gone (a failed run's, after it ran). */
export const BACKUP_RUN_DAYS = 365;

/**
 * The record of backups (backup_runs): notes when each run's file is gone from the backup
 * directory (`fileNames`, all of it), clears the note for a file that is back (a share that
 * was away), and deletes the records whose file has been gone for BACKUP_RUN_DAYS, and those
 * of failed runs (which made no file) run that long ago. A record whose file is there stays,
 * however old.
 */
export async function purgeOldBackupRuns(fileNames: readonly string[], options: RetentionOptions = {}): Promise<number> {
  const files = [...fileNames];
  await sql`UPDATE backup_runs SET file_gone_at = now()
             WHERE file_name IS NOT NULL AND file_gone_at IS NULL AND NOT (file_name = ANY(${files}::text[]))`.execute(globalDb);
  await sql`UPDATE backup_runs SET file_gone_at = NULL
             WHERE file_gone_at IS NOT NULL AND file_name = ANY(${files}::text[])`.execute(globalDb);
  return inBatches('backup_runs', withDefaults(options), async (limit) =>
    affected(
      await deleteBatch('backup_runs', sql`
        SELECT id FROM backup_runs
         WHERE file_gone_at < ${daysAgo(BACKUP_RUN_DAYS)}
            OR (file_name IS NULL AND started_at < ${daysAgo(BACKUP_RUN_DAYS)})
         ORDER BY id
         LIMIT ${limit}
         FOR UPDATE SKIP LOCKED`).execute(globalDb)
    )
  );
}

/** Waits while a backup is being made. False when it was asked to stop, or the backup takes too long. */
async function backupMade(opts: ResolvedOptions): Promise<boolean> {
  if (!opts.backupRunning?.()) return true;
  logger.info({ job: 'attachment_files' }, 'Waiting for the backup being made before removing files');
  const giveUpAt = Date.now() + BACKUP_WAIT_MS;
  while (opts.backupRunning()) {
    if (opts.shouldStop()) return false;
    if (Date.now() >= giveUpAt) {
      logger.warn({ job: 'attachment_files' }, 'The backup is still being made; the files go next run');
      return false;
    }
    await sleep(BACKUP_POLL_MS);
  }
  return !opts.shouldStop();
}

/**
 * The attachment files (isAttachmentFileName) directly in `uploadDir` that no ledger's row
 * names, last written more than a day ago: at most `batchSize * maxBatches` a run. Every
 * ledger's rows are read first, whatever `tenantIds` says: one that can't be read fails the
 * job, and nothing goes. A file that can't be removed fails it too, after the rest have gone.
 * Before removing one it waits while a backup is being made (`backupRunning`).
 *
 * While the database names none of the directory's files, nothing goes either, with a
 * warning: that is a new database beside an old uploads volume (or a deployment whose every
 * attachment went, which keeps its last orphans until it has another). It guards only until
 * one is named: a database and its uploads are restored together, as the app's restore does.
 */
export async function purgeOrphanAttachmentFiles(uploadDir: string, options: RetentionOptions = {}): Promise<number> {
  const opts = withDefaults(options);
  // From before the names are read: a file whose row commits after that is newer, however long this takes.
  const writtenBefore = Date.now() - ORPHAN_GRACE_HOURS * 3_600_000;
  let names: string[];
  try {
    names = (await fsp.readdir(uploadDir)).filter(isAttachmentFileName);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return 0;
    throw err;
  }
  if (names.length === 0) return 0;

  const named = new Set<string>();
  for (const tenantId of await allTenantIds()) {
    if (opts.shouldStop()) return 0;
    const rows = await withTenant(tenantId, () => getDb().selectFrom('attachments').select('safe_filename').execute());
    for (const row of rows) named.add(row.safe_filename);
  }

  const unnamed = names.filter((name) => !named.has(name));
  if (unnamed.length === names.length) {
    logger.warn({ job: 'attachment_files', files: names.length }, 'No row names any attachment file in the uploads directory; none was removed');
    return 0;
  }

  const bound = opts.limits.batchSize * opts.limits.maxBatches;
  const failures = new Set<string>();
  let removed = 0;
  for (const name of unnamed) {
    if (opts.shouldStop()) break;
    const file = storedFilePath(name, uploadDir);
    if (file === null) continue;
    try {
      const stats = await fsp.lstat(file); // a link isn't followed
      if (!stats.isFile() || stats.mtimeMs >= writtenBefore) continue;
      if (removed === bound) {
        logger.info({ job: 'attachment_files', deleted: removed }, 'Retention stopped at its bound for this run; the rest goes next run');
        break;
      }
      if (!(await backupMade(opts))) break;
      await fsp.unlink(file);
      removed++;
    } catch (err) {
      // Gone meanwhile (its attachment's delete removed it), or a failure: only its code, since
      // the error's message names the file, whose name is the person's.
      const code = errorCode(err) ?? 'unknown';
      if (code !== 'ENOENT') failures.add(code);
    }
  }
  if (failures.size > 0) {
    throw new Error(`Removed ${removed} attachment files no row names; could not remove others (${[...failures].join(', ')})`);
  }
  return removed;
}

// ---------------------------------------------------------------------------------------
// Per-organization tables: each batch is its own withOrganization transaction.

/**
 * One organization's price-sync runs started more than syncLogDays ago, except its
 * newest. RLS keeps it to the organization; organization_id is filtered as well, like
 * the ledger jobs' tenant_id.
 */
export async function purgeOrganizationPriceSyncRuns(
  organizationId: number,
  policy: RetentionPolicy,
  options: RetentionOptions = {}
): Promise<number> {
  return inBatches('organization_price_sync_runs', withDefaults(options), async (limit) =>
    affected(
      await withOrganization(organizationId, (trx) =>
        deleteBatch('organization_price_sync_runs', sql`
          SELECT r.id FROM organization_price_sync_runs r
           WHERE r.organization_id = current_organization_id()
             AND r.started_at < ${daysAgo(policy.syncLogDays)}
             AND EXISTS (SELECT 1 FROM organization_price_sync_runs newer
                          WHERE newer.organization_id = r.organization_id
                            AND (newer.started_at, newer.id) > (r.started_at, r.id))
           ORDER BY r.id
           LIMIT ${limit}
           FOR UPDATE OF r SKIP LOCKED`).execute(trx)
      )
    ),
    { organizationId }
  );
}

/** Every organization's (or `options.organizationIds`') old price-sync runs, one organization at a time. */
export async function purgeOldPriceSyncRuns(policy: RetentionPolicy, options: RetentionOptions = {}): Promise<number> {
  const opts = withDefaults(options);
  let total = 0;
  for (const organizationId of opts.organizationIds ?? (await getAllOrganizationIds())) {
    if (opts.shouldStop()) break;
    total += await purgeOrganizationPriceSyncRuns(organizationId, policy, opts);
  }
  return total;
}

// ---------------------------------------------------------------------------------------
// Per-ledger tables: each batch is its own withTenant transaction.

/** The current ledger's sent or failed notifications created more than notificationDays ago. */
function deleteOldNotifications(policy: RetentionPolicy, limit: number) {
  return deleteBatch('notifications', sql`
    SELECT id FROM notifications
     WHERE tenant_id = current_tenant_id()
       AND status IS NOT NULL AND status NOT IN ('pending', 'processing')
       AND created_at < ${daysAgo(policy.notificationDays)}
     ORDER BY id
     LIMIT ${limit}
     FOR UPDATE SKIP LOCKED`).execute(getDb());
}

/** The current ledger's notification deliveries recorded more than notificationDeliveryDays ago. */
function deleteOldNotificationDeliveries(policy: RetentionPolicy, limit: number) {
  return deleteBatch('notification_deliveries', sql`
    SELECT id FROM notification_deliveries
     WHERE tenant_id = current_tenant_id()
       AND created_at < ${daysAgo(policy.notificationDeliveryDays)}
     ORDER BY id
     LIMIT ${limit}
     FOR UPDATE SKIP LOCKED`).execute(getDb());
}

/** The current ledger's bank-sync log rows started more than syncLogDays ago, except its newest. */
function deleteOldSyncLog(policy: RetentionPolicy, limit: number) {
  return deleteBatch('import_sync_log', sql`
    SELECT l.id FROM import_sync_log l
     WHERE l.tenant_id = current_tenant_id()
       AND COALESCE(l.sync_start_time, l.created_at) < ${daysAgo(policy.syncLogDays)}
       AND EXISTS (SELECT 1 FROM import_sync_log newer
                    WHERE newer.tenant_id = l.tenant_id AND newer.id > l.id)
     ORDER BY l.id
     LIMIT ${limit}
     FOR UPDATE OF l SKIP LOCKED`).execute(getDb());
}

/**
 * The current ledger's images nothing in it points at, stored more than a day ago. RLS
 * (the standard tenant policy) keeps this to the ledger; tenant_id is
 * filtered as well, like the other ledger jobs.
 */
function deleteOrphanTenantImages(limit: number) {
  return deleteBatch('stored_images', sql`
    SELECT si.id FROM stored_images si
     WHERE si.tenant_id = current_tenant_id()
       AND si.created_at < now() - make_interval(hours => ${ORPHAN_GRACE_HOURS})
       AND si.uuid::text NOT IN (
             SELECT uuid FROM (${tenantImageReferences}) refs
              WHERE uuid IS NOT NULL)
     ORDER BY si.id
     LIMIT ${limit}
     FOR UPDATE OF si SKIP LOCKED`).execute(getDb());
}

/** Every per-ledger job, for one ledger. */
export async function purgeTenant(
  tenantId: number,
  policy: RetentionPolicy,
  options: RetentionOptions = {}
): Promise<RetentionCounts> {
  const opts = withDefaults(options);
  const jobs: Array<[string, (limit: number) => Promise<{ numAffectedRows?: bigint }>]> = [
    ['notifications', (limit) => deleteOldNotifications(policy, limit)],
    ['notification_deliveries', (limit) => deleteOldNotificationDeliveries(policy, limit)],
    ['import_sync_log', (limit) => deleteOldSyncLog(policy, limit)],
    ['stored_images', (limit) => deleteOrphanTenantImages(limit)],
  ];
  const counts: RetentionCounts = {};
  for (const [job, run] of jobs) {
    counts[job] = await inBatches(job, opts, async (limit) => affected(await withTenant(tenantId, () => run(limit))), { tenantId });
  }
  return counts;
}

/**
 * One retention run: the global jobs, then every organization's, then every ledger's (suspended
 * ones too), then the attachment files'. A job that fails is logged and the others still run;
 * the run then throws, so the scheduler records it.
 */
export async function runRetention(policy: RetentionPolicy, options: RetentionOptions = {}): Promise<RetentionCounts> {
  const opts = withDefaults(options);
  const counts: RetentionCounts = {};
  const failures: string[] = [];
  const add = (job: string, n: number) => {
    counts[job] = (counts[job] ?? 0) + n;
  };
  const attempt = async (job: string, run: () => Promise<void>, context: Record<string, unknown> = {}) => {
    if (opts.shouldStop()) return;
    try {
      await run();
    } catch (err) {
      failures.push(job);
      logger.error({ err, job, ...context }, 'A retention job failed');
    }
  };

  await attempt('sessions', async () => add('sessions', await purgeEndedSessions(policy, opts)));
  const { backupFileNames } = opts;
  if (backupFileNames) await attempt('backup_runs', async () => add('backup_runs', await purgeOldBackupRuns(await backupFileNames(), opts)));
  counts.organization_price_sync_runs = 0;
  for (const organizationId of opts.organizationIds ?? (await getAllOrganizationIds())) {
    await attempt(`organization ${organizationId}`, async () =>
      add('organization_price_sync_runs', await purgeOrganizationPriceSyncRuns(organizationId, policy, opts)),
    { organizationId });
  }
  for (const tenantId of opts.tenantIds ?? (await allTenantIds())) {
    await attempt(`tenant ${tenantId}`, async () => {
      for (const [job, n] of Object.entries(await purgeTenant(tenantId, policy, opts))) add(job, n);
    }, { tenantId });
  }
  // Last: it may wait for a backup, which the others needn't.
  const { attachmentUploadDir } = opts;
  if (attachmentUploadDir) {
    await attempt('attachment_files', async () => add('attachment_files', await purgeOrphanAttachmentFiles(attachmentUploadDir, opts)));
  }

  logger.info({ deleted: counts, failed: failures, stopped: opts.shouldStop() || undefined }, 'Retention run finished');
  if (failures.length > 0) throw new Error(`Retention jobs failed: ${failures.join(', ')}`);
  return counts;
}
