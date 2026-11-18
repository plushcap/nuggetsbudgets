import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { readDecimal, costBasisMethod, isTaxAdvantaged } from '@nuggets/shared';
import { lotsHeldOn, planSell, sellPlanAmounts, type OpenLot, type CostBasisMethod } from './costBasis.js';
import {
  estimateSellTax,
  rankLotsForObjective,
  tlhCandidates,
  concentration,
  type AdvisoryLot,
  type LotObjective,
} from './taxPlanning.js';
import { invalidRequestError, notFoundError } from '../controlPlaneErrors.js';
import { HoldingsService } from './HoldingsService.js';
import { UNANALYZED_QUALITIES, WashSaleService } from './WashSaleService.js';
import { WASH_SALE_WINDOW_DAYS } from './washSale.js';
import { addDays } from '../../utils/calendarDate.js';
import { CENTS, PER_SHARE, SHARES, numericUnits, unitsToNumber, type AnswerDecimal } from '../../utils/decimal.js';

/**
 * A what-if figure from the query (a share count, a price) in units of `scale`, rounded to
 * it: an estimate, nothing is stored. toFixed writes the number's decimal without an exponent.
 */
function whatIfUnits(value: number, scale: number, field: string): bigint {
  const read = readDecimal(value.toFixed(scale), scale, 40);
  if ('problem' in read) throw invalidRequestError(`${field} is too large`);
  return read.units;
}

/** Why harvesting leaves tax-advantaged accounts out (the answer's `excluded_tax_advantaged.reason`). */
const HARVEST_EXCLUSION_REASON =
  'Lots in tax-advantaged accounts (traditional, Roth, HSA, 529, pension) are left out: a loss there saves no tax. An account counts by its tax treatment, or the suggestion for its kind while none is set.';

/** What the sell estimate says for a sale in a tax-advantaged account. */
const TAX_ADVANTAGED_SALE_NOTE =
  'A tax-advantaged account (traditional, Roth, HSA, 529 or pension): a sale inside it realizes no gain or loss for your taxes, so it owes no capital-gains tax. Withdrawals are taxed by the account\'s own rules.';

/**
 * Read-only tax-planning & advisory reports. Fetches lots/prices
 * via getDb() and delegates the math to the pure taxPlanning module. All tax
 * numbers are estimates at the supplied marginal rates.
 */
export class TaxPlanningService {
  private async securityIdByUuid(uuid: string): Promise<number> {
    const r = await getDb().selectFrom('securities').select('id').where('uuid', '=', uuid).executeTakeFirst();
    if (!r) throw notFoundError('security');
    return r.id;
  }
  private async accountIdByUuid(uuid: string): Promise<number> {
    return (await this.accountByUuid(uuid)).id;
  }
  /** The account, with what isTaxAdvantaged reads. */
  private async accountByUuid(uuid: string) {
    const r = await getDb()
      .selectFrom('accounts')
      .select(['id', 'type', 'account_type', 'subtype', 'tax_treatment'])
      .where('uuid', '=', uuid)
      .executeTakeFirst();
    if (!r) throw notFoundError('account');
    return r;
  }
  /** The latest close, in ten-thousandths of a dollar. */
  private async latestPrice(securityId: number): Promise<bigint | null> {
    const r = await getDb()
      .selectFrom('security_prices').select('close')
      .where('security_id', '=', securityId)
      .orderBy('price_date', 'desc').limit(1).executeTakeFirst();
    return r ? numericUnits(r.close, PER_SHARE.scale) : null;
  }
  /**
   * Open lots with shares, in exact units; lotsHeldOn keeps those a sale on a day could sell, as
   * HoldingsService.recordSell does. Their remaining basis is what it takes (pro rata,
   * costBasis.ts). An open lot with no shares (a reverse split rounded one to none before v2.1.0)
   * has none to sell, and its basis would read as a loss.
   */
  private async openLots(accountId: number, securityId: number): Promise<(OpenLot & { uuid: string })[]> {
    const rows = await getDb()
      .selectFrom('tax_lots')
      .select(['id', 'uuid', 'acquisition_date', 'holding_period_start', 'shares_remaining', 'cost_basis_per_share', 'total_cost_basis', 'is_covered'])
      .where('account_id', '=', accountId).where('security_id', '=', securityId).where('is_open', '=', true)
      .where('shares_remaining', '>', '0')
      .orderBy('acquisition_date', 'asc').orderBy('id', 'asc').execute();
    return rows.map((r) => ({
      id: r.id, uuid: r.uuid,
      acquisitionDate: r.acquisition_date, holdingPeriodStart: r.holding_period_start,
      sharesRemaining: numericUnits(r.shares_remaining, SHARES.scale), costBasisPerShare: numericUnits(r.cost_basis_per_share, PER_SHARE.scale),
      totalCostBasis: numericUnits(r.total_cost_basis, CENTS.scale),
      isCovered: r.is_covered,
    }));
  }

  /**
   * What a sale would realize and its estimated tax. Its method is the one given, else the one
   * the sale itself would use (the security's, the account's, FIFO: HoldingsService.resolveMethod),
   * where FIFO alone was assumed. In a tax-advantaged account (isTaxAdvantaged) a sale owes no
   * capital-gains tax: the answer says so (`tax_advantaged`, `note`) and estimates none (`tax: null`).
   */
  async previewSellTaxImpact(input: {
    accountUuid: string; securityUuid: string; shares: number; sellDate: string;
    method?: CostBasisMethod; pricePerShare?: number; shortTermRate?: number; longTermRate?: number;
  }) {
    const account = await this.accountByUuid(input.accountUuid);
    const accountId = account.id;
    const securityId = await this.securityIdByUuid(input.securityUuid);
    const method = input.method ?? (await new HoldingsService().resolveMethod(accountId, securityId));
    // An estimate picks no lots: a holding sold by specific lots needs a method named for it.
    if (method === costBasisMethod.enum.specific_id && input.method === undefined) {
      throw invalidRequestError('This holding is sold by specific lots, which an estimate can\'t pick: give a method (fifo, lifo, hifo or average_cost), or see the lot suggestions');
    }
    const sharesToSell = whatIfUnits(input.shares, SHARES.scale, 'shares');
    const lots = lotsHeldOn(await this.openLots(accountId, securityId), input.sellDate, sharesToSell);
    const price = input.pricePerShare != null ? whatIfUnits(input.pricePerShare, PER_SHARE.scale, 'price') : await this.latestPrice(securityId);
    if (price == null) throw invalidRequestError('error: no price available; supply pricePerShare');
    const plan = planSell({ lots, sharesToSell, pricePerShare: price, sellDate: input.sellDate, method });
    // The tax at each rate is figured on the plan's exact cents.
    const answer = { price_per_share: unitsToNumber(price, PER_SHARE.scale), method, plan: sellPlanAmounts(plan), estimated: true as const };
    if (isTaxAdvantaged(account)) return { ...answer, tax: null, tax_advantaged: true, note: TAX_ADVANTAGED_SALE_NOTE };
    return { ...answer, tax: estimateSellTax(plan, input.shortTermRate, input.longTermRate), tax_advantaged: false, note: null };
  }

  /** The open lots a sale on `date` could sell, ranked for `objective`. */
  async suggestLotSelection(input: { accountUuid: string; securityUuid: string; objective: LotObjective; date: string; pricePerShare?: number }) {
    const accountId = await this.accountIdByUuid(input.accountUuid);
    const securityId = await this.securityIdByUuid(input.securityUuid);
    const lots = lotsHeldOn(await this.openLots(accountId, securityId), input.date);
    const price = input.pricePerShare != null ? whatIfUnits(input.pricePerShare, PER_SHARE.scale, 'price') : await this.latestPrice(securityId);
    if (price == null) throw invalidRequestError('error: no price available; supply pricePerShare');
    // Each lot keeps its uuid for the caller.
    return { price_per_share: unitsToNumber(price, PER_SHARE.scale), objective: input.objective, lots: rankLotsForObjective(lots, price, input.objective) };
  }

  /**
   * Loss lots across all (or one) accounts, with wash-sale risk window noted: the open lots a
   * sale today could sell, as the sell estimate and the lot suggestions read a day's lots. A
   * lot dated after the household's today (app_today) isn't held yet. Lots in tax-advantaged
   * accounts (isTaxAdvantaged) are left out, a loss there saving no tax; the answer counts the
   * loss lots it left out and their accounts (`excluded_tax_advantaged`).
   */
  async findTaxLossHarvest(input: { accountUuid?: string; minLossCents?: number } = {}) {
    const accountId = input.accountUuid ? await this.accountIdByUuid(input.accountUuid) : null;
    // Open lots with shares (one with none has nothing to harvest, and its basis would read as a loss).
    const rows = await sql<{ id: number; account_id: number; type: string | null; account_type: string | null; subtype: string | null; tax_treatment: string | null; security_id: number; security_uuid: string; today: string; ticker: string; uuid: string; data_quality: string; acquisition_date: string; holding_period_start: string; shares_remaining: string; cost_basis_per_share: string; total_cost_basis: string; close: string | null }>`
      SELECT tl.id, tl.account_id, a.type, a.account_type, a.subtype, a.tax_treatment, tl.security_id, s.uuid AS security_uuid, app_today() AS today, s.ticker, tl.uuid, tl.data_quality, tl.acquisition_date, tl.holding_period_start,
             tl.shares_remaining, tl.cost_basis_per_share, tl.total_cost_basis,
             (SELECT close FROM security_prices sp WHERE sp.security_id = tl.security_id ORDER BY sp.price_date DESC LIMIT 1) AS close
      FROM tax_lots tl JOIN securities s ON s.id = tl.security_id JOIN accounts a ON a.id = tl.account_id
      WHERE tl.is_open = true AND tl.shares_remaining > 0 AND tl.acquisition_date <= app_today()
        ${accountId != null ? sql`AND tl.account_id = ${accountId}` : sql``}
    `.execute(getDb());

    // Exact units: the market value and the loss are figured in cents.
    type SecurityLots = { ticker: string; securityUuid: string; price: bigint; lots: (AdvisoryLot & { uuid: string; accountId: number })[] };
    const bySecurity = new Map<number, SecurityLots>();
    // Lots in tax-advantaged accounts, kept apart only to count the losses left out.
    const advantagedBySecurity = new Map<number, SecurityLots>();
    for (const r of rows.rows) {
      if (r.close == null) continue;
      const into = isTaxAdvantaged(r) ? advantagedBySecurity : bySecurity;
      const e = into.get(r.security_id) ?? { ticker: r.ticker, securityUuid: r.security_uuid, price: numericUnits(r.close, PER_SHARE.scale), lots: [] };
      e.lots.push({
        id: r.id, uuid: r.uuid, accountId: r.account_id, acquisitionDate: r.acquisition_date, holdingPeriodStart: r.holding_period_start,
        sharesRemaining: numericUnits(r.shares_remaining, SHARES.scale), costBasisPerShare: numericUnits(r.cost_basis_per_share, PER_SHARE.scale),
        totalCostBasis: numericUnits(r.total_cost_basis, CENTS.scale),
      });
      into.set(r.security_id, e);
    }
    const excludedAccounts = new Set<number>();
    let excludedLots = 0;
    for (const e of advantagedBySecurity.values()) {
      for (const c of tlhCandidates(e.lots, e.price, input.minLossCents ?? 0)) {
        excludedLots += 1;
        excludedAccounts.add(c.lot.accountId);
      }
    }
    type Candidate = {
      security_id: number; security_uuid: string; ticker: string; lot_uuid: string; acquisition_date: string;
      market_value: AnswerDecimal; unrealized_loss: AnswerDecimal; wash_sale: { bought: string; until: string } | null;
    };
    const found: Array<{ lossCents: bigint; lotId: number; candidate: Candidate }> = [];
    for (const [securityId, e] of bySecurity) {
      for (const c of tlhCandidates(e.lots, e.price, input.minLossCents ?? 0)) {
        found.push({
          lossCents: c.lossCents,
          lotId: c.lot.id,
          candidate: {
            security_id: securityId, security_uuid: e.securityUuid, ticker: e.ticker, lot_uuid: c.lot.uuid, acquisition_date: c.lot.acquisitionDate,
            market_value: c.marketValue, unrealized_loss: c.unrealizedLoss, wash_sale: null,
          },
        });
      }
    }
    // The wash-sale warning, by the rule a sale itself is checked with (WashSaleService): a lot's
    // loss sold on the household's today is one while another lot of the security, acquired
    // within the window, still has shares to replace it. Across every account, whatever the
    // account asked for: the rule is the taxpayer's.
    const today = rows.rows[0]?.today;
    // A lot whose losses aren't analyzed (an aggregate, an unknown provenance) is never flagged.
    const unanalyzed = new Set(rows.rows.filter((r) => UNANALYZED_QUALITIES.includes(r.data_quality)).map((r) => r.id));
    if (today && found.length > 0) {
      const replacements = await new WashSaleService().replacementsForSaleOn([...new Set(found.map((f) => f.candidate.security_id))], today);
      for (const f of found) {
        if (unanalyzed.has(f.lotId)) continue;
        const bought = (replacements.get(f.candidate.security_id) ?? [])
          .filter((r) => r.lotId !== f.lotId)
          .map((r) => r.acquisitionDate)
          .sort()
          .at(-1);
        if (bought) f.candidate.wash_sale = { bought, until: addDays(bought, WASH_SALE_WINDOW_DAYS) };
      }
    }
    // The largest loss first, compared in cents (a figure may be text); a stable sort.
    found.sort((a, b) => (a.lossCents < b.lossCents ? 1 : a.lossCents > b.lossCents ? -1 : 0));
    const out = found.map((f) => f.candidate);
    return {
      candidates: out,
      note: 'Check wash-sale risk before harvesting (a buy of the same security within 30 days disallows the loss).',
      excluded_tax_advantaged: { accounts: excludedAccounts.size, lots: excludedLots, reason: HARVEST_EXCLUSION_REASON },
    };
  }

  async getConcentration(input: { thresholdPct?: number } = {}) {
    const rows = await sql<{ security_id: number; ticker: string; market_value: string | null }>`
      SELECT tl.security_id, s.ticker,
             SUM(tl.shares_remaining) * (SELECT close FROM security_prices sp WHERE sp.security_id = tl.security_id ORDER BY sp.price_date DESC LIMIT 1) AS market_value
      FROM tax_lots tl JOIN securities s ON s.id = tl.security_id
      WHERE tl.is_open = true
      GROUP BY tl.security_id, s.ticker
    `.execute(getDb());
    // The market values as SQL gives them, exact: concentration sums them in units.
    const holdings = rows.rows.filter((r) => r.market_value != null).map((r) => ({ securityId: r.security_id, ticker: r.ticker, marketValue: r.market_value! }));
    return { threshold_pct: input.thresholdPct ?? 10, rows: concentration(holdings, input.thresholdPct ?? 10) };
  }
}

