import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * The Nuggets brand's scales (index.css, under `.nuggets-brand`): the gray (Radix's slate,
 * redrawn from warm paper to navy ink) and the gold, in light and dark. jsdom doesn't cascade
 * Radix's variables, so this reads the CSS: each block is whole, each alpha step composites to
 * its solid one, the anchors are the design's, and the Radix theme's own dark rules don't reach
 * the brand.
 */
const css = fs.readFileSync(path.resolve(import.meta.dirname, '../index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const block = (selector: string) => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
};
const variables = (body: string) =>
  new Map([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1] ?? '', (m[2] ?? '').trim()] as const));

const light = variables(block('.nuggets-brand.light,\n.nuggets-brand .light'));
const dark = variables(block('.nuggets-brand.dark,\n.nuggets-brand .dark'));
/** The tokens under the Radix theme: the `.radix-themes` rule that sets them (another sets the fonts). */
const radixFallbacks = variables(/\n\.radix-themes \{([^}]*--primary-9:[^}]*)\}/.exec(css)?.[1] ?? '');

const channels = (hex: string) => {
  const h = hex.slice(1);
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((at) => parseInt(h.slice(at, at + 2), 16));
  const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a };
};
/** `top` (with its alpha) over the opaque `bottom`, as 0-255 channels. */
const over = (top: string, bottom: string) => {
  const t = channels(top);
  const u = channels(bottom);
  return [t.r * t.a + u.r * (1 - t.a), t.g * t.a + u.g * (1 - t.a), t.b * t.a + u.b * (1 - t.a)];
};
const STEPS = Array.from({ length: 12 }, (_, i) => i + 1);

describe.each([
  ['paper (light)', light, { slate: '#ffffff', gold: '#ffffff' }],
  ['navy (dark)', dark, { slate: dark.get('--slate-1') ?? '', gold: dark.get('--gold-1') ?? '' }],
] as const)('the Nuggets brand scales: %s', (_name, scope, bases) => {
  it.each(['slate', 'gold'] as const)('%s has twelve solid and twelve alpha steps, as hex', (hue) => {
    for (const step of STEPS) {
      expect(scope.get(`--${hue}-${step}`), `--${hue}-${step}`).toMatch(/^#[0-9a-f]{6}$/);
      expect(scope.get(`--${hue}-a${step}`), `--${hue}-a${step}`).toMatch(/^#[0-9a-f]{8}$/);
    }
    // And what Radix reads beside the steps.
    for (const part of ['contrast', 'surface', 'indicator', 'track']) expect(scope.has(`--${hue}-${part}`), part).toBe(true);
  });

  it.each(['slate', 'gold'] as const)('each %s alpha step composites to its solid step', (hue) => {
    for (const step of STEPS) {
      const solid = channels(scope.get(`--${hue}-${step}`) ?? '');
      const composite = over(scope.get(`--${hue}-a${step}`) ?? '', bases[hue]);
      [solid.r, solid.g, solid.b].forEach((channel, i) =>
        expect(Math.abs((composite[i] ?? 0) - channel), `--${hue}-a${step}`).toBeLessThanOrEqual(1),
      );
    }
  });

  it('each status tint it redraws has its alpha step, which composites to it over white', () => {
    for (const name of [...scope.keys()].filter((key) => /^--(?:red|amber|green)-a[34]$/.test(key))) {
      const solid = channels(scope.get(name.replace(/-a(\d+)$/, '-$1')) ?? '');
      const composite = over(scope.get(name) ?? '', '#ffffff');
      [solid.r, solid.g, solid.b].forEach((channel, i) => expect(Math.abs((composite[i] ?? 0) - channel), name).toBeLessThanOrEqual(1));
    }
  });

  it('text on a gold fill is navy', () => {
    expect(scope.get('--gold-contrast')).toBe('#0c1a2e');
    expect(scope.get('--gold-9')).toBe('#c8a24a');
  });

  it('sets the page, the panels, the primary fill, the tokens pages use and the chart series', () => {
    for (const name of [
      '--color-background', '--color-panel-solid', '--color-panel-translucent', '--color-surface', '--color-overlay',
      '--primary-9', '--primary-10', '--primary-contrast', '--hairline', '--hairline-soft', '--surface-subtle', '--gold-label',
    ]) {
      expect(scope.has(name), name).toBe(true);
    }
    for (const step of STEPS) expect(scope.get(`--chart-${step}`), `--chart-${step}`).toMatch(/^#[0-9a-f]{6}$/);
    // Twelve series a reader can tell apart: no colour twice.
    expect(new Set(STEPS.map((step) => scope.get(`--chart-${step}`))).size).toBe(12);
  });
});

describe('the Nuggets brand: the design\'s anchors', () => {
  it('paper: a warm page, white cards, hairlines, navy ink, and a navy primary button', () => {
    expect(light.get('--color-background')).toBe('#f4f2ed');
    expect(light.get('--slate-2')).toBe('#f4f2ed');
    expect(light.get('--color-panel-solid')).toBe('#ffffff');
    expect(light.get('--slate-6')).toBe('#e4e0d7');
    expect(light.get('--slate-7')).toBe('#d6d1c5');
    expect(light.get('--slate-11')).toBe('#5a616e');
    expect(light.get('--slate-12')).toBe('#0f1a2b');
    expect(light.get('--gold-11')).toBe('#7a5a14');
    expect(light.get('--primary-9')).toBe('#0c1a2e');
    expect(light.get('--primary-contrast')).toBe('#ffffff');
  });

  it('navy: the navy surface is step 2, and the primary button is gold with navy text', () => {
    expect(dark.get('--slate-2')).toBe('#0c1a2e');
    expect(dark.get('--color-background')).toBe('var(--slate-1)');
    expect(dark.get('--primary-9')).toBe('var(--gold-9)');
    expect(dark.get('--primary-contrast')).toBe('#0c1a2e');
    // NavySurface: the navy itself is the background.
    expect(variables(block('.nuggets-brand .navy-surface,\n.nuggets-brand.navy-surface')).get('--color-background')).toBe('var(--slate-2)');
  });

  it('both appearances set the same variables, so a nested theme never inherits the other\'s', () => {
    expect([...dark.keys()].filter((name) => !light.has(name))).toEqual([]);
    // Light alone redraws the fill steps of red, green and amber, two tints and step 12; dark keeps Radix's.
    expect([...light.keys()].filter((name) => !dark.has(name)).every((name) => /^--(?:red|green|amber)-(?:a?3|a?4|9|10|a?12)$/.test(name))).toBe(true);
  });

  it('gives the Radix theme the tokens too, from its own steps', () => {
    for (const name of ['--primary-9', '--primary-10', '--primary-contrast', '--hairline', '--hairline-soft', '--surface-subtle', '--gold-label']) {
      expect(radixFallbacks.get(name), name).toMatch(/^var\(--(?:accent|gray)-/);
    }
  });
});

describe('the two themes never fight', () => {
  it("the Radix theme's dark grays, input border and row-hover shift leave the brand alone", () => {
    // No rule sets a gray step on a bare .dark any more: each is scoped away from the brand.
    expect(css).not.toMatch(/(?:^|\n)\.dark,\s*\.dark-theme\s*\{/);
    expect(css).toContain('\n:is(.dark, .dark-theme):not(.nuggets-brand, .nuggets-brand *) {');
    const settingA7 = [...css.matchAll(/([^{}]*)\{[^}]*--gray-a7:[^}]*\}/g)].map((m) => m[1] ?? '');
    expect(settingA7).toHaveLength(1);
    for (const selectors of settingA7) expect(selectors).toContain(':is(.dark, .dark-theme):not(.nuggets-brand, .nuggets-brand *)');
    const shifting = [...css.matchAll(/([^{}]*)\{[^}]*--accent-11: var\(--accent-12\);[^}]*\}/g)].map((m) => m[1] ?? '');
    expect(shifting).toHaveLength(1);
    // Its three selectors each start at a root that isn't the brand's.
    for (const selectors of shifting) expect(selectors.match(/:root:not\(\.nuggets-brand\)/g)).toHaveLength(3);
  });

  it('the brand redraws its scales (slate, gold), never --gray-* or --accent-* themselves, so Radix maps them as ever', () => {
    for (const scope of [light, dark]) {
      expect([...scope.keys()].filter((name) => /^--(?:gray|accent)-(?:a?\d+)$/.test(name))).toEqual([]);
    }
  });

  it('every component rule of the brand is under .nuggets-brand', () => {
    const start = css.indexOf('\n.nuggets-brand.light,');
    const rules = [...css.slice(start).matchAll(/(?:^|\})\s*([^{}@]+)\{/g)].map((m) => (m[1] ?? '').trim()).filter(Boolean);
    const outside = rules
      .flatMap((list) => list.split(/,\s*\n/))
      .map((selector) => selector.trim())
      .filter((selector) => !selector.startsWith('.nuggets-brand') && !['.caps-label', '.nugget-spinner-ring'].includes(selector));
    expect(outside).toEqual([]);
  });
});
