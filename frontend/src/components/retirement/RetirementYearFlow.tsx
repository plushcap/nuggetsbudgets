import React, { useState } from 'react';
import { Flex, Select, Text } from '@radix-ui/themes';
import { MODEL_TAX_TREATMENTS, type ProjectionYear } from '@nuggets/shared';
import ChartFigure from '../ChartFigure';
import SectionCard from '../SectionCard';
import EmptyState from '../EmptyState';
import FlowDiagram, { type FlowLink, type FlowNode } from '../reports/FlowDiagram';
import { Money } from '../LedgerMoneyFormat';
import { useChartTheme } from '../../hooks/useChartTheme';
import { centsToAmount } from '../../utils/currency';
import { TREATMENT_SHORT, projectedMoney } from './retirementText';

/** A block of a year's flow: where money comes from, the household, or where it goes. */
export interface YearFlowNode {
  id: string;
  name: string;
  side: 'source' | 'household' | 'use';
}

export interface YearFlowLink {
  source: string;
  target: string;
  cents: number;
}

const HOUSEHOLD = 'household';

/**
 * A year's money in and out, for the flow diagram: the income by source and the withdrawals by
 * tax treatment (and any shortfall, what no account could pay) into the household, and out of it
 * the spending (essential, of it the healthcare premiums, and optional), the taxes and what is
 * saved (contributions and the surplus). Only flows of money: a source or use of nothing has no
 * band, and a year of none has no blocks at all.
 *
 * What comes in is always what goes out. `contributions_cents` counts the employers' money as
 * well as the members', and an employer's money is no income of the household's, so the year
 * doesn't say it apart; it is what the uses come to beyond the sources (the engine's year: income
 * + withdrawals + shortfall = spending + taxes + the members' contributions + any debt paid + the
 * surplus), drawn as its own source, "Employer contributions". The rest of the difference, when
 * the sources come to more (a debt an account owed paid off, or a proportional withdrawal's few
 * cents of rounding saved), is a use of its own, "Debts paid".
 */
export function yearFlows(y: ProjectionYear): { nodes: YearFlowNode[]; links: YearFlowLink[] } {
  const sources: { id: string; name: string; cents: number }[] = [
    { id: 'salary', name: 'Salary', cents: y.income.salary_cents },
    { id: 'social_security', name: 'Social Security', cents: y.income.social_security_cents },
    { id: 'pension_annuity', name: 'Pensions & annuities', cents: y.income.pension_annuity_cents },
    { id: 'other', name: 'Other income', cents: y.income.other_cents },
    ...MODEL_TAX_TREATMENTS.map((t) => ({ id: `from_${t}`, name: `From ${TREATMENT_SHORT[t]}`, cents: y.withdrawals[t] })),
    { id: 'short', name: 'Short (not paid)', cents: y.shortfall_cents },
  ];
  const uses: { id: string; name: string; cents: number }[] = [
    { id: 'essential', name: 'Essential spending', cents: y.spending.essential_cents - y.spending.healthcare_cents },
    { id: 'healthcare', name: 'Healthcare premiums', cents: y.spending.healthcare_cents },
    { id: 'optional', name: 'Optional spending', cents: y.spending.optional_cents },
    { id: 'taxes', name: 'Taxes', cents: y.taxes_cents },
    { id: 'saved', name: 'Saved', cents: y.contributions_cents + y.surplus_cents },
  ];
  const gap = uses.reduce((sum, u) => sum + u.cents, 0) - sources.reduce((sum, s) => sum + s.cents, 0);
  if (gap > 0) sources.push({ id: 'employer', name: 'Employer contributions', cents: gap });
  else if (gap < 0) uses.push({ id: 'debts', name: 'Debts paid', cents: -gap });
  const into = sources.filter((s) => s.cents > 0);
  const out = uses.filter((u) => u.cents > 0);
  if (into.length === 0 && out.length === 0) return { nodes: [], links: [] };
  return {
    nodes: [
      ...into.map((s) => ({ id: s.id, name: s.name, side: 'source' as const })),
      { id: HOUSEHOLD, name: 'Household', side: 'household' as const },
      ...out.map((u) => ({ id: u.id, name: u.name, side: 'use' as const })),
    ],
    links: [...into.map((s) => ({ source: s.id, target: HOUSEHOLD, cents: s.cents })), ...out.map((u) => ({ source: HOUSEHOLD, target: u.id, cents: u.cents }))],
  };
}

/** The year the diagram opens on: the first full year of retirement (no salary, money drawn), else the first full year. */
export function defaultFlowYear(years: readonly ProjectionYear[]): number | null {
  const retired = years.find((y) => y.months === 12 && y.income.salary_cents === 0 && y.withdrawals_total_cents > 0);
  return (retired ?? years.find((y) => y.months === 12) ?? years[0])?.year ?? null;
}

/** The diagram's height for this many blocks a side. */
const flowHeight = (blocks: number): number => Math.min(520, Math.max(220, blocks * 40));

/**
 * Where a year's money comes from and goes, as a flow diagram, for a year chosen: inside a
 * ChartFigure, so it has a name, a summary and its flows as a table ("Show data").
 */
const RetirementYearFlow: React.FC<{ years: readonly ProjectionYear[]; note: string }> = ({ years, note }) => {
  const chart = useChartTheme();
  const [chosen, setChosen] = useState<number | null>(null);
  const year = chosen !== null && years.some((y) => y.year === chosen) ? chosen : defaultFlowYear(years);
  const row = years.find((y) => y.year === year);
  if (!row || year === null) return null;
  const { nodes, links } = yearFlows(row);
  const colorOf = (node: YearFlowNode, at: number): string =>
    node.side === 'household' ? chart.textStrong : node.id === 'short' ? chart.negative : (chart.series[(at % (chart.series.length - 1)) + 1] ?? chart.accent);
  const flowNodes: FlowNode[] = nodes.map((node, at) => ({ id: node.id, name: node.name, nodeColor: colorOf(node, at) }));
  const flowLinks: FlowLink[] = links.map((link) => ({ source: link.source, target: link.target, value: centsToAmount(link.cents) }));
  const nameOf = (id: string) => nodes.find((n) => n.id === id)?.name ?? id;
  const into = links.filter((l) => l.target === HOUSEHOLD).reduce((sum, l) => sum + l.cents, 0);
  const title = `Where the money goes in ${year}`;
  const picker = (
    <Flex align="center" gap="2">
      <Text as="label" htmlFor="retirement-flow-year" color="gray" size="2">
        Year
      </Text>
      <Select.Root value={String(year)} onValueChange={(value) => setChosen(Number(value))} size="1">
        <Select.Trigger id="retirement-flow-year" aria-label="Year of the flow diagram" />
        <Select.Content>
          {years.map((y) => (
            <Select.Item key={y.year} value={String(y.year)}>
              {y.year}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </Flex>
  );
  if (links.length === 0) {
    return (
      <SectionCard label={title} aside={picker} flush padded>
        <EmptyState bare compact level="none" title={`No money moves in ${year}`} description="Choose another year to see its income, withdrawals, spending, taxes and savings." />
      </SectionCard>
    );
  }
  const biggestUse = links.filter((l) => l.source === HOUSEHOLD).reduce<YearFlowLink | null>((best, l) => (!best || l.cents > best.cents ? l : best), null);
  return (
    <ChartFigure
      card
      title={title}
      summary={`In ${year}, ${projectedMoney(into)} comes in from income${links.some((l) => l.source === 'employer') ? ', employers' : ''} and savings${biggestUse ? `; the most goes to ${nameOf(biggestUse.target).toLowerCase()}, ${projectedMoney(biggestUse.cents)}` : ''}. ${note}.`}
      note={picker}
      columns={['From', 'To', 'Amount']}
      rows={links.map((l) => [nameOf(l.source), nameOf(l.target), <Money key="amount" amount={centsToAmount(l.cents)} wholeUnits />])}
    >
      <FlowDiagram nodes={flowNodes} links={flowLinks} height={flowHeight(Math.max(nodes.filter((n) => n.side === 'source').length, nodes.filter((n) => n.side === 'use').length))} />
    </ChartFigure>
  );
};

export default RetirementYearFlow;
