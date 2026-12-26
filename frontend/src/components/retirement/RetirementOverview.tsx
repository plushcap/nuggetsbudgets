import React, { useCallback, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, Card, DropdownMenu, Flex, Grid, IconButton, SegmentedControl, Select, Table, Text, VisuallyHidden } from '@radix-ui/themes';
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
  type RetirementModel,
  type RetirementProjection,
  joinNames,
} from '@nuggets/shared';
import TableCard, { MoneyCell, MoneyHeaderCell, TableRow } from '../TableCard';
import Notice, { NoticeLink } from '../Notice';
import PageLoader from '../PageLoader';
import KeyValueList from '../KeyValueList';
import { Money } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { SMALL_TEXT } from '../templateStyles';
import TrendChart from '../reports/TrendChart';
import ChartFigure from '../ChartFigure';
import ExportCsvButton from '../reports/ExportCsvButton';
import { useHouseholdName, useRetirementModelQuery } from '../../hooks/queries/retirement';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { centsToAmount } from '../../utils/currency';
import { csvOf, fileNamePart, type CsvColumn } from '../../utils/reportCsv';
import { readStoredJson, writeStoredJson } from '../../utils/storage';
import { BurnDownChart, IncomeSpendingChart, balanceSeries, type YearMarker } from './RetirementCharts';
import { useRetirementProjection, useRetirementSimulation, useRetirementSolved, useRetirementConfidence, useRetirementWays } from './useRetirementProjection';
import { SimulationFanChart, SimulationMethod } from './RetirementSimulation';
import StockGrantsAnswer from './StockGrantsAnswer';
import RetirementGlossary from './RetirementGlossary';
import ScenarioComparisonTable from './ScenarioComparisonTable';
import { RetryButton } from './WorkerFailure';
import { DOLLAR_BASES, byYearInDollars, dollarsFileTag, dollarsNote, dollarsText, planStartYear, type DollarBasis } from './retirementDollars';
import { TREATMENT_SHORT, addMonthsToDay, csvWholeAmount, percentText, projectedMoney } from './retirementText';
import { firstRetiredYear, keyYears, planHolds, tabWords, thingsToCheck } from './overviewFigures';
import { OverviewBand, PlanGapSection, ThingsToCheck, type Way } from './OverviewParts';
import { usePlanChanges } from './planChanges';
import type { RetirementTab, RetirementTabProps } from './types';

const NONE = 'none';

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
        retire.length ? `${joinNames(retire)} ${retire.length > 1 ? 'retire' : 'retires'}` : '',
        claim.length ? `${joinNames(claim)} ${claim.length > 1 ? 'claim' : 'claims'} SS` : '',
        die.length ? `${joinNames(die)} ${die.length > 1 ? 'die' : 'dies'} (what-if)` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    }));
}

/** The year-by-year table's columns, and the CSV's: projected money in whole units of the ledger's currency. */
const money = (cents: (y: ProjectionYear) => number) => (y: ProjectionYear) => csvWholeAmount(cents(y));
const CSV_COLUMNS: CsvColumn<ProjectionYear>[] = [
  { name: 'year', value: (y) => y.year },
  { name: 'months', value: (y) => y.months },
  { name: 'salary', value: money((y) => y.income.salary_cents) },
  { name: 'social_security', value: money((y) => y.income.social_security_cents) },
  { name: 'pension_annuity', value: money((y) => y.income.pension_annuity_cents) },
  { name: 'other_income', value: money((y) => y.income.other_cents) },
  { name: 'stock_vests', value: money((y) => y.income.stock_vests_cents ?? 0) },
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
export function yearCsvText(
  model: RetirementModel,
  planName: string,
  today: string,
  projection: RetirementProjection,
  basis: DollarBasis = 'today',
  /** A person's whole name (the page's model calls them by first name): the age columns are named by it. */
  nameOf: (uuid: string, fallback: string) => string = (_uuid, fallback) => fallback,
): string {
  const csvColumns: CsvColumn<ProjectionYear>[] = [
    CSV_COLUMNS[0] as CsvColumn<ProjectionYear>,
    ...agedPeople(model, projection.years).map((p) => ({ name: `age_${fileNamePart(nameOf(p.uuid, p.name)).replace(/-/g, '_')}`, value: (y: ProjectionYear) => livingAge(y, p.uuid) })),
    ...CSV_COLUMNS.slice(1),
  ];
  const dollars =
    basis === 'today'
      ? 'All amounts are in today’s dollars (after inflation), rounded to whole units; an age is empty after a death.'
      : `All amounts are in future dollars (each year’s own, at ${percentText(model.settings.inflation_percent)} inflation a year from ${planStartYear(model)}), rounded to whole units; an age is empty after a death.`;
  const lines = [`Retirement plan: ${planName}, projected on ${today}`, dollars, DISCLOSURE_TEXT, SCOPE_TEXT].map((line) => escapeCsvValue(line));
  return `${lines.join('\n')}\n\n${csvOf(csvColumns, byYearInDollars(projection.years, model, basis))}`;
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
  /** A person's whole name, for the CSV's age columns. */
  nameOf?: (uuid: string, fallback: string) => string;
}

const yearCsv = ({ model, planName, today, projection, basis, nameOf }: Pick<TableProps, 'model' | 'planName' | 'today' | 'projection' | 'basis' | 'nameOf'>) => (
  <ExportCsvButton files={[{ label: 'Year by year', fileName: yearCsvFileName(planName, today, basis), build: () => yearCsvText(model, planName, today, projection, basis, nameOf) }]} />
);

/**
 * The Year column stays put while the rest of a wide table scrolls sideways under it (a phone
 * shows Balance without losing which year it is): opaque, the card's own colour, above the cells.
 */
export const STICKY_YEAR_HEAD = 'sticky left-0 z-[1] bg-[var(--color-panel-solid)]';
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
      description={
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
  { label: 'Withdrawals', cell: (y) => (y.withdrawals_total_cents > 0 ? <Whole cents={y.withdrawals_total_cents} /> : '—') },
];
/** The Short column, shown only when a year runs short. */
const SHORT_FIGURE = { label: 'Short', cell: (y: ProjectionYear) => (y.shortfall_cents > 0 ? <Whole cents={y.shortfall_cents} tone="negative" /> : '—') };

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
  const { model, years: allYears, basis, view, onView, chosen, onChosen } = props;
  const narrow = useMediaQuery(NARROW_TABLE);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const baseId = useId();
  const aged = agedPeople(model, allYears);
  const agesLabel = 'Ages';
  const figures = allYears.some((y) => y.shortfall_cents > 0) ? [...YEAR_FIGURES, SHORT_FIGURE] : YEAR_FIGURES;
  // The first year of retirement, tinted: where the table turns from saving to drawing.
  const firstRetired = firstRetiredYear(allYears)?.year;
  const options = yearExtraColumns(allYears);
  const extra = options.filter((o) => chosen.includes(o.key));
  const actions = (
    <Flex gap="3" align="center" wrap="wrap">
      <ViewPicker view={view} onView={onView} />
      <ColumnPicker options={options} chosen={chosen} onChosen={onChosen} />
      {yearCsv(props)}
    </Flex>
  );
  const note = `${dollarsNote(basis, model.settings.inflation_percent)}, at steady returns`;
  // Whose ages the Ages column gives, in its order.
  const description = `${note}.${aged.length > 1 ? ` Ages: ${aged.map((p) => p.name).join(' · ')}.` : ''}`;
  // Five key years first (the start, the last year of work, the first of retirement, the first of
  // Social Security, the first short), then every year on asking.
  const [every, setEvery] = useState(false);
  const key = new Set(keyYears(model, allYears));
  const years = every ? allYears : allYears.filter((y) => key.has(y.year));
  const footer =
    allYears.length > key.size ? (
      <Flex align="center" justify="between" gap="3" wrap="wrap" px="4" py="3">
        <Text size="2" color="gray">
          {every ? `Showing every year, ${allYears.length}` : `Showing ${years.length} of ${allYears.length} years`}
        </Text>
        <Button size="2" variant="ghost" onClick={() => setEvery((was) => !was)} aria-expanded={every}>
          {every ? 'Show the key years' : 'Show every year'}
        </Button>
      </Flex>
    ) : undefined;
  if (narrow) {
    const toggle = (year: number) =>
      setOpen((was) => {
        const next = new Set(was);
        if (next.has(year)) next.delete(year);
        else next.add(year);
        return next;
      });
    return (
      <TableCard title="Year by year" description={description} minWidth="0px" actions={actions} {...(footer ? { footer } : {})}>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Year</Table.ColumnHeaderCell>
            <MoneyHeaderCell>Savings at year end</MoneyHeaderCell>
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
                          { key: 'ages', label: agesLabel, value: aged.map((p) => livingAge(y, p.uuid) ?? '—').join(' · ') },
                          ...figures.map((f) => ({ key: f.label, label: f.label, value: f.cell(y) })),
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
    <TableCard title="Year by year" description={description} minWidth={`${900 + extra.length * 120}px`} actions={actions} {...(footer ? { footer } : {})}>
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell className={STICKY_YEAR_HEAD}>Year</Table.ColumnHeaderCell>
          <Table.ColumnHeaderCell>{agesLabel}</Table.ColumnHeaderCell>
          {figures.map((f) => (
            <MoneyHeaderCell key={f.label}>{f.label}</MoneyHeaderCell>
          ))}
          {extra.map((c) => (
            <MoneyHeaderCell key={c.key}>{c.label}</MoneyHeaderCell>
          ))}
          <MoneyHeaderCell>Savings at year end</MoneyHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {years.map((y) => (
          <TableRow key={y.year} {...(y.year === firstRetired ? { className: 'bg-[var(--surface-subtle)]' } : {})}>
            <Table.RowHeaderCell className={`${STICKY_YEAR_CELL} font-bold`}>
              <YearHeading y={y} />
            </Table.RowHeaderCell>
            <Table.Cell>{aged.map((p) => livingAge(y, p.uuid) ?? '—').join(' · ')}</Table.Cell>
            {figures.map((f) => (
              <MoneyCell key={f.label}>{f.cell(y)}</MoneyCell>
            ))}
            {extra.map((c) => (
              <MoneyCell key={c.key}>
                <Whole cents={c.cents(y)} />
              </MoneyCell>
            ))}
            <MoneyCell className="font-bold">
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

/** A second plan beside the one shown: its four answers, and its total-balance line on one chart with this one's. */
const Comparison: React.FC<{ planUuid: string; planName: string; otherName: string; years: readonly ProjectionYear[]; basis: DollarBasis }> = ({ planUuid, planName, otherName, years, basis }) => {
  const { data, isError, refetch } = useRetirementModelQuery(planUuid);
  const model = data && data.plan.uuid === planUuid ? data.model : undefined;
  const other = useRetirementProjection(model);
  const run = useRetirementSimulation(model);
  const ways = useRetirementWays(model);
  if (isError && !model) {
    return (
      <Notice tone="danger" title={`Couldn’t load ${otherName}`} actions={<RetryButton onRetry={() => void refetch()} what={otherName} size="2" />}>
        The server didn’t answer, or failed to.
      </Notice>
    );
  }
  if (!model || !other) return <PageLoader label={`Working out ${otherName}…`} />;
  const otherYears = byYearInDollars(other.years, model, basis);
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
      <OverviewBand
        model={model}
        run={run.value}
        ways={ways.value}
        failures={{ simulate: run.status === 'failed' ? run.retry : undefined, ways: ways.status === 'failed' ? ways.retry : undefined }}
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
                      Change on {tabWords(item.tab)}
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

/**
 * Overview: the plan's four answers in the band; when the planned ages don't hold, why and the
 * ways to get there; Things to check; one toolbar for the charts (compare with, the dollars,
 * compare all scenarios); the charts; and the years, five key ones first.
 */
const RetirementOverview: React.FC<RetirementTabProps> = (props) => {
  const { answer, plan, base, scenarios, projection, today, isScenario, tabHref, choosePlan, run, ways } = props;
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
  // The all-scenarios table's row for this plan reads these; worked out only while it is open.
  const solved = useRetirementSolved(allScenarios ? answer.model : undefined);
  const confidence = useRetirementConfidence(allScenarios ? answer.model : undefined);
  const [assumedOpen, setAssumedOpen] = useState(false);
  const assumedRef = useRef<HTMLDivElement>(null);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const glossaryRef = useRef<HTMLDivElement>(null);
  const changes = usePlanChanges({ plan, base, isScenario, choosePlan });
  const fullName = useHouseholdName();
  const compared = others.find((p) => p.uuid === compareWith);
  const years = useMemo(() => byYearInDollars(projection.years, answer.model, basis), [projection.years, answer.model, basis]);
  const bands = useMemo(() => (run.value ? byYearInDollars(run.value.bands, answer.model, basis) : undefined), [run.value, answer.model, basis]);
  const chartDollars = dollarsNote(basis, answer.model.settings.inflation_percent);
  const dollarsLabelId = useId();
  const compareLabelId = useId();
  const gapId = useId().replace(/:/g, '');
  const markers = useMemo(() => yearMarkers(answer.model), [answer.model]);
  const assumed = useMemo(() => assumedForYou(answer), [answer]);
  const checks = useMemo(() => thingsToCheck(answer, today), [answer, today]);
  const { settings } = answer.model;
  const target = settings.simulation.target_success_percent;
  const holds = run.value ? planHolds(run.value) : null;
  const noOne = !answer.model.people.some((p) => p.in_plan);
  const showGlossary = () => {
    setGlossaryOpen(true);
    glossaryRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    glossaryRef.current?.focus({ preventScroll: true });
  };

  return (
    <PageStack roomy>
      <Flex direction="column" gap="2">
        <OverviewBand
          model={answer.model}
          run={run.value}
          ways={ways.value}
          failures={{ simulate: run.status === 'failed' ? run.retry : undefined, ways: ways.status === 'failed' ? ways.retry : undefined }}
          label={`${plan.name} at a glance`}
          gapId={gapId}
        />
        <Text as="p" size="2" color="gray">
          {basis === 'today' ? 'In today’s dollars, after inflation.' : 'These answers are in today’s dollars, after inflation; the charts and the table are in future dollars.'} Planned is what you set on People; earliest that
          holds is the soonest the plan holds in {target}% of markets.{' '}
          <NoticeLink size="2" onClick={showGlossary} aria-expanded={glossaryOpen}>
            What these mean
          </NoticeLink>
        </Text>
      </Flex>

      {holds && run.value && !holds.holds && (
        <PlanGapSection
          id={gapId}
          model={answer.model}
          run={run.value}
          holds={holds}
          ways={ways.value}
          waysFailed={ways.status === 'failed' ? ways.retry : undefined}
          busy={changes.busy}
          onTry={(way: Way) => void changes.tryInScenario(way.title, way.change)}
          onTryScenario={() => void changes.tryInScenario('Trying ways to hold', {})}
          onUseEarliest={(way: Way) => void changes.apply(way.change, 'Retirement ages saved to this plan')}
        />
      )}

      <StockGrantsAnswer model={answer.model} run={run} settingsHref={tabHref('work')} />

      <ThingsToCheck items={checks} tabHref={tabHref} />

      <Card size="1">
        <Flex align="center" justify="between" gap="4" wrap="wrap" role="group" aria-label="Chart options">
          <Flex align="center" gap="4" wrap="wrap">
            {others.length > 0 && (
              <Flex align="center" gap="2">
                <Text size="2" color="gray" id={compareLabelId}>
                  Compare with
                </Text>
                <Select.Root value={compared ? compared.uuid : NONE} onValueChange={setCompareWith} size="2">
                  <Select.Trigger aria-labelledby={compareLabelId} />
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
            <Flex align="center" gap="2">
              <Text size="2" color="gray" id={dollarsLabelId}>
                Figures in
              </Text>
              <SegmentedControl.Root value={basis} onValueChange={(value) => setBasis(value as DollarBasis)} size="2" aria-labelledby={dollarsLabelId}>
                <SegmentedControl.Item value="today">Today’s dollars</SegmentedControl.Item>
                <SegmentedControl.Item value="future">Future dollars</SegmentedControl.Item>
              </SegmentedControl.Root>
            </Flex>
          </Flex>
          {scenarios.length > 0 && (
            <NoticeLink size="2" aria-expanded={allScenarios} onClick={() => setAllScenarios((open) => !open)}>
              {allScenarios ? 'Hide the comparison of all scenarios' : 'Compare all scenarios'}
            </NoticeLink>
          )}
        </Flex>
      </Card>
      {allScenarios && <ScenarioComparisonTable base={base} scenarios={scenarios} shownUuid={plan.uuid} shown={{ answer, projection, solved, confidence, run }} target={target} />}
      {compared && <Comparison planUuid={compared.uuid} planName={plan.name} otherName={compared.name} years={years} basis={basis} />}

      {!noOne &&
        (run.value ? (
          <SimulationFanChart run={run.value} years={years} {...(bands ? { bands } : {})} dollars={dollarsText(basis)} title="Total savings" />
        ) : run.status === 'failed' ? (
          <Notice tone="danger" title="Couldn’t run the market simulation" actions={<RetryButton onRetry={run.retry} what="the market simulation" size="2" />}>
            The simulation stopped before it answered. Retry runs it again.
          </Notice>
        ) : (
          <PageLoader label="Running the markets…" />
        ))}
      <Grid columns={{ initial: '1', lg: '2' }} gap="5" align="start">
        <IncomeSpendingChart years={years} dollars={chartDollars} />
        <BurnDownChart years={years} markers={markers} dollars={chartDollars} />
      </Grid>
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
          nameOf={fullName}
          chosen={columns}
          onChosen={setColumns}
        />
      ) : (
        <TaxTable model={answer.model} projection={projection} years={years} basis={basis} planName={plan.name} today={today} view={yearView} onView={setYearView} nameOf={fullName} />
      )}

      {assumed.length > 0 && <AssumedForYou items={assumed} open={assumedOpen} onOpenChange={setAssumedOpen} openTab={props.openTab} anchor={assumedRef} />}
      <RetirementGlossary target={target} open={glossaryOpen} onOpenChange={setGlossaryOpen} anchor={glossaryRef} />
      {!noOne && <SimulationMethod model={answer.model} plan={plan} base={base} />}
    </PageStack>
  );
};

export default RetirementOverview;

