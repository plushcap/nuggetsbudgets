import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchYear, parseChart } from '../PriceHistoryService.js';

/** Yahoo's chart answer as closes: the days it means where the stock trades, and what it leaves out. */

const at = (iso: string) => Date.parse(iso) / 1000;
const chart = (overrides: Record<string, unknown> = {}) => ({
  chart: {
    result: [
      {
        meta: { currency: 'USD', symbol: 'MADE', exchangeTimezoneName: 'America/New_York' },
        // The open of each day, 9:30 in New York; the last is today's, still trading.
        timestamp: ['2026-03-05T14:30:00Z', '2026-03-06T14:30:00Z', '2026-03-09T13:30:00Z', '2026-03-10T13:30:00Z'].map(at),
        indicators: { quote: [{ close: [100.5, null, 101.25, 102], volume: [10, null, 12, 3] }] },
        ...overrides,
      },
    ],
    error: null,
  },
});
const now = new Date('2026-03-10T15:00:00Z');

describe('a year of closes', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is each trading day with a close before today, by the exchange’s calendar', () => {
    expect(parseChart(chart(), now)).toEqual({
      currency: 'USD',
      closes: [
        { date: '2026-03-05', close: 100.5, volume: 10 },
        { date: '2026-03-09', close: 101.25, volume: 12 },
      ],
    });
    // Past midnight in UTC, still the 9th in New York: the 9th's close waits.
    expect(parseChart(chart(), new Date('2026-03-10T02:00:00Z')).closes.map((c) => c.date)).toEqual(['2026-03-05']);
  });

  it('starts at the last split, before which its closes are adjusted', () => {
    const split = chart({ events: { splits: { x: { date: at('2026-03-09T13:30:00Z'), numerator: 20, denominator: 1 } } } });
    expect(parseChart(split, now).closes.map((c) => c.date)).toEqual(['2026-03-09']);
  });

  it('is empty for a stock without prices, and refuses an answer that isn’t a chart', () => {
    expect(parseChart(chart({ timestamp: undefined, indicators: { quote: [{}] } }), now).closes).toEqual([]);
    expect(() => parseChart({ chart: { result: null, error: { code: 'Not Found' } } }, now)).toThrow();
    expect(() => parseChart({ chart: { result: [] } }, now)).toThrow();
  });

  it('is asked for by the ticker as Yahoo writes it, encoded', async () => {
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify(chart()), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await fetchYear('brk.b');
    await fetchYear('A/../B');
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/v8/finance/chart/BRK-B', '/v8/finance/chart/A%2F--%2FB']);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Too Many Requests', { status: 429 })));
    await expect(fetchYear('MADE')).rejects.toThrow('429');
  });
});
