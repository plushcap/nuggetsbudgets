import React, { useRef, useState } from 'react';
import { amountCents, centsAmount } from '@nuggets/shared';
import AllocationBar from './AllocationBar';
import { Money, ledgerMoney } from './LedgerMoneyFormat';
import PlanCheck, { planCheck } from './PlanCheck';
import StatBand, { Stat } from './StatBand';
import { calendarDaysBetween, formatCalendarDate } from '../utils/dateUtils';
import type { DashboardPaths } from './dashboard/DashboardCards';
import { NET_WORTH_TREND_DAYS, type DashboardBudget } from './dashboard/dashboardFigures';
import NetWorthTrend, { dayUnderPointer } from './dashboard/NetWorthTrend';
import type { DashboardData, Loaded, NetWorthFigure } from './dashboard/useDashboardData';

/** A figure once it has loaded; a dash while it loads, "Unavailable" when it didn't: never a 0. */
function figure<T>(loaded: Loaded<T>, show: (value: T) => React.ReactNode): React.ReactNode {
  if (loaded.state === 'ready') return show(loaded.value);
  return loaded.state === 'error' ? 'Unavailable' : '—';
}

/**
 * A linked figure's label, in its own colour. StatBand puts the label's tone on the link, where
 * the band's `.stat-link { color: inherit }` (display.css, outside the layers) overrides it, so
 * a label that leads somewhere came out in the figure's white: muted and gold alike.
 */
const tileLabel = (text: string, tone: 'gray' | 'gold' = 'gray'): React.ReactNode => (
  <span className={tone === 'gold' ? 'text-[var(--gold-label)]' : 'text-[var(--gray-11)]'}>{text}</span>
);

const longDay = (day: string): string => formatCalendarDate(day, 'en-US', { month: 'long', day: 'numeric' });
const shortDay = (day: string): string => formatCalendarDate(day, 'en-US', { month: 'short', day: 'numeric' });

interface DashboardSummaryProps {
  data: DashboardData;
  /** The period's month ("November"); '' when the ledger has no period. */
  monthName: string;
  /** The period's last day as the bills' note says it ("Nov 30"); '' without a period. */
  monthEnd: string;
  /** Whether the period shown is the household's month today. */
  isCurrentMonth: boolean;
  paths: DashboardPaths;
}

/** Where the month's income has gone: spending, envelopes, goals, and what is left. */
const IncomeBar: React.FC<{ budget: DashboardBudget; monthName: string; isCurrentMonth: boolean; leftLabel: string }> = ({
  budget,
  monthName,
  isCurrentMonth,
  leftLabel,
}) => {
  const { actual } = budget;
  const overCents = -amountCents(actual.remaining);
  return (
    <AllocationBar
      label="Where income has gone"
      heading={
        overCents > 0 ? (
          // The parts come to more than the income: the bar can only divide their sum, so it says so.
          <>
            {monthName}’s spending, envelopes and goals come to <strong>{ledgerMoney(centsAmount(amountCents(actual.actualIncome) + overCents))}</strong>,{' '}
            <strong>{ledgerMoney(centsAmount(overCents))}</strong> more than its <strong>{ledgerMoney(actual.actualIncome)}</strong> of income
          </>
        ) : (
          <>
            Where {monthName}’s <strong>{ledgerMoney(actual.actualIncome)}</strong> of income {isCurrentMonth ? 'has gone so far' : 'went'}
          </>
        )
      }
      aside={planCheck(budget.plannedIncomeCents, budget.assignedCents).advice}
      segments={[
        // Monthly spending is pre-signed (negative): the bar shows what was spent.
        { label: 'Spending', amount: centsAmount(-amountCents(actual.monthlyActual)) },
        { label: 'Envelopes', amount: actual.envelopeBudgetAmount },
        { label: 'Goals', amount: actual.savingsBudgetAmount },
        { label: leftLabel, amount: actual.remaining },
      ]}
    />
  );
};

/** No move is no gain: green only above zero. */
const changeTone = (change: number) => (change < 0 ? ('red' as const) : change > 0 ? ('green' as const) : ('gray' as const));

/**
 * Net worth, as a chart of the last 90 days with how far it moved under it; the day under the
 * pointer is read out in its place. Without a day before today to draw from (a new ledger, a
 * history that didn't load) it is today's figure, as it was before the chart.
 */
const NetWorthStat: React.FC<{ netWorth: Loaded<NetWorthFigure>; label: React.ReactNode }> = ({ netWorth, label }) => {
  // Radix types the Box's ref as a div's; it draws a span.
  const chart = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const worth = netWorth.state === 'ready' ? netWorth.value : null;
  const points = worth?.trend ?? [];

  if (!worth || points.length < 2 || worth.change === null || !worth.since) {
    return (
      <Stat
        lead
        label={label}
        to="/reports/networth"
        value={figure(netWorth, (value) => (
          <Money amount={value.amount} />
        ))}
        {...(worth ? { note: 'Assets less liabilities, today' } : {})}
      />
    );
  }

  const first = points[0];
  const today = points[points.length - 1];
  const hovered = active === null ? undefined : points[active];
  // The history may start later than 90 days ago: then the change is since its first day.
  const period = calendarDaysBetween(worth.since, today?.day ?? '') === NET_WORTH_TREND_DAYS ? `in the last ${NET_WORTH_TREND_DAYS} days` : `since ${longDay(worth.since)}`;
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    // A touch is a tap on the link: no reading out.
    if (event.pointerType === 'touch' || !chart.current) return;
    setActive(dayUnderPointer(event.clientX, event.clientY, chart.current.getBoundingClientRect(), points.length));
  };

  return (
    <Stat
      lead
      label={label}
      to="/reports/networth"
      value={
        <NetWorthTrend
          ref={chart}
          points={points}
          active={active}
          label={`Net worth, from ${ledgerMoney(first?.netWorth)} on ${longDay(worth.since)} to ${ledgerMoney(worth.amount)} today`}
        />
      }
      onPointerMove={onPointerMove}
      onPointerLeave={() => setActive(null)}
      {...(hovered
        ? {
            note: (
              <>
                <Money amount={hovered.netWorth} /> {hovered === today ? 'today' : `on ${shortDay(hovered.day)}`}
              </>
            ),
            noteTone: 'ink' as const,
          }
        : {
            note: (
              <>
                <Money amount={worth.change} plusSign /> {period}
              </>
            ),
            noteTone: changeTone(worth.change),
          })}
    />
  );
};

/**
 * Home's navy band: net worth, then the two honest questions about the month (does the plan
 * give every planned dollar a job, and what is left), the bills still to pay and what waits
 * for review, with the bar of where the month's income has gone under them. Every figure
 * leads to the screen that fixes it.
 *
 * "Plan check" is the Budget page's plan balance and "left this month" is
 * calculateActualRemaining: two different figures, never called by each other's name.
 */
const DashboardSummary: React.FC<DashboardSummaryProps> = ({ data, monthName, monthEnd, isCurrentMonth, paths }) => {
  const budget = data.budget.state === 'ready' ? data.budget.value : null;
  const leftLabel = isCurrentMonth || !monthName ? 'Left this month' : `Left in ${monthName}`;
  const bills = data.bills.state === 'ready' ? data.bills.value : null;
  const billCount = bills?.unpaid.length ?? 0;

  return (
    <StatBand
      leadAlone="wide"
      label={monthName ? `${monthName} at a glance` : 'At a glance'}
      {...(budget ? { footer: <IncomeBar budget={budget} monthName={monthName} isCurrentMonth={isCurrentMonth} leftLabel={leftLabel} /> } : {})}
    >
      <NetWorthStat netWorth={data.netWorth} label={tileLabel(isCurrentMonth ? 'Net worth' : 'Net worth today')} />

      {budget ? (
        <PlanCheck
          plannedIncomeCents={budget.plannedIncomeCents}
          assignedCents={budget.assignedCents}
          label={tileLabel('Plan check', 'gold')}
          to={paths.budgets}
        />
      ) : (
        <Stat
          label={tileLabel('Plan check', 'gold')}
          labelTone="gold"
          to={paths.budgets}
          value={figure(data.budget, () => '—')}
          {...(data.budget.state === 'ready' ? { note: 'No budget for this month yet' } : {})}
        />
      )}

      <Stat
        label={tileLabel(leftLabel)}
        to={paths.closeOut}
        value={figure(data.budget, (figures) => (figures ? <Money amount={figures.actual.remaining} /> : '—'))}
        // Red only below zero, by its cents.
        tone={budget && amountCents(budget.actual.remaining) < 0 ? 'red' : 'ink'}
        {...(budget ? { note: 'After spending, envelopes and goals' } : {})}
      />

      <Stat
        label={tileLabel('Bills due')}
        to={paths.bills}
        // A month gone by without due dates has no figure: bills weren't tracked then.
        value={figure(data.bills, (month) => (month.untracked ? '—' : <Money amount={month.remaining} />))}
        {...(bills
          ? {
              // "Nov 30" stays whole: a narrow cell broke the line between the month and the day.
              note: bills.untracked
                ? `No due dates${monthName ? ` for ${monthName}` : ''}`
                : billCount === 0
                  ? 'Nothing left to pay'
                  : `${billCount} ${billCount === 1 ? 'bill' : 'bills'}${monthEnd ? `, through ${monthEnd.replace(' ', '\u00a0')}` : ''}`,
            }
          : {})}
      />

      <Stat label={tileLabel('To review')} to={paths.allTasks} value={figure(data.toReview, (count) => count)} note={isCurrentMonth ? 'Transactions, all members' : 'Open today, all members'} />
    </StatBand>
  );
};

export default DashboardSummary;
