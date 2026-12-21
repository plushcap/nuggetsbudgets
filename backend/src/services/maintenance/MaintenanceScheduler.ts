import { runDetached } from '../../db/withTenant.js';
import { createLogger } from '../../utils/logger.js';
import { retentionPolicy, runRetention, type RetentionCounts, type RetentionOptions, type RetentionPolicy } from './retention.js';
import type { Scheduler } from '../schedulers/SchedulerRegistry.js';
import { sealPlainStoredFiles } from '../attachments/fileEncryption.js';

const logger = createLogger({ service: 'MaintenanceScheduler' });

const HOUR_MS = 60 * 60 * 1000;

/** What the jobs that need them are given, all of it required, so none is left out unnoticed: the backup directory's names, the attachments' directory, whether a backup runs. */
type RetentionInputs = Required<Pick<RetentionOptions, 'backupFileNames' | 'attachmentUploadDir' | 'backupRunning'>>;

export interface MaintenanceSchedulerOptions extends RetentionInputs {
  /** After a start, the first run waits this long, so it doesn't compete with startup. */
  firstRunDelayMs?: number;
  /** Then one run every this long. */
  intervalMs?: number;
  /** What a run does (runRetention; a stand-in in tests). */
  run?: (policy: RetentionPolicy, options: RetentionOptions) => Promise<RetentionCounts>;
  /** Then it encrypts the stored files that aren't yet (sealPlainStoredFiles; a stand-in in tests). */
  seal?: (uploadDir: string, options: { backupRunning: () => boolean; shouldStop: () => boolean }) => Promise<unknown>;
}

export interface MaintenanceStatus {
  nextRunAt: Date | null;
  running: boolean;
  lastRunStartedAt: Date | null;
  lastRunFinishedAt: Date | null;
  lastRunOutcome: 'success' | 'failed' | null;
  // Not what a run deleted: those are deployment-wide counts, across every organization,
  // and any signed-in user reads this (GET /api/status). They are in the log.
}

/**
 * Runs the retention job (services/maintenance/retention.ts), then encrypts the stored files that
 * aren't yet (services/attachments/fileEncryption.ts), once a day,
 * the first time 10 minutes after the server starts, so a server that restarts often
 * still runs it. The timer is re-armed before each run, so a run that fails costs one
 * day, never the schedule, and a run still going when the next is due is skipped. Armed
 * in runDetached: it runs as no request and in no ledger (CLAUDE.md). Stopping
 * waits for a run in progress, which stops between batches.
 */
export class MaintenanceScheduler implements Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private nextRunAt: Date | null = null;
  private current: Promise<void> | null = null;
  private stopping = false;
  private lastRunStartedAt: Date | null = null;
  private lastRunFinishedAt: Date | null = null;
  private lastRunOutcome: 'success' | 'failed' | null = null;
  private readonly firstRunDelayMs: number;
  private readonly intervalMs: number;
  private readonly run: NonNullable<MaintenanceSchedulerOptions['run']>;
  private readonly seal: NonNullable<MaintenanceSchedulerOptions['seal']>;
  private readonly inputs: RetentionInputs;

  constructor(options: MaintenanceSchedulerOptions) {
    this.firstRunDelayMs = options.firstRunDelayMs ?? 10 * 60 * 1000;
    this.intervalMs = options.intervalMs ?? 24 * HOUR_MS;
    this.run = options.run ?? runRetention;
    this.seal = options.seal ?? sealPlainStoredFiles;
    this.inputs = { backupFileNames: options.backupFileNames, attachmentUploadDir: options.attachmentUploadDir, backupRunning: options.backupRunning };
  }

  /** Arm the first run. Throws, arming nothing, when the retention settings are invalid. */
  async startScheduler(): Promise<void> {
    retentionPolicy();
    this.stopping = false;
    this.clearTimer();
    this.arm(this.firstRunDelayMs);
    logger.info({ nextRunAt: this.nextRunAt?.toISOString(), intervalHours: this.intervalMs / HOUR_MS }, 'Retention scheduled');
  }

  async stopScheduler(): Promise<void> {
    this.stopping = true;
    this.clearTimer();
    if (this.current) {
      logger.info('Waiting for the retention run in progress to stop');
      await this.current;
    }
  }

  getStatus(): MaintenanceStatus {
    return {
      nextRunAt: this.nextRunAt,
      running: this.current !== null,
      lastRunStartedAt: this.lastRunStartedAt,
      lastRunFinishedAt: this.lastRunFinishedAt,
      lastRunOutcome: this.lastRunOutcome,
    };
  }

  private arm(delayMs: number): void {
    this.nextRunAt = new Date(Date.now() + delayMs);
    this.timer = runDetached(() => setTimeout(() => void this.onTimer(), delayMs));
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nextRunAt = null;
  }

  private async onTimer(): Promise<void> {
    this.timer = null;
    this.nextRunAt = null;
    if (this.stopping) return;
    this.arm(this.intervalMs);
    if (this.current) {
      logger.warn('The previous retention run is still going; skipping this one');
      return;
    }
    this.current = this.runOnce().finally(() => {
      this.current = null;
    });
    await this.current;
  }

  private async runOnce(): Promise<void> {
    this.lastRunStartedAt = new Date();
    let outcome: 'success' | 'failed' = 'success';
    try {
      await this.run(retentionPolicy(), { ...this.inputs, shouldStop: () => this.stopping });
    } catch (err) {
      outcome = 'failed';
      logger.error({ err }, 'Retention run failed');
    }
    // Whatever retention did: one doesn't wait on the other.
    const { attachmentUploadDir, backupRunning } = this.inputs;
    try {
      if (attachmentUploadDir) await this.seal(attachmentUploadDir, { backupRunning: backupRunning ?? (() => false), shouldStop: () => this.stopping });
    } catch (err) {
      outcome = 'failed';
      logger.error({ err }, 'Encrypting the stored files failed');
    }
    this.lastRunOutcome = outcome;
    this.lastRunFinishedAt = new Date();
  }
}
