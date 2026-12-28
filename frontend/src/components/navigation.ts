/** The groups the main menu is divided into, in the order it shows them. */
export type NavSectionKey = 'overview' | 'planning' | 'ledger' | 'insights';

export interface NavItem {
  name: string;
  href: string;
  /** The menu group it is listed under. */
  section: NavSectionKey;
  /** Its shorter name in the phone's tab bar ("Activity"). */
  tab?: string;
  /** Other path prefixes that belong to this entry (e.g. a budget item's pages to Budgets). */
  also?: string[];
  /** Still in beta: the menu marks it with a small Beta tag. */
  beta?: boolean;
  /**
   * Its own page (`href` itself) shows a budget period, so the header has the period stepper
   * there from the first paint. Any other page gets it by calling `useBudgetPeriodSelection`.
   */
  period?: boolean;
  /**
   * Its own page has a search box of its own, so the header's is left out there. Any other
   * page says so with `useHideGlobalSearch()`.
   */
  ownSearch?: boolean;
}

export const NAV_SECTIONS: { key: NavSectionKey; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'planning', label: 'Planning' },
  { key: 'ledger', label: 'Ledger' },
  { key: 'insights', label: 'Insights' },
];

/** The main menu, in order: the sidebar on a wide screen, the "More" sheet on a phone. */
export const NAV_ITEMS: NavItem[] = [
  { name: 'Home', href: '/dashboard', section: 'overview' },
  { name: 'Tasks', href: '/tasks', section: 'overview', ownSearch: true },
  { name: 'Agent Chat', href: '/agent-chat', section: 'overview', ownSearch: true },
  { name: 'Budgets', href: '/budgets', section: 'planning', also: ['/budget-items'], period: true },
  { name: 'Goals', href: '/goals', section: 'planning' },
  { name: 'Loans', href: '/loans', section: 'planning' },
  { name: 'Bills', href: '/bills', section: 'planning' },
  { name: 'Retirement', href: '/retirement', section: 'planning' },
  { name: 'Close-Out', href: '/close-out', section: 'planning', period: true },
  { name: 'Accounts', href: '/accounts', section: 'ledger' },
  // Right after Accounts: it reads the same accounts.
  { name: 'Investments', href: '/investments', section: 'ledger', beta: true },
  { name: 'Transactions', href: '/transactions', section: 'ledger', tab: 'Activity', also: ['/transfertransaction'], ownSearch: true },
  // What was bought behind the transactions at the household's stores.
  { name: 'Orders', href: '/orders', section: 'ledger', ownSearch: true },
  // A paycheck is a record of what was paid, as a transaction is.
  // Its tabs: paychecks, stock grants, W-2s and pay years.
  { name: 'Pay & Taxes', href: '/paychecks', section: 'ledger' },
  // Every document uploaded, in folders: paystubs, W-2s, receipts, statements.
  { name: 'Documents', href: '/documents', section: 'ledger', ownSearch: true },
  { name: 'Tags', href: '/tags', section: 'ledger' },
  { name: 'Reports', href: '/reports', section: 'insights' },
];

/** The menu as its groups, each with its entries. */
export const NAV_GROUPS: { key: NavSectionKey; label: string; items: NavItem[] }[] = NAV_SECTIONS.map((section) => ({
  ...section,
  items: NAV_ITEMS.filter((item) => item.section === section.key),
}));

/**
 * The thumb-reachable destinations in the phone's bottom tab bar, in order; "More" follows them.
 * The design's "Activity" tab is the ledger's activity, the Transactions page (its `tab` name);
 * Agent Chat is in "More".
 */
export const BOTTOM_TAB_HREFS = ['/dashboard', '/budgets', '/transactions', '/tasks'];

/**
 * The settings area: the pages the header's Settings link leads to, which get the settings
 * menu beside them (shell/SettingsLayout). The profile page is the first entry of that menu.
 */
export const SETTINGS_PREFIXES = ['/settings', '/categories', '/import', '/profile'];

/** Where the header's search sends a query: the Transactions page reads `search` from its address. */
export const SEARCH_ROUTE = '/transactions';
export const SEARCH_PARAM = 'search';

export const within = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

/**
 * How a menu link relates to the page shown, as its `aria-current`: 'page' when it
 * links to this very page, true when the page is inside its section (an account's page
 * under Accounts), else undefined.
 */
export function navCurrent(pathname: string, href: string, also: string[] = []): 'page' | true | undefined {
  if (pathname === href) return 'page';
  return [href, ...also].some((prefix) => within(pathname, prefix)) ? true : undefined;
}

/** The menu entry the page belongs to, if any. */
export function navSectionFor(pathname: string): NavItem | undefined {
  return NAV_ITEMS.find((item) => navCurrent(pathname, item.href, item.also) !== undefined);
}

/** Whether the page is in the settings area. */
export const inSettingsArea = (pathname: string): boolean => SETTINGS_PREFIXES.some((prefix) => within(pathname, prefix));

/** The label of a menu group ("Planning"). */
export const navSectionLabel = (key: NavSectionKey): string => NAV_SECTIONS.find((section) => section.key === key)?.label ?? '';
