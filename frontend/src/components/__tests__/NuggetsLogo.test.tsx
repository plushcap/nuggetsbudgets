import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import fs from 'fs';
import path from 'path';
import { Theme } from '@radix-ui/themes';
import NuggetsLogo from '../NuggetsLogo';
import NuggetSpinner from '../NuggetSpinner';

const src = path.resolve(import.meta.dirname, '../..');

describe('NuggetsLogo', () => {
  it('draws the mark from the SVG asset, at the size asked, as decoration', () => {
    const { container } = render(<NuggetsLogo size={24} className="shrink-0" />);
    const mark = container.querySelector('img')!;
    expect(mark.getAttribute('src')).toMatch(/nuggets-mark.*\.svg|^data:image\/svg\+xml/);
    expect(mark).toHaveAttribute('width', '24');
    expect(mark).toHaveAttribute('height', '24');
    expect(mark).toHaveAttribute('alt', '');
    expect(mark).toHaveClass('shrink-0');
    expect(screen.queryByText('NUGGETS')).toBeNull();
  });

  it('adds the wordmark in theme text when asked, and drops its second line for a narrow bar', () => {
    const { rerender } = render(
      <Theme>
        <NuggetsLogo size={30} wordmark />
      </Theme>,
    );
    // The words take their colour from the theme: the surface's text, and gold.
    expect(screen.getByText('NUGGETS')).toHaveClass('text-[var(--gray-12)]');
    expect(screen.getByText('FAMILY FINANCE')).toHaveClass('text-[var(--gold-label)]');
    rerender(
      <Theme>
        <NuggetsLogo size={26} wordmark hideTagline />
      </Theme>,
    );
    expect(screen.getByText('NUGGETS')).toBeInTheDocument();
    expect(screen.queryByText('FAMILY FINANCE')).toBeNull();
  });

  it('the spinner is the mark in a turning ring', () => {
    const { container } = render(
      <Theme>
        <NuggetSpinner size={32} />
      </Theme>,
    );
    expect(container.querySelector('img')).toHaveAttribute('width', '32');
    expect(container.querySelector('.nugget-spinner-ring')).toHaveClass('animate-spin');
  });

  it('the mark is the faceted hexagon, and the favicon is the same artwork', () => {
    const mark = fs.readFileSync(path.join(src, 'assets/nuggets-mark.svg'), 'utf8');
    expect(mark).toContain('points="14,2 25,8.5 25,19.5 14,26 3,19.5 3,8.5"');
    expect(mark.match(/<polygon/g)).toHaveLength(4);
    const favicon = fs.readFileSync(path.join(src, '../public/favicon.svg'), 'utf8');
    const shapes = (svg: string) => svg.slice(svg.indexOf('<defs>'), svg.indexOf('</svg>'));
    expect(shapes(favicon)).toBe(shapes(mark));
  });

  it('keeps its colours in the asset and the stylesheet: neither component writes one', () => {
    for (const file of ['components/NuggetsLogo.tsx', 'components/NuggetSpinner.tsx']) {
      const source = fs.readFileSync(path.join(src, file), 'utf8');
      expect(source, file).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    }
  });

  it('the page names the brand\'s navy as its theme colour, in the document and the manifest', () => {
    const html = fs.readFileSync(path.join(src, '../index.html'), 'utf8');
    expect(html).toMatch(/<meta name="theme-color" content="#0C1A2E" \/>/);
    const manifest = JSON.parse(fs.readFileSync(path.join(src, '../public/manifest.json'), 'utf8')) as { theme_color: string; icons: { src: string }[] };
    expect(manifest.theme_color).toBe('#0C1A2E');
    for (const icon of manifest.icons) expect(fs.existsSync(path.join(src, '../public', icon.src)), icon.src).toBe(true);
  });
});
