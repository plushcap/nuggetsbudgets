import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button, Card } from '@radix-ui/themes';
import { ThemeProvider } from '../../contexts/ThemeContext';
import { NuggetsTheme } from '../../theme';
import NavySurface, { PaperSurface } from '../NavySurface';

/**
 * NavySurface is a dark Radix theme nested in the page's. The colours are index.css's (jsdom
 * doesn't cascade them; brandScales.test.ts reads the CSS): this checks what the CSS is keyed
 * on, the classes and attributes each theme element carries.
 */
const app = (children: React.ReactNode) =>
  render(
    <ThemeProvider>
      <NuggetsTheme>{children}</NuggetsTheme>
    </ThemeProvider>,
  );

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = '';
});

describe('NuggetsTheme', () => {
  it('is the Nuggets brand by default: gold on slate, solid panels, the brand class', () => {
    app(<span>page</span>);
    const root = document.querySelector('[data-is-root-theme="true"]')!;
    expect(root).toHaveClass('radix-themes', 'nuggets-brand');
    expect(root).toHaveAttribute('data-accent-color', 'gold');
    expect(root).toHaveAttribute('data-gray-color', 'slate');
    expect(root).toHaveAttribute('data-panel-background', 'solid');
  });

  it('is Radix\'s own theme, with the accent and gray picked, when that is chosen', () => {
    localStorage.setItem('nuggets-theme-prefs', JSON.stringify({ brand: 'radix', accentColor: 'iris', grayColor: 'sand', appearance: 'dark' }));
    app(<span>page</span>);
    const root = document.querySelector('[data-is-root-theme="true"]')!;
    expect(root).not.toHaveClass('nuggets-brand');
    expect(root).toHaveClass('dark');
    expect(root).toHaveAttribute('data-accent-color', 'iris');
    expect(root).toHaveAttribute('data-gray-color', 'sand');
    expect(root).toHaveAttribute('data-panel-background', 'translucent');
  });
});

describe('NavySurface', () => {
  it('nests a dark theme carrying the brand class, with its own background, whatever the page\'s appearance', () => {
    localStorage.setItem('nuggets-theme-prefs', JSON.stringify({ appearance: 'light' }));
    app(
      <NavySurface data-testid="navy" className="rounded-[var(--radius-3)]">
        <Button>Add transaction</Button>
      </NavySurface>,
    );
    const navy = screen.getByTestId('navy');
    expect(navy).toHaveClass('radix-themes', 'dark', 'nuggets-brand', 'navy-surface', 'rounded-[var(--radius-3)]');
    expect(navy).not.toHaveClass('light');
    expect(navy).toHaveAttribute('data-has-background', 'true');
    expect(navy).toHaveAttribute('data-accent-color', 'gold');
    expect(navy).toHaveAttribute('data-is-root-theme', 'false');
    // The primary button in it is a plain solid Button: no color of its own, so the brand's
    // rule draws it in the surface's primary fill (gold, with navy text).
    const button = screen.getByRole('button', { name: 'Add transaction' });
    expect(navy).toContainElement(button);
    expect(button).toHaveClass('rt-variant-solid');
    expect(button.getAttribute('data-accent-color') ?? '').toBe('');
  });

  it('is a plain dark theme, without the brand class, under the Radix theme', () => {
    localStorage.setItem('nuggets-theme-prefs', JSON.stringify({ brand: 'radix', accentColor: 'iris' }));
    app(<NavySurface data-testid="navy">x</NavySurface>);
    const navy = screen.getByTestId('navy');
    expect(navy).toHaveClass('radix-themes', 'dark');
    expect(navy).not.toHaveClass('nuggets-brand');
    expect(navy).toHaveAttribute('data-accent-color', 'iris');
  });

  it('renders without a ThemeProvider, as the brand (a component tested alone)', () => {
    render(<NavySurface data-testid="navy">x</NavySurface>);
    expect(screen.getByTestId('navy')).toHaveClass('dark', 'nuggets-brand', 'navy-surface');
  });

  it('PaperSurface nests a light theme in it, with no background of its own, for a white card', () => {
    app(
      <NavySurface data-testid="navy">
        <PaperSurface data-testid="paper">
          <Card>Sign in</Card>
        </PaperSurface>
      </NavySurface>,
    );
    const paper = screen.getByTestId('paper');
    expect(screen.getByTestId('navy')).toContainElement(paper);
    expect(paper).toHaveClass('radix-themes', 'light', 'paper-surface');
    expect(paper).not.toHaveClass('dark');
    expect(paper).toHaveAttribute('data-has-background', 'false');
  });
});
