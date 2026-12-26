import { sql } from 'kysely';
import { z } from 'zod';
import { STOCK_PRICE_DAYS, STOCK_PRICE_ENOUGH_CLOSES, type StockPriceFill } from '@nuggets/shared';
import { getDb, withTenant } from '../../db/withTenant.js';
import { appToday } from '../../utils/appDate.js';
import { addDays, calendarDateIn } from '../../utils/calendarDate.js';
import { createLogger } from '../../utils/logger.js';
import { circuitBreakerService } from '../CircuitBreakerService.js';
import { lastSplitSql } from '../stockGrants/stockPrices.js';
import { priceRow } from './PriceIngestService.js';
import { lockSecuritiesForWrite } from './securityLocks.js';

const logger = createLogger({ service: 'PriceHistoryService' });

/**
 * The past year's closes of the stocks a ledger's grants are in, which a typical (median) price
 * needs. The daily sync's provider (PriceProviderClient) answers the latest close only, so a stock
 * is asked for once here, from Yahoo Finance's chart data (no key), when it has fewer than
 * STOCK_PRICE_ENOUGH_CLOSES of the year's. Only days without a close are written, and none from before a split:
 * those come adjusted for it, and the closes kept are as they were on the day.
 */

const CHART_URL = 'https://query1.finance.yahoo.com/v8/finance/chart/';
const FETCH_TIMEOUT_MS = 20_000;
// A client that isn't a browser is refused.
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0';

const chartSchema = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          meta: z.object({ currency: z.string().nullish(), exchangeTimezoneName: z.string() }),
          timestamp: z.array(z.number()).optional(),
          events: z.object({ splits: z.record(z.string(), z.object({ date: z.number() })).optional() }).optional(),
          indicators: z.object({ quote: z.array(z.object({ close: z.array(z.number().nullable()).optional(), volume: z.array(z.number().nullable()).optional() })) }),
        })
      )
      .min(1),
  }),
});

export interface HistoryClose {
  date: string;
  close: number;
  volume: number | null;
}

export interface PriceHistory {
  currency: string | null;
  closes: HistoryClose[];
}

/**
 * Yahoo's chart answer as closes: each trading day before today where it trades (today's isn't
 * final), from its last split on. Throws for an answer that isn't one.
 */
export function parseChart(body: unknown, now: Date = new Date()): PriceHistory {
  const [result] = chartSchema.parse(body).chart.result;
  if (!result) throw new Error('No chart in the price history answer');
  const zone = result.meta.exchangeTimezoneName;
  const dayOf = (seconds: number) => calendarDateIn(zone, new Date(seconds * 1000));
  const today = calendarDateIn(zone, now);
  const lastSplit = Object.values(result.events?.splits ?? {}).map((split) => dayOf(split.date)).sort().at(-1) ?? '';
  const quote = result.indicators.quote[0];
  const byDay = new Map<string, HistoryClose>();
  for (const [index, seconds] of (result.timestamp ?? []).entries()) {
    const close = quote?.close?.[index] ?? null;
    const date = dayOf(seconds);
    if (close === null || date >= today || date < lastSplit) continue;
    byDay.set(date, { date, close, volume: quote?.volume?.[index] ?? null });
  }
  return { currency: result.meta.currency ?? null, closes: [...byDay.values()] };
}

/** A year of a ticker's closes. A class share's dot is a dash there (BRK.B is BRK-B). */
export async function fetchYear(ticker: string): Promise<PriceHistory> {
  const symbol = encodeURIComponent(ticker.trim().toUpperCase().replaceAll('.', '-'));
  const answer = await fetch(`${CHART_URL}${symbol}?range=1y&interval=1d&events=split`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!answer.ok) throw new Error(`Price history HTTP ${answer.status}`);
  return parseChart(await answer.json());
}

export class PriceHistoryService {
  constructor(private readonly fetchHistory: (ticker: string) => Promise<PriceHistory> = fetchYear) {}

  private ask(ticker: string): Promise<PriceHistory> {
    // The breaker is made once, with the first action it gets, so the fetch is its argument.
    const breaker = circuitBreakerService.getBreaker(
      'price-provider-history',
      (fetchHistory: (ticker: string) => Promise<PriceHistory>, symbol: string) => fetchHistory(symbol),
      { timeout: FETCH_TIMEOUT_MS + 5_000, name: 'price-provider-history' }
    );
    return breaker.fire(this.fetchHistory, ticker);
  }

  /**
   * Fetch the past year's closes of ledger `tenantId`'s granted stocks that lack them, and write the
   * days without one. Call it outside a transaction: it asks the provider with none open. A stock
   * it couldn't fetch or write is counted as failed, and tried again at the next sync.
   */
  async fillYear(tenantId: number): Promise<StockPriceFill> {
    const { today, stocks } = await withTenant(tenantId, async () => {
      const day = await appToday();
      const { rows } = await sql<{ id: number; ticker: string; currency: string; last_split: string | null }>`
        SELECT s.id, s.ticker, s.currency, ${lastSplitSql(sql.ref('s.id'))} AS last_split
          FROM securities s
         WHERE NOT s.is_custom
           AND EXISTS (SELECT 1 FROM stock_grants g WHERE g.security_id = s.id)
           AND (SELECT count(*) FROM security_prices p
                 WHERE p.security_id = s.id AND p.price_date > ${addDays(day, -STOCK_PRICE_DAYS)}::date AND p.price_date <= ${day}::date) < ${STOCK_PRICE_ENOUGH_CLOSES}
         ORDER BY s.id
      `.execute(getDb());
      return { today: day, stocks: rows };
    });
    let closes = 0;
    let failed = 0;
    for (const stock of stocks) {
      try {
        const history = await this.ask(stock.ticker);
        if (history.currency !== null && history.currency.toUpperCase() !== stock.currency.toUpperCase()) throw new Error('The price history is in another currency');
        const rows = history.closes
          .filter((close) => close.date <= today && (stock.last_split === null || close.date >= stock.last_split))
          .flatMap((close) => priceRow({ ticker: stock.ticker, ...close }) ?? []);
        closes += await withTenant(tenantId, async () => {
          const [locked] = await lockSecuritiesForWrite({ ids: [stock.id] });
          if (!locked || rows.length === 0) return 0;
          const result = await getDb()
            .insertInto('security_prices')
            .values(rows.map((row) => ({ security_id: locked.id, price_date: row.date, close: row.close, volume: row.volume, source: 'yahoo' })))
            .onConflict((oc) => oc.columns(['security_id', 'price_date']).doNothing())
            .executeTakeFirst();
          return Number(result.numInsertedOrUpdatedRows ?? 0);
        });
      } catch (err) {
        failed++;
        logger.warn({ err, securityId: stock.id, tenantId }, 'Could not fill a stock’s price history');
      }
    }
    if (stocks.length > 0) logger.info({ securities: stocks.length, closes, failed, tenantId }, 'Filled price history for the granted stocks');
    return { securities: stocks.length, closes, failed };
  }
}

export const priceHistoryService = new PriceHistoryService();
