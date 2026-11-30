import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { legacyImageFile, readLegacyImage } from '../legacyImageFile.js';

/**
 * The image backfill (scripts/migrate-images-to-db.ts), which the entrypoint now runs at every
 * start, reads only the files the old /uploads route served: a regular image file in one of
 * the four image folders, inside the uploads directory, stored as an upload is.
 */
describe('legacyImageFile', () => {
  const root = '/app/uploads';

  it('names the file an old image path points at', () => {
    expect(legacyImageFile('/uploads/account-images/acct-1.png', root)).toBe(path.join(root, 'account-images/acct-1.png'));
    expect(legacyImageFile('/uploads/user-profiles/u_7.JPEG', root)).toBe(path.join(root, 'user-profiles/u_7.JPEG'));
    expect(legacyImageFile('/uploads/merchant-images/m.webp', root)).toBe(path.join(root, 'merchant-images/m.webp'));
    expect(legacyImageFile('/uploads/goal-images/g.gif', root)).toBe(path.join(root, 'goal-images/g.gif'));
  });

  it('reads nothing outside the four image folders, spelled exactly, or that is not an image file', () => {
    for (const value of [
      '/uploads/../secrets/key.png',
      '/uploads/account-images/../../etc/passwd.png',
      '/uploads/account-images/..%2f..%2fbill.png',
      '/uploads/account-images/sub/dir.png',
      '/uploads/account-images/.png/../x.png',
      '/uploads/../uploads/account-images/a.png',
      '/uploads/Account-Images/case.png',
      '/uploads/USER-PROFILES/case.png',
      '/uploads/account-images/.hidden.png',
      '/uploads/bill.pdf',
      '/uploads/account-images/statement.pdf',
      '/uploads/attachments/a.png',
      '/uploads/account-images/',
      '/uploads/account-images/a.png\n',
      '/api/images/0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
      'account-images/a.png',
      '//uploads/account-images/a.png',
      '',
    ]) {
      expect(legacyImageFile(value, root), JSON.stringify(value)).toBeNull();
    }
  });
});

describe('readLegacyImage', () => {
  // A 1×1 PNG.
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64'
  );
  let base: string;
  let root: string;

  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-images-'));
    root = path.join(base, 'uploads');
    fs.mkdirSync(path.join(root, 'account-images'), { recursive: true });
    fs.mkdirSync(path.join(base, 'outside'));
    fs.writeFileSync(path.join(root, 'account-images', 'logo.png'), PNG);
    fs.writeFileSync(path.join(root, 'account-images', 'text.png'), 'not an image');
    fs.writeFileSync(path.join(base, 'outside', 'secret.png'), PNG);
    fs.symlinkSync(path.join(base, 'outside', 'secret.png'), path.join(root, 'account-images', 'link.png'));
    fs.symlinkSync(path.join(base, 'outside'), path.join(root, 'goal-images'));
    fs.mkdirSync(path.join(root, 'merchant-images', 'folder.png'), { recursive: true });
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('reads an image file, its type from its bytes', () => {
    const image = readLegacyImage('/uploads/account-images/logo.png', root);
    expect(image).toMatchObject({ kind: 'image', mimeType: 'image/png' });
  });

  it('says a file is missing, and refuses a link, a folder, a linked folder and bytes that are no image', () => {
    expect(readLegacyImage('/uploads/account-images/gone.png', root)).toEqual({ kind: 'missing' });
    expect(readLegacyImage('/uploads/account-images/link.png', root)).toMatchObject({ kind: 'refused', reason: 'a symbolic link' });
    expect(readLegacyImage('/uploads/merchant-images/folder.png', root)).toMatchObject({ kind: 'refused', reason: 'not a regular file' });
    expect(readLegacyImage('/uploads/goal-images/secret.png', root)).toMatchObject({ kind: 'refused', reason: 'outside the uploads directory' });
    expect(readLegacyImage('/uploads/account-images/text.png', root)).toMatchObject({ kind: 'refused', reason: 'not an image' });
    expect(readLegacyImage('/uploads/account-images/../../outside/secret.png', root)).toEqual({ kind: 'not_legacy' });
  });

  it('answers a file it cannot read instead of throwing', () => {
    // Unreadable to this process: a missing uploads directory reads as missing, so make the
    // folder a file instead, where lstat fails with ENOTDIR.
    const odd = path.join(base, 'odd-uploads');
    fs.mkdirSync(odd);
    fs.writeFileSync(path.join(odd, 'account-images'), 'a file, not a folder');
    expect(readLegacyImage('/uploads/account-images/logo.png', odd)).toMatchObject({ kind: 'unreadable' });
  });
});
