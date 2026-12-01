import { PAY_YEAR_PAY_LABEL, PAY_YEAR_TAX_YEARS, type PayYearCheck, type PayYearEmployerPaySource, type PayYearPaySource } from '@nuggets/shared';
import { formatInstantDate } from './dateUtils';
import { apiErrorMessage, errorCode, errorResponseData } from './errors';

/**
 * Pay years in words and addresses, for the pay year pages and the paycheck and W-2 pages' locks.
 * A pay year is a household person's tax year: a paycheck's is its pay date's, a W-2's its tax year.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether a year can be a pay year (1970 to 2100: the server refuses another). */
export const isPayYear = (year: number): boolean => Number.isInteger(year) && year >= PAY_YEAR_TAX_YEARS.min && year <= PAY_YEAR_TAX_YEARS.max;

/** A pay year's page: /paychecks/pay-years/:personUuid/:year. */
export const payYearPath = (personUuid: string, year: number): string => `/paychecks/pay-years/${encodeURIComponent(personUuid)}/${year}`;

/** The day a year was closed (an instant, in the browser's day): "Feb 1, 2026". */
export const closedDay = (closedAt: string): string => formatInstantDate(closedAt, 'en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** "Closed on Feb 1, 2026 by Sam Lee.", with what is known of it. */
export const closedText = (closedAt: string | null, closedBy: string | null): string =>
  `Closed${closedAt ? ` on ${closedDay(closedAt)}` : ''}${closedBy ? ` by ${closedBy}` : ''}.`;

/** A paycheck's pay year: its pay date's ('YYYY-MM-DD'). */
export const payDateYear = (payDate: string): number => Number(payDate.slice(0, 4));

/** The year's paychecks (the Paychecks list, filtered to the person and the year; an employer's too, when named). */
export const yearPaychecksPath = (personUuid: string, year: number, employerUuid?: string): string =>
  `/paychecks?${new URLSearchParams({ person: personUuid, year: String(year), ...(employerUuid ? { employer: employerUuid } : {}) }).toString()}`;

/** The year's W-2s (the W-2s list, filtered the same way). */
export const yearW2sPath = (personUuid: string, year: number, employerUuid?: string): string =>
  `/paychecks/w2s?${new URLSearchParams({ person: personUuid, year: String(year), ...(employerUuid ? { employer: employerUuid } : {}) }).toString()}`;

const PAY_SOURCE_WORDS: Readonly<Record<string, string>> = {
  w2_box_5: 'from W-2s (box 5)',
  stubs: 'from paystubs',
  mixed: 'W-2s and paystubs',
};

/** Where a year's (or an employer's) pay comes from, in words: "from W-2s (box 5)", "from paystubs", "W-2s and paystubs". */
export const paySourceWords = (source: PayYearPaySource | PayYearEmployerPaySource | null): string =>
  source === null ? 'Nothing on file' : (PAY_SOURCE_WORDS[source] ?? source);

/** What the pay is called, by where it comes from: "Gross pay (paystubs)" from stubs alone, else "Wages (W-2 box 5)". */
export const payLabel = (source: PayYearPaySource | PayYearEmployerPaySource | null): string => (source === 'stubs' ? 'Gross pay (paystubs)' : PAY_YEAR_PAY_LABEL);

/**
 * A check as a line for people: the employer's name before its message where it is about one
 * (the server's message names neither the employer nor an amount).
 */
export const checkText = (check: Pick<PayYearCheck, 'employer' | 'message'>): string => (check.employer ? `${check.employer.name}: ${check.message}` : check.message);

/**
 * The year's checks in the order a page shows them: what stops a close first, then what the
 * checks found, then what agrees. Each kind is read the same way (its `ok` and `blocks_close`),
 * so a kind the page has never seen shows too.
 */
export function orderedChecks<C extends Pick<PayYearCheck, 'ok' | 'blocks_close'>>(checks: readonly C[]): C[] {
  const rank = (check: C) => (!check.ok && check.blocks_close ? 0 : !check.ok ? 1 : 2);
  return checks.map((check, at) => ({ check, at })).sort((a, b) => rank(a.check) - rank(b.check) || a.at - b.at).map(({ check }) => check);
}

/** The checks that found something (what a close goes ahead with): not ok, and not one a close waits for. */
export const openIssues = <C extends Pick<PayYearCheck, 'ok' | 'blocks_close'>>(checks: readonly C[]): C[] => checks.filter((check) => !check.ok && !check.blocks_close);

/** A check of a closed year that stands otherwise today: `saved` null for one new since the close, `now` null for one gone since. */
export interface PayYearCheckChange {
  saved: PayYearCheck | null;
  now: PayYearCheck | null;
}

/** What a check is about, across the saved checks and today's: its kind, its employer and its row. */
const checkIdentity = (check: PayYearCheck): string => `${check.kind}|${check.employer?.uuid ?? ''}|${check.row_key ?? ''}`;

/**
 * A closed year's checks that today's (`since_close.checks`) stand otherwise than the saved ones:
 * its outcome (`ok`) or its figures changed, or it is new or gone since the close (the Social
 * Security statement uploaded, changed or deleted since, say). In the saved checks' order, then the
 * new ones. A check about a row (`row_key`) is left out: the row's own change says it
 * (`since_close.rows`).
 */
export function checkChanges(saved: readonly PayYearCheck[], now: readonly PayYearCheck[]): PayYearCheckChange[] {
  const byIdentity = (checks: readonly PayYearCheck[]) => new Map(checks.filter((check) => check.row_key === null).map((check) => [checkIdentity(check), check]));
  const before = byIdentity(saved);
  const after = byIdentity(now);
  const changes: PayYearCheckChange[] = [];
  for (const [identity, was] of before) {
    const is = after.get(identity);
    if (is === undefined) changes.push({ saved: was, now: null });
    else if (is.ok !== was.ok || is.w2_amount !== was.w2_amount || is.compared_amount !== was.compared_amount || is.difference !== was.difference) {
      changes.push({ saved: was, now: is });
    }
  }
  for (const [identity, is] of after) if (!before.has(identity)) changes.push({ saved: null, now: is });
  return changes;
}

/** A write refused because its pay year is closed: the server's words, and the pay year it names. */
export interface PayYearRefusal {
  message: string;
  /** The pay year's page; null when the answer didn't name it. */
  to: string | null;
  year: number | null;
}

/** A 409 PAY_YEAR_CLOSED (its details name the person and the year), else null. */
export function payYearClosedRefusal(error: unknown): PayYearRefusal | null {
  if (errorCode(error) !== 'PAY_YEAR_CLOSED') return null;
  const body = errorResponseData(error);
  const person = typeof body?.person_uuid === 'string' && UUID.test(body.person_uuid) ? body.person_uuid : null;
  const year = typeof body?.tax_year === 'number' && isPayYear(body.tax_year) ? body.tax_year : null;
  return {
    message: apiErrorMessage(error, 'This pay year is closed, so its paychecks and W-2s can’t be changed. A ledger admin can reopen it from Pay years.'),
    to: person !== null && year !== null ? payYearPath(person, year) : null,
    year,
  };
}
