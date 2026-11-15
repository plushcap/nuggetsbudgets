import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider, useTheme, useThemeBrand } from '../ThemeContext';

// A matchMedia whose "prefers dark" answer the test can flip, firing 'change'.
let systemDark = false;
let listeners: ((e: MediaQueryListEvent) => void)[] = [];
const originalMatchMedia = window.matchMedia;

const setSystemDark = (dark: boolean) => {
  systemDark = dark;
  act(() => listeners.forEach((l) => l({ matches: dark } as MediaQueryListEvent)));
};

function Probe() {
  const { theme, setTheme, setAccentColor, prefs, setBrand, appearanceChoice, setAppearanceChoice, resetThemePrefs } = useTheme();
  return (
    <>
      <span data-testid="theme">{theme}</span>
      <span data-testid="brand">{prefs.brand}</span>
      <span data-testid="choice">{appearanceChoice}</span>
      <button onClick={() => setTheme('light')}>light</button>
      <button onClick={() => setTheme('dark')}>dark</button>
      <button onClick={() => setAccentColor('green')}>green</button>
      <button onClick={() => setBrand('radix')}>radix</button>
      <button onClick={() => setBrand('nuggets')}>nuggets</button>
      <button onClick={() => setAppearanceChoice('system')}>system</button>
      <button onClick={resetThemePrefs}>reset</button>
    </>
  );
}

function BrandProbe() {
  return <span data-testid="lone-brand">{useThemeBrand()}</span>;
}

const renderProbe = () =>
  render(
    <ThemeProvider>
      <Probe />
    </ThemeProvider>,
  );

beforeEach(() => {
  systemDark = false;
  listeners = [];
  localStorage.clear();
  document.documentElement.className = '';
  window.matchMedia = ((query: string) => ({
    matches: systemDark,
    media: query,
    addEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => listeners.push(l),
    removeEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => {
      listeners = listeners.filter((x) => x !== l);
    },
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

describe('ThemeProvider appearance', () => {
  it('follows the system appearance until the user chooses one', () => {
    renderProbe();
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
    setSystemDark(true);
    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    expect(document.documentElement).toHaveClass('dark');
    // Changing another theme setting doesn't pin the appearance.
    act(() => screen.getByRole('button', { name: 'green' }).click());
    setSystemDark(false);
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
    expect(JSON.parse(localStorage.getItem('nuggets-theme-prefs')!)).toEqual({ accentColor: 'green' });
  });

  it('keeps the chosen appearance when the system changes, and across reloads', () => {
    const { unmount } = renderProbe();
    act(() => screen.getByRole('button', { name: 'light' }).click());
    setSystemDark(true);
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
    unmount();
    renderProbe();
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
  });

  it('keeps a legacy stored appearance, moving it into the prefs', () => {
    localStorage.setItem('nuggets-theme', 'dark');
    renderProbe();
    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    expect(JSON.parse(localStorage.getItem('nuggets-theme-prefs')!)).toEqual({ appearance: 'dark' });
    expect(localStorage.getItem('nuggets-theme')).toBeNull();
  });

  it('never writes the legacy appearance key', () => {
    renderProbe();
    act(() => screen.getByRole('button', { name: 'dark' }).click());
    expect(JSON.parse(localStorage.getItem('nuggets-theme-prefs')!)).toEqual({ appearance: 'dark' });
    expect(localStorage.getItem('nuggets-theme')).toBeNull();
  });

  it('works when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    renderProbe();
    act(() => screen.getByRole('button', { name: 'light' }).click());
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
  });
});

describe('ThemeProvider brand', () => {
  const click = (name: string) => act(() => screen.getByRole('button', { name }).click());

  it('is the Nuggets brand by default, with its class on <html> for the portals', () => {
    renderProbe();
    expect(screen.getByTestId('brand')).toHaveTextContent('nuggets');
    expect(document.documentElement).toHaveClass('nuggets-brand');
    // Nothing is stored until the person chooses.
    expect(JSON.parse(localStorage.getItem('nuggets-theme-prefs')!)).toEqual({});
  });

  it('switches to the Radix theme and back, and remembers it', () => {
    const { unmount } = renderProbe();
    click('radix');
    expect(screen.getByTestId('brand')).toHaveTextContent('radix');
    expect(document.documentElement).not.toHaveClass('nuggets-brand');
    expect(JSON.parse(localStorage.getItem('nuggets-theme-prefs')!)).toEqual({ brand: 'radix' });
    unmount();
    renderProbe();
    expect(screen.getByTestId('brand')).toHaveTextContent('radix');
    expect(document.documentElement).not.toHaveClass('nuggets-brand');
    click('nuggets');
    expect(document.documentElement).toHaveClass('nuggets-brand');
  });

  it('keeps the accent someone picked before the brand, for when they choose the Radix theme', () => {
    localStorage.setItem('nuggets-theme-prefs', JSON.stringify({ accentColor: 'green', appearance: 'dark' }));
    renderProbe();
    expect(screen.getByTestId('brand')).toHaveTextContent('nuggets');
    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    click('radix');
    expect(JSON.parse(localStorage.getItem('nuggets-theme-prefs')!)).toEqual({ accentColor: 'green', appearance: 'dark', brand: 'radix' });
  });

  it('takes a stored brand it doesn\'t know for the default', () => {
    localStorage.setItem('nuggets-theme-prefs', JSON.stringify({ brand: 'neon' }));
    renderProbe();
    expect(screen.getByTestId('brand')).toHaveTextContent('nuggets');
    expect(document.documentElement).toHaveClass('nuggets-brand');
  });

  it('goes back to following the system when "system" is chosen', () => {
    renderProbe();
    expect(screen.getByTestId('choice')).toHaveTextContent('system');
    click('dark');
    expect(screen.getByTestId('choice')).toHaveTextContent('dark');
    setSystemDark(false);
    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    click('system');
    expect(screen.getByTestId('choice')).toHaveTextContent('system');
    expect(screen.getByTestId('theme')).toHaveTextContent('light');
    setSystemDark(true);
    expect(screen.getByTestId('theme')).toHaveTextContent('dark');
    expect(JSON.parse(localStorage.getItem('nuggets-theme-prefs')!)).toEqual({});
  });

  it('resets to the brand', () => {
    renderProbe();
    click('radix');
    click('green');
    click('reset');
    expect(screen.getByTestId('brand')).toHaveTextContent('nuggets');
    expect(document.documentElement).toHaveClass('nuggets-brand');
  });

  it('useThemeBrand answers the default brand without a provider, and the chosen one inside it', () => {
    const { unmount } = render(<BrandProbe />);
    expect(screen.getByTestId('lone-brand')).toHaveTextContent('nuggets');
    unmount();
    localStorage.setItem('nuggets-theme-prefs', JSON.stringify({ brand: 'radix' }));
    render(
      <ThemeProvider>
        <BrandProbe />
      </ThemeProvider>,
    );
    expect(screen.getByTestId('lone-brand')).toHaveTextContent('radix');
  });
});
