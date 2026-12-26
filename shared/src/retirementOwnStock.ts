import type { RetirementReturnsPath } from './retirementEngine.js';
import { KEPT_STOCK_UUID } from './retirementEngine.js';
import type { RetirementModel, RetirementModelSingleStock } from './retirementModel.js';
import { settingsReturns } from './retirementSettings.js';
import { createNormal, createPathRandom, lognormalSigma, simulateReturns, type RetirementReturnRisk } from './retirementSimulation.js';
import { accountsAfterDrops, afterDrop, planStockPriceCents } from './retirementStock.js';

/**
 * One company's stock moves with the market and on its own. A market simulation that treats a large
 * holding of one as if it were the whole market understates how far a plan can fall, so each such
 * stock gets swings of its own on top of the stock class's.
 *
 * The method:
 * - **Which:** a stock (a single company's shares held directly) that is at least
 *   {@link SINGLE_STOCK_MIN_SHARE} of the plan's savings, after the plan's falls in it; and, while
 *   the plan keeps the shares of its vests, each stock those are of.
 * - **How large:** the stock's volatility is measured from its own closes (the model's
 *   `volatility_percent`), else {@link SINGLE_STOCK_VOLATILITY_FALLBACK}. It is taken to move one for
 *   one with the market (a beta of 1), so its own swing is what is left of its variance after the
 *   market's; none when it is no more volatile than the market.
 * - **Centred on the mean:** each year's own factor is exp(σZ − σ²/2), whose average is 1. The stock
 *   is expected to earn what the market does, no more, so the extra risk isn't paid for and its
 *   middle outcome is lower.
 * - **Held at its share:** the money an account starts with keeps its share of the stock, as it
 *   keeps its mix: no plan to sell down is modelled. Money saved into the account later is spread
 *   over the market.
 * - **Drawn apart:** each stock has a stream of its own by the seed and its uuid, so the market's
 *   draws are the same with or without it.
 */

/** The least share of the plan's savings one stock is before it gets swings of its own. */
export const SINGLE_STOCK_MIN_SHARE = 0.05;

/** The volatility, in percent a year, taken for a stock without enough closes to measure: an assumption, near a large company's usual. */
export const SINGLE_STOCK_VOLATILITY_FALLBACK = 35;

/** A stock the simulation gives swings of its own. */
export interface OwnSwingStock {
  uuid: string;
  ticker: string;
  name: string;
  /** Its share of the plan's savings today, 0 to 1. */
  share: number;
  /** The volatility used, in percent a year, and whether it was measured from the stock's closes. */
  volatility_percent: number;
  measured: boolean;
}

interface WeightedStock extends OwnSwingStock {
  /** Its share of each account that holds it, by the account's uuid. */
  weights: Map<string, number>;
}

/** The stocks with swings of their own, the largest first, each with its share of the accounts holding it. */
function weightedStocks(model: RetirementModel): WeightedStock[] {
  const { settings } = model;
  if (!settings.simulation.single_stock_swings || !model.single_stocks?.length) return [];
  const accounts = new Map(accountsAfterDrops(model).filter((a) => a.included && a.balance_cents > 0).map((a) => [a.uuid, a]));
  const savings = [...accounts.values()].reduce((sum, a) => sum + a.balance_cents, 0);
  // The value of each stock in each account: at most the account's stock part, shared among them.
  const held = new Map<string, { stock: RetirementModelSingleStock; cents: number }[]>();
  for (const stock of model.single_stocks) {
    for (const holding of stock.holdings) {
      if (!accounts.has(holding.account_uuid)) continue;
      const list = held.get(holding.account_uuid) ?? [];
      list.push({ stock, cents: holding.value_cents * afterDrop(settings, stock.uuid) });
      held.set(holding.account_uuid, list);
    }
  }
  const weights = new Map(model.single_stocks.map((stock) => [stock.uuid, new Map<string, number>()]));
  const cents = new Map<string, number>();
  for (const [uuid, list] of held) {
    const account = accounts.get(uuid);
    if (!account) continue;
    const total = list.reduce((sum, one) => sum + one.cents, 0);
    const room = account.balance_cents * account.allocation.stock;
    const scale = total > room ? room / total : 1;
    for (const one of list) {
      const value = one.cents * scale;
      if (value <= 0) continue;
      weights.get(one.stock.uuid)?.set(uuid, value / account.balance_cents);
      cents.set(one.stock.uuid, (cents.get(one.stock.uuid) ?? 0) + value);
    }
  }
  const kept = keptShares(model);
  return model.single_stocks
    .map((stock) => {
      const share = savings > 0 ? (cents.get(stock.uuid) ?? 0) / savings : 0;
      const keptShare = kept.get(stock.uuid) ?? 0;
      const own = share >= SINGLE_STOCK_MIN_SHARE ? (weights.get(stock.uuid) ?? new Map<string, number>()) : new Map<string, number>();
      if (keptShare > 0) own.set(KEPT_STOCK_UUID, keptShare);
      return {
        uuid: stock.uuid,
        ticker: stock.ticker,
        name: stock.name,
        share,
        volatility_percent: stock.volatility_percent ?? SINGLE_STOCK_VOLATILITY_FALLBACK,
        measured: stock.volatility_percent !== null,
        weights: own,
      };
    })
    .filter((stock) => stock.weights.size > 0)
    .sort((a, b) => b.share - a.share);
}

/** What part of the shares a plan keeps from its vests is each stock's, by the vests' value; empty for a plan that sells them. */
function keptShares(model: RetirementModel): Map<string, number> {
  const { settings, stock_grants: grants } = model;
  if (!grants || settings.stock_grants.after_vest !== 'keep' || settings.stock_grants.count === 'none') return new Map();
  const prices = new Map(grants.securities.map((s) => [s.uuid, planStockPriceCents(settings, s.uuid, s.price) ?? 0]));
  const cents = new Map<string, number>();
  for (const vest of grants.vests) {
    const value = vest.shares * (prices.get(vest.security_uuid) ?? 0) * afterDrop(settings, vest.security_uuid);
    if (value > 0) cents.set(vest.security_uuid, (cents.get(vest.security_uuid) ?? 0) + value);
  }
  const total = [...cents.values()].reduce((sum, value) => sum + value, 0);
  return new Map([...cents].map(([uuid, value]) => [uuid, value / total]));
}

/** The stocks a plan's simulation gives swings of their own, the largest first; none with them turned off. */
export const ownSwingStocks = (model: RetirementModel): OwnSwingStock[] => weightedStocks(model).map(({ weights: _weights, ...stock }) => stock);

/** The log-return σ of a stock's own swing: its variance less the market's. */
export function ownSwingSigma(volatilityPercent: number, risk: RetirementReturnRisk): number {
  const whole = lognormalSigma(0, volatilityPercent / 100);
  const market = lognormalSigma(0, risk.volatility_percent.stock / 100);
  return Math.sqrt(Math.max(0, whole * whole - market * market));
}

/** A stream number for a stock: its uuid's FNV-1a hash, so another stock beside it doesn't move its draws. */
function streamOf(uuid: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < uuid.length; i += 1) hash = Math.imul(hash ^ uuid.charCodeAt(i), 0x01000193);
  return hash | 0;
}

/** The classes' real geometric means, as fractions: the return set's nominal returns at the plan's inflation. */
export function realMeans(model: RetirementModel): { stock: number; bond: number; cash: number } {
  const returns = settingsReturns(model.settings);
  const i = model.settings.inflation_percent / 100;
  const real = (nominalPercent: number) => (1 + nominalPercent / 100) / (1 + i) - 1;
  return { stock: real(returns.stock_percent), bond: real(returns.bond_percent), cash: real(returns.cash_percent) };
}

/**
 * A model's market paths: the classes' returns (simulateReturns), with the own swings of the stocks
 * that have them. The simulation, the confidence solver and the ways all draw their paths here, so
 * they are judged on the same markets.
 */
export function marketPaths(model: RetirementModel, risk: RetirementReturnRisk, options: { paths: number; years: number; seed: number; firstYearMonths: number }): (path: number) => RetirementReturnsPath {
  const { paths, years, seed, firstYearMonths } = options;
  const returns = simulateReturns(realMeans(model), risk, options);
  const stocks = weightedStocks(model).flatMap((stock) => {
    const sigma = ownSwingSigma(stock.volatility_percent, risk);
    if (sigma === 0) return [];
    const swings = new Float64Array(paths * years);
    const stream = streamOf(stock.uuid);
    for (let p = 0; p < paths; p += 1) {
      const normal = createNormal(createPathRandom(seed ^ stream, p));
      for (let y = 0; y < years; y += 1) {
        // The first, part year's swing is for its months, as the annual rate the engine compounds for them.
        const t = y === 0 ? Math.min(12, Math.max(1, firstYearMonths)) / 12 : 1;
        swings[p * years + y] = Math.exp((sigma * normal()) / Math.sqrt(t) - (sigma * sigma) / 2) - 1;
      }
    }
    return [{ weights: stock.weights, swings }];
  });
  const of = (list: Float64Array, p: number) => list.subarray(p * years, (p + 1) * years);
  return (p) => ({
    stock: of(returns.stock, p),
    bond: of(returns.bond, p),
    cash: of(returns.cash, p),
    ...(stocks.length > 0 && { own_swings: stocks.map((stock) => ({ weights: stock.weights, swings: of(stock.swings, p) })) }),
  });
}
