import React from 'react';
import SettingsSection from '../SettingsSection';
import { NotificationChoicesCard } from '../NotificationChoicesCard';
import { PushNotificationsCard } from '../PushNotificationsCard';

/**
 * What Nuggets tells the signed-in person, and where: push for the device in their hand, then
 * email and push for each of the ledger's notifications. Every switch and tick saves at once,
 * so the section has no button of its own.
 */
const NotificationsSection: React.FC = () => (
  <SettingsSection id="notifications" title="Notifications for you" description="The ledger decides what's worth telling; you decide how.">
    <PushNotificationsCard />
    <NotificationChoicesCard />
  </SettingsSection>
);

export default NotificationsSection;
