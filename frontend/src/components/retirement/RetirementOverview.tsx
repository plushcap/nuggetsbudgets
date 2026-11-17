import React, { useMemo, useState } from 'react';
import { Button, Flex, Select, Table, Text } from '@radix-ui/themes';
import {
  DISCLOSURE_TEXT,
  MODEL_TAX_TREATMENTS,
  fullRetirementAgeMonths,
  type ProjectionYear,
  type RetirementModel,
  type RetirementProjection,
  type SustainableSpending,
} from '@nuggets/shared';
import StatBand, { Stat } from '../StatBand';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import TrendChart from '../reports/TrendChart';
import ChartFigure from '../ChartFigure';
import ExportCsvButton from '../reports/ExportCsvButton';
import { useRetirementModelQuery } from '../../hooks/queries/retirement';
import { centsToAmount } from '../../utils/currency';
import { csvAmount, csvOf, fileNamePart, type CsvColumn } from '../../utils/reportCsv';
import { BurnDownChart, IncomeSpendingChart, balanceSeries, type YearMarker } from './RetirementCharts';
import { useRetirementProjection, useRetirementSolved, type RetirementSolved } from './useRetirementProjection';
import RetirementSimulationSection from './RetirementSimulation';
import { addMonthsToDay, ageText, monthYear, percentText, returnSetLabel } from './retirementText';
import type { RetirementTabProps } from './types';

const NONE = 'none';

/** What the spending supported scales: optional spending (essentials as planned), or all of it. */
const SCOPE_TEXT: Record<SustainableSpending['scope'], string> = { optional: 'essentials as planned', all: 'all spending scaled' };

/** The year a person reaches an age in months. */
const yearAt = (birthDate: string, months: number): number => Number(addMonthsToDay(birthDate, months).slice(0, 4));

/** Names as a list: "Morgan", "Morgan and Sasha", "Morgan, Sasha and Riley". */
const namesText = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/**
 * The chart's markers: each in-plan person's retirement and Social Security claim, and a death a
 * scenario sets (its death age), one marker a year (labels drawn on one line would overlap):
 * "Morgan and Sasha retire", "Morgan retires · Sasha claims SS", "Morgan dies (what-if)".
 */
export function yearMarkers(model: RetirementModel): YearMarker[] {
  const byYear = new Map<number, { retire: string[]; claim: string[]; die: string[] }>();
  const at = (year: number) => {
    let entry = byYear.get(year);
    if (!entry) {
      entry = { retire: [], claim: [], die: [] };
      byYear.set(year, entry);
    }
    return entry;
  };
  for (const person of model.people.filter((p) => p.in_plan)) {
    // A death age set (a scenario's what-if) is marked; nothing of theirs after it is.
    const deathYear = Number(person.birth_date.slice(0, 4)) + (person.death_age_years ?? person.planning_age_years);
    if (person.retirement_age_months !== null) {
      const year = yearAt(person.birth_date, person.retirement_age_months);
      if (year <= deathYear) at(year).retire.push(person.name);
    }
    if (person.ss_benefit_at_fra_cents !== null) {
      const year = yearAt(person.birth_date, person.ss_claim_age_months ?? fullRetirementAgeMonths(person.birth_date));
      if (year <= deathYear) at(year).claim.push(person.name);
    }
    if (person.death_age_years !== null) at(deathYear).die.push(person.name);
  }
  return [...byYear.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, { retire, claim, die }]) => ({
      year,
      label: [
        retire.length ? `${namesText(retire)} ${retire.length > 1 ? 'retire' : 'retires'}` : '',
        claim.length ? `${namesText(claim)} ${claim.length > 1 ? 'claim' : 'claims'} SS` : '',
        die.length ? `${namesText(die)} ${die.length > 1 ? 'die' : 'dies'} (what-if)` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    }));
}

/** The first in-plan person's age in a year: what a depletion year is said as. */
const ageInYear = (model: RetirementModel, years: readonly ProjectionYear[], year: number): { name: string; age: number } | null => {
  const first = model.people.find((p) => p.in_plan);
  const age = years.find((y) => y.year === year)?.ages.find((a) => a.person_uuid === first?.uuid)?.age_years;
  return first && age !== undefined ? { name: first.name, age } : null;
};

interface AnswerCardsProps {
  model: RetirementModel;
  projection: RetirementProjection;
  solved: RetirementSolved | null;
  /** Card surface, for a plan compared beside the one shown. */
  surface?: 'navy' | 'card';
  label: string;
}

/** The plan's answers: the earliest retirement of each working person, whether it lasts, what it supports, what is left. */
export const AnswerCards: React.FC<AnswerCardsProps> = ({ model, projection, solved, surface = 'navy', label }) => {
  const { summary, years } = projection;
  const depleted = summary.depletion_year === null ? null : ageInYear(model, years, summary.depletion_year);
  const planningAge = model.people.find((p) => p.in_plan)?.planning_age_years;
  return (
    <StatBand surface={surface} label={label}>
      {solved === null ? (
        <Stat label="Earliest retirement" value="Working it out…" />
      ) : (
        solved.earliest.map((answer) => {
          const person = model.people.find((p) => p.uuid === answer.person_uuid);
          return (
            <Stat
              key={answer.person_uuid}
              label={`Earliest retirement: ${person?.name ?? 'someone'}`}
              value={answer.date ? monthYear(answer.date) : 'Not by 75'}
              note={answer.age_months !== null ? `at ${ageText(answer.age_months)}` : 'the plan doesn’t hold even at 75'}
              {...(answer.age_months === null ? { noteTone: 'red' as const } : {})}
            />
          );
        })
      )}
      <Stat
        label={planningAge ? `Lasts to age ${planningAge}` : 'Lasts the plan'}
        value={summary.success ? 'Yes' : 'No'}
        tone={summary.success ? 'green' : 'red'}
        note={
          depleted
            ? `runs out in ${summary.depletion_year} (${depleted.name} ${depleted.age})`
            : summary.success
              ? 'no year is short'
              : 'ends below the target you set'
        }
      />
      <Stat
        label="Spending supported"
        value={
          solved === null ? (
            '…'
          ) : !solved.sustainable.achievable ? (
            'None'
          ) : solved.sustainable.capped ? (
            <>
              More than <Money amount={centsToAmount(solved.sustainable.monthly_spending_cents)} />
            </>
          ) : (
            <Money amount={centsToAmount(solved.sustainable.monthly_spending_cents)} />
          )
        }
        note={
          solved === null
            ? ''
            : !solved.sustainable.achievable
              ? 'not even with no spending'
              : `a month${solved.sustainable.year === null ? '' : ` in ${solved.sustainable.year}`}, today’s dollars, ${SCOPE_TEXT[solved.sustainable.scope]}`
        }
      />
      <Stat label="Ending balance" value={<Money amount={centsToAmount(summary.ending_balance_cents)} />} note={`in ${years[years.length - 1]?.year ?? ''}, today’s dollars`} />
    </StatBand>
  );
};

/** The year-by-year table's columns, and the CSV's. */
const CSV_COLUMNS: CsvColumn<ProjectionYear>[] = [
  { name: 'year', value: (y) => y.year },
  { name: 'months', value: (y) => y.months },
  { name: 'salary', value: (y) => csvAmount(centsToAmount(y.income.salary_cents)) },
  { name: 'social_security', value: (y) => csvAmount(centsToAmount(y.income.social_security_cents)) },
  { name: 'pension_annuity', value: (y) => csvAmount(centsToAmount(y.income.pension_annuity_cents)) },
  { name: 'other_income', value: (y) => csvAmount(centsToAmount(y.income.other_cents)) },
  { name: 'income_total', value: (y) => csvAmount(centsToAmount(y.income.total_cents)) },
  { name: 'spending_essential', value: (y) => csvAmount(centsToAmount(y.spending.essential_cents)) },
  { name: 'spending_optional', value: (y) => csvAmount(centsToAmount(y.spending.optional_cents)) },
  { name: 'spending_total', value: (y) => csvAmount(centsToAmount(y.spending.total_cents)) },
  { name: 'contributions', value: (y) => csvAmount(centsToAmount(y.contributions_cents)) },
  { name: 'taxes', value: (y) => csvAmount(centsToAmount(y.taxes_cents)) },
  { name: 'surplus', value: (y) => csvAmount(centsToAmount(y.surplus_cents)) },
  { name: 'withdrawals_total', value: (y) => csvAmount(centsToAmount(y.withdrawals_total_cents)) },
  ...MODEL_TAX_TREATMENTS.map((t) => ({ name: `withdrawals_${t}`, value: (y: ProjectionYear) => csvAmount(centsToAmount(y.withdrawals[t])) })),
  { name: 'shortfall', value: (y) => csvAmount(centsToAmount(y.shortfall_cents)) },
  ...MODEL_TAX_TREATMENTS.map((t) => ({ name: `balance_${t}`, value: (y: ProjectionYear) => csvAmount(centsToAmount(y.balances[t])) })),
  { name: 'balance_total', value: (y) => csvAmount(centsToAmount(y.total_balance_cents)) },
];

const YearTable: React.FC<{ model: RetirementModel; projection: RetirementProjection; planName: string }> = ({ model, projection, planName }) => {
  const inPlan = model.people.filter((p) => p.in_plan);
  const csvColumns: CsvColumn<ProjectionYear>[] = [
    CSV_COLUMNS[0] as CsvColumn<ProjectionYear>,
    ...inPlan.map((p) => ({ name: `age_${fileNamePart(p.name).replace(/-/g, '_')}`, value: (y: ProjectionYear) => y.ages.find((a) => a.person_uuid === p.uuid)?.age_years })),
    ...CSV_COLUMNS.slice(1),
  ];
  return (
    <TableCard
      title="Year by year"
      note="Today’s dollars"
      minWidth="900px"
      actions={<ExportCsvButton files={[{ label: 'Year by year', fileName: `retirement-${fileNamePart(planName)}.csv`, build: () => csvOf(csvColumns, projection.years) }]} />}
    >
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Year</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Ages</Table.ColumnHeaderCell>
          <MoneyHeaderCell>Income</MoneyHeaderCell>
          <MoneyHeaderCell>Spending</MoneyHeaderCell>
          <MoneyHeaderCell>Taxes</MoneyHeaderCell>
          <MoneyHeaderCell>Saved</MoneyHeaderCell>
          <MoneyHeaderCell>Withdrawn</MoneyHeaderCell>
          <MoneyHeaderCell>Short</MoneyHeaderCell>
          <MoneyHeaderCell>Balance</MoneyHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {projection.years.map((y) => (
          <TableRow key={y.year}>
            <Table.RowHeaderCell>
              {y.year}
              {y.months < 12 && (
                <Text as="div" color="gray" className={SMALL_TEXT}>
                  {y.months} months
                </Text>
              )}
            </Table.RowHeaderCell>
            <Table.Cell>{y.ages.map((a) => a.age_years).join(' / ')}</Table.Cell>
            <MoneyCell>
              <Money amount={centsToAmount(y.income.total_cents)} />
            </MoneyCell>
            <MoneyCell>
              <Money amount={centsToAmount(y.spending.total_cents)} />
            </MoneyCell>
            <MoneyCell>
              <Money amount={centsToAmount(y.taxes_cents)} />
            </MoneyCell>
            <MoneyCell>
              <Money amount={centsToAmount(y.contributions_cents + y.surplus_cents)} />
            </MoneyCell>
            <MoneyCell>
              <Money amount={centsToAmount(y.withdrawals_total_cents)} />
            </MoneyCell>
            <MoneyCell>{y.shortfall_cents > 0 ? <Money amount={centsToAmount(y.shortfall_cents)} tone="negative" /> : '—'}</MoneyCell>
            <MoneyCell>
              <Money amount={centsToAmount(y.total_balance_cents)} />
            </MoneyCell>
          </TableRow>
        ))}
      </Table.Body>
    </TableCard>
  );
};

/** A second plan beside the one shown: its cards, and its total-balance line on one chart with this one's. */
const Comparison: React.FC<{ planUuid: string; planName: string; otherName: string; projection: RetirementProjection }> = ({ planUuid, planName, otherName, projection }) => {
  const { data, isError } = useRetirementModelQuery(planUuid);
  const model = data && data.plan.uuid === planUuid ? data.model : undefined;
  const other = useRetirementProjection(model);
  const solved = useRetirementSolved(model);
  if (isError) return <Notice tone="danger">Couldn’t work out {otherName}.</Notice>;
  if (!model || !other) return <PageLoader label={`Working out ${otherName}…`} />;
  const years = projection.years.map((y) => y.year);
  const otherByYear = new Map(other.years.map((y) => [String(y.year), centsToAmount(y.total_balance_cents)]));
  const mine = balanceSeries(projection.years);
  const theirs = years.map((year) => ({ x: String(year), y: otherByYear.get(String(year)) ?? 0 }));
  const lastMine = mine[mine.length - 1];
  const lastTheirs = theirs[theirs.length - 1];
  return (
    <PageStack>
      <Text as="p" weight="bold">
        Compared with {otherName}
      </Text>
      <AnswerCards model={model} projection={other} solved={solved} surface="card" label={`${otherName} at a glance`} />
      <ChartFigure
        card
        title="Total savings, compared"
        summary={lastMine && lastTheirs ? `${planName} ends with ${ledgerMoney(lastMine.y)} and ${otherName} with ${ledgerMoney(lastTheirs.y)}, in today’s dollars.` : ''}
        note={`Solid: ${planName} · dashed: ${otherName}`}
        columns={['Year', planName, otherName]}
        rows={mine.map((point, at) => [point.x, <Money key="a" amount={point.y} />, <Money key="b" amount={theirs[at]?.y ?? 0} />])}
      >
        <TrendChart
          series={[
            { id: planName, data: mine },
            { id: otherName, data: theirs, dashed: true },
          ]}
          height={260}
        />
      </ChartFigure>
    </PageStack>
  );
};

/** Overview: the plan's answers, its charts and its year-by-year table. */
const RetirementOverview: React.FC<RetirementTabProps> = ({ answer, plan, base, scenarios, projection, openTab }) => {
  const solved = useRetirementSolved(answer.model);
  const [compareWith, setCompareWith] = useState<string>(NONE);
  const others = [base, ...scenarios].filter((p) => p.uuid !== plan.uuid);
  const compared = others.find((p) => p.uuid === compareWith);
  const markers = useMemo(() => yearMarkers(answer.model), [answer.model]);
  const noOne = !answer.model.people.some((p) => p.in_plan);

  return (
    <PageStack roomy>
      {answer.warnings.map((warning) => (
        <Notice
          key={`${warning.code}-${warning.account_uuid ?? ''}-${warning.cash_flow_uuid ?? ''}`}
          tone="warn"
          title={warning.code === 'SETTINGS_INVALID' ? 'The base plan’s phases are used' : warning.code === 'ASSET_MIX_MISSING' ? 'A mix is assumed' : 'Left out of the plan'}
          {...(warning.code === 'ASSET_MIX_MISSING'
            ? { actions: <Button size="2" variant="soft" onClick={() => openTab('accounts')}>Go to Accounts</Button> }
            : {})}
        >
          {warning.message}
        </Notice>
      ))}
      {noOne && (
        <Notice tone="warn" title="No one is in the plan" actions={<Button size="2" variant="soft" onClick={() => openTab('people')}>Go to People</Button>}>
          Add the people who work and retire on the People tab: the plan’s years run to their planning age.
        </Notice>
      )}
      <AnswerCards model={answer.model} projection={projection} solved={solved} label={`${plan.name} at a glance`} />

      {others.length > 0 && (
        <Flex align="center" gap="3" wrap="wrap">
          <Text size="2" color="gray">
            Compare with
          </Text>
          <Select.Root value={compareWith} onValueChange={setCompareWith} size="2">
            <Select.Trigger aria-label="Compare with" />
            <Select.Content>
              <Select.Item value={NONE}>Nothing</Select.Item>
              {others.map((p) => (
                <Select.Item key={p.uuid} value={p.uuid}>
                  {p.uuid === base.uuid ? `Base: ${p.name}` : p.name}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </Flex>
      )}
      {compared && <Comparison planUuid={compared.uuid} planName={plan.name} otherName={compared.name} projection={projection} />}

      {!noOne && <RetirementSimulationSection model={answer.model} plan={plan} base={base} years={projection.years} />}
      <BurnDownChart years={projection.years} markers={markers} />
      <IncomeSpendingChart years={projection.years} />
      <YearTable model={answer.model} projection={projection} planName={plan.name} />

      <Notice
        tone="info"
        title="Assumptions & method"
        actions={
          <Button size="2" variant="soft" onClick={() => openTab('assumptions')}>
            See the assumptions
          </Button>
        }
      >
        Returns: {returnSetLabel(answer.model.settings.return_set)}. Inflation {percentText(answer.model.settings.inflation_percent)} a year, flat tax rates, and
        withdrawals {answer.model.settings.withdrawal_order === 'conventional' ? 'from cash and taxable accounts first, Roth and HSA last' : 'from every account by its balance'}.
        Every figure is in today’s dollars, after inflation.
      </Notice>
      <Text as="p" color="gray" className={SMALL_TEXT}>
        {DISCLOSURE_TEXT}
      </Text>
    </PageStack>
  );
};

export default RetirementOverview;
