import { describe, it, expect } from 'vitest';
import { backupStatus, bankSyncStatus, mcpTokensStatus, whenAgo } from '../settingsHubStatus';
import type { BackupRun, BackupRuns, SyncLog } from '@nuggets/shared';

/** The Settings hub's status lines, at a fixed moment. */
const NOW = new Date('2026-11-15T15:00:00.000Z');
const before = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const dayOf = (instant: string) => new Date(instant).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

const sync = (fields: Partial<SyncLog>): SyncLog =>
  ({ sync_status: 'completed', sync_start_time: before(HOUR), sync_end_time: before(HOUR), created_at: before(HOUR), ...fields }) as SyncLog;
const run = (fields: Partial<BackupRun>): BackupRun =>
  ({ outcome: 'succeeded', finishedAt: before(DAY), passedVerifyAt: null, verifyOutcome: null, ...fields }) as BackupRun;
const runs = (...list: BackupRun[]): BackupRuns => ({ runs: list, lastVerifiedAt: null, verifyOverdue: false });

describe('whenAgo', () => {
  it.each([
    [10_000, 'just now'],
    [MIN, '1 minute ago'],
    [42 * MIN, '42 minutes ago'],
    [HOUR + MIN, '1 hour ago'],
    [23 * HOUR, '23 hours ago'],
  ])('says %i ms ago as "%s"', (ms, words) => {
    expect(whenAgo(before(ms), NOW)).toBe(words);
  });

  it('names the day after a day, with its year when not this one, and nothing for no instant', () => {
    expect(whenAgo(before(3 * DAY), NOW)).toBe(dayOf(before(3 * DAY)));
    expect(whenAgo('2024-02-10T12:00:00.000Z', NOW)).toMatch(/2024/);
    expect(whenAgo(null, NOW)).toBeUndefined();
    expect(whenAgo('not a time', NOW)).toBeUndefined();
  });
});

describe('mcpTokensStatus', () => {
  it('counts the tokens, and says how many stop within two weeks and when the first does', () => {
    const at = (ms: number) => ({ expiresAt: new Date(NOW.getTime() + ms).toISOString() });
    expect(mcpTokensStatus([at(60 * DAY)], NOW)).toEqual({ text: '1 active token', tone: 'green' });
    expect(mcpTokensStatus([at(7 * DAY), at(10 * DAY), at(90 * DAY)], NOW)).toEqual({
      text: '3 active tokens · 2 expire in 7 days',
      tone: 'amber',
    });
    expect(mcpTokensStatus([at(HOUR)], NOW)?.text).toBe('1 active token · 1 expires in 1 day');
    expect(mcpTokensStatus([], NOW)).toBeUndefined();
    expect(mcpTokensStatus(undefined, NOW)).toBeUndefined();
  });
});

describe('bankSyncStatus', () => {
  it('says when the newest sync ended, toned by how it went', () => {
    expect(bankSyncStatus(sync({ sync_end_time: before(2 * HOUR) }), NOW)).toEqual({ text: 'Last sync 2 hours ago', tone: 'green' });
    expect(bankSyncStatus(sync({ sync_status: 'failed', sync_end_time: before(2 * HOUR) }), NOW)).toEqual({ text: 'Last sync 2 hours ago · failed', tone: 'red' });
    expect(bankSyncStatus(sync({ sync_status: 'partial' }), NOW)).toEqual({ text: 'Last sync 1 hour ago · with problems', tone: 'amber' });
  });

  it('says a sync is running, unless it began longer ago than any sync takes', () => {
    expect(bankSyncStatus(sync({ sync_status: 'started', sync_start_time: before(5 * MIN), sync_end_time: null }), NOW)).toEqual({ text: 'Syncing now', tone: 'blue' });
    expect(bankSyncStatus(sync({ sync_status: 'started', sync_start_time: before(3 * HOUR), sync_end_time: null }), NOW)).toEqual({
      text: "Last sync 3 hours ago · didn't finish",
      tone: 'amber',
    });
  });

  it('says nothing before the first sync', () => {
    expect(bankSyncStatus(null, NOW)).toBeUndefined();
    expect(bankSyncStatus(undefined, NOW)).toBeUndefined();
  });
});

describe('backupStatus', () => {
  it('names the day of the newest backup, and that it passed a verify or failed one', () => {
    const day = dayOf(before(DAY));
    expect(backupStatus(runs(run({})), NOW)).toEqual({ text: `Last backup ${day}`, tone: 'green' });
    expect(backupStatus(runs(run({ passedVerifyAt: before(HOUR), verifyOutcome: 'passed' })), NOW)).toEqual({ text: `Last backup ${day} · verified`, tone: 'green' });
    expect(backupStatus(runs(run({ verifyOutcome: 'failed' })), NOW)).toEqual({ text: `Last backup ${day} · verify failed`, tone: 'red' });
  });

  it('says the newest backup failed, ahead of an older one that worked', () => {
    expect(backupStatus(runs(run({ outcome: 'failed', finishedAt: before(3 * HOUR) }), run({})), NOW)).toEqual({ text: 'Last backup failed · 3 hours ago', tone: 'red' });
  });

  it('says how long there has been none, once that is more than a week, and when there has never been one', () => {
    expect(backupStatus(runs(run({ finishedAt: before(7 * DAY) })), NOW)?.tone).toBe('green');
    expect(backupStatus(runs(run({ finishedAt: before(9 * DAY + HOUR) })), NOW)).toEqual({ text: 'No backup in 9 days', tone: 'amber' });
    expect(backupStatus(runs(), NOW)).toEqual({ text: 'No backups yet', tone: 'amber' });
    expect(backupStatus(undefined, NOW)).toBeUndefined();
  });
});
