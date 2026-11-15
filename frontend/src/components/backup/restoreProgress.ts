import { getRestoreStatus, getVerifyStatus } from '../../services/api';
import type { RestoreStatus, VerifyStatus } from '../../services/api/backup';
import { SessionExpiredError } from '../../services/api/base';
import { MEDIUM_DATE, formatInstantDate } from '../../utils/dateUtils';

/**
 * Following a restore or a verify the server runs in the background, for the Backups page:
 * what each phase is called, the two waits, and how they end. Moved here from the page as it
 * was; the page starts the job, then waits with these.
 */

/** What a running restore is doing, in words. */
export const RESTORE_PHASES: Record<NonNullable<RestoreStatus['phase']>, string> = {
  decrypting: 'Decrypting the backup',
  checking: 'Checking the backup',
  restoring: 'Restoring into a scratch database',
  migrating: 'Bringing it up to this version',
  verifying: 'Checking the restored data',
  swapping: 'Putting the restored data in place',
  'restoring-uploads': 'Restoring the uploaded files',
};

/** The restore ran out of time on the page's side; it may still be running on the server. */
const RESTORE_WAIT_MS = 6 * 60 * 60 * 1000;

/** The restore replaced the sign-ins along with everything else. */
export class SignInReplacedError extends Error {}

/** How the restore ended, as the server's status says: its message is the reason to show. */
export class RestoreOutcomeError extends Error {}

/** A backup's file name, by its extension: `.tar.age` (or `.age`), or an older `.enc`. What it is comes from its bytes. */
export const isBackupFileName = (name: string) => name.endsWith('.age') || name.endsWith('.enc');

/** What the file chooser offers for a backup. */
export const BACKUP_FILE_TYPES = '.tar.age,.age,.enc';

/** The backup a status names, in words: its signed id and date, when it has them. */
export const backupNamed = (status: { backupId?: string | null | undefined; backupCreatedAt?: string | null | undefined }) =>
  status.backupId ? `${status.backupId}${status.backupCreatedAt ? `, made ${formatInstantDate(status.backupCreatedAt, undefined, MEDIUM_DATE)}` : ''}` : null;

/** Wait for the verify the server started: it runs in the background, while the app keeps serving. */
export async function waitForVerify(onProgress: (status: VerifyStatus) => void): Promise<VerifyStatus> {
  const deadline = Date.now() + RESTORE_WAIT_MS;
  let unreachable = 0;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    let status: VerifyStatus;
    try {
      status = await getVerifyStatus();
      unreachable = 0;
    } catch (error) {
      if (++unreachable >= 30) throw new RestoreOutcomeError('Lost contact with the server during the verify', { cause: error });
      continue;
    }
    onProgress(status);
    if (status.status === 'completed') return status;
    if (status.status === 'failed') throw new RestoreOutcomeError(status.error || 'The backup did not verify');
    if (status.status === 'idle') throw new RestoreOutcomeError('The server restarted before the verify finished');
  }
  throw new RestoreOutcomeError('Gave up waiting for the verify; it may still be running on the server');
}

/**
 * Wait for the restore the server started to finish: it runs in the background (it can
 * take longer than a proxy waits for an answer). Resolves when it completed; throws with
 * the server's reason when it failed, or SignInReplacedError once the data has been replaced:
 * a restore ends every sign-in, this one too.
 */
export async function waitForRestore(onProgress: (status: RestoreStatus) => void): Promise<RestoreStatus> {
  const deadline = Date.now() + RESTORE_WAIT_MS;
  let unreachable = 0;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    let status: RestoreStatus;
    try {
      status = await getRestoreStatus();
      unreachable = 0;
    } catch (error) {
      if (error instanceof SessionExpiredError) throw new SignInReplacedError('Signed out by the restore', { cause: error });
      // The server can be busy swapping the data in; give it a minute.
      if (++unreachable >= 30) throw new RestoreOutcomeError('Lost contact with the server during the restore', { cause: error });
      continue;
    }
    onProgress(status);
    if (status.status === 'completed') return status;
    if (status.status === 'failed') throw new RestoreOutcomeError(status.error || 'The restore failed');
    if (status.status === 'idle') throw new RestoreOutcomeError('The server restarted before the restore finished');
  }
  throw new RestoreOutcomeError('Gave up waiting for the restore; it may still be running on the server');
}
