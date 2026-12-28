import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { logger } from '../utils/logger';
import { errorMessage, errorDetailsText, apiErrorMessage } from '../utils/errors';
import { useConfirmation } from '../hooks/useConfirmation';
import { isReauthCancelledError, useReauth } from '../hooks/useReauth';
import ConfirmationDialog from '../components/ConfirmationDialog';
import ReauthDialog from '../components/ReauthDialog';
import SettingsPageHeader from '../components/SettingsPageHeader';
import OneDriveSync from '../components/OneDriveSync';
import DeploymentTimeZoneCard from '../components/DeploymentTimeZoneCard';
import {
  uploadBackupToOneDrive, getOneDriveStatus, checkBackupOneDriveStatus,
  getBackups,
  createBackup as apiCreateBackup,
  getBackupCreateStatus,
  restoreBackup as apiRestoreBackup,
  restoreBackupFromServer,
  verifyBackup as apiVerifyBackup,
  verifyBackupFromServer,
  getBackupHeader,
  downloadBackup as apiDownloadBackup,
  deleteBackup as apiDeleteBackup,
} from '../services/api';
import type { BackupKeyAnswer } from '../services/api/backup';
import { backupRunsQueryKey, oneDriveStatusQueryKey, s3StatusQueryKey, useBackupKeysQuery, useBackupRunsQuery, useS3FilesQuery } from '../hooks/queries';
import BackupTabs, { BackupTabPanel, useBackupTab } from '../components/BackupTabs';
import BackupFilesCard, { BACKUPS_PAGE_SIZE, type ListedBackup } from '../components/backup/BackupFilesCard';
import BackupHealthBand from '../components/backup/BackupHealthBand';
import BackupKeysCard from '../components/backup/BackupKeysCard';
import BackupKeyWarning from '../components/backup/BackupKeyWarning';
import BackupRestoreSection from '../components/backup/BackupRestoreSection';
import BackupRunsCard from '../components/backup/BackupRunsCard';
import S3Backups from '../components/backup/S3Backups';
import BackupScheduleSection from '../components/backup/BackupScheduleSection';
import LastRestoreCallout from '../components/backup/LastRestoreCallout';
import MakeBackupSection from '../components/backup/MakeBackupSection';
import BackupKeyPrompt, { useBackupKeyPrompt } from '../components/backup/BackupKeyPrompt';
import {
  RESTORE_PHASES,
  RestoreOutcomeError,
  SignInReplacedError,
  backupNamed,
  isBackupFileName,
  waitForRestore,
  waitForVerify,
} from '../components/backup/restoreProgress';
import { backupFormatOf, headerOfFile } from '../utils/ageKeys';
import { saveBlob } from '../utils/saveBlob';
import Notice from '../components/Notice';
import PageContainer, { PageStack } from '../components/PageContainer';

/** A backup as the list shows it: whether OneDrive has it is unknown (undefined) until OneDrive answers for it. */
type Backup = ListedBackup;

const PAGE_SIZE = BACKUPS_PAGE_SIZE;

/**
 * How long a OneDrive status the page already has is taken as current when the list asks for
 * it: the summary band reads the same answer, so the two share one request.
 */
const ONEDRIVE_STATUS_FRESH_MS = 30_000;

/**
 * The Backups page: a summary band, then one tab per job (the backups and the record of runs,
 * the schedule, the backup keys, the cloud copy, and restore, which is last and in the danger
 * outline). The page keeps what a tab must not lose when another is opened: the list, a backup
 * being made, and a verify or restore in progress with the prompts they open (the backup's key,
 * the confirmation, the password or passkey).
 */
const BackupPage: React.FC = () => {
  const { confirmAsync, dialogProps } = useConfirmation();
  const { withReauth, ensureReauthenticated, dialogProps: reauthDialogProps } = useReauth();
  const queryClient = useQueryClient();
  // The record of backups: each listed file's last verify.
  const runsQuery = useBackupRunsQuery();
  const runByFile = useMemo(() => new Map((runsQuery.data?.runs ?? []).map((run) => [run.fileName, run])), [runsQuery.data]);
  const refreshRuns = useCallback(() => void queryClient.invalidateQueries({ queryKey: backupRunsQueryKey }), [queryClient]);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentPage, setCurrentPage] = useState(0);
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restorePhase, setRestorePhase] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyPhase, setVerifyPhase] = useState<string | null>(null);
  const { askForKey, promptProps } = useBackupKeyPrompt();
  const [tab, setTab] = useBackupTab();

  // The backup keys: how backups are encrypted now (the page warns above its tabs when there is none).
  const keysQuery = useBackupKeysQuery();

  // OneDrive's answer to its sign-in comes back in this page's address (`?onedrive=success`):
  // the Cloud tab holds the panel that reads it, so it is the tab to show.
  const [searchParams] = useSearchParams();
  const oneDriveAnswered = searchParams.has('onedrive');
  useEffect(() => {
    if (oneDriveAnswered && tab !== 'cloud') setTab('cloud');
  }, [oneDriveAnswered, tab, setTab]);

  // What S3 has. The list has no error of its own for it: the Cloud tab says how the last copy went.
  const { data: s3Files, isError: s3Unchecked } = useS3FilesQuery({ enabled: tab === 'backups', meta: { suppressErrorToast: true } });
  const s3Sizes = useMemo(() => s3Files && new Map(s3Files.map(({ fileName, size }) => [fileName, size])), [s3Files]);

  // OneDrive state
  const [onedriveStatus, setOnedriveStatus] = useState<{ configured: boolean; connected: boolean } | null>(null);
  const [onedriveStatusLoading, setOnedriveStatusLoading] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState<Set<string>>(new Set());

  /**
   * Fill in the OneDrive upload status of `backupList`. `knownStatus` is the
   * connection status already fetched; without it, it's fetched first.
   */
  const loadOnedriveStatusForBackups = useCallback(async (
    backupList: Backup[],
    knownStatus?: { configured: boolean; connected: boolean } | null,
  ) => {
    const skipStatusFetch = knownStatus !== undefined;
    try {
      setOnedriveStatusLoading(true);

      let currentOnedriveStatus = knownStatus ?? null;
      if (!skipStatusFetch) {
        // The summary band reads the same status: one request serves both.
        const answer = await queryClient.fetchQuery({
          queryKey: oneDriveStatusQueryKey,
          queryFn: getOneDriveStatus,
          staleTime: ONEDRIVE_STATUS_FRESH_MS,
        });
        // Not set up: not connected either.
        currentOnedriveStatus = { configured: answer.configured, connected: answer.configured && answer.connected };
        setOnedriveStatus(currentOnedriveStatus);
      }

      // If OneDrive is connected and we have backups, check their upload status
      if (currentOnedriveStatus?.connected && backupList.length > 0) {
        const fileNames = backupList.map(b => b.fileName);
        const statusResponse = await checkBackupOneDriveStatus(fileNames);

        // Update backups with OneDrive status
        setBackups(prevBackups =>
          prevBackups.map(backup => ({
            ...backup,
            onedriveUploaded: statusResponse.status[backup.fileName] !== undefined
              ? statusResponse.status[backup.fileName]
              : backup.onedriveUploaded
          }))
        );
      }
    } catch (error) {
      logger.error({ err: error }, 'Failed to load OneDrive status');
      // Don't show error toast, just fail silently
      if (!skipStatusFetch) {
        setOnedriveStatus(null);
      }
    } finally {
      setOnedriveStatusLoading(false);
    }
  }, [queryClient]);

  // Fetch the list; `loading` is already set (it starts true; reloadBackups sets it).
  // A promise chain rather than async/await: the React Compiler's set-state-in-effect
  // check reads state set after an `await` in a callback as set synchronously.
  const fetchBackups = useCallback(
    () =>
      getBackups()
        .then((data) => {
          const backupList: Backup[] = data.backups;
          setBackups(backupList);
          setCurrentPage(0);

          // Trigger OneDrive status check in background for the first page only
          const firstPage = backupList.slice(0, PAGE_SIZE);
          if (firstPage.length > 0) {
            // Use setTimeout to ensure state update completes first
            setTimeout(() => {
              void loadOnedriveStatusForBackups(firstPage);
            }, 100);
          }
        })
        .catch((error: unknown) => {
          toast.error('Failed to load backups');
          logger.error({ err: error }, 'Failed to load backups');
        })
        .finally(() => setLoading(false)),
    [loadOnedriveStatusForBackups],
  );

  useEffect(() => {
    void fetchBackups();
  }, [fetchBackups]);

  const reloadBackups = () => {
    setLoading(true);
    refreshRuns();
    // A new backup is being copied to S3.
    void queryClient.invalidateQueries({ queryKey: s3StatusQueryKey });
    return fetchBackups();
  };

  // Going to another page checks the OneDrive status of its backups not checked yet
  // (the first page is checked when the list loads).
  const goToPage = (page: number) => {
    setCurrentPage(page);
    const unchecked = backups
      .slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
      .filter((b) => b.onedriveUploaded === undefined);
    if (unchecked.length > 0) {
      void loadOnedriveStatusForBackups(unchecked, onedriveStatus);
    }
  };



  const createBackup = async () => {
    setCreating(true);
    try {
      // The backup now runs server-side (POST returns 202); poll until it
      // finishes — a large DB dump can take minutes.
      await apiCreateBackup();
      const deadline = Date.now() + 15 * 60 * 1000; // 15-minute safety cap
      let done = false;
      while (!done && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const status = await getBackupCreateStatus();
        if (status.status === 'completed') {
          done = true;
        } else if (status.status === 'failed') {
          throw new Error(status.error || 'Backup failed');
        } else if (status.status === 'idle') {
          // The server answered 'running' when it started; 'idle' means it restarted since.
          throw new Error('The server restarted before the backup finished');
        }
      }
      if (!done) {
        throw new Error('Timed out waiting for the backup to complete');
      }
      toast.success('Backup created successfully!');
      await reloadBackups(); // Refresh list (will also check OneDrive status)
    } catch (error) {
      const detail = errorDetailsText(error) ?? errorMessage(error, 'Failed to create backup');
      if (detail.includes('Docker secret')) {
        toast.error('Backup system not configured. Docker secret required.');
      } else {
        toast.error(`Failed to create backup: ${detail}`);
      }
      logger.error({ err: error }, 'Failed to create backup');
    } finally {
      setCreating(false);
    }
  };

  const handleFileSelect = (file: File) => {
    if (!isBackupFileName(file.name)) {
      toast.error('Please select a backup file (.tar.age, or an older .enc)');
      return;
    }
    setSelectedFile(file);
  };

  /** What opens a backup chosen on this computer: the prompt reads its header from the file itself. */
  const keysForUpload = async (file: File, action: 'restore' | 'verify'): Promise<BackupKeyAnswer | null> => {
    const format = await backupFormatOf(file).catch(() => 'unknown' as const);
    if (format === 'unknown') {
      toast.error("That file isn't a Nuggets backup");
      return null;
    }
    return askForKey({ format, fileName: file.name, action, header: () => headerOfFile(file) });
  };

  /** What opens a backup on the server: the prompt fetches its header. */
  const keysForServer = async (backup: Backup, action: 'restore' | 'verify'): Promise<BackupKeyAnswer | null> => {
    if (backup.format !== 'age' && backup.format !== 'legacy') {
      toast.error("That file isn't a backup this version can open");
      return null;
    }
    return askForKey({ format: backup.format, fileName: backup.fileName, action, header: () => getBackupHeader(backup.fileName) });
  };

  /** A restore or verify form: the backup file, and what opens it. */
  const backupForm = (file: File, keys: BackupKeyAnswer) => {
    const formData = new FormData();
    formData.append('backup', file);
    if (keys.fileKey) formData.append('fileKey', keys.fileKey);
    if (keys.encryptionKey) formData.append('encryptionKey', keys.encryptionKey);
    return formData;
  };

  const confirmRestore = (what: string) =>
    confirmAsync({
      title: 'Restore database backup',
      message: `This replaces all of the current data and uploaded files with those in ${what}.`,
      variant: 'danger',
      confirmText: 'Restore database',
      cancelText: 'Cancel restore',
      icon: <AlertTriangle size={24} />,
      details: [
        'All current financial data, user accounts and settings are replaced by the backup\'s',
        'All uploaded files and attachments are replaced',
        'Nothing can be changed while it runs',
        'Everyone is signed out afterwards, you too: sign in with the email you had when the backup was made (a password changed since still works)',
        'The data from before is kept on the server until the next restore',
      ],
    });

  /**
   * A restore takes step-up: the password or a passkey, unless confirmed in the last few
   * minutes. Asked here, before anything is sent: the server checks it before it reads an
   * upload, but a browser may send the whole file before it reads the refusal. False when the
   * user closed the prompt, or the check failed (said).
   */
  const confirmIdentity = async (): Promise<boolean> => {
    try {
      await ensureReauthenticated();
      return true;
    } catch (error) {
      if (!isReauthCancelledError(error)) toast.error(apiErrorMessage(error, 'Couldn’t check that it’s you'));
      return false;
    }
  };

  /** Start a restore with `start`, then follow it until it is done. */
  const runRestore = async (start: () => Promise<unknown>) => {
    setRestoring(true);
    setRestorePhase('Starting the restore');
    try {
      await start();
      const done = await waitForRestore((status) => setRestorePhase(status.phase ? RESTORE_PHASES[status.phase] : null));
      const named = backupNamed(done);
      toast.success(`Backup${named ? ` ${named}` : ''} restored. The page reloads with the restored data.`);
      setSelectedFile(null);
      setTimeout(() => window.location.reload(), 3000);
    } catch (error) {
      if (error instanceof SignInReplacedError) {
        // Signed out by the swap: how the restore ended (the uploads come after it) shows once signed in.
        toast.success('The restore signed everyone out: sign in again, and this page shows how it went.', { duration: 10000 });
        return;
      }
      // The confirmation lapsed as the restore was sent, and the user closed the prompt.
      if (isReauthCancelledError(error)) return;
      // The status's reason, or the API's for a refused start (409 running, 404, 413 too large).
      const detail = error instanceof RestoreOutcomeError ? error.message : apiErrorMessage(error, 'the server log has the details');
      toast.error(`Failed to restore backup: ${detail}`);
      logger.error({ err: error }, 'Failed to restore backup');
    } finally {
      setRestoring(false);
      setRestorePhase(null);
    }
  };

  const restoreBackup = async () => {
    if (!selectedFile) {
      toast.error('Please select a backup file');
      return;
    }
    // The key first: a wrong one is said before a large upload, and before the confirmation.
    const keys = await keysForUpload(selectedFile, 'restore');
    if (!keys || !(await confirmRestore(selectedFile.name)) || !(await confirmIdentity())) return;
    await runRestore(() => withReauth(() => apiRestoreBackup(backupForm(selectedFile, keys))));
  };

  const restoreFromServer = async (backup: Backup) => {
    const keys = await keysForServer(backup, 'restore');
    if (!keys || !(await confirmRestore(backup.fileName)) || !(await confirmIdentity())) return;
    await runRestore(() => withReauth(() => restoreBackupFromServer(backup.fileName, keys)));
  };

  /** Start a verify with `start`, then follow it: the data stays as it is, and the app keeps serving. */
  const runVerify = async (start: () => Promise<unknown>) => {
    setVerifying(true);
    setVerifyPhase('Starting the verify');
    try {
      await start();
      const done = await waitForVerify((status) => setVerifyPhase(status.phase ? RESTORE_PHASES[status.phase] : null));
      const named = backupNamed(done);
      toast.success(`Backup${named ? ` ${named}` : ''} verified: it restores, migrates and passes the checks. Nothing was changed.`, {
        duration: 8000,
      });
    } catch (error) {
      const detail = error instanceof RestoreOutcomeError ? error.message : apiErrorMessage(error, 'the server log has the details');
      toast.error(`The backup did not verify: ${detail}`);
      logger.error({ err: error }, 'Failed to verify backup');
    } finally {
      // The record shows the verify, passed or failed.
      refreshRuns();
      setVerifying(false);
      setVerifyPhase(null);
    }
  };

  const verifyUpload = async () => {
    if (!selectedFile) {
      toast.error('Please select a backup file');
      return;
    }
    const keys = await keysForUpload(selectedFile, 'verify');
    if (!keys) return;
    await runVerify(() => apiVerifyBackup(backupForm(selectedFile, keys)));
  };

  const verifyFromServer = async (backup: Backup) => {
    const keys = await keysForServer(backup, 'verify');
    if (!keys) return;
    await runVerify(() => verifyBackupFromServer(backup.fileName, keys));
  };

  const handleDownloadBackup = async (fileName: string) => {
    try {
      saveBlob(await apiDownloadBackup(fileName), fileName);

      toast.success('Backup downloaded successfully');
    } catch (error) {
      toast.error('Failed to download backup');
      logger.error({ err: error }, 'Failed to download backup');
    }
  };

  const handleDeleteBackup = async (fileName: string) => {
    const confirmed = await confirmAsync({
      title: 'Delete backup',
      message: `Delete backup "${fileName}"?\n\nThis backup file will be permanently removed.`,
      variant: 'danger',
      confirmText: 'Delete backup',
      cancelText: 'Keep backup',
      icon: <Trash2 size={24} />
    });
    if (!confirmed) return;

    try {
      await apiDeleteBackup(fileName);
      toast.success('Backup deleted successfully');
      await reloadBackups(); // Refresh list (will also check OneDrive status)
    } catch (error) {
      toast.error('Failed to delete backup');
      logger.error({ err: error }, 'Failed to delete backup');
    }
  };

  const handleUploadToOneDrive = async (fileName: string) => {
    try {
      setUploadingFiles(prev => new Set(prev).add(fileName));
      await uploadBackupToOneDrive(fileName);
      toast.success(`${fileName} uploaded to OneDrive successfully`);
      
      // Update the specific backup's status immediately
      setBackups(prevBackups =>
        prevBackups.map(backup =>
          backup.fileName === fileName
            ? { ...backup, onedriveUploaded: true }
            : backup
        )
      );
    } catch (error) {
      toast.error(`Failed to upload ${fileName} to OneDrive`);
      logger.error({ err: error, fileName }, 'Failed to upload backup to OneDrive');
    } finally {
      setUploadingFiles(prev => {
        const newSet = new Set(prev);
        newSet.delete(fileName);
        return newSet;
      });
    }
  };

  const busy = verifying || restoring;

  return (
    <PageContainer width="form">
      <SettingsPageHeader
        eyebrow="Settings · Deployment"
        title="Backups"
        subtitle="Encrypted backups of all data, on a schedule, with cloud copies."
      />

      <PageStack>
        {/* What the last restore did, once its admin has signed in again */}
        <LastRestoreCallout />

        {/* No backup key, or still the old one: said on every tab */}
        <BackupKeyWarning linkToKeys={tab !== 'keys'} />

        <BackupHealthBand newestFileCreated={backups[0]?.created} />

        {/* A restore or verify in progress, whichever tab started it */}
        {restorePhase && (
          <Notice tone="warn" title="Restoring the backup">
            <span role="status">{restorePhase}…</span>
          </Notice>
        )}
        {verifyPhase && (
          <Notice tone="info" title="Verifying a backup">
            <span role="status">{verifyPhase}…</span>
          </Notice>
        )}

        <BackupTabs>
          <BackupTabPanel tab="backups">
            <PageStack>
              <BackupFilesCard
                backups={backups}
                loading={loading}
                page={currentPage}
                onPage={goToPage}
                runByFile={runByFile}
                oneDrive={onedriveStatus}
                oneDriveChecking={onedriveStatusLoading}
                s3Sizes={s3Sizes}
                s3Unchecked={s3Unchecked}
                uploading={uploadingFiles}
                busy={busy}
                onVerify={(backup) => void verifyFromServer(backup)}
                onRestore={(backup) => void restoreFromServer(backup)}
                onDownload={(fileName) => void handleDownloadBackup(fileName)}
                onDelete={(fileName) => void handleDeleteBackup(fileName)}
                onUpload={(fileName) => void handleUploadToOneDrive(fileName)}
              />
              <MakeBackupSection creating={creating} onCreate={() => void createBackup()} />
              {/* Every run, failures too, and each one's last verify */}
              <BackupRunsCard />
            </PageStack>
          </BackupTabPanel>

          <BackupTabPanel tab="schedule">
            <PageStack>
              <BackupScheduleSection keyMode={keysQuery.data?.mode} />
              {/* The deployment's time zone: the backup schedule's, and every ledger's without its own */}
              <DeploymentTimeZoneCard />
            </PageStack>
          </BackupTabPanel>

          <BackupTabPanel tab="keys">
            <PageStack>
              {/* Backup keys: the owner's age public keys */}
              <BackupKeysCard />
            </PageStack>
          </BackupTabPanel>

          <BackupTabPanel tab="cloud">
            <PageStack>
              {/* OneDrive Cloud Storage Sync */}
              <OneDriveSync onUploadComplete={reloadBackups} />
              {/* Copies in an S3 bucket of the owner's */}
              <S3Backups />
            </PageStack>
          </BackupTabPanel>

          <BackupTabPanel tab="restore">
            <PageStack>
              <BackupRestoreSection
                selectedFile={selectedFile}
                onFile={handleFileSelect}
                verifying={verifying}
                restoring={restoring}
                onVerify={() => void verifyUpload()}
                onRestore={() => void restoreBackup()}
              />
            </PageStack>
          </BackupTabPanel>
        </BackupTabs>
      </PageStack>

      {/* The prompts a verify or restore opens, whichever tab asked */}
      <ConfirmationDialog {...dialogProps} />
      <ReauthDialog {...reauthDialogProps} />
      <BackupKeyPrompt {...promptProps} />
    </PageContainer>
  );
};

export default BackupPage;