import React, { useMemo, useState } from 'react';
import { Box, Button, Flex, Grid, SegmentedControl, Table, Text } from '@radix-ui/themes';
import { ResponsiveBar } from '@nivo/bar';
import {
  claimingPeople,
  fullRetirementAgeMonths,
  monthlyBenefitCents,
  planBenefitAtFraCents,
  projectRetirement,
  socialSecurityPlans,
  takesSocialSecurityStatement,
  type ClaimGrid,
  type RetirementModel,
  type RetirementModelPerson,
  type RetirementProjection,
} from '@nuggets/shared';
import StatBand, { Stat } from '../StatBand';
import SectionCard from '../SectionCard';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import Notice, { NoticeLink } from '../Notice';
import PageLoader from '../PageLoader';
import ChartFigure from '../ChartFigure';
import InfoPopover, { type InfoCalcRow } from '../InfoPopover';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import { PageStack } from '../PageContainer';
import { TONE_TEXT, classes } from '../displayTones';
import { SMALL_TEXT } from '../templateStyles';
import { ChartTooltipBox } from '../reports/TrendChart';
import { useChartTheme } from '../../hooks/useChartTheme';
import { centsToAmount } from '../../utils/currency';
import { moneyAxis } from '../../utils/moneyAxis';
import SocialSecurityStatementPanel from './SocialSecurityStatementPanel';
import { ClaimingSuggestions, CoverageNotes } from './SocialSecurityClaiming';
import { FamilyBenefitRows, PlanPersonDialog, SocialSecurityRows } from './RetirementPeople';
import { Legend } from './RetirementCharts';
import { Labelled } from './OverviewParts';
import { moneyLasts, planHolds, shareText, workingPeople } from './overviewFigures';
import { usePlanChanges } from './planChanges';
import { useRetirementClaimGrid, useRetirementSimulation } from './useRetirementProjection';
import { RetryButton, WORKER_FAILED_TEXT } from './WorkerFailure';
import { ageOfDay, ageText, monthYear } from './retirementText';
import type { RetirementTabProps } from './types';

/** A month's check in whole dollars: "$3,210". */
const monthly = (cents: number): string => ledgerMoney(centsToAmount(cents), { wholeUnits: true });

/** The adults whose Social Security the tab is about: in the plan, of an age to have a record (self, spouse, partner). */
const adultsOf = (model: RetirementModel): RetirementModelPerson[] => model.people.filter((p) => p.in_plan && takesSocialSecurityStatement(p.relationship));

/** A person's claim age as the plan has it: their own, else their full retirement age. */
const claimOf = (person: RetirementModelPerson): number => person.ss_claim_age_months ?? fullRetirementAgeMonths(person.birth_date);

/** A person's check a month at a claim age, before any cut, in today's dollars: their benefit at full retirement age as the plan works it out, by SSA's claim factor. Null with none. */
function checkAt(model: RetirementModel, person: RetirementModelPerson, claimMonths: number): number | null {
  // The person as this model has them: a tried model's carries the tried retirement (when the earnings stop).
  const own = model.people.find((p) => p.uuid === person.uuid) ?? person;
  const benefit = planBenefitAtFraCents(model, own);
  return benefit === null ? null : monthlyBenefitCents(benefit, person.birth_date, claimMonths);
}

/** The choices Try it tries: each claimer's claim age, each worker's retirement (when their earnings stop), and the trust-fund cut. */
interface Tried {
  claims: Record<string, number>;
  retire: Record<string, number>;
  cut: { enabled: boolean; percent: number; from_year: number };
}

const triedOf = (model: RetirementModel): Tried => ({
  claims: Object.fromEntries(adultsOf(model).map((p) => [p.uuid, claimOf(p)])),
  retire: Object.fromEntries(workingPeople(model).map((p) => [p.uuid, p.retirement_age_months ?? 0])),
  cut: { ...model.settings.ss_cut },
});

/** The model with the tried choices in place. */
function triedModel(model: RetirementModel, tried: Tried): RetirementModel {
  return {
    ...model,
    people: model.people.map((p) => ({
      ...p,
      ...(tried.claims[p.uuid] !== undefined && (p.ss_benefit_in_payment_cents ?? null) === null ? { ss_claim_age_months: tried.claims[p.uuid] ?? p.ss_claim_age_months } : {}),
      ...(tried.retire[p.uuid] !== undefined ? { retirement_age_months: tried.retire[p.uuid] ?? p.retirement_age_months } : {}),
    })),
    settings: { ...model.settings, ss_cut: tried.cut },
  };
}

const sameCut = (a: Tried['cut'], b: Tried['cut']): boolean => a.enabled === b.enabled && (!a.enabled || (a.percent === b.percent && a.from_year === b.from_year));

/**
 * Social Security over a projection, in today's dollars: each person's checks (their own and those
 * paid on their record to the family), and the same without the trust-fund cut, so the cut's
 * share can be said. From the projections themselves, never worked out again.
 */
function lifetime(model: RetirementModel, projection: RetirementProjection): { total: number; uncut: number; byPerson: { uuid: string; cents: number }[] } {
  const uncut = model.settings.ss_cut.enabled ? projectRetirement({ ...model, settings: { ...model.settings, ss_cut: { ...model.settings.ss_cut, enabled: false } } }) : projection;
  const byPerson = new Map<string, number>();
  for (const y of uncut.years) for (const p of y.social_security_by_person) byPerson.set(p.person_uuid, (byPerson.get(p.person_uuid) ?? 0) + p.total_cents);
  const sum = (proj: RetirementProjection) => proj.years.reduce((total, y) => total + y.income.social_security_cents, 0);
  return { total: sum(projection), uncut: sum(uncut), byPerson: [...byPerson.entries()].map(([uuid, cents]) => ({ uuid, cents })) };
}

/** A choice from a row of segments, with a gold dot under the plan's own. */
const Choices: React.FC<{ label: string; aside: React.ReactNode; value: string; options: { value: string; label: string; plan: boolean }[]; onChange: (value: string) => void }> = ({
  label,
  aside,
  value,
  options,
  onChange,
}) => (
  <Flex direction="column" gap="2">
    <Flex justify="between" gap="3" wrap="wrap">
      <Text size="2" weight="medium">
        {label}
      </Text>
      <Text size="2" color="gray" className="tabular-nums">
        {aside}
      </Text>
    </Flex>
    <Box overflowX="auto">
      <SegmentedControl.Root value={value} onValueChange={onChange} size="2" aria-label={label}>
        {options.map((option) => (
          <SegmentedControl.Item key={option.value} value={option.value} aria-label={option.plan ? `${option.label} (the plan’s)` : option.label}>
            <Flex as="span" direction="column" align="center">
              <span>{option.label}</span>
              <span aria-hidden="true" className={classes('block h-[5px] w-[5px] rounded-full', option.plan ? 'bg-[var(--accent-9)]' : 'bg-transparent')} />
            </Flex>
          </SegmentedControl.Item>
        ))}
      </SegmentedControl.Root>
    </Box>
  </Flex>
);

/** One figure of Try it's answer: the plan's, struck through, beside the one tried when they differ. */
const Compared: React.FC<{ label: React.ReactNode; was: string; now: string | null; tone?: 'green' | 'amber' | 'ink' }> = ({ label, was, now, tone = 'ink' }) => (
  <KeyValueRow
    label={label}
    value={
      now === null || now === was ? (
        <Text size="4" weight="bold" className={TONE_TEXT[tone]}>
          {was}
        </Text>
      ) : (
        <Flex as="span" gap="2" align="baseline" justify="end" wrap="wrap">
          <Text size="2" color="gray" className="line-through" aria-label={`was ${was}`}>
            {was}
          </Text>
          <Text size="4" weight="bold" className={TONE_TEXT[tone]}>
            {now}
          </Text>
        </Flex>
      )
    }
  />
);

const CLAIM_YEARS = [62, 63, 64, 65, 66, 67, 68, 69, 70];

/** Earlier and later ages for when a person's earnings stop: their plan's, 4 and 2 years sooner, 3 later, within their age now and 75. */
function stopOptions(person: RetirementModelPerson, startDate: string): number[] {
  const planned = person.retirement_age_months ?? 0;
  const now = Math.max(0, (Number(startDate.slice(0, 4)) - Number(person.birth_date.slice(0, 4))) * 12 + Number(startDate.slice(5, 7)) - Number(person.birth_date.slice(5, 7)));
  const ages = [planned - 48, planned - 24, planned, planned + 36].filter((m) => m === planned || (m >= now && m <= 75 * 12));
  return [...new Set(ages)].sort((a, b) => a - b);
}

interface TryItProps extends RetirementTabProps {
  tried: Tried;
  setTried: (next: Tried) => void;
}

/**
 * Try it: claim ages from 62 to 70, when earnings stop, and the trust-fund cut, as segmented
 * choices (a gold dot on the plan's own). The plan's answer beside them, the plan's against the
 * one tried. Nothing is saved until Apply to this plan or Save as a scenario.
 */
const TryIt: React.FC<TryItProps> = (props) => {
  const { answer, projection, run, tried, setTried, plan, base, isScenario, choosePlan } = props;
  const model = answer.model;
  const initial = useMemo(() => triedOf(model), [model]);
  const people = adultsOf(model);
  const claimers = new Map(claimingPeople(model).map((c) => [c.person_uuid, c]));
  const working = workingPeople(model);
  const nameOf = (uuid: string) => model.people.find((p) => p.uuid === uuid)?.name ?? 'Someone';
  const changedClaims = people.filter((p) => tried.claims[p.uuid] !== initial.claims[p.uuid]);
  const changedRetire = working.filter((p) => tried.retire[p.uuid] !== initial.retire[p.uuid]);
  const changedCut = !sameCut(tried.cut, initial.cut);
  const changed = changedClaims.length > 0 || changedRetire.length > 0 || changedCut;
  const variant = useMemo(() => (changed ? triedModel(model, tried) : undefined), [changed, model, tried]);
  const triedRun = useRetirementSimulation(variant);
  const triedProjection = useMemo(() => (variant ? projectRetirement(variant) : null), [variant]);
  const lifePlan = useMemo(() => lifetime(model, projection), [model, projection]);
  const lifeTried = useMemo(() => (variant && triedProjection ? lifetime(variant, triedProjection) : null), [variant, triedProjection]);
  const changes = usePlanChanges({ plan, base, isScenario, choosePlan });
  const planEnds = Math.max(...model.people.filter((p) => p.in_plan).map((p) => p.death_age_years ?? p.planning_age_years), 0);

  const holdsWas = run.value ? planHolds(run.value) : null;
  const holdsNow = changed ? (triedRun.value ? planHolds(triedRun.value) : null) : holdsWas;
  const lastsWas = run.value ? moneyLasts(model, run.value).value : '…';
  const lastsNow = changed ? (triedRun.value && variant ? moneyLasts(variant, triedRun.value).value : '…') : lastsWas;
  const shown = lifeTried ?? lifePlan;
  const lifeRows: InfoCalcRow[] = [
    ...shown.byPerson.map((p) => ({ label: `${nameOf(p.uuid)}’s record`, value: monthly(p.cents) })),
    ...((variant ?? model).settings.ss_cut.enabled ? [{ label: 'Less the trust-fund allowance', value: `−${monthly(shown.uncut - shown.total)}` }] : []),
    { label: 'Lifetime', value: monthly(shown.total), total: true },
  ];
  const cutPercents = [...new Set([20, 30, initial.cut.percent])].sort((a, b) => a - b);
  const cutYear = initial.cut.from_year;
  const cutValue = tried.cut.enabled ? String(tried.cut.percent) : 'none';
  const nameText = [
    ...changedClaims.map((p) => `${p.name} claims at ${ageText(tried.claims[p.uuid] ?? 0)}`),
    ...changedRetire.map((p) => `${p.name} stops work at ${ageText(tried.retire[p.uuid] ?? 0)}`),
    ...(changedCut ? [tried.cut.enabled ? `${tried.cut.percent}% cut from ${tried.cut.from_year}` : 'No trust-fund cut'] : []),
  ].join(', ');
  const change = () => ({
    people: [
      ...people
        .filter((p) => tried.claims[p.uuid] !== initial.claims[p.uuid] || tried.retire[p.uuid] !== initial.retire[p.uuid])
        .map((p) => ({
          personUuid: p.uuid,
          data: {
            ...(tried.claims[p.uuid] !== initial.claims[p.uuid] ? { ss_claim_age_months: tried.claims[p.uuid] ?? null } : {}),
            ...(tried.retire[p.uuid] !== initial.retire[p.uuid] ? { retirement_age_months: tried.retire[p.uuid] ?? null } : {}),
          },
        })),
      ...changedRetire.filter((p) => !people.some((a) => a.uuid === p.uuid)).map((p) => ({ personUuid: p.uuid, data: { retirement_age_months: tried.retire[p.uuid] ?? null } })),
    ],
    ...(changedCut ? { settings: { ...model.settings, ss_cut: tried.cut } } : {}),
  });

  return (
    <SectionCard
      title="Try it"
      description="Change the choices below and see the plan’s answer at once. Nothing is saved until you apply it or save a scenario."
      accent="gold"
      aside={changed && <NoticeLink onClick={() => setTried(initial)}>Back to the plan’s choices</NoticeLink>}
    >
      <Grid columns={{ initial: '1', md: 'minmax(0, 1.3fr) minmax(0, 1fr)' }} className="md:divide-x divide-[var(--hairline)]">
        <Flex direction="column" gap="4" p="5" minWidth="0">
          {people.map((person) => {
            const c = claimers.get(person.uuid);
            if (!c) {
              const inPayment = person.ss_benefit_in_payment_cents ?? null;
              return (
                <KeyValueRow
                  key={person.uuid}
                  label={`${person.name} claims at`}
                  value={inPayment !== null ? <>Receiving <Money amount={centsToAmount(inPayment)} /> / month</> : 'Nothing to claim'}
                  note={inPayment !== null ? 'A benefit already being paid isn’t moved' : 'No benefit of their own, or past 70'}
                />
              );
            }
            const claim = tried.claims[person.uuid] ?? claimOf(person);
            const check = checkAt(variant ?? model, person, claim);
            return (
              <Choices
                key={person.uuid}
                label={`${person.name} claims at`}
                aside={check === null ? 'No benefit' : `${monthly(check)} / month`}
                value={claim % 12 === 0 ? String(claim / 12) : ''}
                options={CLAIM_YEARS.filter((y) => y * 12 >= c.min_claim_age_months || y === 70).map((y) => ({ value: String(y), label: String(y), plan: initial.claims[person.uuid] === y * 12 }))}
                onChange={(value) => setTried({ ...tried, claims: { ...tried.claims, [person.uuid]: Math.max(c.min_claim_age_months, Number(value) * 12) } })}
              />
            );
          })}
          {working.map((person) => {
            const options = stopOptions(person, model.start_date);
            const at = tried.retire[person.uuid] ?? person.retirement_age_months ?? 0;
            return (
              <Choices
                key={`stop-${person.uuid}`}
                label={`${person.name}’s earnings stop at`}
                aside={at === initial.retire[person.uuid] ? `When ${person.name} retires` : at < (initial.retire[person.uuid] ?? 0) ? 'Fewer years on the record' : 'More years on the record'}
                value={String(at)}
                options={options.map((m) => ({ value: String(m), label: ageText(m), plan: m === initial.retire[person.uuid] }))}
                onChange={(value) => setTried({ ...tried, retire: { ...tried.retire, [person.uuid]: Number(value) } })}
              />
            );
          })}
          <Choices
            label="Trust fund allowance"
            aside={`Every benefit, from ${cutYear}`}
            value={cutValue}
            options={[
              { value: 'none', label: 'No cut', plan: !initial.cut.enabled },
              ...cutPercents.map((p) => ({ value: String(p), label: `${p}% from ${cutYear}`, plan: initial.cut.enabled && initial.cut.percent === p })),
            ]}
            onChange={(value) => setTried({ ...tried, cut: value === 'none' ? { ...tried.cut, enabled: false } : { enabled: true, percent: Number(value), from_year: cutYear } })}
          />
        </Flex>
        <Flex direction="column" gap="3" p="5" className="bg-[var(--gray-a2)]">
          <Text as="p" className="caps-label text-[var(--gray-11)]">
            The plan’s answer
          </Text>
          <KeyValueList strong>
            <Compared
              label={
                <Labelled text="Plan holds">
                  {holdsNow && (
                    <InfoPopover
                      label="About plan holds, as tried"
                      title="Plan holds"
                      rows={[
                        { label: 'Markets simulated', value: holdsNow.paths.toLocaleString('en-US') },
                        { label: 'Held every year', value: holdsNow.held.toLocaleString('en-US') },
                        { label: 'Plan holds', value: shareText(holdsNow.rate), total: true },
                      ]}
                    >
                      The share of the simulated markets in which no year runs short, with the choices on the left.
                    </InfoPopover>
                  )}
                </Labelled>
              }
              was={holdsWas ? `${shareText(holdsWas.rate)} of markets` : run.status === 'failed' ? WORKER_FAILED_TEXT : '…'}
              now={changed ? (holdsNow ? `${shareText(holdsNow.rate)} of markets` : triedRun.status === 'failed' ? WORKER_FAILED_TEXT : '…') : null}
              tone={holdsNow ? (holdsNow.holds ? 'green' : 'amber') : 'ink'}
            />
            <Compared label="Money lasts" was={lastsWas} now={changed ? lastsNow : null} />
            <Compared
              label={
                <Labelled text="Social Security, lifetime">
                  <InfoPopover label="About Social Security, lifetime" title="Social Security, lifetime" rows={lifeRows} foot="At steady returns: the plan’s projection, year by year.">
                    Every check the plan pays the household from each claim age to {planEnds > 0 ? `the planning age of ${planEnds}` : 'the end of the plan'}, in today’s dollars, less the trust-fund allowance: own, spousal, survivor and children’s benefits.
                  </InfoPopover>
                </Labelled>
              }
              was={monthly(lifePlan.total)}
              now={lifeTried ? monthly(lifeTried.total) : null}
            />
            {people
              .filter((p) => claimers.has(p.uuid))
              .map((person) => {
                const was = checkAt(model, person, initial.claims[person.uuid] ?? claimOf(person));
                const claim = tried.claims[person.uuid] ?? claimOf(person);
                const now = checkAt(variant ?? model, person, claim);
                const benefit = planBenefitAtFraCents(variant ?? model, (variant ?? model).people.find((p) => p.uuid === person.uuid) ?? person);
                return (
                  <Compared
                    key={person.uuid}
                    label={
                      <Labelled text={`${person.name}’s check at ${ageText(claim)}`}>
                        {benefit !== null && now !== null && (
                          <InfoPopover
                            label={`About ${person.name}’s check`}
                            title={`${person.name}’s check`}
                            rows={[
                              { label: `At full retirement age (${ageText(fullRetirementAgeMonths(person.birth_date))})`, value: monthly(benefit) },
                              { label: `Claiming at ${ageText(claim)}`, value: `${(Math.round((now / benefit) * 1000) / 10).toFixed(1)}%` },
                              { label: 'A month', value: monthly(now), total: true },
                            ]}
                          >
                            {person.name}’s benefit at full retirement age, as the plan works it out, adjusted for the claim age, in today’s dollars, before any cut.
                          </InfoPopover>
                        )}
                      </Labelled>
                    }
                    was={was === null ? 'None' : `${monthly(was)} / mo`}
                    now={changed && now !== null ? `${monthly(now)} / mo` : null}
                  />
                );
              })}
          </KeyValueList>
          <Text size="1" color="gray">
            Today’s dollars. The gold dot marks the plan’s current choice.
          </Text>
          <Flex gap="2" wrap="wrap">
            <Button size="2" variant="outline" color="gray" disabled={!changed || changes.busy} onClick={() => void changes.tryInScenario(nameText || 'Social Security choices', change())}>
              Save as a scenario
            </Button>
            <Button
              size="2"
              disabled={!changed || changes.busy}
              // Saved, the plan's model changes, and Try it starts again from its choices.
              onClick={() => void changes.apply(change(), 'Social Security choices saved to this plan')}
            >
              Apply to this {isScenario ? 'scenario' : 'plan'}
            </Button>
          </Flex>
        </Flex>
      </Grid>
    </SectionCard>
  );
};

/** A cell's fill by how it does against the target: holds, within five points, or short. */
const cellTone = (rate: number | null, holds: boolean, target: number): string =>
  holds ? 'bg-[var(--green-a3)]' : rate !== null && rate * 100 >= target - 5 ? 'bg-[var(--amber-a3)]' : 'bg-[var(--red-a3)]';

/** Plan holds, by claim ages: the plan's answer for each pair, the plan's pair and the best marked; a cell tries its pair. */
const ClaimAgeTable: React.FC<{ grid: ClaimGrid; onTry: (ages: number[]) => void; tried: number[] }> = ({ grid, onTry, tried }) => {
  const [a, b] = grid.people;
  const rows = grid.ages[0] ?? [];
  const cols = b ? (grid.ages[1] ?? []) : [null];
  const best = grid.best ? grid.cells[grid.best.row]?.[grid.best.col] : undefined;
  const bestAges = grid.best ? [rows[grid.best.row], b ? cols[grid.best.col] : undefined] : [];
  const pairText = (ages: (number | null | undefined)[]) => grid.people.map((p, i) => `${p.name} at ${ageText(ages[i] ?? 0)}`).join(', ');
  return (
    <SectionCard
      title={
        <Flex as="span" align="center" gap="1">
          Plan holds, by claim ages
          <InfoPopover
            label="About plan holds, by claim ages"
            title="Plan holds, by claim ages"
            rows={[
              { label: 'Cells', value: `${rows.length * cols.length} runs of ${grid.paths.toLocaleString('en-US')} markets` },
              { label: 'The plan’s pair', value: pairText(grid.plan) },
              ...(best ? [{ label: 'Best pair', value: pairText(bestAges) }] : []),
              ...(best ? [{ label: 'Holds at the best', value: best.rate === null ? 'At steady returns' : shareText(best.rate), total: true }] : []),
            ]}
          >
            Each cell runs the whole plan again with that pair of claim ages and everything else as planned. Green holds in {grid.target_success_percent}% of markets or more; amber is within five points.
          </InfoPopover>
        </Flex>
      }
      description={best ? `The share of markets where the plan holds, for each ${b ? 'pair of claim ages' : 'claim age'}. Best: ${pairText(bestAges)}.` : 'The share of markets where the plan holds, for each claim age.'}
      footer={<Text size="2" color="gray">Click a cell to try {b ? 'that pair' : 'that age'} above.</Text>}
    >
      <Box overflowX="auto">
        <Table.Root size="2" className="min-w-[480px]">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell>{a?.name} claims at</Table.ColumnHeaderCell>
              {cols.map((age, c) => (
                <Table.ColumnHeaderCell key={c} justify="end">
                  {b && age !== null ? `${b.name} at ${ageText(age)}` : 'Holds'}
                </Table.ColumnHeaderCell>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {rows.map((rowAge, r) => (
              <Table.Row key={rowAge}>
                <Table.RowHeaderCell>
                  {a?.name} at {ageText(rowAge)}
                </Table.RowHeaderCell>
                {cols.map((colAge, c) => {
                  const cell = grid.cells[r]?.[c];
                  if (!cell) return <Table.Cell key={c} />;
                  const ages = b && colAge !== null ? [rowAge, colAge] : [rowAge];
                  const isPlan = ages.every((age, i) => grid.plan[i] === age);
                  const isBest = grid.best?.row === r && grid.best.col === c;
                  const isTried = ages.every((age, i) => tried[i] === age);
                  const text = `${cell.rate === null ? (cell.holds ? 'Holds' : 'Short') : shareText(cell.rate)}${isPlan ? ' · plan' : ''}${isBest ? ' · best' : ''}`;
                  return (
                    <Table.Cell key={c} justify="end" className={classes('p-0', cellTone(cell.rate, cell.holds, grid.target_success_percent))}>
                      <Button
                        type="button"
                        variant="ghost"
                        color="gray"
                        highContrast
                        radius="none"
                        onClick={() => onTry(ages)}
                        aria-label={`Try ${pairText(ages)}: ${text}`}
                        aria-pressed={isTried}
                        className={classes('box-border w-full justify-end tabular-nums !m-0 !h-auto py-3', (isPlan || isBest) && 'font-bold', isTried && 'outline outline-2 -outline-offset-2 outline-[var(--gray-12)]')}
                      >
                        {text}
                      </Button>
                    </Table.Cell>
                  );
                })}
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Box>
    </SectionCard>
  );
};

/** A month by claim age: each claimer's check from 62 to 70, today's dollars, before any cut. */
const MonthByClaimAge: React.FC<{ model: RetirementModel }> = ({ model }) => {
  const chart = useChartTheme();
  const people = adultsOf(model).filter((p) => planBenefitAtFraCents(model, p) !== null && (p.ss_benefit_in_payment_cents ?? null) === null);
  if (people.length === 0) return null;
  const data = CLAIM_YEARS.map((age) => ({ age: String(age), ...Object.fromEntries(people.map((p) => [p.name, centsToAmount(checkAt(model, p, age * 12) ?? 0)])) })) as ({ age: string } & Record<string, number | string>)[];
  // The first person in the palette's first colour (navy), the second in its slate blue, as the design pairs them.
  const order = [0, 2, 1, 3, 4, 5];
  const colors = people.map((_, i) => chart.series[order[i] ?? i] ?? chart.accent);
  const axis = moneyAxis([0, ...data.flatMap((d) => people.map((p) => Number(d[p.name])))], 3);
  const first = people[0];
  const step = first ? Math.round(((checkAt(model, first, 68 * 12) ?? 0) / Math.max(1, checkAt(model, first, 67 * 12) ?? 1) - 1) * 100) : 0;
  return (
    <ChartFigure
      card
      title="A month, by claim age"
      summary={`Today’s dollars, before any trust-fund cut. Each year of waiting after full retirement age adds about ${step}%.`}
      description="Each person’s check a month at each claim age, in today’s dollars"
      columns={['Claim age', ...people.map((p) => p.name)]}
      rows={data.map((d) => [d.age, ...people.map((p) => <Money key={p.uuid} amount={Number(d[p.name])} wholeUnits />)])}
    >
      <Box height="260px">
        <ResponsiveBar
          data={data}
          keys={people.map((p) => p.name)}
          indexBy="age"
          groupMode="grouped"
          margin={{ top: 12, right: 12, bottom: 30, left: 56 }}
          padding={0.25}
          innerPadding={2}
          colors={colors}
          valueScale={{ type: 'linear', min: axis.min, max: axis.max }}
          gridYValues={axis.tickValues}
          axisTop={null}
          axisRight={null}
          axisBottom={{ tickSize: 0, tickPadding: 8 }}
          axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: axis.tickValues, format: (value) => axis.format(Number(value)) }}
          enableLabel={false}
          theme={chart.nivo}
          tooltip={({ id, value, indexValue }) => (
            <ChartTooltipBox>
              <Text as="div" size="2">
                {id} at {indexValue}: {ledgerMoney(Number(value), { wholeUnits: true })} a month
              </Text>
            </ChartTooltipBox>
          )}
        />
      </Box>
      <Legend items={people.map((p, i) => ({ label: p.name, color: colors[i] ?? chart.accent, swatch: true }))} />
    </ChartFigure>
  );
};

/**
 * Social Security: the band (both checks at the plan's claim ages, each person's at full
 * retirement age, the trust-fund allowance), a card per person with their statement, Try it, plan
 * holds by claim ages, a month by claim age, the spousal and survivor benefits in words, and the
 * claiming optimizer's suggestions. A statement is the person's, for every plan; claim ages and the
 * cut are the plan's (or a scenario's).
 */
const RetirementSocialSecurity: React.FC<RetirementTabProps> = (props) => {
  const { answer, plan, isScenario, today } = props;
  const model = answer.model;
  const people = adultsOf(model);
  const [tried, setTriedState] = useState<Tried>(() => triedOf(model));
  // Another plan, or the plan saved: Try it starts again from its choices.
  const [seen, setSeen] = useState(model);
  if (seen !== model) {
    setSeen(model);
    setTriedState(triedOf(model));
  }
  const grid = useRetirementClaimGrid(model);
  const [editing, setEditing] = useState<RetirementModelPerson | null>(null);
  const ssOff = model.settings.social_security_enabled === false;
  const ssPlans = new Map(ssOff ? [] : socialSecurityPlans(model).map((ss) => [ss.person_uuid, ss]));
  const cut = model.settings.ss_cut;
  const claimers = people.filter((p) => planBenefitAtFraCents(model, p) !== null || (p.ss_benefit_in_payment_cents ?? null) !== null);
  const checks = claimers.map((p) => {
    const inPayment = p.ss_benefit_in_payment_cents ?? null;
    return { person: p, claim: claimOf(p), cents: inPayment ?? checkAt(model, p, claimOf(p)) ?? 0, inPayment: inPayment !== null };
  });
  const both = checks.reduce((sum, c) => sum + c.cents, 0);
  const first = checks[0];

  if (ssOff) {
    return (
      <PageStack roomy>
        <Notice tone="info" title="Social Security is off in this plan">
          The plan pays no Social Security to anyone. Turn it on in the Assumptions tab (Federal and state taxes) for a household in the US system.
        </Notice>
      </PageStack>
    );
  }

  return (
    <PageStack roomy>
      <StatBand label="Social Security at a glance">
        <Stat
          label={
            <Labelled text="At the plan’s claim ages">
              <InfoPopover
                label="About the checks at the plan’s claim ages"
                title="At the plan’s claim ages"
                rows={[...checks.map((c) => ({ label: c.inPayment ? `${c.person.name}, being paid` : `${c.person.name} at ${ageText(c.claim)}`, value: monthly(c.cents) })), { label: checks.length > 1 ? 'Both' : 'A month', value: `${monthly(both)} / month`, total: true }]}
                foot="Try other claim ages below."
              >
                The checks a month once everyone has claimed, in today’s dollars, before the trust-fund allowance.
              </InfoPopover>
            </Labelled>
          }
          value={`${monthly(both)} / mo`}
          labelTone="gold"
          note={checks.length > 1 ? 'Both, today’s dollars, before any cut' : 'Today’s dollars, before any cut'}
        />
        {people.slice(0, 2).map((person) => {
          const fra = fullRetirementAgeMonths(person.birth_date);
          const benefit = planBenefitAtFraCents(model, person);
          const asOf = person.ss_earnings?.statement_date ?? null;
          const age = asOf ? ageOfDay(asOf, today) : null;
          const ssa = person.ss_earnings?.fra_estimate_cents ?? null;
          return (
            <Stat
              key={person.uuid}
              label={
                <Labelled text={`${person.name} at ${ageText(fra)}`}>
                  {benefit !== null && (
                    <InfoPopover
                      label={`About ${person.name}’s benefit at full retirement age`}
                      title={`${person.name}’s benefit at ${ageText(fra)}`}
                      rows={[
                        ...(ssa !== null ? [{ label: 'SSA’s estimate (statement)', value: monthly(ssa) }] : []),
                        { label: asOf ? 'Worked out at this plan’s retirement' : 'Typed for the plan', value: monthly(benefit), total: true },
                      ]}
                      foot={asOf ? 'The plan stops earnings at retirement, so it works the benefit out from the earnings record at that age.' : 'Upload a statement on the card below to work it out from the earnings record.'}
                    >
                      The benefit at full retirement age, a month, in today’s dollars: the figure every claim age is worked out from.
                    </InfoPopover>
                  )}
                </Labelled>
              }
              value={benefit === null ? 'None' : `${monthly(benefit)} / mo`}
              note={asOf ? `Statement ${monthYear(asOf)}${age && age.days > 365 ? ` · ${age.text}` : ''}` : benefit === null ? 'No statement and none typed' : 'Typed: no statement'}
              {...(age && age.days > 365 ? { noteTone: 'amber' as const } : {})}
            />
          );
        })}
        <Stat
          label={
            <Labelled text="Trust fund allowance">
              <InfoPopover
                label="About the trust fund allowance"
                title="Trust fund allowance"
                rows={
                  cut.enabled
                    ? [
                        { label: 'Cut', value: `${cut.percent}%` },
                        { label: 'From', value: String(cut.from_year) },
                        ...(first ? [{ label: `${first.person.name}’s check from then`, value: `${monthly(Math.round(first.cents * (1 - cut.percent / 100)))} / month`, total: true }] : []),
                      ]
                    : [{ label: 'Cut', value: 'No cut', total: true }]
                }
                foot="Try other cuts in Try it below."
              >
                If Social Security’s trust fund runs short, benefits could be cut across the board. The plan can allow for that: every check is reduced by this share from the year set.
              </InfoPopover>
            </Labelled>
          }
          value={cut.enabled ? `${cut.percent}% cut from ${cut.from_year}` : 'No cut'}
          note="The plan’s assumption"
        />
      </StatBand>

      <Grid columns={{ initial: '1', md: '2' }} gap="4" align="start">
        {people.map((person, index) => (
          <SocialSecurityStatementPanel
            key={person.uuid}
            index={index}
            person={person}
            people={model.people}
            startDate={model.start_date}
            today={today}
            cashFlows={model.cash_flows}
            settings={model.settings}
            actions={
              <NoticeLink size="1" onClick={() => setEditing(person)} aria-label={`Edit ${person.name}’s Social Security choices`}>
                Social Security choices
              </NoticeLink>
            }
          />
        ))}
      </Grid>

      {people.length > 0 && <TryIt {...props} tried={tried} setTried={setTriedState} />}

      {grid.status === 'failed' ? (
        <Notice tone="danger" title="Couldn’t work out plan holds by claim ages" actions={<RetryButton onRetry={grid.retry} what="plan holds by claim ages" size="2" />}>
          {WORKER_FAILED_TEXT}.
        </Notice>
      ) : grid.status === 'working' ? (
        <PageLoader label="Working out plan holds by claim ages…" />
      ) : (
        grid.value && (
          <ClaimAgeTable
            grid={grid.value}
            tried={grid.value.people.map((p) => tried.claims[p.person_uuid] ?? 0)}
            onTry={(ages) => setTriedState({ ...tried, claims: { ...tried.claims, ...Object.fromEntries((grid.value?.people ?? []).map((p, i) => [p.person_uuid, ages[i] ?? tried.claims[p.person_uuid] ?? 0])) } })}
          />
        )
      )}

      <MonthByClaimAge model={model} />

      <SectionCard title="Spousal and survivor benefits" description="What each person’s record pays the other, and the family, in this plan" padded>
        <Flex direction="column" gap="4">
          {people.map((person) => (
            <Box key={person.uuid}>
              <Text as="p" size="2" weight="bold" mb="1">
                {person.name}
              </Text>
              <KeyValueList density="compact">
                <SocialSecurityRows person={person} plan={ssPlans.get(person.uuid)} people={model.people} startDate={model.start_date} cashFlows={model.cash_flows} settings={model.settings} />
                <FamilyBenefitRows plan={ssPlans.get(person.uuid)} people={model.people} />
              </KeyValueList>
            </Box>
          ))}
          <Text as="p" color="gray" className={SMALL_TEXT}>
            A spouse’s own benefit less than half of the other’s full benefit is topped up to half, from the later of the two claims. After a death, the survivor keeps the larger of the two checks: waiting raises the survivor’s check too.
          </Text>
        </Flex>
      </SectionCard>

      {people.length > 0 && <ClaimingSuggestions model={model} planUuid={plan.uuid} basePlanUuid={answer.plan.base_plan_uuid} isScenario={isScenario} />}
      <CoverageNotes model={model} />

      {editing && (
        <PlanPersonDialog
          part="social-security"
          planName={plan.name}
          married={ssPlans.get(editing.uuid)?.eligibility === 'spouse' || Boolean(editing.former_spouse?.death_date)}
          open
          onOpenChange={(open) => !open && setEditing(null)}
          person={editing}
          planUuid={plan.uuid}
          isScenario={isScenario}
          startDate={model.start_date}
          cashFlows={model.cash_flows}
          settings={model.settings}
          people={model.people}
          today={today}
        />
      )}
    </PageStack>
  );
};

export default RetirementSocialSecurity;
