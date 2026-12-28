import { createReadStream, existsSync } from 'fs';
import type { Kysely } from 'kysely';
import { S3Client, S3ServiceException, paginateListObjectsV2 } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { s3ConfigRequestSchema, s3LastCopySchema, type S3ConfigRequest, type S3File, type S3LastCopy, type S3Status } from '@nuggets/shared';
import { z } from 'zod';
import type { DB } from '../../db/schema.generated.js';
import { globalDb } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { publicErrorMessage } from '../../utils/apiError.js';
import {
  RoleSessionError,
  arnRegion,
  certificateExpiry,
  createClientIdentity,
  createRoleSession,
  type ClientIdentity,
} from '../aws/rolesAnywhere.js';
import { detectBackupFormat } from '../../utils/backupFormat.js';
import { errorCode } from '../../utils/errors.js';
import type { BackupService, ListedBackup } from '../BackupService.js';
import { EncryptionKeyUnavailableError, EncryptionService } from '../EncryptionService.js';
import { readSystemSetting, readSystemSettings, writeSystemSetting } from '../systemSettings.js';
import { BackupError, s3CertificateEnded, s3Changed, s3KeyUnreadable, s3NoCertificate, s3NotConnected, s3Refused } from './errors.js';
import { S3_SETTINGS as KEYS } from './s3Settings.js';
import { S3_FOLDER, S3_TEMPLATE_FILE_NAME, s3Template } from './s3Template.js';

const logger = createLogger({ service: 'S3BackupService' });

const certificatesSchema = z.object({ certificate: z.string(), authority: z.string() });

const CERTIFICATE_NAME = 'Nuggets backups';

/** Backups are sent in parts of this size, two at a time: at most 32 MB of a backup in memory. */
const PART_SIZE = 16 * 1024 * 1024;
const PARTS_AT_ONCE = 2;
const CONNECT_TIMEOUT_MS = 15_000;
/** A connection to S3 with nothing sent or received for this long is given up on. */
const IDLE_TIMEOUT_MS = 120_000;

/** A stored JSON setting that `schema` accepts, else null (unset, or not what this version writes). */
function parseSetting<T>(schema: z.ZodType<T>, value: string | null | undefined): T | null {
  if (!value) return null;
  try {
    return schema.parse(JSON.parse(value));
  } catch (err) {
    logger.error({ err }, 'A stored S3 setting could not be read');
    return null;
  }
}

/** What Node says when a file or folder here can't be read. */
const UNREADABLE = new Set(['EIO', 'EACCES', 'EPERM', 'ESTALE']);

/** What to tell a person about a failed copy: by its kind, never its text (which is logged). */
function copyProblem(error: unknown): string {
  if (UNREADABLE.has(errorCode(error) ?? '')) return "This server couldn't read its own backups. The server log has the details.";
  if (error instanceof RoleSessionError) {
    if (error.status === 403) {
      return "AWS didn't accept this server's certificate for that role. Check that the stack was made, or updated, with the template downloaded last, that its trust anchor is on, and that this server's clock is right.";
    }
    if (error.status === 404) return 'AWS has no trust anchor, profile or role with those ARNs. Copy them again from the stack’s outputs.';
    return `AWS couldn't sign this server in (${error.status}). Try again in a few minutes.`;
  }
  if (error instanceof S3ServiceException) {
    if (error.name === 'NoSuchBucket') return 'There is no S3 bucket with that name.';
    if (error.$metadata.httpStatusCode === 403) return "The role isn't allowed to list that S3 bucket, or to add backups to it.";
    return "S3 couldn't take the request. The server log has the details.";
  }
  return publicErrorMessage(error, "AWS couldn't be reached. The server log has the details.");
}

export interface S3BackupOptions {
  /** Where its settings are: globalDb, or a test's stand-in. */
  db?: Kysely<DB> | undefined;
  /** AWS's addresses, for a test's stand-in. */
  endpoints?: { rolesAnywhere: string; s3: string } | undefined;
}

/**
 * Copies of the backups in an S3 bucket. This server signs in to AWS as an IAM role, with a
 * certificate it made itself (services/aws/rolesAnywhere.ts), so no AWS key is stored.
 *
 * There is one way to copy, {@link copyMissing}: every encrypted backup on this server the
 * bucket doesn't have. A new backup, connecting, and "Copy now" all run it, so a copy that
 * failed is made by the next one. One instance is shared by the routes and the backup scheduler.
 */
export class S3BackupService {
  private readonly db: Kysely<DB>;
  private readonly endpoints: S3BackupOptions['endpoints'];
  /** The copy running or last run; the next one waits for it. */
  private current: Promise<unknown> = Promise.resolve();
  /** A copy waiting for the one running: it will see every backup there is by then, so one is enough. */
  private waiting: Promise<S3LastCopy | null> | null = null;
  private running = 0;
  /** Stops the copy running, when what it copies to is no longer what is set. */
  private stop: AbortController | null = null;
  /** The write of its settings running or last run: what one checks still holds when it writes. */
  private writing: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly backups: Pick<BackupService, 'readBackups'>,
    options: S3BackupOptions = {}
  ) {
    this.db = options.db ?? globalDb;
    this.endpoints = options.endpoints;
  }

  private write(key: string, value: string, db: Kysely<DB> = this.db): Promise<void> {
    return writeSystemSetting(key, value, { category: 'backup' }, db);
  }

  /** Run `work`, which reads and writes the settings, after any other. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.writing.then(work);
    this.writing = run.catch(() => {});
    return run;
  }

  async status(): Promise<Omit<S3Status, 'success'>> {
    const stored = await readSystemSettings([KEYS.connection, KEYS.certificate, KEYS.autoCopy, KEYS.lastCopy], this.db);
    const connection = parseSetting(s3ConfigRequestSchema, stored[KEYS.connection]);
    const certificates = parseSetting(certificatesSchema, stored[KEYS.certificate]);
    return {
      certificate: certificates && { expiresAt: certificateExpiry(certificates.certificate).toISOString() },
      connection: connection && { bucket: connection.bucket, folder: S3_FOLDER },
      autoCopy: stored[KEYS.autoCopy] !== 'false',
      copying: this.running > 0,
      lastCopy: connection && parseSetting(s3LastCopySchema, stored[KEYS.lastCopy]),
    };
  }

  /**
   * Make this server a certificate: AWS trusts it once the stack has it. One it can sign in with
   * stays, unless asked to `replace` it, which ends the stack's trust until it is updated. Says if
   * it made one.
   */
  async createCertificate({ replace }: { replace: boolean }): Promise<boolean> {
    return this.exclusive(async () => {
      if (!replace && (await this.hasUsableCertificate())) return false;
      const { privateKey, ...certificates } = await createClientIdentity(CERTIFICATE_NAME);
      const sealed = await new EncryptionService().encryptString(privateKey);
      await this.db.transaction().execute(async (trx) => {
        await this.write(KEYS.certificate, JSON.stringify(certificates), trx);
        await this.write(KEYS.privateKey, sealed, trx);
      });
      return true;
    });
  }

  /** The CloudFormation template that trusts this server's certificate. */
  async template(): Promise<{ fileName: string; template: string }> {
    const certificates = await this.readCertificates();
    if (!certificates) throw s3NoCertificate();
    return { fileName: S3_TEMPLATE_FILE_NAME, template: s3Template(certificates.authority) };
  }

  /** Save where backups go, once AWS has let this server list the bucket; nothing is saved if it doesn't. */
  async connect(connection: S3ConfigRequest): Promise<void> {
    const identity = await this.identity();
    await this.listBucket(connection, identity);
    await this.exclusive(async () => {
      // Listing takes seconds: a certificate replaced or forgotten since isn't the one AWS let in.
      if ((await this.readCertificates())?.certificate !== identity.certificate) throw s3Changed();
      await this.db.transaction().execute(async (trx) => {
        await this.write(KEYS.connection, JSON.stringify(connection), trx);
        await this.write(KEYS.lastCopy, '', trx);
      });
      this.stop?.abort();
    });
  }

  /** Forget the bucket and this server's certificate, and stop a copy running. The copies in the bucket stay. */
  async disconnect(): Promise<void> {
    await this.exclusive(async () => {
      await this.db.transaction().execute(async (trx) => {
        for (const key of Object.values(KEYS)) await this.write(key, '', trx);
      });
      this.stop?.abort();
    });
  }

  async setAutoCopy(autoCopy: boolean): Promise<void> {
    await this.write(KEYS.autoCopy, String(autoCopy));
  }

  /** The backups in the bucket, with their sizes there: listing gives both, without reading a file. */
  async listFiles(): Promise<S3File[]> {
    const connection = await this.readConnection();
    if (!connection) throw s3NotConnected();
    return Array.from(await this.listBucket(connection, await this.identity()), ([fileName, size]) => ({ fileName, size }));
  }

  /**
   * After a backup was made, and when the server starts (a copy may have been cut short): copy
   * every backup that hasn't gone, unless that is off. Never throws.
   */
  async copyNewBackup(): Promise<void> {
    try {
      const { connection, autoCopy } = await this.status();
      if (connection && autoCopy) await this.copyMissing();
    } catch (err) {
      logger.error({ err }, 'Could not check whether to copy backups to S3');
    }
  }

  /** Copying asked for by a person: refused when there is nowhere to copy to, else done in the background. */
  async startCopy(): Promise<void> {
    if (!(await this.readConnection())) throw s3NotConnected();
    void this.copyMissing();
  }

  /**
   * Copy every encrypted backup on this server that the bucket doesn't have, one run at a time.
   * Resolves with how it went, which it also records for the page; null when not connected, or
   * stopped because the connection was changed or ended.
   * Never rejects.
   */
  copyMissing(): Promise<S3LastCopy | null> {
    if (this.waiting) return this.waiting;
    const run = this.current.then(async () => {
      this.waiting = null;
      try {
        return await this.copyOnce();
      } catch (err) {
        logger.error({ err }, 'Could not record how copying backups to S3 went');
        return null;
      } finally {
        this.running--;
      }
    });
    this.running++;
    this.waiting = run;
    this.current = run;
    return run;
  }

  private async copyOnce(): Promise<S3LastCopy | null> {
    // Before the connection is read, so one ended after that stops this run.
    const stop = new AbortController();
    this.stop = stop;
    const connection = await this.readConnection();
    if (!connection) return null;
    let copied = 0;
    let failed = 0;
    let problem: string | null = null;
    let client: S3Client | null = null;
    try {
      client = this.client(connection, await this.identity(), stop.signal);
      const there = await this.filesThere(connection, client);
      for (const backup of await this.backups.readBackups()) {
        if (stop.signal.aborted) break;
        if (there.has(backup.fileName)) continue;
        try {
          // 'unknown' may be a file that couldn't be read: read again, that fails.
          const format = backup.format === 'unknown' ? await detectBackupFormat(backup.filePath) : backup.format;
          // Never a file that isn't encrypted, whatever its name says.
          if (format !== 'age' && format !== 'legacy') continue;
          await this.upload(connection, client, backup, stop);
          copied++;
          logger.info({ fileName: backup.fileName, size: backup.size }, 'Backup copied to S3');
        } catch (err) {
          // Not failures: stopped, deleted since it was listed, or in the bucket since that was.
          if (stop.signal.aborted) break;
          if (errorCode(err) === 'ENOENT' || !existsSync(backup.filePath)) continue;
          if (err instanceof S3ServiceException && err.name === 'PreconditionFailed') continue;
          failed++;
          problem ??= copyProblem(err);
          logger.error({ err, fileName: backup.fileName }, 'Failed to copy a backup to S3');
        }
      }
    } catch (err) {
      problem = copyProblem(err);
      if (!stop.signal.aborted) logger.error({ err }, 'Failed to copy backups to S3');
    } finally {
      client?.destroy();
    }
    const result: S3LastCopy = { finishedAt: new Date().toISOString(), copied, failed, problem };
    return this.exclusive(async () => {
      // Not over a connection changed or ended meanwhile, whose page would show this one's result.
      if (stop.signal.aborted) return null;
      await this.write(KEYS.lastCopy, JSON.stringify(result));
      return result;
    });
  }

  private async upload(connection: S3ConfigRequest, client: S3Client, backup: ListedBackup, stop: AbortController): Promise<void> {
    const body = createReadStream(backup.filePath);
    try {
      await new Upload({
        client,
        params: {
          Bucket: connection.bucket,
          Key: `${S3_FOLDER}${backup.fileName}`,
          Body: body,
          ContentType: 'application/octet-stream',
          // Only as a new object: the role isn't allowed to replace one.
          IfNoneMatch: '*',
        },
        abortController: stop,
        partSize: PART_SIZE,
        queueSize: PARTS_AT_ONCE,
      }).done();
    } finally {
      body.destroy();
    }
  }

  /** The backups in the bucket, for a person who asked: a failure is a refusal that says why. */
  private async listBucket(connection: S3ConfigRequest, identity: ClientIdentity): Promise<Map<string, number>> {
    const client = this.client(connection, identity);
    try {
      return await this.filesThere(connection, client);
    } catch (err) {
      logger.warn({ err }, 'Could not list the backups in S3');
      throw s3Refused(copyProblem(err));
    } finally {
      client.destroy();
    }
  }

  /** The size in bytes of each backup in the bucket, by file name. */
  private async filesThere(connection: S3ConfigRequest, client: S3Client): Promise<Map<string, number>> {
    const sizes = new Map<string, number>();
    for await (const page of paginateListObjectsV2({ client }, { Bucket: connection.bucket, Prefix: S3_FOLDER })) {
      for (const object of page.Contents ?? []) {
        if (object.Key) sizes.set(object.Key.slice(S3_FOLDER.length), object.Size ?? 0);
      }
    }
    return sizes;
  }

  private async readCertificates(): Promise<z.infer<typeof certificatesSchema> | null> {
    return parseSetting(certificatesSchema, await readSystemSetting(KEYS.certificate, this.db));
  }

  private async readConnection(): Promise<S3ConfigRequest | null> {
    return parseSetting(s3ConfigRequestSchema, await readSystemSetting(KEYS.connection, this.db));
  }

  /** Whether there is a certificate, not ended, whose key opens. */
  private async hasUsableCertificate(): Promise<boolean> {
    try {
      await this.identity();
      return true;
    } catch (err) {
      if (err instanceof BackupError) return false;
      throw err;
    }
  }

  /** What this server signs in to AWS with: its certificate, and the private key unsealed. */
  private async identity(): Promise<ClientIdentity> {
    const stored = await readSystemSettings([KEYS.certificate, KEYS.privateKey], this.db);
    const certificates = parseSetting(certificatesSchema, stored[KEYS.certificate]);
    const sealed = stored[KEYS.privateKey];
    if (!certificates || !sealed) throw s3NoCertificate();
    if (certificateExpiry(certificates.certificate).getTime() <= Date.now()) throw s3CertificateEnded();
    try {
      return { certificate: certificates.certificate, privateKey: await new EncryptionService().decryptString(sealed) };
    } catch (err) {
      if (err instanceof EncryptionKeyUnavailableError) throw err;
      logger.error({ err }, "The S3 certificate's private key could not be opened");
      throw s3KeyUnreadable();
    }
  }

  /**
   * An S3 client signed in as the role, for one piece of work: the SDK renews the credentials
   * before they end. Once `stop` aborts, its requests end and it makes no other (the SDK would send
   * an ended one again), but the one that clears up a half-sent upload.
   */
  private client(connection: S3ConfigRequest, identity: ClientIdentity, stop?: AbortSignal): S3Client {
    const client = new S3Client({
      region: arnRegion(connection.trustAnchorArn),
      // A bucket named by hand may be in another region than the trust anchor.
      followRegionRedirects: true,
      credentials: () => createRoleSession(connection, identity, { endpoint: this.endpoints?.rolesAnywhere, signal: stop }),
      // Otherwise a request of 2 MB or more gets an agent of its own, which destroy() doesn't end.
      expectContinueHeader: false,
      requestHandler: { connectionTimeout: CONNECT_TIMEOUT_MS, socketTimeout: IDLE_TIMEOUT_MS },
      ...(this.endpoints ? { endpoint: this.endpoints.s3, forcePathStyle: true } : {}),
    });
    if (stop) {
      // Innermost of its step, so it runs for each try of a request.
      client.middlewareStack.add(
        (next, context) => (args) => {
          if (context.commandName !== 'AbortMultipartUploadCommand') stop.throwIfAborted();
          return next(args);
        },
        { step: 'finalizeRequest', priority: 'low', name: 'stopCopying' }
      );
      stop.addEventListener('abort', () => client.destroy(), { once: true });
    }
    return client;
  }
}
