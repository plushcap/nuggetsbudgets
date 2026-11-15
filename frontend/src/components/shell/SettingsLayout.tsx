import React, { useId } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Select } from '@radix-ui/themes';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { inSettingsArea, navCurrent } from '../navigation';
import { settingsItemFor, useSettingsMenu } from './settingsMenu';

/** From this width a settings page has the settings menu beside it; below, the "Go to" picker above it. */
export const SETTINGS_MENU_QUERY = '(min-width: 1440px)';

/**
 * What every page in the settings area has around it (not the Settings page itself, which is
 * the same list as cards): on a screen 1440px or wider, the settings menu down its left side,
 * so the sidebar and it never squeeze a table; on a narrower one, a bar above the page with a
 * link back to Settings and a "Go to" picker. Both list the groups and pages of
 * `useSettingsMenu`: only what the person may open.
 *
 * FlexLayout wraps the page in it; outside the settings area it draws nothing of its own.
 */
const SettingsLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const wide = useMediaQuery(SETTINGS_MENU_QUERY);
  const groups = useSettingsMenu();
  const id = useId();

  if (!inSettingsArea(pathname) || pathname === '/settings') return <>{children}</>;

  if (wide) {
    return (
      <div className="shell-settings">
        <nav aria-label="Settings" className="shell-settings-nav">
          <Link to="/settings" className="shell-settings-home">
            Settings
          </Link>
          {groups.map((group) => (
            <div key={group.key} className="shell-settings-group">
              <div id={`${id}-${group.key}`} className="shell-settings-label">
                {group.label}
              </div>
              <ul className="shell-settings-list" aria-labelledby={`${id}-${group.key}`}>
                {group.items.map((item) => (
                  <li key={item.href}>
                    <Link to={item.href} className="shell-settings-link" aria-current={navCurrent(pathname, item.href, item.also)}>
                      {item.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="shell-settings-content">{children}</div>
      </div>
    );
  }

  // The page shown, if the menu lists it for this person; else the picker names no page.
  const here = settingsItemFor(pathname);
  const listed = here && groups.some((group) => group.items.includes(here));
  return (
    <>
      <nav aria-label="Settings" className="shell-settings-bar">
        <Link to="/settings" className="shell-settings-home">
          Settings
        </Link>
        <span className="shell-crumb-separator" aria-hidden="true">
          /
        </span>
        <label htmlFor={`${id}-goto`} className="shell-settings-bar-label">
          Go to
        </label>
        <Select.Root value={listed ? here.href : ''} onValueChange={(href) => navigate(href)}>
          <Select.Trigger id={`${id}-goto`} placeholder="Choose a page" />
          <Select.Content position="popper">
            {groups.map((group) => (
              <Select.Group key={group.key}>
                <Select.Label>{group.label}</Select.Label>
                {group.items.map((item) => (
                  <Select.Item key={item.href} value={item.href}>
                    {item.name}
                  </Select.Item>
                ))}
              </Select.Group>
            ))}
          </Select.Content>
        </Select.Root>
      </nav>
      {children}
    </>
  );
};

export default SettingsLayout;
