import { describe, expect, it } from 'vitest';
import { FIGURES_MAX_AGE_MONTHS, RETIREMENT_FIGURES, oldestFigureAsOf, staleFigures } from '@nuggets/shared';

/**
 * The shipped figures (tax tables, contribution limits, Social Security's figures, the return sets
 * and their volatilities, healthcare premiums) are kept current by hand each year (the checklist at
 * RETIREMENT_FIGURES in shared/src/retirementFigures.ts). This fails, on the real clock, once any of
 * them is more than 15 months old: the failure lists each, with where it lives and what to do.
 */

/** Today on the machine's clock, as a calendar day in UTC (a day's difference doesn't matter at 15 months): en-CA writes YYYY-MM-DD. */
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

describe('the shipped retirement figures', () => {
  it(`are no more than ${FIGURES_MAX_AGE_MONTHS} months old (on the real clock)`, () => {
    const stale = staleFigures(today);
    const report = stale.map((f) => `- ${f.label}: as of ${f.as_of}. Update ${f.where}. ${f.update}`).join('\n');
    expect(stale, `These built-in figures are more than ${FIGURES_MAX_AGE_MONTHS} months old on ${today}. Do the yearly update (the checklist at RETIREMENT_FIGURES in shared/src/retirementFigures.ts):\n${report}`).toEqual([]);
  });

  it('dates and sources every entry', () => {
    for (const figure of RETIREMENT_FIGURES) {
      expect(figure.as_of).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(figure.sources.length).toBeGreaterThan(0);
      for (const source of figure.sources) expect(source.url).toMatch(/^https:\/\//);
      expect(figure.where).toMatch(/^shared\/src\//);
    }
    expect(new Set(RETIREMENT_FIGURES.map((f) => f.id)).size).toBe(RETIREMENT_FIGURES.length);
  });

  it('finds a figure past the limit, and says the oldest date', () => {
    const figures = [
      { id: 'a', label: 'A', as_of: '2025-08-16', where: 'shared/src/x.ts', update: 'u', sources: [] },
      { id: 'b', label: 'B', as_of: '2025-08-18', where: 'shared/src/x.ts', update: 'u', sources: [] },
    ];
    // 15 months before 2026-11-17 is 2025-08-17: A is past it, B isn't.
    expect(staleFigures('2026-11-17', 15, figures).map((f) => f.id)).toEqual(['a']);
    expect(oldestFigureAsOf(figures)).toBe('2025-08-16');
  });
});
