import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express, { type Express } from 'express';
import { existsSync, mkdtempSync, readdirSync } from 'fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import type { Pool } from 'pg';
import request from 'supertest';

// Set before the app's modules load, as a deployment sets it before the server starts: the
// uploads directory is read once (utils/uploadDir.ts).
const { uploadsDir } = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/uploads-dir-setting-${process.pid}-${Date.now().toString(36)}`;
  process.env.UPLOADS_DIR = dir;
  return { uploadsDir: dir };
});

import { BackupService } from '../../services/BackupService.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';
import { getDirname } from '../../utils/esm-compat.js';
import { createAttachmentRoutes } from '../attachments.js';

/**
 * With UPLOADS_DIR set, an attachment's file is written where the backup reads, and one a
 * restore puts back is the one the attachment serves. (It was written to `<backend>/uploads`
 * whatever the setting, so backups held no attachments, and a restore's were never served.)
 */
describe('UPLOADS_DIR set to another directory', () => {
  const MARK = `uds${process.pid}${Date.now().toString(36)}`;
  const defaultDir = path.resolve(getDirname(import.meta.url), '../../../uploads');
  let tenant: TestTenant;
  let app: Express;
  let work: string;
  let transactionId: number;

  beforeAll(async () => {
    work = mkdtempSync(path.join(os.tmpdir(), 'uploads-dir-work-'));
    tenant = await createTestTenant('Uploads directory setting');
    const account = await tenant.pool.query<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Uploads checking', 'checking', 'cash', 'Asset') RETURNING id`
    );
    const transaction = await tenant.pool.query<{ id: number }>(
      `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -5, '2026-03-01', 'expense', 'Receipt') RETURNING id`,
      [account.rows[0]!.id]
    );
    transactionId = transaction.rows[0]!.id;
    app = express();
    app.use(tenant.context());
    app.use('/api/attachments', createAttachmentRoutes());
  });

  afterAll(async () => {
    delete process.env.UPLOADS_DIR;
    await tenant?.cleanup();
    for (const dir of [work, uploadsDir]) if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('keeps an attachment where backups and restores look', async () => {
    const uploaded = await request(app)
      .post('/api/attachments/upload')
      .field('transaction_id', String(transactionId))
      .attach('attachments', Buffer.from('%PDF-1.4 uploaded'), `${MARK}.pdf`);
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    const { uuid, safe_filename: file } = (await tenant.pool.query<{ uuid: string; safe_filename: string }>('SELECT uuid, safe_filename FROM attachments')).rows[0]!;
    expect(await readdir(uploadsDir)).toEqual([file]);
    expect(existsSync(defaultDir) ? readdirSync(defaultDir).filter((name) => name.includes(MARK)) : []).toEqual([]);

    // A restore, its database aside: the backup's files replace the uploads, which are kept aside.
    const incoming = path.join(work, 'extracted', 'uploads');
    await mkdir(incoming, { recursive: true });
    await writeFile(path.join(incoming, file), '%PDF-1.4 from the backup');
    const backups = new BackupService({} as Pool, { tempDir: path.join(work, 'temp'), backupLocation: path.join(work, 'backups') });
    const { previous, restored } = await (
      backups as unknown as { replaceUploads: (from: string) => Promise<{ previous: string; restored: number }> }
    ).replaceUploads(incoming);
    expect(restored).toBe(1);
    expect(await readFile(path.join(previous, file), 'utf8')).toBe('%PDF-1.4 uploaded');

    const served = await request(app).get(`/api/attachments/file/${uuid}`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect([served.status, String(served.body)]).toEqual([200, '%PDF-1.4 from the backup']);

    expect((await request(app).delete(`/api/attachments/${uuid}`)).status).toBeLessThan(300);
    expect(await readdir(uploadsDir)).toEqual([]);
  });
});
