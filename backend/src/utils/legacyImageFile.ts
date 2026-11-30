import fs from 'fs';
import path from 'path';
import { UploadRejectedError } from './imageUpload.js';
import { sanitizeImage, type SniffedType } from './uploadSafety.js';

/**
 * The image folders the old `/uploads` route served, spelled exactly (a folder name is
 * case-sensitive on the server's disk), and the only ones the image backfill
 * (scripts/migrate-images-to-db.ts) reads from.
 */
const LEGACY_IMAGE_FOLDERS = new Set(['user-profiles', 'account-images', 'merchant-images', 'goal-images']);
/** A file name with an image extension (any case) and no path separator, so nothing can climb out. */
const LEGACY_IMAGE_NAME = /^[A-Za-z0-9._-]+\.(?:png|jpe?g|gif|webp)$/i;

/**
 * The file an image column's old `/uploads/…` value names, inside `uploadsRoot`, or null for
 * any other value (another folder, a name with a separator or `..`, another extension).
 */
export function legacyImageFile(columnValue: string, uploadsRoot: string): string | null {
  if (!columnValue.startsWith('/uploads/')) return null;
  const parts = columnValue.slice('/uploads/'.length).split('/');
  if (parts.length !== 2) return null;
  const [folder = '', name = ''] = parts;
  if (!LEGACY_IMAGE_FOLDERS.has(folder) || !LEGACY_IMAGE_NAME.test(name) || name.startsWith('.')) return null;
  const root = path.resolve(uploadsRoot);
  const filePath = path.resolve(root, folder, name);
  return filePath.startsWith(root + path.sep) ? filePath : null;
}

/** What reading an old image gave: the cleaned image, or why there is none. */
export type LegacyImage =
  | { kind: 'image'; mimeType: SniffedType; data: Buffer }
  /** The value names no file the old route served (legacyImageFile refused it). */
  | { kind: 'not_legacy' }
  /** No such file. */
  | { kind: 'missing' }
  /** A link, not a regular file, outside the uploads directory once links are followed, or not an image. */
  | { kind: 'refused'; reason: string }
  /** It couldn't be read (permissions, say). */
  | { kind: 'unreadable'; error: unknown };

/**
 * Read the old image a column names, the way an upload is stored: a regular file (no link)
 * inside `uploadsRoot`, its type taken from its bytes and its metadata stripped
 * (sanitizeImage). Never throws: one file that can't be read leaves the others to move.
 */
export function readLegacyImage(columnValue: string, uploadsRoot: string): LegacyImage {
  const filePath = legacyImageFile(columnValue, uploadsRoot);
  if (!filePath) return { kind: 'not_legacy' };
  try {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' };
      throw err;
    }
    if (stat.isSymbolicLink()) return { kind: 'refused', reason: 'a symbolic link' };
    if (!stat.isFile()) return { kind: 'refused', reason: 'not a regular file' };
    // A folder on the way may be a link: the real path must still be inside the real root.
    const realRoot = fs.realpathSync(uploadsRoot);
    if (!fs.realpathSync(filePath).startsWith(realRoot + path.sep)) return { kind: 'refused', reason: 'outside the uploads directory' };
    const data = fs.readFileSync(filePath);
    try {
      return { kind: 'image', ...sanitizeImage(data) };
    } catch (err) {
      if (err instanceof UploadRejectedError) return { kind: 'refused', reason: 'not an image' };
      throw err;
    }
  } catch (error) {
    return { kind: 'unreadable', error };
  }
}
