import path from 'path';
import { describe, it, expect } from 'vitest';
import { storedFilePath } from '../../services/attachments/AttachmentService.js';

/**
 * Reading or deleting an attachment's file goes through storedFilePath, so a name that
 * would resolve outside the uploads directory is neither served nor unlinked. The database
 * generates the names ([a-zA-Z0-9._-] only); the check stands in case that ever changes.
 */
describe('storedFilePath', () => {
  const root = '/app/uploads';

  it('names a file inside the uploads directory', () => {
    expect(storedFilePath('0190a1b2_statement.pdf', root)).toBe(path.join(root, '0190a1b2_statement.pdf'));
  });

  it('refuses a name that resolves outside it, or to the directory itself', () => {
    for (const name of ['../secrets/data_encryption_key.txt', '../../etc/passwd', '/etc/passwd', '.', '', `..${path.sep}x`, 'a/../../x']) {
      expect(storedFilePath(name, root), name).toBeNull();
    }
  });

  it('refuses a sibling directory that only shares the prefix', () => {
    expect(storedFilePath('../uploads-old/x.pdf', root)).toBeNull();
  });
});
