import React from 'react';
import { ParamTabs, ParamTabPanel, useParamTab, type ParamTab } from './TabNav';

export type BackupTab = 'backups' | 'schedule' | 'keys' | 'cloud' | 'restore';

/** The Backups page's five jobs. Restore is last: it is the one that replaces data. */
export const BACKUP_TABS: readonly ParamTab<BackupTab>[] = [
  { value: 'backups', label: 'Backups' },
  { value: 'schedule', label: 'Schedule' },
  { value: 'keys', label: 'Keys' },
  { value: 'cloud', label: 'Cloud' },
  { value: 'restore', label: 'Restore' },
];

/** The Backups page's current tab, from its address (`/settings/backup?tab=restore`), and a setter. */
export const useBackupTab = (): [BackupTab, (tab: BackupTab) => void] => useParamTab(BACKUP_TABS);

/**
 * The Backups page's tabs. The page has one route, so these are plain Radix Tabs whose current
 * tab is kept in the address. Give it one `BackupTabPanel` per tab; only the current one is
 * mounted.
 */
const BackupTabs: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <ParamTabs label="Backups" tabs={BACKUP_TABS}>
    {children}
  </ParamTabs>
);

/** One tab's content on the Backups page. */
export const BackupTabPanel: React.FC<{ tab: BackupTab; children: React.ReactNode }> = ({ tab, children }) => (
  <ParamTabPanel value={tab}>{children}</ParamTabPanel>
);

export default BackupTabs;
