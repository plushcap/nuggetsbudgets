import { forwardRef, type ComponentPropsWithoutRef } from 'react';
import { Theme } from '@radix-ui/themes';
import { BRAND_CLASS, useThemeBrand } from '../contexts/ThemeContext';
import { cx } from './templateStyles';

type ThemeProps = ComponentPropsWithoutRef<typeof Theme>;
type SurfaceProps = Omit<ThemeProps, 'appearance' | 'accentColor' | 'grayColor' | 'panelBackground'>;

/**
 * The navy surface: the sidebar, a summary band, the page behind the sign-in card. Its children
 * render on navy with the dark theme's colours: light text, gold accents, and a plain solid
 * `<Button>` in gold with navy text.
 *
 * It is a dark Radix `<Theme>` nested in the page's, so the colour comes from the theme, not
 * from a background class, and it is navy whichever appearance the page has. Under the Nuggets
 * brand it carries the brand class and `navy-surface` (index.css: the navy itself is its
 * background, and a card or a field on it is raised a step). Under the Radix theme it is a
 * plain dark theme with the accent and gray the person picked.
 *
 * It draws a `div` with that background and nothing else: give it layout through `className`
 * (or `asChild` and one child that takes `className` and a ref).
 *
 *   <NavySurface className="rounded-[var(--radius-3)]">
 *     <Flex p="5" gap="5">…<Button>Gold, with navy text</Button>…</Flex>
 *   </NavySurface>
 *
 * Something light on it (the sign-in card) goes in a `PaperSurface`.
 */
export const NavySurface = forwardRef<HTMLDivElement, SurfaceProps>(function NavySurface({ className, ...props }, ref) {
  const brand = useThemeBrand() === 'nuggets';
  return <Theme ref={ref} appearance="dark" className={cx(brand && BRAND_CLASS, 'navy-surface', className)} {...props} />;
});

/**
 * A light theme nested in a `NavySurface`: what is inside it is drawn as on a light page, so a
 * `<Card>` in it is the white card, with ink text and the navy primary button. It paints no
 * background of its own; the card (or whatever it wraps) does.
 *
 *   <NavySurface>
 *     <PaperSurface><Card>Sign in…</Card></PaperSurface>
 *   </NavySurface>
 */
export const PaperSurface = forwardRef<HTMLDivElement, SurfaceProps>(function PaperSurface({ className, hasBackground = false, ...props }, ref) {
  return <Theme ref={ref} appearance="light" hasBackground={hasBackground} className={cx('paper-surface', className)} {...props} />;
});

export default NavySurface;
