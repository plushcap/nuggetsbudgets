import React from 'react';
import { useAuth } from '../contexts/AuthContext';
import TabNav, { type RouteTab } from './TabNav';

const CONNECTION: RouteTab = { label: 'Connection', to: '/settings/import-settings' };
const ACCOUNTS: RouteTab = { label: 'Accounts', to: '/import/simplefin-accounts' };
const SYNC_HISTORY: RouteTab = { label: 'Sync history', to: '/import/sync-history' };

/**
 * The bank connection's pages for someone's role. The bank's account list is the
 * organization's (its routes answer organization admins and deployment admins only), so the
 * Accounts tab is left out for everyone else.
 */
export const bankConnectionTabs = (mayManageOrganization: boolean): readonly RouteTab[] =>
  mayManageOrganization ? [CONNECTION, ACCOUNTS, SYNC_HISTORY] : [CONNECTION, SYNC_HISTORY];

/**
 * The tab bar of the three bank-connection pages: Connection (/settings/import-settings),
 * Accounts (/import/simplefin-accounts) and Sync history (/import/sync-history). It reads the
 * person's role itself.
 */
const BankConnectionTabs: React.FC = () => {
  const { orgRole, isDeploymentAdmin } = useAuth();
  return <TabNav label="Bank connection" tabs={bankConnectionTabs(orgRole === 'admin' || isDeploymentAdmin)} />;
};

export default BankConnectionTabs;
