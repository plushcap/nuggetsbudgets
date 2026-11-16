import React, { useState } from 'react';
import { toast } from 'react-hot-toast';
import { NOTIFICATION_SETTING_KEYS, notificationStatus, type NotificationSettingsMap } from '@nuggets/shared';
import { Badge, Button, DropdownMenu, Flex, IconButton, SegmentedControl, Table, Text, TextField, Tooltip } from '@radix-ui/themes';
import { MoreHorizontal } from 'lucide-react';
import { logger } from '../utils/logger';
import { formatInstantDate } from '../utils/dateUtils';
import { useAuth } from '../contexts/AuthContext';
import {
  useNotificationStatusQuery,
  useNotificationSettingsQuery,
  useNotificationHistoryQuery,
  useUpdateNotificationSettingsMutation,
  useNotificationSchedulerMutation,
  useClearNotificationHistoryMutation,
  useSendTestNotificationMutation,
  useRetryNotificationMutation,
} from '../hooks/queries';
import SettingsPageHeader from '../components/SettingsPageHeader';
import SettingsSection from '../components/SettingsSection';
import FormSection, { FormField, fieldHintId } from '../components/FormSection';
import { fieldErrorProps } from '../components/forms/FieldError';
import StatBand, { Stat } from '../components/StatBand';
import StatusDot, { type StatusTone } from '../components/StatusDot';
import TableCard, { ActionsCell, ActionsHeaderCell, TableRow } from '../components/TableCard';
import SharedPagination from '../components/SharedPagination';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import PageLoader from '../components/PageLoader';
import ConfirmationDialog from '../components/ConfirmationDialog';
import { REFUSAL } from '../components/settingsAccess';
import { SMALL_TEXT } from '../components/templateStyles';
import { useConfirmation } from '../hooks/useConfirmation';
import { useSeededState } from '../hooks/useSeededState';
import PageContainer, { PageStack } from '../components/PageContainer';
import { EMPTY_LIST } from '../utils/emptyList';
import { apiErrorMessage } from '../utils/errors';

/** The two sample emails a test can send. */
type TestTemplate = 'transaction-review' | 'budget-overspending';

/** An email's status as a colour: gone, failed, on its way, or waiting. */
const STATUS_TONE: Record<string, StatusTone> = { sent: 'green', failed: 'red', processing: 'blue', pending: 'amber' };

/** What a scheduler action did, for its toast ("stop" + "ed" is not a word). */
const SCHEDULER_DONE = { start: 'started', stop: 'stopped', restart: 'restarted' } as const;

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
/** A stored status as a word ("Sent"); none is "Unknown". */
const statusWord = (status: string | null): string => (status ? capitalize(status) : 'Unknown');
/** A notification's kind as words: "budget_item" is "Budget item". */
const typeWord = (type: string): string => capitalize(type.replace(/[_-]/g, ' '));

/** The settings being edited: the server's, and any changed here that it didn't list (only a value). */
type NotificationSettings = Record<string, Partial<NotificationSettingsMap[string]> & { value: string | null }>;

const NotificationSettingsPage: React.FC = () => {
  // SMTP, the scheduler and the test email are deployment-wide: the API refuses
  // anyone but a deployment admin, so don't ask it for anyone else.
  const { isDeploymentAdmin, activeTenant } = useAuth();
  // The history is the active ledger's (/api/notifications/history): with none chosen, a
  // deployment admin still sets up email, and the page leaves the history out.
  const hasLedger = !!activeTenant;
  // Editable settings copy (seeded from the query below).
  // SMTP password is write-only: never fetched, only sent when the user types a new one.
  const [smtpPassword, setSmtpPassword] = useState('');
  const [testRecipient, setTestRecipient] = useState('');
  const [testTemplateType, setTestTemplateType] = useState<TestTemplate>('transaction-review');
  const [historyPage, setHistoryPage] = useState(1);

  const statusQuery = useNotificationStatusQuery({ enabled: isDeploymentAdmin });
  const status = statusQuery.data ?? null;
  const statusLoading = statusQuery.isLoading;
  const settingsQuery = useNotificationSettingsQuery({ enabled: isDeploymentAdmin });
  // An editable copy of the saved settings, taken again each time they load.
  const [settings, setSettings] = useSeededState<NotificationSettings | null>(
    (current) => settingsQuery.data?.settings ?? current ?? null,
    [settingsQuery.data],
  );
  const settingsLoading = settingsQuery.isLoading;
  const historyQuery = useNotificationHistoryQuery(historyPage, { enabled: isDeploymentAdmin && hasLedger });
  const history = historyQuery.data?.notifications ?? EMPTY_LIST;
  const historyTotalPages = historyQuery.data?.pagination.totalPages ?? 1;
  const historyLoading = historyQuery.isLoading;

  const updateSettingsMutation = useUpdateNotificationSettingsMutation();
  const schedulerMutation = useNotificationSchedulerMutation();
  const clearHistoryMutation = useClearNotificationHistoryMutation();
  const sendTestMutation = useSendTestNotificationMutation();
  const retryMutation = useRetryNotificationMutation();
  const saving = updateSettingsMutation.isPending;
  const schedulerActionLoading = schedulerMutation.isPending;
  const deletingHistory = clearHistoryMutation.isPending;
  const sendingTest = sendTestMutation.isPending;

  const { confirmAsync, dialogProps } = useConfirmation();

  const deleteHistory = async () => {
    const confirmed = await confirmAsync({
      title: 'Clear notification history',
      message: 'Are you sure you want to delete all notification history? This action cannot be undone.',
      variant: 'danger',
      confirmText: 'Clear All',
    });
    if (!confirmed) {
      return;
    }
    try {
      const data = await clearHistoryMutation.mutateAsync();
      toast.success(data.message || 'Notification history cleared successfully');
      setHistoryPage(1);
    } catch (error) {
      logger.error({ err: error }, 'Failed to delete notification history');
      toast.error('Failed to delete notification history');
    }
  };

  const handleSaveSettings = async () => {
    if (!settings) return;

    try {
      // Only the editable keys that changed: the server rejects any other key (such as
      // the scheduler's last-run times), and an untouched value is left as stored.
      const saved = settingsQuery.data?.settings ?? {};
      const settingsToUpdate: Record<string, string> = {};
      for (const key of NOTIFICATION_SETTING_KEYS) {
        const value = settings[key]?.value;
        if (value !== undefined && value !== saved[key]?.value) settingsToUpdate[key] = value ?? '';
      }

      // Only send the SMTP password when the user actually entered a new one;
      // an empty field leaves the stored password untouched.
      if (smtpPassword.trim() !== '') {
        settingsToUpdate.notification_smtp_password = smtpPassword;
      }

      await updateSettingsMutation.mutateAsync(settingsToUpdate);
      setSmtpPassword('');
      toast.success('Settings saved successfully');
    } catch (error) {
      logger.error({ err: error }, 'Failed to save notification settings');
      toast.error(apiErrorMessage(error, 'Failed to save settings'));
    }
  };

  const handleSchedulerAction = async (action: 'start' | 'stop' | 'restart') => {
    try {
      await schedulerMutation.mutateAsync(action);
      toast.success(`Notification scheduler ${SCHEDULER_DONE[action]} successfully`);
    } catch (error) {
      logger.error({ err: error, action }, 'Failed to perform scheduler action');
      toast.error(`Failed to ${action} scheduler`);
    }
  };

  const handleSendTest = async () => {
    if (!testRecipient) {
      toast.error('Please enter a recipient email address');
      return;
    }

    try {
      await sendTestMutation.mutateAsync({ recipient: testRecipient, templateType: testTemplateType });
      toast.success(`Test email sent to ${testRecipient}`);
      setTestRecipient('');
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      logger.error({ err: error }, 'Failed to send test email');
      toast.error(message || 'Failed to send test email');
    }
  };

  /** Send a failed email again, and say how that went: sent, left for the queue, or failed again (and why). */
  const handleRetry = async (uuid: string) => {
    try {
      const result = await retryMutation.mutateAsync(uuid);
      if (result.sent) toast.success('Sent again');
      else if (result.status === notificationStatus.enum.failed) toast.error(result.message);
      else toast(result.message, { duration: 8000 });
    } catch (error) {
      logger.error({ err: error }, 'Failed to retry a notification');
      toast.error(apiErrorMessage(error, 'The email could not be retried'));
    }
  };

  const handlePreviewTemplate = (templateType: string) => {
    // Session cookie will be sent automatically
    window.open(
      `/api/admin/notifications/preview/${encodeURIComponent(templateType)}`,
      '_blank'
    );
  };

  const handleUpdateSettingValue = (key: string, value: string) => {
    if (!settings) return;

    setSettings({
      ...settings,
      [key]: {
        ...settings[key],
        value
      }
    });
  };

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · Deployment"
      title="Email delivery"
      subtitle="How Nuggets sends email: SMTP server, queue and tests."
    />
  );

  if (!isDeploymentAdmin) {
    return (
      <PageContainer width="form">
        {header}
        <Notice tone="neutral" title={REFUSAL.deploymentAdmin.heading}>
          {REFUSAL.deploymentAdmin.text('Email delivery')}
        </Notice>
      </PageContainer>
    );
  }

  if (statusLoading || settingsLoading) {
    return (
      <PageContainer width="form">
        {header}
        <PageLoader label="Loading email delivery..." />
      </PageContainer>
    );
  }

  // The host as saved (not an unsaved edit): what the status band says email goes through.
  const savedHost = settingsQuery.data?.settings.notification_smtp_host?.value || null;
  const passwordConfigured = settingsQuery.data?.passwordConfigured ?? false;
  const historyTotal = historyQuery.data?.pagination.totalCount ?? history.length;
  const historyPageSize = historyQuery.data?.pagination.limit ?? 20;
  // The deployment's notifications turned off: the queue sends nothing, and a retry is refused.
  const notificationsOff = status !== null && !status.enabled;

  /** One SMTP text setting: its label, the field, and the server's line about it. */
  const settingField = (key: string, id: string, label: string, placeholder: string, extra: { type?: 'email' | 'number'; span?: 'full' } = {}) => {
    const description = settings?.[key]?.description;
    return (
      <FormField label={label} htmlFor={id} hint={description} {...(extra.span ? { span: extra.span } : {})}>
        <TextField.Root
          id={id}
          size="3"
          {...(extra.type ? { type: extra.type } : {})}
          value={settings?.[key]?.value || ''}
          onChange={(e) => handleUpdateSettingValue(key, e.target.value)}
          placeholder={placeholder}
          {...fieldErrorProps(id, undefined, description ? fieldHintId(id) : undefined)}
        />
      </FormField>
    );
  };

  return (
    <PageContainer width="form">
      {header}
      <PageStack>
        {status && (
          <StatBand label="Email delivery status">
            {!status.configured ? (
              <Stat label="Status" value="Not set up" tone="amber" note="Needs a host, username and password" />
            ) : status.scheduler.running ? (
              <Stat label="Status" value="Sending" tone="green" note={savedHost ?? 'SMTP'} />
            ) : (
              <Stat label="Status" value="Stopped" tone="red" note="The scheduler isn’t running" />
            )}
            <Stat
              label="Queued"
              value={status.queue.pending.toLocaleString()}
              note={
                status.queue.processing > 0
                  ? `${status.queue.processing.toLocaleString()} sending now`
                  : status.queue.pending === 0
                    ? 'Nothing waiting'
                    : 'Waiting to send'
              }
            />
            <Stat
              label="Failed (7 days)"
              value={status.queue.failed.toLocaleString()}
              {...(status.queue.failed > 0 ? { tone: 'red' as const } : {})}
              note={`${status.queue.sent.toLocaleString()} sent in the same week`}
            />
          </StatBand>
        )}

        {settings && (
          <SettingsSection
            title="SMTP server"
            description="The server Nuggets sends email through. The password is encrypted before it is stored, and is never shown again after you save it."
            actions={
              <Button size="3" onClick={() => void handleSaveSettings()} disabled={saving} loading={saving}>
                Save
              </Button>
            }
          >
            <FormSection>
              {settingField('notification_smtp_host', 'notification-smtp-host', 'Host', 'smtp.example.com')}
              {settingField('notification_smtp_port', 'notification-smtp-port', 'Port', '587', { type: 'number' })}
              {settingField('notification_smtp_username', 'notification-smtp-username', 'Username', 'you@example.com')}
              <FormField
                label="Password"
                htmlFor="notification-smtp-password"
                hint={passwordConfigured ? 'A password is set. Leave blank to keep it.' : 'No password is set yet.'}
              >
                {/* Write-only: the stored password is never fetched, so the field starts empty. */}
                <TextField.Root
                  id="notification-smtp-password"
                  size="3"
                  type="password"
                  value={smtpPassword}
                  onChange={(e) => setSmtpPassword(e.target.value)}
                  placeholder={passwordConfigured ? '••••••••' : 'Enter the SMTP password'}
                  autoComplete="new-password"
                  {...fieldErrorProps('notification-smtp-password', undefined, fieldHintId('notification-smtp-password'))}
                />
              </FormField>
              {settingField('notification_email_from_address', 'notification-from-email-address', 'From address', 'notifications@yourdomain.com', { type: 'email' })}
              {settingField('notification_email_from_name', 'notification-from-name', 'From name', 'Nuggets')}
              {settingField('notification_logo_url', 'notification-logo-url-optional', 'Logo URL (optional)', 'https://...', { span: 'full' })}
            </FormSection>
          </SettingsSection>
        )}

        <SettingsSection
          title="Send a test"
          actions={
            <>
              <Button size="3" variant="soft" color="gray" onClick={() => handlePreviewTemplate(testTemplateType)}>
                Preview
              </Button>
              <Button size="3" onClick={() => void handleSendTest()} disabled={sendingTest || !testRecipient} loading={sendingTest}>
                Send test
              </Button>
            </>
          }
        >
          <FormSection>
            <FormField label="Recipient" htmlFor="notification-recipient-email">
              <TextField.Root
                id="notification-recipient-email"
                size="3"
                type="email"
                value={testRecipient}
                onChange={(e) => setTestRecipient(e.target.value)}
                placeholder="test@example.com"
              />
            </FormField>
            <FormField label="Template" htmlFor="notification-template" labelId="notification-template-label" span="full">
              <Flex>
                <SegmentedControl.Root
                  id="notification-template"
                  size="3"
                  aria-labelledby="notification-template-label"
                  value={testTemplateType}
                  onValueChange={(value) => setTestTemplateType(value as TestTemplate)}
                >
                  <SegmentedControl.Item value="transaction-review">Transaction review</SegmentedControl.Item>
                  <SegmentedControl.Item value="budget-overspending">Budget alert</SegmentedControl.Item>
                </SegmentedControl.Root>
              </Flex>
            </FormField>
          </FormSection>
        </SettingsSection>

        {status && (
          <SettingsSection
            title="Scheduler"
            description="Checks each ledger’s notification rules and sends what is queued."
            headerAction={
              <StatusDot tone={status.scheduler.running ? 'green' : 'gray'}>{status.scheduler.running ? 'Running' : 'Stopped'}</StatusDot>
            }
            actions={
              <>
                <Button
                  size="3"
                  variant="soft"
                  color="gray"
                  onClick={() => void handleSchedulerAction('start')}
                  disabled={status.scheduler.running || schedulerActionLoading}
                >
                  Start
                </Button>
                <Button
                  size="3"
                  variant="soft"
                  color="gray"
                  onClick={() => void handleSchedulerAction('stop')}
                  disabled={!status.scheduler.running || schedulerActionLoading}
                >
                  Stop
                </Button>
                <Button size="3" variant="soft" color="gray" onClick={() => void handleSchedulerAction('restart')} disabled={schedulerActionLoading}>
                  Restart
                </Button>
              </>
            }
          />
        )}

        {/* The history is the active ledger's */}
        {hasLedger && (
          <TableCard
            title="Recent emails"
            note="This ledger’s"
            actions={
              <>
                <Button size="2" variant="soft" color="gray" onClick={() => void historyQuery.refetch()} disabled={historyLoading}>
                  Refresh
                </Button>
                <Button
                  size="2"
                  variant="soft"
                  color="red"
                  onClick={() => void deleteHistory()}
                  disabled={deletingHistory || historyLoading || history.length === 0}
                  loading={deletingHistory}
                >
                  Clear all
                </Button>
              </>
            }
            empty={
              historyLoading ? (
                <PageLoader label="Loading history..." size={24} minHeight="8rem" />
              ) : history.length === 0 ? (
                <EmptyState bare compact title="No emails yet" description="Notifications queued or sent to this ledger’s members are listed here." />
              ) : undefined
            }
            footer={
              historyTotalPages > 1 ? (
                <SharedPagination
                  variant="footer"
                  currentPage={historyPage}
                  totalPages={historyTotalPages}
                  totalItems={historyTotal}
                  itemsPerPage={historyPageSize}
                  onPageChange={setHistoryPage}
                  itemLabel="emails"
                />
              ) : undefined
            }
          >
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell>User</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Type</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>Status</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell>When</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell justify="end">Retries</Table.ColumnHeaderCell>
                <ActionsHeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {history.map((item) => (
                <TableRow key={item.id}>
                  <Table.RowHeaderCell>
                    <Flex direction="column">
                      <Text size="2" weight="medium">{item.user_name || item.user_email}</Text>
                      <Text color="gray" className={SMALL_TEXT}>{item.user_email}</Text>
                    </Flex>
                  </Table.RowHeaderCell>
                  <Table.Cell>
                    <Badge color="gray">{typeWord(item.notification_type)}</Badge>
                  </Table.Cell>
                  <Table.Cell>
                    <Flex direction="column" gap="1" maxWidth="280px">
                      <StatusDot tone={STATUS_TONE[item.status ?? ''] ?? 'gray'}>{statusWord(item.status)}</StatusDot>
                      {/* Why it hasn't gone: waiting for email to be set up, or why it failed. */}
                      {item.error_message && (item.status === notificationStatus.enum.pending || item.status === notificationStatus.enum.failed) && (
                        <Text as="p" size="1" color="gray">{item.error_message}</Text>
                      )}
                    </Flex>
                  </Table.Cell>
                  <Table.Cell>
                    <Tooltip content={new Date(item.created_at).toLocaleString()}>
                      <Text size="2" color="gray">
                        {formatInstantDate(item.created_at, undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                      </Text>
                    </Tooltip>
                  </Table.Cell>
                  <Table.Cell justify="end">{item.retry_count ?? 0}</Table.Cell>
                  <ActionsCell>
                    {/* A failed email can be sent again; the others have nothing to do. */}
                    {item.status === notificationStatus.enum.failed && (
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger>
                          <IconButton variant="ghost" color="gray" aria-label={`More for the email to ${item.user_name || item.user_email}`}>
                            <MoreHorizontal size={16} />
                          </IconButton>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Content align="end">
                          {/* The queue sends nothing while notifications are off, so a retry wouldn't either. */}
                          {notificationsOff && <DropdownMenu.Label>Notifications are off for this deployment</DropdownMenu.Label>}
                          <DropdownMenu.Item
                            disabled={notificationsOff || (retryMutation.isPending && retryMutation.variables === item.uuid)}
                            onSelect={() => void handleRetry(item.uuid)}
                          >
                            Retry
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Root>
                    )}
                  </ActionsCell>
                </TableRow>
              ))}
            </Table.Body>
          </TableCard>
        )}
      </PageStack>

      <ConfirmationDialog {...dialogProps} />
    </PageContainer>
  );
};

export default NotificationSettingsPage;
