import { useEffect, useSyncExternalStore } from 'react';

/**
 * What the page shown asks of the app shell around it (FlexLayout): the period stepper, no
 * global search, the breadcrumb's middle. A page says so by calling one of the hooks below
 * while it is mounted; the shell reads the answers with `usePageChrome`.
 *
 * It is a module-level store rather than a context, so a page needs no provider: a page
 * rendered alone in a test calls the hooks and nothing listens.
 */

/** One step of the breadcrumb: a name, and where it leads (the last step leads nowhere). */
export interface Crumb {
  label: string;
  to?: string;
}

export interface PageTrail {
  /** The steps between the page's menu entry and the page itself: a tag's parents, a merchant. */
  parents: Crumb[];
  /** The page's own name, where its `<h1>` isn't it. */
  current?: string | undefined;
}

export interface PageChrome {
  /** A page shown reads the selected budget period: the header shows the period stepper. */
  usesPeriod: boolean;
  /** A page shown has its own search box: the header leaves its own out. */
  hidesSearch: boolean;
  /** What the page shown adds to the breadcrumb, if anything. */
  trail: PageTrail | null;
}

interface Counts {
  period: number;
  search: number;
  trails: PageTrail[];
}

let counts: Counts = { period: 0, search: 0, trails: [] };
let snapshot: PageChrome = { usesPeriod: false, hidesSearch: false, trail: null };
const listeners = new Set<() => void>();

const update = (change: (current: Counts) => Counts) => {
  counts = change(counts);
  const next: PageChrome = {
    usesPeriod: counts.period > 0,
    hidesSearch: counts.search > 0,
    trail: counts.trails[counts.trails.length - 1] ?? null,
  };
  if (next.usesPeriod === snapshot.usesPeriod && next.hidesSearch === snapshot.hidesSearch && next.trail === snapshot.trail) return;
  snapshot = next;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const read = () => snapshot;

/** The shell's side: what the page shown has asked for. */
export function usePageChrome(): PageChrome {
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * The page shows a budget period: the header gets the period stepper while it is mounted.
 * `useBudgetPeriodSelection` calls this, so a page that reads the selected period needs
 * nothing more.
 */
export function usePeriodStepper(): void {
  useEffect(() => {
    update((c) => ({ ...c, period: c.period + 1 }));
    return () => update((c) => ({ ...c, period: c.period - 1 }));
  }, []);
}

/**
 * The page has a search box of its own: the header's "Search the ledger" is left out while
 * it is mounted. Pass false to keep it (a page that only sometimes shows its own).
 */
export function useHideGlobalSearch(hide = true): void {
  useEffect(() => {
    if (!hide) return;
    update((c) => ({ ...c, search: c.search + 1 }));
    return () => update((c) => ({ ...c, search: c.search - 1 }));
  }, [hide]);
}

/**
 * What a page below a menu entry adds to the header's breadcrumb, which is otherwise
 * "ledger / section / menu entry / the page's <h1>":
 *
 *   useBreadcrumb([{ label: 'Spending', to: `/tags/${parent.uuid}` }]);   // a tag under its parent
 *   useBreadcrumb([], 'Edit');                                            // a name other than the <h1>
 *
 * `parents` go between the menu entry and the page; `current` replaces the `<h1>` as the
 * last step. Both may change as the page's data arrives.
 */
export function useBreadcrumb(parents: Crumb[] = [], current?: string): void {
  // The steps by value, so a new array with the same steps each render isn't a change.
  const key = JSON.stringify([parents.map((crumb) => [crumb.label, crumb.to ?? null]), current ?? null]);
  useEffect(() => {
    const [steps, name] = JSON.parse(key) as [[string, string | null][], string | null];
    const trail: PageTrail = {
      parents: steps.map(([label, to]) => (to === null ? { label } : { label, to })),
      current: name ?? undefined,
    };
    update((c) => ({ ...c, trails: [...c.trails, trail] }));
    return () => update((c) => ({ ...c, trails: c.trails.filter((t) => t !== trail) }));
  }, [key]);
}
