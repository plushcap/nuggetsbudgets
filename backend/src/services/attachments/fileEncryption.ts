import path from 'path';
import { randomUUID } from 'crypto';
import { constants as fsConstants, promises as fsp } from 'fs';
import { AAD, DOMAIN, deriveKey, envelopeKeyId, keyIdOf, open, seal } from '../../utils/crypto-envelope.js';
import { readDataEncryptionSecret } from '../../utils/data-encryption-secret.js';
import { errorCode } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';
import { EncryptionKeyUnavailableError } from '../EncryptionService.js';
import { isAttachmentFileName, isTemporaryUploadName } from './uploadChecks.js';

const logger = createLogger({ service: 'UploadEncryption' });

/**
 * Uploaded files are stored encrypted (AES-256-GCM, the crypto-envelope v3 format) under a key
 * HKDF-derived from the `data_encryption_key` secret for this purpose alone (DOMAIN.upload), with
 * the file's name in the authenticated data, so a stored file can't be swapped for another's.
 *
 * A stored file is one of two kinds, told apart by its first bytes:
 *   - sealed: {@link MAGIC}, then the envelope (its key id, nonce, tag, ciphertext);
 *   - plain: the file as uploaded, from before files were encrypted, or stored while the server
 *     had no data key. Its first bytes are a PDF's, an image's or an Office file's (uploads are
 *     checked for those, uploadChecks.ts), never MAGIC.
 * Every reader goes through {@link readStoredFile}, which answers the file's own bytes either way.
 * The maintenance run seals the plain ones ({@link sealStoredFilesIn}). Backups hold the files'
 * own bytes, inside the encrypted backup (BackupService), and a restore's files are sealed by the
 * next maintenance run.
 */

/** A sealed file's first bytes. 0x89 first, as PNG does, so no text file starts with it. */
const MAGIC = Buffer.from([0x89, 0x4e, 0x47, 0x46, 0x49, 0x4c, 0x45, 0x01]); // \x89 N G F I L E \x01

/** The key files are sealed under, and its id (keyIdOf), which each sealed file carries. */
export interface UploadKey {
  readonly key: Buffer;
  readonly keyId: number;
}

/** The upload key of a data-encryption secret. */
export function uploadKeyFrom(secret: string): UploadKey {
  return { key: deriveKey(secret, DOMAIN.upload), keyId: keyIdOf(secret) };
}

let serverKey: Promise<UploadKey | null> | undefined;

/**
 * This server's upload key, or null when it has no data_encryption_key secret (files are then
 * stored as they are, and sealed once it has one: a new secret takes a restart). Read once.
 */
export function serverUploadKey(): Promise<UploadKey | null> {
  serverKey ??= readDataEncryptionSecret().then(uploadKeyFrom, (err: unknown) => {
    logger.warn({ err }, 'No data_encryption_key secret: uploaded files are stored unencrypted until one is configured');
    return null;
  });
  return serverKey;
}

/** Whether `bytes` (a stored file, or its first bytes) are a sealed file. */
export const isSealed = (bytes: Buffer): boolean => bytes.length >= MAGIC.length && bytes.subarray(0, MAGIC.length).equals(MAGIC);

/** The authenticated data of the file stored as `name`. */
const aadFor = (name: string): Buffer => Buffer.concat([AAD.upload, Buffer.from(`:${name}`, 'utf8')]);

/** `plaintext` sealed as the file stored under the name `name` (a base name). */
export function sealFile(key: UploadKey, name: string, plaintext: Buffer): Buffer {
  return Buffer.concat([MAGIC, seal(key.key, plaintext, aadFor(name), key.keyId)]);
}

/**
 * How a log line or an error names a stored file: its attachment's uuid (the start of its name),
 * never the rest, which is the uploader's file name.
 */
export const storedFileRef = (name: string): string => name.slice(0, 36);

/** A sealed file that doesn't open with the key given: another key sealed it, or it was changed. */
export class SealedFileUnreadableError extends Error {
  constructor(name: string, sealedWith: number | null, keyId: number, options?: ErrorOptions) {
    super(
      sealedWith !== null && sealedWith !== keyId
        ? `The stored file ${storedFileRef(name)} was encrypted with another data_encryption_key (key id ${sealedWith}; this server's is ${keyId}). Run rewrap-secrets with the old key.`
        : `The stored file ${storedFileRef(name)} could not be decrypted: it was changed or damaged.`,
      options
    );
    this.name = 'SealedFileUnreadableError';
  }
}

/** The file's own bytes from `sealed`, the file stored as `name`. Throws SealedFileUnreadableError. */
export function openFile(key: UploadKey, name: string, sealed: Buffer): Buffer {
  const envelope = sealed.subarray(MAGIC.length);
  try {
    return open(key.key, envelope, aadFor(name));
  } catch (err) {
    throw new SealedFileUnreadableError(name, envelopeKeyId(envelope), key.keyId, { cause: err });
  }
}

/**
 * The own bytes of the stored file at `file`: opened when sealed, as they are when plain. A sealed
 * file on a server with no key is EncryptionKeyUnavailableError (503); one the key doesn't open,
 * SealedFileUnreadableError. Files are at most a few MB (ATTACHMENT_UPLOAD_LIMITS), read whole.
 */
export async function readStoredFile(file: string, key?: UploadKey | null): Promise<Buffer> {
  const bytes = await fsp.readFile(file);
  if (!isSealed(bytes)) return bytes;
  const usable = key === undefined ? await serverUploadKey() : key;
  if (!usable) throw new EncryptionKeyUnavailableError();
  return openFile(usable, path.basename(file), bytes);
}

/**
 * Store `plaintext` as the new file `file` (which must not exist), sealed when there is a key and
 * as it is when not. Written under a temporary name, then renamed, so no reader sees half a file.
 */
export async function writeStoredFile(file: string, plaintext: Buffer, key?: UploadKey | null): Promise<void> {
  const usable = key === undefined ? await serverUploadKey() : key;
  const bytes = usable ? sealFile(usable, path.basename(file), plaintext) : plaintext;
  const temporary = path.join(path.dirname(file), `temp_${randomUUID()}_sealing`);
  await fsp.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
  try {
    await fsp.link(temporary, file); // fails if `file` exists, as 'wx' would
  } catch (err) {
    // A volume without hard links (SMB, some FUSE mounts): copied instead, still never over a file.
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(errorCode(err) ?? '')) throw err;
    await fsp.copyFile(temporary, file, fsConstants.COPYFILE_EXCL);
  } finally {
    await fsp.unlink(temporary).catch(() => undefined);
  }
}

/** The whole of the stored file at `file`, or null when it is gone. */
async function readOrGone(file: string): Promise<Buffer | null> {
  try {
    return await fsp.readFile(file);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return null;
    throw err;
  }
}

/** Replace `file` with `bytes`: written under a temporary name in its directory, then renamed over it, so a reader sees either whole file. */
async function replaceFile(file: string, bytes: Buffer): Promise<void> {
  const temporary = path.join(path.dirname(file), `temp_${randomUUID()}_sealing`);
  await fsp.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
  try {
    await fsp.rename(temporary, file);
  } catch (err) {
    await fsp.unlink(temporary).catch(() => undefined);
    throw err;
  }
}

/** The names of the attachments' stored files in `uploadDir` (not an upload still under its temporary name); none when it isn't there. */
async function storedFileNames(uploadDir: string): Promise<string[]> {
  try {
    return (await fsp.readdir(uploadDir)).filter((name) => isAttachmentFileName(name) && !isTemporaryUploadName(name));
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return [];
    throw err;
  }
}

/** What {@link sealStoredFile} found. */
export type SealOutcome = 'sealed' | 'already' | 'gone';

/**
 * Seal the stored file at `file` in place, if it is plain ({@link replaceFile}); a sealed one is
 * told by its first bytes, without reading it all. A file deleted meanwhile may come back as a file
 * no row names, which the retention job removes (attachment_files).
 */
export async function sealStoredFile(file: string, key: UploadKey): Promise<SealOutcome> {
  const first = await head(file);
  if (first === null) return 'gone';
  if (isSealed(first)) return 'already';
  const bytes = await readOrGone(file);
  if (bytes === null) return 'gone';
  if (isSealed(bytes)) return 'already';
  await replaceFile(file, sealFile(key, path.basename(file), bytes));
  return 'sealed';
}

/**
 * Re-seal the stored file at `file` from key `from` to key `to` (rewrap-secrets): 'already' when `to`
 * opens it or it is plain, 'gone' when it isn't there; `write` false only says what it would do.
 * Throws SealedFileUnreadableError when neither key opens it.
 */
async function resealStoredFile(file: string, from: UploadKey, to: UploadKey, write: boolean): Promise<SealOutcome | 'resealed'> {
  const bytes = await readOrGone(file);
  if (bytes === null) return 'gone';
  if (!isSealed(bytes)) return 'already';
  const name = path.basename(file);
  try {
    openFile(to, name, bytes);
    return 'already';
  } catch {
    // not under the new key: the old one, below
  }
  const plaintext = openFile(from, name, bytes);
  if (write) await replaceFile(file, sealFile(to, name, plaintext));
  return 'resealed';
}

/** What rewrapping the stored files found: counts, and the files neither key opens (by reference). */
export interface StoredFileRewrap {
  resealed: number;
  current: number;
  unreadable: string[];
}

/**
 * Re-seal every stored file in `uploadDir` from the old data key to the new one (rewrap-secrets,
 * after the database's values). Plain files are left to the maintenance run. `write` false only
 * counts.
 */
export async function rewrapStoredFiles(uploadDir: string, oldSecret: string, newSecret: string, write: boolean): Promise<StoredFileRewrap> {
  const from = uploadKeyFrom(oldSecret);
  const to = uploadKeyFrom(newSecret);
  // A rotation that can't see the uploads would leave every file sealed with the old key.
  if (!(await fsp.stat(uploadDir).catch(() => null))?.isDirectory()) throw new Error(`The uploads directory ${uploadDir} is not here`);
  const result: StoredFileRewrap = { resealed: 0, current: 0, unreadable: [] };
  for (const name of await storedFileNames(uploadDir)) {
    try {
      const outcome = await resealStoredFile(path.join(uploadDir, name), from, to, write);
      if (outcome === 'resealed') result.resealed++;
      else if (outcome === 'already') result.current++;
    } catch (err) {
      if (!(err instanceof SealedFileUnreadableError)) throw err;
      result.unreadable.push(storedFileRef(name));
    }
  }
  return result;
}

/** A stored file's first bytes (as many as MAGIC), or null when it is gone. */
async function head(file: string): Promise<Buffer | null> {
  let handle;
  try {
    handle = await fsp.open(file, 'r');
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return null;
    throw err;
  }
  try {
    const buffer = Buffer.alloc(MAGIC.length);
    const { bytesRead } = await handle.read(buffer, 0, MAGIC.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * The backup's reader of the uploads (bundleChunks' readUpload): a sealed file's own bytes, so the
 * backup holds the files as uploaded (inside its own encryption) and restores on any server, under
 * any key; null for a plain file, backed up as it is. A file gone since it was listed is `gone(path)`
 * (the backup's UploadChangedError: it starts again). A sealed file this key doesn't open, or with no
 * key, is backed up as it is stored, with an error in the log: one damaged file doesn't stop every
 * backup.
 */
export function backupUploadReader(key: UploadKey | null, gone: (memberPath: string) => Error) {
  return async (member: { path: string; source: string }): Promise<Buffer | null> => {
    const first = await head(member.source);
    if (first === null) throw gone(member.path);
    if (!isSealed(first)) return null;
    const bytes = await readOrGone(member.source);
    if (bytes === null) throw gone(member.path);
    if (!key) {
      logger.error({ file: storedFileRef(path.basename(member.source)) }, 'An encrypted upload was backed up encrypted: this server has no data_encryption_key to decrypt it');
      return bytes;
    }
    try {
      return openFile(key, path.basename(member.source), bytes);
    } catch (err) {
      logger.error({ err, file: storedFileRef(path.basename(member.source)) }, 'An encrypted upload could not be decrypted, so it was backed up as stored');
      return bytes;
    }
  };
}

/** What a sealing run did. */
export interface SealRunCounts {
  sealed: number;
  /** Sealed already. */
  already: number;
}

/**
 * Seal every plain stored file directly in `uploadDir` (the attachments' files, isAttachmentFileName,
 * but not an upload still under its temporary name): the files stored before files were encrypted,
 * or while the server had no key, and those a restore put back as uploaded. Run by the daily
 * maintenance (MaintenanceScheduler). Does nothing without a key. Stops, to go on next run, while a
 * backup is being made (a file replaced under it makes it start again) or when `shouldStop` says so.
 */
export async function sealPlainStoredFiles(
  uploadDir: string,
  options: { key?: UploadKey | null; backupRunning?: () => boolean; shouldStop?: () => boolean } = {}
): Promise<SealRunCounts> {
  const counts: SealRunCounts = { sealed: 0, already: 0 };
  const key = options.key === undefined ? await serverUploadKey() : options.key;
  if (!key) return counts;
  for (const name of await storedFileNames(uploadDir)) {
    if (options.shouldStop?.() || options.backupRunning?.()) break;
    const file = path.join(uploadDir, name);
    const stats = await fsp.lstat(file).catch(() => null);
    if (!stats?.isFile()) continue; // a link isn't followed
    const outcome = await sealStoredFile(file, key);
    if (outcome === 'sealed') counts.sealed++;
    else if (outcome === 'already') counts.already++;
  }
  if (counts.sealed > 0) logger.info({ sealed: counts.sealed }, 'Encrypted stored files that were not encrypted yet');
  return counts;
}
