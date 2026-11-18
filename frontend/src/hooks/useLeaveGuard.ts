import { useEffect, useRef } from 'react';

/** The page's guard while it holds unsaved changes (one page at a time): what `confirmLeave` asks. */
let activeGuard: ((to: string) => void) | null = null;

/**
 * Leave for `to` through the page's guard: when a page holds unsaved changes it asks first (and goes
 * there itself if told to), else `go(to)` at once. For code that navigates without a link (the
 * header's search).
 */
export function confirmLeave(to: string, go: (to: string) => void): void {
  if (activeGuard) activeGuard(to);
  else go(to);
}

/**
 * Asks before the page is left while it holds unsaved changes: the browser's own question when the
 * tab is closed or reloaded (`beforeunload`), and `onLeave(to)` when a link inside the app is
 * followed (a click on an `<a>` to another page of this origin, captured before the router sees
 * it), so the page can ask Stay, Discard or Save and leave, then go to `to` itself.
 *
 * The app's router (BrowserRouter) can't block a navigation, so this catches the ways people
 * leave: a link (the sidebar, the breadcrumb, a card), closing the tab, and code that navigates
 * through `confirmLeave` (the header's search). The page's own buttons that navigate ask through the
 * same `onLeave`. A known gap: the browser's Back and Forward aren't asked about (only a data router's
 * useBlocker could), so they leave without the question.
 */
export function useLeaveGuard(dirty: boolean, onLeave: (to: string) => void): void {
  const leave = useRef(onLeave);
  useEffect(() => {
    leave.current = onLeave;
  });

  useEffect(() => {
    if (!dirty) return;
    const guard = (to: string) => leave.current(to);
    activeGuard = guard;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older browsers read the return value.
      event.returnValue = '';
    };
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.('a[href]');
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href, window.location.href);
      // Another site, or a file the API serves: not a page of the app.
      if (url.origin !== window.location.origin || url.pathname.startsWith('/api/')) return;
      const to = `${url.pathname}${url.search}${url.hash}`;
      // A link to this very page (another tab of it) isn't leaving.
      if (url.pathname === window.location.pathname) return;
      event.preventDefault();
      event.stopPropagation();
      leave.current(to);
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', click, true);
    return () => {
      if (activeGuard === guard) activeGuard = null;
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', click, true);
    };
  }, [dirty]);
}
