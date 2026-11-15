import { Theme } from '@radix-ui/themes';
import { ReactNode } from 'react';
import { BRAND_CLASS, useTheme } from './contexts/ThemeContext';

/**
 * The app's Radix <Theme>, driven by ThemeContext (the theme settings on the General page).
 *
 * Two themes:
 * - `nuggets` (the default): the brand's navy and gold on warm paper. Radix gets
 *   accentColor="gold" and grayColor="slate" plus the class `nuggets-brand`, under which
 *   index.css redraws those two scales and the look of the components (buttons, cards, tables,
 *   segmented controls...). Panels are solid: a card is white, not a translucent wash.
 * - `radix`: Radix's own scales, with the accent, gray and panel background the person picks.
 *
 * Appearance (light or dark), radius and scaling apply to both.
 *
 * Every colour comes from this theme (CLAUDE.md, Idiom A): Radix props, or its CSS
 * variables (`var(--accent-9)`, `var(--gray-11)`) in an arbitrary Tailwind class, so the
 * runtime theme picker drives it. No static Tailwind colours.
 */

interface NuggetsThemeProps {
  children: ReactNode;
}

export function NuggetsTheme({ children }: NuggetsThemeProps) {
  const { prefs } = useTheme();
  const brand = prefs.brand === 'nuggets';

  return (
    <Theme
      appearance={prefs.appearance}
      accentColor={brand ? 'gold' : prefs.accentColor}
      grayColor={brand ? 'slate' : prefs.grayColor}
      radius={prefs.radius}
      scaling={prefs.scaling}
      panelBackground={brand ? 'solid' : prefs.panelBackground}
      {...(brand ? { className: BRAND_CLASS } : {})}
    >
      {children}
    </Theme>
  );
}

/**
 * Usage (Idiom A — see CLAUDE.md):
 *
 * Radix components (Button, Card, Dialog, etc.) get colour/size from props.
 * Tailwind is a thin utility layer only:
 * - Layout via Radix primitives (Flex/Grid/Box/Container); Tailwind for gradients,
 *   keyframe animations, and text/render effects (truncate, line-clamp, object-cover).
 * - Residual raw elements take colour from Radix CSS vars via arbitrary classes
 *   (e.g. text-[var(--gray-11)], bg-[var(--accent-3)]) — never dark-mode classes or static colours.
 */
