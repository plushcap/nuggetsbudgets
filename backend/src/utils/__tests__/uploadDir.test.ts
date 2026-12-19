import { afterEach, describe, expect, it, vi } from 'vitest';
import path from 'path';
import type { Pool } from 'pg';
import { getDirname } from '../esm-compat.js';

/**
 * The uploads directory has one definition: what writes, serves, deletes, backs up and restores
 * upload files all follow UPLOADS_DIR, or its default. (Attachments ignored the setting, so with
 * one set they were written to a directory no backup included.)
 */
describe('the uploads directory', () => {
  const DEFAULT = path.resolve(getDirname(import.meta.url), '../../../uploads');

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /** Where each of its users has it, in a process started with UPLOADS_DIR set to `value`. */
  async function usersWith(value: string | undefined) {
    vi.stubEnv('UPLOADS_DIR', value);
    vi.resetModules();
    const { UPLOAD_DIR } = await import('../uploadDir.js');
    const { UPLOAD_DIR: attachmentsDir, storedFilePath } = await import('../../services/attachments/AttachmentService.js');
    const { BackupService } = await import('../../services/BackupService.js');
    const backups = (options?: { uploadsDir: string }) => (new BackupService({} as Pool, options) as unknown as { uploadsDir: string }).uploadsDir;
    return { UPLOAD_DIR, attachmentsDir, storedFile: storedFilePath('a.pdf'), backupsDir: backups(), givenDir: backups({ uploadsDir: '/elsewhere' }) };
  }

  it.each([
    ['set', '/data/uploads', '/data/uploads'],
    ['set with a trailing slash', '/data/uploads/', '/data/uploads'],
    ['relative: from the working directory', 'files', path.resolve('files')],
    ['not set: next to the app', undefined, DEFAULT],
    ['empty: as not set', ' ', DEFAULT],
  ])('is the same for attachments and backups: UPLOADS_DIR %s', async (_case, value, expected) => {
    expect(await usersWith(value)).toEqual({
      UPLOAD_DIR: expected,
      attachmentsDir: expected,
      storedFile: path.join(expected, 'a.pdf'),
      backupsDir: expected,
      givenDir: '/elsewhere',
    });
  }, 30_000);
});
