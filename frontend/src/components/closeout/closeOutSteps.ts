import type { CloseOutStatusResponse } from '@nuggets/shared';
import type { Step } from '../StepList';
import { formatInstantDate } from '../../utils/dateUtils';

/** What Close-Out knows of the period's close-out status: still loading, not loaded, or the server's answer. */
export type CloseOutStatusState =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; status: CloseOutStatusResponse };

const TITLES = ['Review statement', 'Balance accounts', 'Reconcile envelopes', 'Close period'];

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The four steps of closing out a period. The first three are the server's checks, as it
 * worked them out (GET /budget-periods/:uuid/close-out): the page shows them, and closing
 * enforces the same ones, so the two can't disagree. A step is done when its check is, the
 * first that isn't is the step in hand, and the rest wait. The last is the close itself: done
 * once the period is closed, in hand when it can be closed, and otherwise waiting, with why
 * (an earlier period to close first, steps to finish, its last day).
 */
export function closeOutSteps(known: CloseOutStatusState): Step[] {
  if (known.state !== 'ready') {
    const note = known.state === 'loading' ? 'Checking…' : "Didn't load";
    return TITLES.map((title) => ({ title, status: 'todo', note }));
  }
  const { status } = known;
  const left = status.steps.filter((step) => !step.complete).length;
  const close = status.closed
    ? { title: 'Close period', complete: true, note: status.period.closed_at ? `Closed ${formatInstantDate(status.period.closed_at)}` : 'Closed' }
    : {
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
  return [...status.steps, close].map(({ title, complete, note }): Step => {
    if (complete) return { title, status: 'done', note };
    const stepStatus = inHand ? 'todo' : 'current';
    inHand = true;
    return { title, status: stepStatus, note };
  });
}
