import React, { useState } from 'react';
import { toast } from 'react-hot-toast';
import { Button, Flex, Grid, Text, TextField } from '@radix-ui/themes';
import { BACKUP_SETTING_KEYS, type BackupKeys, type StoredSetting } from '@nuggets/shared';
import { startBackupScheduler, stopBackupScheduler, updateBackupSettings } from '../../services/api';
import { useBackupSchedulerStatusQuery, useBackupSettingsQuery } from '../../hooks/queries';
import { useSeededState } from '../../hooks/useSeededState';
import { logger } from '../../utils/logger';
import { CapsLabel } from '../Eyebrow';
import { FormField, ToggleField, fieldHintId } from '../FormSection';
import Notice from '../Notice';
import NuggetSpinner from '../NuggetSpinner';
import SettingsSection from '../SettingsSection';
import StatusDot from '../StatusDot';
import { SMALL_TEXT } from '../templateStyles';
import { shownInstant } from './BackupRunsCard';
import { apiErrorMessage } from '../../utils/errors';

/**
 * What the schedule is while a setting holds nothing: the server's own defaults
 * (`BackupScheduler`: weekly, kept 90 days, at 03:00), which the fields show.
 */
export const SCHEDULE_DEFAULTS = { backup_time: '03:00', backup_frequency_days: '7', backup_retention_days: '90' } as const;

/** The settings being edited: the server's, and any changed here that it didn't list (only a value). */
type BackupSettings = Record<string, Partial<StoredSetting> & { value: string | null }>;

interface BackupScheduleSectionProps {
  /**
   * How backups are encrypted now, once the keys have loaded. The page already says "no backup
   * key" and "the old key" above its tabs for those two; this section then doesn't repeat it.
   */
  keyMode: BackupKeys['mode'] | undefined;
}

/**
 * The automatic backups: whether the scheduler is armed and when it runs next, the switch that
 * starts and stops it, and the time of day, the days between backups and the days they are
 * kept for.
 */
const BackupScheduleSection: React.FC<BackupScheduleSectionProps> = ({ keyMode }) => {
  const schedulerStatusQuery = useBackupSchedulerStatusQuery();
  const status = schedulerStatusQuery.data ?? null;
  const statusLoading = schedulerStatusQuery.isLoading;
  const settingsQuery = useBackupSettingsQuery();
  const settingsLoading = settingsQuery.isLoading;
  // An editable copy of the saved settings, taken again each time they load.
  const [settings, setSettings] = useSeededState<BackupSettings | null>(
    (current) => settingsQuery.data?.settings ?? current ?? null,
    [settingsQuery.data],
  );
  const [saving, setSaving] = useState(false);
  const [schedulerActionLoading, setSchedulerActionLoading] = useState(false);

  const reloadAllData = async () => {
    await Promise.all([settingsQuery.refetch(), schedulerStatusQuery.refetch()]);
  };

  const handleSettingChange = (key: string, value: string) => {
    if (settings) {
      setSettings({
        ...settings,
        [key]: {
          ...settings[key],
          value,
        },
      });
    }
  };

  const handleSaveSettings = async () => {
    if (!settings) return;

    try {
      setSaving(true);

      // Only the editable keys that changed: the server rejects any other key, and an
      // untouched value is left as stored.
      const saved = (settingsQuery.data?.settings ?? {}) as Partial<BackupSettings>;
      const settingsToSave = BACKUP_SETTING_KEYS.reduce((acc, key) => {
        const value = settings[key]?.value;
        if (value !== undefined && value !== saved[key]?.value) acc[key] = value ?? '';
        return acc;
      }, {} as Record<string, string>);

      await updateBackupSettings(settingsToSave);

      toast.success('Settings saved successfully');
      await reloadAllData();
    } catch (error) {
      logger.error({ err: error }, 'Failed to save backup settings');
      toast.error(apiErrorMessage(error, 'Failed to save settings'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleAutomaticBackup = async () => {
    if (!settings?.backup_enabled) return;

    const newValue = settings.backup_enabled.value === 'true' ? 'false' : 'true';
    const isEnabling = newValue === 'true';

    try {
      setSchedulerActionLoading(true);

      // First update the setting
      handleSettingChange('backup_enabled', newValue);

      // Then control the scheduler based on the new setting
      if (isEnabling) {
        const response = await startBackupScheduler();
        if (response.success) {
          toast.success('Automatic backup enabled and scheduler started');
        } else {
          toast.error('Setting updated but failed to start scheduler');
        }
      } else {
        const response = await stopBackupScheduler();
        if (response.success) {
          toast.success('Automatic backup disabled and scheduler stopped');
        } else {
          toast.error('Setting updated but failed to stop scheduler');
        }
      }

      await reloadAllData();
    } catch (error) {
      logger.error({ err: error }, 'Failed to toggle automatic backup');
      toast.error('Failed to update automatic backup');
    } finally {
      setSchedulerActionLoading(false);
    }
  };

  const scheduler = status?.scheduler;
  const showForm = settings !== null && !settingsLoading;

  return (
    <SettingsSection
      title="Automatic backups"
      description="A backup made on a schedule, at a time of day in the deployment time zone, and kept for a number of days."
      {...(showForm
        ? {
            actions: (
              <Button size="3" onClick={() => void handleSaveSettings()} disabled={saving} loading={saving}>
                Save settings
              </Button>
            ),
          }
        : {})}
    >
      {statusLoading ? (
        <Flex align="center" gap="3" py="2">
          <NuggetSpinner size={24} />
          <Text color="gray" className={SMALL_TEXT}>
            Loading scheduler status...
          </Text>
        </Flex>
      ) : (
        <>
          <Flex gap="6" wrap="wrap">
            <Flex direction="column" gap="1">
              <CapsLabel>Configuration</CapsLabel>
              <StatusDot tone={status?.configured ? 'green' : 'red'} size="2">
                {status?.configured ? 'Backup time configured' : 'Backup time missing'}
              </StatusDot>
            </Flex>
            <Flex direction="column" gap="1">
              <CapsLabel>Scheduler</CapsLabel>
              <StatusDot tone={scheduler?.running ? 'green' : scheduler?.waitingForBackupKey ? 'amber' : 'gray'} size="2">
                {scheduler?.running ? 'Running' : scheduler?.waitingForBackupKey ? 'Waiting for a backup key' : 'Stopped'}
              </StatusDot>
            </Flex>
            {scheduler?.nextBackupTime && (
              <Flex direction="column" gap="1">
                <CapsLabel>Next automatic backup</CapsLabel>
                <Text className={SMALL_TEXT}>{shownInstant(scheduler.nextBackupTime)}</Text>
              </Flex>
            )}
          </Flex>

          {scheduler?.waitingForBackupKey && keyMode !== 'none' && (
            <Notice tone="warn">
              Automatic backups are on, but every backup is encrypted to your backup keys and there is none
              yet. They start once you make or add one under Backup keys.
            </Notice>
          )}

          {scheduler?.usingOldBackupKey && keyMode !== 'legacy' && (
            <Notice tone="warn">
              Backups still use the old backup key, which this server holds. Set up a backup key under Backup
              keys, and backups from then on open only with your private key.
            </Notice>
          )}

          {scheduler?.lastRunOutcome === 'failed' && (
            <Notice tone="danger">
              The last automatic backup failed
              {scheduler.lastRunFinishedAt ? ` (${shownInstant(scheduler.lastRunFinishedAt)})` : ''}
              . The server log has the details.
            </Notice>
          )}
        </>
      )}

      {showForm && (
        <Flex direction="column" gap="4">
          <ToggleField
            label="Enable automatic backups"
            hint={settings.backup_enabled?.description}
            checked={(scheduler?.running || scheduler?.waitingForBackupKey) ?? false}
            onCheckedChange={() => void handleToggleAutomaticBackup()}
            disabled={schedulerActionLoading}
          />

          {/* The schedule: three short fields side by side on a wide page */}
          <Grid columns={{ initial: '1', sm: '3' }} gapX="4" gapY="3">
            <FormField
              label="Backup time"
              htmlFor="backup-time"
              hint={`24-hour format, in the deployment time zone below.${settings.backup_time?.description ? ` ${settings.backup_time.description}` : ''}`}
            >
              <TextField.Root
                id="backup-time"
                type="time"
                value={settings.backup_time?.value || SCHEDULE_DEFAULTS.backup_time}
                onChange={(e) => handleSettingChange('backup_time', e.target.value)}
                size="3"
                aria-describedby={fieldHintId('backup-time')}
              />
            </FormField>

            <FormField
              label="Backup frequency (days)"
              htmlFor="backup-frequency-days"
              hint={settings.backup_frequency_days?.description || 'How often backups run (1=daily, 7=weekly, 30=monthly)'}
            >
              <TextField.Root
                id="backup-frequency-days"
                type="number"
                min="1"
                max="365"
                value={settings.backup_frequency_days?.value || SCHEDULE_DEFAULTS.backup_frequency_days}
                onChange={(e) => handleSettingChange('backup_frequency_days', e.target.value)}
                size="3"
                aria-describedby={fieldHintId('backup-frequency-days')}
              />
            </FormField>

            <FormField
              label="Backup retention (days)"
              htmlFor="backup-retention-days"
              {...(settings.backup_retention_days?.description ? { hint: settings.backup_retention_days.description } : {})}
            >
              <TextField.Root
                id="backup-retention-days"
                type="number"
                min="1"
                max="365"
                value={settings.backup_retention_days?.value || SCHEDULE_DEFAULTS.backup_retention_days}
                onChange={(e) => handleSettingChange('backup_retention_days', e.target.value)}
                size="3"
                {...(settings.backup_retention_days?.description ? { 'aria-describedby': fieldHintId('backup-retention-days') } : {})}
              />
            </FormField>
          </Grid>
        </Flex>
      )}
    </SettingsSection>
  );
};

export default BackupScheduleSection;
