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
import type { BudgetPeriodItem, MoneyFlowResponse, SankeyFlowMeasure, SankeyResponse } from '../services/api';
import {
  useBudgetPeriodItemsQuery,
  useBudgetPeriodsQuery,
  useCategoriesQuery,
  useMoneyFlowReportQuery,
  useReportRootsQuery,
  useSankeyReportQuery,
} from '../hooks/queries';
import { useBudgetPeriodSelection, useSharedPeriodSelection, periodLabel } from '../hooks/useBudgetPeriodSelection';
import { usePeriodStepper } from '../components/shell/pageChrome';
import { useChartTheme, type ChartColors } from '../hooks/useChartTheme';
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

/** The view select's value for the money flow by category: the report's main view, at `/reports/sankey`. */
const CATEGORIES = 'categories';
/** The view select's value for the budget method's own flow, at `/reports/sankey/budget-method`. */
const BUDGET_METHOD = 'budget-method';
/** The budget method's address. */
const BUDGET_METHOD_PATH = `/reports/sankey/${BUDGET_METHOD}`;
/** The query parameter that names the block the table is drilled into. */
const NODE_PARAM = 'node';
/** A tag namespace's report of one budget period (its uuid): the transactions filed under it. */
const PERIOD_PARAM = 'budget_period';

const HEADER = {
  eyebrow: 'Insights · Money flow',
  title: 'Where the money went',
} as const;

type ReportRoot = NonNullable<ReturnType<typeof useReportRootsQuery>['data']>[number];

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
 * 2026" (a budget period: what closing it locks), or "Transactions dated Nov 1 – Nov 14, 2026";
 * for Planned, the planned amounts of the period, or of the periods wholly inside the dates.
 */
const basisText = (
  period: Pick<SankeyResponse['period'], 'basis' | 'budget_period_name' | 'start_date' | 'end_date' | 'planned_periods'>,
  measure: SankeyResponse['namespace']['flow_measure'] = 'actual',
): string => {
  const range = rangeText(period.start_date, period.end_date).replace(/^(From|Through)/, (word) => word.toLowerCase());
  if (measure === 'allocated') {
    if (period.basis === 'budget_period' && period.budget_period_name) return `Planned amounts of ${period.budget_period_name}`;
    const count = period.planned_periods ?? 0;
    return `Planned amounts of the ${count} budget ${count === 1 ? 'month' : 'months'} wholly inside ${range}`;
  }
  return period.basis === 'budget_period' && period.budget_period_name
    ? `Transactions filed under ${period.budget_period_name}`
    : period.start_date || period.end_date
      ? `Transactions dated ${range}`
      : 'Transactions of every date';
};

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

/** The view: the money flow by category (first, the default), the budget method itself, or a tag marked as a report namespace. */
const NamespaceField: React.FC<NamespaceFieldProps> = ({ roots, value, onChange }) => (
  <FilterField label="View" htmlFor="sankey-namespace">
    <Select.Root size="2" value={value} onValueChange={onChange}>
      <Select.Trigger id="sankey-namespace" />
      <Select.Content>
        <Select.Item value={CATEGORIES}>Categories</Select.Item>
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

/**
 * The budget method's blocks: income, and the three places it goes. (A savings goal isn't in the
 * budget: money moved to savings is the spending line it is filed under.)
 */
type MethodPart = 'income' | 'spending' | 'envelopes' | 'left';

/** What each block is called. What is left is "this month's" only for the household's month today, as on the Reports page. */
const methodLabels = (periodName: string, isCurrentMonth: boolean): Record<MethodPart, string> => ({
  income: 'Income',
  spending: 'Monthly spending',
  envelopes: 'Envelopes',
  left: isCurrentMonth || !periodName ? 'Left this month' : `Left in ${periodName}`,
});

/** The parts a table can drill into: the ones made of budget items. */
const DRILLABLE: readonly MethodPart[] = ['income', 'spending', 'envelopes'];

/**
 * A part's budget items and what each adds to it, largest first, by the same rules as
 * calculateActualRemaining: income and monthly expenses by what actually moved, envelopes by
 * what the period budgets for them.
 */
const partItems = (items: readonly BudgetPeriodItem[], part: MethodPart): { item: BudgetPeriodItem; cents: number }[] => {
  const { Income, Expense } = budgetExpenseType.enum;
  const picked = items.flatMap((item) => {
    if (part === 'income' && item.expense_type === Income) return [{ item, cents: amountCents(item.calculated_actual) }];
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
 * what monthly expenses spent, what envelopes plan and what is left, the three parts of the
 * Budget page's "Actual" remaining (calculateActualRemaining). It reads the one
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

  // The categories, or a tag namespace, open on this period: the transactions filed under it, as this view counts them.
  const openNamespace = (value: string) => {
    if (value === BUDGET_METHOD) return;
    if (value === CATEGORIES) {
      navigate(currentPeriod ? `/reports/sankey?${new URLSearchParams({ period: periodKey(currentPeriod) }).toString()}` : '/reports/sankey');
      return;
    }
    const query = currentPeriod ? `?${new URLSearchParams({ [PERIOD_PARAM]: currentPeriod.uuid }).toString()}` : '';
    navigate(`/reports/sankey/${value}${query}`);
  };

  const remaining = useMemo(() => calculateActualRemaining(items), [items]);
  const incomeCents = amountCents(remaining.actualIncome);
  const partCents: Record<MethodPart, number> = {
    income: incomeCents,
    spending: -amountCents(remaining.monthlyActual) || 0,
    envelopes: amountCents(remaining.envelopeBudgetAmount),
    left: amountCents(remaining.remaining),
  };
  const [ink, gold] = chart.series;
  const partColor: Record<MethodPart, string> = {
    income: ink ?? chart.accent,
    spending: ink ?? chart.accent,
    envelopes: gold ?? chart.accent,
    left: chart.series[7] ?? chart.axis,
  };
  const destinations: readonly MethodPart[] = ['spending', 'envelopes', 'left'];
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
          {basisText({ basis: 'budget_period', budget_period_name: periodName, start_date: currentPeriod.start_date, end_date: currentPeriod.end_date, planned_periods: null })}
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
      `${ledgerMoney(centsAmount(partCents.left))} left.`;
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
    <Frame description="Income flowing into spending and envelopes." csv={csv}>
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

/**
 * The block `?node=` names in this report: a block id (`out:<uuid>`, `in:untagged`, `saved`…);
 * an address of the page before the report had two sides named a tag by its uuid, or
 * 'untagged': its money-out block, else its money-in one.
 */
const nodeFromParam = (data: Pick<SankeyResponse, 'nodes'>, param: string | null): string | null => {
  if (param === null) return null;
  const has = (id: string) => data.nodes.some((node) => node.id === id);
  if (has(param)) return param;
  for (const side of ['out', 'in'] as const) if (has(`${side}:${param}`)) return `${side}:${param}`;
  return null;
};

interface TagViewProps {
  rootTagUuid: string;
  roots: readonly ReportRoot[];
}

/**
 * The tree the report's links draw: each block's parent, and the blocks under each. Money in
 * flows from a block to its parent, money out from a parent to its block, so the end that isn't
 * the parent is the money-in block of a money-in link, else the target.
 */
const tagTree = (data: Pick<SankeyResponse, 'nodes' | 'links'>) => {
  const side = new Map(data.nodes.map((node) => [node.id, node.side]));
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, { id: string; value: number }[]>();
  for (const link of data.links) {
    const [parent, child] = side.get(link.source) === 'in' ? [link.target, link.source] : [link.source, link.target];
    parentOf.set(child, parent);
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), { id: child, value: link.value }]);
  }
  return { parentOf, childrenOf };
};

/**
 * Money flow through a namespace of tags: the diagram of its tag tree, money in on the left and
 * money out on the right, and under it one level's blocks with their amounts, which drill down
 * to the budget items behind a tag. From the tags the tag rules (and people) saved.
 */
const TagNamespaceView: React.FC<TagViewProps> = ({ rootTagUuid, roots }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const chart = useChartTheme();

  // URL-bound state: a budget period (what is filed under it), else a range of days.
  const periodUuid = searchParams.get(PERIOD_PARAM) || null;
  const startDate = searchParams.get('start_date') || firstOfMonthISO();
  const endDate = searchParams.get('end_date') || todayLocal();
  const includeUntagged = searchParams.get('include_untagged') !== 'false';
  const includeTransfers = searchParams.get('include_transfers') === 'true';
  // A measure the server takes, or the namespace's own: a URL's other spelling ('Actual', or the
  // retired 'effective') would be refused (400), so it reads as none.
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
    if (value === BUDGET_METHOD) navigate(month ? `${BUDGET_METHOD_PATH}?period=${month}` : BUDGET_METHOD_PATH);
    else if (value === CATEGORIES) navigate(`/reports/sankey?${categoriesWindow(periodUuid, shownStart, shownEnd, includeTransfers)}`);
    else navigate(`/reports/sankey/${value}?${next.toString()}`);
  };

  const diagram = useMemo((): { nodes: FlowNode[]; links: FlowLink[] } => {
    if (!data) return { nodes: [], links: [] };
    // Each block carries its tag's own color (set on the Tags page), so the Sankey is colored
    // per tag; the untagged and balance blocks ship a neutral gray from the server.
    const isValidHex = (c?: string | null) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c);
    return {
      nodes: data.nodes.map((n) => ({ id: n.id, name: n.label, nodeColor: isValidHex(n.color) ? n.color : chart.axis })),
      // As the server sent them: money in on the left, the namespace in the middle, money out
      // (and what was saved) on the right.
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
    const nodeOf = (id: string) => data.nodes.find((node) => node.id === id);
    const label = (id: string) => nodeOf(id)?.label ?? id;
    const colorOf = (id: string) => diagram.nodes.find((node) => node.id === id)?.nodeColor;
    const sideText = (id: string) => (nodeOf(id)?.side === 'in' ? 'Money in' : 'Money out');
    // The drilled block, when this report has it; else the namespace itself.
    const askedId = nodeFromParam(data, searchParams.get(NODE_PARAM));
    const currentId = askedId && askedId !== rootId ? askedId : rootId;
    const trailIds: string[] = [];
    for (let at: string | undefined = currentId; at !== undefined && trailIds.length <= data.nodes.length; at = parentOf.get(at)) trailIds.unshift(at);
    const trail: Crumb[] = trailIds.map((id, at) =>
      at === trailIds.length - 1 ? { label: label(id) } : { label: label(id), node: id === rootId ? null : id },
    );
    const incomeCents = amountCents(data.totals.money_in);
    const directItems = data._drilldown[currentId] ?? EMPTY_LIST;
    // A block's lines are all on its side, so their sizes are listed plain; a list that also has
    // a line the other way (a refund under a spending tag) keeps each one's sign.
    const itemsMixed = directItems.some((item) => amountCents(item.amount) > 0) && directItems.some((item) => amountCents(item.amount) < 0);
    const canDrill = (id: string) => (childrenOf.get(id)?.length ?? 0) > 0 || (data._drilldown[id]?.length ?? 0) > 0;
    const rows: FlowRow[] = [
      ...(childrenOf.get(currentId) ?? []).map((child) => ({
        key: child.id,
        label: label(child.id),
        // At the top the blocks of both sides are listed: each says which.
        ...(currentId === rootId ? { detail: sideText(child.id) } : {}),
        ...(colorOf(child.id) ? { color: colorOf(child.id) as string } : {}),
        ...(canDrill(child.id) ? { node: child.id } : {}),
        amount: child.value,
        share: shareText(amountCents(child.value), incomeCents),
      })),
      // What this very block adds itself, a budget item (or unfiled money) a line.
      ...directItems.map((item, at) => ({
        key: item.budget_item_uuid ?? `unfiled-${at}`,
        label: item.label,
        detail: `${item.count} ${data.namespace.flow_measure === 'allocated' ? (item.count === 1 ? 'budget month' : 'budget months') : item.count === 1 ? 'transaction' : 'transactions'}`,
        ...(item.budget_item_uuid ? { to: `/budget-items/${item.budget_item_uuid}/view` } : {}),
        amount: itemsMixed ? item.amount : Math.abs(item.amount),
        share: shareText(Math.abs(amountCents(item.amount)), incomeCents),
      })),
    ];
    csv = {
      label: 'Where the money went',
      fileName: `money-flow-${fileNamePart(data.namespace.name)}-${data.period.start_date ?? 'start'}-to-${data.period.end_date ?? 'end'}.csv`,
      build: () => flowCsv(trail, rows),
    };
    const { money_in, money_out, saved, untagged_in, untagged_out } = data.totals;
    const flows = diagram.links.length;
    body = (
      <>
        <DiagramCard
          title={`${data.namespace.name} · ${data.period.basis === 'budget_period' && data.period.budget_period_name ? data.period.budget_period_name : rangeText(data.period.start_date, data.period.end_date)}`}
          summary={`${flows} ${flows === 1 ? 'flow' : 'flows'} between ${diagram.nodes.length} blocks; money in ${ledgerMoney(money_in)}, money out ${ledgerMoney(money_out)}.`}
          nodes={diagram.nodes}
          links={diagram.links}
          emptyText="Nothing to chart for this period. Tag rules give this report's tags to transactions and budget items: add some under Settings, Tag rules."
          onNodeClick={(id) => updateParam(NODE_PARAM, id === rootId || id === currentId ? null : id)}
        />
        <FlowTable
          column={currentId === rootId ? 'Tag' : 'Tag or budget item'}
          trail={trail}
          rows={rows}
          emptyText="Nothing counted here."
          footer={
            <Flex gapX="5" gapY="1" wrap="wrap" className={SMALL_TEXT}>
              <Text color="gray">
                Money in <Money amount={money_in} />
              </Text>
              <Text color="gray">
                Money out <Money amount={money_out} />
              </Text>
              <Text className={saved >= 0 ? TONE_TEXT.green : TONE_TEXT.amber}>
                {saved >= 0 ? (data.namespace.flow_measure === 'allocated' ? 'Left unplanned' : 'Saved') : data.namespace.flow_measure === 'allocated' ? 'Planned beyond income' : 'From savings'}{' '}
                <Money amount={Math.abs(saved)} />
              </Text>
              {(untagged_in > 0 || untagged_out > 0) && (
                <Text color="gray">
                  Untagged <Money amount={untagged_in} /> in, <Money amount={untagged_out} /> out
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
          {basisText(data.period, data.namespace.flow_measure)}
        </Text>
      )}
      {body}
    </Frame>
  );
};

// ---- The money flow by category -------------------------------------------------------------

/** The money flow's root block, which the server names `root`. */
const FLOW_ROOT = 'root';
/** The category view's window: the budget month the header's stepper selects, or a range of days. */
type FlowWindow = 'period' | 'dates';

/**
 * The category view's address for a window another view had: a budget period (its uuid, which
 * the period selection reads too) or a range of days, and whether transfers count.
 */
const categoriesWindow = (periodUuid: string | null, start: string, end: string, includeTransfers: boolean): string => {
  const next = new URLSearchParams(periodUuid ? { period: periodUuid } : { start_date: start, end_date: end });
  if (includeTransfers) next.set('include_transfers', 'true');
  return next.toString();
};

/** The theme's chart colours the category view draws with (useChartTheme's). */
type FlowPalette = Pick<ChartColors, 'series' | 'accent' | 'axis' | 'textStrong' | 'positive' | 'warning'>;

/**
 * Each block's colour in the money flow by category, by its id: a top-level category takes the
 * next of the theme's series colours, in the order the blocks come, and every category under it
 * shares it, on both sides; the root is ink, the uncategorized money gray, Saved green and From
 * savings amber. The server sends a category block no colour: it is the theme's.
 */
export function categoryFlowColors(data: Pick<MoneyFlowResponse, 'nodes' | 'links'>, palette: FlowPalette): Map<string, string> {
  const { parentOf } = tagTree(data);
  const byId = new Map(data.nodes.map((node) => [node.id, node]));
  // Each block's top-level category: the block under the root it is in.
  const topOf = (id: string): string | null => {
    let at = id;
    for (let hops = 0; hops <= data.nodes.length; hops += 1) {
      const parent = parentOf.get(at);
      if (parent === undefined || parent === FLOW_ROOT) break;
      at = parent;
    }
    return byId.get(at)?.tag_uuid ?? null;
  };
  const tops: string[] = [];
  for (const node of data.nodes) if (node.kind === 'category' && node.level === 1 && node.tag_uuid && !tops.includes(node.tag_uuid)) tops.push(node.tag_uuid);
  const series = palette.series.length > 0 ? palette.series : [palette.accent];
  const colors = new Map<string, string>();
  for (const node of data.nodes) {
    let color: string;
    if (node.kind === 'root') color = palette.textStrong;
    else if (node.kind === 'uncategorized') color = palette.axis;
    else if (node.kind === 'balance') color = node.id === 'saved' ? palette.positive : palette.warning;
    else {
      const top = topOf(node.id);
      color = series[(top === null ? 0 : Math.max(0, tops.indexOf(top))) % series.length] ?? palette.accent;
    }
    colors.set(node.id, color);
  }
  return colors;
}

/** The header's period stepper, while it is mounted: the category view shows it while it reads a budget month. */
const PeriodStepperOn: React.FC = () => {
  usePeriodStepper();
  return null;
};

interface CategoryViewProps {
  roots: readonly ReportRoot[];
}

/**
 * The money flow by category, the report's main view: the window's money in by its income
 * categories on the left, out by its expense categories on the right (Other left out), each
 * category's tree under its top-level one, and the balance (Saved, or From savings). A
 * transaction counts under its category: a person's, else a category rule's, else its budget
 * item's. The window is the budget month the header's stepper selects (what is filed under it),
 * or a range of days. The table under it drills down the tree to the budget items behind a
 * category. Each top-level category has a colour of the theme's series, and every category under
 * it shares it on both sides.
 */
const CategoryFlowView: React.FC<CategoryViewProps> = ({ roots }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const chart = useChartTheme();
  const periodsQuery = useBudgetPeriodsQuery();
  const periods = periodsQuery.data ?? EMPTY_LIST;
  const { data: categories, isSuccess: categoriesLoaded } = useCategoriesQuery({ meta: { suppressErrorToast: true } });
  const noPeriods = periodsQuery.isSuccess && periods.length === 0;
  // A range of days when the address has one (or there is no budget month to read); else the selected month.
  const window: FlowWindow = searchParams.has('start_date') || searchParams.has('end_date') || noPeriods || periodsQuery.isError ? 'dates' : 'period';
  const { currentPeriod } = useSharedPeriodSelection(periods, { keepUrl: window === 'period' });

  const startDate = searchParams.get('start_date') || firstOfMonthISO();
  const endDate = searchParams.get('end_date') || todayLocal();
  // A measure the server takes; any other spelling reads as Actual.
  const measure: SankeyFlowMeasure = oneOf(TAG_REPORT_FLOW_MEASURES, searchParams.get('flow_measure')) ?? 'actual';
  const includeUncategorized = searchParams.get('include_uncategorized') !== 'false';
  const includeTransfers = searchParams.get('include_transfers') === 'true';
  const asked =
    window === 'dates' ? { start_date: startDate, end_date: endDate } : currentPeriod ? { budget_period_uuid: currentPeriod.uuid } : null;
  // Inline error UI below handles failures, so suppress the global error toast.
  const flowQuery = useMoneyFlowReportQuery(
    asked && { ...asked, flow_measure: measure, include_uncategorized: includeUncategorized, include_transfers: includeTransfers },
    { meta: { suppressErrorToast: true } },
  );
  const data: MoneyFlowResponse | null = flowQuery.data ?? null;

  const updateParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (value === null || value === '') next.delete(key);
    else next.set(key, value);
    setSearchParams(next, { replace: true });
  };
  // The days shown: the month's while it reads one.
  const shownStart = window === 'period' ? (data?.period.start_date ?? currentPeriod?.start_date ?? startDate) : startDate;
  const shownEnd = window === 'period' ? (data?.period.end_date ?? currentPeriod?.end_date ?? endDate) : endDate;
  const updateDay = (key: 'start_date' | 'end_date', day: string) => {
    const next = new URLSearchParams(searchParams);
    next.delete('period');
    next.set('start_date', key === 'start_date' ? day : shownStart);
    next.set('end_date', key === 'end_date' ? day : shownEnd);
    setSearchParams(next, { replace: true });
  };
  const changeWindow = (value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value === 'dates') {
      // From the month's own days.
      next.delete('period');
      next.set('start_date', shownStart);
      next.set('end_date', shownEnd);
    } else {
      // Back to a budget month: the one the days start in.
      next.delete('start_date');
      next.delete('end_date');
      next.set('period', startDate.slice(0, 7));
    }
    next.delete(NODE_PARAM);
    setSearchParams(next, { replace: true });
  };

  const changeView = (value: string) => {
    if (value === CATEGORIES) return;
    const month = (window === 'period' && currentPeriod ? periodKey(currentPeriod) : startDate.slice(0, 7)) || null;
    if (value === BUDGET_METHOD) {
      navigate(month ? `${BUDGET_METHOD_PATH}?period=${month}` : BUDGET_METHOD_PATH);
      return;
    }
    // A tag namespace on the same window: the month (filed under it) or the days.
    const next =
      window === 'period' && currentPeriod
        ? new URLSearchParams({ [PERIOD_PARAM]: currentPeriod.uuid })
        : new URLSearchParams({ start_date: startDate, end_date: endDate });
    if (includeTransfers) next.set('include_transfers', 'true');
    navigate(`/reports/sankey/${value}?${next.toString()}`);
  };

  const diagram = useMemo((): { nodes: FlowNode[]; links: FlowLink[] } => {
    if (!data) return { nodes: [], links: [] };
    const colors = categoryFlowColors(data, chart);
    return {
      nodes: data.nodes.map((node) => ({ id: node.id, name: node.label, nodeColor: colors.get(node.id) ?? chart.accent })),
      // As the server sent them: money in on the left, the root in the middle, money out (and what was saved) on the right.
      links: data.links,
    };
  }, [data, chart]);

  const filters = (
    <FilterBar label="Report options">
      <NamespaceField roots={roots} value={CATEGORIES} onChange={changeView} />
      <FilterField label="Window" htmlFor="money-flow-window">
        <Select.Root size="2" value={window} onValueChange={changeWindow} disabled={noPeriods}>
          <Select.Trigger id="money-flow-window" />
          <Select.Content>
            <Select.Item value="period">Budget month</Select.Item>
            <Select.Item value="dates">Dates</Select.Item>
          </Select.Content>
        </Select.Root>
      </FilterField>
      {window === 'dates' && (
        <>
          <Flex align="center" gap="2">
            <Text as="span" id="money-flow-start" color="gray" className={SMALL_TEXT}>
              From
            </Text>
            <RadixDatePicker size="2" whileInvalid="keep" aria-labelledby="money-flow-start" value={shownStart} onChange={(d) => updateDay('start_date', d)} />
          </Flex>
          <Flex align="center" gap="2">
            <Text as="span" id="money-flow-end" color="gray" className={SMALL_TEXT}>
              To
            </Text>
            <RadixDatePicker size="2" whileInvalid="keep" aria-labelledby="money-flow-end" value={shownEnd} onChange={(d) => updateDay('end_date', d)} />
          </Flex>
        </>
      )}
      <FilterField label="Measure" htmlFor="money-flow-measure">
        <Select.Root size="2" value={measure} onValueChange={(value) => updateParam('flow_measure', value === 'actual' ? null : value)}>
          <Select.Trigger id="money-flow-measure" />
          <Select.Content>
            {TAG_REPORT_FLOW_MEASURES.map((m) => (
              <Select.Item key={m} value={m}>
                {TAG_REPORT_FLOW_MEASURE_LABELS[m]}
              </Select.Item>
            ))}
          </Select.Content>
        </Select.Root>
      </FilterField>
      <FilterChip pressed={includeUncategorized} onPressedChange={(pressed) => updateParam('include_uncategorized', pressed ? null : 'false')}>
        Uncategorized
      </FilterChip>
      <FilterChip pressed={includeTransfers} onPressedChange={(pressed) => updateParam('include_transfers', pressed ? 'true' : null)}>
        Transfers
      </FilterChip>
    </FilterBar>
  );

  let body: React.ReactNode;
  let csv: CsvFile | null = null;
  if (flowQuery.isError) {
    body = (
      <Flex direction="column" align="start" gap="3">
        <Notice tone="danger" title="The report didn't load">
          {(flowQuery.error as Error | null)?.message || 'Failed to load report'}
        </Notice>
        <Button size="2" variant="soft" color="gray" onClick={() => void flowQuery.refetch()} loading={flowQuery.isRefetching}>
          Try again
        </Button>
      </Flex>
    );
  } else if (!data) {
    body = <PageLoader label="Loading report…" />;
  } else {
    const { parentOf, childrenOf } = tagTree(data);
    const nodeOf = (id: string) => data.nodes.find((node) => node.id === id);
    const label = (id: string) => (id === FLOW_ROOT ? 'All categories' : (nodeOf(id)?.label ?? id));
    const colorOf = (id: string) => diagram.nodes.find((node) => node.id === id)?.nodeColor;
    const sideText = (id: string) => (nodeOf(id)?.side === 'in' ? 'Money in' : 'Money out');
    // The drilled block, when this report has it; else the whole flow.
    const askedId = nodeFromParam(data, searchParams.get(NODE_PARAM));
    const currentId = askedId && askedId !== FLOW_ROOT ? askedId : FLOW_ROOT;
    const trailIds: string[] = [];
    for (let at: string | undefined = currentId; at !== undefined && trailIds.length <= data.nodes.length; at = parentOf.get(at)) trailIds.unshift(at);
    const trail: Crumb[] = trailIds.map((id, at) =>
      at === trailIds.length - 1 ? { label: label(id) } : { label: label(id), node: id === FLOW_ROOT ? null : id },
    );
    const incomeCents = amountCents(data.totals.money_in);
    const directItems = data._drilldown[currentId] ?? EMPTY_LIST;
    // A block's lines are all on its side, so their sizes are listed plain; a list that also has
    // a line the other way (a refund under a spending category) keeps each one's sign.
    const itemsMixed = directItems.some((item) => amountCents(item.amount) > 0) && directItems.some((item) => amountCents(item.amount) < 0);
    const canDrill = (id: string) => (childrenOf.get(id)?.length ?? 0) > 0 || (data._drilldown[id]?.length ?? 0) > 0;
    const planned = data.flow_measure === 'allocated';
    const rows: FlowRow[] = [
      ...(childrenOf.get(currentId) ?? []).map((child) => ({
        key: child.id,
        label: label(child.id),
        // At the top the blocks of both sides are listed: each says which.
        ...(currentId === FLOW_ROOT ? { detail: sideText(child.id) } : {}),
        ...(colorOf(child.id) ? { color: colorOf(child.id) as string } : {}),
        ...(canDrill(child.id) ? { node: child.id } : {}),
        amount: child.value,
        share: shareText(amountCents(child.value), incomeCents),
      })),
      // What this very category adds itself, a budget item (or unfiled money) a line.
      ...directItems.map((item, at) => ({
        key: `${item.budget_item_uuid ?? 'unfiled'}-${at}`,
        label: item.label,
        detail: `${item.count} ${planned ? (item.count === 1 ? 'budget month' : 'budget months') : item.count === 1 ? 'transaction' : 'transactions'}`,
        ...(item.budget_item_uuid ? { to: `/budget-items/${item.budget_item_uuid}/view` } : {}),
        amount: itemsMixed ? item.amount : Math.abs(item.amount),
        share: shareText(Math.abs(amountCents(item.amount)), incomeCents),
      })),
    ];
    csv = {
      label: 'Where the money went',
      fileName: `money-flow-categories-${data.period.start_date ?? 'start'}-to-${data.period.end_date ?? 'end'}.csv`,
      build: () => flowCsv(trail, rows),
    };
    const { money_in, money_out, saved, untagged_in, untagged_out } = data.totals;
    const flows = diagram.links.length;
    const windowName = data.period.basis === 'budget_period' && data.period.budget_period_name ? data.period.budget_period_name : rangeText(data.period.start_date, data.period.end_date);
    body = (
      <>
        <DiagramCard
          title={`Categories · ${windowName}`}
          summary={`${flows} ${flows === 1 ? 'flow' : 'flows'} between ${diagram.nodes.length} blocks; money in ${ledgerMoney(money_in)}, money out ${ledgerMoney(money_out)}.`}
          nodes={diagram.nodes}
          links={diagram.links}
          emptyText="Nothing to chart for this window. A transaction counts under its category: one a person chose, a category rule’s, or its budget item’s."
          onNodeClick={(id) => updateParam(NODE_PARAM, id === FLOW_ROOT || id === currentId ? null : id)}
        />
        <FlowTable
          column={currentId === FLOW_ROOT ? 'Category' : 'Category or budget item'}
          trail={trail}
          rows={rows}
          emptyText="Nothing counted here."
          footer={
            <Flex gapX="5" gapY="1" wrap="wrap" className={SMALL_TEXT}>
              <Text color="gray">
                Money in <Money amount={money_in} />
              </Text>
              <Text color="gray">
                Money out <Money amount={money_out} />
              </Text>
              <Text className={saved >= 0 ? TONE_TEXT.green : TONE_TEXT.amber}>
                {saved >= 0 ? (planned ? 'Left unplanned' : 'Saved') : planned ? 'Planned beyond income' : 'From savings'} <Money amount={Math.abs(saved)} />
              </Text>
              {(untagged_in > 0 || untagged_out > 0) && (
                <Text color="gray">
                  Uncategorized <Money amount={untagged_in} /> in, <Money amount={untagged_out} /> out
                </Text>
              )}
            </Flex>
          }
        />
      </>
    );
  }

  return (
    <Frame description="Money in and out by category: income on the left, spending on the right." csv={csv}>
      {window === 'period' && <PeriodStepperOn />}
      {filters}
      {data && (
        <Text as="p" color="gray" className={SMALL_TEXT}>
          {basisText(data.period, data.flow_measure)}
        </Text>
      )}
      {categoriesLoaded && (categories?.length ?? 0) === 0 && (
        <Notice tone="neutral" title="No categories yet">
          Money flows by category once the ledger has some: add them in{' '}
          <TextLink asChild underline="always">
            <Link to="/settings/categories">Settings → Categories</Link>
          </TextLink>
          , give budget items one, or add{' '}
          <TextLink asChild underline="always">
            <Link to="/settings/category-rules">category rules</Link>
          </TextLink>
          .
        </Notice>
      )}
      {body}
    </Frame>
  );
};

/**
 * The money-flow report. `/reports/sankey` is the money flow by category (the main view), over the
 * selected budget period or a range of days; `/reports/sankey/budget-method` the budget method's
 * own flow for the selected period; `/reports/sankey/:rootTagUuid` a tag namespace's.
 */
const SankeyReportPage: React.FC = () => {
  const { rootTagUuid } = useParams<{ rootTagUuid?: string }>();
  const { data: reportRoots = EMPTY_LIST } = useReportRootsQuery();
  if (rootTagUuid === BUDGET_METHOD) return <BudgetMethodView roots={reportRoots} />;
  return rootTagUuid ? <TagNamespaceView rootTagUuid={rootTagUuid} roots={reportRoots} /> : <CategoryFlowView roots={reportRoots} />;
};

export default SankeyReportPage;
