import React, { useState } from 'react';
import { Button, Link, Select, Text, TextField } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import { IMPORT_SETTING_KEYS, type SyncLog } from '@nuggets/shared';
import { logger } from '../utils/logger';
import { syncFailureMessage, syncOutcomeNotice } from '../utils/importSyncMessages';
import { useAuth } from '../contexts/AuthContext';
import { startImportScheduler, stopImportScheduler } from '../services/api';
import { toLedgerWording } from '../services/api/base';
import {
  useImportSettingsQuery,
  useImportStatusQuery,
  useImportUsersQuery,
  useLatestImportSyncQuery,
  useUpdateImportSettingsMutation,
  useRunManualSyncMutation,
  useTestImportConnectionMutation,
} from '../hooks/queries';
import PageLoader from '../components/PageLoader';
import SettingsPageHeader from '../components/SettingsPageHeader';
import SettingsSection from '../components/SettingsSection';
import FormSection, { FormField, ToggleField, fieldHintId } from '../components/FormSection';
import { fieldErrorProps } from '../components/forms/FieldError';
import StatBand, { Stat } from '../components/StatBand';
import Notice from '../components/Notice';
import BankConnectionTabs from '../components/BankConnectionTabs';
import OrgSimpleFinConnectionCard, { CONNECTION_SECTION_ID } from '../components/OrgSimpleFinConnectionCard';
import { useSeededState } from '../hooks/useSeededState';
import PageContainer, { PageStack } from '../components/PageContainer';
import { SMALL_TEXT } from '../components/templateStyles';
import { EMPTY_LIST } from '../utils/emptyList';
import type { ImportSettingDefinition } from '../services/api';
import { personName } from '../utils/personName';
import { apiErrorMessage } from '../utils/errors';

/**
 * When an instant is, short enough for the status band's figure: the time alone today
 * ("6:00 AM"), "Tomorrow 6:00 AM", "Yesterday 6:00 AM", else the day and the time
 * ("Nov 3, 6:00 AM", with its year when that isn't this one). Null for none, or one that
 * doesn't parse.
 */
function whenText(instant: string | null | undefined): string | null {
  if (!instant) return null;
  const then = new Date(instant);
  if (Number.isNaN(then.getTime())) return null;
  const time = then.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const now = new Date();
  const dayFromNow = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).toDateString();
  if (then.toDateString() === dayFromNow(0)) return time;
  if (then.toDateString() === dayFromNow(1)) return `Tomorrow ${time}`;
  if (then.toDateString() === dayFromNow(-1)) return `Yesterday ${time}`;
  const day = then.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(then.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
  return `${day}, ${time}`;
}

/** A setting's description from the server, which calls the ledger a tenant: in the UI's word. */
const about = (setting: { description?: string | null | undefined } | undefined): string | undefined =>
  setting?.description ? toLedgerWording(setting.description) : undefined;

/** A setting's description as a sentence: the server's end with or without a full stop. */
const sentence = (text: string): string => `${text.trim().replace(/\.$/, '')}.`;

/** What the newest sync did, for the line under its time: how it ended, and what it brought in. */
function latestSyncNote(sync: SyncLog): string {
  if (sync.sync_status === 'failed') return 'Failed: see Sync history';
  const imported = sync.transactions_imported ?? 0;
  const brought = `${imported.toLocaleString()} new transaction${imported === 1 ? '' : 's'}`;
  if (sync.sync_status === 'partial') return `${brought}, with problems`;
  if (sync.sync_status !== 'completed') return 'Running';
  return brought;
}

/** The settings being edited: the server's, and any changed here that it didn't list (only a value). */
type ImportSettings = Record<string, Partial<ImportSettingDefinition> & { value: string | null }>;

const ImportSettingsPage: React.FC = () => {
  // Any member of the ledger may open this page: its status, Sync Now and the sync
  // history are member routes. The SimpleFin connection is the organization's,
  // so only its admins (and deployment admins) see and manage it.
  const { orgRole, isDeploymentAdmin, activeOrganization } = useAuth();
  const canManage = orgRole === 'admin' || isDeploymentAdmin;
  const orgUuid = activeOrganization?.uuid;

  // Editable local copy of settings, seeded from the settings query below.

  const settingsQuery = useImportSettingsQuery();
  // An editable copy of the saved settings, taken again each time they load.
  const [settings, setSettings] = useSeededState<ImportSettings | null>(
    (current) => settingsQuery.data?.settings ?? current ?? null,
    [settingsQuery.data],
  );
  const statusQuery = useImportStatusQuery();
  // The newest sync of any kind, for the status band; the page works without it.
  const latestSyncQuery = useLatestImportSyncQuery({ meta: { suppressErrorToast: true } });
  // The ledger's import user is picked from the people with access to the ledger.
  const usersQuery = useImportUsersQuery({ enabled: canManage });

  const status = statusQuery.data ?? null;
  const users = usersQuery.data?.users ?? EMPTY_LIST;
  // Enabled in settings but no timer armed: the failure mode that looks like
  // "the job just isn't running" and logs nothing.
  const schedulerStalled = !!status?.scheduler?.enabled && !status?.scheduler?.running;
  const settingsLoading = settingsQuery.isLoading;
  const statusLoading = statusQuery.isLoading;

  const updateSettingsMutation = useUpdateImportSettingsMutation();
  const runManualSyncMutation = useRunManualSyncMutation();
  const testConnectionMutation = useTestImportConnectionMutation();
  const saving = updateSettingsMutation.isPending;
  const syncing = runManualSyncMutation.isPending;
  const testingConnection = testConnectionMutation.isPending;

  // Scheduler control states
  const [schedulerActionLoading, setSchedulerActionLoading] = useState(false);

  // Reload all data (both settings and status) via the React Query cache.
  const reloadAllData = async () => {
    await Promise.all([settingsQuery.refetch(), statusQuery.refetch()]);
  };

  /** Bring the Connection section, at the foot of the page, into view. */
  const goToConnection = () => {
    document.getElementById(CONNECTION_SECTION_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Second phase - reload just the connection status
  const loadStatusData = async () => {
    await statusQuery.refetch();
  };

  const handleSettingChange = (key: string, value: string) => {
    if (settings) {
      setSettings({
        ...settings,
        [key]: {
          ...settings[key],
          value
        }
      });
    }
  };

  const handleSaveSettings = async () => {
    if (!settings) return;

    try {
      // Only the editable keys that changed: the server rejects any other key (such as
      // IMPORT_PROVIDER), and an untouched value is left as stored.
      const saved: Partial<Record<string, ImportSettingDefinition>> = settingsQuery.data?.settings ?? {};
      const settingsToSave = IMPORT_SETTING_KEYS.reduce((acc, key) => {
        const value = settings[key]?.value;
        if (value !== undefined && value !== saved[key]?.value) acc[key] = value ?? '';
        return acc;
      }, {} as Record<string, string>);

      await updateSettingsMutation.mutateAsync(settingsToSave);

      toast.success('Settings saved successfully');
      await reloadAllData(); // Reload data and status
    } catch (error) {
      logger.error({ err: error }, 'Failed to save import settings');
      toast.error(apiErrorMessage(error, 'Failed to save settings'));
    }
  };

  const handleManualSync = async () => {
    try {
      const result = await runManualSyncMutation.mutateAsync([]);
      // A partial sync says what wasn't saved, rather than "completed successfully".
      const notice = syncOutcomeNotice(result, 'Manual sync completed successfully');
      if (notice.tone === 'success') toast.success(notice.text);
      else if (notice.tone === 'warning') toast(notice.text, { duration: 8000 });
      else toast.error(notice.text);
      await loadStatusData(); // Reload just the status
    } catch (error) {
      logger.error({ err: error }, 'Failed to run manual sync');
      // e.g. 409: a sync of this Ledger is already running.
      const message = syncFailureMessage(error, 'Manual sync failed');
      if (message) toast.error(message);
    }
  };

  const handleTestSync = async () => {
    try {
      const response = await testConnectionMutation.mutateAsync();

      if (response.success) {
        const preview = response.preview;
        toast.success(
          `Connection test successful! Found ${preview.accountCount} accounts with ${preview.accounts.reduce((sum, acc) => sum + acc.transactionCount, 0)} transactions.`
        );
      } else {
        toast.error('Connection test failed');
      }
    } catch (error) {
      logger.error({ err: error }, 'Failed to test SimpleFin connection');
      toast.error('Connection test failed');
    }
  };

  // Toggle automatic import.
  //
  // The start/stop endpoints persist `import_enabled` themselves, so this no
  // longer stages a local settings change that a separate Save had to commit.
  // That split is what let the stored setting say 'false' while the scheduler
  // looked enabled: every scheduled run then returned early inside
  // runAutomaticSync, writing neither a sync-log row nor an error.
  const handleToggleAutomaticImport = async (isEnabling: boolean) => {
    try {
      setSchedulerActionLoading(true);

      const response = isEnabling
        ? await startImportScheduler()
        : await stopImportScheduler();

      if (response.success) {
        toast.success(
          isEnabling
            ? 'Automatic import enabled and scheduler started'
            : 'Automatic import disabled and scheduler stopped'
        );
      } else {
        toast.error(`Failed to ${isEnabling ? 'start' : 'stop'} the scheduler`);
      }

      // Re-read both settings and status so the switch reflects what was stored.
      await reloadAllData();
    } catch (error) {
      logger.error({ err: error }, 'Failed to toggle automatic import');
      toast.error('Failed to update automatic import');
    } finally {
      setSchedulerActionLoading(false);
    }
  };


  const header = (
    <SettingsPageHeader
      eyebrow="Settings · Bank connection"
      title="Bank connection"
      subtitle="SimpleFin keeps your accounts in sync."
    />
  );

  // Only show full page loader if we don't have settings yet
  if (settingsLoading && !settings) {
    return (
      <PageContainer width="form">
        {header}
        <PageStack>
          <BankConnectionTabs />
          <PageLoader label="Loading import settings..." />
        </PageStack>
      </PageContainer>
    );
  }

  const manualSyncAllowed = settings?.import_manual_sync_enabled?.value === 'true';
  const importUserMissing = !settings?.import_user_id?.value;
  // The frequency as saved, which is what the schedule runs on (not an unsaved edit).
  const savedFrequency = settingsQuery.data?.settings.import_sync_frequency?.value ?? status?.settings.import_sync_frequency ?? null;
  const frequencyWord = savedFrequency === 'weekly' ? 'Weekly' : savedFrequency === 'daily' ? 'Daily' : null;

  // The newest sync of any kind (the sync history's first row); the last automatic one, when
  // that is another, is said under the schedule.
  const latestSync = latestSyncQuery.data ?? null;
  const latestSyncWhen = whenText(latestSync?.sync_end_time ?? latestSync?.sync_start_time ?? latestSync?.created_at);
  const lastAutomaticWhen = whenText(status?.scheduler.lastAutomaticSync);

  const syncNowButton = manualSyncAllowed && (
    <Button
      size="3"
      {...(canManage ? { variant: 'soft' as const, color: 'gray' as const } : {})}
      onClick={() => void handleManualSync()}
      loading={syncing}
      disabled={statusLoading || !status?.connected}
    >
      Sync now
    </Button>
  );

  // POST /api/import/test-sync is the organization admins'.
  const testConnectionButton = (
    <Button size="3" variant="soft" color="gray" onClick={() => void handleTestSync()} loading={testingConnection} disabled={statusLoading}>
      Test connection
    </Button>
  );

  return (
    <PageContainer width="form">
      {header}
      <PageStack>
        <BankConnectionTabs />

        <StatBand label="Bank connection status">
          {statusLoading ? (
            <Stat label="Status" value="Checking…" note="Asking SimpleFin" />
          ) : status?.connected ? (
            <Stat label="Status" value="Connected" tone="green" note="Organization-wide SimpleFin" />
          ) : (
            // One word for both: `configured` is true with no connection saved too, so it can't
            // tell "never set up" from "stopped answering".
            <Stat
              label="Status"
              value="Offline"
              tone="red"
              note={status?.configured ? 'No working SimpleFin connection' : 'The connection couldn’t be checked'}
            />
          )}

          {latestSync && latestSyncWhen ? (
            <Stat
              label="Last sync"
              value={latestSyncWhen}
              note={latestSyncNote(latestSync)}
              {...(latestSync.sync_status === 'failed' ? { noteTone: 'red' as const } : latestSync.sync_status === 'partial' ? { noteTone: 'amber' as const } : {})}
            />
          ) : lastAutomaticWhen ? (
            <Stat label="Last sync" value={lastAutomaticWhen} note="Automatic" />
          ) : (
            <Stat label="Last sync" value={latestSyncQuery.isLoading ? '…' : 'Never'} note={latestSyncQuery.isLoading ? undefined : 'No sync has run yet'} />
          )}

          {statusLoading ? (
            <Stat label="Next sync" value="…" />
          ) : schedulerStalled ? (
            <Stat label="Next sync" value="Not scheduled" tone="red" note="The import scheduler isn’t running" />
          ) : !status?.scheduler.enabled ? (
            <Stat label="Next sync" value="Off" note="Automatic import is off" />
          ) : (
            <Stat label="Next sync" value={whenText(status.scheduler.nextSyncTime) ?? 'Scheduled'} note={frequencyWord ?? 'Automatic import is on'} />
          )}
        </StatBand>

        {/* Enabled but nothing armed means no import will ever run, and
            nothing is logged when it silently doesn't. Say so. */}
        {!statusLoading && schedulerStalled && (
          <Notice tone="danger" title="Nothing will import">
            Automatic import is on for this Ledger, but the import scheduler isn&apos;t running, so
            nothing will import.
            {canManage
              ? ' Toggle it off and back on to start the scheduler.'
              : ' An organization admin can turn it off and back on to start the scheduler.'}
          </Notice>
        )}

        {/* The connection is at the foot of the page: lead an admin to it while there is none that works. */}
        {canManage && !statusLoading && status && !status.connected && (
          <Notice tone="warn" title="No working bank connection">
            Nothing imports until SimpleFin answers. Paste a setup token under Connection, or test the one saved.{' '}
            {orgUuid && (
              <Link
                href={`#${CONNECTION_SECTION_ID}`}
                underline="always"
                onClick={(event) => {
                  event.preventDefault();
                  goToConnection();
                }}
              >
                Go to Connection
              </Link>
            )}
          </Notice>
        )}

        {/* A member (sent here by an account's Reconnect pill) is told who manages the connection. */}
        {!canManage && (
          <Notice tone="neutral" title="Managed by your organization">
            The bank connection is the organization&apos;s, so an organization admin connects it, and
            reconnects it when the bank asks. Ask one of its admins.
          </Notice>
        )}

        {settingsQuery.isError && !settings && (
          <Notice tone="danger" title="The import settings couldn’t be loaded">
            <Button size="1" variant="ghost" color="red" onClick={() => void settingsQuery.refetch()}>
              Try again
            </Button>
          </Notice>
        )}

        {/* This Ledger's own schedule and import settings, which the organization's admins set. */}
        {canManage && settings && (
          <>
            <SettingsSection title="Schedule">
              <FormSection>
                <ToggleField
                  id="import-enabled"
                  label="Automatic import"
                  hint={`${sentence(about(settings.import_enabled) ?? 'Import this ledger’s bank transactions automatically on the schedule below')} Applies at once.`}
                  checked={settings.import_enabled?.value === 'true'}
                  onCheckedChange={(checked) => void handleToggleAutomaticImport(checked)}
                  disabled={schedulerActionLoading}
                />

                <FormField label="Sync time" htmlFor="import-sync-time" hint={about(settings.import_sync_time)}>
                  <TextField.Root
                    id="import-sync-time"
                    type="time"
                    value={settings.import_sync_time?.value || '02:00'}
                    onChange={(e) => handleSettingChange('import_sync_time', e.target.value)}
                    size="3"
                    {...fieldErrorProps('import-sync-time', undefined, settings.import_sync_time?.description ? fieldHintId('import-sync-time') : undefined)}
                  />
                </FormField>

                <FormField label="Frequency" htmlFor="import-sync-frequency" hint={about(settings.import_sync_frequency)}>
                  <Select.Root
                    value={settings.import_sync_frequency?.value || 'daily'}
                    onValueChange={(value) => handleSettingChange('import_sync_frequency', value)}
                    size="3"
                  >
                    <Select.Trigger id="import-sync-frequency" />
                    <Select.Content>
                      <Select.Item value="daily">Daily</Select.Item>
                      <Select.Item value="weekly">Weekly</Select.Item>
                    </Select.Content>
                  </Select.Root>
                </FormField>

                <FormField
                  label="History to import (days)"
                  htmlFor="import-history-days"
                  hint={about(settings.import_days_back) || 'How many days of history each import asks the bank for: 1 to 180. Leave empty for all the history the bank has.'}
                >
                  <TextField.Root
                    id="import-history-days"
                    type="number"
                    min="1"
                    max="180"
                    value={settings.import_days_back?.value || ''}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (value === '' || (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 180)) {
                        handleSettingChange('import_days_back', value);
                      }
                    }}
                    placeholder="All the bank has"
                    size="3"
                    {...fieldErrorProps('import-history-days', undefined, fieldHintId('import-history-days'))}
                  />
                </FormField>
              </FormSection>
              {lastAutomaticWhen && (
                <Text as="p" color="gray" className={SMALL_TEXT}>
                  Last automatic import: {lastAutomaticWhen}
                </Text>
              )}
            </SettingsSection>

            <SettingsSection
              title="Who imported transactions belong to"
              actions={
                <>
                  {syncNowButton}
                  <Button size="3" onClick={() => void handleSaveSettings()} loading={saving}>
                    Save
                  </Button>
                </>
              }
            >
              <FormSection>
                <FormField
                  label="Import user"
                  htmlFor="import-user"
                  hint={`${sentence(about(settings.import_user_id) ?? 'The person recorded as having made what the automatic import writes')} Budget periods are created automatically only when this is set.`}
                >
                  <Select.Root
                    value={settings.import_user_id?.value || 'null'}
                    onValueChange={(value) => handleSettingChange('import_user_id', value === 'null' ? '' : value)}
                    size="3"
                  >
                    <Select.Trigger id="import-user" placeholder="Select a user for import operations" />
                    <Select.Content>
                      <Select.Item value="null">Select a user for import operations</Select.Item>
                      {users.map(user => (
                        <Select.Item key={user.id} value={user.id.toString()}>
                          {personName(user, user.email)} ({user.email})
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Root>
                </FormField>

                <ToggleField
                  id="import-manual-sync"
                  label="Allow manual sync"
                  hint={about(settings.import_manual_sync_enabled) ?? 'Show the manual sync controls on this page'}
                  checked={manualSyncAllowed}
                  onCheckedChange={(checked) => handleSettingChange('import_manual_sync_enabled', checked ? 'true' : 'false')}
                />
              </FormSection>
              {importUserMissing && (
                <Notice tone="warn">
                  Budget period auto-creation is disabled until an import user is selected.
                </Notice>
              )}
            </SettingsSection>
          </>
        )}

        {/* A member's Sync now: the schedule above is the admins', the sync is anyone's. */}
        {!canManage && manualSyncAllowed && (
          <SettingsSection
            title="Sync now"
            description="Bring in new transactions and balances from the bank now, without waiting for the next automatic import."
            actions={syncNowButton}
          />
        )}

        {/* The organization-wide SimpleFin connection, shared by accounts across all the
            org's ledgers: its admins manage it, last on the page. */}
        {canManage &&
          (orgUuid ? (
            <OrgSimpleFinConnectionCard orgUuid={orgUuid} extraActions={testConnectionButton} />
          ) : (
            <SettingsSection
              title="Connection"
              description="The bank connection belongs to an organization. Choose a ledger of the organization to manage it."
              actions={testConnectionButton}
            />
          ))}
      </PageStack>
    </PageContainer>
  );
};

export default ImportSettingsPage;
