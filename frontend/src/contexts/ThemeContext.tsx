import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { readStored, writeStored } from '../utils/storage';

// Appearance (light/dark), the brand, and the Radix Theme knobs the runtime picker drives.
export type Appearance = 'light' | 'dark';
/** What the appearance follows: one the person chose, or the system's. */
export type AppearanceChoice = Appearance | 'system';
/**
 * The theme: `nuggets`, the brand's navy and gold on paper (index.css redraws Radix's gold and
 * slate scales under `.nuggets-brand`), or `radix`, Radix's own scales with the accent and gray
 * the person picks.
 */
export type ThemeBrand = 'nuggets' | 'radix';
export type AccentColor =
  | 'tomato' | 'red' | 'ruby' | 'crimson' | 'pink' | 'plum' | 'purple' | 'violet'
  | 'iris' | 'indigo' | 'blue' | 'cyan' | 'teal' | 'jade' | 'green' | 'grass'
  | 'orange' | 'brown' | 'sky' | 'mint' | 'lime' | 'yellow' | 'amber' | 'gold'
  | 'bronze' | 'gray';
export type GrayColor = 'gray' | 'mauve' | 'slate' | 'sage' | 'olive' | 'sand' | 'auto';
export type ThemeRadius = 'none' | 'small' | 'medium' | 'large' | 'full';
export type PanelBackground = 'solid' | 'translucent';
export type Scaling = '90%' | '95%' | '100%' | '105%' | '110%';

export interface ThemePrefs {
  brand: ThemeBrand;
  appearance: Appearance;
  /** The Radix theme's accent; the Nuggets brand's is gold. */
  accentColor: AccentColor;
  /** The Radix theme's gray; the Nuggets brand's is its own slate. */
  grayColor: GrayColor;
  radius: ThemeRadius;
  panelBackground: PanelBackground;
  scaling: Scaling;
}

// The default is the Nuggets brand. The accent, gray and panel settings are the Radix theme's.
export const DEFAULT_THEME_PREFS: ThemePrefs = {
  brand: 'nuggets',
  appearance: 'light',
  accentColor: 'blue',
  grayColor: 'slate',
  radius: 'medium',
  panelBackground: 'translucent',
  scaling: '100%',
};

/** The class the brand's rules in index.css are keyed on: on <html>, and on the brand's <Theme>. */
export const BRAND_CLASS = 'nuggets-brand';

const PREFS_KEY = 'nuggets-theme-prefs';
const LEGACY_APPEARANCE_KEY = 'nuggets-theme';

interface ThemeContextType {
  /** Back-compat alias for prefs.appearance (existing consumers read `theme`). */
  theme: Appearance;
  toggleTheme: () => void;
  setTheme: (theme: Appearance) => void;
  /** The appearance the person chose, or `system` while it follows the system's. */
  appearanceChoice: AppearanceChoice;
  /** Choose an appearance, or `system` to follow the system's again. */
  setAppearanceChoice: (choice: AppearanceChoice) => void;
  /** Full theme preferences driving the Radix <Theme>. */
  prefs: ThemePrefs;
  setBrand: (b: ThemeBrand) => void;
  setAccentColor: (c: AccentColor) => void;
  setGrayColor: (c: GrayColor) => void;
  setRadius: (r: ThemeRadius) => void;
  setPanelBackground: (p: PanelBackground) => void;
  setScaling: (s: Scaling) => void;
  resetThemePrefs: () => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

function systemAppearance(): Appearance {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// What the user set: the theme knobs they changed, and an appearance only if they chose
// one; without it the appearance follows the system's. Falls back to the legacy
// appearance key, so existing users keep their setting.
function loadStoredPrefs(): Partial<ThemePrefs> {
  try {
    const raw = readStored('local', PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ThemePrefs>;
      // Anything but the two brands (a value from a later version) is the default.
      if (parsed.brand !== undefined && parsed.brand !== 'nuggets' && parsed.brand !== 'radix') delete parsed.brand;
      return parsed;
    }
  } catch {
    // ignore malformed JSON and fall through to the legacy key
  }
  const legacy = readStored('local', LEGACY_APPEARANCE_KEY);
  return legacy === 'light' || legacy === 'dark' ? { appearance: legacy } : {};
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [stored, setStored] = useState<Partial<ThemePrefs>>(loadStoredPrefs);
  const [system, setSystem] = useState<Appearance>(systemAppearance);
  const prefs = useMemo<ThemePrefs>(
    () => ({ ...DEFAULT_THEME_PREFS, appearance: system, ...stored }),
    [stored, system],
  );

  // Apply the appearance class to <html>.
  useEffect(() => {
    const root = window.document.documentElement;
    root.classList.remove('light', 'dark');
    root.classList.add(prefs.appearance);
  }, [prefs.appearance]);

  // And the brand's: Radix portals a dialog or a menu to <body>, outside the root <Theme>, so
  // the class the brand's CSS is keyed on has to be above both.
  useEffect(() => {
    window.document.documentElement.classList.toggle(BRAND_CLASS, prefs.brand === 'nuggets');
  }, [prefs.brand]);

  // Persist only what the user set. Once the prefs are stored, the legacy appearance key
  // (folded into them by loadStoredPrefs) is never read again, so it goes.
  useEffect(() => {
    if (writeStored('local', PREFS_KEY, JSON.stringify(stored))) {
      writeStored('local', LEGACY_APPEARANCE_KEY, null);
    }
  }, [stored]);

  // Track the system appearance; it applies while the user hasn't chosen one.
  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (e: MediaQueryListEvent) => setSystem(e.matches ? 'dark' : 'light');
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    } else if (mediaQuery.addListener) {
      mediaQuery.addListener(handleChange);
      return () => mediaQuery.removeListener(handleChange);
    }
  }, []);

  const update = <K extends keyof ThemePrefs>(key: K, value: ThemePrefs[K]) =>
    setStored((prev) => ({ ...prev, [key]: value }));

  const value: ThemeContextType = {
    theme: prefs.appearance,
    toggleTheme: () => update('appearance', prefs.appearance === 'light' ? 'dark' : 'light'),
    setTheme: (t) => update('appearance', t),
    appearanceChoice: stored.appearance ?? 'system',
    setAppearanceChoice: (choice) =>
      setStored((prev) => {
        if (choice !== 'system') return { ...prev, appearance: choice };
        const rest = { ...prev };
        delete rest.appearance;
        return rest;
      }),
    prefs,
    setBrand: (b) => update('brand', b),
    setAccentColor: (c) => update('accentColor', c),
    setGrayColor: (c) => update('grayColor', c),
    setRadius: (r) => update('radius', r),
    setPanelBackground: (p) => update('panelBackground', p),
    setScaling: (s) => update('scaling', s),
    resetThemePrefs: () => setStored({}),
  };

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}

/**
 * The brand in use, for a component that only needs that (NavySurface): the default brand where
 * there is no ThemeProvider (a component rendered alone in a test), rather than a throw.
 */
export function useThemeBrand(): ThemeBrand {
  return useContext(ThemeContext)?.prefs.brand ?? DEFAULT_THEME_PREFS.brand;
}
