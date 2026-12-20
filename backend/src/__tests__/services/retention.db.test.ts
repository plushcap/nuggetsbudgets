import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { randomBytes, randomUUID } from 'crypto';
import { promises as fsp, readdirSync } from 'fs';
import os from 'os';
import path from 'path';
import { Pool } from 'pg';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { fixtureAccountId } from '../../test/fixtureAccount.js';
import { getDb, withTenant } from '../../db/withTenant.js';
import { deleteTransaction } from '../../services/transactions/index.js';
import { temporaryUploadName } from '../../services/attachments/uploadChecks.js';
import {
  purgeEndedSessions,
  purgeOldBackupRuns,
  purgeOrphanAttachmentFiles,
  purgeTenant,
  purgeOldPriceSyncRuns,
  retentionPolicy,
  runRetention,
  type RetentionPolicy,
} from '../../services/maintenance/retention.js';

// withTenant, but for a ledger a test says can't be read.
const unreadable = vi.hoisted(() => ({ tenantId: null as number | null }));
vi.mock('../../db/withTenant.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../db/withTenant.js')>();
  const withTenant: typeof original.withTenant = async (tenantId, ...rest) => {
    if (tenantId === unreadable.tenantId) throw new Error('the ledger can’t be read');
    return original.withTenant(tenantId, ...rest);
  };
  return { ...original, withTenant };
});

/**
 * The daily retention job deletes exactly what has outlived its use:
 * ended sessions, old sent notifications and deliveries, old sync history (keeping the
 * newest), images nothing points at, and attachment files no row names. Fixtures are
 * backdated rows in two ledgers of their own, and files in a directory of the test's own;
 * the code under test runs on the app's pool, as the scheduler does.
 *
 * Other files run in parallel on the same database, so nothing here reaches their rows:
 * the ledger jobs run for these two ledgers only, and the deployment-wide ones (sessions,
 * price-sync runs) with a ten-year period, on fixtures older than that. The attachment
 * files' sweep reads every ledger's rows, and removes files only in the test's directory.
 */
describe('Retention', () => {
  let a: TestTenant;
  let b: TestTenant;
  let owner: Pool;
  const policy: RetentionPolicy = { sessionDays: 30, notificationDays: 90, notificationDeliveryDays: 365, syncLogDays: 180 };
  // The deployment-wide jobs only reach this far back.
  const farBack: RetentionPolicy = { ...policy, sessionDays: 3650, syncLogDays: 3650 };

  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

  beforeAll(async () => {
    a = await createTestTenant('Retention A');
    b = await createTestTenant('Retention B');
    owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL || process.env.DATABASE_URL, max: 2 });
  });

  afterAll(async () => {
    await owner?.end();
    await a?.cleanup();
    await b?.cleanup();
  });

  // Inserted through the ledger's own connection, so tenant_id comes from its default.
  const insert = async <Row = { id: number; uuid: string }>(t: TestTenant, table: string, cols: Record<string, unknown>, returning = 'id, uuid') => {
    const keys = Object.keys(cols);
    const { rows } = await t.pool.query(
      `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING ${returning}`,
      Object.values(cols)
    );
    return rows[0] as Row;
  };

  const idsIn = async (table: string, ids: number[]) =>
    (await owner.query<{ id: number }>(`SELECT id FROM ${table} WHERE id = ANY($1) ORDER BY id`, [ids])).rows.map((r) => r.id);

  it('reads its settings, refusing values that would delete what is still needed', () => {
    expect(retentionPolicy({})).toEqual(policy);
    expect(retentionPolicy({ RETENTION_SESSION_DAYS: '7', RETENTION_SYNC_LOG_DAYS: '365' })).toMatchObject({ sessionDays: 7, syncLogDays: 365 });
    // A delivery is what stops an alert going twice; its subject can come round for ~90 days.
    expect(() => retentionPolicy({ RETENTION_NOTIFICATION_DELIVERY_DAYS: '30' })).toThrow(/from 120 to/);
    expect(() => retentionPolicy({ RETENTION_NOTIFICATION_DAYS: 'forever' })).toThrow(/RETENTION_NOTIFICATION_DAYS/);
  });

  it('deletes the sessions that ended more than RETENTION_SESSION_DAYS ago, and no others', async () => {
    const session = async (cols: Record<string, unknown>) => {
      const values = { session_token_hash: randomBytes(32).toString('hex'), user_id: a.userId, ...cols };
      const keys = Object.keys(values);
      const { rows } = await a.pool.query<{ id: number }>(
        `INSERT INTO sessions (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
        Object.values(values)
      );
      return rows[0].id;
    };
    const expiredLongAgo = await session({ expires_at: ago(3660), created_at: ago(3700), last_activity_at: ago(3661) });
    const revokedLongAgo = await session({ expires_at: ago(-10), is_revoked: true, revoked_at: ago(3651), revocation_reason: 'logout' });
    const revokedUndated = await session({ expires_at: ago(-10), is_revoked: true, created_at: ago(4000), last_activity_at: ago(4000) });
    const expiredRecently = await session({ expires_at: ago(3640) });
    const revokedRecently = await session({ expires_at: ago(-10), is_revoked: true, revoked_at: ago(3649), revocation_reason: 'logout' });
    const rotatedJustNow = await session({ expires_at: ago(-10), is_revoked: true, revoked_at: new Date(), revocation_reason: 'rotated' });
    const live = await session({ expires_at: ago(-3), rotated_from_session_id: revokedLongAgo, created_at: ago(200) });
    const all = [expiredLongAgo, revokedLongAgo, revokedUndated, expiredRecently, revokedRecently, rotatedJustNow, live];

    expect(await purgeEndedSessions(farBack)).toBeGreaterThanOrEqual(3);
    expect(await idsIn('sessions', all)).toEqual([expiredRecently, revokedRecently, rotatedJustNow, live]);
    // The live session it was rotated from is gone; the foreign key let it go.
    const { rows } = await owner.query('SELECT rotated_from_session_id FROM sessions WHERE id = $1', [live]);
    expect(rows[0].rotated_from_session_id).toBeNull();
  });

  it('deletes the record of a backup a year after its file went, and keeps one whose file is there', async () => {
    const tag = randomBytes(4).toString('hex');
    const name = (what: string) => `nuggets_backup_${what}_${tag}.tar.age`;
    const backupRun = async (days: number, fileName: string | null, goneDays: number | null = null) =>
      (
        await owner.query<{ id: number }>(
          `INSERT INTO backup_runs (started_at, finished_at, trigger, outcome, message, file_name, file_gone_at)
           VALUES (now() - make_interval(days => $1), now() - make_interval(days => $1), 'scheduled', $2, $3, $4,
                   CASE WHEN $5::int IS NULL THEN NULL ELSE now() - make_interval(days => $5::int) END) RETURNING id`,
          [days, fileName ? 'succeeded' : 'failed', fileName ? null : 'no key', fileName, goneDays]
        )
      ).rows[0].id;
    const goneJustNow = await backupRun(800, name('gone-now'));
    const goneAYearAgo = await backupRun(800, name('gone-long'), 400);
    const goneRecently = await backupRun(800, name('gone-recently'), 30);
    const backAgain = await backupRun(800, name('back'), 400);
    const stillThere = await backupRun(4000, name('kept'));
    const failedLongAgo = await backupRun(400, null);
    const failedRecently = await backupRun(30, null);
    const all = [goneJustNow, goneAYearAgo, goneRecently, backAgain, stillThere, failedLongAgo, failedRecently];
    const goneAt = async (id: number) => (await owner.query('SELECT file_gone_at FROM backup_runs WHERE id = $1', [id])).rows[0].file_gone_at;

    expect(await purgeOldBackupRuns([name('kept'), name('back'), 'nuggets_backup_other.tar.age'])).toBeGreaterThanOrEqual(2);
    // A file gone today is noted, not deleted; one gone a year ago goes; one back is kept and cleared.
    expect(await idsIn('backup_runs', all)).toEqual([goneJustNow, goneRecently, backAgain, stillThere, failedRecently]);
    expect(await goneAt(goneJustNow)).not.toBeNull();
    expect(await goneAt(backAgain)).toBeNull();
    expect(await goneAt(stillThere)).toBeNull();

    // A backup directory that can't be read notes nothing and deletes nothing: the job fails, and says so.
    const unreadable = await backupRun(800, name('unread'), 400);
    await expect(
      runRetention(policy, {
        tenantIds: [],
        organizationIds: [],
        backupFileNames: async () => {
          throw new Error('EACCES');
        },
      })
    ).rejects.toThrow(/backup_runs/);
    expect(await idsIn('backup_runs', [unreadable, goneJustNow])).toEqual([goneJustNow, unreadable]);
    await owner.query('DELETE FROM backup_runs WHERE id = ANY($1)', [[goneJustNow, goneRecently, backAgain, stillThere, failedRecently, unreadable]]);
  });

  it("deletes price-sync runs older than RETENTION_SYNC_LOG_DAYS, keeping each organization's newest", async () => {
    const run = async (orgId: number, startedDaysAgo: number, status = 'success') =>
      (
        await owner.query<{ id: number }>(
          `INSERT INTO organization_price_sync_runs (organization_id, run_status, started_at) VALUES ($1, $2, $3) RETURNING id`,
          [orgId, status, ago(startedDaysAgo)]
        )
      ).rows[0].id;
    const oldA = await run(a.organizationId, 4000);
    const oldFailedA = await run(a.organizationId, 3700, 'error');
    const recentA = await run(a.organizationId, 10);
    const onlyB = await run(b.organizationId, 5000); // B's newest, however old

    expect(await purgeOldPriceSyncRuns(farBack)).toBeGreaterThanOrEqual(2);
    expect(await idsIn('organization_price_sync_runs', [oldA, oldFailedA, recentA, onlyB])).toEqual([recentA, onlyB]);
  });

  describe('attachment files', () => {
    let dir: string;
    const left = async () => (await fsp.readdir(dir)).sort();
    const backdate = (at: string) => fsp.lutimes(at, ago(2), ago(2));
    /** A file in the uploads directory, last written two days ago (`old`) or just now. */
    const file = async (name: string, old = true) => {
      await fsp.writeFile(path.join(dir, name), '%PDF-1.4 fake');
      if (old) await backdate(path.join(dir, name));
      return name;
    };
    /** An attachment row of ledger `t` on the row `column` names; answers the file name the database gave it. */
    const attachment = async (t: TestTenant, column: 'merchant_id' | 'transaction_id', id: number, fileName = 'receipt.pdf') =>
      (
        await insert<{ safe_filename: string }>(
          t,
          'attachments',
          { name: fileName, original_filename: fileName, safe_filename: '', file_extension: '', file_name: '', [column]: id },
          'safe_filename'
        )
      ).safe_filename;
    const onMerchant = async (t: TestTenant, fileName?: string) =>
      attachment(t, 'merchant_id', (await insert(t, 'merchants', { name: `Retention files ${randomUUID()}` })).id, fileName);

    // A file ledger A's row names: the sweep removes nothing while the database names none.
    let kept: string;

    beforeEach(async () => {
      dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nuggets-uploads-'));
      kept = await file(await onMerchant(a));
    });

    afterEach(async () => {
      unreadable.tenantId = null;
      await fsp.rm(dir, { recursive: true, force: true });
    });

    it("removes the files no ledger's row names, a day after they were written, and nothing else", async () => {
      // Named by the other ledger's row: every ledger's rows are read, not one's.
      const namedByB = await file(await onMerchant(b, 'w2 form.pdf'));
      await file(`${randomUUID()}_receipt.pdf`);
      await file(temporaryUploadName('scan.pdf')); // an upload a crash left behind
      // Written within the day: an upload's file takes its row's name before the row commits.
      const justWritten = await file(`${randomUUID()}_receipt.pdf`, false);
      const uploading = await file(temporaryUploadName('scan.pdf'), false);
      // Not an attachment's: another name, a folder (the old image folders), a link.
      const notOurs = await file('README.txt');
      const folder = `${randomUUID()}_folder`;
      await fsp.mkdir(path.join(dir, folder));
      await fsp.writeFile(path.join(dir, folder, `${randomUUID()}_inside.pdf`), 'x');
      await backdate(path.join(dir, folder));
      // To an old file outside the directory: followed, the link would be one.
      const outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'nuggets-outside-'));
      const target = path.join(outside, 'kept.pdf');
      await fsp.writeFile(target, 'x');
      await backdate(target);
      const link = `${randomUUID()}_link.pdf`;
      await fsp.symlink(target, path.join(dir, link));
      await backdate(path.join(dir, link));

      try {
        expect(await purgeOrphanAttachmentFiles(dir)).toBe(2);
        expect(await left()).toEqual([kept, namedByB, justWritten, uploading, notOurs, folder, link].sort());
        expect(await fsp.readdir(path.join(dir, folder))).toHaveLength(1);
        await expect(fsp.readFile(target, 'utf8')).resolves.toBe('x');
        expect(await purgeOrphanAttachmentFiles(dir)).toBe(0);
      } finally {
        await fsp.rm(outside, { recursive: true, force: true });
      }
    });

    it("removes a deleted transaction's attachment file, which the delete left (ON DELETE CASCADE)", async () => {
      const transaction = await insert(a, 'transactions', {
        account_id: await withTenant(a.tenantId, () => fixtureAccountId(getDb())), amount: -12.34, transaction_date: '2026-01-15', type: 'expense', description: 'Receipt',
      });
      const receipt = await file(await attachment(a, 'transaction_id', transaction.id));
      expect(await purgeOrphanAttachmentFiles(dir)).toBe(0);

      await withTenant(a.tenantId, () => deleteTransaction(transaction.uuid));
      expect((await a.pool.query('SELECT 1 FROM attachments WHERE safe_filename = $1', [receipt])).rowCount).toBe(0);
      expect(await left()).toEqual([kept, receipt].sort());

      expect(await purgeOrphanAttachmentFiles(dir)).toBe(1);
      expect(await left()).toEqual([kept]);
    });

    it('removes at most batchSize * maxBatches a run, and stops when asked to', async () => {
      for (let i = 0; i < 4; i++) await file(`${randomUUID()}_receipt.pdf`);
      unreadable.tenantId = b.tenantId; // stopped before a ledger is read: this would fail it
      expect(await purgeOrphanAttachmentFiles(dir, { shouldStop: () => true })).toBe(0);
      expect(await left()).toHaveLength(5);
      unreadable.tenantId = null;
      // Asked to once the first file has gone: the rest stay.
      expect(await purgeOrphanAttachmentFiles(dir, { shouldStop: () => readdirSync(dir).length < 5 })).toBe(1);
      expect(await left()).toHaveLength(4);
      expect(await purgeOrphanAttachmentFiles(dir, { limits: { batchSize: 1, maxBatches: 2 } })).toBe(2);
      expect(await left()).toHaveLength(2);
      expect(await purgeOrphanAttachmentFiles(dir, { limits: { batchSize: 1, maxBatches: 2 } })).toBe(1);
      expect(await left()).toEqual([kept]);
    });

    it('waits while a backup is being made, then goes on; asked to stop, it stops waiting', async () => {
      for (let i = 0; i < 2; i++) await file(`${randomUUID()}_receipt.pdf`);
      // A backup that starts once the first file has gone, and is made by the third look.
      const seen: number[] = [];
      const backupRunning = () => {
        const files = readdirSync(dir).length;
        if (files < 3) seen.push(files);
        return files < 3 && seen.length < 3;
      };
      expect(await purgeOrphanAttachmentFiles(dir, { backupRunning })).toBe(2);
      expect(seen).toEqual([2, 2, 2]); // nothing went while it was being made
      expect(await left()).toEqual([kept]);

      const orphan = await file(`${randomUUID()}_receipt.pdf`);
      let looks = 0;
      const stopping = { backupRunning: () => ++looks > 0, shouldStop: () => looks > 1 };
      expect(await purgeOrphanAttachmentFiles(dir, stopping)).toBe(0);
      expect(await left()).toEqual([kept, orphan].sort());
    });

    it('gives up on a backup that goes on for hours, leaving the files for the next run', async () => {
      const orphan = await file(`${randomUUID()}_receipt.pdf`);
      const now = Date.now();
      let hours = 0;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + hours * 3_600_000);
      try {
        expect(await purgeOrphanAttachmentFiles(dir, { backupRunning: () => (hours += 3) > 0 })).toBe(0);
      } finally {
        clock.mockRestore();
      }
      expect(await left()).toEqual([kept, orphan].sort());
    });

    it('keeps a file written since the run began, however long the run takes', async () => {
      // Its row may have committed after its ledger's rows were read.
      const uploaded = await file(`${randomUUID()}_receipt.pdf`, false);
      await file(`${randomUUID()}_receipt.pdf`);
      const now = Date.now();
      let days = 0;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + days * 24 * 3_600_000);
      try {
        // Two days go by from the first ledger read on.
        expect(await purgeOrphanAttachmentFiles(dir, { shouldStop: () => ((days = 2), false) })).toBe(1);
      } finally {
        clock.mockRestore();
      }
      expect(await left()).toEqual([kept, uploaded].sort());
    });

    it("removes nothing, and fails, when a ledger's rows can't be read", async () => {
      await file(`${randomUUID()}_receipt.pdf`);
      const named = await file(await onMerchant(b)); // the ledger whose names it can't know
      const before = await left();
      unreadable.tenantId = b.tenantId;
      await expect(purgeOrphanAttachmentFiles(dir)).rejects.toThrow('the ledger can’t be read');
      expect(await left()).toEqual(before);
      expect(before).toContain(named);
    });

    it('counts only the files it removes against the bound, not the ones it leaves', async () => {
      const fresh = [];
      for (let i = 0; i < 5; i++) fresh.push(await file(`${randomUUID()}_receipt.pdf`, false));
      for (let i = 0; i < 5; i++) {
        const link = `${randomUUID()}_link.pdf`;
        await fsp.symlink(path.join(dir, kept), path.join(dir, link));
        fresh.push(link);
      }
      await file(`${randomUUID()}_receipt.pdf`);
      expect(await purgeOrphanAttachmentFiles(dir, { limits: { batchSize: 1, maxBatches: 1 } })).toBe(1);
      expect(await left()).toEqual([kept, ...fresh].sort());
    });

    it('removes nothing from a directory the database names none of', async () => {
      const orphan = await file(`${randomUUID()}_receipt.pdf`);
      await fsp.unlink(path.join(dir, kept));
      expect(await purgeOrphanAttachmentFiles(dir)).toBe(0);
      expect(await left()).toEqual([orphan]);
    });

    it.each(['lstat', 'unlink'] as const)('fails when %s fails on a file, after removing the rest, with an error that names no file', async (call) => {
      const orphans: string[] = [];
      for (let i = 0; i < 3; i++) orphans.push(await file(`${randomUUID()}_receipt.pdf`));
      orphans.sort();
      const real = fsp[call] as (at: string) => Promise<unknown>;
      // The first fails; the second went meanwhile (its attachment's delete removed it), which is no failure.
      const spy = vi.spyOn(fsp, call).mockImplementation((async (at: string) => {
        const code = { [orphans[0]]: 'EACCES', [orphans[1]]: 'ENOENT' }[path.basename(at)];
        if (code) throw Object.assign(new Error(`${code}: ${call} '${at}'`), { code });
        return real(at);
      }) as never);
      try {
        await expect(purgeOrphanAttachmentFiles(dir)).rejects.toMatchObject({
          message: 'Removed 1 attachment files no row names; could not remove others (EACCES)',
        });
      } finally {
        spy.mockRestore();
      }
      expect(await left()).toEqual([kept, orphans[0], orphans[1]].sort());
    });

    it("runs in runRetention given the directory; a directory that isn't there has none, one that can't be read fails the job", async () => {
      await file(`${randomUUID()}_receipt.pdf`);
      const counts = await runRetention(farBack, { tenantIds: [], organizationIds: [], attachmentUploadDir: dir });
      expect(counts.attachment_files).toBe(1);
      expect(await left()).toEqual([kept]);

      expect(await purgeOrphanAttachmentFiles(path.join(dir, 'missing'))).toBe(0);
      const notADirectory = await file('not-a-directory.txt');
      await expect(
        runRetention(farBack, { tenantIds: [], organizationIds: [], attachmentUploadDir: path.join(dir, notADirectory) })
      ).rejects.toThrow(/attachment_files/);
    });
  });

  describe("a ledger's rows", () => {
    const notification = (t: TestTenant, status: string | null, createdDaysAgo: number) =>
      insert(t, 'notifications', {
        user_id: t.userId,
        recipient_email: t.userEmail,
        notification_type: 'budget_item',
        subject: 'Retention test',
        template_data: JSON.stringify({ rule: 'r' }),
        status,
        created_at: ago(createdDaysAgo),
      }).then((r) => r.id);
    const delivery = (t: TestTenant, createdDaysAgo: number) =>
      insert(t, 'notification_deliveries', {
        rule_key: 'retention-test',
        user_id: t.userId,
        subject_key: `subject-${randomBytes(6).toString('hex')}`,
        created_at: ago(createdDaysAgo),
      }).then((r) => r.id);
    const syncLog = (t: TestTenant, startedDaysAgo: number) =>
      insert(t, 'import_sync_log', {
        sync_type: 'full',
        sync_status: 'completed',
        sync_trigger: 'scheduled',
        sync_start_time: ago(startedDaysAgo),
        created_at: ago(startedDaysAgo),
      }).then((r) => r.id);
    const image = (t: TestTenant, createdHoursAgo: number) =>
      insert(t, 'stored_images', {
        mime_type: 'image/png',
        byte_size: 3,
        data: Buffer.from([1, 2, 3]),
        created_at: new Date(Date.now() - createdHoursAgo * 3_600_000),
      });
    const url = (img: { uuid: string }) => `/api/images/${img.uuid}`;

    const fixtures: Record<string, number> = {};
    const tenantBImages: number[] = [];

    beforeAll(async () => {
      // Notifications: sent or failed and old go; pending, processing, unknown and recent stay.
      fixtures.sentOld = await notification(a, 'sent', 100);
      fixtures.failedOld = await notification(a, 'failed', 91);
      fixtures.pendingOld = await notification(a, 'pending', 100);
      fixtures.processingOld = await notification(a, 'processing', 100);
      fixtures.noStatusOld = await notification(a, null, 100);
      fixtures.sentRecent = await notification(a, 'sent', 89);
      fixtures.sentOldB = await notification(b, 'sent', 100);
      // Deliveries: older than 365 days go.
      fixtures.deliveryOld = await delivery(a, 400);
      fixtures.deliveryRecent = await delivery(a, 300);
      fixtures.deliveryOldB = await delivery(b, 400);
      // Sync log: older than 180 days goes, except the ledger's newest.
      fixtures.syncOld = await syncLog(a, 300);
      fixtures.syncOlder = await syncLog(a, 181);
      fixtures.syncRecent = await syncLog(a, 5);
      fixtures.syncOnlyB = await syncLog(b, 500);
      // Images: what nothing points at, a day after it was stored.
      const orphanOld = await image(a, 25);
      const orphanNew = await image(a, 2);
      const ofAccount = await image(a, 48);
      const ofGoal = await image(a, 48);
      const ofMerchant = await image(a, 48);
      const ofInstitution = await image(a, 48);
      // Named only by another ledger's row: that ledger can't show it (RLS), so it goes.
      const namedByOtherTenant = await image(a, 48);
      const orphanB = await image(b, 48);
      tenantBImages.push(orphanB.id);
      await insert(a, 'accounts', { name: `Retention acct ${Date.now()}`, account_type: 'checking', account_group: 'cash', account_image: url(ofAccount) });
      // Matched whatever the case and form of the URL.
      await insert(a, 'goals', { name: `Retention goal ${Date.now()}`, image_path: `https://nuggets.example.com${url(ofGoal).toUpperCase()}` });
      await insert(a, 'merchants', { name: `Retention merchant ${Date.now()}`, merchant_image: url(ofMerchant) });
      await insert(a, 'account_institutions', { name: `Retention bank ${Date.now()}`, institution_image: url(ofInstitution) });
      await insert(b, 'merchants', { name: `Retention merchant B ${Date.now()}`, merchant_image: url(namedByOtherTenant) });
      Object.assign(fixtures, {
        orphanOld: orphanOld.id, orphanNew: orphanNew.id, ofAccount: ofAccount.id, ofGoal: ofGoal.id,
        ofMerchant: ofMerchant.id, ofInstitution: ofInstitution.id, namedByOtherTenant: namedByOtherTenant.id, orphanB: orphanB.id,
      });
    });

    it("deletes only that ledger's disposable rows, in batches", async () => {
      // Bounded to one batch of one row per job: one of each this run, the rest next run.
      const first = await purgeTenant(a.tenantId, policy, { limits: { batchSize: 1, maxBatches: 1 } });
      expect(first).toEqual({ notifications: 1, notification_deliveries: 1, import_sync_log: 1, stored_images: 1 });
      const second = await purgeTenant(a.tenantId, policy);
      expect(second).toEqual({ notifications: 1, notification_deliveries: 0, import_sync_log: 1, stored_images: 1 });
      expect(await purgeTenant(a.tenantId, policy)).toEqual({ notifications: 0, notification_deliveries: 0, import_sync_log: 0, stored_images: 0 });

      const f = fixtures;
      expect(await idsIn('notifications', [f.sentOld, f.failedOld, f.pendingOld, f.processingOld, f.noStatusOld, f.sentRecent, f.sentOldB]))
        .toEqual([f.pendingOld, f.processingOld, f.noStatusOld, f.sentRecent, f.sentOldB]);
      expect(await idsIn('notification_deliveries', [f.deliveryOld, f.deliveryRecent, f.deliveryOldB])).toEqual([f.deliveryRecent, f.deliveryOldB]);
      expect(await idsIn('import_sync_log', [f.syncOld, f.syncOlder, f.syncRecent, f.syncOnlyB])).toEqual([f.syncRecent, f.syncOnlyB]);
      expect(await idsIn('stored_images', [f.orphanOld, f.orphanNew, f.ofAccount, f.ofGoal, f.ofMerchant, f.ofInstitution, f.namedByOtherTenant, f.orphanB]))
        .toEqual([f.orphanNew, f.ofAccount, f.ofGoal, f.ofMerchant, f.ofInstitution, f.orphanB]);
    });

    it('stops between batches when asked to', async () => {
      const old = await notification(b, 'sent', 120);
      expect(await purgeTenant(b.tenantId, policy, { shouldStop: () => true })).toEqual({
        notifications: 0, notification_deliveries: 0, import_sync_log: 0, stored_images: 0,
      });
      expect(await idsIn('notifications', [old])).toEqual([old]);
    });

    it('runs every job, for the ledgers it is given', async () => {
      const counts = await runRetention(farBack, { tenantIds: [a.tenantId, b.tenantId] });
      expect(Object.keys(counts).sort()).toEqual(
        ['import_sync_log', 'notification_deliveries', 'notifications', 'organization_price_sync_runs', 'sessions', 'stored_images']
      );
      const f = fixtures;
      // B's turn came: its old rows went, its only (newest) sync log stayed.
      expect(await idsIn('notifications', [f.sentOldB])).toEqual([]);
      expect(await idsIn('notification_deliveries', [f.deliveryOldB])).toEqual([]);
      expect(await idsIn('import_sync_log', [f.syncOnlyB])).toEqual([f.syncOnlyB]);
      expect(await idsIn('stored_images', tenantBImages)).toEqual([]);
      // What A kept, it keeps.
      expect(await idsIn('notifications', [f.pendingOld, f.processingOld, f.noStatusOld, f.sentRecent])).toHaveLength(4);
      expect(await idsIn('stored_images', [f.orphanNew, f.ofAccount, f.ofGoal, f.ofMerchant])).toHaveLength(4);
    });
  });
});
