import { backupRunOutcome, backupVerifyOutcome, type BackupRuns, type SyncLog } from '@nuggets/shared';
import type { StatusTone } from './StatusDot';
import { formatInstantDate } from '../utils/dateUtils';

/**
 * The Settings page's status lines, one for each card that has one (MCP access, Bank
 * connection, Backups), from the answers its pages already read. Each takes `now`, so a test
 * can fix it.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * When an instant was, for a card's status line: "just now", "12 minutes ago", "3 hours ago",
 * then the day ("Nov 3"; with its year when that isn't this one). Undefined for no instant or
 * one that doesn't parse.
 */
export function whenAgo(instant: string | null | undefined, now: Date = new Date()): string | undefined {
  if (!instant) return undefined;
  const then = new Date(instant);
  if (Number.isNaN(then.getTime())) return undefined;
  const ago = now.getTime() - then.getTime();
  if (ago < MINUTE) return 'just now';
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)} minute${ago < 2 * MINUTE ? '' : 's'} ago`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)} hour${ago < 2 * HOUR ? '' : 's'} ago`;
  return formatInstantDate(instant, undefined, {
    month: 'short',
    day: 'numeric',
    ...(then.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** Whole days from an instant to now. */
const daysSince = (instant: string, now: Date = new Date()): number => Math.floor((now.getTime() - new Date(instant).getTime()) / DAY);

/** A card's status line: what it says, and its tone (green all well, amber a look soon, red failed). */
export interface CardStatus {
  text: string;
  tone: StatusTone;
}

/** A token is said to expire soon within this many days. */
const TOKEN_EXPIRY_NOTICE_DAYS = 14;
/** A backup this many days old or older is said to be missing ("No backup in 9 days"). */
const BACKUP_STALE_DAYS = 8;

/** MCP access: how many of your tokens still work, and how many stop soon. Nothing for none. */
export function mcpTokensStatus(tokens: readonly { expiresAt: string }[] | undefined, now: Date = new Date()): CardStatus | undefined {
  if (!tokens?.length) return undefined;
  const count = `${tokens.length} active token${tokens.length === 1 ? '' : 's'}`;
  const soon = tokens
    .map((token) => new Date(token.expiresAt).getTime() - now.getTime())
    .filter((left) => !Number.isNaN(left) && left < TOKEN_EXPIRY_NOTICE_DAYS * DAY);
  if (soon.length === 0) return { text: count, tone: 'green' };
  const days = Math.max(0, Math.ceil(Math.min(...soon) / DAY));
  const when = days === 0 ? 'today' : days === 1 ? 'in 1 day' : `in ${days} days`;
  return { text: `${count} · ${soon.length} expire${soon.length === 1 ? 's' : ''} ${when}`, tone: 'amber' };
}

/** Bank connection: when the ledger's newest sync was, and how it went. Nothing before the first. */
export function bankSyncStatus(latest: SyncLog | null | undefined, now: Date = new Date()): CardStatus | undefined {
  if (!latest) return undefined;
  const began = latest.sync_start_time ?? latest.created_at;
  const when = whenAgo(latest.sync_end_time ?? began, now);
  if (!when) return undefined;
  if (latest.sync_status === 'started') {
    // Running for longer than any sync takes: a stopped server left it behind.
    return now.getTime() - new Date(began).getTime() < HOUR ? { text: 'Syncing now', tone: 'blue' } : { text: `Last sync ${when} · didn't finish`, tone: 'amber' };
  }
  if (latest.sync_status === 'failed') return { text: `Last sync ${when} · failed`, tone: 'red' };
  if (latest.sync_status === 'partial') return { text: `Last sync ${when} · with problems`, tone: 'amber' };
  return { text: `Last sync ${when}`, tone: 'green' };
}

/**
 * Backups: the newest one that worked, and whether it passed a verify; that the newest run
 * failed; or that none has been made for a while (or ever).
 */
export function backupStatus(data: BackupRuns | undefined, now: Date = new Date()): CardStatus | undefined {
  if (!data) return undefined;
  const [newest] = data.runs;
  if (!newest) return { text: 'No backups yet', tone: 'amber' };
  if (newest.outcome === backupRunOutcome.enum.failed) {
    const when = whenAgo(newest.finishedAt, now);
    return { text: when ? `Last backup failed · ${when}` : 'Last backup failed', tone: 'red' };
  }
  const days = daysSince(newest.finishedAt, now);
  if (days >= BACKUP_STALE_DAYS) return { text: `No backup in ${days} days`, tone: 'amber' };
  const day = formatInstantDate(newest.finishedAt, undefined, {
    month: 'short',
    day: 'numeric',
    ...(new Date(newest.finishedAt).getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
  if (newest.verifyOutcome === backupVerifyOutcome.enum.failed) return { text: `Last backup ${day} · verify failed`, tone: 'red' };
  if (newest.passedVerifyAt) return { text: `Last backup ${day} · verified`, tone: 'green' };
  return { text: `Last backup ${day}`, tone: 'green' };
}

