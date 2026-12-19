import { afterEach, describe, expect, it, vi } from 'vitest';
import path from 'path';
import type { Pool } from 'pg';
import { getDirname } from '../esm-compat.js';

/**
 * The uploads directory has one definition: attachments and backups both follow UPLOADS_DIR, or
 * its default (routes/__tests__/uploadsDirSetting.test.ts has the files themselves).
 */
describe('the uploads directory', () => {
  const DEFAULT = path.resolve(getDirname(import.meta.url), '../../../uploads');

  afterEach(() => vi.unstubAllEnvs());

  // The trailing slash also tells the shared directory from the setting as it was written.
  it.each([
    ['set', '/data/uploads/', '/data/uploads'],
    ['relative: from the working directory', 'files', path.resolve('files')],
    ['not set: beside the app', undefined, DEFAULT],
    ['blank: as not set', ' ', DEFAULT],
  ])('is the same for attachments and backups: UPLOADS_DIR %s', async (_case, value, expected) => {
    vi.stubEnv('UPLOADS_DIR', value);
    // Read once, as the module loads: each case loads it again, as a new process would.
    vi.resetModules();
    const { storedFilePath } = await import('../../services/attachments/AttachmentService.js');
    const { BackupService } = await import('../../services/BackupService.js');
    expect(storedFilePath('a.pdf')).toBe(path.join(expected, 'a.pdf'));
    expect((new BackupService({} as Pool) as unknown as { uploadsDir: string }).uploadsDir).toBe(expected);
  }, 30_000);
});
