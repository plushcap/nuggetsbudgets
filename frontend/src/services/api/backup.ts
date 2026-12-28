/**
 * API Backup Module - Database Backup Operations
 * 
 * Handles all backup-related API operations:
 * - List available backups
 * - Create new backups
 * - Restore from backups
 * - Download backups
 * - Delete backups
 */

import {
  backupCreateStatusResponseSchema,
  backupKeysResponseSchema,
  backupKeyStatusResponseSchema,
  backupListResponseSchema,
  backupRunsResponseSchema,
  backupOneDriveStatusResponseSchema,
  backupRecipientSavedResponseSchema,
  backupStartedResponseSchema,
  oneDriveAuthResponseSchema,
  oneDriveConfigResponseSchema,
  oneDriveStatusResponseSchema,
  restoreStatusResponseSchema,
  s3FilesResponseSchema,
  s3StatusResponseSchema,
  s3TemplateResponseSchema,
  settingsActionResponseSchema,
  verifyStatusResponseSchema,
  type BackupCreateStatus,
  type BackupFile,
  type BackupKeys,
  type BackupKeyStatus,
  type BackupRecipient,
  type BackupRecipientCreate,
  type BackupRun,
  type BackupRuns,
  type BackupStarted,
  type OneDriveConfig,
  type OneDriveStatus,
  type RestoreStatus,
  type S3ConfigRequest,
  type S3File,
  type S3Status,
  type S3Template,
  type SettingsActionResponse,
  type VerifyStatus,
} from '@nuggets/shared';
import { API_BASE_URL, assertOk, getAuthHeaders, apiDelete, apiGet, apiPost, apiPostFormData, apiPut } from './base';
import { parseAnswer } from './parseAnswer';
import { logger } from '../../utils/logger';

export type {
  BackupCreateStatus,
  BackupFile,
  BackupKeys,
  BackupKeyStatus,
  BackupRecipient,
  OneDriveConfig,
  OneDriveStatus,
  RestoreStatus,
  VerifyStatus,
};

/**
 * What a restore or verify sends with the backup: for an age backup the file key (base64) the
 * browser got from its header with the private key, which itself never leaves the browser;
 * for an older .enc one, the old backup key, if typed.
 */
export interface BackupKeyAnswer {
  fileKey?: string;
  encryptionKey?: string;
}
/** What the server answers when it starts a restore (202): the restore runs in the background. */
export type RestoreStarted = BackupStarted;

/**
 * Get list of all available backups
 */
export const getBackups = async (): Promise<{ backups: BackupFile[] }> =>
  parseAnswer(backupListResponseSchema, await apiGet<unknown>('/backup/list'), 'backups');

/**
 * Create a new backup
 */
export const createBackup = async (): Promise<BackupStarted> =>
  // Returns 202 immediately; the backup runs server-side. Poll
  // getBackupCreateStatus() for completion.
  parseAnswer(backupStartedResponseSchema, await apiPost<unknown>('/backup/create'), 'backup started');

/**
 * Poll the status of the most recent manual backup (after createBackup()).
 */
export const getBackupCreateStatus = async (): Promise<BackupCreateStatus> =>
  parseAnswer(backupCreateStatusResponseSchema, await apiGet<unknown>('/backup/create-status'), 'backup status');

/**
 * Start restoring an uploaded backup file (form fields: backup, and fileKey for an age
 * backup or optionally encryptionKey for an .enc one). Poll getRestoreStatus() for the outcome.
 */
export const restoreBackup = async (formData: FormData): Promise<RestoreStarted> => {
  // Shared FormData helper attaches the X-CSRF-Token header (and omits Content-Type).
  return parseAnswer(backupStartedResponseSchema, await apiPostFormData<unknown>('/backup/restore', formData), 'restore started');
};

/** Start restoring one of the backups on the server, with its file key (age) or the old key (.enc). */
export const restoreBackupFromServer = async (fileName: string, keys: BackupKeyAnswer): Promise<RestoreStarted> =>
  parseAnswer(backupStartedResponseSchema, await apiPost<unknown>(`/backup/restore/${encodeURIComponent(fileName)}`, keys), 'restore started');

/** The record of backups: the newest runs, failures too, each with its last verify; and whether none has passed one for 90 days. */
export const getBackupRuns = async (): Promise<BackupRuns> =>
  parseAnswer(backupRunsResponseSchema, await apiGet<unknown>('/backup/runs'), 'backup runs');

export type { BackupRun, BackupRuns };

/** How the restore that is running, or ran last, is going. */
export const getRestoreStatus = async (): Promise<RestoreStatus> =>
  parseAnswer(restoreStatusResponseSchema, await apiGet<unknown>('/backup/restore-status'), 'restore status');

/**
 * Start verifying an uploaded backup (form fields as for a restore): it is restored into a
 * scratch database, checked and dropped, while the app keeps serving. Poll getVerifyStatus().
 */
export const verifyBackup = async (formData: FormData): Promise<BackupStarted> =>
  parseAnswer(backupStartedResponseSchema, await apiPostFormData<unknown>('/backup/verify', formData), 'verify started');

/** Start verifying one of the backups on the server. */
export const verifyBackupFromServer = async (fileName: string, keys: BackupKeyAnswer): Promise<BackupStarted> =>
  parseAnswer(backupStartedResponseSchema, await apiPost<unknown>(`/backup/verify/${encodeURIComponent(fileName)}`, keys), 'verify started');

/** How the verify that is running, or ran last, is going. */
export const getVerifyStatus = async (): Promise<VerifyStatus> =>
  parseAnswer(verifyStatusResponseSchema, await apiGet<unknown>('/backup/verify-status'), 'verify status');

/**
 * The age header of a backup on the server (at most 16 KiB): the page opens it with the
 * private key, which stays in the browser.
 */
export const getBackupHeader = async (fileName: string): Promise<Uint8Array> => {
  const response = await fetch(`${API_BASE_URL}/backup/${encodeURIComponent(fileName)}/header`, {
    method: 'GET',
    headers: getAuthHeaders(),
  });
  await assertOk(response);
  return new Uint8Array(await response.arrayBuffer());
};

// ============================================================================
// BACKUP KEYS (the owner's age public keys)
// ============================================================================

/** The backup keys, this server's signer, how backups are encrypted now, and the old key. */
export const getBackupKeys = async (): Promise<BackupKeys> =>
  parseAnswer(backupKeysResponseSchema, await apiGet<unknown>('/backup/recipients'), 'backup keys');

/** Add a backup key (a public key). Takes step-up: wrap the call in useReauth's withReauth. */
export const addBackupKey = async (input: BackupRecipientCreate): Promise<BackupRecipient> =>
  parseAnswer(backupRecipientSavedResponseSchema, await apiPost<unknown>('/backup/recipients', input), 'backup key').recipient;

/** Remove a backup key. Takes step-up. */
export const removeBackupKey = async (uuid: string): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiDelete<unknown>(`/backup/recipients/${encodeURIComponent(uuid)}`), 'backup key removed');

/** Mark a backup key checked: its private key file matched it here. */
export const markBackupKeyChecked = async (uuid: string): Promise<BackupRecipient> =>
  parseAnswer(backupRecipientSavedResponseSchema, await apiPost<unknown>(`/backup/recipients/${encodeURIComponent(uuid)}/checked`), 'backup key')
    .recipient;

/**
 * Download a backup file. Its name is one path segment, encoded: any backup file in the
 * backup directory is listed, whatever its name.
 */
export const downloadBackup = async (fileName: string): Promise<Blob> => {
  try {
    const response = await fetch(`${API_BASE_URL}/backup/download/${encodeURIComponent(fileName)}`, {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    await assertOk(response);
    return response.blob();
  } catch (error) {
    logger.error({ err: error, endpoint: '/backup/download' }, 'Failed to download backup');
    throw error;
  }
};

/**
 * Delete a backup file (its name encoded, as for a download).
 */
export const deleteBackup = async (fileName: string): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiDelete<unknown>(`/backup/${encodeURIComponent(fileName)}`), 'backup deleted');

// ============================================================================
// BACKUP ENCRYPTION KEY
// ============================================================================

/** Whether the old backup key exists and whether it has been downloaded. */
export const getBackupKeyStatus = async (): Promise<BackupKeyStatus> =>
  parseAnswer(backupKeyStatusResponseSchema, await apiGet<unknown>('/backup/key/status'), 'backup key status');

/**
 * Download the old backup key as a text blob (marks it downloaded server-side). Takes
 * step-up: wrap the call in useReauth's withReauth.
 */
export const downloadBackupKey = async (): Promise<Blob> => {
  try {
    const response = await fetch(`${API_BASE_URL}/backup/key/download`, {
      method: 'GET',
      headers: getAuthHeaders(),
    });
    await assertOk(response);
    return response.blob();
  } catch (error) {
    logger.error({ err: error, endpoint: '/backup/key/download' }, 'Failed to download backup key');
    throw error;
  }
};

// ============================================================================
// ONEDRIVE BACKUP SYNC
// ============================================================================

/**
 * Get the OneDrive app registration (client id + redirect uri; the secret is
 * never returned, only whether one is set).
 */
export const getOneDriveConfig = async (): Promise<OneDriveConfig> =>
  parseAnswer(oneDriveConfigResponseSchema, await apiGet<unknown>('/onedrive/config'), 'OneDrive config');

/**
 * Save the OneDrive app registration. Omit `clientSecret` to leave the stored
 * secret unchanged. The backend encrypts the client id + secret at rest.
 */
export const saveOneDriveConfig = async (input: {
  clientId: string;
  redirectUri: string;
  clientSecret?: string | undefined;
}): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiPut<unknown>('/onedrive/config', input), 'OneDrive');

/**
 * Get OneDrive connection status
 */
export const getOneDriveStatus = async (): Promise<OneDriveStatus> =>
  parseAnswer(oneDriveStatusResponseSchema, await apiGet<unknown>('/onedrive/status'), 'OneDrive status');

/**
 * Start OneDrive OAuth authorization flow
 * Returns authorization URL to open in new window
 */
export const startOneDriveAuth = async (): Promise<{ success: boolean; authUrl: string }> =>
  parseAnswer(oneDriveAuthResponseSchema, await apiGet<unknown>('/onedrive/auth'), 'OneDrive sign-in');

/**
 * Update OneDrive settings (auto-sync enable/disable)
 */
export const updateOneDriveSettings = async (autoSyncEnabled: boolean): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiPost<unknown>('/onedrive/settings', { autoSyncEnabled }), 'OneDrive');

/**
 * Check OneDrive status for specific backup files
 */
export const checkBackupOneDriveStatus = async (fileNames: string[]): Promise<{ status: Record<string, boolean> }> =>
  parseAnswer(backupOneDriveStatusResponseSchema, await apiPost<unknown>('/backup/check-onedrive-status', { fileNames }), 'backups in OneDrive');

/**
 * Manually upload a specific backup file to OneDrive
 */
export const uploadBackupToOneDrive = async (fileName: string): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiPost<unknown>('/onedrive/upload', { fileName }), 'OneDrive');

/**
 * Disconnect OneDrive (revoke access)
 */
export const disconnectOneDrive = async (): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiDelete<unknown>('/onedrive/disconnect'), 'OneDrive');

/**
 * Test OneDrive connection by uploading a test file
 */
export const testOneDriveConnection = async (): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiPost<unknown>('/onedrive/test-upload'), 'OneDrive');

// ============================================================================
// S3 BACKUP COPIES
// ============================================================================

/** This server's certificate for AWS, the bucket backups are copied to, and the last copy. */
export const getS3Status = async (): Promise<S3Status> =>
  parseAnswer(s3StatusResponseSchema, await apiGet<unknown>('/s3/status'), 'S3 status');

/** The backups in the bucket, with their sizes there. */
export const getS3Files = async (): Promise<S3File[]> =>
  parseAnswer(s3FilesResponseSchema, await apiGet<unknown>('/s3/files'), 'backups in S3').files;

/** Make this server a certificate for AWS, if it has none or to replace it: AWS trusts a new one once the stack has its template. */
export const createS3Certificate = async (replace: boolean): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiPost<unknown>('/s3/certificate', { replace }), 'S3');

/** The CloudFormation template that sets AWS up for this server's certificate. */
export const getS3Template = async (): Promise<S3Template> =>
  parseAnswer(s3TemplateResponseSchema, await apiGet<unknown>('/s3/template'), 'S3 template');

/** Connect to the bucket: saved only once AWS lets this server in, and the backups there are then start copying. */
export const saveS3Config = async (config: S3ConfigRequest): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiPut<unknown>('/s3/config', config), 'S3');

/** Whether each new backup is copied to S3. */
export const updateS3Settings = async (autoCopy: boolean): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiPost<unknown>('/s3/settings', { autoCopy }), 'S3');

/** Start copying the backups the bucket doesn't have; the status says how it went. */
export const startS3Copy = async (): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiPost<unknown>('/s3/copy'), 'S3');

/** Forget the bucket and this server's certificate. The copies in the bucket stay. */
export const disconnectS3 = async (): Promise<SettingsActionResponse> =>
  parseAnswer(settingsActionResponseSchema, await apiDelete<unknown>('/s3/config'), 'S3');
