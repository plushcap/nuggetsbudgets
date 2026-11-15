import React from 'react';
import { Link } from 'react-router-dom';
import { Button, Text } from '@radix-ui/themes';
import { Unlock } from 'lucide-react';
import toast from 'react-hot-toast';
import Notice from '../Notice';
import ConfirmationDialog from '../ConfirmationDialog';
import { useConfirmation } from '../../hooks/useConfirmation';
import { useCloseOutStatusQuery, useReopenBudgetPeriodMutation } from '../../hooks/queries';
import { apiErrorMessage } from '../../utils/errors';
import { formatInstantDate } from '../../utils/dateUtils';
import { logger } from '../../utils/logger';
import { periodKey } from '../../utils/budgetPeriods';

/** What the notice reads of the period: `BudgetPeriod`'s. */
interface ClosedPeriod {
  uuid: string;
  name: string;
  closed_at?: string | null | undefined;
  closed_unchecked?: boolean | undefined;
}

/** What a period closed as it was, without its close-out checks, is called. */
export const CLOSED_UNCHECKED_LABEL = 'Closed without checks';

/** "Closed on November 3, 2026 by Sam Lee.", with what is known of it; "Closed without checks on…" for one closed as it was. */
export function closedLine(closedAt: string | null | undefined, closedBy: string | null | undefined, unchecked = false): string {
  const when = closedAt ? ` on ${formatInstantDate(closedAt)}` : '';
  const who = closedBy ? ` by ${closedBy}` : '';
  return `${unchecked ? CLOSED_UNCHECKED_LABEL : 'Closed'}${when}${who}.`;
}

/**
 * Shown on a page of a closed budget period: when it was closed and by whom, that its budget
 * and transactions are read-only, and "Reopen" for the people who may (the ledger's admins, as
 * the server says in the period's close-out status). Reopening asks first, with what it
 * allows. Periods are reopened newest first: while a later one is closed, an admin's Reopen
 * is disabled, with the server's reason ("Reopen November 2026 first") and a link to that
 * period's close-out. Renders nothing for an open period.
 */
const ClosedPeriodNotice: React.FC<{ period: ClosedPeriod | null | undefined }> = ({ period }) => {
  const closed = !!period?.closed_at;
  const statusQuery = useCloseOutStatusQuery(closed ? period?.uuid : undefined);
  const reopenMutation = useReopenBudgetPeriodMutation();
  const { confirmAsync, dialogProps } = useConfirmation();

  if (!period || !closed) return null;
  const status = statusQuery.data;
  const canReopen = status?.can_reopen === true;
  // An admin who must reopen a later period first: Reopen shows, disabled, with why.
  const reopenFirst = status?.may_reopen === true ? status.reopen_first : null;

  const reopen = async () => {
    const confirmed = await confirmAsync({
      title: `Reopen ${period.name}?`,
      message:
        `${period.name} was closed so that its figures stay as they are. Reopening it lets anyone in this ledger change its budget and its transactions again, so those figures can change.`,
      variant: 'warning',
      confirmText: 'Reopen period',
      cancelText: 'Keep it closed',
      icon: <Unlock size={24} />,
      details: [
        'Its budget, its transfers and its transactions can be edited again',
        'A bank sync can file transactions under it again',
        'Close it again from Close-out when you are done: every step is checked again',
      ],
    });
    if (!confirmed) return;
    try {
      await reopenMutation.mutateAsync(period.uuid);
      toast.success(`${period.name} reopened`);
    } catch (error) {
      logger.error({ err: error, periodUuid: period.uuid }, 'Failed to reopen budget period');
      toast.error(apiErrorMessage(error, 'Failed to reopen the budget period'));
    }
  };

  return (
    <>
      <Notice
        tone="info"
        title={`${period.name} is closed`}
        {...(canReopen || reopenFirst
          ? {
              actions: (
                <>
                  <Button variant="soft" color="gray" onClick={() => void reopen()} disabled={!canReopen} loading={reopenMutation.isPending}>
                    Reopen
                  </Button>
                  {reopenFirst && (
                    <Button variant="soft" color="gray" asChild>
                      <Link to={`/close-out?period=${periodKey(reopenFirst)}`}>Open {reopenFirst.name}’s close-out</Link>
                    </Button>
                  )}
                </>
              ),
            }
          : {})}
      >
        {closedLine(status?.period.closed_at ?? period.closed_at, status?.period.closed_by_name, status?.period.closed_unchecked ?? period.closed_unchecked ?? false)}{' '}
        Its budget and its transactions are read-only.
        {status && !status.may_reopen ? ' An admin of this ledger can reopen it.' : ''}
        {reopenFirst && status?.reopen_blocker && (
          <Text as="span" className="block">
            {status.reopen_blocker}
          </Text>
        )}
      </Notice>
      <ConfirmationDialog {...dialogProps} />
    </>
  );
};

export default ClosedPeriodNotice;
