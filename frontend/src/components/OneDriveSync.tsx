import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Box, Flex, Text, Button } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import {
  startOneDriveAuth,
  disconnectOneDrive,
  updateOneDriveSettings,
  testOneDriveConnection,
} from '../services/api';
import { useOneDriveStatusQuery } from '../hooks/queries';
import { logger } from '../utils/logger';
import { useConfirmation } from '../hooks/useConfirmation';
import ConfirmationDialog from './ConfirmationDialog';
import { ToggleField } from './FormSection';
import KeyValueList from './KeyValueList';
import Notice from './Notice';
import NuggetSpinner from './NuggetSpinner';
import OneDriveConfigForm from './OneDriveConfigForm';
import SettingsSection from './SettingsSection';
import StatusDot from './StatusDot';
import { SMALL_TEXT } from './templateStyles';

/** What the section says OneDrive is for, in each of its states. */
const ABOUT = 'Copies of your backups in Microsoft OneDrive, for secure off-site storage.';

const ONEDRIVE_FAILED = "OneDrive didn't connect. Check its settings and try again.";

interface OneDriveSyncProps {
  onUploadComplete?: () => void;
}

const OneDriveSync: React.FC<OneDriveSyncProps> = () => {
  const { confirmAsync, dialogProps } = useConfirmation();
  const statusQuery = useOneDriveStatusQuery();
  const status = statusQuery.data ?? null;
  const loading = statusQuery.isLoading;
  const { refetch: refetchStatus } = statusQuery;
  const loadStatus = () => { void refetchStatus(); };
  const [actionLoading, setActionLoading] = useState(false);
  // Reveals the app-registration form after initial setup, so the encrypted
  // client id / secret / redirect URI can be edited (e.g. rotate the secret)
  // without first disconnecting — which only clears tokens, not the config.
  const [showConfig, setShowConfig] = useState(false);

  // The OAuth callback's result, when it came back in this page's URL. Its `message` is
  // never shown: anyone can craft a link with one, so the toast says something
  // fixed and the detail goes to the log. Only those two parameters leave the URL, through
  // the router, so its history state stays.
  const [searchParams, setSearchParams] = useSearchParams();
  const oneDriveResult = searchParams.get('onedrive');
  // StrictMode runs the effect twice before the URL changes: say it once.
  const handledResult = useRef<string | null>(null);
  useEffect(() => {
    if (oneDriveResult !== 'success' && oneDriveResult !== 'error') return;
    const key = searchParams.toString();
    if (handledResult.current === key) return;
    handledResult.current = key;
    if (oneDriveResult === 'success') {
      toast.success('OneDrive connected successfully!');
      void refetchStatus();
    } else {
      logger.warn({ detail: searchParams.get('message') }, 'OneDrive connection failed');
      toast.error(ONEDRIVE_FAILED);
    }
    const rest = new URLSearchParams(searchParams);
    rest.delete('onedrive');
    rest.delete('message');
    setSearchParams(rest, { replace: true });
  }, [oneDriveResult, searchParams, setSearchParams, refetchStatus]);

  // The sign-in popup's listener and poll, ended when the page goes too.
  const endPopupWatch = useRef<(() => void) | null>(null);
  useEffect(() => () => endPopupWatch.current?.(), []);

  const handleConnect = async () => {
    try {
      setActionLoading(true);
      const { authUrl } = await startOneDriveAuth();
      
      // Open OAuth flow in new window
      const width = 600;
      const height = 700;
      const left = (window.screen.width - width) / 2;
      const top = (window.screen.height - height) / 2;
      
      const authWindow = window.open(
        authUrl,
        'OneDrive Authorization',
        `width=${width},height=${height},left=${left},top=${top},toolbar=no,menubar=no`
      );

      if (!authWindow) {
        toast.error('Popup blocked. Please allow popups for this site.');
        setActionLoading(false);
        return;
      }

      let settled = false;

      endPopupWatch.current?.();
      function stopWatching() {
        window.removeEventListener('message', onMessage);
        clearInterval(pollTimer);
        endPopupWatch.current = null;
      }
      function cleanup() {
        stopWatching();
        setActionLoading(false);
      }

      // The callback popup posts its result back to this window, then closes
      // itself. Handle that here so the toast + status refresh happen on the
      // main page (not inside the popup).
      function onMessage(event: MessageEvent) {
        if (event.origin !== window.location.origin) return;
        const data = event.data as { type?: string; status?: string; message?: string } | null;
        if (!data || data.type !== 'onedrive-auth') return;
        settled = true;
        try { authWindow!.close(); } catch { /* ignore */ }
        if (data.status === 'success') {
          toast.success('OneDrive connected successfully!');
          loadStatus();
        } else {
          logger.warn({ detail: data.message }, 'OneDrive connection failed');
          toast.error(ONEDRIVE_FAILED);
        }
        cleanup();
      }
      window.addEventListener('message', onMessage);

      // Backstop: if the popup is closed manually (or postMessage is blocked),
      // refresh status on close.
      const pollTimer = setInterval(() => {
        if (authWindow.closed) {
          cleanup();
          if (!settled) loadStatus();
        }
      }, 500);
      endPopupWatch.current = stopWatching;
    } catch (error) {
      logger.error({ err: error }, 'Failed to start OneDrive auth');
      toast.error('Failed to connect to OneDrive');
      setActionLoading(false);
    }
  };

  const handleDisconnect = async () => {
    const confirmed = await confirmAsync({
      title: 'Disconnect OneDrive',
      message: 'Are you sure you want to disconnect OneDrive? Automatic backup sync will be disabled. Your existing backups in OneDrive will not be deleted.',
      variant: 'warning',
      confirmText: 'Disconnect'
    });

    if (!confirmed) return;

    try {
      setActionLoading(true);
      await disconnectOneDrive();
      toast.success('OneDrive disconnected');
      await loadStatus();
    } catch (error) {
      logger.error({ err: error }, 'Failed to disconnect OneDrive');
      toast.error('Failed to disconnect OneDrive');
    } finally {
      setActionLoading(false);
    }
  };

  const handleAutoSyncToggle = async (enabled: boolean) => {
    try {
      await updateOneDriveSettings(enabled);
      toast.success(enabled ? 'Auto-sync enabled' : 'Auto-sync disabled');
      await loadStatus();
    } catch (error) {
      logger.error({ err: error }, 'Failed to update auto-sync setting');
      toast.error('Failed to update setting');
    }
  };

  const handleTestConnection = async () => {
    try {
      setActionLoading(true);
      const result = await testOneDriveConnection();
      toast.success(result.message);
    } catch (error) {
      logger.error({ err: error }, 'Failed to test OneDrive connection');
      toast.error('Connection test failed');
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <SettingsSection title="OneDrive" description={ABOUT}>
        <Flex align="center" gap="3" py="2">
          <NuggetSpinner size={24} />
          <Text color="gray" className={SMALL_TEXT}>
            Loading OneDrive status...
          </Text>
        </Flex>
      </SettingsSection>
    );
  }

  // OneDrive app registration not configured yet — show the settings form so it
  // can be entered in-app (stored encrypted in the DB) rather than via env vars.
  if (!status?.configured) {
    return (
      <SettingsSection title="OneDrive" description={ABOUT} headerAction={<StatusDot tone="gray">Not set up</StatusDot>}>
        <OneDriveConfigForm onSaved={loadStatus} />
      </SettingsSection>
    );
  }

  const editRegistration = (
    <Button size="3" variant="soft" color="gray" onClick={() => setShowConfig((v) => !v)} disabled={status.connected && actionLoading}>
      {showConfig ? 'Hide app registration' : 'Edit app registration'}
    </Button>
  );
  const registration = showConfig && (
    <OneDriveConfigForm onSaved={() => { setShowConfig(false); loadStatus(); }} />
  );

  // OneDrive configured but not connected
  if (!status?.connected) {
    return (
      <>
        <SettingsSection
          title="OneDrive"
          description={ABOUT}
          headerAction={<StatusDot tone="amber">Not connected</StatusDot>}
          actions={
            <>
              {editRegistration}
              {/* One primary button: while the registration is being edited, it is that form's Save. */}
              <Button
                size="3"
                onClick={() => void handleConnect()}
                disabled={actionLoading}
                loading={actionLoading}
                {...(showConfig ? { variant: 'soft' as const, color: 'gray' as const } : {})}
              >
                {actionLoading ? 'Connecting...' : 'Connect to OneDrive'}
              </Button>
            </>
          }
        >
          <Notice tone="info" title="What happens when you connect">
            All existing backups are uploaded to OneDrive, new backups sync automatically, and the files are stored in
            the /Backups/Nuggets/ folder.
          </Notice>
          {registration}
        </SettingsSection>
        <ConfirmationDialog {...dialogProps} />
      </>
    );
  }

  // OneDrive connected
  return (
    <>
      <SettingsSection
        title="OneDrive"
        description={ABOUT}
        headerAction={<StatusDot tone="green">Connected</StatusDot>}
        actionsStart={
          <Button size="3" variant="soft" color="red" onClick={() => void handleDisconnect()} disabled={actionLoading}>
            Disconnect
          </Button>
        }
        actions={
          <>
            {editRegistration}
            <Button size="3" variant="soft" color="gray" onClick={() => void handleTestConnection()} disabled={actionLoading}>
              Test connection
            </Button>
          </>
        }
      >
        <Box>
          <KeyValueList
            items={[
              ...(status.email ? [{ label: 'Account', value: status.email }] : []),
              { label: 'Folder', value: status.folderPath ?? '—' },
            ]}
          />
        </Box>
        <ToggleField
          label="Automatic backup sync"
          hint="Upload new backups to OneDrive automatically"
          checked={status.autoSyncEnabled ?? false}
          onCheckedChange={(enabled) => void handleAutoSyncToggle(enabled)}
        />
        {registration}
      </SettingsSection>
      <ConfirmationDialog {...dialogProps} />
    </>
  );
};

export default OneDriveSync;
