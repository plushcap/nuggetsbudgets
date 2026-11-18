import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { MODEL_TAX_TREATMENTS, type ProjectionYear } from '@nuggets/shared';
import { BurnDownChart, IncomeSpendingChart, badgeRows, badgeRowsNeeded } from '../RetirementCharts';

// ResponsiveLine measures its container, which jsdom lays out at 0×0: draw the real chart at a
// phone's width instead (390px less the page's gutters and the card's padding).
const WIDTH = 330;
vi.mock('@nivo/line', async (importOriginal) => {
  const { Line } = await importOriginal<typeof import('@nivo/line')>();
  type LineProps = ComponentProps<typeof Line>;
  return {
    ResponsiveLine: (props: Omit<LineProps, 'width' | 'height'>) => <Line {...(props as LineProps)} width={WIDTH} height={300} animate={false} />,
  };
});
vi.mock('@nivo/bar', async (importOriginal) => {
  const { Bar } = await importOriginal<typeof import('@nivo/bar')>();
  type BarProps = ComponentProps<typeof Bar>;
  return {
    ResponsiveBar: (props: Omit<BarProps, 'width' | 'height'>) => <Bar {...(props as BarProps)} width={WIDTH} height={300} animate={false} />,
  };
});
vi.mock('../../../contexts/ThemeContext', () =>({ useTheme: () => ({ theme: 'light' }) }));
// A phone: the chart's narrow margins.
vi.mock('../../../hooks/useMediaQuery', () => ({ useMediaQuery: () => true }));

/** The years the chart reads (the year, its balances and their total), from 2027 on. */
const yearsOf = (length: number) =>
  Array.from({ length }, (_, at) => {
    const balances = Object.fromEntries(MODEL_TAX_TREATMENTS.map((t) => [t, t === 'traditional' ? 100_000_00 : 0]));
    return { year: 2027 + at, balances, total_balance_cents: 100_000_00 } as unknown as ProjectionYear;
  });
const years = yearsOf(40);

/** The badges drawn: their marker's year, number and circle. */
const badgesIn = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-marker-year]')].map((g) => {
    const circle = g.querySelector('circle');
    return {
      year: g.getAttribute('data-marker-year'),
      number: g.querySelector('text')?.textContent,
      cx: Number(circle?.getAttribute('cx')),
      cy: Number(circle?.getAttribute('cy')),
      r: Number(circle?.getAttribute('r')),
    };
  });
/** How far the plot sits below the drawing's top: the room above it. */
const plotOffset = (container: HTMLElement) =>
  Number(/translate\(\s*[-\d.]+\s*,\s*([-\d.]+)\s*\)/.exec(container.querySelector('svg g[transform]')?.getAttribute('transform') ?? '')?.[1]);
const expectApartAndInside = (container: HTMLElement) => {
  const badges = badgesIn(container);
  const top = plotOffset(container);
  for (const b of badges) {
    expect(b.cy).toBeLessThan(0);
    expect(b.cy - b.r).toBeGreaterThanOrEqual(-top);
  }
  for (const [at, a] of badges.entries()) {
    for (const b of badges.slice(at + 1)) expect(Math.hypot(a.cx - b.cx, a.cy - b.cy), `${a.year} and ${b.year}`).toBeGreaterThanOrEqual(a.r + b.r);
  }
  return badges;
};

describe('badgeRows', () => {
  it('keeps badges that clear each other on the first row', () => {
    expect(badgeRows([0, 20, 40], 16)).toEqual([0, 0, 0]);
  });

  it('puts a badge too close to the last one on the next row, and returns to the first when it clears it', () => {
    expect(badgeRows([0, 8, 16, 30], 16)).toEqual([0, 1, 0, 1]);
    expect(badgeRows([0, 8, 12, 50], 16)).toEqual([0, 1, 2, 0]);
  });

  it('beyond the last row, overlaps the row whose badge is furthest away', () => {
    expect(badgeRows([0, 4, 8, 12], 16, 3)).toEqual([0, 1, 2, 0]);
  });
});

describe('BurnDownChart markers', () => {
  const markers = [
    { year: 2035, label: 'Morgan and Sasha retire' },
    { year: 2036, label: 'Morgan and Sasha claim SS' },
    { year: 2037, label: 'Riley retires · Riley claims SS' },
    { year: 2060, label: 'Sasha’s pension starts' },
    { year: 2099, label: 'After the last year: not shown' },
  ];

  it('spells each marked year out in full under the chart, numbered as its badge', () => {
    render(<BurnDownChart years={years} markers={markers} />);
    const key = screen.getByRole('list', { name: 'Marked years' });
    expect(within(key).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '12035 Morgan and Sasha retire',
      '22036 Morgan and Sasha claim SS',
      '32037 Riley retires · Riley claims SS',
      '42060 Sasha’s pension starts',
    ]);
  });

  it('draws a numbered badge at each marked year inside the chart, none overlapping, at a phone’s width', () => {
    const { container } = render(<BurnDownChart years={years} markers={markers} />);
    // Above the plot, within the drawing, and three markers a year apart (about 7px here) stacked.
    expect(expectApartAndInside(container).map((b) => [b.year, b.number])).toEqual([
      ['2035', '1'],
      ['2036', '2'],
      ['2037', '3'],
      ['2060', '4'],
    ]);
    // The label isn't drawn along the line any more (where a long one was clipped).
    expect(container.querySelector('svg')?.textContent).not.toContain('claim SS');
  });

  it('keeps badges apart over a long plan on a phone: four and six markers in consecutive years', () => {
    const long = yearsOf(70);
    const four = [2055, 2056, 2057, 2058].map((year) => ({ year, label: `Marker ${year}` }));
    let view = render(<BurnDownChart years={long} markers={four} />);
    expect(expectApartAndInside(view.container)).toHaveLength(4);
    view.unmount();
    const six = [2055, 2056, 2057, 2058, 2059, 2060].map((year) => ({ year, label: `Marker ${year}` }));
    view = render(<BurnDownChart years={long} markers={six} />);
    expect(expectApartAndInside(view.container)).toHaveLength(6);
  });

  it('keeps room above the plot for only the rows the badges need', () => {
    const spread = [2030, 2045, 2060].map((year) => ({ year, label: `Marker ${year}` }));
    expect(badgeRowsNeeded(spread.map((m) => m.year), years.map((y) => y.year), 240)).toBe(1);
    expect(badgeRowsNeeded([2035, 2036, 2037], years.map((y) => y.year), 240)).toBe(3);
    const { container } = render(<BurnDownChart years={years} markers={spread} />);
    expect(plotOffset(container)).toBe(6 + 17);
  });

  it('draws no key without markers', () => {
    render(<BurnDownChart years={years} markers={[]} />);
    expect(screen.queryByRole('list', { name: 'Marked years' })).toBeNull();
  });
});

describe('IncomeSpendingChart’s lines', () => {
  /** A year of income and spending: salary, spending, taxes and savings while `working`; withdrawals alone after. */
  const flowYear = (year: number, working: boolean): ProjectionYear => {
    const zero = Object.fromEntries(MODEL_TAX_TREATMENTS.map((t) => [t, 0])) as ProjectionYear['withdrawals'];
    return {
      year,
      months: 12,
      balances: zero,
      total_balance_cents: 0,
      social_security_by_person: [],
      income: { salary_cents: working ? 8_000_000 : 0, social_security_cents: 0, pension_annuity_cents: 0, other_cents: 0, total_cents: working ? 8_000_000 : 0 },
      spending: { essential_cents: working ? 4_000_000 : 0, optional_cents: working ? 1_000_000 : 0, total_cents: working ? 5_000_000 : 0, healthcare_cents: 0, medical_cents: 0 },
      withdrawals: { ...zero, traditional: working ? 0 : 3_000_000 },
      withdrawals_total_cents: working ? 0 : 3_000_000,
      contributions_cents: working ? 1_000_000 : 0,
      surplus_cents: 0,
      taxes_cents: working ? 2_000_000 : 0,
      shortfall_cents: 0,
    } as unknown as ProjectionYear;
  };

  it('draws every year of each line, a year of nothing at 0, never a NaN', () => {
    const flowYears = [2027, 2028, 2029, 2030, 2031, 2032].map((year, at) => flowYear(year, at % 2 === 0));
    // A year of no money at all has no bar.
    flowYears.push({ ...flowYear(2033, false), withdrawals_total_cents: 0 });
    const { container } = render(<IncomeSpendingChart years={flowYears} />);
    const paths = [...container.querySelectorAll('path[fill="none"][stroke-width="2"]')].map((p) => p.getAttribute('d') ?? '');
    expect(paths).toHaveLength(4);
    for (const d of paths) {
      expect(d).not.toMatch(/NaN/);
      expect(d.match(/[ML]/g)).toHaveLength(flowYears.length);
    }
  });
});
