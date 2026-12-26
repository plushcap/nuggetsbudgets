import { sql } from 'kysely';
import {
  PRICE_STALE_DAYS,
  assetMixSchema,
  securityType,
  suggestedTaxTreatment,
  takesAfterTaxMoney,
  type AccountAllocationAnswer,
  type AccountAllocationSource,
  type AllocationGap,
  type AssetMix,
  type CostBasisMethod,
  type InvestmentsOverviewAnswer,
  type TaxTreatment,
  type accountRetirementPlanResponseSchema,
} from '@nuggets/shared';
import type { z } from 'zod';
import { appToday } from '../../utils/appDate.js';
import { addDays } from '../../utils/calendarDate.js';
import { getDb } from '../../db/withTenant.js';
import { centsToAmount, numericToCents } from '../../utils/money.js';
import { accountBalanceService } from '../AccountBalanceService.js';
import { notFoundError } from '../controlPlaneErrors.js';
import { basePlanInclusion } from '../retirement/accountLimit.js';

type AccountRetirementPlanAnswer = z.input<typeof accountRetirementPlanResponseSchema>;

/**
 * An account's mix of stock, bonds and cash: the one definition. The retirement model reads it
 * (accountHoldings, chooseAllocation), and so do GET /api/accounts/:uuid/allocation
 * (getAccountAllocation) and GET /api/investments/overview (getInvestmentsOverview): the same
 * holdings, prices, compositions and source. Two readings of it differ on purpose: the pages count a
 * holding with no composition as unknown and the balance not in a holding as cash, while the plans
 * read such a holding by its security type and the holdings alone (`plan_percent`).
 *
 * - Holdings: the open lots of each security at its latest price, rounded to cents; a security
 *   whose lots are worth nothing (no price, no shares) is left out of the sums.
 * - A held security's mix: its latest `fund_compositions` snapshot along `asset_class` (each
 *   value read as stock, bond or cash: assetClassOf); without one, unknown on the pages and its
 *   security_type (securityTypeClass) in the plans.
 * - The account's: `look_through` when `use_look_through` is on and it has priced holdings (their
 *   value-weighted mix, as of the oldest price or snapshot used), else `typed` (its `asset_mix`,
 *   as of `asset_mix_as_of`), else `none`.
 */

interface Mix {
  stock: number;
  bond: number;
  cash: number;
}

/** The share of an asset-class composition's value (`Domestic Stock`, `Foreign Bond`, `Cash`, …) that is stock, bond or cash. */
function assetClassOf(value: string): keyof Mix {
  const v = value.toLowerCase();
  if (/cash|money market/.test(v)) return 'cash';
  if (/bond|fixed|preferred|convertible/.test(v)) return 'bond';
  return 'stock';
}

/** A security with no composition, by its type: stock, ETF, mutual fund (and crypto, other) as stock. */
function securityTypeClass(type: string): keyof Mix {
  if (type === securityType.enum.bond) return 'bond';
  if (type === securityType.enum.money_market) return 'cash';
  return 'stock';
}

/** One security the account holds open lots of. */
export interface HeldSecurity {
  securityId: number;
  securityUuid: string;
  ticker: string;
  name: string;
  /** securities.security_type. */
  securityType: string;
  shares: string;
  /** At its latest price, in cents; null without a price. */
  valueCents: number | null;
  /** At its latest price, exact (shares × close, unrounded, as NUMERIC text); null without a price. */
  exactValue: string | null;
  /** Its open lots' remaining cost basis (total_cost_basis, what their sales take), in cents. */
  basisCents: number;
  /** Its own mix, as fractions summing to 1, from its composition; null without one (unknown). */
  mix: Mix | null;
  /** Its composition's largest asset class as recorded; null without one. */
  classLabel: string | null;
  priceDate: string | null;
  snapshotDate: string | null;
}

/** Money by class in cents, a holding with no composition as unknown. */
export interface ClassCents {
  stock: number;
  bond: number;
  cash: number;
  unknown: number;
}

export interface AccountHoldings {
  /** The priced holdings' value, in cents. */
  valueCents: number;
  /** Their value-weighted mix, as fractions: what the plans read (a holding with no composition by its type). */
  allocation: Mix;
  /** Their value by class, a holding with no composition as unknown: what the pages show. */
  byClass: ClassCents;
  /** The value-weighted expense ratio, in percent (a security without one counts as none). */
  feePercent: number;
  /** The open priced lots' market value less their remaining cost basis, in cents. */
  gainCents: number;
  /** The priced holdings' remaining cost basis (total_cost_basis), in cents. */
  basisCents: number;
  /** The oldest of the held securities' latest price dates and the composition snapshots used. */
  asOf: string | null;
  /** The oldest of the held securities' latest price dates. */
  pricesAsOf: string | null;
  /** The latest of them. */
  pricesLatest: string | null;
}

const older = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : a < b ? a : b);
const newer = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : a > b ? a : b);

/**
 * Each account's holdings (every account's, with `null`): `priced` has an entry only for an account
 * with open lots of value (the figures the plans read), `securities` every security an account
 * holds shares of, priced or not. A holding is its open lots at the security's latest price,
 * rounded to the cent per account.
 */
export async function accountHoldings(accountIds: number[] | null): Promise<{ priced: Map<number, AccountHoldings>; securities: Map<number, HeldSecurity[]> }> {
  const priced = new Map<number, AccountHoldings>();
  const securities = new Map<number, HeldSecurity[]>();
  if (accountIds !== null && accountIds.length === 0) return { priced, securities };
  const { rows } = await sql<{
    account_id: number; security_id: number; security_uuid: string; ticker: string; name: string; security_type: string; expense_ratio: string | null;
    shares: string; market_value: string | null; exact_value: string | null; price_date: string | null; cost_basis: string | null; remaining_basis: string | null;
  }>`
    SELECT tl.account_id, tl.security_id, s.uuid AS security_uuid, s.ticker, s.name, s.security_type, s.expense_ratio_percentage AS expense_ratio,
           SUM(tl.shares_remaining) AS shares,
           round(SUM(tl.shares_remaining) * lp.close, 2) AS market_value, SUM(tl.shares_remaining) * lp.close AS exact_value, lp.price_date::text AS price_date,
           round(SUM(tl.shares_remaining * tl.cost_basis_per_share), 2) AS cost_basis,
           SUM(tl.total_cost_basis) AS remaining_basis
      FROM tax_lots tl
      JOIN securities s ON s.id = tl.security_id
      LEFT JOIN LATERAL (
        SELECT close, price_date FROM security_prices sp WHERE sp.security_id = tl.security_id ORDER BY sp.price_date DESC LIMIT 1
      ) lp ON true
     WHERE tl.is_open = true ${accountIds === null ? sql`` : sql`AND tl.account_id = ANY(${accountIds}::int[])`}
     GROUP BY tl.account_id, tl.security_id, s.uuid, s.ticker, s.name, s.security_type, s.expense_ratio_percentage, lp.close, lp.price_date
     ORDER BY tl.account_id, s.ticker, tl.security_id
  `.execute(getDb());
  if (rows.length === 0) return { priced, securities };

  const securityIds = [...new Set(rows.map((r) => r.security_id))];
  const { rows: comp } = await sql<{ security_id: number; dimension_value: string; weight_percentage: string; snapshot_date: string }>`
    SELECT fc.security_id, fc.dimension_value, fc.weight_percentage, fc.snapshot_date::text AS snapshot_date
      FROM fund_compositions fc
      JOIN (
        SELECT security_id, MAX(snapshot_date) AS latest FROM fund_compositions
         WHERE dimension = 'asset_class' AND security_id = ANY(${securityIds}::int[])
         GROUP BY security_id
      ) m ON m.security_id = fc.security_id AND m.latest = fc.snapshot_date
     WHERE fc.dimension = 'asset_class'
     ORDER BY fc.security_id, fc.weight_percentage DESC, fc.id
  `.execute(getDb());
  const weightsOf = new Map<number, Mix>();
  const snapshotOf = new Map<number, string>();
  const labelOf = new Map<number, string>();
  for (const c of comp) {
    const mix = weightsOf.get(c.security_id) ?? { stock: 0, bond: 0, cash: 0 };
    mix[assetClassOf(c.dimension_value)] += Number(c.weight_percentage);
    weightsOf.set(c.security_id, mix);
    snapshotOf.set(c.security_id, c.snapshot_date);
    // The largest first (ORDER BY): the holding's class as recorded.
    if (!labelOf.has(c.security_id)) labelOf.set(c.security_id, c.dimension_value);
  }

  type Sum = { value: number; stock: number; bond: number; cash: number; byClass: ClassCents; fee: number; gain: number; basis: number; asOf: string | null; pricesAsOf: string | null; pricesLatest: string | null };
  const sums = new Map<number, Sum>();
  for (const r of rows) {
    const weights = weightsOf.get(r.security_id);
    const total = weights ? weights.stock + weights.bond + weights.cash : 0;
    const byComposition = weights !== undefined && total > 0;
    const typeClass = securityTypeClass(r.security_type);
    const mix: Mix | null = byComposition ? { stock: weights.stock / total, bond: weights.bond / total, cash: weights.cash / total } : null;
    const cents = numericToCents(r.market_value);
    if (Number(r.shares) > 0) {
      const list = securities.get(r.account_id) ?? [];
      list.push({
        securityId: r.security_id,
        securityUuid: r.security_uuid,
        ticker: r.ticker,
        securityType: r.security_type,
        name: r.name,
        shares: r.shares,
        valueCents: r.market_value === null ? null : cents,
        exactValue: r.exact_value,
        basisCents: numericToCents(r.remaining_basis),
        mix,
        classLabel: byComposition ? (labelOf.get(r.security_id) ?? null) : null,
        priceDate: r.price_date,
        snapshotDate: byComposition ? (snapshotOf.get(r.security_id) ?? null) : null,
      });
      securities.set(r.account_id, list);
    }
    // The sums: only lots of value.
    if (cents <= 0) continue;
    const sum = sums.get(r.account_id) ?? { value: 0, stock: 0, bond: 0, cash: 0, byClass: { stock: 0, bond: 0, cash: 0, unknown: 0 }, fee: 0, gain: 0, basis: 0, asOf: null, pricesAsOf: null, pricesLatest: null };
    sum.asOf = older(sum.asOf, r.price_date);
    sum.pricesAsOf = older(sum.pricesAsOf, r.price_date);
    sum.pricesLatest = newer(sum.pricesLatest, r.price_date);
    if (byComposition) {
      sum.stock += (cents * weights.stock) / total;
      sum.bond += (cents * weights.bond) / total;
      sum.cash += (cents * weights.cash) / total;
      sum.byClass.stock += (cents * weights.stock) / total;
      sum.byClass.bond += (cents * weights.bond) / total;
      sum.byClass.cash += (cents * weights.cash) / total;
      sum.asOf = older(sum.asOf, snapshotOf.get(r.security_id) ?? null);
    } else {
      // The plans read it by its type; the pages show it as unknown.
      sum[typeClass] += cents;
      sum.byClass.unknown += cents;
    }
    sum.value += cents;
    sum.fee += cents * Number(r.expense_ratio ?? 0);
    sum.gain += cents - numericToCents(r.cost_basis);
    sum.basis += numericToCents(r.remaining_basis);
    sums.set(r.account_id, sum);
  }
  for (const [accountId, s] of sums) {
    priced.set(accountId, {
      valueCents: s.value,
      allocation: { stock: s.stock / s.value, bond: s.bond / s.value, cash: s.cash / s.value },
      byClass: wholeCents(s.byClass, s.value),
      feePercent: s.fee / s.value,
      gainCents: s.gain,
      basisCents: s.basis,
      asOf: s.asOf,
      pricesAsOf: s.pricesAsOf,
      pricesLatest: s.pricesLatest,
    });
  }
  return { priced, securities };
}

/** Classes in fractional cents as whole cents summing to `total` (the rounding goes to the largest). */
function wholeCents(parts: ClassCents, total: number): ClassCents {
  const out: ClassCents = { stock: Math.round(parts.stock), bond: Math.round(parts.bond), cash: Math.round(parts.cash), unknown: Math.round(parts.unknown) };
  const keys = ['stock', 'bond', 'cash', 'unknown'] as const;
  const off = total - keys.reduce((sum, key) => sum + out[key], 0);
  if (off !== 0) {
    const largest = keys.reduce((best, key) => (out[key] > out[best] ? key : best), 'stock' as (typeof keys)[number]);
    out[largest] += off;
  }
  return out;
}

/** A stored `asset_mix` that reads as one (all three, summing to 100), else null. */
export function storedMix(stored: unknown): AssetMix | null {
  if (stored === null || stored === undefined) return null;
  const parsed = assetMixSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

/** The account's facts the choice reads. */
interface AllocationFacts {
  use_look_through: boolean;
  asset_mix: unknown;
  asset_mix_as_of: string | null;
}

/** Which mix the account has, by the rule above: the mix as fractions (null with `none`) and its as-of. */
export function chooseAllocation(account: AllocationFacts, held: AccountHoldings | undefined): { source: AccountAllocationSource; allocation: Mix | null; asOf: string | null } {
  if (account.use_look_through && held) return { source: 'look_through', allocation: held.allocation, asOf: held.asOf };
  const mix = storedMix(account.asset_mix);
  if (mix) return { source: 'typed', allocation: { stock: mix.stock / 100, bond: mix.bond / 100, cash: mix.cash / 100 }, asOf: account.asset_mix_as_of };
  return { source: 'none', allocation: null, asOf: null };
}

/** Fractions as percents with at most 2 places, the cash taking the rounding so the three sum to 100. */
function percentOf(mix: Mix): { stock: number; bond: number; cash: number } {
  const stock = Math.round(mix.stock * 10_000) / 100;
  const bond = Math.round(mix.bond * 10_000) / 100;
  const cash = Math.max(0, Math.round((100 - stock - bond) * 100) / 100);
  return { stock, bond, cash };
}

/**
 * The account's money by class: a look-through's holdings by class (unknown included) and the
 * balance not in a holding as cash; a typed mix of the balance; with no mix, null.
 */
export function accountClassCents(chosen: { source: AccountAllocationSource; allocation: Mix | null }, held: AccountHoldings | undefined, balanceCents: number | null): ClassCents | null {
  if (chosen.source === 'look_through' && held) {
    const beside = balanceCents !== null && balanceCents > held.valueCents ? balanceCents - held.valueCents : 0;
    return { ...held.byClass, cash: held.byClass.cash + beside };
  }
  // A typed mix is of the balance: none when the balance can't be worked out.
  if (chosen.source === 'typed' && balanceCents === null) return null;
  if (chosen.source === 'typed' && chosen.allocation && balanceCents !== null && balanceCents > 0) {
    const mix = chosen.allocation;
    return wholeCents({ stock: balanceCents * mix.stock, bond: balanceCents * mix.bond, cash: balanceCents * mix.cash, unknown: 0 }, balanceCents);
  }
  if (chosen.source === 'typed' && chosen.allocation) return { stock: 0, bond: 0, cash: 0, unknown: 0 };
  return null;
}

const amounts = (c: ClassCents) => ({ stock: centsToAmount(c.stock), bond: centsToAmount(c.bond), cash: centsToAmount(c.cash), unknown: centsToAmount(c.unknown) });

/** Classes as percents of their sum, 2 places (all 0 when the sum is). */
function percentsOf(c: ClassCents): { stock: number; bond: number; cash: number; unknown: number } {
  const total = c.stock + c.bond + c.cash + c.unknown;
  const pct = (v: number) => (total > 0 ? Math.round((v / total) * 10_000) / 100 : 0);
  return { stock: pct(c.stock), bond: pct(c.bond), cash: pct(c.cash), unknown: pct(c.unknown) };
}

/** Balances in cents (null when they couldn't be computed), by the one balance definition. */
async function balancesCents(ids: number[]): Promise<Map<number, number> | null> {
  const balances = await accountBalanceService.tryGetBalances(ids);
  if (!balances) return null;
  return new Map([...balances].map(([id, dollars]) => [id, Math.round(dollars * 100)]));
}

/** GET /api/accounts/:uuid/allocation (accountAllocationResponseSchema). */
export async function getAccountAllocation(uuid: string): Promise<AccountAllocationAnswer> {
  const account = await getDb()
    .selectFrom('accounts')
    .select(['id', 'uuid', 'use_look_through', 'asset_mix', 'asset_mix_as_of'])
    .where('uuid', '=', uuid)
    .executeTakeFirst();
  if (!account) throw notFoundError('account');
  // One after another: the request's transaction runs one query at a time.
  const { priced, securities } = await accountHoldings([account.id]);
  const balances = await balancesCents([account.id]);
  const methods = await getDb()
    .selectFrom('cost_basis_method_settings')
    .select(['security_id', 'method'])
    .where('account_id', '=', account.id)
    .orderBy('id', 'desc')
    .execute();
  const today = await appToday();
  const held = priced.get(account.id);
  const chosen = chooseAllocation(account, held);
  const balanceCents = balances ? (balances.get(account.id) ?? 0) : null;
  const valueCents = held?.valueCents ?? 0;
  const own = methods.find((m) => m.security_id === null);
  const overrideOf = new Map(methods.filter((m) => m.security_id !== null).map((m) => [m.security_id, m.method as CostBasisMethod]));
  const staleBefore = addDays(today, -PRICE_STALE_DAYS);
  const holdings = (securities.get(account.id) ?? [])
    .map((s) => {
      const gaps: AllocationGap[] = [];
      if (s.valueCents === null) gaps.push('no_price');
      else if (s.priceDate !== null && s.priceDate < staleBefore) gaps.push('stale_price');
      if (s.mix === null) gaps.push('no_composition');
      return {
        security_uuid: s.securityUuid,
        ticker: s.ticker,
        name: s.name,
        shares: s.shares,
        market_value: s.valueCents === null ? null : centsToAmount(s.valueCents),
        cost_basis: centsToAmount(s.basisCents),
        unrealized_gain: s.valueCents === null ? null : centsToAmount(s.valueCents - s.basisCents),
        share_percent: s.valueCents === null || valueCents <= 0 ? null : Math.round((s.valueCents / valueCents) * 10_000) / 100,
        breakdown: s.mix ? percentOf(s.mix) : null,
        class_label: s.classLabel,
        price_date: s.priceDate,
        snapshot_date: s.snapshotDate,
        gaps,
        method_override: overrideOf.get(s.securityId) ?? null,
      };
    })
    // The largest first; a holding without a price last.
    .sort((a, b) => Number(b.market_value ?? -1) - Number(a.market_value ?? -1) || a.ticker.localeCompare(b.ticker));

  const classes = accountClassCents(chosen, held, balanceCents);
  const besideCents = balanceCents !== null && held && balanceCents > valueCents ? balanceCents - valueCents : 0;
  const exceeds = balanceCents !== null && held !== undefined && valueCents > balanceCents;
  return {
    account_uuid: account.uuid,
    source: chosen.source,
    allocation: classes ? amounts(classes) : null,
    percent: classes ? percentsOf(classes) : null,
    plan_percent: chosen.allocation ? percentOf(chosen.allocation) : null,
    as_of: chosen.asOf,
    prices_as_of: held?.pricesLatest ?? null,
    use_look_through: account.use_look_through,
    has_holdings: held !== undefined,
    method: (own?.method ?? 'fifo') as CostBasisMethod,
    method_set: own !== undefined,
    holdings,
    totals: {
      holdings_value: centsToAmount(valueCents),
      cost_basis: centsToAmount(held?.basisCents ?? 0),
      unrealized_gain: centsToAmount(held ? held.valueCents - held.basisCents : 0),
      securities: holdings.length,
    },
    reconciliation: {
      holdings_value: centsToAmount(valueCents),
      balance: balanceCents === null ? null : centsToAmount(balanceCents),
      cash_beside_holdings: centsToAmount(besideCents),
      holdings_exceed_balance: exceeds,
      excess: centsToAmount(exceeds && balanceCents !== null ? valueCents - balanceCents : 0),
    },
  };
}

const INVESTMENT_GROUP = 'investments';
const INVESTMENT_TYPE = 'investment';

/** GET /api/investments/overview (investmentsOverviewResponseSchema). */
export async function getInvestmentsOverview(): Promise<InvestmentsOverviewAnswer> {
  const accounts = await getDb()
    .selectFrom('accounts as a')
    .leftJoin('household_people as p', 'p.id', 'a.owner_person_id')
    .select([
      'a.id', 'a.uuid', 'a.name', 'a.type', 'a.account_type', 'a.subtype', 'a.tax_treatment', 'a.use_look_through', 'a.asset_mix', 'a.asset_mix_as_of',
      'a.close_account', 'a.hide_account', 'p.name as owner_name',
    ])
    .where((eb) => eb.or([eb('a.account_type', '=', INVESTMENT_TYPE), eb('a.account_group', '=', INVESTMENT_GROUP)]))
    .where('a.hide_account', '=', false)
    .where('a.close_account', '=', false)
    .orderBy('a.name')
    .orderBy('a.id')
    .execute();
  const ids = accounts.map((a) => a.id);
  const { priced, securities } = await accountHoldings(ids);
  const balances = await balancesCents(ids);
  // What the base plan's model includes: its own definition (basePlanInclusion).
  const inclusion = await basePlanInclusion();
  const plan = inclusion?.plan ?? null;

  const total: ClassCents = { stock: 0, bond: 0, cash: 0, unknown: 0 };
  let valueCents = 0;
  let holdingsCents = 0;
  let basisCents = 0;
  const rows = accounts.map((a) => {
    const held = priced.get(a.id);
    const chosen = chooseAllocation(a, held);
    const balance = balances ? (balances.get(a.id) ?? 0) : null;
    if (balance !== null) valueCents += balance;
    if (held) {
      holdingsCents += held.valueCents;
      basisCents += held.basisCents;
    }
    // An account with no mix counts as unknown, all of its balance.
    const classes = accountClassCents(chosen, held, balance) ?? { stock: 0, bond: 0, cash: 0, unknown: Math.max(0, balance ?? 0) };
    for (const key of ['stock', 'bond', 'cash', 'unknown'] as const) total[key] += classes[key];
    return {
      account_uuid: a.uuid,
      name: a.name,
      subtype: a.subtype,
      owner_name: a.owner_name,
      tax_treatment: ((a.tax_treatment as TaxTreatment | null) ?? suggestedTaxTreatment(a)),
      balance: balance === null ? null : centsToAmount(balance),
      source: chosen.source,
      as_of: chosen.asOf,
      in_retirement_plan: inclusion ? inclusion.kept.has(a.id) : null,
    };
  });

  // Holdings across accounts, by security.
  const bySecurity = new Map<number, { uuid: string; ticker: string; name: string; accounts: Set<number>; cents: number; composed: boolean }>();
  for (const a of accounts) {
    // Only an account read through counts its holdings with no composition as unknown.
    const lookThrough = chooseAllocation(a, priced.get(a.id)).source === 'look_through';
    for (const s of securities.get(a.id) ?? []) {
      const entry = bySecurity.get(s.securityId) ?? { uuid: s.securityUuid, ticker: s.ticker, name: s.name, accounts: new Set<number>(), cents: 0, composed: s.mix !== null || !lookThrough };
      entry.accounts.add(a.id);
      entry.cents += s.valueCents ?? 0;
      if (lookThrough && s.mix === null) entry.composed = false;
      bySecurity.set(s.securityId, entry);
    }
  }
  const held = [...bySecurity.values()].sort((x, y) => y.cents - x.cents || x.ticker.localeCompare(y.ticker));
  return {
    value: centsToAmount(valueCents),
    balances_complete: balances !== null,
    holdings_value: centsToAmount(holdingsCents),
    cost_basis: centsToAmount(basisCents),
    unrealized_gain: centsToAmount(holdingsCents - basisCents),
    allocation: amounts(total),
    unknown_holdings: held.filter((h) => !h.composed && h.cents > 0).map((h) => ({ security_uuid: h.uuid, ticker: h.ticker, value: centsToAmount(h.cents) })),
    accounts: rows,
    top_holdings: held.slice(0, TOP_HOLDINGS).map((h) => ({ security_uuid: h.uuid, ticker: h.ticker, name: h.name, accounts: h.accounts.size, value: centsToAmount(h.cents) })),
    securities: held.length,
    retirement_plan: plan ? { uuid: plan.uuid, name: plan.name } : null,
  };
}

/** How many holdings the Overview lists. */
const TOP_HOLDINGS = 5;

/** GET /api/accounts/:uuid/retirement-plan (accountRetirementPlanResponseSchema): the base plan's choices for the account. */
export async function getAccountRetirementPlan(uuid: string): Promise<AccountRetirementPlanAnswer> {
  const account = await getDb()
    .selectFrom('accounts')
    .select(['id', 'type', 'account_type', 'subtype', 'tax_treatment', 'close_account', 'hide_account'])
    .where('uuid', '=', uuid)
    .executeTakeFirst();
  if (!account) throw notFoundError('account');
  const inclusion = await basePlanInclusion();
  const plan = inclusion?.plan ?? null;
  const none = {
    included: false,
    annual_contribution: '0.00',
    contribution_percent: null,
    annual_employer_contribution: '0.00',
    annual_after_tax_contribution: '0.00',
    employer_match_percent: null,
    employer_match_limit_percent: null,
  };
  if (!plan || !inclusion) return { plan: null, ...none };
  const row = await getDb()
    .selectFrom('retirement_account_settings')
    .select(['annual_contribution', 'contribution_percent', 'annual_employer_contribution', 'annual_after_tax_contribution', 'employer_match_percent', 'employer_match_limit_percent'])
    .where('plan_id', '=', plan.id)
    .where('account_id', '=', account.id)
    .executeTakeFirst();
  // Whether the model includes it: the model's own inclusion (basePlanInclusion), limit and all.
  const included = inclusion.kept.has(account.id);
  return {
    plan: { uuid: plan.uuid, name: plan.name },
    included,
    annual_contribution: row ? String(row.annual_contribution) : '0.00',
    contribution_percent: row?.contribution_percent ?? null,
    annual_employer_contribution: row ? String(row.annual_employer_contribution) : '0.00',
    // After-tax money as the plan reads it: none once the account no longer takes it.
    annual_after_tax_contribution:
      row && takesAfterTaxMoney({ tax_treatment: account.tax_treatment ?? suggestedTaxTreatment(account), subtype: account.subtype }) ? String(row.annual_after_tax_contribution) : '0.00',
    employer_match_percent: row?.employer_match_percent ?? null,
    employer_match_limit_percent: row?.employer_match_limit_percent ?? null,
  };
}
