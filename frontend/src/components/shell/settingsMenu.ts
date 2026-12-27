import type { LucideIcon } from 'lucide-react';
import {
  Store,
  FolderOpen,
  Users,
  Download,
  Settings as SettingsIcon,
  Building2,
  TrendingUp,
  RefreshCw,
  Database,
  Target,
  Bell,
  BellRing,
  Trash2,
  KeyRound,
  Wallet,
  Network,
  User,
  Wrench,
  ChartLine,
  FlaskConical,
  Landmark,
  UsersRound,
  ListTree,
  Briefcase,
  Tags,
  FolderTree,
  ChartCandlestick,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { mayUseSettingsPage, settingsPage, settingsPageAt, type SettingsPageKey } from '../settingsAccess';
import { navCurrent } from '../navigation';

/**
 * The settings pages as the app lists them: in the settings menu beside every settings page
 * (shell/SettingsLayout), in its "Go to" picker on a narrower screen, and as the cards of the
 * Settings page itself. One list, so the three never disagree.
 *
 * They are grouped by whose data a page touches: you, this ledger, its organization, the whole
 * deployment. Who may open a page is settingsAccess.ts's to say; a page's name is its title
 * there.
 */

export type SettingsGroupKey = 'account' | 'tenant' | 'organization' | 'deployment';

export interface SettingsMenuItem {
  name: string;
  href: string;
  icon: LucideIcon;
  /** One line under the name on the Settings page's card. */
  description: string;
  /** Other path prefixes whose pages belong to this entry (the bank connection's sync history). */
  also?: string[];
  /** A page that deletes data: the Settings page marks its card. */
  danger?: boolean;
}

export interface SettingsMenuGroup {
  key: SettingsGroupKey;
  /** The group's short name, as the menu's caps label has it ("This ledger"). */
  label: string;
  /** Its heading on the Settings page ("This ledger · Household"). */
  title: string;
  items: SettingsMenuItem[];
}

const page = (key: SettingsPageKey, icon: LucideIcon, description: string, extra: Partial<SettingsMenuItem> = {}): SettingsMenuItem => ({
  name: settingsPage(key).title,
  href: `/settings/${key}`,
  icon,
  description,
  ...extra,
});

// You: per-user, everyone.
const ACCOUNT: SettingsMenuItem[] = [
  { name: 'Profile', href: '/profile', icon: User, description: 'Your name, avatar, colour, icon, and password' },
  page('mcp', KeyRound, 'Personal access tokens for AI agents and other MCP clients'),
];

// This ledger: the active ledger's data; shown to its admins.
const TENANT: SettingsMenuItem[] = [
  page('ledger', Wallet, 'Rename this ledger and manage who can access it'),
  page('general', SettingsIcon, "This ledger's time zone, and your theme"),
  page('notification-rules', BellRing, 'What this ledger tells its members about, and when'),
  page('import-settings', Landmark, "The organization's SimpleFin connection, and this ledger's automatic import", { also: ['/import'] }),
  page('merchants', Store, 'Merchants and their matching rules'),
  page('categories', FolderOpen, 'Where money goes and comes from: for budget items, transactions and the money flow', { also: ['/categories'] }),
  page('paycheck-categories', ListTree, 'The groups and categories paycheck line items are filed under'),
  page('institutions', Building2, 'The banks and brokers your accounts belong to'),
  page('household-people', UsersRound, 'Who is in the household: names, birth dates, relationships'),
  page('employers', Briefcase, 'Who pays the paychecks, and how their stubs’ line items are filed'),
  page('activity-types', ChartCandlestick, 'What the transactions of investment accounts are called'),
  page('budget-matching', Target, 'Rules that file imported transactions under budget items'),
  page('tag-rules', Tags, 'Rules that tag transactions and budget items'),
  page('category-rules', FolderTree, 'Rules that give transactions their category'),
  page('budget-periods', RefreshCw, 'The months of the budget'),
  page('export', Download, 'Transactions and other data as CSV files'),
  page('data-management', Trash2, 'Delete transaction data, with a backup first', { danger: true }),
  page('net-worth-reset', ChartLine, 'Rebuild the net worth history'),
];

// Organization: its admins (and the deployment's).
const ORGANIZATION: SettingsMenuItem[] = [
  page('organization', Building2, 'The organization, its ledgers, its members and invitations'),
  page('price-sync', TrendingUp, 'Daily investment prices and the securities catalog'),
];

// Deployment: deployment admins only. App-wide infrastructure.
const DEPLOYMENT: SettingsMenuItem[] = [
  page('organizations', Network, 'Every organization in this deployment'),
  page('users', Users, 'Who can sign in to this deployment'),
  page('notifications', Bell, 'SMTP and the email queue'),
  page('backup', Database, 'Encrypted backups, and restoring one'),
  page('utilities', Wrench, 'The schema and migration history, for a bug report'),
  // Development builds only: its "delete" wipes the whole ledger.
  ...(import.meta.env.DEV ? [page('test-data', FlaskConical, "Development only: generate test data, or delete all of this ledger's data", { danger: true })] : []),
];

/** Every settings page the menu knows, whoever is looking. */
export const ALL_SETTINGS_ITEMS: SettingsMenuItem[] = [...ACCOUNT, ...TENANT, ...ORGANIZATION, ...DEPLOYMENT];

/** The menu entry a settings address belongs to (`/settings/users/add` → Users), if any. */
export function settingsItemFor(pathname: string): SettingsMenuItem | undefined {
  return ALL_SETTINGS_ITEMS.find((item) => navCurrent(pathname, item.href, item.also) !== undefined);
}

/**
 * The settings menu for the person signed in: each group its role owns, and in it only the
 * pages that open for them now (their role, and a ledger if the page needs one), so no entry
 * leads to a page that refuses them or asks for a ledger first. Most personal first.
 */
export function useSettingsMenu(): SettingsMenuGroup[] {
  const { isDeploymentAdmin, orgRole, tenantRole, activeTenant, activeOrganization, organizations } = useAuth();

  const canOpen = (item: SettingsMenuItem) => {
    const access = settingsPageAt(item.href);
    if (!access) return true;
    if (access.ledger && !activeTenant) return false;
    return mayUseSettingsPage(access, { isDeploymentAdmin, tenantRole, orgRole, organizations: organizations ?? [] });
  };

  const groups: (SettingsMenuGroup & { show: boolean })[] = [
    { key: 'account', label: 'You', title: 'You', items: ACCOUNT, show: true },
    {
      key: 'tenant',
      label: 'This ledger',
      title: activeTenant ? `This ledger · ${activeTenant.name}` : 'This ledger',
      items: TENANT,
      show: tenantRole === 'admin',
    },
    {
      key: 'organization',
      label: 'Organization',
      title: activeOrganization ? `Organization · ${activeOrganization.name}` : 'Organization',
      items: ORGANIZATION,
      show: orgRole === 'admin' || isDeploymentAdmin,
    },
    { key: 'deployment', label: 'Deployment', title: 'Deployment · admins only', items: DEPLOYMENT, show: isDeploymentAdmin },
  ];

  return groups
    .filter((group) => group.show)
    .map(({ key, label, title, items }) => ({ key, label, title, items: items.filter(canOpen) }))
    .filter((group) => group.items.length > 0);
}
