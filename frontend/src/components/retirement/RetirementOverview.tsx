import React, { useCallback, useId, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { Box, Button, Card, DropdownMenu, Flex, IconButton, SegmentedControl, Select, Table, Text, VisuallyHidden } from '@radix-ui/themes';
import { Collapsible } from 'radix-ui';
import { ChevronDown, Columns3 } from 'lucide-react';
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
import { TONE_TEXT } from '../displayTones';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import Notice from '../Notice';
import PageLoader from '../PageLoader';
import SectionCard from '../SectionCard';
import KeyValueList from '../KeyValueList';
import { Money } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import TrendChart from '../reports/TrendChart';
import ChartFigure from '../ChartFigure';
import ExportCsvButton from '../reports/ExportCsvButton';
import { useRetirementModelQuery } from '../../hooks/queries/retirement';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { centsToAmount } from '../../utils/currency';
import { csvOf, fileNamePart, type CsvColumn } from '../../utils/reportCsv';
import { readStoredJson, writeStoredJson } from '../../utils/storage';
import { BurnDownChart, IncomeSpendingChart, balanceSeries, type YearMarker } from './RetirementCharts';
import { useRetirementConfidence, useRetirementProjection, useRetirementSimulation, useRetirementSolved, type RetirementSolved, type WorkerAnswer } from './useRetirementProjection';
import RetirementSimulationSection, { chanceText } from './RetirementSimulation';
import RetirementYearFlow from './RetirementYearFlow';
import RetirementSetupGuide from './RetirementSetupGuide';
import RetirementGlossary from './RetirementGlossary';
import ScenarioComparisonTable from './ScenarioComparisonTable';
import { RetryButton, WORKER_FAILED_TEXT } from './WorkerFailure';
import { scenarioChanges } from './scenarioChanges';
import { DOLLAR_BASES, byYearInDollars, dollarsFileTag, dollarsNote, dollarsText, planStartYear, yearsInDollars, type DollarBasis } from './retirementDollars';
import { TREATMENT_SHORT, addMonthsToDay, ageText, csvWholeAmount, lastSurvivor, monthYear, namesText, percentText, projectedMoney, returnSetLabel } from './retirementText';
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

/** A line of a note in a colour of its own: the plan as set, red when it falls short. */
interface ToneLine {
  text: string;
  tone: 'green' | 'red';
}

/** A note of a few lines, each under the last (the age, the condition, the steady-returns answer); empty ones left out. */
const Lines: React.FC<{ lines: readonly (string | ToneLine | null | undefined)[] }> = ({ lines }) => (
  <>
    {lines
      .filter((line): line is string | ToneLine => Boolean(line))
      .map((line) =>
        typeof line === 'string' ? (
          <Box as="span" display="block" key={line}>
            {line}
          </Box>
        ) : (
          <Box as="span" display="block" key={line.text} className={TONE_TEXT[line.tone]}>
            {line.text}
          </Box>
        ),
      )}
  </>
);

/**
 * Whether the plan as set meets the target confidence: the paths it lasts in against the paths
 * needed, counted as the solver counts them (a share times 100 isn't exact: 0.57 * 100 is
 * 56.99…, which would call a plan that meets 57% short of it).
 */
export function meetsTarget(successRate: number, paths: number, target: number): boolean {
  if (paths <= 0) return successRate * 100 >= target - 1e-9;
  const needed = Math.max(1, Math.ceil((target / 100) * paths - 1e-9));
  return Math.round(successRate * paths) >= needed;
}

/**
 * The share of the paths a plan lasts in, said so it agrees with the target: a share short of it
 * that would round up to it ("85%, short of 85%") gets a decimal, never more than it has.
 */
export function shareText(successRate: number, holds: boolean, target: number): string {
  const percent = successRate * 100;
  if (!holds && Math.round(percent) >= target) return `${(Math.floor(percent * 10) / 10).toFixed(1)}%`;
  return chanceText(successRate);
}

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
  /**
   * The answers whose worker failed, each with its retry: the card says so and offers it, rather
   * than "Working it out…" for ever.
   */
  failures?: AnswerFailures | undefined;
}

/** The answers a card band shows that can fail, each with its retry (a fresh worker). */
export interface AnswerFailures {
  solve?: () => void;
  confidence?: () => void;
  simulate?: () => void;
}

/** The retries of the answers whose worker failed. */
type Retryable = Pick<WorkerAnswer<unknown>, 'status' | 'retry'>;
export const failuresOf = (states: { solve: Retryable; confidence: Retryable; simulate: Retryable }): AnswerFailures => ({
  ...(states.solve.status === 'failed' ? { solve: states.solve.retry } : {}),
  ...(states.confidence.status === 'failed' ? { confidence: states.confidence.retry } : {}),
  ...(states.simulate.status === 'failed' ? { simulate: states.simulate.retry } : {}),
});

/**
 * The plan's answers. The earliest retirement leads at the plan's target confidence (the market
 * paths), with the steady-returns date under it; never the steady date alone while the confidence
 * answer is worked out. Then whether it lasts (the share of the paths, the steady answer under
 * it), what it supports at the confidence and at steady returns, and what is left.
 */
export const AnswerCards: React.FC<AnswerCardsProps> = ({ model, projection, solved, confidence, run, surface = 'navy', label, onShowAssumed, failures = {} }) => {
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
  /**
   * A person's planned age and how the plan as set does with it (everyone at their planned ages):
   * the share of the market paths that last against the target, or at steady returns when it
   * wasn't simulated. Beside the earliest age, it says whether the age they set holds.
   */
  const plannedLine = (personUuid: string): ToneLine | null => {
    const planned = model.people.find((p) => p.uuid === personUuid)?.retirement_age_months ?? null;
    if (planned === null || confidence === null) return null;
    const asPlanned = `As planned, at ${ageText(planned)}`;
    if (simulated && confidence.success_rate !== null) {
      const holds = meetsTarget(confidence.success_rate, confidence.paths, target);
      const share = `${asPlanned}: the plan as set lasts in ${shareText(confidence.success_rate, holds, target)} of market paths`;
      return { text: holds ? share : `${share}, short of ${target}%`, tone: holds ? 'green' : 'red' };
    }
    return summary.success ? { text: `${asPlanned}: the plan as set lasts at steady returns`, tone: 'green' } : { text: `${asPlanned}: the plan as set runs short at steady returns`, tone: 'red' };
  };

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
      {confidence === null && failures.confidence ? (
        <Stat label="Earliest retirement" value={WORKER_FAILED_TEXT} note={`at ${target}% confidence: the solve stopped before it answered`} noteTone="red">
          <RetryButton onRetry={failures.confidence} what="the earliest retirement" />
        </Stat>
      ) : confidence === null ? (
        <Stat label="Earliest retirement" value="Working it out…" note={`at ${target}% confidence, over the market paths`} />
      ) : (
        <>
          {confidence.earliest.map((answer) => {
            const cardLabel = retiresLabel(nameOf(answer.person_uuid), false, basisText);
            const condition = earliestFor(working.filter((u) => u !== answer.person_uuid).map(nameOf));
            const steady = confidence.steady.earliest.find((e) => e.person_uuid === answer.person_uuid);
            if (answer.date === null || answer.age_months === null) {
              return noDate(cardLabel, <Lines lines={[plannedLine(answer.person_uuid), condition, fallback, steadyLine(steady?.date) ?? 'the plan doesn’t hold even at 75']} />);
            }
            return (
              <Stat
                key={answer.person_uuid}
                label={cardLabel}
                value={monthYear(answer.date)}
                note={<Lines lines={[`at ${ageText(answer.age_months)}`, plannedLine(answer.person_uuid), condition, fallback, steadyLine(steady?.date)]} />}
              />
            );
          })}
          {jointCard()}
        </>
      )}
      <Stat
        label={survivor ? `Lasts to ${survivor.name}’s ${survivor.age}` : 'Lasts the plan'}
        {...(confidence === null && !failures.confidence
          ? { value: '…', note: `At steady returns: ${summary.success ? 'yes, ' : ''}${steadySummary}` }
          : confidence !== null && confidence.basis === 'simulation' && confidence.success_rate !== null
            ? {
                value: `${shareText(confidence.success_rate, meetsTarget(confidence.success_rate, confidence.paths, target), target)} of market paths`,
                tone: meetsTarget(confidence.success_rate, confidence.paths, target) ? ('green' as const) : ('red' as const),
                note: `At steady returns: ${summary.success ? 'yes, ' : ''}${steadySummary}`,
              }
            : { value: summary.success ? 'Yes' : 'No', tone: summary.success ? ('green' as const) : ('red' as const), note: `at steady returns: ${steadySummary}` })}
      />
      <Stat
        label={`Spending supported at ${target}% confidence`}
        value={run === null ? (failures.simulate ? '—' : '…') : run.confidence_spending === null ? '—' : spendingValue(run.confidence_spending)}
        {...(run === null && failures.simulate ? { noteTone: 'red' as const } : {})}
        note={
          run === null
            ? failures.simulate
              ? 'the market simulation stopped before it answered'
              : 'running the market paths'
            : run.confidence_spending === null
              ? 'not worked out for this plan'
              : !run.confidence_spending.achievable
                ? `not even no spending holds in ${target}% of markets`
                : `a month${run.confidence_spending.year === null ? '' : ` in ${run.confidence_spending.year}`}, ${SPENDING_SCOPE_TEXT[run.confidence_spending.scope]}`
        }
      >
        {run === null && failures.simulate && <RetryButton onRetry={failures.simulate} what="the market simulation" />}
      </Stat>
      <Stat
        label="Spending supported at steady returns"
        value={solved === null ? (failures.solve ? '—' : '…') : spendingValue(solved.sustainable)}
        {...(solved === null && failures.solve ? { noteTone: 'red' as const } : {})}
        note={
          solved === null
            ? failures.solve
              ? 'the solve stopped before it answered'
              : ''
            : !solved.sustainable.achievable
              ? 'not even with no spending'
              : `a month${solved.sustainable.year === null ? '' : ` in ${solved.sustainable.year}`}, ${SPENDING_SCOPE_TEXT[solved.sustainable.scope]}`
        }
      >
        {solved === null && failures.solve && <RetryButton onRetry={failures.solve} what="the spending supported" />}
      </Stat>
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
 * The year-by-year CSV: lines that say what it is first (the plan, the day, the dollars every
 * amount is in, rounded to whole units; the legend and the scope), then the table, the in-plan
 * people's ages after the year (empty once a person has died). Every treatment's balance and
 * withdrawals are columns of it, whichever the page's table shows.
 */
export function yearCsvText(model: RetirementModel, planName: string, today: string, projection: RetirementProjection, basis: DollarBasis = 'today'): string {
  const csvColumns: CsvColumn<ProjectionYear>[] = [
    CSV_COLUMNS[0] as CsvColumn<ProjectionYear>,
    ...agedPeople(model, projection.years).map((p) => ({ name: `age_${fileNamePart(p.name).replace(/-/g, '_')}`, value: (y: ProjectionYear) => livingAge(y, p.uuid) })),
    ...CSV_COLUMNS.slice(1),
  ];
  const dollars =
    basis === 'today'
      ? 'All amounts are in today’s dollars (after inflation), rounded to whole units; an age is empty after a death.'
      : `All amounts are in future dollars (each year’s own, at ${percentText(model.settings.inflation_percent)} inflation a year from ${planStartYear(model)}), rounded to whole units; an age is empty after a death.`;
  const lines = [`Retirement plan: ${planName}, projected on ${today}`, dollars, DISCLOSURE_TEXT, SCOPE_TEXT].map((line) => escapeCsvValue(line));
  return `${lines.join('\n')}\n\n${csvOf(csvColumns, yearsInDollars(projection.years, model, basis))}`;
}

/** The CSV's file name: the plan, the household's day, and the dollars it is in. */
export const yearCsvFileName = (planName: string, today: string, basis: DollarBasis = 'today'): string => `retirement-${fileNamePart(planName)}-${today}-${dollarsFileTag(basis)}.csv`;

type YearView = 'years' | 'taxes';

interface TableProps {
  model: RetirementModel;
  projection: RetirementProjection;
  /** The years shown: the projection's, in the dollars chosen. */
  years: readonly ProjectionYear[];
  basis: DollarBasis;
  planName: string;
  today: string;
  view: YearView;
  onView: (view: YearView) => void;
}

const yearCsv = ({ model, planName, today, projection, basis }: Pick<TableProps, 'model' | 'planName' | 'today' | 'projection' | 'basis'>) => (
  <ExportCsvButton files={[{ label: 'Year by year', fileName: yearCsvFileName(planName, today, basis), build: () => yearCsvText(model, planName, today, projection, basis) }]} />
);

/**
 * The Year column stays put while the rest of a wide table scrolls sideways under it (a phone
 * shows Balance without losing which year it is): opaque, the card's own colour, above the cells.
 */
export const STICKY_YEAR_HEAD = 'sticky left-0 z-[1] bg-[var(--color-panel-solid)] [background-image:linear-gradient(var(--surface-subtle),var(--surface-subtle))]';
export const STICKY_YEAR_CELL = 'sticky left-0 z-[1] bg-[var(--color-panel-solid)]';

/** A column the year table can add: one tax treatment's balance or withdrawals (the projection's figures are by treatment, not by account). */
export interface YearExtraColumn {
  key: string;
  label: string;
  cents: (y: ProjectionYear) => number;
}

/** The columns the year table offers to add: each treatment's balance and withdrawals, for the treatments that have any. */
export function yearExtraColumns(years: readonly ProjectionYear[]): YearExtraColumn[] {
  return [
    ...MODEL_TAX_TREATMENTS.filter((t) => years.some((y) => y.balances[t] !== 0)).map((t) => ({ key: `balance_${t}`, label: `Balance: ${TREATMENT_SHORT[t]}`, cents: (y: ProjectionYear) => y.balances[t] })),
    ...MODEL_TAX_TREATMENTS.filter((t) => years.some((y) => y.withdrawals[t] > 0)).map((t) => ({ key: `withdrawn_${t}`, label: `Withdrawn: ${TREATMENT_SHORT[t]}`, cents: (y: ProjectionYear) => y.withdrawals[t] })),
  ];
}

/** Where the year table's added columns are kept for the tab: a view's choice, not the plan's. */
const COLUMNS_KEY = 'retirement.yearColumns';

/** The column picker: a menu of checkboxes, one a column, that stays open while columns are chosen. */
const ColumnPicker: React.FC<{ options: readonly YearExtraColumn[]; chosen: readonly string[]; onChosen: (keys: string[]) => void }> = ({ options, chosen, onChosen }) =>
  options.length === 0 ? null : (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        <Button size="1" variant="soft" color="gray">
          <Columns3 size={14} aria-hidden="true" />
          Columns{chosen.length > 0 ? ` (+${chosen.length})` : ''}
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content size="1" aria-label="Columns to add">
        <DropdownMenu.Label>By tax treatment</DropdownMenu.Label>
        {options.map((option) => (
          <DropdownMenu.CheckboxItem
            key={option.key}
            checked={chosen.includes(option.key)}
            onCheckedChange={(on) => onChosen(on ? [...chosen, option.key] : chosen.filter((k) => k !== option.key))}
            onSelect={(event) => event.preventDefault()}
          >
            {option.label}
          </DropdownMenu.CheckboxItem>
        ))}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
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
  const { model, years, basis, view, onView } = props;
  const flat = model.settings.tax_mode === 'flat';
  const dollars = dollarsNote(basis, model.settings.inflation_percent);
  return (
    <TableCard
      title="Taxes by year"
      note={
        flat
          ? `${dollars}. The plan uses flat effective rates, so only the totals are known: choose the federal brackets on the Assumptions tab for the parts.`
          : `${dollars}: federal and state income tax and payroll tax. Early withdrawal is the 10% additional tax on traditional money taken before 59½ (20% on an HSA’s before 65 for other than medical costs), part of the total. The bracket is the federal ordinary-income bracket of the next dollar, not the rate on gains.`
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
          <Table.ColumnHeaderCell className={STICKY_YEAR_HEAD}>Year</Table.ColumnHeaderCell>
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
        {years.map((y) => (
          <TableRow key={y.year}>
            <Table.RowHeaderCell className={STICKY_YEAR_CELL}>{y.year}</Table.RowHeaderCell>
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

/** The year table's own figures, in its order after the ages. */
const YEAR_FIGURES: readonly { label: string; cell: (y: ProjectionYear) => React.ReactNode }[] = [
  { label: 'Income', cell: (y) => <Whole cents={y.income.total_cents} /> },
  { label: 'Spending', cell: (y) => <Whole cents={y.spending.total_cents} /> },
  { label: 'Taxes', cell: (y) => <Whole cents={y.taxes_cents} /> },
  { label: 'Saved', cell: (y) => <Whole cents={y.contributions_cents + y.surplus_cents} /> },
  { label: 'Withdrawn', cell: (y) => <Whole cents={y.withdrawals_total_cents} /> },
  { label: 'Short', cell: (y) => (y.shortfall_cents > 0 ? <Whole cents={y.shortfall_cents} tone="negative" /> : '—') },
];

/** The year, with "N months" under a part year. */
const YearHeading: React.FC<{ y: ProjectionYear }> = ({ y }) => (
  <>
    {y.year}
    {y.months < 12 && (
      <Text as="div" color="gray" className={SMALL_TEXT}>
        {y.months} months
      </Text>
    )}
  </>
);

interface YearTableProps extends TableProps {
  /** The treatments' columns chosen to add, by key. */
  chosen: readonly string[];
  onChosen: (keys: string[]) => void;
}

/** A phone: the year and its balance, each year opening to its other figures (a 900px table is many swipes wide there). */
const NARROW_TABLE = '(max-width: 519px)';

const YearTable: React.FC<YearTableProps> = (props) => {
  const { model, years, basis, view, onView, chosen, onChosen } = props;
  const narrow = useMediaQuery(NARROW_TABLE);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const baseId = useId();
  const aged = agedPeople(model, years);
  const agesLabel = aged.length > 0 ? aged.map((p) => p.name).join(' / ') : 'Ages';
  const options = yearExtraColumns(years);
  const extra = options.filter((o) => chosen.includes(o.key));
  const actions = (
    <Flex gap="3" align="center" wrap="wrap">
      <ViewPicker view={view} onView={onView} />
      <ColumnPicker options={options} chosen={chosen} onChosen={onChosen} />
      {yearCsv(props)}
    </Flex>
  );
  const note = `${dollarsNote(basis, model.settings.inflation_percent)}, at steady returns`;
  if (narrow) {
    const toggle = (year: number) =>
      setOpen((was) => {
        const next = new Set(was);
        if (next.has(year)) next.delete(year);
        else next.add(year);
        return next;
      });
    return (
      <TableCard title="Year by year" note={note} minWidth="0px" actions={actions}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Year</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Balance</MoneyHeaderCell>
            <Table.ColumnHeaderCell width="1%">
              <VisuallyHidden>Details</VisuallyHidden>
            </Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {years.map((y) => {
            const shown = open.has(y.year);
            const detailsId = `${baseId}-${y.year}`;
            return (
              <React.Fragment key={y.year}>
                <TableRow>
                  <Table.RowHeaderCell>
                    <YearHeading y={y} />
                  </Table.RowHeaderCell>
                  <MoneyCell>
                    <Whole cents={y.total_balance_cents} />
                  </MoneyCell>
                  <Table.Cell justify="end">
                    <IconButton size="1" variant="ghost" color="gray" aria-expanded={shown} aria-controls={detailsId} aria-label={`${shown ? 'Hide' : 'Show'} ${y.year}’s figures`} onClick={() => toggle(y.year)}>
                      <ChevronDown size={15} aria-hidden="true" className={shown ? 'rotate-180 transition-transform' : 'transition-transform'} />
                    </IconButton>
                  </Table.Cell>
                </TableRow>
                <Table.Row id={detailsId} hidden={!shown}>
                  {shown && (
                    <Table.Cell colSpan={3}>
                      <KeyValueList
                        density="compact"
                        items={[
                          { key: 'ages', label: agesLabel, value: aged.map((p) => livingAge(y, p.uuid) ?? '—').join(' / ') },
                          ...YEAR_FIGURES.map((f) => ({ key: f.label, label: f.label, value: f.cell(y) })),
                          ...extra.map((c) => ({ key: c.key, label: c.label, value: <Whole cents={c.cents(y)} /> })),
                        ]}
                      />
                    </Table.Cell>
                  )}
                </Table.Row>
              </React.Fragment>
            );
          })}
        </Table.Body>
      </TableCard>
    );
  }
  return (
    <TableCard title="Year by year" note={note} minWidth={`${900 + extra.length * 120}px`} actions={actions}>
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell className={STICKY_YEAR_HEAD}>Year</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>{agesLabel}</Table.ColumnHeaderCell>
          {YEAR_FIGURES.map((f) => (
            <MoneyHeaderCell key={f.label}>{f.label}</MoneyHeaderCell>
          ))}
          {extra.map((c) => (
            <MoneyHeaderCell key={c.key}>{c.label}</MoneyHeaderCell>
          ))}
          <MoneyHeaderCell>Balance</MoneyHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {years.map((y) => (
          <TableRow key={y.year}>
            <Table.RowHeaderCell className={STICKY_YEAR_CELL}>
              <YearHeading y={y} />
            </Table.RowHeaderCell>
            <Table.Cell>{aged.map((p) => livingAge(y, p.uuid) ?? '—').join(' / ')}</Table.Cell>
            {YEAR_FIGURES.map((f) => (
              <MoneyCell key={f.label}>{f.cell(y)}</MoneyCell>
            ))}
            {extra.map((c) => (
              <MoneyCell key={c.key}>
                <Whole cents={c.cents(y)} />
              </MoneyCell>
            ))}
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
const Comparison: React.FC<{ planUuid: string; planName: string; otherName: string; years: readonly ProjectionYear[]; basis: DollarBasis }> = ({ planUuid, planName, otherName, years, basis }) => {
  const { data, isError, refetch } = useRetirementModelQuery(planUuid);
  const model = data && data.plan.uuid === planUuid ? data.model : undefined;
  const other = useRetirementProjection(model);
  const solved = useRetirementSolved(model);
  const confidence = useRetirementConfidence(model);
  const run = useRetirementSimulation(model);
  if (isError && !model) {
    return (
      <Notice tone="danger" title={`Couldn’t load ${otherName}`} actions={<RetryButton onRetry={() => void refetch()} what={otherName} size="2" />}>
        The server didn’t answer, or failed to.
      </Notice>
    );
  }
  if (!model || !other) return <PageLoader label={`Working out ${otherName}…`} />;
  const otherYears = yearsInDollars(other.years, model, basis);
  const mine = balanceSeries(years);
  const theirs = balanceSeries(otherYears);
  const rows = comparedBalances(years, otherYears);
  const lastMine = years[years.length - 1];
  const lastTheirs = otherYears[otherYears.length - 1];
  return (
    <PageStack>
      <Text as="p" weight="bold">
        Compared with {otherName}
      </Text>
      <AnswerCards
        model={model}
        projection={other}
        solved={solved.value}
        confidence={confidence.value}
        run={run.value}
        failures={failuresOf({ solve: solved, confidence, simulate: run })}
        surface="card"
        label={`${otherName} at a glance`}
      />
      <ChartFigure
        card
        title="Total savings, compared"
        summary={
          lastMine && lastTheirs
            ? `${planName} ends with ${projectedMoney(lastMine.total_balance_cents)} in ${lastMine.year} and ${otherName} with ${projectedMoney(lastTheirs.total_balance_cents)} in ${lastTheirs.year}, in ${dollarsText(basis)} at steady returns.`
            : ''
        }
        note={`In ${dollarsText(basis)}${basis === 'future' ? ' (each at its plan’s inflation)' : ''} · solid: ${planName} · dashed: ${otherName}`}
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
  ROTH_BASIS_MISSING: 'Roth money taken with no basis recorded',
  ROTH_UNTAGGED: 'Transactions with no tax source',
};

/** The warnings an account's own page fixes (its Roth basis): their notices link to it. */
const ACCOUNT_PAGE_WARNINGS: ReadonlySet<RetirementModelWarning['code']> = new Set(['ROTH_BASIS_MISSING', 'ROTH_UNTAGGED']);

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
/** The Overview's view choices the address keeps (shareable, a reload keeps them): `?compare=`, `?years=taxes`, `?dollars=future`. */
const COMPARE_PARAM = 'compare';
const YEARS_PARAM = 'years';
const DOLLARS_PARAM = 'dollars';

/** A choice kept in the address, its default left out; replacing the entry, the other parameters kept. */
function useParamChoice<T extends string>(name: string, fallback: T, allowed: readonly T[]): [T, (next: T) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get(name);
  const value = raw !== null && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
  const set = useCallback(
    (next: T) =>
      setParams(
        (previous) => {
          const out = new URLSearchParams(previous);
          if (next === fallback) out.delete(name);
          else out.set(name, next);
          return out;
        },
        { replace: true },
      ),
    [setParams, name, fallback],
  );
  return [value, set];
}

const YEAR_VIEWS: readonly YearView[] = ['years', 'taxes'];

/** What a scenario changes from its base, at the top of its Overview: each row of its own and the settings it sets. */
const ScenarioSummary: React.FC<RetirementTabProps> = ({ answer, plan, base }) => {
  const lines = scenarioChanges(answer, plan);
  return (
    <SectionCard title="What this scenario changes" description={`From the base plan, ${base.name}. Everything else follows the base.`} padded>
      {lines.length === 0 ? (
        <Text as="p" size="2" color="gray">
          Nothing yet: this scenario is the base plan as it is. Change a figure on any tab to try another choice.
        </Text>
      ) : (
        <KeyValueList density="compact" labels="whole" items={lines.map((line, at) => ({ key: `${line.what}-${at}`, label: line.what, value: line.changes.join(', ') }))} />
      )}
    </SectionCard>
  );
};

const RetirementOverview: React.FC<RetirementTabProps> = (props) => {
  const { answer, plan, base, scenarios, projection, today, openTab, isScenario } = props;
  const solved = useRetirementSolved(answer.model);
  const confidence = useRetirementConfidence(answer.model);
  const run = useRetirementSimulation(answer.model);
  const others = [base, ...scenarios].filter((p) => p.uuid !== plan.uuid);
  const [compareWith, setCompareWith] = useParamChoice<string>(COMPARE_PARAM, NONE, [NONE, ...others.map((p) => p.uuid)]);
  const [yearView, setYearView] = useParamChoice<YearView>(YEARS_PARAM, 'years', YEAR_VIEWS);
  const [basis, setBasis] = useParamChoice<DollarBasis>(DOLLARS_PARAM, 'today', DOLLAR_BASES);
  const [columns, setColumnsState] = useState<string[]>(() => readStoredJson<string[]>('session', COLUMNS_KEY, []));
  const setColumns = (keys: string[]) => {
    setColumnsState(keys);
    writeStoredJson('session', COLUMNS_KEY, keys);
  };
  const [allScenarios, setAllScenarios] = useState(false);
  const [assumedOpen, setAssumedOpen] = useState(false);
  const assumedRef = useRef<HTMLDivElement>(null);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const glossaryRef = useRef<HTMLDivElement>(null);
  const compared = others.find((p) => p.uuid === compareWith);
  const years = useMemo(() => yearsInDollars(projection.years, answer.model, basis), [projection.years, answer.model, basis]);
  const bands = useMemo(() => (run.value ? byYearInDollars(run.value.bands, answer.model, basis) : undefined), [run.value, answer.model, basis]);
  const chartDollars = dollarsNote(basis, answer.model.settings.inflation_percent);
  const dollarsLabelId = useId();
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
  const showGlossary = () => {
    setGlossaryOpen(true);
    glossaryRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    glossaryRef.current?.focus({ preventScroll: true });
  };
  const failures = failuresOf({ solve: solved, confidence, simulate: run });
  const tabButton = (tab: RetirementTab, words = `Go to ${TAB_NAMES[tab]}`) => (
    <Button size="2" variant="soft" onClick={() => openTab(tab)}>
      {words}
    </Button>
  );

  // The things to check, after the answers: each warning with the tab that fixes it.
  const checks: React.ReactNode[] = answer.warnings.map((warning) => {
    const tab = warningTab(warning);
    const accountPage =
      ACCOUNT_PAGE_WARNINGS.has(warning.code) && warning.account_uuid ? (
        <Button size="2" variant="soft" asChild>
          <RouterLink to={`/accounts/${warning.account_uuid}`}>Open the account</RouterLink>
        </Button>
      ) : null;
    return (
      <Notice
        key={`${warning.code}-${warning.account_uuid ?? ''}-${warning.cash_flow_uuid ?? ''}-${warning.person_uuid ?? ''}`}
        tone="warn"
        title={WARNING_TITLES[warning.code]}
        {...(accountPage ? { actions: accountPage } : tab ? { actions: tabButton(tab) } : {})}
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
      <RetirementSetupGuide key={plan.uuid} answer={answer} planUuid={plan.uuid} openTab={openTab} />
      {noOne && (
        <Notice tone="warn" title="No one is in the plan" actions={tabButton('people')}>
          Add the people who work and retire on the People tab: the plan’s years run to their planning age.
        </Notice>
      )}
      <AnswerCards
        model={answer.model}
        projection={projection}
        solved={solved.value}
        confidence={confidence.value}
        run={run.value}
        failures={failures}
        label={`${plan.name} at a glance`}
        onShowAssumed={showAssumed}
      />
      <Flex direction="column" gap="2" aria-label="What the answer assumes" role="group">
        <Flex align="center" gap="3" wrap="wrap">
          <Text as="p" size="2" color="gray">
            {basis === 'today' ? 'In today’s dollars, after inflation.' : 'These answers are in today’s dollars, after inflation; the charts and the table below are in future dollars.'}
          </Text>
          <Button size="1" variant="ghost" onClick={showGlossary} aria-expanded={glossaryOpen}>
            What these mean
          </Button>
        </Flex>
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
      {isScenario && <ScenarioSummary {...props} />}
      <ThingsToCheck checks={checks} titles={checkTitles} />
      <AssumedForYou items={assumed} open={assumedOpen} onOpenChange={setAssumedOpen} openTab={openTab} anchor={assumedRef} />
      <RetirementGlossary target={settings.simulation.target_success_percent} open={glossaryOpen} onOpenChange={setGlossaryOpen} anchor={glossaryRef} />

      {others.length > 0 && (
        <Flex align="center" gap="3" wrap="wrap">
          <Text size="2" color="gray">
            Compare with
          </Text>
          <Select.Root value={compared ? compared.uuid : NONE} onValueChange={setCompareWith} size="2">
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
          {scenarios.length > 0 && (
            <Button size="2" variant="soft" color="gray" aria-expanded={allScenarios} onClick={() => setAllScenarios((open) => !open)}>
              {allScenarios ? 'Hide the comparison of all scenarios' : 'Compare all scenarios'}
            </Button>
          )}
        </Flex>
      )}
      {allScenarios && (
        <ScenarioComparisonTable
          base={base}
          scenarios={scenarios}
          shownUuid={plan.uuid}
          shown={{ answer, projection, solved, confidence, run }}
          target={settings.simulation.target_success_percent}
        />
      )}
      {compared && <Comparison planUuid={compared.uuid} planName={plan.name} otherName={compared.name} years={years} basis={basis} />}

      <Flex align="center" gap="3" wrap="wrap">
        <Text size="2" color="gray" id={dollarsLabelId}>
          Charts and table in
        </Text>
        <SegmentedControl.Root value={basis} onValueChange={(value) => setBasis(value as DollarBasis)} size="1" aria-labelledby={dollarsLabelId}>
          <SegmentedControl.Item value="today">Today’s dollars</SegmentedControl.Item>
          <SegmentedControl.Item value="future">Future dollars</SegmentedControl.Item>
        </SegmentedControl.Root>
      </Flex>
      {!noOne && (
        <RetirementSimulationSection
          model={answer.model}
          plan={plan}
          base={base}
          years={years}
          run={run.value}
          onRetry={run.status === 'failed' ? run.retry : undefined}
          bands={bands}
          dollars={dollarsText(basis)}
        />
      )}
      <BurnDownChart years={years} markers={markers} dollars={chartDollars} />
      <IncomeSpendingChart years={years} dollars={chartDollars} />
      <RetirementYearFlow years={years} note={chartDollars} />
      {yearView === 'years' ? (
        <YearTable
          model={answer.model}
          projection={projection}
          years={years}
          basis={basis}
          planName={plan.name}
          today={today}
          view={yearView}
          onView={setYearView}
          chosen={columns}
          onChosen={setColumns}
        />
      ) : (
        <TaxTable model={answer.model} projection={projection} years={years} basis={basis} planName={plan.name} today={today} view={yearView} onView={setYearView} />
      )}

      <Notice tone="info" title="Assumptions & method" actions={tabButton('assumptions', 'See the assumptions')}>
        Returns: {returnSetLabel(settings.return_set)}. Inflation {percentText(settings.inflation_percent)} a year,{' '}
        {settings.tax_mode === 'federal'
          ? `the federal tax brackets with required distributions${settings.state_tax_percent > 0 ? ` and a ${percentText(settings.state_tax_percent)} state tax` : ''},`
          : 'flat tax rates,'}{' '}
        and withdrawals {settings.withdrawal_order === 'conventional' ? 'from cash and taxable accounts first, Roth and HSA last' : 'from every account by its balance'}.{' '}
        {basis === 'today'
          ? 'Every figure is in today’s dollars, after inflation, rounded to whole dollars.'
          : 'The answers are in today’s dollars, after inflation; the charts and the table in future dollars, each year’s own at the plan’s inflation. Rounded to whole dollars.'}
      </Notice>
    </PageStack>
  );
};

export default RetirementOverview;
