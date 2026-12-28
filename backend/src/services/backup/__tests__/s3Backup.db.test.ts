import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'crypto';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import type { Kysely } from 'kysely';
import type { DB } from '../../../db/schema.generated.js';
import { globalDb } from '../../../db/withTenant.js';
import { startFakeAws, type FakeAws } from '../../../test/fakeAws.js';
import { S3BackupService } from '../s3Backup.js';

/**
 * S3 copies with their settings in the real table: a certificate and its sealed key are longer
 * than a setting could once be. Everything is in one transaction, rolled back, since the
 * settings are the whole deployment's.
 */
describe('S3BackupService and its stored settings', () => {
  let aws: FakeAws;
  let dir: string;

  beforeAll(async () => {
    aws = await startFakeAws();
    dir = await mkdtemp(path.join(os.tmpdir(), 's3-settings-'));
    await writeFile(path.join(dir, 'key'), randomBytes(32).toString('base64'));
    vi.stubEnv('DATA_ENCRYPTION_KEY_FILE', path.join(dir, 'key'));
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await aws.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('makes a certificate, connects, copies and disconnects', async () => {
    const rollback = new Error('rolled back');
    const work = globalDb.transaction().execute(async (trx) => {
      const db = new Proxy(trx, {
        get: (target, name) => {
          if (name === 'transaction') return () => ({ execute: (inner: (t: unknown) => unknown) => inner(trx) });
          const value: unknown = Reflect.get(target, name, target);
          return typeof value === 'function' ? (value.bind(target) as unknown) : value;
        },
      }) as unknown as Kysely<DB>;
      const filePath = path.join(dir, 'a.tar.age');
      await writeFile(filePath, randomBytes(100));
      const backup = { fileName: 'a.tar.age', filePath, size: 100, created: new Date(), format: 'age' as const };
      const service = new S3BackupService({ readBackups: async () => [backup] }, { db, endpoints: aws.endpoints });

      await service.createCertificate({ replace: true });
      const { template } = await service.template();
      aws.authority = (/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/.exec(template)?.[0] ?? '').replace(/^ +/gm, '');
      await service.connect({
        bucket: aws.bucket,
        trustAnchorArn: 'arn:aws:rolesanywhere:us-east-1:123456789012:trust-anchor/11111111-2222-3333-4444-555555555555',
        profileArn: 'arn:aws:rolesanywhere:us-east-1:123456789012:profile/11111111-2222-3333-4444-555555555555',
        roleArn: 'arn:aws:iam::123456789012:role/backups',
      });
      expect(await service.copyMissing()).toMatchObject({ copied: 1, failed: 0, problem: null });
      expect(await service.status()).toMatchObject({ connection: { bucket: aws.bucket }, lastCopy: { copied: 1 } });
      await service.disconnect();
      expect(await service.status()).toMatchObject({ certificate: null, connection: null, lastCopy: null });
      throw rollback;
    });
    await expect(work).rejects.toBe(rollback);
  });
});
