import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'crypto';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import type { Kysely } from 'kysely';
import type { DB } from '../../../db/schema.generated.js';
import { startFakeAws, type FakeAws } from '../../../test/fakeAws.js';
import type { ListedBackup } from '../../BackupService.js';

/** The settings table, in memory. */
const settings = vi.hoisted(() => new Map<string, string>());
vi.mock('../../systemSettings.js', () => ({
  readSystemSetting: async (key: string) => settings.get(key),
  readSystemSettings: async (keys: string[]) => Object.fromEntries(keys.filter((k) => settings.has(k)).map((k) => [k, settings.get(k)])),
  writeSystemSetting: async (key: string, value: string) => void settings.set(key, value),
}));

const { S3BackupService } = await import('../s3Backup.js');

const arns = {
  trustAnchorArn: 'arn:aws:rolesanywhere:us-east-1:123456789012:trust-anchor/11111111-2222-3333-4444-555555555555',
  profileArn: 'arn:aws:rolesanywhere:us-east-1:123456789012:profile/11111111-2222-3333-4444-555555555555',
  roleArn: 'arn:aws:iam::123456789012:role/backups',
};

/**
 * Copying backups to S3, against a stand-in for AWS (test/fakeAws.ts) that checks each sign-in's
 * certificate and signature: the real SDK, over HTTP, with real files.
 */
describe('S3BackupService', () => {
  let aws: FakeAws;
  let dir: string;
  let backups: ListedBackup[];
  let fakeDb: Kysely<DB>;
  let service: InstanceType<typeof S3BackupService>;

  const addBackup = async (fileName: string, options: { format?: ListedBackup['format']; bytes?: Buffer } = {}) => {
    const bytes = options.bytes ?? randomBytes(2000);
    const filePath = path.join(dir, fileName);
    await writeFile(filePath, bytes);
    backups.push({ fileName, filePath, size: bytes.length, created: new Date(), format: options.format ?? 'age' });
    return bytes;
  };
  const connection = () => ({ bucket: aws.bucket, ...arns });
  /** What the stack does: AWS trusts the authority in the template. */
  const runTemplate = async () => {
    const { template } = await service.template();
    const pem = /-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/.exec(template)?.[0] ?? '';
    aws.authority = pem.replace(/^ +/gm, '');
  };
  const connected = async () => {
    await service.createCertificate({ replace: true });
    await runTemplate();
    await service.connect(connection());
  };

  beforeEach(async () => {
    settings.clear();
    aws = await startFakeAws();
    dir = await mkdtemp(path.join(os.tmpdir(), 's3-backups-'));
    backups = [];
    await writeFile(path.join(dir, 'key'), randomBytes(32).toString('base64'));
    vi.stubEnv('DATA_ENCRYPTION_KEY_FILE', path.join(dir, 'key'));
    const db = { transaction: () => ({ execute: (work: (trx: unknown) => Promise<unknown>) => work(db) }) };
    fakeDb = db as unknown as Kysely<DB>;
    service = new S3BackupService({ readBackups: async () => [...backups] }, { db: fakeDb, endpoints: aws.endpoints });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await aws.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('connects with the template’s certificate, and stores its private key only sealed', async () => {
    expect(await service.status()).toEqual({ certificate: null, connection: null, autoCopy: true, copying: false, lastCopy: null });
    await connected();
    expect(await service.status()).toMatchObject({ connection: { bucket: aws.bucket, folder: 'nuggets/' }, certificate: { expiresAt: expect.any(String) } });
    expect(settings.get('s3_private_key')).toBeTruthy();
    expect([...settings.values()].join('\n')).not.toContain('PRIVATE KEY');
    expect((await service.template()).template).not.toContain('PRIVATE KEY');
  });

  it('needs a certificate before the template or a connection', async () => {
    await expect(service.template()).rejects.toMatchObject({ code: 'S3_NO_CERTIFICATE' });
    await expect(service.connect(connection())).rejects.toMatchObject({ code: 'S3_NO_CERTIFICATE' });
    await expect(service.startCopy()).rejects.toMatchObject({ code: 'S3_NOT_CONNECTED' });
    await expect(service.listFiles()).rejects.toMatchObject({ code: 'S3_NOT_CONNECTED' });
  });

  it('saves nothing when AWS doesn’t let it in, and says why without AWS’s own text', async () => {
    await service.createCertificate({ replace: true });
    await runTemplate();
    await expect(service.connect({ ...connection(), bucket: 'another-bucket' })).rejects.toMatchObject({
      code: 'S3_REFUSED',
      message: 'There is no S3 bucket with that name.',
    });
    // A new certificate the stack doesn't have yet.
    await service.createCertificate({ replace: true });
    await expect(service.connect(connection())).rejects.toMatchObject({ code: 'S3_REFUSED', message: expect.stringMatching(/didn't accept this server's certificate/) });
    expect((await service.status()).connection).toBeNull();
  });

  it('copies every encrypted backup the bucket doesn’t have, byte for byte, and no other file', async () => {
    const first = await addBackup('a.tar.age');
    const old = await addBackup('b.enc', { format: 'legacy' });
    await addBackup('c.tar.age', { format: 'tar' });
    await addBackup('d.tar.age', { format: 'unknown' });
    // Three there already: the list comes two to a page.
    for (const name of ['e', 'f', 'g']) {
      await addBackup(`${name}.tar.age`);
      aws.objects.set(`nuggets/${name}.tar.age`, Buffer.from('there already'));
    }
    await connected();
    expect(await service.copyMissing()).toMatchObject({ copied: 2, failed: 0, problem: null });
    expect(aws.objects.get('nuggets/a.tar.age')?.equals(first)).toBe(true);
    expect(aws.objects.get('nuggets/b.enc')?.equals(old)).toBe(true);
    expect(aws.objects.get('nuggets/g.tar.age')?.toString()).toBe('there already');
    const kept = Buffer.from('there already').length;
    expect((await service.listFiles()).sort((a, b) => a.fileName.localeCompare(b.fileName))).toEqual([
      { fileName: 'a.tar.age', size: first.length },
      { fileName: 'b.enc', size: old.length },
      { fileName: 'e.tar.age', size: kept },
      { fileName: 'f.tar.age', size: kept },
      { fileName: 'g.tar.age', size: kept },
    ]);
    // The same credentials for all of a run's requests.
    const before = aws.sessions.length;
    expect(await service.copyMissing()).toMatchObject({ copied: 0, failed: 0 });
    expect(aws.sessions.length).toBe(before + 1);
  });

  it('sends a large backup in parts', async () => {
    const bytes = await addBackup('large.tar.age', { bytes: randomBytes(35 * 1024 * 1024) });
    await connected();
    expect(await service.copyMissing()).toMatchObject({ copied: 1, failed: 0 });
    expect(aws.multipartUploads).toBe(1);
    expect(aws.objects.get('nuggets/large.tar.age')?.equals(bytes)).toBe(true);
  });

  it('goes on after a backup that didn’t go, records it, and copies it the next time', async () => {
    await addBackup('bad.tar.age');
    await addBackup('good.tar.age');
    await connected();
    aws.refusePut = 'bad';
    expect(await service.copyMissing()).toMatchObject({ copied: 1, failed: 1, problem: expect.stringMatching(/isn't allowed/) });
    expect((await service.status()).lastCopy).toMatchObject({ copied: 1, failed: 1 });
    aws.refusePut = null;
    expect(await service.copyMissing()).toMatchObject({ copied: 1, failed: 0, problem: null });
    expect(aws.objects.has('nuggets/bad.tar.age')).toBe(true);
  });

  it('says it failed when it can’t read the backups here, all or one', async () => {
    await connected();
    await addBackup('good.tar.age');
    // Its first bytes couldn't be read, and still can't: /proc/self/mem fails with EIO, as a bad disk does.
    backups.push({ fileName: 'bad.tar.age', filePath: '/proc/self/mem', size: 1, created: new Date(), format: 'unknown' });
    expect(await service.copyMissing()).toMatchObject({ copied: 1, failed: 1, problem: expect.stringMatching(/couldn't read its own backups/) });
    const unreadable = new S3BackupService(
      { readBackups: () => Promise.reject(Object.assign(new Error('EIO: i/o error, scandir'), { code: 'EIO' })) },
      { db: fakeDb, endpoints: aws.endpoints }
    );
    expect(await unreadable.copyMissing()).toMatchObject({ copied: 0, problem: expect.stringMatching(/couldn't read its own backups/) });
  });

  it('never replaces a copy, even one that came after the bucket was listed', async () => {
    await addBackup('a.tar.age');
    await connected();
    aws.onPut = (key) => void aws.objects.set(key, Buffer.from('came first'));
    expect(await service.copyMissing()).toMatchObject({ copied: 0, failed: 0, problem: null });
    expect(aws.objects.get('nuggets/a.tar.age')?.toString()).toBe('came first');
  });

  it('keeps the certificate it has unless asked to replace it', async () => {
    expect(await service.createCertificate({ replace: false })).toBe(true);
    const { template } = await service.template();
    expect(await service.createCertificate({ replace: false })).toBe(false);
    expect((await service.template()).template).toBe(template);
    expect(await service.createCertificate({ replace: true })).toBe(true);
    expect((await service.template()).template).not.toBe(template);
    // One it can't sign in with isn't kept.
    settings.set('s3_private_key', Buffer.from('not ours').toString('base64'));
    expect(await service.createCertificate({ replace: false })).toBe(true);
  });

  it.each(['disconnect', 'connect'] as const)('stops the copy running on %s, and sends nothing more', async (end) => {
    await addBackup('large.tar.age', { bytes: randomBytes(35 * 1024 * 1024) });
    await addBackup('next.tar.age');
    await connected();
    const started = new Promise<void>((resolve) => {
      aws.onPut = async () => {
        resolve();
        await new Promise((later) => setTimeout(later, 200));
      };
    });
    const run = service.copyMissing();
    await started;
    if (end === 'disconnect') await service.disconnect();
    else await service.connect({ ...connection(), roleArn: `${arns.roleArn}-2` });
    expect(await run).toBeNull();
    expect(await service.status()).toMatchObject({ copying: false, lastCopy: null });
    await vi.waitFor(() => expect(aws.abortedUploads).toBe(1));
    expect(aws.objects.size).toBe(0);
  });

  it('stops a backup sent in one request on disconnect, and doesn’t send it again', async () => {
    await addBackup('small.tar.age');
    await connected();
    let puts = 0;
    const started = new Promise<void>((resolve) => {
      aws.onPut = () => {
        puts++;
        resolve();
        // The first is never answered; a second would be taken.
        return puts === 1 ? new Promise(() => {}) : undefined;
      };
    });
    const run = service.copyMissing();
    await started;
    await service.disconnect();
    expect(await run).toBeNull();
    await new Promise((later) => setTimeout(later, 500));
    expect(puts).toBe(1);
    expect(aws.objects.size).toBe(0);
  });

  it('cuts off a request being sent on disconnect', async () => {
    await addBackup('mid.tar.age', { bytes: randomBytes(10 * 1024 * 1024) });
    await connected();
    aws.slowBody = 20;
    const run = service.copyMissing();
    await new Promise((later) => setTimeout(later, 300));
    await service.disconnect();
    expect(await run).toBeNull();
    await vi.waitFor(() => expect(aws.cutShort).toBe(1), { timeout: 8000 });
    aws.slowBody = 0;
    expect(aws.objects.size).toBe(0);
  });

  it('doesn’t save a connection when S3 was disconnected while AWS was asked', async () => {
    await connected();
    let asked = () => {};
    const listing = new Promise<void>((resolve) => (asked = resolve));
    let answer = () => {};
    aws.onList = () => {
      asked();
      return new Promise((resolve) => (answer = resolve));
    };
    const connecting = service.connect(connection());
    await listing;
    await service.disconnect();
    answer();
    await expect(connecting).rejects.toMatchObject({ code: 'S3_CHANGED' });
    expect(await service.status()).toMatchObject({ certificate: null, connection: null });
  });

  it('says so when the certificate has ended', async () => {
    await addBackup('a.tar.age');
    await connected();
    const sixYearsOn = Date.now() + 6 * 366 * 24 * 60 * 60 * 1000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(sixYearsOn);
    expect(await service.copyMissing()).toMatchObject({ copied: 0, problem: expect.stringMatching(/certificate for AWS has ended/) });
    now.mockRestore();
  });

  it('records a run AWS refused altogether', async () => {
    await addBackup('a.tar.age');
    await connected();
    await service.createCertificate({ replace: true });
    expect(await service.copyMissing()).toMatchObject({ copied: 0, failed: 0, problem: expect.stringMatching(/certificate/) });
  });

  it('copies a backup made while a copy runs, in one more run however many ask', async () => {
    await addBackup('a.tar.age');
    await connected();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => {
      aws.onPut = async () => {
        resolve();
        await held;
      };
    });
    const first = service.copyMissing();
    await started;
    expect((await service.status()).copying).toBe(true);
    await addBackup('b.tar.age');
    const [second, third] = [service.copyMissing(), service.copyMissing()];
    expect(second).toBe(third);
    release();
    expect(await first).toMatchObject({ copied: 1 });
    expect(await second).toMatchObject({ copied: 1 });
    expect((await service.status()).copying).toBe(false);
  });

  it('copies a new backup by itself unless that is off or nothing is connected', async () => {
    await addBackup('a.tar.age');
    await service.copyNewBackup();
    await connected();
    await service.setAutoCopy(false);
    await service.copyNewBackup();
    expect(aws.objects.size).toBe(0);
    await service.setAutoCopy(true);
    await service.copyNewBackup();
    expect([...aws.objects.keys()]).toEqual(['nuggets/a.tar.age']);
  });

  it('forgets the bucket, the certificate and its key on disconnect, and leaves the copies', async () => {
    await addBackup('a.tar.age');
    await connected();
    await service.copyMissing();
    await service.disconnect();
    expect(await service.status()).toEqual({ certificate: null, connection: null, autoCopy: true, copying: false, lastCopy: null });
    expect([...settings.values()].every((value) => value === '')).toBe(true);
    expect(aws.objects.size).toBe(1);
  });

  it('says to make a new certificate when its key was sealed by another server', async () => {
    await connected();
    settings.set('s3_private_key', Buffer.from('not ours').toString('base64'));
    await expect(service.listFiles()).rejects.toMatchObject({ code: 'S3_KEY_UNREADABLE' });
    expect(await service.copyMissing()).toMatchObject({ problem: expect.stringMatching(/make a new certificate/) });
  });
});
