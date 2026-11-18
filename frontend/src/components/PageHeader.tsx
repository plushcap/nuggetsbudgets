import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Flex, Heading, Text, IconButton } from '@radix-ui/themes';
import Eyebrow from './Eyebrow';
import './display.css';

export interface PageHeaderProps {
  /** The page's title: its one h1, which the shell focuses and names the tab after. */
  title: string;
  /** The page's name where the title says something else (Home's greeting): the browser tab is named after it. */
  pageName?: string;
  /**
   * The small gold capitals above the title: where the page sits and what it is about
   * ("Planning · November 2026"; `eyebrowText` joins the parts). Any case; shown in capitals.
   */
  eyebrow?: React.ReactNode;
  /** A line under the title (string or node). */
  subtitle?: React.ReactNode;
  /** Something beside the title: a status badge, "Beta". */
  badge?: React.ReactNode;
  /** No longer drawn: the redesigned header has no icon tile. Kept so the pages that pass one still compile. */
  icon?: React.ReactNode;
  /** The actions on the right (Radix Buttons; `size="3"` is the design's 40px page action). */
  actions?: React.ReactNode;
  /** Back navigation path; renders a back button when set */
  backPath?: string;
  /** Custom back handler (takes precedence over backPath) */
  onBack?: () => void;
  /** The back button's name ("Back to accounts"); "Go back" without one. */
  backLabel?: string;
  /** Content under the title and actions row: tabs, a filter row. */
  children?: React.ReactNode;
}

/** The back button: the design's small bordered square, level with the title. */
export const HeaderBackButton: React.FC<{ onClick: () => void; label: string; lowered?: boolean }> = ({ onClick, label, lowered = false }) => (
  <IconButton
    onClick={onClick}
    variant="soft"
    color="gray"
    aria-label={label}
    title={label}
    // An eyebrow is 12px of capitals and a 6px gap: the button drops by that much to meet the title.
    {...(lowered ? { mt: '18px' } : {})}
    className="shrink-0 [--base-button-height:calc(36px*var(--scaling))]"
  >
    <ArrowLeft size={16} aria-hidden="true" />
  </IconButton>
);

/**
 * The header every page opens with: an optional eyebrow in small gold capitals, the title (the
 * page's h1), a muted line under it, and the page's actions on the right, which drop under the
 * title when there is no room beside it. All of its colour is the theme's.
 */
const PageHeader: React.FC<PageHeaderProps> = ({
  title,
  pageName,
  eyebrow,
  subtitle,
  badge,
  actions,
  backPath,
  onBack,
  backLabel = 'Go back',
  children,
}) => {
  const navigate = useNavigate();
  const showBack = !!onBack || !!backPath;
  const handleBack = () => {
    if (onBack) onBack();
    else if (backPath) navigate(backPath);
  };

  return (
    <Flex direction="column" gap="4" mb="5">
      <Flex wrap="wrap" align="end" justify="between" gap="4" data-page-header-row="">
        <Flex align="start" gap="3" minWidth="0">
          {showBack && <HeaderBackButton onClick={handleBack} label={backLabel} lowered={!!eyebrow} />}
          <Flex direction="column" gap="6px" minWidth="0">
            {eyebrow && <Eyebrow as="div">{eyebrow}</Eyebrow>}
            <Flex align="center" gap="3" wrap="wrap" minWidth="0">
              <Heading as="h1" className="page-title" {...(pageName ? { 'data-page-name': pageName } : {})}>
                {title}
              </Heading>
              {badge}
            </Flex>
            {subtitle && (
              <Text as="p" size="2" color="gray">
                {subtitle}
              </Text>
            )}
          </Flex>
        </Flex>

        {actions && (
          // May shrink below its content, to the row's width: an action that cuts itself short (a
          // long scenario name's picker) does so inside the page, never wider than a phone.
          <Flex gap="2" align="center" wrap="wrap" minWidth="0" maxWidth="100%">
            {actions}
          </Flex>
        )}
      </Flex>

      {children}
    </Flex>
  );
};

export default PageHeader;
