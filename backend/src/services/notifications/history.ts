import { sql } from 'kysely';
import { getDb } from '../../db/withTenant.js';
import { DomainError } from '../domainErrors.js';

/**
 * The active tenant's notification history (its `notifications` rows, under RLS), for its
 * admins: it names every member and their address.
 */

/** A request about a notification in the history that can't be carried out: answered with its status. */
export class NotificationHistoryError extends DomainError {}

/** A uuid the tenant's history doesn't have (another tenant's included). */
export const notificationNotFound = (): NotificationHistoryError =>
  new NotificationHistoryError(404, 'NOTIFICATION_NOT_FOUND', 'That notification is not in this tenant\'s history');

/** A retry of a notification that isn't failed: sent, waiting, or being sent (a retry already running). */
export const notificationNotFailed = (): NotificationHistoryError =>
  new NotificationHistoryError(
    400,
    'NOTIFICATION_NOT_FAILED',
    'Only a failed notification can be retried: this one has been sent, is waiting to go, or is being retried now'
  );

/** A retry while the deployment's notifications are turned off: nothing would send it. */
export const notificationsOff = (): NotificationHistoryError =>
  new NotificationHistoryError(
    409,
    'NOTIFICATIONS_OFF',
    'Notifications are turned off for this deployment, so nothing can be sent. A deployment admin can turn them on.'
  );

export interface NotificationHistoryFilter {
  page: number;
  limit: number;
  status?: string | undefined;
  type?: string | undefined;
}

/** A page of the history, newest first, with who each went to, and the page's place in the whole. */
export async function notificationHistory({ page, limit, status, type }: NotificationHistoryFilter) {
  const offset = (page - 1) * limit;

  let countQuery = getDb().selectFrom('notifications as n').select((eb) => eb.fn.countAll().as('count'));
  if (status) countQuery = countQuery.where('n.status', '=', status);
  if (type) countQuery = countQuery.where('n.notification_type', '=', type);
  const totalCount = Number((await countQuery.executeTakeFirstOrThrow()).count);

  let historyQuery = getDb()
    .selectFrom('notifications as n')
    .innerJoin('users as u', 'u.id', 'n.user_id')
    .select([
      'n.id',
      'n.uuid',
      'n.user_id',
      'u.email as user_email',
      sql<string>`CONCAT(u.first_name, ' ', u.last_name)`.as('user_name'),
      'n.notification_type',
      'n.status',
      'n.template_data',
      'n.scheduled_for',
      'n.sent_at',
      'n.last_attempt_at',
      'n.error_message',
      'n.retry_count',
      'n.ses_message_id',
      'n.created_at',
    ]);
  if (status) historyQuery = historyQuery.where('n.status', '=', status);
  if (type) historyQuery = historyQuery.where('n.notification_type', '=', type);
  const notifications = await historyQuery.orderBy('n.created_at', 'desc').orderBy('n.id', 'desc').limit(limit).offset(offset).execute();

  return {
    notifications,
    pagination: {
      page,
      limit,
      totalCount,
      totalPages: Math.ceil(totalCount / limit),
      hasMore: offset + limit < totalCount,
    },
  };
}

/** Delete the tenant's whole history; returns how many rows went. */
export async function clearNotificationHistory(): Promise<number> {
  const result = await getDb().deleteFrom('notifications').executeTakeFirst();
  return Number(result.numDeletedRows ?? 0);
}
