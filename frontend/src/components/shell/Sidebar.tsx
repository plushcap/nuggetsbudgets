import React, { useId } from 'react';
import { Link } from 'react-router-dom';
import NavySurface from '../NavySurface';
import NuggetsLogo from '../NuggetsLogo';
import TenantSwitcher from '../TenantSwitcher';
import UserMenu from './UserMenu';
import { NAV_GROUPS, navCurrent, type NavItem } from '../navigation';

/** The name a menu link goes by: with a count, "Agent Activity, 2 new". */
export const navLinkLabel = (item: NavItem, unread: number): string | undefined =>
  unread > 0 ? `${item.name}, ${unread} new` : undefined;

/** The count a menu entry shows: Agent Activity's threads waiting for someone. */
export const unreadFor = (item: NavItem, activityCount: number): number =>
  item.href === '/activity' && activityCount > 0 ? activityCount : 0;

/**
 * The sidebar of a wide screen, on the navy surface: the mark and wordmark (a link home), the
 * ledger switcher, the main menu in its groups, and the person signed in. The current page's
 * link, or the link of the section the page is in, is `aria-current`: the gold bar.
 */
const Sidebar: React.FC<{ pathname: string; activityCount: number }> = ({ pathname, activityCount }) => {
  const labelId = useId();
  return (
    <NavySurface className="shell-sidebar">
      <Link to="/dashboard" className="shell-brand shell-focusable" aria-label="Nuggets, home">
        <NuggetsLogo size={30} wordmark />
      </Link>

      <div className="shell-sidebar-ledger">
        <TenantSwitcher />
      </div>

      <nav aria-label="Main" className="shell-nav">
        {NAV_GROUPS.map((group) => (
          <div key={group.key} className="shell-nav-group">
            <div id={`${labelId}-${group.key}`} className="shell-nav-label">
              {group.label}
            </div>
            <ul className="shell-nav-list" aria-labelledby={`${labelId}-${group.key}`}>
              {group.items.map((item) => {
                const unread = unreadFor(item, activityCount);
                return (
                  <li key={item.href}>
                    <Link
                      to={item.href}
                      className="shell-nav-link"
                      aria-current={navCurrent(pathname, item.href, item.also)}
                      // With a count, the link is named with it ("Agent Activity, 2 new"): the
                      // badge's bare number beside the name reads as part of it otherwise.
                      aria-label={navLinkLabel(item, unread)}
                    >
                      <span>{item.name}</span>
                      {/* A space between the name and the tag, so their text reads "Investments Beta". */}
                      {item.beta && ' '}
                      {item.beta && <span className="shell-nav-beta">Beta</span>}
                      {unread > 0 && ' '}
                      {unread > 0 && (
                        <span className="shell-nav-badge" aria-hidden="true">
                          {unread}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="shell-sidebar-foot">
        <UserMenu variant="sidebar" />
      </div>
    </NavySurface>
  );
};

export default Sidebar;
