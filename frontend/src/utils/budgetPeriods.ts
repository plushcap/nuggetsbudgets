import type { BudgetPeriodResponse } from '@nuggets/shared';
/**
 * Budget-period display helpers.
 *
 * The API returns budget periods in ascending chronological order (year, then
 * month), and the header's period stepper depends on that: it moves through the
 * periods by array INDEX with its prev/next arrows. So the fetched order must be
 * left alone.
 *
 * Selection dropdowns want the opposite: the newest period first, so the one
 * you almost always want is at the top instead of the bottom of a long scroll.
 * (Picking a stale period by mistake silently mis-files a transaction — it
 * still shows a budget item, but lands in the wrong envelope.)
 *
 * Use this at the render site only; it returns a sorted COPY and never mutates
 * the query cache's array.
 */

/** Minimal shape needed to order a period — matches `BudgetPeriod`. */
interface PeriodLike {
  year: number;
  month_number: number;
}

/**
 * A copy of `periods` ordered newest first (most recent year+month at index 0).
 * Intended for selection dropdowns; leaves the source array untouched.
 */
export function periodsNewestFirst<T extends PeriodLike>(periods: readonly T[]): T[] {
  return [...periods].sort((a, b) => b.year - a.year || b.month_number - a.month_number);
}

/** What a picker needs to tell an archived or a closed period, and the one it has chosen: `BudgetPeriod`'s. */
interface ChoosablePeriod extends PeriodLike {
  id: number;
  uuid: string;
  archived_at?: string | null | undefined;
  closed_at?: string | null | undefined;
}

/** Whether the period is closed: its budget and its transactions are read-only until an admin reopens it. */
export const isPeriodClosed = (period: { closed_at?: string | null | undefined } | null | undefined): boolean => !!period?.closed_at;

/** A period's name as a picker lists it: a closed one says so. */
export const periodOptionLabel = (period: { name: string; closed_at?: string | null | undefined }): string =>
  isPeriodClosed(period) ? `${period.name} (Closed)` : period.name;

/**
 * The periods a picker offers, newest first: not the archived ones, which a member hid
 * (Settings → Budget Periods), but the one it has chosen, `selected` (its id or uuid), archived
 * or not, so the picker still shows what it holds: a transaction's period, the period shown.
 */
export function periodChoices<T extends ChoosablePeriod>(periods: readonly T[], selected?: number | string | null | undefined): T[] {
  return periodsNewestFirst(periods.filter((p) => !p.archived_at || p.id === selected || p.uuid === selected));
}

/**
 * The periods a transaction can be filed under, newest first, for the pickers that assign one
 * (the transaction editor, Add Transaction, a transfer, the quick actions): neither archived
 * nor closed, since the server refuses a closed one. The one already chosen, `selected` (its
 * id or uuid), stays in the list whatever its state, so the picker shows what the transaction
 * holds; {@link periodOptionLabel} marks it Closed.
 */
export function assignablePeriods<T extends ChoosablePeriod>(periods: readonly T[], selected?: number | string | null | undefined): T[] {
  return periodsNewestFirst(
    periods.filter((p) => (!p.archived_at && !p.closed_at) || p.id === selected || p.uuid === selected),
  );
}

/**
 * The closed period among the ones `periodIds` name (a transaction's own, and its splits'), or
 * null: the server keeps such a transaction as it is (409 BUDGET_PERIOD_CLOSED), so the pages
 * show it locked, with this period as the reason.
 */
export function closedPeriodAmong<T extends ChoosablePeriod>(periods: readonly T[], periodIds: readonly (number | null | undefined)[]): T | null {
  return periods.find((period) => !!period.closed_at && periodIds.includes(period.id)) ?? null;
}

/** The `YYYY-MM` key a period goes by in the Budget page's URL and saved selection. */
export function periodKey(period: PeriodLike): string {
  return `${period.year}-${String(period.month_number).padStart(2, '0')}`;
}

/** The index of the period a `YYYY-MM` key names, or -1. */
function indexOfKey(periods: readonly PeriodLike[], key: string): number {
  const [yearStr = '', monthStr = ''] = key.split('-');
  const year = parseInt(yearStr);
  const month = parseInt(monthStr);
  if (isNaN(year) || isNaN(month)) return -1;
  return periods.findIndex((p) => p.year === year && p.month_number === month);
}

/**
 * Which period (an index into the chronological `periods`) the Budget page shows:
 * 1. the URL's `period`: a period's uuid or its `YYYY-MM` key;
 * 2. else the period saved this session (`YYYY-MM`);
 * 3. else the period of `today` (a `YYYY-MM-DD` calendar date), else the active
 *    period, else the newest.
 * A URL or saved value that names no period shows the first one (index 0); it
 * doesn't fall through to the next rule.
 */
export function resolvePeriodIndex(
  periods: readonly (PeriodLike & { uuid: string; status?: BudgetPeriodResponse['status'] | undefined })[],
  urlPeriod: string | null,
  savedPeriod: string | null,
  today: string,
): number {
  if (urlPeriod) {
    const byUuid = periods.findIndex((p) => p.uuid === urlPeriod);
    if (byUuid >= 0) return byUuid;
    return Math.max(indexOfKey(periods, urlPeriod), 0);
  }
  if (savedPeriod) return Math.max(indexOfKey(periods, savedPeriod), 0);
  const current = indexOfKey(periods, today.slice(0, 7));
  if (current >= 0) return current;
  const active = periods.findIndex((p) => p.status === 'active');
  if (active >= 0) return active;
  return periods.length > 0 ? periods.length - 1 : 0;
}
