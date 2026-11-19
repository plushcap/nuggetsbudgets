import React from 'react';
import { Badge, Box, Button, Flex, Grid, Link, Text } from '@radix-ui/themes';
import type { RetirementCashFlowCreateInput, RetirementModel, RetirementSimulation, RetirementWays, WayAnswer } from '@nuggets/shared';
import StatBand, { Stat } from '../StatBand';
import SectionCard from '../SectionCard';
import KeyValueList, { KeyValueRow } from '../KeyValueList';
import AttentionList from '../AttentionList';
import InfoPopover, { type InfoCalcRow } from '../InfoPopover';
import { TONE_TEXT } from '../displayTones';
import { RetryButton, WORKER_FAILED_TEXT } from './WorkerFailure';
import { addMonthsToDay, ageText, projectedMoney } from './retirementText';
import { accountEditPath } from '../../utils/accountPaths';
import { ledgerMoney } from '../LedgerMoneyFormat';
import { centsToAmount } from '../../utils/currency';
import {
  agesLine,
  agesWords,
  moneyLasts,
  planHolds,
  shareText,
  shiftText,
  shortHeading,
  shortWhy,
  workingPeople,
  type CheckItem,
  type PlanHolds,
} from './overviewFigures';
import type { PlanChange } from './planChanges';
import type { RetirementTab } from './types';

/** A band label with its info icon beside it. */
export const Labelled: React.FC<{ text: string; children?: React.ReactNode }> = ({ text, children }) => (
  <Flex as="span" align="center" gap="1">
    {text}
    {children}
  </Flex>
);

/** The year a person reaches an age in months, as the engine counts it. */
const yearOfAge = (birthDate: string, months: number): number => Number(addMonthsToDay(birthDate, months).slice(0, 4));

/** Money to the cent, for a calculation whose rows must add up to its total exactly. */
const exact = (cents: number): string => ledgerMoney(centsToAmount(cents));

/** "86% hold", from a way's answer (its share of the solver's paths, or at steady returns). */
export const wayRateText = (answer: WayAnswer): string => (answer.rate === null ? (answer.holds ? 'Holds' : 'Short') : `${shareText(answer.rate)} hold`);

interface BandProps {
  model: RetirementModel;
  run: RetirementSimulation | null;
  ways: RetirementWays | null;
  failures: { simulate?: (() => void) | undefined; ways?: (() => void) | undefined };
  label: string;
  surface?: 'navy' | 'card';
  /** The "doesn't hold" section's id, for "See why below". */
  gapId?: string;
}

/**
 * The Overview's four answers: the retirement planned, the earliest that holds (everyone moved the
 * same months), how long the money lasts in the middle market, and the share of markets the plan
 * holds in. Each has an info icon with its own numbers, from the answer it came from.
 */
export const OverviewBand: React.FC<BandProps> = ({ model, run, ways, failures, label, surface = 'navy', gapId }) => {
  const working = workingPeople(model);
  const holds: PlanHolds | null = run ? planHolds(run) : null;
  const short = holds !== null && !holds.holds;
  const target = model.settings.simulation.target_success_percent;
  const nameOf = (uuid: string) => model.people.find((p) => p.uuid === uuid)?.name ?? 'Someone';
  const planned = working.map((p) => ({ name: p.name, months: p.retirement_age_months ?? 0 }));
  const earliest = ways?.earliest ?? null;
  const lasts = run ? moneyLasts(model, run) : null;

  const plannedRows: InfoCalcRow[] = [
    ...working.map((p) => ({ label: `${p.name} retires`, value: `${yearOfAge(p.birth_date, p.retirement_age_months ?? 0)}, at ${ageText(p.retirement_age_months ?? 0)}` })),
    ...(holds ? [{ label: 'Plan holds at these ages', value: `${shareText(holds.rate)} of markets`, total: true }] : []),
  ];
  const earliestRows: InfoCalcRow[] = earliest
    ? [
        ...earliest.people.map((e) => {
          const was = working.find((p) => p.uuid === e.person_uuid)?.retirement_age_months ?? e.age_months;
          return { label: nameOf(e.person_uuid), value: `${ageText(was)} → ${ageText(e.age_months)}` };
        }),
        { label: 'Moved', value: shiftText(earliest.shift_months, earliest.people.length) },
        { label: 'Holds at these ages', value: earliest.rate === null ? 'At steady returns' : `${shareText(earliest.rate)} of ${ways?.paths.toLocaleString('en-US')} markets`, total: true },
      ]
    : [];

  return (
    <StatBand surface={surface} label={label}>
      <Stat
        label={
          <Labelled text="Planned retirement">
            <InfoPopover label="About planned retirement" title="Planned retirement" rows={plannedRows} foot="Change the ages on People.">
              The ages you set for each person on People. Salaries stop, and withdrawals start, at these ages. Every chart and answer on this page uses them.
            </InfoPopover>
          </Labelled>
        }
        value={planned.length === 0 ? 'No one works' : agesLine(planned)}
        labelTone={short ? 'amber' : holds ? 'green' : 'gold'}
        {...(short ? { noteTone: 'amber' as const } : {})}
        note={
          short ? (
            <Flex as="span" direction="column" gap="1" align="start">
              <Badge color="amber" variant="solid" size="1">
                DOESN’T HOLD
              </Badge>
              {gapId && (
                <Link href={`#${gapId}`} size="2" className={TONE_TEXT.amber}>
                  See why below ↓
                </Link>
              )}
            </Flex>
          ) : holds ? (
            earliest && earliest.shift_months < 0 ? 'Holds, with years to spare' : 'Holds'
          ) : failures.simulate ? (
            ''
          ) : (
            'Running the markets…'
          )
        }
      />
      <Stat
        label={
          <Labelled text="Earliest that holds">
            {earliest && (
              <InfoPopover label="About the earliest that holds" title="Earliest that holds" rows={earliestRows} foot={`Change the target (${target}%) on Assumptions → Market risk.`}>
                The soonest ages at which the plan still holds in at least {target}% of markets. Nuggets moves everyone’s retirement together, a month at a time, keeping everything else as planned.
              </InfoPopover>
            )}
          </Labelled>
        }
        value={ways === null ? (failures.ways ? WORKER_FAILED_TEXT : 'Working it out…') : earliest === null ? 'None by 75' : agesLine(earliest.people.map((e) => ({ name: nameOf(e.person_uuid), months: e.age_months })))}
        note={ways === null ? '' : earliest === null ? 'No ages up to 75 hold' : shiftText(earliest.shift_months, earliest.people.length)}
      >
        {ways === null && failures.ways && <RetryButton onRetry={failures.ways} what="the earliest that holds" />}
      </Stat>
      <Stat
        label={
          <Labelled text="Money lasts">
            {lasts && (
              <InfoPopover label="About money lasts" title="Money lasts" rows={lasts.rows} foot="Change the planning ages on People.">
                The age when the savings run out in the middle market: half of the simulated markets do better, half worse. “Past” a planning age means they outlast it.
              </InfoPopover>
            )}
          </Labelled>
        }
        value={lasts ? lasts.value : failures.simulate ? WORKER_FAILED_TEXT : '…'}
        note={lasts?.note ?? ''}
        {...(holds ? { labelTone: short ? ('amber' as const) : ('green' as const) } : {})}
        {...(short ? { noteTone: 'amber' as const } : {})}
      />
      <Stat
        label={
          <Labelled text="Plan holds">
            {holds && (
              <InfoPopover
                label="About plan holds"
                title="Plan holds"
                rows={[
                  { label: 'Markets simulated', value: holds.paths.toLocaleString('en-US') },
                  { label: 'Held every year', value: holds.held.toLocaleString('en-US') },
                  { label: 'Short in a year, or below the target', value: (holds.paths - holds.held).toLocaleString('en-US') },
                  { label: 'Plan holds', value: shareText(holds.rate), total: true },
                ]}
                foot={`Target: ${target}%. Change the method and the target on Assumptions → Market risk.`}
              >
                Out of {holds.paths.toLocaleString('en-US')} simulated markets, the share in which no year runs short and the savings end at or above the minimum you keep. Each account grows with returns drawn for its own mix of stock, bonds and cash.
              </InfoPopover>
            )}
          </Labelled>
        }
        value={holds ? shareText(holds.rate) : failures.simulate ? WORKER_FAILED_TEXT : '…'}
        {...(holds ? { labelTone: short ? ('amber' as const) : ('green' as const) } : {})}
        {...(short ? { noteTone: 'amber' as const } : {})}
        note={holds ? `of markets · target ${target}%` : ''}
      >
        {!run && failures.simulate && <RetryButton onRetry={failures.simulate} what="the market simulation" />}
      </Stat>
    </StatBand>
  );
};

/** A what-if income the page adds to a scenario for a way (it is untaxed money the household keeps: the same, to the plan, as spending that much less). */
export const whatIfFlow = (name: string, frequency: 'annual' | 'monthly', cents: number, start: 'now' | 'retirement', end: 'retirement' | 'never'): RetirementCashFlowCreateInput => ({
  name: name.slice(0, 100),
  direction: 'income',
  kind: 'other',
  amount: (cents / 100).toFixed(2),
  frequency,
  every_n_years: null,
  start_kind: start,
  start_person_id: null,
  start_age_years: null,
  start_date: null,
  end_kind: end,
  end_person_id: null,
  end_age_years: null,
  end_date: null,
  inflation_class: 'general',
  cola_percent: null,
  essential: true,
  owner_person_id: null,
  taxable: false,
  survivor_percent: null,
});

/** One way to get there: what it is, a line under it, its result, and the change Try it makes. */
export interface Way {
  key: string;
  title: string;
  detail: string;
  answer: WayAnswer;
  change: PlanChange;
  /** The first way, drawn as the lead (the earliest ages). */
  lead?: boolean;
}

/** The ways the solve found, each on its own, as the section lists them. */
export function waysOf(model: RetirementModel, ways: RetirementWays): Way[] {
  const out: Way[] = [];
  const working = workingPeople(model);
  if (ways.earliest && ways.earliest.shift_months > 0) {
    const ages = ways.earliest.people.map((e) => e.age_months);
    out.push({
      key: 'earliest',
      title: `Retire at ${agesWords(ages)}`,
      detail: working.length > 1 ? 'The earliest ages that hold, both moved together' : 'The earliest age that holds',
      answer: ways.earliest,
      change: { people: ways.earliest.people.map((e) => ({ personUuid: e.person_uuid, data: { retirement_age_months: e.age_months } })) },
      lead: true,
    });
  }
  if (ways.save_more) {
    const s = ways.save_more;
    out.push({
      key: 'save',
      title: `Save ${projectedMoney(s.annual_cents)} more a year until ${s.until_year}`,
      detail: 'By spending that much less while working: the plan saves it with the year’s surplus',
      answer: s,
      change: { flows: [whatIfFlow(`Saving ${projectedMoney(s.annual_cents)} more a year until retirement`, 'annual', s.annual_cents, 'now', 'retirement')] },
    });
  }
  if (ways.spend_less) {
    const s = ways.spend_less;
    out.push({
      key: 'spend',
      title: `Spend ${projectedMoney(s.monthly_cents)} less a month in retirement`,
      detail: `From ${projectedMoney(s.from_monthly_cents)} to ${projectedMoney(Math.max(0, s.from_monthly_cents - s.monthly_cents))} a month in ${s.year}`,
      answer: s,
      change: { flows: [whatIfFlow(`Spending ${projectedMoney(s.monthly_cents)} less a month in retirement`, 'monthly', s.monthly_cents, 'retirement', 'never')] },
    });
  }
  if (ways.mix) {
    const m = ways.mix;
    out.push({
      key: 'mix',
      title: `Save ${projectedMoney(m.annual_cents)} more and spend ${projectedMoney(m.monthly_cents)} less`,
      detail: 'A mix of the two',
      answer: m,
      change: {
        flows: [
          whatIfFlow(`Saving ${projectedMoney(m.annual_cents)} more a year until retirement`, 'annual', m.annual_cents, 'now', 'retirement'),
          whatIfFlow(`Spending ${projectedMoney(m.monthly_cents)} less a month in retirement`, 'monthly', m.monthly_cents, 'retirement', 'never'),
        ],
      },
    });
  }
  if (ways.claim_at_70) {
    const c = ways.claim_at_70;
    const gap = ways.shortfall.gap;
    out.push({
      key: 'claim70',
      title: 'Claim Social Security at 70',
      detail: c.holds ? 'Enough on its own' : `Not enough on its own${gap ? ': the gap is before it starts' : ''}`,
      answer: c,
      change: { people: c.person_uuids.map((uuid) => ({ personUuid: uuid, data: { ss_claim_age_months: 840 } })) },
    });
  }
  return out;
}

interface GapProps {
  id: string;
  model: RetirementModel;
  run: RetirementSimulation;
  holds: PlanHolds;
  ways: RetirementWays | null;
  waysFailed?: (() => void) | undefined;
  busy: boolean;
  onTry: (way: Way) => void;
  onTryScenario: () => void;
  onUseEarliest: (way: Way) => void;
}

/**
 * When the planned ages don't hold: the result and why, where it runs short (the gap years, what is
 * drawn from savings then, the savings at the first retirement against what is needed, the
 * shortfall), and the ways to get there, each on its own with its result and Try it.
 */
export const PlanGapSection: React.FC<GapProps> = ({ id, model, run, holds, ways, waysFailed, busy, onTry, onTryScenario, onUseEarliest }) => {
  const short = ways?.shortfall ?? null;
  const nameOf = (uuid: string) => model.people.find((p) => p.uuid === uuid)?.name ?? 'Someone';
  const list = ways ? waysOf(model, ways) : [];
  const earliest = list.find((w) => w.key === 'earliest');
  const drawn = short?.drawn ?? null;
  const needed = short?.needed ?? null;
  return (
    <Box id={id} className="scroll-mt-4">
      <SectionCard
        title={
          <>
            <Text as="span" mb="1" className={`caps-label block ${TONE_TEXT.amber}`}>
              Your planned age doesn’t hold
            </Text>
            {shortHeading(model, holds)}
          </>
        }
        className="notice-bar [--notice-bar:var(--amber-9)]"
        description={shortWhy(model, ways, run, projectedMoney)}
      >
        <Grid columns={{ initial: '1', md: '2' }} className="md:divide-x divide-[var(--hairline)]">
          <Box p="5">
            <Text as="p" className="caps-label text-[var(--gray-11)]" mb="2">
              Where it runs short
            </Text>
            {ways === null ? (
              waysFailed ? (
                <Flex direction="column" gap="2" align="start">
                  <Text size="2" color="red">
                    {WORKER_FAILED_TEXT}
                  </Text>
                  <RetryButton onRetry={waysFailed} what="where it runs short" />
                </Flex>
              ) : (
                <Text size="2" color="gray">
                  Working it out…
                </Text>
              )
            ) : (
              <KeyValueList density="compact">
                {short?.gap ? (
                  <KeyValueRow
                    label={
                      <Labelled text="The gap years">
                        <InfoPopover
                          label="About the gap years"
                          title="The gap years"
                          rows={[
                            ...(short.first_retirement ? [{ label: `${nameOf(short.first_retirement.person_uuid)} retires`, value: `${short.first_retirement.year}, at ${short.first_retirement.age_years}` }] : []),
                            { label: `${nameOf(short.gap.claim.person_uuid)}’s Social Security starts`, value: `${short.gap.claim.year}, at ${short.gap.claim.age_years}` },
                            { label: 'Gap', value: `${short.gap.years} ${short.gap.years === 1 ? 'year' : 'years'}`, total: true },
                          ]}
                          foot="Change the retirement ages on People, the claim ages on Social Security."
                        >
                          The years after the first retirement before any Social Security is paid. Savings carry the household then, with what salary is left.
                        </InfoPopover>
                      </Labelled>
                    }
                    value={`${short.gap.from_year}–${short.gap.to_year} (${short.gap.years} ${short.gap.years === 1 ? 'year' : 'years'})`}
                  />
                ) : (
                  <KeyValueRow label="The gap years" value="None" note="Social Security starts by the first retirement" />
                )}
                {drawn && (
                  <KeyValueRow
                    label={
                      <Labelled text="Drawn from savings then">
                        <InfoPopover
                          label="About drawn from savings"
                          title="Drawn from savings"
                          rows={[
                            { label: 'Spending', value: exact(drawn.spending_cents) },
                            { label: 'Taxes', value: `+${exact(drawn.taxes_cents)}` },
                            { label: 'Income (salary, pensions, other)', value: `−${exact(drawn.income_cents)}` },
                            { label: 'Saved, contributions and the rest', value: `${drawn.other_cents < 0 ? '−' : '+'}${exact(Math.abs(drawn.other_cents))}` },
                            { label: 'Drawn a year', value: exact(drawn.drawn_cents), total: true },
                          ]}
                          foot={`Today’s dollars, the average of the gap’s ${drawn.years} whole ${drawn.years === 1 ? 'year' : 'years'}, at steady returns.`}
                        >
                          What the household spends in the gap years, plus the tax on the withdrawals, less the income still coming in.
                        </InfoPopover>
                      </Labelled>
                    }
                    value={`${projectedMoney(drawn.drawn_cents)} / year`}
                  />
                )}
                {needed && short?.first_retirement && (
                  <>
                    <KeyValueRow
                      label={
                        <Labelled text={`Savings at ${short.first_retirement.age_years}`}>
                          <InfoPopover
                            label="About savings needed"
                            title="Savings needed"
                            rows={[
                              { label: `Needed in ${needed.year}`, value: projectedMoney(needed.needed_cents) },
                              { label: `Projected in ${needed.year}`, value: projectedMoney(needed.projected_cents) },
                              { label: 'Short', value: projectedMoney(needed.short_cents), total: true },
                            ]}
                          >
                            The savings at the first retirement that make the plan hold in {run.target_success_percent}% of markets, everything else as planned: worked out by the same markets, solving for the savings then.
                          </InfoPopover>
                        </Labelled>
                      }
                      value={`${projectedMoney(needed.projected_cents)} of ${projectedMoney(needed.needed_cents)} needed`}
                      tone="amber"
                    />
                    <KeyValueRow label="Short by" value={`${projectedMoney(needed.short_cents)} at retirement`} tone="red" />
                  </>
                )}
              </KeyValueList>
            )}
          </Box>
          <Box p="5">
            <Text as="p" className="caps-label text-[var(--gray-11)]" mb="2">
              Ways to get there · each on its own
            </Text>
            {ways === null ? (
              <Text size="2" color="gray">
                {waysFailed ? WORKER_FAILED_TEXT : 'Working it out…'}
              </Text>
            ) : list.length === 0 ? (
              <Text size="2" color="gray">
                On the markets the ways are worked out on, the plan holds as it is: the difference is within the simulation’s noise.
              </Text>
            ) : (
              <Flex direction="column" gap="2">
                {list.map((way) => (
                  <Flex
                    key={way.key}
                    align="center"
                    justify="between"
                    gap="3"
                    p="3"
                    className={`rounded-[var(--radius-2)] border border-[var(--hairline)] ${way.lead ? 'bg-[var(--green-a2)]' : ''}`}
                  >
                    <Flex direction="column" minWidth="0">
                      <Text size="2" weight="medium">
                        {way.title}
                      </Text>
                      <Text size="1" color="gray">
                        {way.detail}
                      </Text>
                    </Flex>
                    <Flex align="center" gap="3" flexShrink="0">
                      <Text size="2" weight="bold" className={way.answer.holds ? TONE_TEXT.green : TONE_TEXT.amber}>
                        {wayRateText(way.answer)}
                      </Text>
                      <Button size="1" variant="outline" color="gray" disabled={busy} onClick={() => onTry(way)} aria-label={`Try it: ${way.title}`}>
                        Try it
                      </Button>
                    </Flex>
                  </Flex>
                ))}
                <Flex gap="2" wrap="wrap" mt="2">
                  <Button size="2" variant="outline" color="gray" disabled={busy} onClick={onTryScenario}>
                    Try them in a scenario
                  </Button>
                  {earliest && (
                    <Button size="2" disabled={busy} onClick={() => onUseEarliest(earliest)}>
                      Use {agesWords(earliest.change.people?.map((p) => p.data.retirement_age_months ?? 0) ?? [])} instead
                    </Button>
                  )}
                </Flex>
                {ways.basis === 'simulation' && (
                  <Text size="1" color="gray">
                    Each way is worked out on {ways.paths.toLocaleString('en-US')} of the plan’s markets, so its share can differ from the band’s by a point or two.
                  </Text>
                )}
              </Flex>
            )}
          </Box>
        </Grid>
      </SectionCard>
    </Box>
  );
};

/** Things to check: one list, each row leading to its fix (a tab of the plan, or the account). */
export const ThingsToCheck: React.FC<{ items: readonly CheckItem[]; tabHref: (tab: RetirementTab) => string }> = ({ items, tabHref }) =>
  items.length === 0 ? null : (
    <SectionCard label="Things to check">
      <AttentionList
        label="Things to check"
        items={items.map((item) => ({
          key: item.key,
          to: 'tab' in item.fix ? tabHref(item.fix.tab) : 'account' in item.fix ? accountEditPath(item.fix.account, item.fix.on) : `/accounts/${item.fix.accountPage}${item.fix.accountTab ? `?tab=${item.fix.accountTab}` : ''}`,
          label: item.label,
          detail: item.detail,
          tone: item.tone,
          ...(item.where ? { value: item.where } : {}),
        }))}
      />
    </SectionCard>
  );
