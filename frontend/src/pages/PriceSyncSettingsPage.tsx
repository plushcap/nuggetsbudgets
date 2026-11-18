import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Link, Text } from '@radix-ui/themes';
import { useAuth } from '../contexts/AuthContext';
import SettingsPageHeader from '../components/SettingsPageHeader';
import PriceSyncCard from '../components/PriceSyncCard';
import SecuritiesCleanupCard from '../components/SecuritiesCleanupCard';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import { SMALL_TEXT } from '../components/templateStyles';
import PageContainer, { PageStack } from '../components/PageContainer';

/**
 * Organization-level investments administration: scheduled EOD price sync
 * plus securities-catalog maintenance (bulk cleanup of unused
 * imported funds). Org-admin scoped; the backend re-authorizes every mutation.
 */
const PriceSyncSettingsPage: React.FC = () => {
  const { orgRole, isDeploymentAdmin, activeOrganization } = useAuth();
  const canManage = orgRole === 'admin' || isDeploymentAdmin;
  const orgUuid = activeOrganization?.uuid;

  const header = (
    <SettingsPageHeader
      eyebrow="Settings · Organization"
      title="Price sync"
      subtitle="Daily prices for every security, and catalog cleanup."
    />
  );

  if (!canManage) {
    return (
      <PageContainer width="form">
        {header}
        <Notice tone="warn" title="Organization admins only">
          Price sync affects the whole organization, so only an organization admin can manage it.
        </Notice>
      </PageContainer>
    );
  }

  return (
    <PageContainer width="form">
      {header}
      <PageStack>
        {orgUuid ? (
          <PriceSyncCard orgUuid={orgUuid} />
        ) : (
          <EmptyState
            title="No organization selected"
            description="Choose a ledger from the switcher to manage its organization's price sync."
          />
        )}
        <SecuritiesCleanupCard />
        <Text as="p" color="gray" className={SMALL_TEXT}>
          Which lots a sale uses is set per account, not here: choose an account in{' '}
          <Link asChild>
            <RouterLink to="/accounts">Accounts</RouterLink>
          </Link>
          , then Edit account → Investments.
        </Text>
      </PageStack>
    </PageContainer>
  );
};

export default PriceSyncSettingsPage;
