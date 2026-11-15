import { Lock } from 'lucide-react';
import toast from 'react-hot-toast';
import { useCloseEarlierBudgetPeriodsMutation } from '../../hooks/queries';
import type { useConfirmation } from '../../hooks/useConfirmation';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';

/** "3 months" / "1 month". */
export const monthsWord = (count: number): string => `${count} ${count === 1 ? 'month' : 'months'}`;

/** The label of the admin's action: closing every earlier month without its checks. */
export const CLOSE_EARLIER_LABEL = 'Close all earlier months as they are';

/**
 * The admin's "close all earlier months as they are", shared by the Close-out page and
 * Settings → Budget periods: it asks first, saying how many months close, that their checks
 * are skipped, that they become read-only and how they are reopened, then closes the ended,
 * open months before `period` (the server decides which, and answers with them). `count` is
 * the server's `earlier_closable` for that period.
 */
export function useCloseEarlierMonths(confirmAsync: ReturnType<typeof useConfirmation>['confirmAsync']) {
  const mutation = useCloseEarlierBudgetPeriodsMutation();

  const closeEarlier = async (period: { uuid: string; name: string }, count: number): Promise<void> => {
    const those = count === 1 ? 'it' : 'them';
    const confirmed = await confirmAsync({
      title: `Close ${monthsWord(count)} before ${period.name}?`,
      message:
        `This closes the ${count === 1 ? 'month' : `${count} months`} before ${period.name} that ${count === 1 ? 'has' : 'have'} ended and ${count === 1 ? 'is' : 'are'} still open, ` +
        `exactly as ${count === 1 ? 'it is' : 'they are'}. Their close-out checks are skipped.`,
      variant: 'warning',
      confirmText: `Close ${monthsWord(count)}`,
      cancelText: 'Not now',
      icon: <Lock size={24} />,
      details: [
        `${monthsWord(count)} will be closed, oldest first`,
        'Skipped: overspent items, transactions to review, zero-balance accounts and the envelope reconciliation are not checked',
        `Their budgets and their transactions become read-only, and each is marked "Closed without checks"`,
        `${period.name} itself stays open: closing it makes its own checks`,
        `An admin of this ledger can reopen ${those}, newest first`,
      ],
    });
    if (!confirmed) return;
    try {
      const result = await mutation.mutateAsync(period.uuid);
      const closed = result.closed_periods.length;
      toast.success(closed === 0 ? 'No earlier month was left to close' : `${monthsWord(closed)} closed without checks`);
    } catch (error) {
      logger.error({ err: error, periodUuid: period.uuid }, 'Failed to close the earlier budget periods');
      toast.error(apiErrorMessage(error, 'Failed to close the earlier months'));
    }
  };

  return { closeEarlier, closing: mutation.isPending };
}
