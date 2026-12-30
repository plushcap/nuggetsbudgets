import type { CloseOutStatusResponse } from '@nuggets/shared';
import { plural, transactionsToReview } from '@nuggets/shared';
import type { Step } from '../StepList';
import { calendarMonthKey, formatInstantDate } from '../../utils/dateUtils';

/** What Close-Out knows of the period's close-out status: still loading, not loaded, or the server's answer. */
export type CloseOutStatusState =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; status: CloseOutStatusResponse };

const TITLES = ['Review statement', 'Balance accounts', 'Reconcile envelopes', 'Close period'];

/**
 * The first check's note, with the open period's transactions to review as a link to them on Tasks:
 * everyone's, since another person's keep the month open too. The link lists what the check
 * counts, which no other filter of the list does.
 */
function noteOf(key: string, note: string, status: CloseOutStatusResponse): Pick<Step, 'note' | 'noteLink'> {
  const words = transactionsToReview(status.to_review);
  if (key !== 'statement' || !(status.to_review > 0)) return { note };
  // The rest of the note ("1 item overspent"), all of it where the server's doesn't count them.
  const rest = (note.endsWith(words) ? note.slice(0, -words.length) : note).replace(/,\s*$/, '');
  const query = new URLSearchParams({ assignee: 'all', closeOutPeriod: status.period.uuid, period: calendarMonthKey(status.period.start_date) ?? '' });
  return { ...(rest ? { note: rest } : {}), noteLink: { text: words, to: `/tasks?${query}` } };
}

/**
 * The four steps of closing out a period. The first three are the server's checks, as it
 * worked them out (GET /budget-periods/:uuid/close-out): the page shows them, and closing
 * enforces the same ones, so the two can't disagree. A step is done when its check is, the
 * first that isn't is the step in hand, and the rest wait. The last is the close itself: done
 * once the period is closed, in hand when it can be closed, and otherwise waiting, with why
 * (an earlier period to close first, steps to finish, its last day).
 *
 * A closed month shows its checks as they stood at the close (the server answers the saved
 * ones), or, with `today`, as they stand today (`since_close.steps`). A month closed without its
 * checks ("close all earlier months as they are") had them passed over: an unfinished one shows
 * muted, "Not checked at close", not as a problem still to solve beside "Closed".
 */
export function closeOutSteps(known: CloseOutStatusState, { today = false }: { today?: boolean } = {}): Step[] {
  if (known.state !== 'ready') {
    const note = known.state === 'loading' ? 'Checking…' : "Didn't load";
    return TITLES.map((title) => ({ title, status: 'todo', note }));
  }
  const { status } = known;
  const checks = today && status.since_close ? status.since_close.steps : status.steps;
  // Passed over at the close: the checks as they stood then (today's are today's, shown as they are).
  const unchecked = status.closed && status.period.closed_unchecked && !(today && status.since_close);
  const left = checks.filter((step) => !step.complete).length;
  const close = status.closed
    ? {
        key: 'close',
        title: 'Close period',
        complete: true,
        note: `${status.period.closed_unchecked ? 'Closed without checks' : 'Closed'}${status.period.closed_at ? ` ${formatInstantDate(status.period.closed_at)}` : ''}`,
      }
    : {
        key: 'close',
        title: 'Close period',
        complete: false,
        // Periods are closed in order: an earlier open one comes first, whatever else is left.
        note: status.close_first
          ? `After ${status.close_first.name}`
          : left > 0
            ? `${plural(left, 'step', 'steps')} to finish first`
            : status.ended ? 'Ready to close' : 'After its last day',
      };

  let inHand = false;
  return [
    ...checks.map((step) => (unchecked && !step.complete ? { ...step, note: `Not checked at close: ${step.note}`, skipped: true } : step)),
    close,
  ].map((step): Step => {
    const { title, complete, note } = step;
    if ('skipped' in step) return { title, status: 'skipped', note };
    if (complete) return { title, status: 'done', note };
    const stepStatus = inHand ? 'todo' : 'current';
    inHand = true;
    return { title, status: stepStatus, ...noteOf(step.key, note, status) };
  });
}
