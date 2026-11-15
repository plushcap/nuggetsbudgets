import React, { useId } from 'react';
import { Box, Button, Flex, Text } from '@radix-ui/themes';
import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import toast from 'react-hot-toast';
import type { CloseOutStatusResponse } from '@nuggets/shared';
import SectionCard from '../SectionCard';
import ConfirmationDialog from '../ConfirmationDialog';
import { useConfirmation } from '../../hooks/useConfirmation';
import { useCloseBudgetPeriodMutation } from '../../hooks/queries';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { periodKey } from '../../utils/budgetPeriods';
import { CLOSE_EARLIER_LABEL, useCloseEarlierMonths } from './closeEarlier';

interface ClosePeriodCardProps {
  /** The period's name ("November 2026") and its month alone ("November"), for the button. */
  periodName: string;
  month: string;
  periodUuid: string;
  /** The server's close-out status; undefined while it loads or when it didn't. */
  status: CloseOutStatusResponse | undefined;
  /** The status didn't load: the period can't be closed from here until it does. */
  failed?: boolean;
}

/**
 * The last close-out step: "Close November", enabled only when the server says the period can
 * be closed (every earlier period closed, every check done, its last day passed), and
 * otherwise disabled with the server's own reasons under it. The server checks again when it
 * is pressed. Periods are closed in order: while an earlier one is open the first reason is
 * "Close October 2026 first", with a link to that period's close-out, and an admin is offered
 * "Close all earlier months as they are". Not shown for a closed period (ClosedPeriodNotice
 * says so, at the top of the page).
 */
const ClosePeriodCard: React.FC<ClosePeriodCardProps> = ({ periodName, month, periodUuid, status, failed = false }) => {
  const closeMutation = useCloseBudgetPeriodMutation();
  const { confirmAsync, dialogProps } = useConfirmation();
  const { closeEarlier, closing: closingEarlier } = useCloseEarlierMonths(confirmAsync);
  const reasonsId = useId();

  if (status?.closed) return null;
  const canClose = status?.can_close === true;
  const blockers = status?.blockers ?? [];
  const closeFirst = status?.close_first ?? null;
  const canCloseEarlier = status?.can_close_earlier === true;

  const close = async () => {
    const confirmed = await confirmAsync({
      title: `Close ${periodName}?`,
      message: `Closing ${periodName} makes its budget and its transactions read-only, so its figures stay as they are.`,
      variant: 'warning',
      confirmText: `Close ${month}`,
      cancelText: 'Not yet',
      icon: <Lock size={24} />,
      details: [
        'Its budget and its transactions can no longer be edited',
        'A bank sync files a late transaction of this month under no period, for you to review',
        'Only an admin of this ledger can reopen it',
      ],
    });
    if (!confirmed) return;
    try {
      await closeMutation.mutateAsync(periodUuid);
      toast.success(`${periodName} closed`);
    } catch (error) {
      logger.error({ err: error, periodUuid }, 'Failed to close budget period');
      toast.error(apiErrorMessage(error, 'Failed to close the budget period'));
    }
  };

  return (
    <SectionCard label="Close period" padded>
      <Flex direction="column" gap="3" align="start">
        <Box id={reasonsId}>
          {canClose ? (
            <Text as="p" size="2">
              Every step is done. Closing {periodName} makes its budget and its transactions read-only; an admin can reopen it.
            </Text>
          ) : failed ? (
            <Text as="p" size="2" color="gray">
              The close-out checks didn’t load, so {periodName} can’t be closed from here yet.
            </Text>
          ) : !status ? (
            <Text as="p" size="2" color="gray">
              Checking whether {periodName} can be closed…
            </Text>
          ) : (
            <>
              <Text as="p" size="2" weight="medium">
                {periodName} can’t be closed yet:
              </Text>
              <ul className="list-disc pl-5">
                {blockers.map((reason) => (
                  <li key={reason}>
                    <Text size="2" color="gray">{reason}</Text>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Box>
        <Flex gap="3" align="center" wrap="wrap">
          <Button onClick={() => void close()} disabled={!canClose} loading={closeMutation.isPending} aria-describedby={reasonsId}>
            <Lock size={16} aria-hidden="true" />
            Close {month}
          </Button>
          {closeFirst && (
            <Button variant="soft" color="gray" asChild>
              <Link to={`/close-out?period=${periodKey(closeFirst)}`}>Open {closeFirst.name}’s close-out</Link>
            </Button>
          )}
          {canCloseEarlier && status && (
            <Button
              variant="soft"
              color="gray"
              onClick={() => void closeEarlier({ uuid: periodUuid, name: periodName }, status.earlier_closable)}
              loading={closingEarlier}
            >
              {CLOSE_EARLIER_LABEL}
            </Button>
          )}
        </Flex>
      </Flex>
      <ConfirmationDialog {...dialogProps} />
    </SectionCard>
  );
};

export default ClosePeriodCard;
