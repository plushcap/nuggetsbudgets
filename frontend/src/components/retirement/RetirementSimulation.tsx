import React from 'react';
import toast from 'react-hot-toast';
import { Box, Button, Flex, Heading, Text } from '@radix-ui/themes';
import { ResponsiveLine, type LineCustomSvgLayerProps } from '@nivo/line';
import {
  DEFAULT_RETIREMENT_SETTINGS,
  RETIREMENT_RETURN_RISK,
  SHORTFALL_EARLY_AGE,
  SIMULATION_METHOD_TEXT,
  SIMULATION_NOISE_PATHS,
  SIMULATION_NOISE_POINTS,
  SIMULATION_SEED_MAX,
  type ProjectionYear,
  type RetirementModel,
  type RetirementPlan,
  type RetirementSimulation,
  type SimulationBand,
} from '@nuggets/shared';
import StatBand, { Stat } from '../StatBand';
import Notice from '../Notice';
import ChartFigure from '../ChartFigure';
import { PageStack } from '../PageContainer';
import { Money, ledgerMoney } from '../LedgerMoneyFormat';
import { ChartTooltipBox, LineKey } from '../reports/TrendChart';
import { useChartTheme } from '../../hooks/useChartTheme';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useUpdateRetirementPlanMutation } from '../../hooks/queries/retirement';
import { moneyAxis } from '../../utils/moneyAxis';
import { centsToAmount } from '../../utils/currency';
import { apiErrorMessage } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { projectedMoney } from './retirementText';
import { RetryButton } from './WorkerFailure';

const NARROW = '(max-width: 519px)';

/** A share of the paths as a whole percent: "87%"; "under 1%" and "over 99%" rather than 0% or 100% unless it is. */
export function chanceText(share: number): string {
  const percent = share * 100;
  if (percent > 0 && percent < 1) return 'under 1%';
  if (percent < 100 && percent > 99) return 'over 99%';
  return `${Math.round(percent)}%`;
}

/**
 * When the money runs out, in words: by a year in half the markets, then in one in ten, each with
 * the age then of the first person alive that year (`nameOf` names them; a survivor once the first has died).
 */
export function depletionText(run: RetirementSimulation, nameOf: (uuid: string | null) => string | null): { value: string; note: string } {
  const { median_year: median, p10_year: p10, median_age: medianAge, p10_age: p10Age, depleted_share: share } = run.depletion;
  const medianName = nameOf(run.depletion.median_person_uuid);
  const p10Name = nameOf(run.depletion.p10_person_uuid);
  const age = (name: string | null, a: number | null) => (a === null || name === null ? '' : ` (${name} ${a})`);
  if (share === 0) return { value: 'In no market', note: 'no path runs out' };
  if (median !== null)
    return { value: `By ${median}`, note: `in half the markets${age(medianName, medianAge)}${p10 !== null && p10 !== median ? `; 1 in 10 by ${p10}${age(p10Name, p10Age)}` : ''}` };
  if (p10 !== null) return { value: `1 in 10 by ${p10}`, note: `${p10Name !== null && p10Age !== null ? `${p10Name} ${p10Age} then; ` : ''}most markets last the plan` };
  return { value: 'Rarely', note: `${chanceText(share)} of markets run out` };
}

/** A new seed, not the one just run: "Run again" saves it. */
export function nextSeed(current: number, random: () => number = Math.random): number {
  for (;;) {
    const seed = 1 + Math.floor(random() * SIMULATION_SEED_MAX);
    if (seed !== current && seed <= SIMULATION_SEED_MAX) return seed;
  }
}

/** One label in every so many years along the bottom. */
const yearTicks = (years: readonly number[], room: number): string[] => {
  const every = Math.max(1, Math.ceil(years.length / room));
  return years.filter((_, at) => at % every === 0).map(String);
};

/** The chart's lines: the median market and the plan at steady returns. */
type FanSeries = { id: string; color: string; data: { x: string; y: number }[] };

type Band = Pick<SimulationBand, 'year' | 'p10_cents' | 'p25_cents' | 'p75_cents' | 'p90_cents'>;

/** The bands as filled areas under the lines: 10th–90th lighter, 25th–75th darker. */
const bandLayer = (bands: readonly Band[], color: string) =>
  function BandAreas({ xScale, yScale }: LineCustomSvgLayerProps<FanSeries>) {
    const x = (year: number) => Number((xScale as unknown as (v: string) => number)(String(year)));
    const y = (cents: number) => Number((yScale as unknown as (v: number) => number)(centsToAmount(cents)));
    const area = (low: keyof Band, high: keyof Band) =>
      [
        ...bands.map((b, at) => `${at === 0 ? 'M' : 'L'}${x(b.year)},${y(b[high])}`),
        ...[...bands].reverse().map((b) => `L${x(b.year)},${y(b[low])}`),
        'Z',
      ].join(' ');
    return (
      <g>
        <path d={area('p10_cents', 'p90_cents')} fill={color} fillOpacity={0.14} />
        <path d={area('p25_cents', 'p75_cents')} fill={color} fillOpacity={0.24} />
      </g>
    );
  };

/** The total balance's percentile bands by year, with the median and the deterministic projection as lines. */
export const SimulationFanChart: React.FC<{
  run: RetirementSimulation;
  years: readonly ProjectionYear[];
  /** The bands in the dollars the years are in (the run's own, today's dollars, without). */
  bands?: readonly SimulationBand[];
  /** What the figures are in, in words: "today’s dollars", "future dollars". */
  dollars?: string;
}> = ({ run, years, bands = run.bands, dollars = 'today’s dollars' }) => {
  const chart = useChartTheme();
  const narrow = useMediaQuery(NARROW);
  const planned = new Map(years.map((y) => [y.year, y.total_balance_cents]));
  const data: FanSeries[] = [
    { id: 'Median market', color: chart.accent, data: bands.map((b) => ({ x: String(b.year), y: centsToAmount(b.p50_cents) })) },
    { id: 'As planned (steady returns)', color: chart.textStrong, data: bands.map((b) => ({ x: String(b.year), y: centsToAmount(planned.get(b.year) ?? 0) })) },
  ];
  const axis = moneyAxis([0, ...bands.map((b) => centsToAmount(b.p90_cents)), ...years.map((y) => centsToAmount(y.total_balance_cents))], 4);
  const last = bands[bands.length - 1];
  return (
    <ChartFigure
      card
      title="Savings across markets"
      summary={
        last
          ? `In ${last.year}, half the markets leave more than ${projectedMoney(last.p50_cents)}; one in ten leaves less than ${projectedMoney(last.p10_cents)} and one in ten more than ${projectedMoney(last.p90_cents)}, in ${dollars}.`
          : 'No years to show.'
      }
      note={`In ${dollars} · bands: 10th–90th and 25th–75th percentiles`}
      columns={['Year', '10th', '25th', 'Median', '75th', '90th', 'As planned']}
      rows={bands.map((b) => [
        String(b.year),
        <Money key="p10" amount={centsToAmount(b.p10_cents)} wholeUnits />,
        <Money key="p25" amount={centsToAmount(b.p25_cents)} wholeUnits />,
        <Money key="p50" amount={centsToAmount(b.p50_cents)} wholeUnits />,
        <Money key="p75" amount={centsToAmount(b.p75_cents)} wholeUnits />,
        <Money key="p90" amount={centsToAmount(b.p90_cents)} wholeUnits />,
        <Money key="plan" amount={centsToAmount(planned.get(b.year) ?? 0)} wholeUnits />,
      ])}
    >
      <Box height="300px">
        <ResponsiveLine
          data={data}
          margin={{ top: 16, right: narrow ? 16 : 28, bottom: 30, left: narrow ? 52 : 64 }}
          xScale={{ type: 'point' }}
          yScale={{ type: 'linear', min: axis.min, max: axis.max, nice: false }}
          colors={data.map((d) => d.color)}
          lineWidth={2}
          enablePoints={false}
          enableGridX={false}
          gridYValues={axis.tickValues}
          axisTop={null}
          axisRight={null}
          axisBottom={{ tickSize: 0, tickPadding: 10, tickValues: yearTicks(bands.map((b) => b.year), narrow ? 4 : 9) }}
          axisLeft={{ tickSize: 0, tickPadding: 10, tickValues: axis.tickValues, format: (value: number | string) => axis.format(Number(value)) }}
          layers={['grid', 'axes', bandLayer(bands, chart.accent), 'lines', 'markers', 'slices', 'mesh', 'legends']}
          enableSlices="x"
          sliceTooltip={({ slice }) => {
            const year = Number(slice.points[0]?.data.x ?? 0);
            const band = bands.find((b) => b.year === year);
            return (
              <ChartTooltipBox>
                <Text as="div" color="gray" className="note-text">
                  {year}
                </Text>
                {band && (
                  <>
                    <Text as="div" size="2">
                      Middle half: {projectedMoney(band.p25_cents)} to {projectedMoney(band.p75_cents)}
                    </Text>
                    <Text as="div" size="2">
                      8 in 10: {projectedMoney(band.p10_cents)} to {projectedMoney(band.p90_cents)}
                    </Text>
                  </>
                )}
                {slice.points.map((point) => (
                  <Flex key={point.id} justify="between" gap="4">
                    <Text size="2">{String(point.seriesId)}</Text>
                    <Text size="2" weight="bold" className="tabular-nums">
                      {ledgerMoney(Number(point.data.y), { wholeUnits: true })}
                    </Text>
                  </Flex>
                ))}
              </ChartTooltipBox>
            );
          }}
          theme={chart.nivo}
        />
      </Box>
      <Flex gap="4" wrap="wrap" mt="2" aria-hidden="true">
        {data.map((d) => (
          <Flex key={d.id} align="center" gap="2">
            <LineKey color={d.color} />
            <Text size="1" color="gray">
              {d.id}
            </Text>
          </Flex>
        ))}
        <Flex align="center" gap="2">
          <svg width="12" height="12" viewBox="0 0 12 12" className="shrink-0">
            <rect width="12" height="12" rx="2" fill={chart.accent} fillOpacity={0.3} />
          </svg>
          <Text size="1" color="gray">
            Middle half and 8 in 10 of markets
          </Text>
        </Flex>
      </Flex>
    </ChartFigure>
  );
};

/** The volatility and correlation assumptions, as sentences. */
export const riskText = (): string => {
  const { volatility_percent: v, correlation: c } = RETIREMENT_RETURN_RISK;
  return `Volatility a year: stock ${v.stock}%, bonds ${v.bond}%, cash ${v.cash}%. Correlations: stock and bonds ${c.stock_bond}, stock and cash ${c.stock_cash}, bonds and cash ${c.bond_cash}.`;
};

interface SimulationSectionProps {
  model: RetirementModel;
  /** The plan shown: the base, or a scenario of it. */
  plan: RetirementPlan;
  /** The base plan, whose seed "Run again" sets. */
  base: RetirementPlan;
  years: readonly ProjectionYear[];
  /** The simulation of the model (useRetirementSimulation, run once for the Overview's cards and this); null while it runs, or when it failed. */
  run: RetirementSimulation | null;
  /** Given when the simulation failed: runs it again, in a fresh worker. */
  onRetry?: (() => void) | undefined;
  /** The fan chart's bands in the dollars `years` are in (today's, the run's own, without). */
  bands?: readonly SimulationBand[] | undefined;
  /** What the chart's figures are in, in words ("today’s dollars"). */
  dollars?: string | undefined;
}

const objectOf = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/**
 * How large and how late the shortfalls are, in words: among the paths that fall short, the
 * median total short and the median first year short (with the age then of the person it is said
 * by). Null when no path falls short.
 */
export function shortfallText(run: RetirementSimulation, nameOf: (uuid: string | null) => string | null): { value: string; note: string } | null {
  const { median_total_cents: total, median_first_year: year, median_first_person_uuid: who, median_first_age: age } = run.shortfall;
  if (run.shortfall_chance === 0 || total === null) return null;
  const name = nameOf(who);
  const when = year === null ? '' : `; first short in ${year}${name !== null && age !== null ? ` (${name} ${age})` : ''}`;
  return { value: projectedMoney(total), note: `in all, the median of the markets that fall short${when}` };
}

/**
 * Market ups and downs: the plan run over many market paths (simulateRetirement, in its worker).
 * The amount first (the spending supported at the plan's confidence), the chances second (a
 * shortfall at any age, and one before 85), how large and how late a shortfall is, then the fan
 * chart and the method, the assumptions and the seed, with "Run again" to save a new one.
 *
 * "Run again" always sets the base plan's seed, which its scenarios inherit, so a scenario and
 * the base are compared on the same markets. Run from a scenario that sets a seed of its own, it
 * also clears that one, so the scenario takes the base's new seed too.
 */
const RetirementSimulationSection: React.FC<SimulationSectionProps> = ({ model, plan, base, years, run, onRetry, bands, dollars }) => {
  const update = useUpdateRetirementPlanMutation();
  const { paths, seed, target_success_percent: target } = model.settings.simulation;
  const nameOf = (uuid: string | null): string | null => model.people.find((p) => p.uuid === uuid)?.name ?? null;
  const isScenario = plan.uuid !== base.uuid;
  const ownSeed = isScenario && objectOf(plan.settings.simulation)['seed'] !== undefined;

  const runAgain = async () => {
    const baseSimulation = objectOf(base.settings.simulation);
    const baseSeed = typeof baseSimulation['seed'] === 'number' ? baseSimulation['seed'] : DEFAULT_RETIREMENT_SETTINGS.simulation.seed;
    try {
      await update.mutateAsync({ uuid: base.uuid, data: { settings: { ...base.settings, simulation: { ...baseSimulation, seed: nextSeed(baseSeed) } }, if_updated_at: base.updated_at } });
      if (ownSeed) {
        const rest = Object.fromEntries(Object.entries(objectOf(plan.settings.simulation)).filter(([key]) => key !== 'seed'));
        const others = Object.fromEntries(Object.entries(plan.settings).filter(([key]) => key !== 'simulation'));
        const settings = Object.keys(rest).length > 0 ? { ...others, simulation: rest } : others;
        await update.mutateAsync({ uuid: plan.uuid, data: { settings, if_updated_at: plan.updated_at } });
      }
    } catch (err) {
      logger.error({ err }, 'Failed to save a new simulation seed');
      toast.error(apiErrorMessage(err, 'Couldn’t run it again'));
    }
  };

  const spending = run?.confidence_spending ?? null;
  const depletion = run ? depletionText(run, nameOf) : null;
  const shortfall = run ? shortfallText(run, nameOf) : null;
  const earlyAge = run?.shortfall.early_age ?? SHORTFALL_EARLY_AGE;
  return (
    <PageStack>
      <Heading as="h2" size="4">
        Market ups and downs
      </Heading>
      {onRetry ? (
        <Notice tone="danger" title="Couldn’t run the market simulation" actions={<RetryButton onRetry={onRetry} what="the market simulation" size="2" />}>
          The simulation stopped before it answered. Retry runs it again; the answers at steady returns above don’t depend on it.
        </Notice>
      ) : (
      <StatBand surface="card" label="Market ups and downs">
        <Stat
          lead
          label={`Spending supported at ${target}% confidence`}
          value={
            !run ? (
              'Running…'
            ) : !spending ? (
              '—'
            ) : !spending.achievable ? (
              'None'
            ) : spending.capped ? (
              <>
                More than <Money amount={centsToAmount(spending.monthly_spending_cents)} wholeUnits />
              </>
            ) : (
              <Money amount={centsToAmount(spending.monthly_spending_cents)} wholeUnits />
            )
          }
          note={
            !run
              ? `${paths.toLocaleString('en-US')} market paths`
              : !spending
                ? 'not worked out for this plan'
                : !spending.achievable
                ? `not even no spending holds in ${target}% of markets`
                : `a month${spending.year === null ? '' : ` in ${spending.year}`}, today’s dollars, holding in ${target}% of markets`
          }
        />
        <Stat label="Plan as it is holds" value={run ? chanceText(run.success_rate) : '…'} note="of markets: no year short, the target met" />
        <Stat
          label="Chance of a cut"
          value={run ? chanceText(run.shortfall_chance) : '…'}
          {...(run && run.shortfall_chance > 0.25 ? { tone: 'red' as const } : {})}
          note="of markets with a year short, at any age"
        />
        <Stat
          label={`Short before ${earlyAge}`}
          value={run ? chanceText(run.shortfall.before_age_chance) : '…'}
          {...(run && run.shortfall.before_age_chance > 0.1 ? { tone: 'red' as const } : {})}
          note={`of markets first short before ${earlyAge}`}
        />
        <Stat label="How short" value={run ? (shortfall?.value ?? 'Never') : '…'} note={run ? (shortfall?.note ?? 'no market falls short') : ''} />
        <Stat label="Money runs out" value={depletion?.value ?? '…'} note={depletion?.note ?? ''} />
      </StatBand>
      )}
      <Text as="p" size="2" color="gray">
        Differences under about {SIMULATION_NOISE_POINTS} points are noise at {SIMULATION_NOISE_PATHS.toLocaleString('en-US')} paths: runs with other seeds can differ by that much.
      </Text>
      {run && <SimulationFanChart run={run} years={years} {...(bands ? { bands } : {})} {...(dollars ? { dollars } : {})} />}
      <Notice
        tone="neutral"
        title="How the markets are simulated"
        actions={
          <Button size="2" variant="soft" onClick={() => void runAgain()} loading={update.isPending}>
            Run again
          </Button>
        }
      >
        {/* Inside the callout's paragraph: spans, shown as blocks. */}
        <Flex as="span" direction="column" gap="2">
          <Text as="span" className="block" size="2">
            {SIMULATION_METHOD_TEXT}
          </Text>
          <Text as="span" className="block" size="2">
            {riskText()} {paths.toLocaleString('en-US')} paths, seed {seed}. Run again draws new markets.
          </Text>
          <Text as="span" className="block" size="2">
            {isScenario
              ? `Run again sets the seed of the base plan, ${base.name}, which its scenarios share, so this scenario and the base are compared on the same markets.${ownSeed ? ' This scenario’s own seed is cleared, so it takes the new one too.' : ''}`
              : 'Run again sets this plan’s seed, which its scenarios share unless they set their own, so they are compared on the same markets.'}
          </Text>
        </Flex>
      </Notice>
    </PageStack>
  );
};

export default RetirementSimulationSection;
