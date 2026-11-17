import React, { useMemo, useRef, useState } from 'react';
import { Box, Button, Card, Flex, SegmentedControl, Select, Table, Text } from '@radix-ui/themes';
import { Collapsible } from 'radix-ui';
import { ChevronDown } from 'lucide-react';
import {
  DISCLOSURE_TEXT,
  MODEL_TAX_TREATMENTS,
  SCOPE_TEXT,
  assumedForYou,
  escapeCsvValue,
  fullRetirementAgeMonths,
  personWorks,
  type ProjectionYear,
  type RetirementAssumedItem,
  type RetirementConfidence,
  type RetirementModel,
  type RetirementModelWarning,
  type RetirementProjection,
  type RetirementSimulation,
  type SustainableSpending,
} from '@nuggets/shared';
import StatBand, { Stat } from '../StatBand';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import { Money } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import TrendChart from '../reports/TrendChart';
import ChartFigure from '../ChartFigure';
import ExportCsvButton from '../reports/ExportCsvButton';
import { useRetirementModelQuery } from '../../hooks/queries/retirement';
import { centsToAmount } from '../../utils/currency';
import { csvOf, fileNamePart, type CsvColumn } from '../../utils/reportCsv';
import { BurnDownChart, IncomeSpendingChart, balanceSeries, type YearMarker } from './RetirementCharts';
import { useRetirementConfidence, useRetirementProjection, useRetirementSimulation, useRetirementSolved, type RetirementSolved } from './useRetirementProjection';
import RetirementSimulationSection, { chanceText } from './RetirementSimulation';
import { addMonthsToDay, ageText, csvWholeAmount, lastSurvivor, monthYear, namesText, percentText, projectedMoney, returnSetLabel } from './retirementText';
import type { RetirementTab, RetirementTabProps } from './types';

const NONE = 'none';

/** What the spending supported scales: optional spending (essentials as planned), or all of it. */
const SPENDING_SCOPE_TEXT: Record<SustainableSpending['scope'], string> = { optional: 'essentials as planned', all: 'all spending scaled' };

/** The answer when no month to 75 holds: what was searched, never a verdict on the household. */
export const NO_DATE_TEXT = 'No date found by 75 with these inputs';

/** Projected money on a page: whole units of the ledger's currency. */
const Whole: React.FC<{ cents: number; tone?: 'none' | 'negative' }> = ({ cents, tone = 'none' }) => <Money amount={centsToAmount(cents)} wholeUnits tone={tone} />;

/** The year a person reaches an age in months. */
const yearAt = (birthDate: string, months: number): number => Number(addMonthsToDay(birthDate, months).slice(0, 4));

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
    if (personWorks(model, person) && person.retirement_age_months !== null) {
      const year = yearAt(person.birth_date, person.retirement_age_months);
      if (year <= deathYear) at(year).retire.push(person.name);
    }
    // A claim with a benefit: typed, or a statement's earnings record.
    if (person.ss_benefit_at_fra_cents !== null || person.ss_earnings) {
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

/** The age in a year of the first in-plan person alive then (a survivor's, once the first has died): what a depletion year is said as. */
const ageInYear = (model: RetirementModel, years: readonly ProjectionYear[], year: number): { name: string; age: number } | null => {
  const row = years.find((y) => y.year === year);
  const living = row?.alive.find((a) => a.alive)?.person_uuid ?? model.people.find((p) => p.in_plan)?.uuid;
  const person = model.people.find((p) => p.uuid === living);
  const age = row?.ages.find((a) => a.person_uuid === living)?.age_years;
  return person && age !== undefined ? { name: person.name, age } : null;
};

/**
 * The condition one working person's earliest retirement is solved under, for the card's note:
 * the others held to their plans (the question the solver asks). "with Sasha’s plan as set";
 * nothing with no one else working. Names only, never a pronoun.
 */
export function earliestFor(others: readonly string[]): string | null {
  if (others.length === 0) return null;
  if (others.length === 1) return `with ${others[0]}’s plan as set`;
  return `with ${namesText(others.map((name) => `${name}’s`))} plans as set`;
}

/** A card's label: short, "Morgan retires · 85% confidence" (the condition goes in the note). */
export const retiresLabel = (who: string, plural: boolean, basis: string): string => `${who} ${plural ? 'retire' : 'retires'} · ${basis}`;

/** A spending-supported figure: the amount, "More than" one at the search's bound, or "None". */
const spendingValue = (spending: SustainableSpending): React.ReactNode =>
  !spending.achievable ? (
    'None'
  ) : spending.capped ? (
    <>
      More than <Whole cents={spending.monthly_spending_cents} />
    </>
  ) : (
    <Whole cents={spending.monthly_spending_cents} />
  );

/** A note of a few lines, each under the last (the age, the condition, the steady-returns answer); empty ones left out. */
const Lines: React.FC<{ lines: readonly (string | null | undefined)[] }> = ({ lines }) => (
  <>
    {lines
      .filter((line): line is string => Boolean(line))
      .map((line) => (
        <Box as="span" display="block" key={line}>
          {line}
        </Box>
      ))}
  </>
);

interface AnswerCardsProps {
  model: RetirementModel;
  projection: RetirementProjection;
  solved: RetirementSolved | null;
  /** The earliest retirement at the plan's target confidence; null while it is worked out. */
  confidence: RetirementConfidence | null;
  /** The market simulation, for the spending supported at the target confidence; null while it runs. */
  run: RetirementSimulation | null;
  /** Card surface, for a plan compared beside the one shown. */
  surface?: 'navy' | 'card';
  label: string;
  /** Opens the "Assumed for you" list: offered beside an answer that found no date. */
  onShowAssumed?: () => void;
}

/**
 * The plan's answers. The earliest retirement leads at the plan's target confidence (the market
 * paths), with the steady-returns date under it; never the steady date alone while the confidence
 * answer is worked out. Then whether it lasts (the share of the paths, the steady answer under
 * it), what it supports at the confidence and at steady returns, and what is left.
 */
export const AnswerCards: React.FC<AnswerCardsProps> = ({ model, projection, solved, confidence, run, surface = 'navy', label, onShowAssumed }) => {
  const { summary, years } = projection;
  const target = model.settings.simulation.target_success_percent;
  const depleted = summary.depletion_year === null ? null : ageInYear(model, years, summary.depletion_year);
  const survivor = lastSurvivor(model);
  const nameOf = (uuid: string): string => model.people.find((p) => p.uuid === uuid)?.name ?? 'someone';
  const simulated = confidence?.basis === 'simulation';
  const basisText = simulated ? `${target}% confidence` : 'steady returns';
  /** Said once under a card when the confidence answer fell back to steady returns. */
  const fallback = simulated ? null : 'too large to simulate: at steady returns';
  const steadyLine = (date: string | null | undefined): string | null => (simulated ? `At steady returns: ${date ? monthYear(date) : 'no date by 75'}` : null);
  const noDate = (key: string, note: React.ReactNode) => (
    <Stat key={key} label={key} value={NO_DATE_TEXT} note={note} noteTone="red">
      {onShowAssumed && (
        <Button size="1" variant="ghost" color="gold" className="self-start" onClick={onShowAssumed}>
          See what was assumed
        </Button>
      )}
    </Stat>
  );
  const working = confidence?.earliest.map((e) => e.person_uuid) ?? [];

  /** With two or more working people: all of them retiring in one month. */
  const jointCard = (): React.ReactNode => {
    const joint = confidence?.joint;
    if (!confidence || !joint) return null;
    const together = retiresLabel(joint.people.length === 2 ? 'Both' : 'All', true, basisText);
    if (joint.date === null) return noDate(together, <Lines lines={['together, the same month', fallback, steadyLine(confidence.steady.joint?.date) ?? 'no month to 75 holds for everyone at once']} />);
    const ages = joint.people.map((p) => `${nameOf(p.person_uuid)} at ${p.age_months === null ? '—' : ageText(p.age_months)}`).join(', ');
    return <Stat key="joint" label={together} value={monthYear(joint.date)} note={<Lines lines={[ages, fallback, steadyLine(confidence.steady.joint?.date)]} />} />;
  };

  const steadySummary = depleted
    ? `runs out in ${summary.depletion_year} (${depleted.name} ${depleted.age})`
    : summary.success
      ? 'no year is short'
      : 'ends below the target you set';

  return (
    <StatBand surface={surface} label={label}>
      {confidence === null ? (
        <Stat label="Earliest retirement" value="Working it out…" note={`at ${target}% confidence, over the market paths`} />
      ) : (
        <>
          {confidence.earliest.map((answer) => {
            const cardLabel = retiresLabel(nameOf(answer.person_uuid), false, basisText);
            const condition = earliestFor(working.filter((u) => u !== answer.person_uuid).map(nameOf));
            const steady = confidence.steady.earliest.find((e) => e.person_uuid === answer.person_uuid);
            if (answer.date === null || answer.age_months === null) {
              return noDate(cardLabel, <Lines lines={[condition, fallback, steadyLine(steady?.date) ?? 'the plan doesn’t hold even at 75']} />);
            }
            return (
              <Stat
                key={answer.person_uuid}
                label={cardLabel}
                value={monthYear(answer.date)}
                note={<Lines lines={[`at ${ageText(answer.age_months)}`, condition, fallback, steadyLine(steady?.date)]} />}
              />
            );
          })}
          {jointCard()}
        </>
      )}
      <Stat
        label={survivor ? `Lasts to ${survivor.name}’s ${survivor.age}` : 'Lasts the plan'}
        {...(confidence === null
          ? { value: '…', note: `At steady returns: ${summary.success ? 'yes, ' : ''}${steadySummary}` }
          : confidence.basis === 'simulation' && confidence.success_rate !== null
            ? {
                value: `${chanceText(confidence.success_rate)} of market paths`,
                tone: confidence.success_rate * 100 >= target ? ('green' as const) : ('red' as const),
                note: `At steady returns: ${summary.success ? 'yes, ' : ''}${steadySummary}`,
              }
            : { value: summary.success ? 'Yes' : 'No', tone: summary.success ? ('green' as const) : ('red' as const), note: `at steady returns: ${steadySummary}` })}
      />
      <Stat
        label={`Spending supported at ${target}% confidence`}
        value={run === null ? '…' : run.confidence_spending === null ? '—' : spendingValue(run.confidence_spending)}
        note={
          run === null
            ? 'running the market paths'
            : run.confidence_spending === null
              ? 'not worked out for this plan'
              : !run.confidence_spending.achievable
                ? `not even no spending holds in ${target}% of markets`
                : `a month${run.confidence_spending.year === null ? '' : ` in ${run.confidence_spending.year}`}, ${SPENDING_SCOPE_TEXT[run.confidence_spending.scope]}`
        }
      />
      <Stat
        label="Spending supported at steady returns"
        value={solved === null ? '…' : spendingValue(solved.sustainable)}
        note={
          solved === null
            ? ''
            : !solved.sustainable.achievable
              ? 'not even with no spending'
              : `a month${solved.sustainable.year === null ? '' : ` in ${solved.sustainable.year}`}, ${SPENDING_SCOPE_TEXT[solved.sustainable.scope]}`
        }
      />
      <Stat label="Ending balance" value={<Whole cents={summary.ending_balance_cents} />} note={`in ${years[years.length - 1]?.year ?? ''}, at steady returns`} />
    </StatBand>
  );
};

/** The year-by-year table's columns, and the CSV's: projected money in whole units of the ledger's currency. */
const money = (cents: (y: ProjectionYear) => number) => (y: ProjectionYear) => csvWholeAmount(cents(y));
const CSV_COLUMNS: CsvColumn<ProjectionYear>[] = [
  { name: 'year', value: (y) => y.year },
  { name: 'months', value: (y) => y.months },
  { name: 'salary', value: money((y) => y.income.salary_cents) },
  { name: 'social_security', value: money((y) => y.income.social_security_cents) },
  { name: 'pension_annuity', value: money((y) => y.income.pension_annuity_cents) },
  { name: 'other_income', value: money((y) => y.income.other_cents) },
  { name: 'income_total', value: money((y) => y.income.total_cents) },
  { name: 'spending_essential', value: money((y) => y.spending.essential_cents) },
  { name: 'spending_optional', value: money((y) => y.spending.optional_cents) },
  { name: 'spending_total', value: money((y) => y.spending.total_cents) },
  { name: 'healthcare', value: money((y) => y.spending.healthcare_cents) },
  { name: 'contributions', value: money((y) => y.contributions_cents) },
  { name: 'taxes', value: money((y) => y.taxes_cents) },
  { name: 'tax_mode', value: (y) => y.tax.mode },
  { name: 'filing_status', value: (y) => y.filing_status },
  { name: 'tax_federal_ordinary', value: money((y) => y.tax.federal_ordinary_cents) },
  { name: 'tax_capital_gains', value: money((y) => y.tax.capital_gains_cents) },
  { name: 'tax_niit', value: money((y) => y.tax.niit_cents) },
  { name: 'tax_state', value: money((y) => y.tax.state_cents) },
  { name: 'tax_payroll', value: money((y) => y.tax.payroll_cents) },
  { name: 'early_withdrawal_penalty', value: money((y) => y.tax.early_withdrawal_penalty_cents) },
  { name: 'taxable_social_security', value: money((y) => y.tax.taxable_social_security_cents) },
  { name: 'agi', value: money((y) => y.tax.agi_cents) },
  { name: 'taxable_income', value: money((y) => y.tax.taxable_income_cents) },
  { name: 'marginal_rate_percent', value: (y) => y.tax.marginal_rate_percent ?? '' },
  { name: 'rmd', value: money((y) => y.tax.rmd_cents) },
  { name: 'capital_gains_income', value: money((y) => y.tax.capital_gains_income_cents) },
  { name: 'tax_returns', value: (y) => y.tax.returns },
  { name: 'surplus', value: money((y) => y.surplus_cents) },
  { name: 'withdrawals_total', value: money((y) => y.withdrawals_total_cents) },
  ...MODEL_TAX_TREATMENTS.map((t) => ({ name: `withdrawals_${t}`, value: money((y: ProjectionYear) => y.withdrawals[t]) })),
  { name: 'shortfall', value: money((y) => y.shortfall_cents) },
  ...MODEL_TAX_TREATMENTS.map((t) => ({ name: `balance_${t}`, value: money((y: ProjectionYear) => y.balances[t]) })),
  { name: 'balance_total', value: money((y) => y.total_balance_cents) },
];

/** A person's age in a year, or null once they have died (or before they are in the years). */
const livingAge = (y: ProjectionYear, uuid: string): number | null => {
  if (y.alive.find((a) => a.person_uuid === uuid)?.alive === false) return null;
  return y.ages.find((a) => a.person_uuid === uuid)?.age_years ?? null;
};

/** The in-plan people the years carry an age for and who are alive in one of them, in the years' order. */
const agedPeople = (model: RetirementModel, years: readonly ProjectionYear[]) => {
  const uuids = years[0]?.ages.map((a) => a.person_uuid) ?? [];
  return uuids
    .filter((uuid) => years.some((y) => livingAge(y, uuid) !== null))
    .map((uuid) => ({ uuid, name: model.people.find((p) => p.uuid === uuid)?.name ?? 'someone' }));
};

/**
 * The year-by-year CSV: lines that say what it is first (the plan, the day, that every amount is
 * in today's dollars, rounded to whole units; the legend and the scope), then the table, the
 * in-plan people's ages after the year (empty once a person has died).
 */
export function yearCsvText(model: RetirementModel, planName: string, today: string, projection: RetirementProjection): string {
  const csvColumns: CsvColumn<ProjectionYear>[] = [
    CSV_COLUMNS[0] as CsvColumn<ProjectionYear>,
    ...agedPeople(model, projection.years).map((p) => ({ name: `age_${fileNamePart(p.name).replace(/-/g, '_')}`, value: (y: ProjectionYear) => livingAge(y, p.uuid) })),
    ...CSV_COLUMNS.slice(1),
  ];
  const lines = [
    `Retirement plan: ${planName}, projected on ${today}`,
    'All amounts are in today’s dollars (after inflation), rounded to whole units; an age is empty after a death.',
    DISCLOSURE_TEXT,
    SCOPE_TEXT,
  ].map((line) => escapeCsvValue(line));
  return `${lines.join('\n')}\n\n${csvOf(csvColumns, projection.years)}`;
}

/** The CSV's file name: the plan, the household's day, and that it is in today's dollars. */
export const yearCsvFileName = (planName: string, today: string): string => `retirement-${fileNamePart(planName)}-${today}-todays-dollars.csv`;

type YearView = 'years' | 'taxes';

interface TableProps {
  model: RetirementModel;
  projection: RetirementProjection;
  planName: string;
  today: string;
  view: YearView;
  onView: (view: YearView) => void;
}

const yearCsv = ({ model, planName, today, projection }: Pick<TableProps, 'model' | 'planName' | 'today' | 'projection'>) => (
  <ExportCsvButton files={[{ label: 'Year by year', fileName: yearCsvFileName(planName, today), build: () => yearCsvText(model, planName, today, projection) }]} />
);

/** The two views of the years: the whole year, or its taxes. */
const ViewPicker: React.FC<{ view: YearView; onView: (view: YearView) => void }> = ({ view, onView }) => (
  <SegmentedControl.Root value={view} onValueChange={(value) => onView(value as YearView)} size="1" aria-label="Year view">
    <SegmentedControl.Item value="years">Year by year</SegmentedControl.Item>
    <SegmentedControl.Item value="taxes">Taxes by year</SegmentedControl.Item>
  </SegmentedControl.Root>
);

const FILING_TEXT: Record<ProjectionYear['filing_status'], string> = { married: 'Joint', single: 'Single' };

/** Taxes by year: the federal tax's parts, the early-withdrawal tax, the taxable Social Security, the required distributions and the ordinary-income bracket. */
const TaxTable: React.FC<TableProps> = (props) => {
  const { model, projection, view, onView } = props;
  const flat = model.settings.tax_mode === 'flat';
  return (
    <TableCard
      title="Taxes by year"
      note={
        flat
          ? 'In today’s dollars. The plan uses flat effective rates, so only the totals are known: choose the federal brackets on the Assumptions tab for the parts.'
          : 'In today’s dollars: federal and state income tax and payroll tax. Early withdrawal is the 10% additional tax on traditional money taken before 59½ (20% on an HSA’s before 65 for other than medical costs), part of the total. The bracket is the federal ordinary-income bracket of the next dollar, not the rate on gains.'
      }
      minWidth="1080px"
      actions={
        <Flex gap="3" align="center" wrap="wrap">
          <ViewPicker view={view} onView={onView} />
          {yearCsv(props)}
        </Flex>
      }
    >
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Year</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>Filing</Table.ColumnHeaderCell>
          <MoneyHeaderCell>Ordinary</MoneyHeaderCell>
          <MoneyHeaderCell>Gains</MoneyHeaderCell>
          <MoneyHeaderCell>NIIT</MoneyHeaderCell>
          <MoneyHeaderCell>State</MoneyHeaderCell>
          <MoneyHeaderCell>Payroll</MoneyHeaderCell>
          <MoneyHeaderCell>Early withdrawal</MoneyHeaderCell>
          <MoneyHeaderCell>Total</MoneyHeaderCell>
          <MoneyHeaderCell>Taxable SS</MoneyHeaderCell>
          <MoneyHeaderCell>Required dist.</MoneyHeaderCell>
          <Table.ColumnHeaderCell justify="end">Ordinary-income bracket</Table.ColumnHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {projection.years.map((y) => (
          <TableRow key={y.year}>
            <Table.RowHeaderCell>{y.year}</Table.RowHeaderCell>
            <Table.Cell>
              {FILING_TEXT[y.filing_status]}
              {y.tax.returns > 1 ? ` ×${y.tax.returns}` : ''}
            </Table.Cell>
            {[y.tax.federal_ordinary_cents, y.tax.capital_gains_cents, y.tax.niit_cents, y.tax.state_cents, y.tax.payroll_cents].map((cents, at) => (
              <MoneyCell key={at}>{flat ? '—' : <Whole cents={cents} />}</MoneyCell>
            ))}
            <MoneyCell>{y.tax.early_withdrawal_penalty_cents > 0 ? <Whole cents={y.tax.early_withdrawal_penalty_cents} /> : '—'}</MoneyCell>
            <MoneyCell>
              <Whole cents={y.taxes_cents} />
            </MoneyCell>
            <MoneyCell>{flat ? '—' : <Whole cents={y.tax.taxable_social_security_cents} />}</MoneyCell>
            <MoneyCell>{y.tax.rmd_cents > 0 ? <Whole cents={y.tax.rmd_cents} /> : '—'}</MoneyCell>
            <Table.Cell justify="end">{y.tax.marginal_rate_percent === null ? '—' : `${y.tax.marginal_rate_percent}%`}</Table.Cell>
          </TableRow>
        ))}
      </Table.Body>
    </TableCard>
  );
};

const YearTable: React.FC<TableProps> = (props) => {
  const { model, projection, view, onView } = props;
  const aged = agedPeople(model, projection.years);
  return (
    <TableCard
      title="Year by year"
      note="In today’s dollars, at steady returns"
      minWidth="900px"
      actions={
        <Flex gap="3" align="center" wrap="wrap">
          <ViewPicker view={view} onView={onView} />
          {yearCsv(props)}
        </Flex>
      }
    >
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>Year</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>{aged.length > 0 ? aged.map((p) => p.name).join(' / ') : 'Ages'}</Table.ColumnHeaderCell>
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
            <Table.Cell>{aged.map((p) => livingAge(y, p.uuid) ?? '—').join(' / ')}</Table.Cell>
            <MoneyCell>
              <Whole cents={y.income.total_cents} />
            </MoneyCell>
            <MoneyCell>
              <Whole cents={y.spending.total_cents} />
            </MoneyCell>
            <MoneyCell>
              <Whole cents={y.taxes_cents} />
            </MoneyCell>
            <MoneyCell>
              <Whole cents={y.contributions_cents + y.surplus_cents} />
            </MoneyCell>
            <MoneyCell>
              <Whole cents={y.withdrawals_total_cents} />
            </MoneyCell>
            <MoneyCell>{y.shortfall_cents > 0 ? <Whole cents={y.shortfall_cents} tone="negative" /> : '—'}</MoneyCell>
            <MoneyCell>
              <Whole cents={y.total_balance_cents} />
            </MoneyCell>
          </TableRow>
        ))}
      </Table.Body>
    </TableCard>
  );
};

/**
 * The comparison chart's rows: every year either plan has, each plan's balance in it or null
 * where its years have ended (its line stops there, rather than fall to $0).
 */
export function comparedBalances(mine: readonly ProjectionYear[], theirs: readonly ProjectionYear[]): { year: number; mine: number | null; theirs: number | null }[] {
  const of = (years: readonly ProjectionYear[]) => new Map(years.map((y) => [y.year, y.total_balance_cents]));
  const a = of(mine);
  const b = of(theirs);
  return [...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y).map((year) => ({ year, mine: a.get(year) ?? null, theirs: b.get(year) ?? null }));
}

/** A second plan beside the one shown: its cards, and its total-balance line on one chart with this one's. */
const Comparison: React.FC<{ planUuid: string; planName: string; otherName: string; projection: RetirementProjection }> = ({ planUuid, planName, otherName, projection }) => {
  const { data, isError } = useRetirementModelQuery(planUuid);
  const model = data && data.plan.uuid === planUuid ? data.model : undefined;
  const other = useRetirementProjection(model);
  const solved = useRetirementSolved(model);
  const confidence = useRetirementConfidence(model);
  const run = useRetirementSimulation(model);
  if (isError) return <Notice tone="danger">Couldn’t work out {otherName}.</Notice>;
  if (!model || !other) return <PageLoader label={`Working out ${otherName}…`} />;
  const mine = balanceSeries(projection.years);
  const theirs = balanceSeries(other.years);
  const rows = comparedBalances(projection.years, other.years);
  const lastMine = projection.years[projection.years.length - 1];
  const lastTheirs = other.years[other.years.length - 1];
  return (
    <PageStack>
      <Text as="p" weight="bold">
        Compared with {otherName}
      </Text>
      <AnswerCards model={model} projection={other} solved={solved} confidence={confidence} run={run} surface="card" label={`${otherName} at a glance`} />
      <ChartFigure
        card
        title="Total savings, compared"
        summary={
          lastMine && lastTheirs
            ? `${planName} ends with ${projectedMoney(lastMine.total_balance_cents)} in ${lastMine.year} and ${otherName} with ${projectedMoney(lastTheirs.total_balance_cents)} in ${lastTheirs.year}, in today’s dollars at steady returns.`
            : ''
        }
        note={`In today’s dollars · solid: ${planName} · dashed: ${otherName}`}
        columns={['Year', planName, otherName]}
        rows={rows.map((row) => [String(row.year), row.mine === null ? '—' : <Whole key="a" cents={row.mine} />, row.theirs === null ? '—' : <Whole key="b" cents={row.theirs} />])}
      >
        <TrendChart
          series={[
            { id: planName, data: mine },
            { id: otherName, data: theirs, dashed: true },
          ]}
          height={260}
          wholeUnits
        />
      </ChartFigure>
    </PageStack>
  );
};

/** Each model warning's title, over its message. */
export const WARNING_TITLES: Record<RetirementModelWarning['code'], string> = {
  BALANCE_UNAVAILABLE: 'Left out of the plan',
  TAX_SPLIT_INVALID: 'Left out of the plan',
  CASH_FLOW_INVALID: 'Left out of the plan',
  SETTINGS_INVALID: 'The base plan’s phases are used',
  ASSET_MIX_MISSING: 'A mix is assumed',
  DEATH_AGE_PASSED: 'A death age has passed',
  PENSION_SURVIVOR_UNSET: 'A pension stops at a death',
  SURPLUS_NO_ACCOUNT: 'No account to save in',
  NEGATIVE_BALANCE: 'A balance is below zero',
  CONTRIBUTION_CAPPED: 'Contributions over the limit',
  PLAN_TOO_LARGE: 'Too large to project',
  SALARY_WITHOUT_RETIREMENT_AGE: 'A salary is left out',
  SS_BENEFIT_ASSUMES_WORK: 'Social Security may be overstated',
  WARNINGS_UNAVAILABLE: 'Some checks are missing',
  PLAN_ACCOUNT_LIMIT: 'Too many accounts included',
  EARLY_WITHDRAWAL_PENALTY: 'An early-withdrawal tax is paid',
  SPENDING_UNDERSTATED: 'Spending may be understated',
  HEALTHCARE_DOUBLE_COUNTED: 'Healthcare may be counted twice',
  SS_BENEFIT_MISSING: 'No Social Security entered',
  NO_CONTRIBUTIONS: 'Nothing saved while working',
  LOAN_END_UNSET: 'A loan payment never ends',
  NOT_US_CURRENCY: 'The plan’s rules are US federal',
  INPUT_STALE: 'A figure is out of date',
  SS_EARNINGS_TEST: 'Benefits withheld while working',
};

/** The tab that fixes each warning, where one does. */
export const WARNING_TABS: Partial<Record<RetirementModelWarning['code'], RetirementTab>> = {
  ASSET_MIX_MISSING: 'accounts',
  SURPLUS_NO_ACCOUNT: 'accounts',
  NEGATIVE_BALANCE: 'accounts',
  CONTRIBUTION_CAPPED: 'accounts',
  PLAN_ACCOUNT_LIMIT: 'accounts',
  NO_CONTRIBUTIONS: 'accounts',
  EARLY_WITHDRAWAL_PENALTY: 'accounts',
  DEATH_AGE_PASSED: 'people',
  SS_BENEFIT_MISSING: 'people',
  PENSION_SURVIVOR_UNSET: 'events',
  SPENDING_UNDERSTATED: 'spending',
  HEALTHCARE_DOUBLE_COUNTED: 'spending',
  LOAN_END_UNSET: 'spending',
  NOT_US_CURRENCY: 'assumptions',
  SS_EARNINGS_TEST: 'people',
};

/** The tab that fixes a warning: an out-of-date figure's own (an account's on Accounts, a person's on People), else its code's. */
export function warningTab(warning: RetirementModelWarning): RetirementTab | undefined {
  if (warning.code === 'INPUT_STALE') return warning.account_uuid ? 'accounts' : 'people';
  return WARNING_TABS[warning.code];
}

/** Each tab as a button names it. */
const TAB_NAMES: Record<RetirementTab, string> = {
  overview: 'Overview',
  people: 'People',
  spending: 'Spending',
  events: 'Income & events',
  accounts: 'Accounts',
  assumptions: 'Assumptions',
};

/**
 * The model's warnings, after the answers so a phone shows the dates first: one shown as it is;
 * more folded into one "N things to check" (their titles said), opened to each warning with its
 * button to the tab that fixes it.
 */
export const ThingsToCheck: React.FC<{ checks: readonly React.ReactNode[]; titles: readonly string[] }> = ({ checks, titles }) => {
  const [open, setOpen] = useState(false);
  if (checks.length === 0) return null;
  if (checks.length === 1) return <>{checks[0]}</>;
  const distinct = [...new Set(titles)];
  return (
    <Card size="2">
      <Collapsible.Root open={open} onOpenChange={setOpen}>
        <Flex direction="column" gap="2">
          <Collapsible.Trigger asChild>
            <Button variant="ghost" color="amber" size="2" className="self-start">
              {checks.length} things to check
              <ChevronDown size={15} aria-hidden="true" className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
            </Button>
          </Collapsible.Trigger>
          {!open && (
            <Text as="p" size="2" color="gray">
              {distinct.join(' · ')}
            </Text>
          )}
        </Flex>
        <Collapsible.Content>
          <Flex direction="column" gap="3" mt="3">
            {checks}
          </Flex>
        </Collapsible.Content>
      </Collapsible.Root>
    </Card>
  );
};

/**
 * "Assumed for you": every default in force that drives the answer (assumedForYou), folded away
 * until asked for, each with the tab that changes it.
 */
const AssumedForYou: React.FC<{
  items: readonly RetirementAssumedItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  openTab: (tab: RetirementTab) => void;
  anchor: React.Ref<HTMLDivElement>;
}> = ({ items, open, onOpenChange, openTab, anchor }) => (
  <Card size="2" ref={anchor}>
    <Collapsible.Root open={open} onOpenChange={onOpenChange}>
      <Collapsible.Trigger asChild>
        <Button variant="ghost" color="gray" size="2" highContrast>
          Assumed for you ({items.length})
          <ChevronDown size={15} aria-hidden="true" className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
        </Button>
      </Collapsible.Trigger>
      <Collapsible.Content>
        <Flex direction="column" gap="3" mt="3">
          <Text as="p" size="2" color="gray">
            The figures no one chose that drive this answer. Change any of them on its tab.
          </Text>
          <Flex asChild direction="column" gap="2">
            <ul aria-label="Assumed for you">
              {items.map((item) => (
                <Flex asChild key={item.key} justify="between" align="center" gap="3" wrap="wrap">
                  <li>
                    <Text size="2">{item.text}</Text>
                    <Button size="1" variant="soft" onClick={() => openTab(item.tab)}>
                      Change on {TAB_NAMES[item.tab]}
                    </Button>
                  </li>
                </Flex>
              ))}
            </ul>
          </Flex>
        </Flex>
      </Collapsible.Content>
    </Collapsible.Root>
  </Card>
);

/** Overview: the plan's answers, its charts and its year-by-year table. */
const RetirementOverview: React.FC<RetirementTabProps> = ({ answer, plan, base, scenarios, projection, today, openTab }) => {
  const solved = useRetirementSolved(answer.model);
  const confidence = useRetirementConfidence(answer.model);
  const run = useRetirementSimulation(answer.model);
  const [compareWith, setCompareWith] = useState<string>(NONE);
  const [yearView, setYearView] = useState<YearView>('years');
  const [assumedOpen, setAssumedOpen] = useState(false);
  const assumedRef = useRef<HTMLDivElement>(null);
  const others = [base, ...scenarios].filter((p) => p.uuid !== plan.uuid);
  const compared = others.find((p) => p.uuid === compareWith);
  const markers = useMemo(() => yearMarkers(answer.model), [answer.model]);
  const assumed = useMemo(() => assumedForYou(answer), [answer]);
  const noOne = !answer.model.people.some((p) => p.in_plan);
  const { settings } = answer.model;
  const ssCut = settings.social_security_enabled !== false && settings.ss_cut.enabled ? settings.ss_cut : null;
  const noStateTax = settings.tax_mode === 'federal' && settings.state_tax_percent === 0;
  const showAssumed = () => {
    setAssumedOpen(true);
    assumedRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  };
  const tabButton = (tab: RetirementTab, words = `Go to ${TAB_NAMES[tab]}`) => (
    <Button size="2" variant="soft" onClick={() => openTab(tab)}>
      {words}
    </Button>
  );

  // The things to check, after the answers: each warning with the tab that fixes it.
  const checks: React.ReactNode[] = answer.warnings.map((warning) => {
    const tab = warningTab(warning);
    return (
      <Notice
        key={`${warning.code}-${warning.account_uuid ?? ''}-${warning.cash_flow_uuid ?? ''}-${warning.person_uuid ?? ''}`}
        tone="warn"
        title={WARNING_TITLES[warning.code]}
        {...(tab ? { actions: tabButton(tab) } : {})}
      >
        {warning.message}
      </Notice>
    );
  });
  if (!answer.money.us && !answer.warnings.some((w) => w.code === 'NOT_US_CURRENCY')) {
    checks.push(
      <Notice key="not-us" tone="warn" title={WARNING_TITLES.NOT_US_CURRENCY} actions={tabButton('assumptions')}>
        This ledger’s currency is {answer.money.currency}, and the plan’s tax and Social Security follow US federal rules. Use flat tax rates and turn Social Security off on the Assumptions tab.
      </Notice>,
    );
  }
  const checkTitles = [
    ...answer.warnings.map((w) => WARNING_TITLES[w.code]),
    ...(checks.length > answer.warnings.length ? [WARNING_TITLES.NOT_US_CURRENCY] : []),
  ];

  return (
    <PageStack roomy>
      {noOne && (
        <Notice tone="warn" title="No one is in the plan" actions={tabButton('people')}>
          Add the people who work and retire on the People tab: the plan’s years run to their planning age.
        </Notice>
      )}
      <AnswerCards
        model={answer.model}
        projection={projection}
        solved={solved}
        confidence={confidence}
        run={run}
        label={`${plan.name} at a glance`}
        onShowAssumed={showAssumed}
      />
      <Flex direction="column" gap="2" aria-label="What the answer assumes" role="group">
        <Text as="p" size="2" color="gray">
          In today’s dollars, after inflation.
        </Text>
        {ssCut && (
          <Flex align="center" gap="3" wrap="wrap">
            <Text size="2">
              Social Security reduced {ssCut.percent}% from {ssCut.from_year}
            </Text>
            <Button size="1" variant="ghost" onClick={() => openTab('assumptions')}>
              Change on Assumptions
            </Button>
          </Flex>
        )}
        {noStateTax && (
          <Flex align="center" gap="3" wrap="wrap">
            <Text size="2">Federal tax only — no state tax set</Text>
            <Button size="1" variant="ghost" onClick={() => openTab('assumptions')}>
              Set a state rate
            </Button>
          </Flex>
        )}
      </Flex>
      <ThingsToCheck checks={checks} titles={checkTitles} />
      <AssumedForYou items={assumed} open={assumedOpen} onOpenChange={setAssumedOpen} openTab={openTab} anchor={assumedRef} />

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

      {!noOne && <RetirementSimulationSection model={answer.model} plan={plan} base={base} years={projection.years} run={run} />}
      <BurnDownChart years={projection.years} markers={markers} />
      <IncomeSpendingChart years={projection.years} />
      {yearView === 'years' ? (
        <YearTable model={answer.model} projection={projection} planName={plan.name} today={today} view={yearView} onView={setYearView} />
      ) : (
        <TaxTable model={answer.model} projection={projection} planName={plan.name} today={today} view={yearView} onView={setYearView} />
      )}

      <Notice tone="info" title="Assumptions & method" actions={tabButton('assumptions', 'See the assumptions')}>
        Returns: {returnSetLabel(settings.return_set)}. Inflation {percentText(settings.inflation_percent)} a year,{' '}
        {settings.tax_mode === 'federal'
          ? `the federal tax brackets with required distributions${settings.state_tax_percent > 0 ? ` and a ${percentText(settings.state_tax_percent)} state tax` : ''},`
          : 'flat tax rates,'}{' '}
        and withdrawals {settings.withdrawal_order === 'conventional' ? 'from cash and taxable accounts first, Roth and HSA last' : 'from every account by its balance'}. Every figure is in
        today’s dollars, after inflation, rounded to whole dollars.
      </Notice>
    </PageStack>
  );
};

export default RetirementOverview;
