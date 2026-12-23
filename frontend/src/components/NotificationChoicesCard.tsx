import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Button, Checkbox, Flex, Link, Text } from '@radix-ui/themes';
import { sendsBy, type NotificationPreference, type NotificationRuleKind, type NotificationSendBy } from '@nuggets/shared';
import { useNotificationPreferencesQuery, useSetNotificationPreferencesMutation } from '../hooks/queries/settingsExtras';
import { logger } from '../utils/logger';
import FormSection from './FormSection';
import Notice from './Notice';

const ruleHints: Record<NotificationRuleKind, string> = {
  budget_item: 'When a budget item matches this rule, once each budget period.',
  transaction: 'When a new transaction matches this rule.',
  review_reminder: 'When transactions assigned to you are waiting for review.',
  digest: 'A summary, once a week.',
  bill: 'When a bill payment matches this rule, once for each due date.',
  loan: 'When a loan matches this rule, at most once a month.',
};

const sendByHints: Record<Exclude<NotificationSendBy, 'both'>, string> = {
  email: 'Your ledger sends this one by email only.',
  push: 'Your ledger sends this one to phones and browsers only.',
};

type Channel = 'email' | 'push';

/** One rule's row: a bordered row like a `ToggleField`, its two channels at the right. */
const RULE_ROW = 'border border-[var(--hairline)] rounded-[var(--radius-2)]';

/**
 * Which of the ledger's notifications reach the signed-in person, and how:
 * by email, on their phones and browsers (push), both, or neither. Each tick
 * saves at once; the box shows the new state while it saves and never
 * disables, so focus stays put. A group of the profile's "Notifications for you"
 * section: it draws no card of its own.
 */
export const NotificationChoicesCard: React.FC = () => {
  const preferences = useNotificationPreferencesQuery({ meta: { suppressErrorToast: true } });
  const mutation = useSetNotificationPreferencesMutation();
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const [failed, setFailed] = useState(false);

  const choose = (rule: NotificationPreference, channel: Channel, value: boolean) => {
    const key = `${rule.rule}:${channel}`;
    setShown((current) => ({ ...current, [key]: value }));
    setFailed(false);
    mutation.mutate(
      { rules: [{ rule: rule.rule, [channel]: value }] },
      {
        onError: (err) => {
          logger.error({ err }, 'Failed to save a notification choice');
          setFailed(true);
        },
        onSettled: () => setShown((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        }),
      }
    );
  };

  const isOn = (rule: NotificationPreference, channel: Channel) => shown[`${rule.rule}:${channel}`] ?? rule[channel];

  return (
    <FormSection
      title="What Nuggets tells you about"
      columns={1}
      description={
        <>
          Your choices for this ledger.{' '}
          <Link asChild underline="always">
            <RouterLink to="/settings/notification-rules">See the ledger's rules</RouterLink>
          </Link>
        </>
      }
    >
      {preferences.isPending && <Text size="2" color="gray">Loading your notifications…</Text>}

      {preferences.isError && (
        <Notice tone="danger">
          Your notification choices didn't load.{' '}
          <Button variant="ghost" size="1" onClick={() => void preferences.refetch()}>Try again</Button>
        </Notice>
      )}

      {preferences.data && preferences.data.rules.length === 0 && (
        <Text size="2" color="gray">This ledger doesn't send any notifications right now.</Text>
      )}

      {preferences.data && !preferences.data.emailAvailable && preferences.data.rules.length > 0 && (
        <Notice tone="neutral">Email isn't set up for Nuggets yet, so these arrive only as phone & browser notifications.</Notice>
      )}

      {preferences.data?.rules.map((rule) => {
        const byEmail = sendsBy(rule.sendBy, 'email');
        const byPush = sendsBy(rule.sendBy, 'push');
        return (
          <Flex
            key={rule.rule}
            role="group"
            aria-label={rule.label}
            align="center"
            justify="between"
            gapX="4"
            gapY="2"
            wrap="wrap"
            px="3"
            py="2"
            className={RULE_ROW}
          >
            <Flex direction="column" minWidth="0" flexBasis="260px" flexGrow="1">
              <Text size="2" weight="medium">{rule.label}</Text>
              <Text size="1" color="gray">
                {ruleHints[rule.kind]}
                {rule.sendBy !== 'both' && ` ${sendByHints[rule.sendBy]}`}
              </Text>
            </Flex>
            <Flex gap="4" wrap="wrap">
              <Text as="label" size="2">
                <Flex align="center" gap="2">
                  <Checkbox
                    // A channel the rule doesn't use shows off and can't be turned on.
                    checked={byEmail && isOn(rule, 'email')}
                    disabled={!byEmail || !preferences.data.emailAvailable}
                    onCheckedChange={(checked) => choose(rule, 'email', checked === true)}
                  />
                  Email
                </Flex>
              </Text>
              <Text as="label" size="2">
                <Flex align="center" gap="2">
                  <Checkbox
                    checked={byPush && isOn(rule, 'push')}
                    disabled={!byPush}
                    onCheckedChange={(checked) => choose(rule, 'push', checked === true)}
                  />
                  Phone & browser
                </Flex>
              </Text>
            </Flex>
          </Flex>
        );
      })}

      {failed && (
        <Text size="2" color="red" role="alert">That change didn't save. Try again.</Text>
      )}
    </FormSection>
  );
};
