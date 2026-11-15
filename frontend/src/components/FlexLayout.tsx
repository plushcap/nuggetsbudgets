import React, { useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import RequireLedger from './RequireLedger';
import { useAnnotationCountsQuery } from '../hooks/queries/annotations';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { usePageHeading, useRouteFocus } from '../hooks/useRouteFocus';
import { inSettingsArea, navSectionFor } from './navigation';
import AppHeader from './shell/AppHeader';
import { PhoneNav, PhoneTopBar } from './shell/PhoneChrome';
import SettingsLayout from './shell/SettingsLayout';
import Sidebar from './shell/Sidebar';
import { usePageChrome } from './shell/pageChrome';
import { settingsItemFor } from './shell/settingsMenu';
import './shell/shell.css';

interface LayoutProps {
  children: React.ReactNode;
}

/** From this width the shell is the sidebar and the header; below it, the phone's bars. */
export const DESKTOP_QUERY = '(min-width: 1024px)';
/** From this width the header has room for the breadcrumb's menu group and the search box. */
export const ROOMY_HEADER_QUERY = '(min-width: 1100px)';

/**
 * The app shell: the main menu, a header (banner) and the page (`main`).
 *
 * On a wide screen the menu is the navy sidebar, always shown, and the header holds the
 * breadcrumb, the period stepper, the search box, the light/dark switch and Settings. On a
 * narrow one the header is the navy top bar, and a tab bar at the bottom holds four shortcuts
 * and "More", which opens the whole menu as a sheet (a modal dialog).
 *
 * What the header shows depends on the page: the stepper on a page that uses a budget period,
 * no search box on a page with its own. A menu entry says so in navigation.ts; any other page
 * says so by calling a hook (shell/pageChrome.ts, useBudgetPeriodSelection).
 *
 * A page in the settings area gets the settings menu beside it (shell/SettingsLayout).
 *
 * Each page's title and focus are handled by useRouteFocus: after a navigation the new
 * page's heading is focused and named in document.title.
 */
const FlexLayout: React.FC<LayoutProps> = ({ children }) => {
  const { pathname } = useLocation();
  const { activeTenant } = useAuth();
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  const roomy = useMediaQuery(ROOMY_HEADER_QUERY);
  const { data: annotationCounts } = useAnnotationCountsQuery();
  const activityCount = annotationCounts?.notify ?? 0;
  const mainRef = useRef<HTMLElement>(null);
  const chrome = usePageChrome();

  const entry = navSectionFor(pathname);
  const inSettings = inSettingsArea(pathname);
  // A page without a heading of its own is named after its menu entry.
  const fallbackName = entry?.name ?? (inSettings ? (settingsItemFor(pathname)?.name ?? 'Settings') : '');
  useRouteFocus(mainRef, fallbackName || undefined);
  const heading = usePageHeading(mainRef);

  const onEntryPage = entry !== undefined && pathname === entry.href;
  // Both need a ledger: the stepper reads its periods, the search its transactions.
  const hasLedger = Boolean(activeTenant);
  const showPeriod = hasLedger && (chrome.usesPeriod || (onEntryPage && entry.period === true));
  const showSearch = hasLedger && roomy && !chrome.hidesSearch && !(onEntryPage && entry.ownSearch === true);
  const settingsCurrent = inSettings ? (pathname === '/settings' ? 'page' : true) : undefined;

  const skipToMain = (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    mainRef.current?.focus();
    mainRef.current?.scrollIntoView?.();
  };

  return (
    <div className="shell-frame">
      {/* Skip link: the first stop for the keyboard; it moves the focus to the page. */}
      <a href="#main-content" onClick={skipToMain} className="shell-skip">
        Skip to main content
      </a>

      {isDesktop && <Sidebar pathname={pathname} activityCount={activityCount} />}

      <div className="shell-column">
        {isDesktop ? (
          <AppHeader
            pathname={pathname}
            heading={heading}
            trail={chrome.trail}
            showPeriod={showPeriod}
            showSearch={showSearch}
            roomy={roomy}
            settingsCurrent={settingsCurrent}
          />
        ) : (
          <PhoneTopBar showPeriod={showPeriod} />
        )}

        {/* The page. It takes the focus from the skip link, and on navigation when it has no heading. */}
        <main id="main-content" ref={mainRef} tabIndex={-1} className="shell-main">
          <div className="shell-page">
            <RequireLedger>
              <SettingsLayout>{children}</SettingsLayout>
            </RequireLedger>
          </div>
        </main>
      </div>

      {/* Narrow screens: the bottom tab bar (thumb-reachable) and the "More" sheet. */}
      {!isDesktop && <PhoneNav pathname={pathname} activityCount={activityCount} settingsCurrent={settingsCurrent} />}
    </div>
  );
};

export default FlexLayout;
