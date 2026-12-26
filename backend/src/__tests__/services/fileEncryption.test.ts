import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomBytes, randomUUID } from 'crypto';
import { mkdtemp, readFile, readdir, rm, writeFile, symlink } from 'fs/promises';
import os from 'os';
import path from 'path';
import {
  SealedFileUnreadableError,
  backupUploadReader,
  isSealed,
  openFile,
  readStoredFile,
  rewrapStoredFiles,
  sealFile,
  sealPlainStoredFiles,
  sealStoredFile,
  uploadKeyFrom,
  writeStoredFile,
} from '../../services/attachments/fileEncryption.js';
import { EncryptionKeyUnavailableError } from '../../services/EncryptionService.js';
import { UploadChangedError, bundleChunks, checkSignedTail, extractBundle, hashBundle, SIGNED_TAIL_BYTES, signerFromSeed } from '../../utils/backupFormat.js';

/**
 * Uploaded files stored encrypted (services/attachments/fileEncryption.ts): sealed and opened,
 * the plain ones from before sealed by the maintenance run, rewrapped to a new key, and backed up
 * as uploaded. Keys are made here, at run time. Pure unit: no database.
 */

const OLD_SECRET = randomBytes(32).toString('base64');
const key = uploadKeyFrom(OLD_SECRET);
// Another key, with another id: an id is one byte, so two random keys share one once in 256 runs,
// and the error can't then say that another key sealed the file.
const NEW_SECRET = (() => {
  for (;;) {
    const secret = randomBytes(32).toString('base64');
    if (uploadKeyFrom(secret).keyId !== key.keyId) return secret;
  }
})();
const newKey = uploadKeyFrom(NEW_SECRET);
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(4096)]);

/** A stored file's name: its attachment's uuid, '_', its name made safe. */
const storedName = (name = 'paystub.pdf') => `${randomUUID()}_${name}`;

let dir: string;
const at = (name: string) => path.join(dir, name);

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'file-encryption-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('a sealed file', () => {
  it('opens to its bytes with its key and its name, and says nothing of them', () => {
    const name = storedName();
    const sealed = sealFile(key, name, PDF);
    expect(isSealed(sealed)).toBe(true);
    expect(isSealed(PDF)).toBe(false);
    expect(sealed.includes(PDF.subarray(0, 64))).toBe(false);
    expect(openFile(key, name, sealed)).toEqual(PDF);
  });

  it('does not open as another file, or changed', () => {
    const name = storedName();
    const sealed = sealFile(key, name, PDF);
    expect(() => openFile(key, storedName(), sealed)).toThrow(SealedFileUnreadableError);
    const changed = Buffer.from(sealed);
    changed[changed.length - 1] = (changed[changed.length - 1] ?? 0) ^ 1;
    expect(() => openFile(key, name, changed)).toThrow(/changed or damaged/);
  });

  it('says which key sealed it, never the file’s name, when another key is given', () => {
    const name = storedName('Smith family taxes.pdf');
    const error = (() => {
      try {
        openFile(newKey, name, sealFile(key, name, PDF));
      } catch (err) {
        return err as Error;
      }
      throw new Error('opened');
    })();
    expect(error.message).toContain(`key id ${key.keyId}`);
    expect(error.message).not.toContain('Smith');
  });
});

describe('storing and reading a file', () => {
  it('stores it sealed with a key, and reads back its bytes', async () => {
    const file = at(storedName());
    await writeStoredFile(file, PDF, key);
    expect(isSealed(await readFile(file))).toBe(true);
    expect(await readStoredFile(file, key)).toEqual(PDF);
    // Nothing else is left in the directory.
    expect(await readdir(dir)).toEqual([path.basename(file)]);
  });

  it('stores it as it is without a key, and reads a plain file as it is', async () => {
    const file = at(storedName());
    await writeStoredFile(file, PDF, null);
    expect(await readFile(file)).toEqual(PDF);
    expect(await readStoredFile(file, key)).toEqual(PDF);
  });

  it('refuses to write over a file', async () => {
    const file = at(storedName());
    await writeFile(file, 'there already');
    await expect(writeStoredFile(file, PDF, key)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(file, 'utf8')).toBe('there already');
    expect(await readdir(dir)).toEqual([path.basename(file)]);
  });

  it('answers a sealed file on a server without a key as the key being unavailable (503)', async () => {
    const file = at(storedName());
    await writeStoredFile(file, PDF, key);
    await expect(readStoredFile(file, null)).rejects.toBeInstanceOf(EncryptionKeyUnavailableError);
  });
});

describe('sealing the plain stored files (the maintenance run)', () => {
  it('seals the attachments’ plain files once, and leaves everything else', async () => {
    const plain = storedName();
    const sealed = storedName('receipt.png');
    await writeFile(at(plain), PDF);
    await writeFile(at(sealed), sealFile(key, sealed, Buffer.from('png bytes')));
    const temporary = `temp_${randomUUID()}_upload.pdf`;
    await writeFile(at(temporary), 'an upload in progress');
    await writeFile(at('notes.txt'), 'not an attachment');
    await symlink('/etc/hostname', at(storedName('link.pdf')));

    expect(await sealPlainStoredFiles(dir, { key })).toEqual({ sealed: 1, already: 1 });
    expect(isSealed(await readFile(at(plain)))).toBe(true);
    expect(await readStoredFile(at(plain), key)).toEqual(PDF);
    expect(await readStoredFile(at(sealed), key)).toEqual(Buffer.from('png bytes'));
    expect(await readFile(at(temporary), 'utf8')).toBe('an upload in progress');
    expect(await readFile(at('notes.txt'), 'utf8')).toBe('not an attachment');

    // Again: nothing more to do.
    expect(await sealPlainStoredFiles(dir, { key })).toEqual({ sealed: 0, already: 2 });
  });

  it('does nothing without a key, nor while a backup is being made', async () => {
    const plain = storedName();
    await writeFile(at(plain), PDF);
    expect(await sealPlainStoredFiles(dir, { key: null })).toEqual({ sealed: 0, already: 0 });
    expect(await sealPlainStoredFiles(dir, { key, backupRunning: () => true })).toEqual({ sealed: 0, already: 0 });
    expect(await readFile(at(plain))).toEqual(PDF);
  });

  it('answers a file deleted before it is read as gone', async () => {
    expect(await sealStoredFile(at(storedName()), key)).toBe('gone');
  });

  it('is fine with no uploads directory', async () => {
    expect(await sealPlainStoredFiles(at('missing'), { key })).toEqual({ sealed: 0, already: 0 });
  });
});

describe('rewrapping the stored files to a new data key', () => {
  it('reseals the old key’s files, leaves the rest, and lists those neither key opens', async () => {
    const old = storedName();
    const current = storedName('current.pdf');
    const plain = storedName('plain.pdf');
    const foreign = storedName('foreign.pdf');
    await writeFile(at(old), sealFile(key, old, PDF));
    await writeFile(at(current), sealFile(newKey, current, PDF));
    await writeFile(at(plain), PDF);
    await writeFile(at(foreign), sealFile(uploadKeyFrom(randomBytes(32).toString('base64')), foreign, PDF));

    // A dry run counts and changes nothing.
    const before = await readFile(at(old));
    expect(await rewrapStoredFiles(dir, OLD_SECRET, NEW_SECRET, false)).toEqual({ resealed: 1, current: 2, unreadable: [foreign.slice(0, 36)] });
    expect(await readFile(at(old))).toEqual(before);

    expect(await rewrapStoredFiles(dir, OLD_SECRET, NEW_SECRET, true)).toEqual({ resealed: 1, current: 2, unreadable: [foreign.slice(0, 36)] });
    expect(await readStoredFile(at(old), newKey)).toEqual(PDF);
    expect(await readStoredFile(at(current), newKey)).toEqual(PDF);
    expect(await readFile(at(plain))).toEqual(PDF);
    // Run again, everything is current.
    expect(await rewrapStoredFiles(dir, OLD_SECRET, NEW_SECRET, true)).toEqual({ resealed: 0, current: 3, unreadable: [foreign.slice(0, 36)] });
  });

  it('refuses a rotation that cannot see the uploads directory, rather than report nothing to do', async () => {
    await expect(rewrapStoredFiles(path.join(dir, 'not-mounted'), OLD_SECRET, NEW_SECRET, true)).rejects.toThrow(/not here/);
  });
});

describe('backing up the stored files', () => {
  const gone = (member: string) => new UploadChangedError(member);

  it('reads a sealed file as uploaded, and a plain one as it is', async () => {
    const sealed = storedName();
    const plain = storedName('plain.pdf');
    await writeFile(at(sealed), sealFile(key, sealed, PDF));
    await writeFile(at(plain), PDF);
    const read = backupUploadReader(key, gone);
    expect(await read({ path: `uploads/${sealed}`, source: at(sealed) })).toEqual(PDF);
    expect(await read({ path: `uploads/${plain}`, source: at(plain) })).toBeNull();
  });

  it('backs up as stored a file it can’t open, and says a file gone since it was listed changed', async () => {
    const sealed = storedName();
    const stored = sealFile(key, sealed, PDF);
    await writeFile(at(sealed), stored);
    expect(await backupUploadReader(newKey, gone)({ path: `uploads/${sealed}`, source: at(sealed) })).toEqual(stored);
    expect(await backupUploadReader(null, gone)({ path: `uploads/${sealed}`, source: at(sealed) })).toEqual(stored);
    await expect(backupUploadReader(key, gone)({ path: 'uploads/x', source: at(storedName()) })).rejects.toBeInstanceOf(UploadChangedError);
  });

  it('puts the files’ own bytes, sized to them, in the bundle', async () => {
    const uploads = at('uploads');
    await writeFile(at('db.dump'), Buffer.concat([Buffer.from('PGDMP'), randomBytes(1000)]));
    await rm(uploads, { recursive: true, force: true });
    await import('fs/promises').then((fs) => fs.mkdir(uploads));
    const sealed = storedName();
    const plain = storedName('plain.pdf');
    await writeFile(path.join(uploads, sealed), sealFile(key, sealed, PDF));
    await writeFile(path.join(uploads, plain), Buffer.from('%PDF plain'));
    const signer = signerFromSeed(randomBytes(32));
    const parts: Buffer[] = [];
    for await (const chunk of bundleChunks({
      dumpFile: at('db.dump'),
      uploadsDir: uploads,
      manifest: {
        backupId: 'nuggets_backup_20261221_120000_000',
        createdAt: '2026-12-21T12:00:00.000Z',
        appVersion: '3.1.0',
        schemaVersion: '20261113000000',
        recipients: [],
        rowCounts: {},
      },
      signer,
      readUpload: backupUploadReader(key, gone),
    })) parts.push(chunk);
    await writeFile(at('bundle.tar'), Buffer.concat(parts));
    const hashed = await hashBundle(at('bundle.tar'));
    expect(checkSignedTail(hashed, [signer.publicKey]).signature).toBe('valid');
    const manifest = await extractBundle(at('bundle.tar'), hashed.size - SIGNED_TAIL_BYTES, at('out'));
    expect(manifest.members).toContainEqual({ path: `uploads/${sealed}`, size: PDF.length });
    expect(await readFile(at(`out/uploads/${sealed}`))).toEqual(PDF);
    expect(await readFile(at(`out/uploads/${plain}`), 'utf8')).toBe('%PDF plain');
  });
});
