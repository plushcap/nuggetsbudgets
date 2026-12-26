import React, { useMemo } from 'react';
import { modelTiming, plannedVests, withAllStockGrants, withNoStockGrants, type RetirementModel, type RetirementSimulation } from '@nuggets/shared';
import Notice, { NoticeLink } from '../Notice';
import { shareText } from './overviewFigures';
import { projectedMoney } from './retirementText';
import { useRetirementSuccessRate, type WorkerAnswer } from './useRetirementProjection';
import { RetryButton, WORKER_FAILED_TEXT } from './WorkerFailure';

const vestsTotal = (model: RetirementModel): number => plannedVests(model, modelTiming(model)).reduce((sum, vest) => sum + vest.cents, 0);

const COUNTED = { none: 'Shares still to vest aren’t counted', until: 'Some shares still to vest are counted', all: 'Shares still to vest are counted' } as const;

/**
 * The plan's chance with the shares still to vest beside its chance without them, whichever of the
 * two the plan itself is: shares that haven't vested aren't the household's yet, so neither answer
 * stands alone. Nothing for a household with none still to vest.
 */
const StockGrantsAnswer: React.FC<{ model: RetirementModel; run: WorkerAnswer<RetirementSimulation>; settingsHref?: string }> = ({ model, run, settingsHref }) => {
  const { count } = model.settings.stock_grants;
  const vests = (model.stock_grants?.vests.length ?? 0) > 0;
  const other = useMemo(() => (!vests ? undefined : count === 'none' ? withAllStockGrants(model) : withNoStockGrants(model)), [model, vests, count]);
  const total = useMemo(() => (other ? vestsTotal(count === 'none' ? other : model) : 0), [model, other, count]);
  const otherRun = useRetirementSuccessRate(total > 0 ? other : undefined);
  if (!other) return null;
  const text = (rate: number | undefined, status: WorkerAnswer<unknown>['status']) => (rate !== undefined ? shareText(rate) : status === 'failed' ? null : '…');
  const mine = text(run.value?.success_rate, run.status);
  const theirs = text(otherRun.value ?? undefined, otherRun.status);
  const failed = mine === null ? run : theirs === null ? otherRun : null;
  return (
    <Notice variant="bar" tone="neutral" title={COUNTED[count]} {...(settingsHref ? { actions: <NoticeLink to={settingsHref}>Job &amp; stock →</NoticeLink> } : {})}>
      {failed ? (
        <>
          {WORKER_FAILED_TEXT} <RetryButton onRetry={failed.retry} what="the answer with shares still to vest" />
        </>
      ) : total === 0 ? (
        'The plan can’t count any of them: nobody with shares to vest is working in it, or the stock has no price.'
      ) : count === 'none' ? (
        `The plan holds in ${mine} of markets without them, and in ${theirs} with all of them (about ${projectedMoney(total)} before tax).`
      ) : (
        `The plan holds in ${mine} of markets with them (about ${projectedMoney(total)} before tax), and in ${theirs} without them. They are only yours once they vest.`
      )}
    </Notice>
  );
};

export default StockGrantsAnswer;
