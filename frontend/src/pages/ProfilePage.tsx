import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import PageContainer, { PageStack } from '../components/PageContainer';
import SettingsPageHeader from '../components/SettingsPageHeader';
import AboutYouSection from '../components/profile/AboutYouSection';
import SigningInSection from '../components/profile/SigningInSection';
import NotificationsSection from '../components/profile/NotificationsSection';

/**
 * The signed-in person's own settings, in three sections that each save on their own: who they
 * are (photo, name, icon, colour), how they sign in (password, passkeys), and what Nuggets
 * tells them (push on this device, each notification by email or push).
 */
const ProfilePage: React.FC = () => {
  const { user, setUser, forgetSession } = useAuth();

  if (!user) {
    return <Navigate to="/login" />;
  }

  return (
    <PageContainer width="form">
      <SettingsPageHeader
        eyebrow="Settings · You"
        title="Profile"
        subtitle="Your name and photo, how you sign in, and what Nuggets tells you."
      />
      <PageStack>
        <AboutYouSection user={user} onSaved={setUser} />
        <SigningInSection email={user.email ?? ''} onPasswordChanged={forgetSession} />
        <NotificationsSection />
      </PageStack>
    </PageContainer>
  );
};

export default ProfilePage;
