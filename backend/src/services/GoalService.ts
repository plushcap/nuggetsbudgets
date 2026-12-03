import { sql, type RawBuilder } from 'kysely';
import { getDb } from '../db/withTenant.js';
import { accountBalanceService } from './AccountBalanceService.js';
import { ControlPlaneError } from './controlPlaneErrors.js';
import { DomainError } from './domainErrors.js';
import { refuseIfBusy } from '../utils/apiError.js';
import { firstMissingReference, missingReferenceError } from './tenantReferences.js';
import { deleteImageByUrl, imageUrl, storeImage } from './ImageService.js';
import { appToday } from '../utils/appDate.js';
import { addMonths, daysBetween, firstOfMonth, lastOfMonth } from '../utils/calendarDate.js';
import { centsToAmount, centsToNumber, invalidAmountAnswer, numericToCents, readCents } from '../utils/money.js';
import { type GOAL_HISTORY_PERIODS, type GoalCreateInput, type GoalUpdateInput, goalStatus, monthIndexOf } from '@nuggets/shared';
import { projectedDay } from '../utils/goalProjection.js';
import { oneRow, present } from '../utils/present.js';

/** The average length of a month in days (365.25 / 12). */
const DAYS_PER_MONTH = 30.4375;

/**
 * A goal refusal: a goal that isn't there (or is another ledger's, which RLS
 * hides), an amount its NUMERIC(12,2) column can't hold, no image to delete. Thrown by
 * GoalService and answered by the route wrapper, which rolls back what was written.
 */
export class GoalError extends DomainError {}

/** An account id that names no account of this ledger: 400 INVALID_REFERENCE, naming the field. */
async function refuseMissingAccount(id: number): Promise<void> {
    if (await firstMissingReference({ account_id: id })) {
        const { error, code } = missingReferenceError('account_id');
        throw new GoalError(400, code, error, { field: 'account_id' });
    }
}

/** No such goal in this ledger: 404. */
const goalNotFound = (): GoalError => new GoalError(404, 'NOT_FOUND', 'Goal not found');

/**
 * The columns a goal answers with, under the names the goal routes use. No numeric id: a goal
 * is named by its uuid.
 */
const GOAL_COLUMNS = [
    'uuid',
    'name',
    'description',
    'notes',
    'instructions',
    'target_amount',
    'target_date',
    'monthly_amount as estimated_monthly_contribution',
    'image_path',
    'status',
    'created_at',
    'updated_at',
] as const;

/**
 * A goal's amount from the body (goalCreateSchema's moneyInput: a number or decimal text,
 * as sent) as exact text for its NUMERIC(12,2) column, null when not given; more than 2
 * decimals or more than the column holds is a 400 INVALID_AMOUNT.
 */
function goalAmount(value: number | string | null | undefined, field: string): string | null {
    if (value == null) return null;
    const read = readCents(value);
    if ('cents' in read) return centsToAmount(read.cents);
    const answer = invalidAmountAnswer(field, read.problem);
    throw new GoalError(400, answer.code, answer.error);
}

/** The step a goal's balance history is drawn at, as a constant make_interval() fragment. */
const HISTORY_STEP: Record<(typeof GOAL_HISTORY_PERIODS)[number], RawBuilder<unknown>> = {
    day: sql`make_interval(days => 1)`,
    week: sql`make_interval(weeks => 1)`,
    month: sql`make_interval(months => 1)`,
    year: sql`make_interval(years => 1)`,
};

/** The dates a goal's balance history is drawn at: `limit` steps of `period` back from today, and today (at most ten years of days). */
function historyDates(range: GoalBalanceHistoryRange): RawBuilder<unknown> {
    const step = HISTORY_STEP[range.period];
    return sql`
        SELECT g.d::DATE AS date_point, g.n
          FROM generate_series(app_today() - (${range.limit} * ${step}), app_today(), ${step}) WITH ORDINALITY AS g(d, n)`;
}

/** How far back a goal's balance history goes: `limit` steps of `period` (goalBalanceHistoryQuery). */
export interface GoalBalanceHistoryRange {
    limit: number;
    period: (typeof GOAL_HISTORY_PERIODS)[number];
}

/**
 * The longest progress history one request may ask for: ten years of month ends.
 * A longer range is refused; with no start date, the goal's life is cut to its latest ten
 * years.
 */
export const PROGRESS_HISTORY_MAX_MONTHS = 120;

/**
 * A goal's progress on one day, computed from the balances when it is read and
 * never stored. The amounts are decimal text with two places, as the NUMERIC columns of
 * the retired goal_progress_history table answered them. A goal counts only its accounts, so
 * the two are the same figure.
 */
export interface GoalProgressPoint {
    /** The calendar day ('YYYY-MM-DD') the progress is taken at the end of. */
    snapshot_date: string;
    total_from_accounts: string;
    total_progress: string;
}

/**
 * The days a goal's progress history is drawn at, ascending: each month end from `start`
 * to `end`, none after `today` (it is history, not a forecast), and `today` itself when
 * it falls in the range. Calendar dates ('YYYY-MM-DD'), compared as text.
 */
export function progressHistoryDates(start: string, end: string, today: string): string[] {
    const last = end < today ? end : today;
    const dates: string[] = [];
    for (let monthEnd = lastOfMonth(start); monthEnd <= last; monthEnd = lastOfMonth(addMonths(firstOfMonth(monthEnd), 1))) {
        dates.push(monthEnd);
    }
    if (start <= today && today <= end && dates[dates.length - 1] !== today) dates.push(today);
    return dates;
}

/**
 * A goal's links to accounts (goal_accounts), each a range of days. A link is in effect on day
 * d when `valid_from <= d AND (valid_to IS NULL OR d < valid_to)`. At most one per goal and
 * account is open (`valid_to IS NULL`, a unique index); the closed ones are written only here,
 * under the goal's lock.
 *
 * Today is the ledger's (app_today()), so a change of its time zone can move today back a
 * day or two, before the first day of a link made or the last day of one closed under the
 * old zone. Linking again then goes on with that link rather than open one beside it, and
 * unlinking one whose first day is after today deletes it, as one made today is.
 */

/** Another change held the goal's row past the lock timeout, or deadlocked with this one: try again. */
const goalBusy = (): GoalError =>
    new GoalError(409, 'RECORD_BUSY', 'Another change to this goal was being saved at the same time, so nothing was changed. Try again.');

/**
 * Lock the goal's row before changing its links, so two changes of one goal's links run
 * one after the other, each reading the ranges the other wrote; a lock timeout or a deadlock
 * is a 409 RECORD_BUSY (not a 500).
 */
async function lockGoal(goalId: number): Promise<void> {
    await refuseIfBusy(() => getDb().selectFrom('goals').select('id').where('id', '=', goalId).forNoKeyUpdate().execute(), goalBusy());
}

/**
 * Link account `accountId` to the goal from the ledger's today (valid_from's default,
 * app_today()). Nothing changes when it is linked now. A link that ends today or later goes on
 * (the latest such one): it was in effect up to today, so a new range would meet or overlap it.
 * Returns the open link's id.
 */
async function openLink(goalId: number, accountId: number): Promise<number> {
    await lockGoal(goalId);
    const open = await getDb()
        .selectFrom('goal_accounts')
        .select('id')
        .where('goal_id', '=', goalId)
        .where('account_id', '=', accountId)
        .where('valid_to', 'is', null)
        .executeTakeFirst();
    if (open) return open.id;
    const reopened = await sql<{ id: number }>`
        UPDATE goal_accounts SET valid_to = NULL
         WHERE id = (SELECT id FROM goal_accounts
                      WHERE goal_id = ${goalId} AND account_id = ${accountId} AND valid_to >= app_today()
                      ORDER BY valid_from DESC, id DESC LIMIT 1)
        RETURNING id
    `.execute(getDb());
    if (reopened.rows[0]) return reopened.rows[0].id;
    const added = await getDb()
        .insertInto('goal_accounts')
        .values({ goal_id: goalId, account_id: accountId })
        .returning('id')
        .executeTakeFirstOrThrow();
    return added.id;
}

/**
 * Unlink account `accountId` from the goal from the ledger's today: its open link ends today,
 * so it counts up to the end of yesterday. One made today (or on a later day, under a time zone
 * that has moved today back) is deleted instead: it counted at the end of no day before
 * today. Nothing happens when it isn't linked now.
 */
async function closeLink(goalId: number, accountId: number): Promise<void> {
    await lockGoal(goalId);
    await sql`
        DELETE FROM goal_accounts
         WHERE goal_id = ${goalId} AND account_id = ${accountId} AND valid_to IS NULL AND valid_from >= app_today()
    `.execute(getDb());
    await sql`
        UPDATE goal_accounts SET valid_to = app_today()
         WHERE goal_id = ${goalId} AND account_id = ${accountId} AND valid_to IS NULL
    `.execute(getDb());
}

/** A goal's progress now (GoalService.calculateCurrentProgress), in dollars. */
interface CurrentProgress {
    totalFromAccounts: number;
    totalProgress: number;
}

/**
 * One goal's points asked of the progress query: at `dates` (null for today), with the links and
 * hiding of `linksAsOf` at every one when it is given, else each date's own.
 */
interface ProgressRequest {
    goalId: number;
    dates: ReadonlyArray<string | null>;
    linksAsOf?: string | null | undefined;
}

/** A goal's first day (the day it was created, in the application time zone) and today. */
interface GoalLife {
    firstDay: string;
    today: string;
}

/** What a goal's projection reads of its row. */
interface ProjectionGoal {
    target_amount: string | null;
    estimated_monthly_contribution: string | null;
    target_date: string | null;
}

/** A goal's projected completion (GoalService.projectCompletion). */
export interface GoalProjection {
    currentProgress: number;
    targetAmount: number | null;
    remainingAmount: number | null;
    pastPerformanceMonths: number | null;
    plannedContributionMonths: number | null;
    /** Calendar dates ('YYYY-MM-DD'). */
    pastPerformanceDate: string | null;
    plannedContributionDate: string | null;
}

/**
 * The days a goal's growth rate is measured at (GoalService.calculateGrowthRate): the latest
 * `months + 1` points of its progress history over its life so far, month ends and today. Null
 * with fewer than 3, so a goal begun this month or last has no rate yet.
 */
function growthDates({ firstDay, today }: GoalLife, months: number): string[] | null {
    // Far enough back to hold `months + 1` points, and not before the goal began.
    const earliest = addMonths(firstOfMonth(today), -(months + 1));
    const dates = progressHistoryDates(firstDay > earliest ? firstDay : earliest, today, today).slice(-(months + 1));
    // Not enough history to calculate growth rate
    return dates.length < 3 ? null : dates;
}

/** The growth per month that `points` (ascending) show: the change from the oldest to the newest over the months between them. */
function growthOf(points: readonly GoalProgressPoint[]): number | null {
    const newest = points.at(-1);
    const oldest = points[0];
    if (!newest || !oldest) return null;
    const elapsedMonths = daysBetween(oldest.snapshot_date, newest.snapshot_date) / DAYS_PER_MONTH;
    if (elapsedMonths <= 0) return null;

    const changeCents = numericToCents(newest.total_progress) - numericToCents(oldest.total_progress);
    return centsToNumber(changeCents) / elapsedMonths;
}

/**
 * What a goal has left to reach its target at `currentProgress`, in cents (0 or less once
 * reached); null for a goal with no target. In cents: as floats, 160.25 - 159.95 came out as
 * 0.30000000000001137.
 */
function centsToTarget(goal: ProjectionGoal, currentProgress: number): number | null {
    return goal.target_amount == null ? null : numericToCents(goal.target_amount) - numericToCents(currentProgress);
}

/**
 * A goal's projection from its row and its progress now. `today` and `growthRate` (its growth
 * per month, GoalService.calculateGrowthRate) are asked for only when the projection needs them:
 * today once it has a target, the rate while it has some of it left to reach.
 */
async function projectionOf(
    goal: ProjectionGoal,
    currentProgress: number,
    today: () => Promise<string>,
    growthRate: () => Promise<number | null>
): Promise<GoalProjection> {
    const monthlyCents = numericToCents(goal.estimated_monthly_contribution ?? 0);
    const remainingCents = centsToTarget(goal, currentProgress);
    // No target (a goal made as a budget item, before goals were their own): nothing to reach,
    // so no remaining and no date. It read as reached today (NaN target, 0 - progress left).
    if (goal.target_amount == null || remainingCents === null) {
        return {
            currentProgress,
            targetAmount: null,
            remainingAmount: null,
            pastPerformanceMonths: null,
            plannedContributionMonths: null,
            pastPerformanceDate: null,
            plannedContributionDate: null,
        };
    }
    const targetAmount = centsToNumber(numericToCents(goal.target_amount));
    const remainingAmount = centsToNumber(remainingCents);
    const day = await today();

    // If already at or over target, return immediately
    if (remainingAmount <= 0) {
        return {
            currentProgress,
            targetAmount,
            remainingAmount,
            pastPerformanceMonths: 0,
            plannedContributionMonths: 0,
            pastPerformanceDate: day,
            plannedContributionDate: day
        };
    }

    // Calculate based on past performance (3+ months of history)
    const rate = await growthRate();
    let pastPerformanceMonths: number | null = null;
    let pastPerformanceDate: string | null = null;

    if (rate !== null && rate > 0) {
        pastPerformanceMonths = Math.ceil(remainingAmount / rate);
        pastPerformanceDate = projectedDay(day, pastPerformanceMonths, goal.target_date);
    }

    // Calculate based on planned contributions
    let plannedContributionMonths: number | null = null;
    let plannedContributionDate: string | null = null;

    if (monthlyCents > 0) {
        // In whole cents: as floats, 1.10 left at 0.10 a month came out as 12 months, not 11.
        plannedContributionMonths = Math.ceil(remainingCents / monthlyCents);
        plannedContributionDate = projectedDay(day, plannedContributionMonths, goal.target_date);
    }

    return {
        currentProgress,
        targetAmount,
        remainingAmount,
        pastPerformanceMonths,
        plannedContributionMonths,
        pastPerformanceDate,
        plannedContributionDate
    };
}

/**
 * GoalService - Manages financial goal tracking and progress calculations
 *
 * A goal (goals) tracks progress toward a financial target by the balances of the accounts
 * linked to it (goal_accounts). It isn't part of the budget.
 *
 * Supports:
 * - Current progress calculation
 * - Progress history: the same figure at each month end, computed from the balances
 *   when it is read (nothing is stored)
 * - Growth rate analysis (past performance), from that history
 * - Projection to completion
 */
export class GoalService {
    // Every query runs on the request's tenant transaction via getDb() (callers run
    // inside tenantHandler), so the service takes no pool.

    /**
     * Current progress for a goal: its progress as of today ({@link progressAt}), so this
     * figure and the last point of its history are one definition.
     */
    async calculateCurrentProgress(goalId: number): Promise<CurrentProgress> {
        return oneRow([...(await this.currentProgressOf([goalId])).values()], 'the progress query');
    }

    /**
     * {@link calculateCurrentProgress} of each of the goals, in one query: each goal's progress
     * as of today. A goal that isn't the tenant's has its progress of nothing linked, 0.
     */
    private async currentProgressOf(goalIds: readonly number[]): Promise<Map<number, CurrentProgress>> {
        // One date asked for each goal (today: app_today(), in the same query), one point each.
        const points = await this.progressQuery(goalIds.map((goalId) => ({ goalId, dates: [null] })));
        const progress = new Map<number, CurrentProgress>();
        for (const [goalId, [now]] of points) {
            if (!now) continue;
            progress.set(goalId, {
                totalFromAccounts: centsToNumber(numericToCents(now.total_from_accounts)),
                totalProgress: centsToNumber(numericToCents(now.total_progress))
            });
        }
        return progress;
    }

    /**
     * A goal's progress at the end of each of `dates`, ascending, one point per distinct
     * date: the balances as of each date of the accounts linked to the goal on that date and
     * not hidden on it, from account_balances_as_of (one pass over their transactions for every
     * date, with the one balance definition, so a transaction counts from its date on).
     * Computed in one query, never from a stored figure. A failure propagates rather than
     * counting them as $0.
     *
     * Links and hiding have a history: a link counts on day d when
     * `valid_from <= d AND (valid_to IS NULL OR d < valid_to)`, and an account is hidden on
     * d when it is within one of its account_hidden_ranges, the same half-open days. So
     * adding or removing a link, or hiding or showing an account, changes the history only
     * from that day: a point at the end of that day takes the change, the ones before it
     * don't. From today on, a point takes the links open now and the accounts'
     * `hide_account` flags, as the goal's lists do: a change of the ledger's time zone can
     * move today back before the first day a range was stored with.
     *
     * `linksAsOf` takes the links and hiding of that one day at every date instead: the
     * growth rate measures the accounts the goal counts now, so linking an account that
     * already holds money isn't growth, nor unlinking one a loss.
     */
    async progressAt(
        goalId: number,
        dates: readonly string[],
        options: { linksAsOf?: string | undefined } = {}
    ): Promise<GoalProgressPoint[]> {
        return (await this.progressQuery([{ goalId, dates, linksAsOf: options.linksAsOf ?? null }])).get(goalId) ?? [];
    }

    /**
     * {@link progressAt}'s query, for several goals at once: each request's goal at its
     * `dates` (null for today, app_today() in the same query, not read in another first), with
     * the links and hiding of its `linksAsOf` (a calendar date) at every date when it is given.
     * Each goal's points, ascending, one per distinct date; a goal with no date asked for has
     * none. A goal is asked for once.
     */
    private async progressQuery(requests: readonly ProgressRequest[]): Promise<Map<number, GoalProgressPoint[]>> {
        const goalIds: number[] = [];
        const dates: Array<string | null> = [];
        const linksAsOf: Array<string | null> = [];
        for (const request of requests) {
            for (const date of request.dates) {
                goalIds.push(request.goalId);
                dates.push(date);
                linksAsOf.push(request.linksAsOf ?? null);
            }
        }
        const points = new Map<number, GoalProgressPoint[]>();
        if (goalIds.length === 0) return points;
        // Set-returning functions and range joins: raw sql.
        const { rows } = await sql<GoalProgressPoint & { goal_id: number }>`
            WITH points AS (
                SELECT DISTINCT p.goal_id, COALESCE(p.as_of, app_today()) AS as_of, p.links_as_of
                  FROM unnest(${goalIds}::int[], ${dates}::date[], ${linksAsOf}::date[]) AS p(goal_id, as_of, links_as_of)
            ), dates AS (
                -- Each point, the day whose links and hiding it takes (its own, or
                -- linksAsOf), and whether that day is today or later: then the links open
                -- now and the hide_account flags, whatever days the ranges were stored with.
                SELECT p.goal_id, p.as_of, s.links_day, s.links_day >= app_today() AS is_now
                  FROM points p
                  CROSS JOIN LATERAL (SELECT COALESCE(p.links_as_of, p.as_of) AS links_day) s
            ), counted_accounts AS (
                -- On each date, the accounts the goal counts: linked to it then, and not
                -- hidden then. DISTINCT: an account counts once, however its links fall.
                SELECT DISTINCT d.goal_id, d.as_of, ga.account_id
                  FROM dates d
                  JOIN goal_accounts ga
                    ON ga.goal_id = d.goal_id
                   AND CASE WHEN d.is_now THEN ga.valid_to IS NULL
                            ELSE ga.valid_from <= d.links_day AND (ga.valid_to IS NULL OR d.links_day < ga.valid_to) END
                  JOIN accounts a ON a.id = ga.account_id
                 WHERE CASE WHEN d.is_now THEN NOT a.hide_account
                            ELSE NOT EXISTS (
                                SELECT 1 FROM account_hidden_ranges h
                                 WHERE h.account_id = ga.account_id
                                   AND (h.hidden_from IS NULL OR h.hidden_from <= d.links_day)
                                   AND (h.hidden_to IS NULL OR d.links_day < h.hidden_to)) END
            ), from_accounts AS (
                SELECT ca.goal_id, ca.as_of, SUM(b.balance) AS total
                  FROM counted_accounts ca
                  JOIN account_balances_as_of(ARRAY(SELECT DISTINCT account_id FROM counted_accounts), ARRAY(SELECT DISTINCT as_of FROM dates)) b
                    ON b.account_id = ca.account_id AND b.as_of = ca.as_of
                 GROUP BY ca.goal_id, ca.as_of
            )
            SELECT d.goal_id,
                   d.as_of::text AS snapshot_date,
                   round(COALESCE(fa.total, 0), 2)::text AS total_from_accounts,
                   round(COALESCE(fa.total, 0), 2)::text AS total_progress
              FROM dates d
              LEFT JOIN from_accounts fa ON fa.goal_id = d.goal_id AND fa.as_of = d.as_of
             ORDER BY d.goal_id, d.as_of
        `.execute(getDb());
        for (const { goal_id, ...point } of rows) {
            const goalPoints = points.get(goal_id);
            if (goalPoints) goalPoints.push(point);
            else points.set(goal_id, [point]);
        }
        return points;
    }

    /** The goal's first day (the day it was created, in the application time zone) and today. */
    private async goalLife(goalId: number): Promise<GoalLife> {
        const { rows } = await sql<{ first_day: string; today: string }>`
            SELECT (created_at AT TIME ZONE app_timezone())::date::text AS first_day, app_today()::text AS today
              FROM goals
             WHERE id = ${goalId}
        `.execute(getDb());
        const [life] = rows;
        if (!life) {
            throw new ControlPlaneError(404, 'GOAL_NOT_FOUND', 'Goal not found');
        }
        return { firstDay: life.first_day, today: life.today };
    }

    /**
     * Average growth per month over the latest `months + 1` points of the goal's progress
     * history over its life so far (month ends, and today; {@link getProgressHistory}):
     * the change from the oldest of them to the newest, divided by the months between
     * their dates. Needs at least 3 points, so a goal begun this month or last has
     * no rate yet: null.
     *
     * Every point counts the accounts the goal counts at the newest one (`linksAsOf`):
     * growth is what they gained, not what linking, unlinking, hiding or showing one added
     * or took away.
     */
    async calculateGrowthRate(goalId: number, months: number = 3): Promise<number | null> {
        const life = await this.goalLife(goalId);
        return (await this.growthRates([{ goalId, life }], months)).get(goalId) ?? null;
    }

    /**
     * {@link calculateGrowthRate} of each of the goals, given its life (its first day, and
     * today), in one progress query for all of them: null for a goal with too little history.
     */
    private async growthRates(goals: ReadonlyArray<{ goalId: number; life: GoalLife }>, months: number): Promise<Map<number, number | null>> {
        const requests: ProgressRequest[] = [];
        for (const { goalId, life } of goals) {
            const dates = growthDates(life, months);
            if (dates) requests.push({ goalId, dates, linksAsOf: dates[dates.length - 1] ?? null });
        }
        const points = await this.progressQuery(requests);
        return new Map(goals.map(({ goalId }) => [goalId, growthOf(points.get(goalId) ?? [])]));
    }

    /**
     * Project completion date based on growth rates
     * Returns two projections:
     * - Based on past performance (actual growth rate)
     * - Based on planned contributions (estimated_monthly_contribution)
     */
    async projectCompletion(goalId: number, knownProgress?: { totalProgress: number }): Promise<GoalProjection> {
        // Get goal details
        const goalRows = await getDb()
            .selectFrom('goals')
            .select(['target_amount', 'monthly_amount as estimated_monthly_contribution', 'target_date'])
            .where('id', '=', goalId)
            .execute();

        const goal = goalRows[0];
        if (!goal) {
            throw new Error(`Goal not found with id: ${goalId}`);
        }

        // Current progress: reuse the caller's when it already computed it.
        const progress = knownProgress ?? await this.calculateCurrentProgress(goalId);
        // Calculate based on past performance (3+ months of history)
        return projectionOf(goal, progress.totalProgress, () => appToday(), () => this.calculateGrowthRate(goalId, 3));
    }

    /**
     * A goal's progress history: its progress ({@link progressAt}) at each month end
     * from `startDate` to `endDate`, and today when it falls in the range; never after
     * today. Without an end date the range ends today. Without a start date it begins on
     * the day the goal was created (its life so far), at most
     * {@link PROGRESS_HISTORY_MAX_MONTHS} months before the range's last day. A start
     * date after the end date given, or a range of more months than that up to its last
     * day, is refused (a 400), so a request can't build more than about 120 points. A
     * range wholly after today has none.
     */
    async getProgressHistory(goalId: number, range: { startDate?: string | undefined; endDate?: string | undefined } = {}): Promise<GoalProgressPoint[]> {
        const { firstDay, today } = await this.goalLife(goalId);
        const end = range.endDate ?? today;
        // The last day a point is drawn at.
        const last = end < today ? end : today;
        let start: string;
        if (range.startDate !== undefined) {
            start = range.startDate;
            if (range.endDate !== undefined && start > range.endDate) {
                throw new ControlPlaneError(400, 'INVALID_DATE_RANGE', 'start_date must be on or before end_date');
            }
            if (start > last) return [];
            if (monthIndexOf(last) - monthIndexOf(start) > PROGRESS_HISTORY_MAX_MONTHS) {
                throw new ControlPlaneError(
                    400,
                    'DATE_RANGE_TOO_LONG',
                    `A goal's progress history covers at most ${PROGRESS_HISTORY_MAX_MONTHS / 12} years: ask for a shorter range`
                );
            }
        } else {
            const earliest = addMonths(last, -PROGRESS_HISTORY_MAX_MONTHS);
            start = firstDay > earliest ? firstDay : earliest;
        }
        return this.progressAt(goalId, progressHistoryDates(start, end, today));
    }

    /**
     * Link an account to a goal, from today on: a no-op when it is linked now.
     * Returns the link's id.
     */
    async associateAccount(goalId: number, accountId: number): Promise<number> {
        // An account of this ledger (RLS hides the others): a 400 INVALID_REFERENCE otherwise,
        // as for every numeric id in a body, not the foreign-key error's 500.
        await refuseMissingAccount(accountId);

        return openLink(goalId, accountId);
    }

    /**
     * Unlink an account from a goal, from today on: the link is closed, so the
     * goal's history before today still counts it.
     */
    async removeAccountAssociation(goalId: number, accountId: number): Promise<void> {
        await closeLink(goalId, accountId);
    }

    /**
     * The accounts linked to a goal now and not hidden, each with the day it is linked
     * since (`linked_since`, a calendar date).
     */
    async getAssociatedAccounts(goalId: number) {
        const balanceService = accountBalanceService;

        const rows = await getDb()
            .selectFrom('goal_accounts as ga')
            .innerJoin('accounts as a', 'ga.account_id', 'a.id')
            .select([
                'a.id',
                'a.uuid',
                'a.name',
                'a.account_type',
                'a.account_group',
                'a.subtype',
                'a.icon',
                'ga.created_at as associated_at',
                'ga.valid_from as linked_since'
            ])
            .where('ga.goal_id', '=', goalId)
            // Linked now: a closed link is history.
            .where('ga.valid_to', 'is', null)
            .where('a.hide_account', '=', false)
            .orderBy('a.name')
            .execute();

        // All balances in one query; unavailable (null), never $0, on failure.
        const balances = await balanceService.tryGetBalances(rows.map(a => a.id));
        const accountsWithBalances = rows.map((account) => ({
            ...account,
            calculated_balance: balances ? (balances.get(account.id) ?? 0) : null,
            balance_unavailable: balances === null
        }));

        return accountsWithBalances;
    }

    // ====================================================================
    // THE GOAL ROUTES: a goal named by its uuid
    // ====================================================================

    /** The goals of the ledger (RLS: its own). */
    private goals() {
        return getDb().selectFrom('goals');
    }

    /** The id of the goal `uuid` names, or a 404 GoalError. */
    async goalIdOf(uuid: string): Promise<number> {
        const row = await this.goals().select('id').where('uuid', '=', uuid).executeTakeFirst();
        if (!row) throw goalNotFound();
        return row.id;
    }

    /**
     * A goal's figures beside its row: its progress now, as a share of its target, and what is
     * left. A goal with no target (one made as a budget item before goals were their own)
     * has no share and nothing left to reach: null, not 0% and minus its progress.
     */
    private progressFigures(targetAmount: string | null, progress: { totalProgress: number }) {
        if (targetAmount == null) {
            return { current_progress: progress.totalProgress, progress_percentage: null, remaining_amount: null };
        }
        const target = Number(targetAmount); // numeric arrives as string from pg
        return {
            current_progress: progress.totalProgress,
            progress_percentage: target > 0 ? Math.min((progress.totalProgress / target) * 100, 100) : 0,
            remaining_amount: centsToNumber(numericToCents(targetAmount) - numericToCents(progress.totalProgress)),
        };
    }

    /**
     * The goals that aren't archived, by target date (then newest first), each with how many
     * accounts it links now (a closed link is history), its progress and its projected
     * completion date: what {@link calculateCurrentProgress} and {@link projectCompletion}
     * answer for it. The list's query reads each goal's first day and today (one day for the
     * whole list), the progress of every goal is one query, and the growth rate of every goal
     * still short of its target one more ({@link growthRates}), where each goal made five.
     */
    async listGoals() {
        // The links open now, counted once each (GROUP BY the goal's key).
        const rows = await getDb()
            .selectFrom('goals as g')
            .leftJoin('goal_accounts as ga', (join) => join.onRef('ga.goal_id', '=', 'g.id').on('ga.valid_to', 'is', null))
            .select([
                'g.id',
                'g.uuid',
                'g.name',
                'g.description',
                'g.notes',
                'g.instructions',
                'g.target_amount',
                'g.target_date',
                'g.monthly_amount as estimated_monthly_contribution',
                'g.image_path',
                'g.status',
                'g.created_at',
                'g.updated_at',
            ])
            .select((eb) => [eb.fn.count<string>('ga.id').distinct().as('account_count')])
            .select([
                sql<string>`(g.created_at AT TIME ZONE app_timezone())::date::text`.as('first_day'),
                sql<string>`app_today()::text`.as('today'),
            ])
            .where('g.status', '!=', goalStatus.enum.archived)
            .groupBy('g.id')
            .orderBy('g.target_date', 'asc')
            .orderBy('g.created_at', 'desc')
            .execute();

        const progressOf = await this.currentProgressOf(rows.map((row) => row.id));
        const progressOfGoal = (id: number) => present(progressOf.get(id), 'the progress query');
        // The growth rate only of the goals still short of their target: a projection reads it of no other.
        const rates = await this.growthRates(
            rows
                .filter((row) => (centsToTarget(row, progressOfGoal(row.id).totalProgress) ?? 0) > 0)
                .map((row) => ({ goalId: row.id, life: { firstDay: row.first_day, today: row.today } })),
            3
        );

        const goals = [];
        for (const { id, first_day: _firstDay, today, ...goal } of rows) {
            const progress = progressOfGoal(id);
            const projection = await projectionOf(goal, progress.totalProgress, async () => today, async () => rates.get(id) ?? null);
            goals.push({
                ...goal,
                ...this.progressFigures(goal.target_amount, progress),
                // At the planned monthly amount when there is one, as the goal's page reads its
                // pace; at the recent growth only without a plan.
                projected_completion_date:
                    projection.plannedContributionMonths !== null ? projection.plannedContributionDate : projection.pastPerformanceDate,
            });
        }
        return goals;
    }

    /** One goal with its progress, projection, accounts and progress history (its life so far). */
    async getGoal(uuid: string) {
        const row = await this.goals().select(['id', ...GOAL_COLUMNS]).where('uuid', '=', uuid).executeTakeFirst();
        if (!row) throw goalNotFound();
        const { id, ...goal } = row;

        const progress = await this.calculateCurrentProgress(id);
        const projection = await this.projectCompletion(id, progress);
        const accounts = await this.getAssociatedAccounts(id);
        const history = await this.getProgressHistory(id);
        const { current_progress, progress_percentage, remaining_amount } = this.progressFigures(goal.target_amount, progress);
        return {
            ...goal,
            current_progress,
            total_from_accounts: progress.totalFromAccounts,
            progress_percentage,
            remaining_amount,
            projection,
            associated_accounts: accounts,
            progress_history: history,
        };
    }

    /**
     * A new goal (goalCreateSchema checked its fields), its amounts read in cents. It isn't part
     * of the budget: no budget month gets a line for it.
     */
    async createGoal(input: GoalCreateInput) {
        const target = goalAmount(input.target_amount, 'target_amount');
        const monthly = goalAmount(input.estimated_monthly_contribution, 'estimated_monthly_contribution');
        return getDb()
            .insertInto('goals')
            .values({
                name: input.name,
                description: input.description ?? null,
                notes: input.notes ?? null,
                instructions: input.instructions ?? null,
                target_amount: target,
                target_date: input.target_date,
                monthly_amount: monthly,
                status: input.status,
            })
            .returning(GOAL_COLUMNS)
            .executeTakeFirstOrThrow();
    }

    /**
     * Change the fields sent (goalUpdateSchema); a field not sent keeps its value. The ones a goal
     * may have none of, its description, notes, instructions and monthly contribution, are
     * cleared by null (null was read as not sent, so a client couldn't clear them).
     */
    async updateGoal(uuid: string, input: GoalUpdateInput) {
        const target = goalAmount(input.target_amount, 'target_amount');
        const monthly = goalAmount(input.estimated_monthly_contribution, 'estimated_monthly_contribution');
        const updated = await getDb()
            .updateTable('goals')
            .set({
                name: sql<string>`COALESCE(${input.name ?? null}, name)`,
                description: input.description === undefined ? sql<string | null>`description` : input.description,
                notes: input.notes === undefined ? sql<string | null>`notes` : input.notes,
                instructions: input.instructions === undefined ? sql<string | null>`instructions` : input.instructions,
                target_amount: sql<string | null>`COALESCE(${target}, target_amount)`,
                target_date: sql<string | null>`COALESCE(${input.target_date ?? null}, target_date)`,
                monthly_amount: input.estimated_monthly_contribution === undefined ? sql<string | null>`monthly_amount` : monthly,
                status: sql<string>`COALESCE(${input.status ?? null}, status)`,
                updated_at: sql<Date>`CURRENT_TIMESTAMP`,
            })
            .where('uuid', '=', uuid)
            .returning(GOAL_COLUMNS)
            .executeTakeFirst();
        if (!updated) throw goalNotFound();
        return updated;
    }

    /** Archive a goal (a soft delete: its status, not its row). */
    async archiveGoal(uuid: string) {
        const archived = await getDb()
            .updateTable('goals')
            .set({ status: goalStatus.enum.archived, updated_at: sql<Date>`CURRENT_TIMESTAMP` })
            .where('uuid', '=', uuid)
            .returning(GOAL_COLUMNS)
            .executeTakeFirst();
        if (!archived) throw goalNotFound();
        return archived;
    }

    /** Link account `accountId` to the goal `uuid` names, from today on ({@link associateAccount}). */
    async linkAccount(uuid: string, accountId: number): Promise<void> {
        await this.associateAccount(await this.goalIdOf(uuid), accountId);
    }

    /**
     * Unlink the account `accountUuid` names from the goal, from today on
     * ({@link removeAccountAssociation}). One that isn't linked, or isn't the ledger's, is
     * nothing to unlink: nothing changes.
     */
    async unlinkAccount(uuid: string, accountUuid: string): Promise<void> {
        const goalId = await this.goalIdOf(uuid);
        const account = await getDb().selectFrom('accounts').select('id').where('uuid', '=', accountUuid).executeTakeFirst();
        if (account) await this.removeAccountAssociation(goalId, account.id);
    }

    /** The goal's progress history ({@link getProgressHistory}) over a range of calendar dates. */
    async progressHistoryOf(uuid: string, range: { startDate?: string | undefined; endDate?: string | undefined }) {
        return this.getProgressHistory(await this.goalIdOf(uuid), range);
    }

    /**
     * The accounts the goal counts now: linked now (a closed link is history) and not
     * hidden, as its progress counts them (a hidden one was in the balance
     * histories, though not in the progress), each once.
     */
    private async countedAccounts(goalId: number) {
        return getDb()
            .selectFrom('goal_accounts as ga')
            .innerJoin('accounts as a', 'a.id', 'ga.account_id')
            .select(['a.id', 'a.name', 'a.uuid'])
            .distinct()
            .where('ga.goal_id', '=', goalId)
            .where('ga.valid_to', 'is', null)
            .where('a.hide_account', '=', false)
            .orderBy('a.id')
            .execute();
    }

    /**
     * The total balance of the accounts the goal counts now at each date of the range:
     * the one balance definition at each date, from one pass over their
     * transactions (account_balances_as_of).
     */
    async balanceHistory(uuid: string, range: GoalBalanceHistoryRange): Promise<Array<{ date: string; balance: number }>> {
        const goalId = await this.goalIdOf(uuid);
        const accountIds = (await this.countedAccounts(goalId)).map((account) => account.id);
        if (accountIds.length === 0) return [];

        const { rows } = await sql<{ date: string; balance: string }>`
            WITH date_series AS (${historyDates(range)})
            SELECT ds.date_point AS date, COALESCE(SUM(b.balance), 0) AS balance
              FROM date_series ds
              CROSS JOIN UNNEST(${accountIds}::int[]) AS u(account_id)
              LEFT JOIN account_balances_as_of(${accountIds}::int[], ARRAY(SELECT date_point FROM date_series)) b
                     ON b.account_id = u.account_id AND b.as_of = ds.date_point
             GROUP BY ds.n, ds.date_point
             ORDER BY ds.date_point ASC, ds.n
        `.execute(getDb());
        return rows.map((row) => ({ date: row.date, balance: centsToNumber(numericToCents(row.balance)) }));
    }

    /** {@link balanceHistory}, account by account. */
    async accountBalanceHistory(uuid: string, range: GoalBalanceHistoryRange) {
        const goalId = await this.goalIdOf(uuid);
        const accounts = await this.countedAccounts(goalId);
        if (accounts.length === 0) return [];

        const { rows } = await sql<{ account_id: number; date: string; balance: string }>`
            WITH date_series AS (${historyDates(range)})
            SELECT b.account_id, ds.date_point AS date, b.balance
              FROM date_series ds
              JOIN account_balances_as_of(${accounts.map((a) => a.id)}::int[], ARRAY(SELECT date_point FROM date_series)) b
                ON b.as_of = ds.date_point
             ORDER BY ds.date_point ASC, ds.n
        `.execute(getDb());
        return accounts.map((account) => ({
            account_id: account.id,
            account_uuid: account.uuid,
            account_name: account.name,
            history: rows
                .filter((row) => row.account_id === account.id)
                .map((row) => ({ date: row.date, balance: centsToNumber(numericToCents(row.balance)) })),
        }));
    }

    /**
     * Give the goal an image: its bytes stored in the ledger (storeImage takes its type from
     * them and strips their metadata), its URL on the goal, and the image it had deleted,
     * unless something else in the ledger shows it (a merchant may).
     */
    async setImage(uuid: string, file: { mimetype: string; buffer: Buffer }, userId: number | null): Promise<string> {
        const goal = await this.goals().select(['id', 'image_path']).where('uuid', '=', uuid).executeTakeFirst();
        if (!goal) throw goalNotFound();
        const imgUuid = await storeImage(getDb(), { mimeType: file.mimetype, data: file.buffer, createdByUserId: userId });
        const path = imageUrl(imgUuid);
        await getDb()
            .updateTable('goals')
            .set({ image_path: path, updated_at: sql<Date>`CURRENT_TIMESTAMP` })
            .where('id', '=', goal.id)
            .execute();
        await deleteImageByUrl(getDb(), goal.image_path);
        return path;
    }

    /** Take the goal's image off it, and delete it unless something else in the ledger shows it. One without an image is a 404. */
    async deleteImage(uuid: string): Promise<void> {
        const goal = await this.goals().select(['id', 'image_path']).where('uuid', '=', uuid).executeTakeFirst();
        if (!goal) throw goalNotFound();
        if (!goal.image_path) throw new GoalError(404, 'NOT_FOUND', 'No image found for this goal');
        await getDb()
            .updateTable('goals')
            .set({ image_path: null, updated_at: sql<Date>`CURRENT_TIMESTAMP` })
            .where('id', '=', goal.id)
            .execute();
        await deleteImageByUrl(getDb(), goal.image_path);
    }
}
