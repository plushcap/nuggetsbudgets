import React, { useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Dialog, VisuallyHidden } from '@radix-ui/themes';
import { useAuth } from '../../contexts/AuthContext';
import NavySurface from '../NavySurface';
import NuggetsLogo from '../NuggetsLogo';
import TenantSwitcher from '../TenantSwitcher';
import { ThemeToggle } from '../ThemeToggle';
import PeriodStepper from './PeriodStepper';
import UserMenu from './UserMenu';
import { navLinkLabel, unreadFor } from './Sidebar';
import { BOTTOM_TAB_HREFS, NAV_ITEMS, navCurrent, type NavItem } from '../navigation';

/**
 * The top of a phone's screen: the navy bar with the mark (a link home), the ledger's name and
 * the person's picture, which opens their menu. On a page that uses a budget period the
 * period stepper sits under it, the full width.
 */
export const PhoneTopBar: React.FC<{ showPeriod: boolean }> = ({ showPeriod }) => {
  const { activeTenant } = useAuth();
  return (
    <header className="shell-phone-top">
      <NavySurface className="shell-phone-bar">
        <Link to="/dashboard" className="shell-phone-brand shell-focusable" aria-label="Nuggets, home">
          <NuggetsLogo size={26} />
          <span className="shell-phone-brand-text">
            <span className="shell-phone-name">NUGGETS</span>
            {activeTenant && <span className="shell-phone-sub">{activeTenant.name}</span>}
          </span>
        </Link>
        <UserMenu variant="phone" />
      </NavySurface>
      {showPeriod && (
        <div className="shell-period-strip">
          <PeriodStepper />
        </div>
      )}
    </header>
  );
};

/**
 * The bottom of a phone's screen: the tab bar (BOTTOM_TAB_HREFS, then "More") and the sheet
 * "More" opens, which holds the whole menu, Settings, the ledger switcher and the light/dark
 * switch.
 *
 * The sheet is a modal dialog: it keeps the keyboard inside it, closes on Escape or a tap
 * outside it, and gives the focus back to "More", unless a link in it was followed: then the
 * new page takes it (useRouteFocus).
 */
export const PhoneNav: React.FC<{
  pathname: string;
  activityCount: number;
  /** The Settings link's `aria-current`. */
  settingsCurrent: 'page' | true | undefined;
}> = ({ pathname, activityCount, settingsCurrent }) => {
  const [open, setOpen] = useState(false);
  const sheetId = useId();
  const moreRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const leftByLink = useRef(false);

  const tabs = BOTTOM_TAB_HREFS.map((href) => NAV_ITEMS.find((item) => item.href === href)).filter(
    (item): item is NavItem => Boolean(item),
  );
  const follow = (href: string) => {
    leftByLink.current = href !== pathname;
    setOpen(false);
  };
  const openSheet = () => {
    leftByLink.current = false;
    setOpen(true);
  };

  return (
    <>
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Content
          ref={sheetRef}
          id={sheetId}
          className="shell-sheet"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            // Start on the current page's link (else the first), not the ledger switcher.
            const sheet = sheetRef.current;
            const target =
              sheet?.querySelector<HTMLElement>('nav a[aria-current="page"], nav a[aria-current="true"]') ??
              sheet?.querySelector<HTMLElement>('nav a');
            if (target) {
              event.preventDefault();
              target.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (leftByLink.current) leftByLink.current = false;
            else moreRef.current?.focus();
          }}
        >
          <VisuallyHidden>
            <Dialog.Title>Menu</Dialog.Title>
          </VisuallyHidden>
          <div className="shell-sheet-ledger">
            <TenantSwitcher hideSingle />
          </div>
          <nav aria-label="Main">
            <ul className="shell-sheet-grid">
              {NAV_ITEMS.map((item) => {
                const unread = unreadFor(item, activityCount);
                return (
                  <li key={item.href}>
                    <Link
                      to={item.href}
                      className="shell-sheet-link"
                      aria-current={navCurrent(pathname, item.href, item.also)}
                      aria-label={navLinkLabel(item, unread)}
                      onClick={() => follow(item.href)}
                    >
                      <span>{item.name}</span>
                      {item.beta && ' '}
                      {item.beta && <span className="shell-sheet-beta">Beta</span>}
                      {unread > 0 && ' '}
                      {unread > 0 && (
                        <span className="shell-sheet-badge" aria-hidden="true">
                          {unread}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
              <li>
                <Link to="/settings" className="shell-sheet-link" aria-current={settingsCurrent} onClick={() => follow('/settings')}>
                  Settings
                </Link>
              </li>
            </ul>
          </nav>
          <div className="shell-sheet-foot">
            <ThemeToggle variant="button" />
          </div>
        </Dialog.Content>
      </Dialog.Root>

      <nav className="shell-tabbar" aria-label="Shortcuts">
        <ul className="shell-tabs">
          {tabs.map((item) => (
            <li key={item.href}>
              <Link to={item.href} className="shell-tab" aria-current={open ? undefined : navCurrent(pathname, item.href, item.also)}>
                {item.tab ?? item.name}
              </Link>
            </li>
          ))}
          <li>
            <Button
              ref={moreRef}
              type="button"
              variant="ghost"
              color="gray"
              className="shell-tab"
              onClick={openSheet}
              aria-haspopup="dialog"
              aria-expanded={open}
              aria-controls={open ? sheetId : undefined}
            >
              More
            </Button>
          </li>
        </ul>
      </nav>
    </>
  );
};
