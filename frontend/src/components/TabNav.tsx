import React, { useEffect, useRef } from 'react';
import { Link, matchPath, useLocation, useSearchParams } from 'react-router-dom';
import { Badge, Box, Button, Flex, TabNav as RadixTabNav, Tabs, VisuallyHidden } from '@radix-ui/themes';
import { pillProps } from './templateStyles';

/** A page a pill leads to. */
export interface RoutePill {
  label: string;
  /** Where it leads: an existing route. */
  to: string;
  /**
   * Other routes it is current on, as route patterns (`/investments/positions/:securityUuid`): a
   * detail or an entry page that belongs to this one. `to` always counts.
   */
  also?: readonly string[];
}

/** A tab: a page of its own, or a group of pages shown as pills under the bar while it is current. */
export interface RouteTab extends RoutePill {
  /** The group's pages. The tab itself leads to `to`, by convention the first pill's. */
  pills?: readonly RoutePill[];
}

const pathOf = (to: string): string => to.split(/[?#]/)[0] ?? to;

const matches = (path: string, pathname: string): boolean => matchPath({ path: pathOf(path), end: true }, pathname) !== null;

/** Whether an address is this item's page, or one of the pages listed with it. */
export const onRoute = (item: RoutePill, pathname: string): boolean => [item.to, ...(item.also ?? [])].some((path) => matches(path, pathname));

/**
 * The tab an address belongs to, and the pill within it: by the tab's own routes, or its pills'.
 * A route written out (`/investments/allocation`) wins over a pattern that also fits it
 * (`/investments/:section`), whichever tab comes first.
 */
export function currentRoute(tabs: readonly RouteTab[], pathname: string): { tab: RouteTab | undefined; pill: RoutePill | undefined } {
  let pattern: { tab: RouteTab; pill: RoutePill | undefined } | undefined;
  for (const tab of tabs) {
    for (const item of [...(tab.pills ?? []), tab]) {
      const pill = item === tab ? undefined : item;
      for (const path of [item.to, ...(item.also ?? [])]) {
        if (!matches(path, pathname)) continue;
        if (!pathOf(path).includes(':') && !pathOf(path).includes('*')) return { tab, pill };
        pattern ??= { tab, pill };
      }
    }
  }
  return pattern ?? { tab: undefined, pill: undefined };
}

/** Every route a set of tabs answers for (tests check them against the app's routes). */
export const routesOf = (tabs: readonly RouteTab[]): string[] =>
  tabs.flatMap((tab) => [tab, ...(tab.pills ?? [])]).flatMap((item) => [item.to, ...(item.also ?? [])]);

interface PillNavProps {
  /** The group's name, for the `nav` landmark ("Analysis"). */
  label: string;
  items: readonly RoutePill[];
  /** The current item; read from the address when left out. */
  current?: RoutePill | undefined;
  /** Carry the address's query string to each link (pages that share their filters). */
  keepSearch?: boolean;
}

/**
 * A row of pills that are links: the pages inside a tab. The current page's pill is the primary
 * fill and carries `aria-current="page"`.
 */
export const PillNav: React.FC<PillNavProps> = ({ label, items, current, keepSearch = false }) => {
  const { pathname, search } = useLocation();
  const chosen = current ?? items.find((item) => onRoute(item, pathname));
  return (
    <Flex asChild gap="2" wrap="wrap">
      <nav aria-label={label}>
        {items.map((item) => (
          <Button key={item.to} asChild {...pillProps(item === chosen)}>
            <Link to={keepSearch ? `${pathOf(item.to)}${search}` : item.to} {...(item === chosen ? { 'aria-current': 'page' as const } : {})}>
              {item.label}
            </Link>
          </Button>
        ))}
      </nav>
    </Flex>
  );
};

/**
 * A tab list too wide for a phone scrolls sideways: its current tab is brought into view, by
 * scrolling the list alone (never the page). `current` names the tab, so a change moves it again.
 */
const useCurrentTabInView = (current: string | undefined) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tab = ref.current?.querySelector<HTMLElement>('.rt-BaseTabListTrigger:is([data-active], [data-state="active"])');
    const list = tab?.closest<HTMLElement>('.rt-BaseTabList');
    if (!tab || !list || list.scrollWidth <= list.clientWidth) return;
    const tabBox = tab.getBoundingClientRect();
    const listBox = list.getBoundingClientRect();
    if (tabBox.left >= listBox.left && tabBox.right <= listBox.right) return;
    list.scrollLeft += tabBox.left - listBox.left - (listBox.width - tabBox.width) / 2;
  }, [current]);
  return ref;
};

interface TabNavProps {
  /** The set's name, for the `nav` landmark ("Investments"). */
  label: string;
  tabs: readonly RouteTab[];
  /**
   * The current tab's `to`, for a page the address can't place (two tabs on one route). Left
   * out, the address decides.
   */
  current?: string | undefined;
  /** Carry the address's query string to each tab (the investment event forms keep the chosen account and security). */
  keepSearch?: boolean;
}

/**
 * Tabs that are links between existing routes: a hairline with a gold bar under the current
 * tab, which carries `aria-current="page"`. A tab with `pills` shows its pages as a row of pills
 * under the bar while it is current. Each tab is a real link, so every address still works and
 * opens in a new tab.
 *
 * Give every page of a set the same `tabs` (InvestmentsTabs, ReportTabs, BankConnectionTabs and
 * InvestmentEventTabs do), directly under the page header.
 */
const TabNav: React.FC<TabNavProps> = ({ label, tabs, current, keepSearch = false }) => {
  const { pathname, search } = useLocation();
  const found = currentRoute(tabs, pathname);
  const tab = current === undefined ? found.tab : tabs.find((item) => item.to === current);
  const pill = tab === found.tab ? found.pill : undefined;
  const ref = useCurrentTabInView(tab?.to);
  return (
    <Flex direction="column" gap="3" minWidth="0" ref={ref}>
      <RadixTabNav.Root aria-label={label} size="2">
        {tabs.map((item) => (
          <RadixTabNav.Link key={item.to} asChild active={item === tab}>
            <Link to={keepSearch ? `${pathOf(item.to)}${search}` : item.to}>{item.label}</Link>
          </RadixTabNav.Link>
        ))}
      </RadixTabNav.Root>
      {tab?.pills && tab.pills.length > 1 && <PillNav label={tab.label} items={tab.pills} current={pill} keepSearch={keepSearch} />}
    </Flex>
  );
};

export default TabNav;

/** A tab of a page that keeps its tabs in the address's query string. */
export interface ParamTab<Value extends string = string> {
  value: Value;
  label: string;
  /** An amber dot after the label, and `dotLabel` for a screen reader: the tab holds unsaved changes. */
  dot?: boolean;
  /** What the dot says to a screen reader. Default: "unsaved changes". */
  dotLabel?: string;
  /** A small grey badge after the label: a count that waits there ("2 untagged"). */
  badge?: string;
}

/**
 * The tab named in the address (`?tab=keys`), and a setter that rewrites it in place (no new
 * history entry). An unknown or missing value is the first tab, which is written as no
 * parameter at all, so the page's plain address stays its first tab.
 */
export function useParamTab<Value extends string>(tabs: readonly ParamTab<Value>[], param = 'tab'): [Value, (value: Value) => void] {
  const [params, setParams] = useSearchParams();
  const first = tabs[0]?.value as Value;
  const named = params.get(param);
  const value = tabs.find((tab) => tab.value === named)?.value ?? first;
  const setValue = (next: Value) => {
    setParams(
      (previous) => {
        const updated = new URLSearchParams(previous);
        if (next === first) updated.delete(param);
        else updated.set(param, next);
        return updated;
      },
      { replace: true },
    );
  };
  return [value, setValue];
}

interface ParamTabsProps<Value extends string> {
  /** The tab list's name ("Backups"). */
  label: string;
  tabs: readonly ParamTab<Value>[];
  /** The query parameter that names the tab; `tab` unless a page has two sets. */
  param?: string;
  /** `ParamTabPanel`s, one per tab; only the current one is rendered. */
  children: React.ReactNode;
  /**
   * Asked before the tab changes: call `go` to change it (now, or after a question such as
   * "Save your changes?"). Without it the tab changes at once.
   */
  onBeforeChange?: (next: Value, go: () => void) => void;
}

/**
 * Tabs for one page with several jobs and one route: plain Radix Tabs, with the same hairline
 * and gold bar as TabNav, whose current tab lives in the address (`?tab=`), so a tab can be
 * linked to and survives a reload. Put each job in a `ParamTabPanel`.
 */
export function ParamTabs<Value extends string>({ label, tabs, param = 'tab', children, onBeforeChange }: ParamTabsProps<Value>) {
  const [value, setValue] = useParamTab(tabs, param);
  const ref = useCurrentTabInView(value);
  const change = (next: Value) => (onBeforeChange ? onBeforeChange(next, () => setValue(next)) : setValue(next));
  return (
    <Tabs.Root ref={ref} value={value} onValueChange={(next) => change(next as Value)}>
      <Tabs.List aria-label={label} size="2">
        {tabs.map((tab) => (
          <Tabs.Trigger key={tab.value} value={tab.value}>
            {tab.label}
            {tab.badge && (
              <Badge ml="2" size="1" color="gray" variant="soft" radius="full">
                {tab.badge}
              </Badge>
            )}
            {tab.dot && (
              <>
                <Box as="span" aria-hidden="true" display="inline-block" ml="2" width="7px" height="7px" className="rounded-full bg-[var(--amber-9)] align-middle" />
                <VisuallyHidden> ({tab.dotLabel ?? 'unsaved changes'})</VisuallyHidden>
              </>
            )}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <Box pt="5">{children}</Box>
    </Tabs.Root>
  );
}

/** One tab's content inside `ParamTabs`: mounted only while its tab is current. */
export const ParamTabPanel: React.FC<{ value: string; children: React.ReactNode }> = ({ value, children }) => (
  <Tabs.Content value={value}>{children}</Tabs.Content>
);

interface ViewTabsProps<Value extends string> {
  /** The tab list's name ("Views"). */
  label: string;
  tabs: readonly ParamTab<Value>[];
  /** The current tab, or null when the page shows none of them (filters that make no view). */
  value: Value | null;
  onValueChange: (value: Value) => void;
  /** What every tab shows (the page's one list): it stays mounted from tab to tab. */
  children: React.ReactNode;
}

/**
 * Tabs for views of one list: named sets of its filters, which the page works out from the
 * filters it has (and so from its address) and applies when a tab is chosen. The same hairline
 * and gold bar as TabNav and ParamTabs; no tab is current while the filters make none of them.
 * The list is the one panel, whatever the tab.
 */
export function ViewTabs<Value extends string>({ label, tabs, value, onValueChange, children }: ViewTabsProps<Value>) {
  const ref = useCurrentTabInView(value ?? undefined);
  // Chosen with Enter, Space or a click, never by focus alone: while no tab is current, the
  // first one takes the focus on the way through, and choosing it would replace the filters.
  return (
    <Tabs.Root ref={ref} value={value ?? ''} onValueChange={(next) => onValueChange(next as Value)} activationMode="manual">
      <Tabs.List aria-label={label} size="2">
        {tabs.map((tab) => (
          <Tabs.Trigger key={tab.value} value={tab.value}>
            {tab.label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {/* One panel for every tab: its value follows the current tab's, so it is never unmounted. */}
      {/* With no tab current, no tab names it: it is named for the tab list instead. */}
      <Tabs.Content value={value ?? ''} forceMount {...(value === null ? { 'aria-labelledby': undefined, 'aria-label': label } : {})}>
        <Box pt="5">{children}</Box>
      </Tabs.Content>
    </Tabs.Root>
  );
}
