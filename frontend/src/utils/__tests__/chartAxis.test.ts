import { describe, expect, it } from 'vitest';
import { axisTicks, everyPeriod, everyYear } from '../chartAxis';

describe('chart axes', () => {
  it('labels about as many keys as there is room for, always the last', () => {
    expect(axisTicks(['a', 'b', 'c', 'd', 'e'], 2)).toEqual(['b', 'e']);
    expect(axisTicks(['a', 'b', 'c', 'd', 'e'], 3)).toEqual(['a', 'c', 'e']);
    expect(axisTicks(['a', 'b'], 8)).toEqual(['a', 'b']);
  });

  it('lists every year between two, both included', () => {
    expect(everyYear(2024, 2026)).toEqual([2024, 2025, 2026]);
    expect(everyYear(2026, 2024)).toEqual([]);
  });

  it('lists every month or year between two periods, across a year’s end', () => {
    expect(everyPeriod('2025-11', '2026-02')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
    expect(everyPeriod('2026-03', '2026-03')).toEqual(['2026-03']);
    expect(everyPeriod('2022', '2024')).toEqual(['2022', '2023', '2024']);
    expect(everyPeriod('2026-05', '2026-04')).toEqual([]);
  });
});
