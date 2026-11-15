import { FEE_TYPE_LABELS, HOLDING_EVENT_TYPE_LABELS, holdingEventType, vocabularyLabel, type DataFreshnessReport } from '@nuggets/shared';
import { calendarDatePart, calendarDaysBetween, todayLocal, toCalendarDateString } from './dateUtils';

/**
 * How the investment pages word their data: a holding event's name and the direction of its
 * money (the activity ledger, a position's history), the age of a piece of reference data, a
 * lot's holding term, and the prompt that asks an agent to refresh what is stale.
 */

/** What an event row needs to be named and signed: the fields `GET /investments/events` sends. */
interface EventLike {
  event_type: string;
  fee_type: string | null;
  total_amount: number | null;
}

/** An event's name: its type's label, and a fee's kind after it ("Fee · Advisory"). */
export function holdingEventLabel(event: Pick<EventLike, 'event_type' | 'fee_type'>): string {
  const type = vocabularyLabel(HOLDING_EVENT_TYPE_LABELS, event.event_type);
  return event.fee_type ? `${type} · ${vocabularyLabel(FEE_TYPE_LABELS, event.fee_type)}` : type;
}

/** The events that pay cash out of the account: a buy's cost, a fee. */
const CASH_PAID: readonly string[] = [holdingEventType.enum.buy, holdingEventType.enum.fee];

/**
 * An event's amount as the account's cash saw it. The API's `total_amount` carries no sign (a
 * buy's cost and a sale's proceeds are both positive), so a buy and a fee are shown negative:
 * money paid. Everything else stays as recorded: a sale's proceeds, a dividend, a cash merger,
 * and the events that move no cash (a reinvested dividend, a transfer, an import). Null stays null.
 */
export function signedEventAmount(event: Pick<EventLike, 'event_type' | 'total_amount'>): number | null {
  if (event.total_amount === null) return null;
  return CASH_PAID.includes(event.event_type) ? -Math.abs(event.total_amount) : event.total_amount;
}

/** An age in whole days, in words: "Today", "1 day", "12 days"; "—" for none. */
export function ageInDays(days: number | null | undefined): string {
  if (days === null || days === undefined || Number.isNaN(days)) return '—';
  if (days <= 0) return 'Today';
  return days === 1 ? '1 day' : `${days.toLocaleString()} days`;
}

/** How long ago an instant (a `*_at` timestamp) was, by local calendar days: "Today", "Yesterday", "5 days ago"; null for none. */
export function instantAge(value: string | null | undefined, today: string = todayLocal()): string | null {
  if (!value) return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  const days = calendarDaysBetween(toCalendarDateString(at), today);
  if (Number.isNaN(days)) return null;
  if (days <= 0) return 'Today';
  return days === 1 ? 'Yesterday' : `${days.toLocaleString()} days ago`;
}

/**
 * Whether shares held since `holdingPeriodStart` would be a long-term sale on `day`: held more
 * than one year, as the server's cost-basis engine counts it (the first long-term day is the day
 * after the one-year anniversary; a Feb 29 start's anniversary is Feb 28). Null when either
 * isn't a calendar date.
 */
export function isLongTermOn(holdingPeriodStart: string, day: string = todayLocal()): boolean | null {
  const start = calendarDatePart(holdingPeriodStart);
  const on = calendarDatePart(day);
  if (!start || !on) return null;
  const [year, month, date] = [start.slice(0, 4), start.slice(5, 7), start.slice(8, 10)];
  const nextYear = String(Number(year) + 1).padStart(4, '0');
  // Only Feb 29 has no same day a year on (the next year is never a leap year).
  const anniversary = month === '02' && date === '29' ? `${nextYear}-02-28` : `${nextYear}-${month}-${date}`;
  return on > anniversary;
}

/** What to paste to an AI agent: each kind of stale data and the tickers it covers. */
export function refreshPrompt(report: DataFreshnessReport): string {
  const lines: string[] = ['Please refresh stale Nuggets investment data via the MCP tools:'];
  const tickers = (rows: readonly { ticker: string }[]) => rows.map((row) => row.ticker).join(', ');
  if (report.stale_prices.length) lines.push(`- Prices (${report.stale_prices.length}): ${tickers(report.stale_prices)}`);
  if (report.stale_compositions.length) lines.push(`- Fund composition (${report.stale_compositions.length}): ${tickers(report.stale_compositions)}`);
  if (report.missing_expense_ratios.length) lines.push(`- Expense ratios (${report.missing_expense_ratios.length}): ${tickers(report.missing_expense_ratios)}`);
  return lines.join('\n');
}
