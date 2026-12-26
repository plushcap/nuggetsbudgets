import { addMonthsToDay, type StockGrant, type StockGrantInput, type StockVest } from '@nuggets/shared';
import { createDefaultStockVestRow, type StockGrantFormData, type StockVestRowFormData } from '../types/forms';
import { toCents } from './currency';
import { mediumDate } from './dateUtils';
import { decimalUnits, unitsText } from './decimalText';

/** The decimal places a share count keeps. */
export const SHARE_PLACES = 6;

/** A number as plain decimal text, never with an exponent: 0.0000005 isn't one, a share count has 6 places. */
const plain = (value: number): string => value.toFixed(SHARE_PLACES).replace(/\.?0+$/, '');

/** "ACME grant of May 15, 2025". */
export const grantName = (grant: { security: { ticker: string }; grant_date: string }): string => `${grant.security.ticker} grant of ${mediumDate(grant.grant_date)}`;

/** The shares a vest left after the ones withheld for tax; null until the withheld ones are recorded. */
export const sharesKept = (vest: Pick<StockVest, 'shares' | 'shares_withheld'>): number | null =>
  vest.shares_withheld === null ? null : Math.round((vest.shares - vest.shares_withheld) * 1e6) / 1e6;

/** A vest with the grant it is of. */
export interface GrantVest {
  grant: StockGrant;
  vest: StockVest;
}

/** The grants' vests of one status: the upcoming by day, the soonest first; the others the latest first. */
export function vestsOf(grants: readonly StockGrant[], status: StockVest['status']): GrantVest[] {
  const found = grants.flatMap((grant) => grant.vests.filter((vest) => vest.status === status).map((vest) => ({ grant, vest })));
  const order = status === 'upcoming' ? 1 : -1;
  return found.sort((a, b) => order * a.vest.vest_date.localeCompare(b.vest.vest_date));
}

/** What the vests' estimates add up to, in dollars; null when one has none (its stock has no price). */
export function addUp(vests: readonly GrantVest[], figure: 'value' | 'value_after_withholding'): number | null {
  let cents = 0;
  for (const { vest } of vests) {
    const amount = vest[figure];
    if (amount === null) return null;
    cents += toCents(amount);
  }
  return cents / 100;
}

/** The edit form of a saved grant. */
export const stockGrantFormFrom = (grant: StockGrant): StockGrantFormData => ({
  person_uuid: grant.person.uuid,
  employer_uuid: grant.employer.uuid,
  security_uuid: grant.security.uuid,
  grant_date: grant.grant_date,
  grant_number: grant.grant_number ?? '',
  shares: plain(grant.shares),
  vests: grant.vests.map((vest) => ({ uuid: vest.uuid, vest_date: vest.vest_date, shares: plain(vest.shares) })),
  notes: grant.notes ?? '',
});

/** The request a form makes: every vest, the saved ones by their uuid. */
export const stockGrantBody = (form: StockGrantFormData): StockGrantInput => ({
  person_uuid: form.person_uuid,
  employer_uuid: form.employer_uuid,
  security_uuid: form.security_uuid,
  grant_date: form.grant_date,
  grant_number: form.grant_number.trim() || null,
  shares: form.shares.trim(),
  notes: form.notes.trim() || null,
  vests: form.vests.map((vest) => ({ ...(vest.uuid === null ? {} : { uuid: vest.uuid }), vest_date: vest.vest_date, shares: vest.shares.trim() })),
});

/** The next vest's row: six months after the last one, with as many shares; a year after the grant for the first. */
export function nextVestRow(form: Pick<StockGrantFormData, 'grant_date' | 'vests'>): StockVestRowFormData {
  const last = form.vests[form.vests.length - 1];
  const from = last?.vest_date || (form.vests.length === 0 ? form.grant_date : '');
  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(from);
  return createDefaultStockVestRow(isDay ? addMonthsToDay(from, last ? 6 : 12) : '', last?.shares ?? '');
}

/** The shares the rows schedule, and what is left of the grant's, as text; null while a box can't be read. */
export function scheduledShares(form: Pick<StockGrantFormData, 'shares' | 'vests'>): { scheduled: string; left: string; over: boolean } | null {
  const total = decimalUnits(form.shares, SHARE_PLACES);
  if (total === null) return null;
  let sum = 0n;
  for (const vest of form.vests) {
    const units = decimalUnits(vest.shares, SHARE_PLACES);
    if (units === null) return null;
    sum += units;
  }
  const left = total - sum;
  return { scheduled: unitsText(sum, SHARE_PLACES), left: unitsText(left < 0n ? -left : left, SHARE_PLACES), over: left < 0n };
}
