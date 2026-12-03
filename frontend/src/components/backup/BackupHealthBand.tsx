import React from 'react';
import { backupRunOutcome, backupVerifyOutcome } from '@nuggets/shared';
import {
  useBackupKeysQuery,
  useBackupRunsQuery,
  useBackupSchedulerStatusQuery,
  useBackupSettingsQuery,
  useOneDriveStatusQuery,
} from '../../hooks/queries';
import StatBand, { Stat, type StatProps } from '../StatBand';
import { shortInstant } from '../../utils/dateUtils';
import { SCHEDULE_DEFAULTS } from './BackupScheduleSection';

type Figure = Pick<StatProps, 'value' | 'note' | 'tone' | 'noteTone'>;

/** Not known yet, or not answered: a dash, never a made-up figure. */
const UNKNOWN: Figure = { value: '—' };

/** A whole number of days a setting holds, or null when it holds none. */
function daysOf(value: string | null | undefined): number | null {
  const days = Number.parseInt(value ?? '', 10);
  return Number.isInteger(days) && days > 0 ? days : null;
}

/** How often backups run, in a word where there is one. */
const frequencyWord = (days: number) => (days === 1 ? 'Daily' : days === 7 ? 'Weekly' : `Every ${days} days`);

interface BackupHealthBandProps {
  /** When the newest backup file on the server was made: what "Last backup" says while the record has no run. */
  newestFileCreated: string | undefined;
}

/**
 * The Backups page's summary: when the last backup was made and whether it was verified, the
 * automatic schedule, and the cloud copy. Every figure is one the page's tabs show in full
 * (the record of runs, the scheduler's status, the saved schedule, OneDrive's status); the
 * Schedule and Cloud figures lead to their tabs.
 */
const BackupHealthBand: React.FC<BackupHealthBandProps> = ({ newestFileCreated }) => {
  const runsQuery = useBackupRunsQuery();
  const keysQuery = useBackupKeysQuery();
  const schedulerQuery = useBackupSchedulerStatusQuery();
  const settingsQuery = useBackupSettingsQuery();
  const oneDriveQuery = useOneDriveStatusQuery();

  const lastBackup = ((): Figure => {
    const runs = runsQuery.data?.runs ?? [];
    const newest = runs[0];
    const lastGood = runs.find((run) => run.outcome === backupRunOutcome.enum.succeeded);
    const made = lastGood?.finishedAt ?? newestFileCreated;
    if (!made) {
      if (runsQuery.isLoading) return UNKNOWN;
      if (newest) return { value: 'None yet', tone: 'red', note: `The last run failed ${shortInstant(newest.finishedAt)}`, noteTone: 'red' };
      return {
        value: 'None yet',
        tone: 'amber',
        note: keysQuery.data?.mode === 'none' ? 'Needs a backup key first' : 'Make the first one below',
      };
    }
    const value = shortInstant(made);
    if (newest && newest.outcome !== backupRunOutcome.enum.succeeded) {
      return { value, tone: 'amber', note: `A later run failed ${shortInstant(newest.finishedAt)}`, noteTone: 'red' };
    }
    if (!lastGood) return { value };
    if (lastGood.verifyOutcome === backupVerifyOutcome.enum.failed) return { value, tone: 'amber', note: 'Its last verify failed', noteTone: 'red' };
    if (lastGood.verifyOutcome === backupVerifyOutcome.enum.passed) return { value, tone: 'green', note: 'Verified' };
    if (runsQuery.data?.verifyOverdue) return { value, tone: 'green', note: 'No backup verified in 90 days', noteTone: 'amber' };
    return { value, tone: 'green', note: 'Not verified yet' };
  })();

  const schedule = ((): Figure => {
    const status = schedulerQuery.data;
    if (!status) return UNKNOWN;
    if (status.scheduler.waitingForBackupKey) return { value: 'Waiting for a key', tone: 'amber', note: 'Automatic backups are on' };
    if (!status.scheduler.running) {
      return { value: 'Off', note: status.configured ? 'Automatic backups are off' : 'No backup time is set' };
    }
    // Once the saved settings have loaded: a setting that holds nothing runs at the server's default, as the Schedule tab's fields show.
    const saved = settingsQuery.data?.settings;
    const frequency = saved ? daysOf(saved.backup_frequency_days?.value || SCHEDULE_DEFAULTS.backup_frequency_days) : null;
    const kept = saved ? daysOf(saved.backup_retention_days?.value || SCHEDULE_DEFAULTS.backup_retention_days) : null;
    const parts = [frequency ? frequencyWord(frequency) : null, kept ? `${kept} days kept` : null].filter((part) => part !== null);
    return {
      value: parts.length > 0 ? parts.join(' · ') : 'On',
      ...(status.scheduler.nextBackupTime ? { note: `Next ${shortInstant(status.scheduler.nextBackupTime)}` } : {}),
    };
  })();

  const cloud = ((): Figure => {
    const status = oneDriveQuery.data;
    if (!status) return oneDriveQuery.isError ? { value: 'Unknown', note: 'OneDrive’s status didn’t load' } : UNKNOWN;
    if (!status.configured) return { value: 'Not set up', note: 'Backups stay on this server' };
    if (!status.connected) return { value: 'Not connected', tone: 'amber', note: 'OneDrive is set up, not connected' };
    return {
      value: 'OneDrive',
      tone: 'green',
      note: status.autoSyncEnabled ? 'New backups are copied automatically' : 'Automatic copies are off',
    };
  })();

  return (
    <StatBand label="Backups at a glance">
      <Stat label="Last backup" {...lastBackup} />
      <Stat label="Schedule" to="?tab=schedule" {...schedule} />
      <Stat label="Cloud" to="?tab=cloud" {...cloud} />
    </StatBand>
  );
};

export default BackupHealthBand;
