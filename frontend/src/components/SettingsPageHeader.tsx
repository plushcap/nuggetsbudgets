import React from 'react';
import { Button } from '@radix-ui/themes';
import PageHeader from './PageHeader';

/** The settings menu's own page: the shell already links to it from every settings page. */
const SETTINGS_HOME = '/settings';

interface SettingsPageHeaderProps {
  /** Page title */
  title: string;
  /** Optional subtitle/description */
  subtitle?: string | undefined;
  /**
   * The small capitals above the title: "Settings" unless the page says which part it is in
   * ("Settings · This ledger"; `eyebrowText` joins the parts).
   */
  eyebrow?: React.ReactNode;
  /** No longer drawn: the redesigned header has no icon tile. Kept so the pages that pass one still compile. */
  icon?: React.ReactNode;
  /** No longer used (it coloured the icon tile). */
  iconBackground?: string;
  /** Primary action button config */
  primaryAction?: {
    label: string;
    onClick: (e?: React.MouseEvent) => void;
    icon?: React.ReactNode;
    disabled?: boolean;
    loading?: boolean;
  };
  /** Optional secondary action button */
  secondaryAction?: {
    label: string;
    onClick: (e?: React.MouseEvent) => void;
    icon?: React.ReactNode;
    variant?: 'primary' | 'secondary';
  };
  /**
   * Where the back button goes: the page this one is under (`/settings/users` from "Add user").
   * A page of the settings menu itself needs none, and gets none: without a `backPath`, or with
   * `/settings`, no button is drawn, since the shell's settings menu (or its "Settings / Go to"
   * bar on a narrower screen) is already the way back.
   */
  backPath?: string;
  /** Never draw the back button, whatever `backPath` says. */
  hideBackButton?: boolean;
  /** Content under the title and actions row: tabs, a note. */
  children?: React.ReactNode;
}

/**
 * A settings page's header, in the same language as PageHeader, which draws it: the eyebrow
 * ("SETTINGS"), the title (the page's h1, which a screen reader lists and the app focuses after
 * navigating), a line under it, the way back to the page it is under (if it is under one), and
 * up to two actions on the right, which drop under the title on a narrow screen.
 */
const SettingsPageHeader: React.FC<SettingsPageHeaderProps> = ({
  title,
  subtitle,
  eyebrow = 'Settings',
  primaryAction,
  secondaryAction,
  backPath,
  hideBackButton = false,
  children,
}) => (
  <PageHeader
    title={title}
    eyebrow={eyebrow}
    subtitle={subtitle}
    backLabel="Go back"
    {...(hideBackButton || backPath === undefined || backPath === SETTINGS_HOME ? {} : { backPath })}
    actions={
      (primaryAction || secondaryAction) && (
        <>
          {secondaryAction && (
            <Button
              size="3"
              onClick={secondaryAction.onClick}
              variant={secondaryAction.variant === 'primary' ? 'solid' : 'soft'}
              {...(secondaryAction.variant === 'primary' ? {} : { color: 'gray' as const })}
            >
              {secondaryAction.icon}
              <span>{secondaryAction.label}</span>
            </Button>
          )}
          {primaryAction && (
            <Button
              size="3"
              onClick={primaryAction.onClick}
              disabled={primaryAction.disabled ?? false}
              loading={primaryAction.loading ?? false}
            >
              {primaryAction.icon}
              <span>{primaryAction.label}</span>
            </Button>
          )}
        </>
      )
    }
  >
    {children}
  </PageHeader>
);

export default SettingsPageHeader;
