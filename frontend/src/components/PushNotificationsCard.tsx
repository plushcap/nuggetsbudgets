import React, { useEffect, useState } from 'react';
import { Button, Flex, Text } from '@radix-ui/themes';
import { toast } from 'react-hot-toast';
import { useAuth } from '../contexts/AuthContext';
import { usePushDeviceCountQuery, useSendTestPushMutation } from '../hooks/queries/push';
import { disablePush, enablePush, getPushState, type PushState } from '../utils/pushNotifications';
import { logger } from '../utils/logger';
import FormSection, { ToggleField } from './FormSection';
import Notice from './Notice';

const UNAVAILABLE: Partial<Record<PushState, string>> = {
  unsupported: "This browser can't show Nuggets notifications.",
  insecure: 'Notifications need Nuggets to be opened over HTTPS.',
  'install-first':
    'On iPhone and iPad, add Nuggets to your Home Screen first (Share, then Add to Home Screen), open it from there, and turn notifications on in that app.',
  denied:
    "Notifications are blocked for Nuggets in this browser's site settings. Allow them there, then come back to turn them on.",
};

/**
 * Turns push notifications on or off for the browser or installed app the
 * person is using now. Which notifications come this way is chosen per rule
 * in the group under it. A group of the profile's "Notifications for you" section: it
 * draws no card of its own.
 */
export const PushNotificationsCard: React.FC = () => {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const { user } = useAuth();
  const deviceCount = usePushDeviceCountQuery();
  const testMutation = useSendTestPushMutation();

  useEffect(() => {
    getPushState()
      .then(setState)
      .catch((err) => {
        logger.warn({ err }, 'Could not read the push notification state');
        setState('unsupported');
      });
  }, []);

  const handleToggle = async (on: boolean) => {
    if (!user) return;
    setBusy(true);
    try {
      if (on) {
        const next = await enablePush(user.uuid);
        setState(next);
        if (next === 'enabled') toast.success('Notifications are on for this device');
      } else {
        await disablePush(user.uuid);
        setState('disabled');
        toast.success('Notifications are off for this device');
      }
      await deviceCount.refetch();
    } catch (err) {
      logger.error({ err }, 'Failed to change push notifications');
      toast.error('Could not change notifications for this device');
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    try {
      const result = await testMutation.mutateAsync();
      if (result.sent > 0) {
        toast.success(`Test sent to ${result.sent} device${result.sent === 1 ? '' : 's'}`);
      } else {
        toast.error('No device accepted the test notification');
      }
    } catch (err) {
      logger.error({ err }, 'Failed to send test push');
      toast.error('Could not send a test notification');
    }
  };

  const unavailable = state ? UNAVAILABLE[state] : undefined;
  const devices = deviceCount.data?.count ?? 0;

  return (
    <FormSection title="This device" columns={1}>
      {unavailable ? (
        <Notice tone="neutral">{unavailable}</Notice>
      ) : (
        <ToggleField
          label="Push on this device"
          hint="Get your notifications here, even when Nuggets isn't open. Turn this on separately on each phone or computer you use."
          checked={state === 'enabled'}
          disabled={state === null || busy}
          onCheckedChange={(checked) => void handleToggle(checked)}
        />
      )}

      {devices > 0 && (
        <Flex align="center" justify="between" gap="3" wrap="wrap">
          <Text size="2" color="gray">
            On for {devices} device{devices === 1 ? '' : 's'}.
          </Text>
          <Button size="2" variant="soft" color="gray" onClick={() => void handleTest()} loading={testMutation.isPending}>
            Send a test
          </Button>
        </Flex>
      )}
    </FormSection>
  );
};
