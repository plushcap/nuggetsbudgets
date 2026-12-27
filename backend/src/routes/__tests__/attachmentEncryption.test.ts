import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

// This file's server has a data key: before any module reads it (config(), serverUploadKey()).
const keyFile = vi.hoisted(() => {
  /* eslint-disable @typescript-eslint/no-require-imports -- hoisted above the imports */
  const fs = require('fs') as typeof import('fs');
  const os = require('os') as typeof import('os');
  const path = require('path') as typeof import('path');
  const crypto = require('crypto') as typeof import('crypto');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'upload-key-')), 'data_encryption_key');
  fs.writeFileSync(file, crypto.randomBytes(32).toString('base64'));
  process.env.DATA_ENCRYPTION_KEY_FILE = file;
  return file;
});

import request from 'supertest';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { promises as fsp } from 'fs';
import { createAttachmentRoutes } from '../attachments.js';
import { UPLOAD_DIR } from '../../services/attachments/AttachmentService.js';
import { isSealed } from '../../services/attachments/fileEncryption.js';
import { answerError } from '../../utils/apiError.js';
import { createTestTenant, type TestTenant } from '../../test/testTenant.js';

/**
 * With a data key, an uploaded file is stored encrypted, and downloaded as it was uploaded; a file
 * stored before files were encrypted still downloads as it is.
 */
describe('attachment files stored encrypted', () => {
  let app: Express;
  let tenant: TestTenant;
  let transactionId: number;
  const stored: string[] = [];
  const PDF = Buffer.from('%PDF-1.4 the paystub of a made-up person');

  beforeAll(async () => {
    tenant = await createTestTenant('Attachment encryption');
    const account = await tenant.pool.query<{ id: number }>(
      `INSERT INTO accounts (name, account_type, account_group, type) VALUES ('Encrypted checking', 'checking', 'cash', 'Asset') RETURNING id`
    );
    transactionId = (
      await tenant.pool.query<{ id: number }>(
        `INSERT INTO transactions (account_id, amount, transaction_date, type, description) VALUES ($1, -5, '2026-03-01', 'expense', 'Receipt') RETURNING id`,
        [account.rows[0]!.id]
      )
    ).rows[0]!.id;
    app = express();
    app.use(tenant.context());
    app.use('/api/attachments', createAttachmentRoutes());
    app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => answerError(err, res));
    await fsp.mkdir(UPLOAD_DIR, { recursive: true });
  });

  afterAll(async () => {
    await Promise.all(stored.map((f) => fsp.unlink(path.join(UPLOAD_DIR, f)).catch(() => undefined)));
    await tenant?.cleanup();
    await fsp.rm(path.dirname(keyFile), { recursive: true, force: true });
  });

  it('stores the file encrypted and serves it as uploaded', async () => {
    const res = await request(app)
      .post('/api/attachments/upload')
      .field('transaction_id', String(transactionId))
      .attach('attachments', PDF, 'paystub.pdf')
      .expect(201);
    const attachment = res.body.attachments[0] as { uuid: string; safe_filename: string; file_size: number };
    stored.push(attachment.safe_filename);
    expect(attachment.file_size).toBe(PDF.length);

    const onDisk = await fsp.readFile(path.join(UPLOAD_DIR, attachment.safe_filename));
    expect(isSealed(onDisk)).toBe(true);
    expect(onDisk.includes(Buffer.from('made-up person'))).toBe(false);

    const download = await request(app).get(`/api/attachments/file/${attachment.uuid}`).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => cb(null, Buffer.concat(parts)));
    }).expect(200);
    expect(download.headers['content-type']).toBe('application/pdf');
    expect(download.body).toEqual(PDF);
  });

  it('serves a file stored before files were encrypted as it is', async () => {
    const OLDER = Buffer.from('%PDF-1.4 an older paystub of a made-up person');
    const res = await request(app)
      .post('/api/attachments/upload')
      .field('transaction_id', String(transactionId))
      .attach('attachments', OLDER, 'older.pdf')
      .expect(201);
    const attachment = res.body.attachments[0] as { uuid: string; safe_filename: string };
    stored.push(attachment.safe_filename);
    // As a file from before was stored: its bytes as uploaded.
    await fsp.writeFile(path.join(UPLOAD_DIR, attachment.safe_filename), OLDER);

    const download = await request(app).get(`/api/attachments/file/${attachment.uuid}`).buffer(true).parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => cb(null, Buffer.concat(parts)));
    }).expect(200);
    expect(download.body).toEqual(OLDER);
  });
});
