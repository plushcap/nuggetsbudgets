import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Box, Button, Flex, Link as TextLink, Select, Table, Text } from '@radix-ui/themes';
import {
  TAG_REPORT_FLOW_MEASURES,
  TAG_REPORT_FLOW_MEASURE_LABELS,
  amountCents,
  budgetExpenseType,
  calculateActualRemaining,
  centsAmount,
} from '@nuggets/shared';
import type { BudgetPeriodItem, SankeyDrilldownItem, SankeyFlowMeasure, SankeyResponse } from '../services/api';
import { useBudgetPeriodItemsQuery, useBudgetPeriodsQuery, useReportRootsQuery, useSankeyReportQuery } from '../hooks/queries';
import { useBudgetPeriodSelection, periodLabel } from '../hooks/useBudgetPeriodSelection';
import { useChartTheme } from '../hooks/useChartTheme';
import { oneOf } from '../utils/vocabularyOptions';
import { formatCalendarDate, todayLocal } from '../utils/dateUtils';
import { EMPTY_LIST } from '../utils/emptyList';
import { periodKey } from '../utils/budgetPeriods';
import { csvAmount, csvOf, fileNamePart, type CsvColumn } from '../utils/reportCsv';
import ExportCsvButton, { type CsvFile } from '../components/reports/ExportCsvButton';
import PageContainer, { PageStack } from '../components/PageContainer';
import ReportHeader from '../components/ReportHeader';
import ReportTabs from '../components/ReportTabs';
import PageLoader from '../components/PageLoader';
import RadixDatePicker from '../components/RadixDatePicker';
import ChartFigure from '../components/ChartFigure';
import SectionCard from '../components/SectionCard';
import EmptyState from '../components/EmptyState';
import Notice from '../components/Notice';
import FilterBar, { FilterChip, FilterField } from '../components/FilterBar';
import TableCard, { MoneyCell, MoneyHeaderCell, RowLink, TableRow } from '../components/TableCard';
import { Money, ledgerMoney } from '../components/LedgerMoneyFormat';
import { TONE_TEXT } from '../components/displayTones';
import { SMALL_TEXT, cx } from '../components/templateStyles';
import FlowDiagram, { type FlowLink, type FlowNode } from '../components/reports/FlowDiagram';

/** The namespace select's value for the budget method: the report's own view, at `/reports/sankey`. */
const BUDGET_METHOD = 'budget-method';
/** The query parameter that names the block the table is drilled into. */
const NODE_PARAM = 'node';
/** A tag namespace's report of one budget period (its uuid): the transactions filed under it. */
const PERIOD_PARAM = 'budget_period';

const HEADER = {
  eyebrow: 'Insights · Money flow',
  title: 'Where the money went',
} as const;

type ReportRoot = NonNullable<ReturnType<typeof useReportRootsQuery>['data']>[number];

const ruleLabel = (rule: SankeyDrilldownItem['rule_applied']): string => {
  switch (rule) {
    case 'income_transactions': return 'Income transactions';
    case 'rollover_allocation': return 'Rollover allocation';
    case 'expense_transactions': return 'Expense transactions';
    case 'actual_override': return 'Actual (override)';
    case 'allocated_override': return 'Allocated (override)';
    default: return rule;
  }
};

/**
 * Default to "today" and the first of the same month, both local days.
 */
const firstOfMonthISO = () => `${todayLocal().slice(0, 7)}-01`;

/** A range of days as "Nov 1 – Nov 14, 2026". */
const rangeText = (start: string | null, end: string | null): string => {
  const day = (value: string, year: boolean) =>
    formatCalendarDate(value, 'en-US', year ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });
  if (start && end) return `${day(start, start.slice(0, 4) !== end.slice(0, 4))} – ${day(end, true)}`;
  if (start) return `From ${day(start, true)}`;
  if (end) return `Through ${day(end, true)}`;
  return 'All dates';
};

/**
 * What a report counts, as the server says it picked them: "Transactions filed under November
 * 2026" (a budget period: what closing it locks), or "Transactions dated Nov 1 – Nov 14, 2026".
 */
const basisText = (period: Pick<SankeyResponse['period'], 'basis' | 'budget_period_name' | 'start_date' | 'end_date'>): string =>
  period.basis === 'budget_period' && period.budget_period_name
    ? `Transactions filed under ${period.budget_period_name}`
    : period.start_date || period.end_date
      ? `Transactions dated ${rangeText(period.start_date, period.end_date).replace(/^(From|Through)/, (word) => word.toLowerCase())}`
      : 'Transactions of every date';

/**
 * A part of the income as "36.2%", from whole cents, rounded to a tenth in whole numbers (as a
 * float, 7.55 printed as 7.5); nothing to say without income, or for a part below zero.
 */
const shareText = (cents: number, incomeCents: number): string =>
  incomeCents > 0 && cents >= 0 ? `${(Math.round((cents * 1000) / incomeCents) / 10).toFixed(1)}%` : '—';

/** The diagram's height for its number of blocks: the design's 220px for a handful, taller for a tag tree. */
const diagramHeight = (blocks: number): number => Math.min(720, Math.max(220, blocks * 36));

// ---- The page's frame, shared by both views ------------------------------------------------

interface FrameProps {
  description: string;
  /** The table's CSV, once there is one to export. */
  csv?: CsvFile | null;
  children: React.ReactNode;
}

const Frame: React.FC<FrameProps> = ({ description, csv, children }) => (
  <PageContainer>
    <ReportHeader eyebrow={HEADER.eyebrow} title={HEADER.title} description={description} {...(csv ? { actions: <ExportCsvButton files={[csv]} /> } : {})} />
    <PageStack>
      <ReportTabs />
      {children}
    </PageStack>
  </PageContainer>
);

interface NamespaceFieldProps {
  roots: readonly ReportRoot[];
  value: string;
  onChange: (value: string) => void;
}

/** The namespace: the budget method itself, or a tag marked as a report namespace. */
const NamespaceField: React.FC<NamespaceFieldProps> = ({ roots, value, onChange }) => (
  <FilterField label="Namespace" htmlFor="sankey-namespace">
    <Select.Root size="2" value={value} onValueChange={onChange}>
      <Select.Trigger id="sankey-namespace" />
      <Select.Content>
        <Select.Item value={BUDGET_METHOD}>Budget method</Select.Item>
        {roots.map((root) => (
          <Select.Item key={root.uuid} value={root.uuid}>
            {root.name} ({root.budget_item_tagging_count} tagged)
          </Select.Item>
        ))}
      </Select.Content>
    </Select.Root>
  </FilterField>
);

/** A step of the table's trail: a link back to that level, or where the table is now. */
interface Crumb {
  label: string;
  /** The `node` parameter's value for that level; null for the top. Left out for the current level. */
  node?: string | null;
}

/** One line of the table. */
interface FlowRow {
  key: string;
  label: string;
  /** A line under the name ("Expense transactions"). */
  detail?: string;
  /** The block's colour in the diagram. */
  color?: string;
  /** Drill into this block: the `node` parameter's value. */
  node?: string;
  /** Or where the line leads: a budget item's page. */
  to?: string;
  amount: number;
  /** Its share of income, as text. */
  share: string;
}

interface FlowTableProps {
  /** The first column's heading ("Destination", "Tag", "Budget item"). */
  column: string;
  trail: readonly Crumb[];
  rows: readonly FlowRow[];
  /** What the table says with no rows. */
  emptyText: string;
  footer?: React.ReactNode;
}

const FLOW_COLUMNS: readonly CsvColumn<FlowRow & { level: string }>[] = [
  { name: 'level', value: (row) => row.level },
  { name: 'name', value: (row) => row.label },
  { name: 'detail', value: (row) => row.detail ?? '' },
  { name: 'amount', value: (row) => csvAmount(row.amount) },
  { name: 'share_of_income', value: (row) => (row.share === '—' ? '' : row.share) },
];

/** The table as it stands (its level, by its trail, and its rows) as CSV: what the page shows. */
export const flowCsv = (trail: readonly Crumb[], rows: readonly FlowRow[]): string => {
  const level = trail.map((crumb) => crumb.label).join(' / ');
  return csvOf(FLOW_COLUMNS, rows.map((row) => ({ ...row, level })));
};

/** The link that sets (or clears) the drilled block, keeping the rest of the address. */
const useNodeLink = () => {
  const [searchParams] = useSearchParams();
  return (node: string | null): string => {
    const next = new URLSearchParams(searchParams);
    if (node === null) next.delete(NODE_PARAM);
    else next.set(NODE_PARAM, node);
    const query = next.toString();
    return query ? `?${query}` : '?';
  };
};

/**
 * The diagram's numbers: each block the money went to, its amount and its share of income. A
 * block with more inside it is a link that drills in; the trail above the rows leads back out.
 */
const FlowTable: React.FC<FlowTableProps> = ({ column, trail, rows, emptyText, footer }) => {
  const nodeLink = useNodeLink();
  return (
    <TableCard
      label="Where the money went"
      minWidth="0"
      {...(trail.length > 1
        ? {
            toolbar: (
              <Flex asChild align="center" gap="2" wrap="wrap" px="4" py="3" className="border-b border-[var(--hairline)]">
                <nav aria-label="Drill-down trail">
                  {trail.map((crumb, at) => (
                    <React.Fragment key={`${crumb.label}-${at}`}>
                      {at > 0 && (
                        <Text color="gray" aria-hidden="true" className={SMALL_TEXT}>
                          /
                        </Text>
                      )}
                      {crumb.node !== undefined ? (
                        <TextLink asChild color="gray" underline="hover" className={SMALL_TEXT}>
                          <Link to={nodeLink(crumb.node)} replace>
                            {crumb.label}
                          </Link>
                        </TextLink>
                      ) : (
                        <Text weight="medium" aria-current="page" className={SMALL_TEXT}>
                          {crumb.label}
                        </Text>
                      )}
                    </React.Fragment>
                  ))}
                </nav>
              </Flex>
            ),
          }
        : {})}
      {...(rows.length === 0 ? { empty: <EmptyState bare compact level="none" title={emptyText} /> } : {})}
      {...(footer ? { footer } : {})}
    >
      <Table.Header>
        <Table.Row>
          <Table.ColumnHeaderCell>{column}</Table.ColumnHeaderCell>
          <MoneyHeaderCell>Amount</MoneyHeaderCell>
          <MoneyHeaderCell>% of income</MoneyHeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {rows.map((row) => (
          <TableRow key={row.key}>
            <Table.RowHeaderCell>
              <Flex align="center" gap="2">
                {row.color && (
                  <Box
                    as="span"
                    display="inline-block"
                    flexShrink="0"
                    width="10px"
                    height="10px"
                    aria-hidden="true"
                    style={{ /* lint:guard colour: the block's colour in the diagram */ backgroundColor: row.color }}
                  />
                )}
                <Flex direction="column" minWidth="0">
                  {row.node !== undefined ? (
                    <RowLink to={nodeLink(row.node)} replace>
                      {row.label}
                    </RowLink>
                  ) : row.to ? (
                    <RowLink to={row.to}>{row.label}</RowLink>
                  ) : (
                    <Text weight="medium">{row.label}</Text>
                  )}
                  {row.detail && (
                    <Text color="gray" className={SMALL_TEXT}>
                      {row.detail}
                    </Text>
                  )}
                </Flex>
              </Flex>
            </Table.RowHeaderCell>
            <MoneyCell>
              <Money amount={row.amount} tone="negative" />
            </MoneyCell>
            <Table.Cell justify="end" className="whitespace-nowrap">
              <Text color="gray">{row.share}</Text>
            </Table.Cell>
          </TableRow>
        ))}
      </Table.Body>
    </TableCard>
  );
};

interface DiagramCardProps {
  /** The card's heading: the days the diagram covers. */
  title: string;
  summary: string;
  nodes: readonly FlowNode[];
  links: readonly FlowLink[];
  /** What the card says when there is nothing to draw. */
  emptyText: string;
  /** The widest the diagram gets (px); the card's width without one. */
  maxWidth?: number;
  onNodeClick: (id: string) => void;
}

/**
 * The diagram in its card. A phone opens on the table: the diagram is a tap away ("Show
 * diagram"), since a flow diagram 350px wide says little.
 */
const DiagramCard: React.FC<DiagramCardProps> = ({ title, summary, nodes, links, emptyText, maxWidth, onNodeClick }) => {
  const [shownOnPhone, setShownOnPhone] = useState(false);
  const nodeName = (id: string) => nodes.find((node) => node.id === id)?.name ?? id;
  return (
    <>
      <Box className="sm:hidden">
        <Button size="2" variant="soft" color="gray" aria-expanded={shownOnPhone} onClick={() => setShownOnPhone((shown) => !shown)}>
          {shownOnPhone ? 'Hide diagram' : 'Show diagram'}
        </Button>
      </Box>
      <Box className={cx(!shownOnPhone && 'max-sm:hidden')}>
        {links.length > 0 ? (
          <ChartFigure
            card
            title={title}
            note="Click a block to drill in"
            summary={summary}
            columns={['From', 'To', 'Amount']}
            rows={links.map((link) => [nodeName(link.source), nodeName(link.target), <Money key="amount" amount={link.value} />])}
          >
            <FlowDiagram nodes={nodes} links={links} height={diagramHeight(nodes.length)} {...(maxWidth ? { maxWidth } : {})} onNodeClick={onNodeClick} />
          </ChartFigure>
        ) : (
          <SectionCard label={title} flush padded>
            <EmptyState bare compact level="none" title={emptyText} />
          </SectionCard>
        )}
      </Box>
    </>
  );
};

// ---- The budget method ----------------------------------------------------------------------

/** The budget method's blocks: income, and the four places it goes. */
type MethodPart = 'income' | 'spending' | 'envelopes' | 'goals' | 'left';

/** What each block is called. What is left is "this month's" only for the household's month today, as on the Reports page. */
const methodLabels = (periodName: string, isCurrentMonth: boolean): Record<MethodPart, string> => ({
  income: 'Income',
  spending: 'Monthly spending',
  envelopes: 'Envelopes',
  goals: 'Goals',
  left: isCurrentMonth || !periodName ? 'Left this month' : `Left in ${periodName}`,
});

/** The parts a table can drill into: the ones made of budget items. */
const DRILLABLE: readonly MethodPart[] = ['income', 'spending', 'envelopes', 'goals'];

/**
 * A part's budget items and what each adds to it, largest first, by the same rules as
 * calculateActualRemaining: income and monthly expenses by what actually moved, envelopes and
 * goals by what the period budgets for them.
 */
const partItems = (items: readonly BudgetPeriodItem[], part: MethodPart): { item: BudgetPeriodItem; cents: number }[] => {
  const { Income, Savings, Expense } = budgetExpenseType.enum;
  const picked = items.flatMap((item) => {
    if (part === 'income' && item.expense_type === Income) return [{ item, cents: amountCents(item.calculated_actual) }];
    if (part === 'goals' && item.expense_type === Savings) return [{ item, cents: amountCents(item.calculated_budget) }];
    // Spending is pre-signed (negative): what was spent is its opposite.
    if (part === 'spending' && item.expense_type === Expense && item.type === 'Monthly') return [{ item, cents: -amountCents(item.calculated_actual) || 0 }];
    if (part === 'envelopes' && item.expense_type === Expense && item.type === 'Envelope') return [{ item, cents: amountCents(item.calculated_budget) }];
    return [];
  });
  return picked.filter((entry) => entry.cents !== 0).sort((a, b) => b.cents - a.cents || a.item.budget_item_name.localeCompare(b.item.budget_item_name));
};

interface MethodViewProps {
  roots: readonly ReportRoot[];
}

/**
 * The budget method's own flow, the report's default view: the selected period's income into
 * what monthly expenses spent, what envelopes plan, what goals save and what is left, the four
 * parts of the Budget page's "Actual" remaining (calculateActualRemaining). It reads the one
 * selected budget period, so the header's stepper changes its month.
 */
const BudgetMethodView: React.FC<MethodViewProps> = ({ roots }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const chart = useChartTheme();
  const periodsQuery = useBudgetPeriodsQuery();
  const { currentPeriod, isCurrentMonth } = useBudgetPeriodSelection(periodsQuery.data ?? EMPTY_LIST);
  // The page says so itself when the figures don't load.
  const itemsQuery = useBudgetPeriodItemsQuery(currentPeriod?.uuid, undefined, { meta: { suppressErrorToast: true } });
  const items = itemsQuery.data?.data ?? EMPTY_LIST;
  const periodName = currentPeriod ? periodLabel(currentPeriod) : '';
  const labels = methodLabels(periodName, isCurrentMonth);

  const drilled = oneOf(DRILLABLE, searchParams.get(NODE_PARAM)) ?? null;
  const setNode = (node: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (node === null) next.delete(NODE_PARAM);
    else next.set(NODE_PARAM, node);
    setSearchParams(next, { replace: true });
  };

  // A tag namespace opens on this period: the transactions filed under it, as this view counts them.
  const openNamespace = (value: string) => {
    if (value === BUDGET_METHOD) return;
    const query = currentPeriod ? `?${new URLSearchParams({ [PERIOD_PARAM]: currentPeriod.uuid }).toString()}` : '';
    navigate(`/reports/sankey/${value}${query}`);
  };

  const remaining = useMemo(() => calculateActualRemaining(items), [items]);
  const incomeCents = amountCents(remaining.actualIncome);
  const partCents: Record<MethodPart, number> = {
    income: incomeCents,
    spending: -amountCents(remaining.monthlyActual) || 0,
    envelopes: amountCents(remaining.envelopeBudgetAmount),
    goals: amountCents(remaining.savingsBudgetAmount),
    left: amountCents(remaining.remaining),
  };
  const [ink, gold, blue] = chart.series;
  const partColor: Record<MethodPart, string> = {
    income: ink ?? chart.accent,
    spending: ink ?? chart.accent,
    envelopes: gold ?? chart.accent,
    goals: blue ?? chart.accent,
    left: chart.series[7] ?? chart.axis,
  };
  const destinations: readonly MethodPart[] = ['spending', 'envelopes', 'goals', 'left'];
  // Only what went somewhere is a band: a part of nothing, or less than nothing, has none.
  const flowing = destinations.filter((part) => partCents[part] > 0);
  const nodes: FlowNode[] = flowing.length
    ? (['income', ...flowing] as const).map((part) => ({ id: part, name: labels[part], nodeColor: partColor[part] }))
    : [];
  const links: FlowLink[] = flowing.map((part) => ({
    source: 'income',
    target: part,
    value: centsAmount(partCents[part]),
    startColor: partColor[part],
    endColor: partColor[part],
  }));

  const filters = (
    <FilterBar label="Report options">
      <NamespaceField roots={roots} value={BUDGET_METHOD} onChange={openNamespace} />
      {currentPeriod && (
        <Text color="gray" className={SMALL_TEXT}>
          {basisText({ basis: 'budget_period', budget_period_name: periodName, start_date: currentPeriod.start_date, end_date: currentPeriod.end_date })}
        </Text>
      )}
    </FilterBar>
  );

  let body: React.ReactNode;
  let csv: CsvFile | null = null;
  if (periodsQuery.isError || itemsQuery.isError) {
    const retry = () => {
      if (periodsQuery.isError) void periodsQuery.refetch();
      if (itemsQuery.isError) void itemsQuery.refetch();
    };
    body = (
      <Flex direction="column" align="start" gap="3">
        <Notice tone="danger" title="This period's figures didn't load">
          Try again in a moment.
        </Notice>
        <Button size="2" variant="soft" color="gray" onClick={retry} loading={periodsQuery.isRefetching || itemsQuery.isRefetching}>
          Try again
        </Button>
      </Flex>
    );
  } else if (periodsQuery.isLoading || (currentPeriod && !itemsQuery.data)) {
    body = <PageLoader label="Loading report…" />;
  } else if (!currentPeriod) {
    body = (
      <EmptyState
        title="No budget period yet"
        description="Once the ledger has a budget month, this report shows where its income went."
        action={
          <Button asChild variant="soft" color="gray">
            <Link to="/budgets">Open budget</Link>
          </Button>
        }
      />
    );
  } else {
    const rows: FlowRow[] = drilled
      ? partItems(items, drilled).map(({ item, cents }) => ({
          key: item.uuid,
          label: item.budget_item_name,
          to: `/budget-items/${item.budget_item_uuid}/view`,
          amount: centsAmount(cents),
          share: shareText(cents, incomeCents),
        }))
      : destinations.map((part) => ({
          key: part,
          label: labels[part],
          color: partColor[part],
          // A part with budget items behind it drills in; what is left is only a figure.
          ...(part !== 'left' && partItems(items, part).length > 0 ? { node: part } : {}),
          amount: centsAmount(partCents[part]),
          share: shareText(partCents[part], incomeCents),
        }));
    const trail: Crumb[] = drilled ? [{ label: 'All destinations', node: null }, { label: labels[drilled] }] : [{ label: 'All destinations' }];
    csv = {
      label: 'Where the money went',
      fileName: `money-flow-${periodKey(currentPeriod)}${drilled ? `-${drilled}` : ''}.csv`,
      build: () => flowCsv(trail, rows),
    };
    const summary =
      `Of ${ledgerMoney(remaining.actualIncome)} income in ${periodName}: ` +
      `${ledgerMoney(centsAmount(partCents.spending))} monthly spending, ${ledgerMoney(centsAmount(partCents.envelopes))} envelopes, ` +
      `${ledgerMoney(centsAmount(partCents.goals))} goals, ${ledgerMoney(centsAmount(partCents.left))} left.`;
    body = (
      <>
        <DiagramCard
          title={periodName}
          summary={summary}
          nodes={nodes}
          links={links}
          emptyText={`No income or spending is recorded for ${periodName} yet.`}
          maxWidth={720}
          onNodeClick={(id) => {
            const part = oneOf(DRILLABLE, id);
            if (part && partItems(items, part).length > 0) setNode(part === drilled ? null : part);
          }}
        />
        <FlowTable
          column={drilled ? 'Budget item' : 'Destination'}
          trail={trail}
          rows={rows}
          emptyText="No budget items here."
          footer={
            <Flex align="center" justify="between" gap="3" wrap="wrap" className={SMALL_TEXT}>
              <Text color="gray">
                Income this period: <Money amount={remaining.actualIncome} className="font-semibold text-[var(--gray-12)]" />
              </Text>
              {drilled !== 'income' && partItems(items, 'income').length > 0 && (
                <TextLink asChild underline="always">
                  <Link to={`?${new URLSearchParams({ ...Object.fromEntries(searchParams), [NODE_PARAM]: 'income' }).toString()}`} replace>
                    See income sources
                  </Link>
                </TextLink>
              )}
            </Flex>
          }
        />
      </>
    );
  }

  return (
    <Frame description="Income flowing into spending, envelopes and goals." csv={csv}>
      {filters}
      {body}
      {roots.length === 0 && (
        <Notice tone="neutral" title="Flows by tag">
          To see money flow through your own tags, mark a top-level tag as a report namespace on the{' '}
          <TextLink asChild underline="always">
            <Link to="/tags">Tags page</Link>
          </TextLink>
          , then tag budget items inside it.
        </Notice>
      )}
    </Frame>
  );
};

// ---- A tag namespace ------------------------------------------------------------------------

const tagNode = (uuid: string): string => `tag:${uuid}`;

/**
 * Address settings of earlier versions: `direction` (the page before the redesign wrote it for a
 * toggle that changed nothing) and `flip`. Money always flows left to right, so neither is read;
 * both are dropped when the address next changes.
 */
const OLD_PARAMS = ['direction', 'flip'] as const;
const UNTAGGED = 'untagged';

/** A block's id in the address (`?node=`): its tag's uuid, or 'untagged'. */
const nodeParam = (id: string): string => (id.startsWith('tag:') ? id.slice('tag:'.length) : id);

interface TagViewProps {
  rootTagUuid: string;
  roots: readonly ReportRoot[];
}

/** The tree the report's links draw: each block's parent, and the blocks under each. */
const tagTree = (data: SankeyResponse) => {
  const level = new Map(data.nodes.map((node) => [node.id, node.level]));
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, { id: string; value: number }[]>();
  for (const link of data.links) {
    // An income branch's links run child to parent, an outflow branch's parent to child:
    // the end with the lower level is the parent either way. 'untagged' hangs off the root.
    const sourceIsParent = link.target === UNTAGGED || (level.get(link.source) ?? 0) < (level.get(link.target) ?? 0);
    const [parent, child] = sourceIsParent ? [link.source, link.target] : [link.target, link.source];
    parentOf.set(child, parent);
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), { id: child, value: link.value }]);
  }
  return { parentOf, childrenOf };
};

/**
 * Money flow through a namespace of tags, over a range of days: the diagram of its tag tree,
 * and under it the tags at one level with their amounts, which drill down to the budget items
 * behind a tag.
 */
const TagNamespaceView: React.FC<TagViewProps> = ({ rootTagUuid, roots }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const chart = useChartTheme();

  // URL-bound state: a budget period (the transactions filed under it), else a range of days.
  const periodUuid = searchParams.get(PERIOD_PARAM) || null;
  const startDate = searchParams.get('start_date') || firstOfMonthISO();
  const endDate = searchParams.get('end_date') || todayLocal();
  const includeUntagged = searchParams.get('include_untagged') !== 'false';
  const includeTransfers = searchParams.get('include_transfers') === 'true';
  // A measure the server takes, or the namespace's own: a URL's other spelling ('Actual')
  // would be refused (400), so it reads as none.
  const measureOverride: SankeyFlowMeasure | null = oneOf(TAG_REPORT_FLOW_MEASURES, searchParams.get('flow_measure')) ?? null;

  // Inline error UI below handles failures, so suppress the global error toast.
  const sankeyQuery = useSankeyReportQuery(
    rootTagUuid,
    {
      ...(periodUuid ? { budget_period_uuid: periodUuid } : { start_date: startDate, end_date: endDate }),
      include_untagged: includeUntagged,
      include_transfers: includeTransfers,
      ...(measureOverride ? { flow_measure_override: measureOverride } : {}),
    },
    { meta: { suppressErrorToast: true } },
  );
  const data = sankeyQuery.data ?? null;

  const updateParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(searchParams);
    for (const old of OLD_PARAMS) next.delete(old);
    if (value === null || value === '') next.delete(key);
    else next.set(key, value);
    setSearchParams(next, { replace: true });
  };
  // A day chosen: the report is by dates from now on, starting from the period's days.
  const pickedPeriod = periodUuid && data?.period.basis === 'budget_period' ? data.period : null;
  const shownStart = pickedPeriod?.start_date ?? startDate;
  const shownEnd = pickedPeriod?.end_date ?? endDate;
  const updateDay = (key: 'start_date' | 'end_date', day: string) => {
    const next = new URLSearchParams(searchParams);
    next.delete(PERIOD_PARAM);
    next.set('start_date', key === 'start_date' ? day : shownStart);
    next.set('end_date', key === 'end_date' ? day : shownEnd);
    setSearchParams(next, { replace: true });
  };

  const handleNamespaceChange = (value: string) => {
    // The drilled block is this namespace's own: another namespace starts at its top.
    const next = new URLSearchParams(searchParams);
    next.delete(NODE_PARAM);
    for (const old of OLD_PARAMS) next.delete(old);
    // Back to the budget method: on the month these days start in, the one it was opened from,
    // not whichever month the session last chose elsewhere.
    const month = (searchParams.get('start_date') ?? data?.period.start_date)?.slice(0, 7);
    if (value === BUDGET_METHOD) navigate(month ? `/reports/sankey?period=${month}` : '/reports/sankey');
    else navigate(`/reports/sankey/${value}?${next.toString()}`);
  };

  const diagram = useMemo((): { nodes: FlowNode[]; links: FlowLink[] } => {
    if (!data) return { nodes: [], links: [] };
    // Each node carries the tag's own color (set on the Tags page) so the
    // Sankey is colored per-tag. The synthetic "untagged" node ships a neutral
    // gray from the backend. Links inherit a gradient from source→target.
    const isValidHex = (c?: string | null) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c);
    return {
      nodes: data.nodes.map((n) => ({ id: n.id, name: n.label, nodeColor: isValidHex(n.color) ? n.color : chart.axis })),
      // As the server sent them: money flows left to right, income on the left, the namespace in
      // the middle, what it went to on the right.
      links: data.links,
    };
  }, [data, chart.axis]);

  const filters = (
    <FilterBar label="Report options">
      <NamespaceField roots={roots} value={rootTagUuid} onChange={handleNamespaceChange} />
      <Flex align="center" gap="2">
        <Text as="span" id="sankey-start" color="gray" className={SMALL_TEXT}>
          From
        </Text>
        <RadixDatePicker size="2" whileInvalid="keep" aria-labelledby="sankey-start" value={shownStart} onChange={(d) => updateDay('start_date', d)} />
      </Flex>
      <Flex align="center" gap="2">
        <Text as="span" id="sankey-end" color="gray" className={SMALL_TEXT}>
          To
        </Text>
        <RadixDatePicker size="2" whileInvalid="keep" aria-labelledby="sankey-end" value={shownEnd} onChange={(d) => updateDay('end_date', d)} />
      </Flex>
      <FilterField label="Measure" htmlFor="sankey-measure">
        <Select.Root size="2" value={measureOverride ?? 'default'} onValueChange={(value) => updateParam('flow_measure', value === 'default' ? null : value)}>
          <Select.Trigger id="sankey-measure" />
          <Select.Content>
            <Select.Item value="default">
              {/* Short, so the bar stays one row at 1440px: the namespace's own measure. */}
              {data && !measureOverride ? `Default (${TAG_REPORT_FLOW_MEASURE_LABELS[data.namespace.flow_measure]})` : 'Default'}
            </Select.Item>
            {TAG_REPORT_FLOW_MEASURES.map((m) => (
              <Select.Item key={m} value={m}>
                {TAG_REPORT_FLOW_MEASURE_LABELS[m]}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </FilterField>
      <FilterChip pressed={includeUntagged} onPressedChange={(pressed) => updateParam('include_untagged', pressed ? null : 'false')}>
        Untagged
      </FilterChip>
      <FilterChip pressed={includeTransfers} onPressedChange={(pressed) => updateParam('include_transfers', pressed ? 'true' : null)}>
        Transfers
      </FilterChip>
    </FilterBar>
  );

  let body: React.ReactNode;
  let csv: CsvFile | null = null;
  if (sankeyQuery.isError) {
    body = (
      <Flex direction="column" align="start" gap="3">
        <Notice tone="danger" title="The report didn't load">
          {(sankeyQuery.error as Error | null)?.message || 'Failed to load report'}
        </Notice>
        <Button size="2" variant="soft" color="gray" onClick={() => void sankeyQuery.refetch()} loading={sankeyQuery.isRefetching}>
          Try again
        </Button>
      </Flex>
    );
  } else if (!data) {
    body = sankeyQuery.isLoading ? <PageLoader label="Loading report…" /> : null;
  } else {
    const { parentOf, childrenOf } = tagTree(data);
    const rootId = tagNode(data.namespace.uuid);
    const label = (id: string) => data.nodes.find((node) => node.id === id)?.label ?? id;
    const colorOf = (id: string) => diagram.nodes.find((node) => node.id === id)?.nodeColor;
    // The drilled block, when this report has it; else the namespace itself.
    const asked = searchParams.get(NODE_PARAM);
    const askedId = asked === null ? null : asked === UNTAGGED ? UNTAGGED : tagNode(asked);
    const currentId = askedId && askedId !== rootId && data.nodes.some((node) => node.id === askedId) ? askedId : rootId;
    const trailIds: string[] = [];
    for (let at: string | undefined = currentId; at !== undefined && trailIds.length <= data.nodes.length; at = parentOf.get(at)) trailIds.unshift(at);
    const trail: Crumb[] = trailIds.map((id, at) =>
      at === trailIds.length - 1 ? { label: label(id) } : { label: label(id), node: id === rootId ? null : nodeParam(id) },
    );
    const incomeCents = amountCents(data.totals.balance_check.income_total);
    const directItems = data._drilldown[nodeParam(currentId)] ?? EMPTY_LIST;
    // The Untagged block is the server's one total for everything untagged, the untagged income
    // added to the untagged outflow. With income in it (an item that added money: its
    // contribution is above zero) it is no share of income: it read 140% beside rows that are.
    const untaggedHasIncome = (data._drilldown[UNTAGGED] ?? EMPTY_LIST).some((item) => amountCents(item.contribution) > 0);
    // A tag's items all take money out, so their sizes are listed plain. A list that also has
    // items that brought money in (Untagged can) keeps each one's sign, or a paycheck and a
    // mortgage payment read alike.
    const itemsMixed = directItems.some((item) => amountCents(item.contribution) > 0) && directItems.some((item) => amountCents(item.contribution) < 0);
    const canDrill = (id: string) => (childrenOf.get(id)?.length ?? 0) > 0 || (data._drilldown[nodeParam(id)]?.length ?? 0) > 0;
    const rows: FlowRow[] = [
      ...(childrenOf.get(currentId) ?? []).map((child) => ({
        key: child.id,
        label: label(child.id),
        ...(colorOf(child.id) ? { color: colorOf(child.id) as string } : {}),
        ...(canDrill(child.id) ? { node: nodeParam(child.id) } : {}),
        amount: child.value,
        share: child.id === UNTAGGED && untaggedHasIncome ? '—' : shareText(amountCents(child.value), incomeCents),
      })),
      // The budget items tagged with this very tag, and what each adds.
      ...directItems.map((item) => ({
        key: item.budget_item_uuid,
        label: item.budget_item_name,
        detail: ruleLabel(item.rule_applied),
        to: `/budget-items/${item.budget_item_uuid}/view`,
        amount: itemsMixed ? item.contribution : Math.abs(item.contribution),
        share: shareText(Math.abs(amountCents(item.contribution)), incomeCents),
      })),
    ];
    csv = {
      label: 'Where the money went',
      fileName: `money-flow-${fileNamePart(data.namespace.name)}-${data.period.start_date ?? 'start'}-to-${data.period.end_date ?? 'end'}.csv`,
      build: () => flowCsv(trail, rows),
    };
    const { income_total, outflow_total, unallocated_residual } = data.totals.balance_check;
    const balanced = Math.abs(unallocated_residual) < 0.01;
    const flows = diagram.links.length;
    body = (
      <>
        <DiagramCard
          title={`${data.namespace.name} · ${data.period.basis === 'budget_period' && data.period.budget_period_name ? data.period.budget_period_name : rangeText(data.period.start_date, data.period.end_date)}`}
          summary={`${flows} ${flows === 1 ? 'flow' : 'flows'} between ${diagram.nodes.length} tags; income ${ledgerMoney(income_total)}, outflow ${ledgerMoney(outflow_total)}.`}
          nodes={diagram.nodes}
          links={diagram.links}
          emptyText="Nothing to chart for this period. Tag some budget items and try again."
          onNodeClick={(id) => updateParam(NODE_PARAM, id === rootId || id === currentId ? null : nodeParam(id))}
        />
        <FlowTable
          column={currentId === rootId ? 'Tag' : 'Tag or budget item'}
          trail={trail}
          rows={rows}
          emptyText="No contributing items."
          footer={
            <Flex gapX="5" gapY="1" wrap="wrap" className={SMALL_TEXT}>
              <Text color="gray">
                Income <Money amount={income_total} />
              </Text>
              <Text color="gray">
                Outflow <Money amount={outflow_total} />
              </Text>
              <Text className={balanced ? TONE_TEXT.green : TONE_TEXT.amber}>
                Residual <Money amount={unallocated_residual} />
              </Text>
              {data.totals.untagged_total > 0 && (
                <Text color="gray">
                  Untagged <Money amount={data.totals.untagged_total} />
                </Text>
              )}
            </Flex>
          }
        />
      </>
    );
  }

  return (
    <Frame description={data ? `Money flowing through the ${data.namespace.name} tags.` : 'Money flowing through a namespace of tags.'} csv={csv}>
      {filters}
      {data && (
        <Text as="p" color="gray" className={SMALL_TEXT}>
          {basisText(data.period)}
        </Text>
      )}
      {body}
    </Frame>
  );
};

/**
 * The money-flow report. `/reports/sankey` is the budget method's own flow for the selected
 * period; `/reports/sankey/:rootTagUuid` is a tag namespace's, over a range of days.
 */
const SankeyReportPage: React.FC = () => {
  const { rootTagUuid } = useParams<{ rootTagUuid?: string }>();
  const { data: reportRoots = EMPTY_LIST } = useReportRootsQuery();
  return rootTagUuid ? <TagNamespaceView rootTagUuid={rootTagUuid} roots={reportRoots} /> : <BudgetMethodView roots={reportRoots} />;
};

export default SankeyReportPage;
