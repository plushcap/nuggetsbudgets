import React from 'react';
import { Link } from 'react-router-dom';
import { IconButton } from '@radix-ui/themes';
import { Settings } from 'lucide-react';
import { ThemeToggle } from '../ThemeToggle';
import Breadcrumb from './Breadcrumb';
import GlobalSearch from './GlobalSearch';
import PeriodStepper from './PeriodStepper';
import type { PageTrail } from './pageChrome';

/**
 * The header of a wide screen, on the panel colour: the breadcrumb on the left; on the right
 * the period stepper (on a page that uses a period), the search box (unless the page has its
 * own, or the header is narrow), the light/dark switch and Settings.
 */
const AppHeader: React.FC<{
  pathname: string;
  /** The page's `<h1>`, for the breadcrumb's last step. */
  heading: string;
  trail: PageTrail | null;
  showPeriod: boolean;
  showSearch: boolean;
  /** Room for the breadcrumb's menu group ("Planning"). */
  roomy: boolean;
  /** The Settings link's `aria-current`: the page is Settings, or inside it. */
  settingsCurrent: 'page' | true | undefined;
}> = ({ pathname, heading, trail, showPeriod, showSearch, roomy, settingsCurrent }) => (
  <header className="shell-header">
    <Breadcrumb pathname={pathname} heading={heading} trail={trail} showGroup={roomy} />
    <div className="shell-header-tools">
      {showPeriod && <PeriodStepper />}
      {showSearch && <GlobalSearch />}
      <ThemeToggle variant="icon" />
      <IconButton asChild variant="soft" color="gray">
        <Link to="/settings" aria-label="Settings" title="Settings" aria-current={settingsCurrent}>
          <Settings size={16} />
        </Link>
      </IconButton>
    </div>
  </header>
);

export default AppHeader;
