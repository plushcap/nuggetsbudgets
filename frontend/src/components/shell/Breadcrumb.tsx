import React from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { inSettingsArea, navSectionFor, navSectionLabel } from '../navigation';
import { settingsItemFor } from './settingsMenu';
import type { Crumb, PageTrail } from './pageChrome';

/**
 * The steps of the header's breadcrumb for a page: the ledger, the menu group, the menu entry,
 * and, for a page below an entry, what the page adds (`useBreadcrumb`) and its own name.
 *
 * - A menu entry's own page ends with the entry's name ("Planning / Budgets"), whatever its
 *   heading says ("Budget plan").
 * - A page below one ends with its `<h1>` (`heading`), after a link to the entry:
 *   "Ledger / Accounts / Everyday checking".
 * - A settings page is under "Settings", then its entry in the settings menu.
 * - `showGroup` is false on a narrower header, which leaves the group's name out.
 *
 * Until a page below an entry has its heading, the trail stops at the entry's link.
 */
export function breadcrumbFor(
  pathname: string,
  { ledger, heading, trail, showGroup = true }: { ledger?: string | undefined; heading: string; trail: PageTrail | null; showGroup?: boolean },
): Crumb[] {
  const crumbs: Crumb[] = [];
  if (ledger) crumbs.push({ label: ledger, to: '/dashboard' });
  const parents = trail?.parents ?? [];
  const own = trail?.current ?? heading;
  const below = () => {
    crumbs.push(...parents);
    if (own) crumbs.push({ label: own });
  };

  const entry = navSectionFor(pathname);
  if (entry) {
    if (showGroup) crumbs.push({ label: navSectionLabel(entry.section) });
    if (pathname === entry.href) crumbs.push({ label: trail?.current ?? entry.name });
    else {
      crumbs.push({ label: entry.name, to: entry.href });
      below();
    }
    return crumbs;
  }

  if (inSettingsArea(pathname)) {
    if (pathname === '/settings') return [...crumbs, { label: 'Settings' }];
    crumbs.push({ label: 'Settings', to: '/settings' });
    const page = settingsItemFor(pathname);
    // A page's other address (`also`: /categories for Settings' categories) is the page itself.
    if (page && (pathname === page.href || page.also?.includes(pathname))) crumbs.push({ label: trail?.current ?? page.name });
    else {
      if (page) crumbs.push({ label: page.name, to: page.href });
      below();
    }
    return crumbs;
  }

  below();
  return crumbs;
}

/** The header's breadcrumb. Its last step, when it leads nowhere, is the page shown. */
const Breadcrumb: React.FC<{ pathname: string; heading: string; trail: PageTrail | null; showGroup: boolean }> = ({
  pathname,
  heading,
  trail,
  showGroup,
}) => {
  const { activeTenant } = useAuth();
  const crumbs = breadcrumbFor(pathname, { ledger: activeTenant?.name, heading, trail, showGroup });
  return (
    <nav aria-label="Breadcrumb" className="shell-crumbs-nav">
      <ol className="shell-crumbs">
        {crumbs.map((crumb, index) => {
          const last = index === crumbs.length - 1;
          return (
            // A trail can name two steps alike (a tag under a tag of the same name): the place counts.
            <li key={`${index}-${crumb.label}`}>
              {index > 0 && (
                <span className="shell-crumb-separator" aria-hidden="true">
                  /
                </span>
              )}
              {crumb.to ? (
                <Link to={crumb.to}>{crumb.label}</Link>
              ) : last ? (
                <span className="shell-crumb-current" aria-current="page">
                  {crumb.label}
                </span>
              ) : (
                <span>{crumb.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
};

export default Breadcrumb;
