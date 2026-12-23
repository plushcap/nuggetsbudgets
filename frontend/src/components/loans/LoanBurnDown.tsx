import React, { useMemo } from 'react';
import { Flex, Text } from '@radix-ui/themes';
import type { Loan, LoanDetail, LoanProjection } from '@nuggets/shared';
import ChartFigure from '../ChartFigure';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import TrendChart, { LineKey, type TrendSeries } from '../reports/TrendChart';
import { useChartTheme } from '../../hooks/useChartTheme';
import { historyPoints, projectionPoints, shortMonth } from '../../utils/loans';

interface LoanBurnDownProps {
  today: string;
  loan: Loan;
  history: LoanDetail['history'];
  /** As it is paid now; null without a bill. */
  now: LoanProjection | null;
  /** As the calculator would pay it; null while it changes nothing. */
  tried: LoanProjection | null;
}

const ACTUAL = 'Owed';
const NOW = 'As paid now';
const TRIED = 'What you’re trying';

const endWords = (projection: LoanProjection) => (projection.payoffDate ? `paid off in ${shortMonth(projection.payoffDate)}` : 'never paid off');

/** What is owed month by month: so far, then as the loan is paid now, then as the calculator would pay it. */
const LoanBurnDown: React.FC<LoanBurnDownProps> = ({ today, loan, history, now, tried }) => {
  const chart = useChartTheme();
  const owed = loan.owed ?? 0;
  // Up to thirty years of months each: only the tried line is worked out again as someone types.
  const known = useMemo(() => {
    const lines: TrendSeries[] = [{ id: ACTUAL, data: historyPoints(history) }];
    if (now && now.months.length > 0) lines.push({ id: NOW, data: projectionPoints(today, owed, now.months), dashed: true });
    return lines;
  }, [history, now, today, owed]);
  const series = [...known];
  if (tried && tried.months.length > 0) series.push({ id: TRIED, data: projectionPoints(today, owed, tried.months), dashed: true });
  // One row a year (each January, and each line's ends) keeps the table readable over thirty years.
  const rows = series.flatMap(({ id, data }) =>
    data.filter((point, at) => at === 0 || at === data.length - 1 || point.x.startsWith('Jan')).map((point) => [point.x, id, <Money key="owed" amount={point.y} />]),
  );
  const summary = [
    `${ledgerMoney(owed)} owed today.`,
    now && `As paid now, ${endWords(now)}.`,
    tried && `With what you’re trying, ${endWords(tried)}.`,
  ].filter(Boolean);
  return (
    <ChartFigure
      card
      title="Balance until it’s paid off"
      note={
        <Flex as="span" align="center" gapX="4" gapY="1" wrap="wrap" justify="end">
          {series.map((line, at) => (
            <Flex as="span" key={line.id} align="center" gap="2">
              <LineKey color={chart.series[at] ?? chart.accent} dashed={line.dashed ?? false} />
              <Text as="span">{line.id}</Text>
            </Flex>
          ))}
        </Flex>
      }
      summary={summary.join(' ')}
      columns={['Month', 'Line', 'Owed']}
      rows={rows}
    >
      <TrendChart series={series} height={320} wholeUnits />
    </ChartFigure>
  );
};

export default LoanBurnDown;
