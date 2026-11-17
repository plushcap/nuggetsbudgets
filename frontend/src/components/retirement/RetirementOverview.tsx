import React, { useMemo, useState } from 'react';
import { Button, Flex, SegmentedControl, Select, Table, Text } from '@radix-ui/themes';
import {
  DISCLOSURE_TEXT,
  MODEL_TAX_TREATMENTS,
  fullRetirementAgeMonths,
  personWorks,
  type ProjectionYear,
  type RetirementModel,
  type RetirementModelWarning,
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
  { name: 'tax_mode', value: (y) => y.tax.mode },
  { name: 'filing_status', value: (y) => y.filing_status },
  { name: 'tax_federal_ordinary', value: (y) => csvAmount(centsToAmount(y.tax.federal_ordinary_cents)) },
  { name: 'tax_capital_gains', value: (y) => csvAmount(centsToAmount(y.tax.capital_gains_cents)) },
  { name: 'tax_niit', value: (y) => csvAmount(centsToAmount(y.tax.niit_cents)) },
  { name: 'tax_state', value: (y) => csvAmount(centsToAmount(y.tax.state_cents)) },
  { name: 'tax_payroll', value: (y) => csvAmount(centsToAmount(y.tax.payroll_cents)) },
  { name: 'taxable_social_security', value: (y) => csvAmount(centsToAmount(y.tax.taxable_social_security_cents)) },
  { name: 'agi', value: (y) => csvAmount(centsToAmount(y.tax.agi_cents)) },
  { name: 'taxable_income', value: (y) => csvAmount(centsToAmount(y.tax.taxable_income_cents)) },
  { name: 'marginal_rate_percent', value: (y) => y.tax.marginal_rate_percent ?? '' },
  { name: 'rmd', value: (y) => csvAmount(centsToAmount(y.tax.rmd_cents)) },
  { name: 'capital_gains_income', value: (y) => csvAmount(centsToAmount(y.tax.capital_gains_income_cents)) },
  { name: 'tax_returns', value: (y) => y.tax.returns },
  { name: 'surplus', value: (y) => csvAmount(centsToAmount(y.surplus_cents)) },
  { name: 'withdrawals_total', value: (y) => csvAmount(centsToAmount(y.withdrawals_total_cents)) },
  ...MODEL_TAX_TREATMENTS.map((t) => ({ name: `withdrawals_${t}`, value: (y: ProjectionYear) => csvAmount(centsToAmount(y.withdrawals[t])) })),
  { name: 'shortfall', value: (y) => csvAmount(centsToAmount(y.shortfall_cents)) },
  ...MODEL_TAX_TREATMENTS.map((t) => ({ name: `balance_${t}`, value: (y: ProjectionYear) => csvAmount(centsToAmount(y.balances[t])) })),
  { name: 'balance_total', value: (y) => csvAmount(centsToAmount(y.total_balance_cents)) },
];

type YearView = 'years' | 'taxes';

/** The table's export: every column, the in-plan people's ages after the year. */
const yearCsv = (model: RetirementModel, planName: string, projection: RetirementProjection) => {
  const inPlan = model.people.filter((p) => p.in_plan);
  const csvColumns: CsvColumn<ProjectionYear>[] = [
    CSV_COLUMNS[0] as CsvColumn<ProjectionYear>,
    ...inPlan.map((p) => ({ name: `age_${fileNamePart(p.name).replace(/-/g, '_')}`, value: (y: ProjectionYear) => y.ages.find((a) => a.person_uuid === p.uuid)?.age_years })),
    ...CSV_COLUMNS.slice(1),
  ];
  return <ExportCsvButton files={[{ label: 'Year by year', fileName: `retirement-${fileNamePart(planName)}.csv`, build: () => csvOf(csvColumns, projection.years) }]} />;
};

/** The two views of the years: the whole year, or its taxes. */
const ViewPicker: React.FC<{ view: YearView; onView: (view: YearView) => void }> = ({ view, onView }) => (
  <SegmentedControl.Root value={view} onValueChange={(value) => onView(value as YearView)} size="1" aria-label="Year view">
    <SegmentedControl.Item value="years">Year by year</SegmentedControl.Item>
    <SegmentedControl.Item value="taxes">Taxes by year</SegmentedControl.Item>
  </SegmentedControl.Root>
);

const FILING_TEXT: Record<ProjectionYear['filing_status'], string> = { married: 'Joint', single: 'Single' };

/** Taxes by year: the federal tax's parts, the taxable Social Security, the required distributions and the ordinary-income bracket. */
const TaxTable: React.FC<{ model: RetirementModel; projection: RetirementProjection; planName: string; view: YearView; onView: (view: YearView) => void }> = ({
  model,
  projection,
  planName,
  view,
  onView,
}) => {
  const flat = model.settings.tax_mode === 'flat';
  return (
    <TableCard
      title="Taxes by year"
      note={flat ? 'Today’s dollars. The plan uses flat effective rates, so only the totals are known: choose the federal brackets on the Assumptions tab for the parts.' : 'Today’s dollars, federal and state income tax and payroll tax. The bracket is the federal ordinary-income bracket of the next dollar, not the rate on gains.'}
      minWidth="1000px"
      actions={
        <Flex gap="3" align="center" wrap="wrap">
          <ViewPicker view={view} onView={onView} />
          {yearCsv(model, planName, projection)}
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
            <Table.Cell>{FILING_TEXT[y.filing_status]}{y.tax.returns > 1 ? ` ×${y.tax.returns}` : ''}</Table.Cell>
            {[y.tax.federal_ordinary_cents, y.tax.capital_gains_cents, y.tax.niit_cents, y.tax.state_cents, y.tax.payroll_cents].map((cents, at) => (
              <MoneyCell key={at}>{flat ? '—' : <Money amount={centsToAmount(cents)} />}</MoneyCell>
            ))}
            <MoneyCell>
              <Money amount={centsToAmount(y.taxes_cents)} />
            </MoneyCell>
            <MoneyCell>{flat ? '—' : <Money amount={centsToAmount(y.tax.taxable_social_security_cents)} />}</MoneyCell>
            <MoneyCell>{y.tax.rmd_cents > 0 ? <Money amount={centsToAmount(y.tax.rmd_cents)} /> : '—'}</MoneyCell>
            <Table.Cell justify="end">{y.tax.marginal_rate_percent === null ? '—' : `${y.tax.marginal_rate_percent}%`}</Table.Cell>
          </TableRow>
        ))}
      </Table.Body>
    </TableCard>
  );
};

const YearTable: React.FC<{ model: RetirementModel; projection: RetirementProjection; planName: string; view: YearView; onView: (view: YearView) => void }> = ({
  model,
  projection,
  planName,
  view,
  onView,
}) => {
  return (
    <TableCard
      title="Year by year"
      note="Today’s dollars"
      minWidth="900px"
      actions={
        <Flex gap="3" align="center" wrap="wrap">
          <ViewPicker view={view} onView={onView} />
          {yearCsv(model, planName, projection)}
        </Flex>
      }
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

/** Each model warning's title, over its message. */
const WARNING_TITLES: Record<RetirementModelWarning['code'], string> = {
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
};

/** The warnings fixed on the Accounts tab. */
const ACCOUNT_WARNINGS: ReadonlySet<RetirementModelWarning['code']> = new Set(['ASSET_MIX_MISSING', 'SURPLUS_NO_ACCOUNT', 'NEGATIVE_BALANCE', 'CONTRIBUTION_CAPPED', 'PLAN_ACCOUNT_LIMIT']);

/** Overview: the plan's answers, its charts and its year-by-year table. */
const RetirementOverview: React.FC<RetirementTabProps> = ({ answer, plan, base, scenarios, projection, openTab }) => {
  const solved = useRetirementSolved(answer.model);
  const [compareWith, setCompareWith] = useState<string>(NONE);
  const [yearView, setYearView] = useState<YearView>('years');
  const others = [base, ...scenarios].filter((p) => p.uuid !== plan.uuid);
  const compared = others.find((p) => p.uuid === compareWith);
  const markers = useMemo(() => yearMarkers(answer.model), [answer.model]);
  const noOne = !answer.model.people.some((p) => p.in_plan);

  return (
    <PageStack roomy>
      {answer.warnings.map((warning) => (
        <Notice
          key={`${warning.code}-${warning.account_uuid ?? ''}-${warning.cash_flow_uuid ?? ''}-${warning.person_uuid ?? ''}`}
          tone="warn"
          title={WARNING_TITLES[warning.code]}
          {...(ACCOUNT_WARNINGS.has(warning.code)
            ? { actions: <Button size="2" variant="soft" onClick={() => openTab('accounts')}>Go to Accounts</Button> }
            : warning.code === 'DEATH_AGE_PASSED'
              ? { actions: <Button size="2" variant="soft" onClick={() => openTab('people')}>Go to People</Button> }
              : warning.code === 'PENSION_SURVIVOR_UNSET'
                ? { actions: <Button size="2" variant="soft" onClick={() => openTab('events')}>Go to Income &amp; events</Button> }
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
      {yearView === 'years' ? (
        <YearTable model={answer.model} projection={projection} planName={plan.name} view={yearView} onView={setYearView} />
      ) : (
        <TaxTable model={answer.model} projection={projection} planName={plan.name} view={yearView} onView={setYearView} />
      )}

      <Notice
        tone="info"
        title="Assumptions & method"
        actions={
          <Button size="2" variant="soft" onClick={() => openTab('assumptions')}>
            See the assumptions
          </Button>
        }
      >
        Returns: {returnSetLabel(answer.model.settings.return_set)}. Inflation {percentText(answer.model.settings.inflation_percent)} a year,{' '}
        {answer.model.settings.tax_mode === 'federal'
          ? `the federal tax brackets with required distributions${answer.model.settings.state_tax_percent > 0 ? ` and a ${percentText(answer.model.settings.state_tax_percent)} state tax` : ''},`
          : 'flat tax rates,'}{' '}
        and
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
