import { monthIndexOf } from './retirementDates.js';
import type { RetirementModel, RetirementModelAccount, RetirementModelStockGrants, RetirementModelStockPrice } from './retirementModel.js';
import type { RetirementPlanSettings } from './retirementSettings.js';
import type { ModelTiming } from './retirementTiming.js';
import { settingsCents, jobChangeOf } from './retirementWork.js';
import { STOCK_VEST_FLAT_WITHHOLDING } from './stockGrants.js';

/**
 * Stock grants (RSUs) in a retirement plan: which upcoming vests it counts, at what price, and a
 * fall in a stock's price. Shares that haven't vested aren't the household's yet, so a plan counts
 * none unless its settings say so (`stock_grants.count`).
 *
 * A counted vest is wages of its owner's in the year it falls in, at one price in today's dollars
 * for the whole plan: a share price is taken to keep up with inflation and no more. It is counted
 * only while its owner works in the plan: before the month they retire, and on or before their last
 * day at the job (the plan's `last_days`, or a layoff's). It isn't salary: no contribution's
 * percent, limit or wages count it, nor Social Security's record.
 */

/** The price a plan uses for a stock, in cents (which may have a fraction), before any fall; null without one. */
export function planStockPriceCents(settings: RetirementPlanSettings, securityUuid: string, price: RetirementModelStockPrice | null): number | null {
  const choice = settings.stock_grants;
  if (choice.price === 'own') {
    const own = choice.own_prices[securityUuid];
    if (own !== undefined) return Number(own) * 100;
  }
  if (price === null) return null;
  switch (choice.price) {
    case 'today':
      return price.latest_cents;
    case 'median':
      return price.median_cents;
    case 'average':
      return price.average_cents;
    // One's own price not given for this stock: as the default.
    case 'own':
    case 'lower_of_median_and_today':
      return Math.min(price.median_cents, price.latest_cents);
  }
}

/** A stock's price after the plan's fall in it, as a fraction of the price before: 1 with none. */
export const afterDrop = (settings: RetirementPlanSettings, securityUuid: string): number => 1 - (settings.stock_grants.price_drops[securityUuid] ?? 0) / 100;

/** A vest the plan counts, as wages before tax. */
export interface PlannedVest {
  person_uuid: string;
  month_index: number;
  cents: number;
}

/** Why an upcoming vest isn't counted. */
export type VestLeftOut = 'not_counted' | 'after_date' | 'after_last_day' | 'not_working' | 'no_price';

/** Each upcoming vest of the model, with what the plan counts it as, or why it doesn't. */
export function stockVestPlan(model: RetirementModel, timing: ModelTiming): { vest: RetirementModelStockGrants['vests'][number]; counted: PlannedVest | null; left_out: VestLeftOut | null }[] {
  const grants = model.stock_grants;
  if (!grants) return [];
  const { settings } = model;
  const choice = settings.stock_grants;
  const prices = new Map(grants.securities.map((s) => [s.uuid, planStockPriceCents(settings, s.uuid, s.price)]));
  return grants.vests.map((vest) => {
    const leave = (left_out: VestLeftOut) => ({ vest, counted: null, left_out });
    if (choice.count === 'none') return leave('not_counted');
    if (choice.count === 'until' && (choice.count_until === null || vest.vest_date > choice.count_until)) return leave('after_date');
    const owner = timing.people.get(vest.person_uuid);
    if (!owner?.in_plan || !owner.works) return leave('not_working');
    const month = monthIndexOf(vest.vest_date);
    const lastDay = choice.last_days[vest.person_uuid];
    const job = jobChangeOf(settings, vest.person_uuid);
    if (month >= owner.retireIndex || (lastDay !== undefined && vest.vest_date > lastDay) || (job !== null && vest.vest_date > job.last_day)) return leave('after_last_day');
    const price = prices.get(vest.security_uuid) ?? null;
    if (price === null) return leave('no_price');
    const cents = Math.round(vest.shares * price * afterDrop(settings, vest.security_uuid));
    return { vest, counted: { person_uuid: vest.person_uuid, month_index: month, cents }, left_out: null };
  });
}

/** The vests the plan counts. */
export const plannedVests = (model: RetirementModel, timing: ModelTiming): PlannedVest[] =>
  stockVestPlan(model, timing).flatMap((row) => (row.counted && row.counted.cents > 0 ? [row.counted] : []));

/** What is left of a kept vest once its employer has withheld for tax, as a fraction: the usual federal and Medicare rates, and the plan's state rate. */
export const keptShareOfVest = (settings: RetirementPlanSettings): number => Math.max(0, 1 - STOCK_VEST_FLAT_WITHHOLDING - (settings.tax_mode === 'federal' ? settings.state_tax_percent / 100 : 0));

/**
 * The model's accounts after the plan's falls in its single stocks: each account's balance less
 * the fall of the shares of them it holds, and a taxable account's share of gains less it too (the
 * fall takes the gain first; the cost stays).
 */
export function accountsAfterDrops(model: RetirementModel): readonly RetirementModelAccount[] {
  const { single_stocks: stocks } = model;
  if (!stocks || Object.keys(model.settings.stock_grants.price_drops).length === 0) return model.accounts;
  const lost = new Map<string, number>();
  for (const stock of stocks) {
    const part = 1 - afterDrop(model.settings, stock.uuid);
    if (part <= 0) continue;
    for (const held of stock.holdings) lost.set(held.account_uuid, (lost.get(held.account_uuid) ?? 0) + Math.round(held.value_cents * part));
  }
  return model.accounts.map((account) => {
    // At most what the account has: lots worth more than its balance (cash owed, say) can't take it below zero.
    const fall = Math.min(lost.get(account.uuid) ?? 0, Math.max(0, account.balance_cents));
    if (fall === 0) return account;
    const balance = account.balance_cents - fall;
    const gains = account.gains_fraction;
    const left = gains === null || account.tax_treatment !== 'taxable' ? gains : balance > 0 ? Math.max(0, gains * account.balance_cents - fall) / balance : 0;
    return { ...account, balance_cents: balance, gains_fraction: left };
  });
}

const countingVests = (model: RetirementModel, count: RetirementPlanSettings['stock_grants']['count']): RetirementModel => ({
  ...model,
  settings: { ...model.settings, stock_grants: { ...model.settings.stock_grants, count } },
});

/** The model counting every upcoming vest: the "with RSUs" answer beside the plan's own. */
export const withAllStockGrants = (model: RetirementModel): RetirementModel => countingVests(model, 'all');
/** The model counting none: the answer beside a plan's that counts some. */
export const withNoStockGrants = (model: RetirementModel): RetirementModel => countingVests(model, 'none');

/** A layoff's severance in cents, 0 without one. */
export const severanceCents = (settings: RetirementPlanSettings): number => settingsCents(settings.layoff.severance);
