import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import type { reportRootListResponseSchema, sankeyResponseSchema } from '@nuggets/shared';
import type { z } from 'zod';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRoute } from '../../test/apiServer';
import { budgetPeriod, budgetPeriodItem, uuidFor } from '../../test/fixtures';
import { pinTimeZone } from '../../test/timeZone';
import SankeyReportPage from '../SankeyReportPage';

/**
 * The money-flow report's two views: the budget method's own flow for the selected period
 * (`/reports/sankey`), and a tag namespace's over a range of days
 * (`/reports/sankey/:rootTagUuid`); each with its table, which drills into a block. The amounts
 * here are made up.
 */

// What a Radix Select asks of the DOM to open, which jsdom lacks.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

// The diagram needs a laid-out DOM: list the bands it is given instead, and click a block by name.
interface DiagramProps {
  data: { nodes: { id: string; name: string }[]; links: { source: string; target: string; value: number }[] };
  onClick: (datum: { id: string }) => void;
}
vi.mock('@nivo/sankey', () => ({
  ResponsiveSankey: ({ data, onClick }: DiagramProps) => (
    <div>
      <ul>
        {data.links.map((link) => (
          <li key={`${link.source}>${link.target}`} data-testid="band">{`${link.source} > ${link.target}: ${link.value}`}</li>
        ))}
      </ul>
      {data.nodes.map((node) => (
        <button key={node.id} type="button" onClick={() => onClick({ id: node.id })}>{`Block ${node.name}`}</button>
      ))}
    </div>
  ),
}));

// The CSV is handed to the browser to save: keep it instead.
const saved = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }));
vi.mock('../../utils/saveBlob', () => ({ saveBlob: (blob: Blob, name: string) => saved.files.push({ blob, name }) }));

const periods = [budgetPeriod(2026, 2), budgetPeriod(2026, 3)];
const march = periods[1];

const items = [
  budgetPeriodItem(march, { id: 1, budget_item_name: 'Salary', expense_type: 'Income', subtype: 'Paycheck', calculated_actual: '4000.00' }),
  budgetPeriodItem(march, { id: 2, budget_item_name: 'Side work', expense_type: 'Income', subtype: 'Other', calculated_actual: '1000.00' }),
  budgetPeriodItem(march, { id: 3, budget_item_name: 'Rent', subtype: 'Fixed', calculated_budget: '1200.00', calculated_actual: '-1200.00' }),
  budgetPeriodItem(march, { id: 4, budget_item_name: 'Food', subtype: 'Flexible', calculated_budget: '400.00', calculated_actual: '-300.10' }),
  // Nothing spent: it adds nothing to the flow, so the drill-down leaves it out.
  budgetPeriodItem(march, { id: 5, budget_item_name: 'Books', subtype: 'Flexible', calculated_budget: '80.00' }),
  budgetPeriodItem(march, { id: 6, budget_item_name: 'Car repairs', type: 'Envelope', subtype: null, calculated_budget: '500.00' }),
  budgetPeriodItem(march, { id: 7, budget_item_name: 'Holiday', expense_type: 'Savings', type: 'Envelope', subtype: null, calculated_budget: '1000.00' }),
];

const rootUuid = uuidFor(9, 1);
const tag = (n: number) => uuidFor(9, n);
const reportRoots: z.input<typeof reportRootListResponseSchema> = [
  {
    id: 1, uuid: rootUuid, name: 'Spending', color: null, icon: null, description: null, report_flow_measure: null,
    created_at: '2026-01-01T12:00:00.000Z', updated_at: null, descendant_count: 3, budget_item_tagging_count: 4,
  },
];

// Spending > Food > Groceries, Spending > Fun, and what is untagged.
const flow: z.input<typeof sankeyResponseSchema> = {
  namespace: { uuid: rootUuid, name: 'Spending', flow_measure: 'actual', max_depth: 2 },
  period: { start_date: '2026-03-01', end_date: '2026-03-14', budget_period_uuid: null, budget_period_name: null, basis: 'dates' },
  direction: 'lr',
  nodes: [
    { id: `tag:${rootUuid}`, label: 'Spending', level: 0, color: '#aa5500' },
    { id: `tag:${tag(2)}`, label: 'Food', level: 1, color: '#22aa55' },
    { id: `tag:${tag(3)}`, label: 'Groceries', level: 2, color: '#118844' },
    { id: `tag:${tag(4)}`, label: 'Fun', level: 1, color: '#aa22aa' },
    { id: 'untagged', label: 'Untagged', level: 1, color: '#9ca3af' },
  ],
  links: [
    { source: `tag:${rootUuid}`, target: `tag:${tag(2)}`, value: 300 },
    { source: `tag:${tag(2)}`, target: `tag:${tag(3)}`, value: 250 },
    { source: `tag:${rootUuid}`, target: `tag:${tag(4)}`, value: 75.5 },
    { source: `tag:${rootUuid}`, target: 'untagged', value: 20 },
  ],
  totals: {
    by_root_child: [
      { tag_uuid: tag(2), label: 'Food', total: 300 },
      { tag_uuid: tag(4), label: 'Fun', total: 75.5 },
    ],
    untagged_total: 20,
    balance_check: { income_total: 1000, outflow_total: 395.5, unallocated_residual: 604.5 },
  },
  _drilldown: {
    [tag(2)]: [{ budget_item_uuid: uuidFor(3, 21), budget_item_name: 'Dining out', contribution: -50, rule_applied: 'expense_transactions' }],
    [tag(3)]: [{ budget_item_uuid: uuidFor(3, 22), budget_item_name: 'Supermarket', contribution: -250, rule_applied: 'actual_override' }],
    [tag(4)]: [{ budget_item_uuid: uuidFor(3, 23), budget_item_name: 'Fun money', contribution: -75.5, rule_applied: 'expense_transactions' }],
    untagged: [{ budget_item_uuid: uuidFor(3, 24), budget_item_name: 'Odds and ends', contribution: -20, rule_applied: 'expense_transactions' }],
  },
};

let api: ReturnType<typeof mockApi>;
const Where: React.FC = () => {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.search}`}</p>;
};

const renderReport = (route: string, routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /budgets/periods': periods,
    'GET /budgets/periods/:uuid/items': { success: true, data: items },
    'GET /tags/report-roots': reportRoots,
    'GET /reports/sankey/:uuid': flow,
    'GET /settings/general': [],
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/reports/sankey" element={<><SankeyReportPage /><Where /></>} />
        <Route path="/reports/sankey/:rootTagUuid" element={<><SankeyReportPage /><Where /></>} />
      </Routes>
    </Theme>,
    { route },
  );
};

/** The table's body rows, each as its cells' text. */
const tableRows = async () => {
  const table = await screen.findByRole('table');
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));
};
const bands = () => screen.getAllByTestId('band').map((band) => band.textContent);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  saved.files = [];
});

describe('Money flow: the budget method (the default view)', () => {
  // A day in March 2026, the newest of the fixture's periods.
  pinTimeZone('UTC', '2026-03-14T12:00:00Z');

  it("divides the period's income among spending, envelopes, goals and what is left", async () => {
    renderReport('/reports/sankey');
    expect(await screen.findByRole('heading', { level: 1, name: 'Where the money went' })).toBeInTheDocument();
    // It stays on its own address: no namespace is chosen for it.
    await waitFor(() => expect(api.calls('GET /budgets/periods/:uuid/items')[0]?.params['uuid']).toBe(march.uuid));
    expect(api.calls('GET /reports/sankey/:uuid')).toHaveLength(0);

    // 5,000 in; 1,200 + 300.10 spent; 500 to envelopes; 1,000 to goals; 1,999.90 left.
    expect(await tableRows()).toEqual([
      ['Monthly spending', '$1,500.10', '30.0%'],
      ['Envelopes', '$500.00', '10.0%'],
      ['Goals', '$1,000.00', '20.0%'],
      ['Left this month', '$1,999.90', '40.0%'],
    ]);
    expect(bands()).toEqual(['income > spending: 1500.1', 'income > envelopes: 500', 'income > goals: 1000', 'income > left: 1999.9']);
    expect(screen.getByText('March 2026')).toBeInTheDocument();
    expect(screen.getByText('Income this period:').textContent).toBe('Income this period: $5,000.00');
  });

  // The budget method counts what is filed under the period (its items' figures), and a namespace
  // opened from it is that period's report, counted the same way, not the days it covers.
  it('says it counts what is filed under the period, and opens a namespace on that period', async () => {
    renderReport('/reports/sankey');
    await tableRows();
    expect(screen.getByText('Transactions filed under March 2026')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'Namespace' }));
    await userEvent.click(await screen.findByRole('option', { name: /^Spending/ }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(`/reports/sankey/${rootUuid}?budget_period=${march.uuid}`));
  });

  it('shows the month its address names', async () => {
    renderReport('/reports/sankey?period=2026-02');
    await waitFor(() => expect(api.calls('GET /budgets/periods/:uuid/items')[0]?.params['uuid']).toBe(periods[0].uuid));
    expect(await screen.findByText('February 2026')).toBeInTheDocument();
    // What is left is "this month's" only for the household's month today.
    expect((await tableRows()).map((row) => row[0])).toContain('Left in February 2026');
  });

  it('draws no band for a month that spent more than came in, and shows what is left as negative', async () => {
    renderReport('/reports/sankey', {
      'GET /budgets/periods/:uuid/items': {
        success: true,
        data: [
          budgetPeriodItem(march, { id: 1, budget_item_name: 'Salary', expense_type: 'Income', calculated_actual: '1000.00' }),
          budgetPeriodItem(march, { id: 3, budget_item_name: 'Rent', subtype: 'Fixed', calculated_actual: '-1200.00' }),
        ],
      },
    });
    expect(await tableRows()).toEqual([
      ['Monthly spending', '$1,200.00', '120.0%'],
      ['Envelopes', '$0.00', '0.0%'],
      ['Goals', '$0.00', '0.0%'],
      ['Left this month', '($200.00)', '—'],
    ]);
    expect(bands()).toEqual(['income > spending: 1200']);
  });

  it('drills into a block from its row, with a trail back out', async () => {
    renderReport('/reports/sankey');
    await tableRows();
    await userEvent.click(screen.getByRole('link', { name: 'Monthly spending' }));

    // The budget items behind it, largest first, each a link to its own page.
    await waitFor(async () =>
      expect(await tableRows()).toEqual([
        ['Rent', '$1,200.00', '24.0%'],
        ['Food', '$300.10', '6.0%'],
      ]),
    );
    expect(screen.getByRole('link', { name: 'Rent' })).toHaveAttribute('href', `/budget-items/${uuidFor(3, 3)}/view`);
    expect(screen.getByTestId('where').textContent).toContain('node=spending');
    const trail = within(screen.getByRole('navigation', { name: 'Drill-down trail' }));
    expect(trail.getByText('Monthly spending')).toHaveAttribute('aria-current', 'page');

    await userEvent.click(trail.getByRole('link', { name: 'All destinations' }));
    await waitFor(async () => expect((await tableRows()).map((row) => row[0])).toEqual(['Monthly spending', 'Envelopes', 'Goals', 'Left this month']));
    expect(screen.getByTestId('where').textContent).not.toContain('node=');
  });

  it('drills into a block clicked on the diagram, and lists the income behind it', async () => {
    renderReport('/reports/sankey');
    await tableRows();
    await userEvent.click(screen.getByRole('button', { name: 'Block Goals' }));
    await waitFor(async () => expect(await tableRows()).toEqual([['Holiday', '$1,000.00', '20.0%']]));

    await userEvent.click(screen.getByRole('link', { name: 'See income sources' }));
    await waitFor(async () =>
      expect(await tableRows()).toEqual([
        ['Salary', '$4,000.00', '80.0%'],
        ['Side work', '$1,000.00', '20.0%'],
      ]),
    );
  });

  it('opens on the block its address names', async () => {
    renderReport('/reports/sankey?node=envelopes');
    await waitFor(async () => expect(await tableRows()).toEqual([['Car repairs', '$500.00', '10.0%']]));
  });

  it('exports the table as it stands, drilled in, as CSV', async () => {
    renderReport('/reports/sankey?node=spending');
    await waitFor(async () => expect((await tableRows()).map((row) => row[0])).toEqual(['Rent', 'Food']));
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(saved.files).toHaveLength(1));
    expect(saved.files[0].name).toBe('money-flow-2026-03-spending.csv');
    expect(await saved.files[0].blob.text()).toBe(
      [
        'level,name,detail,amount,share_of_income',
        'All destinations / Monthly spending,Rent,,1200.00,24.0%',
        'All destinations / Monthly spending,Food,,300.10,6.0%',
      ].join('\n'),
    );
  });

  it('says how to see flows by tag when the ledger has no report namespace', async () => {
    renderReport('/reports/sankey', { 'GET /tags/report-roots': [] });
    await tableRows();
    expect(await screen.findByText('Flows by tag')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Tags page' })).toHaveAttribute('href', '/tags');
  });

  it('says so for a ledger with no budget period', async () => {
    renderReport('/reports/sankey', { 'GET /budgets/periods': [] });
    expect(await screen.findByText('No budget period yet')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Where the money went' })).toBeInTheDocument();
  });
});

describe('Money flow: a tag namespace', () => {
  pinTimeZone('UTC', '2026-03-14T12:00:00Z');
  const path = `/reports/sankey/${rootUuid}`;

  it("lists the namespace's top tags with their share of income, and its balance check", async () => {
    renderReport(path);
    expect(await tableRows()).toEqual([
      ['Food', '$300.00', '30.0%'],
      ['Fun', '$75.50', '7.6%'],
      ['Untagged', '$20.00', '2.0%'],
    ]);
    // The first of the month through today, as the report is asked for.
    const asked = api.calls('GET /reports/sankey/:uuid')[0];
    expect([asked.query.get('start_date'), asked.query.get('end_date')]).toEqual(['2026-03-01', '2026-03-14']);
    expect(screen.getByText('Spending · Mar 1 – Mar 14, 2026')).toBeInTheDocument();
    expect(screen.getByText(/^Income/).textContent).toBe('Income $1,000.00');
    expect(screen.getByText(/^Outflow/).textContent).toBe('Outflow $395.50');
    expect(screen.getByText(/^Residual/).textContent).toBe('Residual $604.50');
  });

  it("exports the namespace's table as CSV, named for its days", async () => {
    renderReport(path);
    await tableRows();
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(saved.files).toHaveLength(1));
    expect(saved.files[0].name).toBe('money-flow-spending-2026-03-01-to-2026-03-14.csv');
    expect(await saved.files[0].blob.text()).toBe(
      ['level,name,detail,amount,share_of_income', 'Spending,Food,,300.00,30.0%', 'Spending,Fun,,75.50,7.6%', 'Spending,Untagged,,20.00,2.0%'].join('\n'),
    );
  });

  // The server's untagged total adds untagged income to untagged outflow: 20 out and 1,000 in read "102.0% of income".
  it('gives the Untagged row no share of income when untagged income is part of it', async () => {
    renderReport(path, {
      'GET /reports/sankey/:uuid': {
        ...flow,
        links: flow.links.map((link) => (link.target === 'untagged' ? { ...link, value: 1020 } : link)),
        totals: { ...flow.totals, untagged_total: 1020 },
        _drilldown: {
          ...flow._drilldown,
          untagged: [
            ...(flow._drilldown['untagged'] ?? []),
            { budget_item_uuid: uuidFor(3, 25), budget_item_name: 'Wages', contribution: 1000, rule_applied: 'actual_override' },
          ],
        },
      },
    });
    expect(await tableRows()).toEqual([
      ['Food', '$300.00', '30.0%'],
      ['Fun', '$75.50', '7.6%'],
      ['Untagged', '$1,020.00', '—'],
    ]);
  });

  it('keeps each item\'s sign in a drilled list that has money in and money out', async () => {
    renderReport(`${path}?node=untagged`, {
      'GET /reports/sankey/:uuid': {
        ...flow,
        _drilldown: {
          ...flow._drilldown,
          untagged: [
            ...(flow._drilldown['untagged'] ?? []),
            { budget_item_uuid: uuidFor(3, 25), budget_item_name: 'Wages', contribution: 1000, rule_applied: 'actual_override' },
          ],
        },
      },
    });
    expect(await tableRows()).toEqual([
      ['Odds and endsExpense transactions', '($20.00)', '2.0%'],
      ['WagesActual (override)', '$1,000.00', '100.0%'],
    ]);
  });

  it('drills down the tag tree to the budget items behind a tag, with a trail of the way', async () => {
    renderReport(path);
    await tableRows();
    await userEvent.click(screen.getByRole('link', { name: 'Food' }));
    // The tag under it, then the budget item tagged Food itself.
    await waitFor(async () =>
      expect(await tableRows()).toEqual([
        ['Groceries', '$250.00', '25.0%'],
        ['Dining outExpense transactions', '$50.00', '5.0%'],
      ]),
    );
    await userEvent.click(screen.getByRole('link', { name: 'Groceries' }));
    await waitFor(async () => expect(await tableRows()).toEqual([['SupermarketActual (override)', '$250.00', '25.0%']]));
    expect(screen.getByRole('link', { name: 'Supermarket' })).toHaveAttribute('href', `/budget-items/${uuidFor(3, 22)}/view`);

    const trail = within(screen.getByRole('navigation', { name: 'Drill-down trail' }));
    expect(trail.getByRole('link', { name: 'Spending' })).toBeInTheDocument();
    expect(trail.getByText('Groceries')).toHaveAttribute('aria-current', 'page');
    await userEvent.click(trail.getByRole('link', { name: 'Food' }));
    await waitFor(async () => expect((await tableRows()).map((row) => row[0])).toEqual(['Groceries', 'Dining outExpense transactions']));
  });

  it('drills into a block clicked on the diagram, and back out when the namespace itself is clicked', async () => {
    renderReport(path);
    await tableRows();
    await userEvent.click(screen.getByRole('button', { name: 'Block Untagged' }));
    await waitFor(async () => expect(await tableRows()).toEqual([['Odds and endsExpense transactions', '$20.00', '2.0%']]));
    expect(screen.getByTestId('where').textContent).toContain('node=untagged');

    await userEvent.click(screen.getByRole('button', { name: 'Block Spending' }));
    await waitFor(async () => expect((await tableRows()).map((row) => row[0])).toEqual(['Food', 'Fun', 'Untagged']));
  });

  it('says it counts the transactions dated in its days', async () => {
    renderReport(path);
    await tableRows();
    expect(screen.getByText('Transactions dated Mar 1 – Mar 14, 2026')).toBeInTheDocument();
  });

  it("asks for a budget period's report by the period, and says it counts what is filed under it", async () => {
    renderReport(`${path}?budget_period=${march.uuid}`, {
      'GET /reports/sankey/:uuid': {
        ...flow,
        period: { start_date: '2026-03-01', end_date: '2026-03-31', budget_period_uuid: march.uuid, budget_period_name: 'March 2026', basis: 'budget_period' },
      },
    });
    await tableRows();
    const asked = api.calls('GET /reports/sankey/:uuid')[0];
    expect([asked.query.get('budget_period_uuid'), asked.query.get('start_date'), asked.query.get('end_date')]).toEqual([march.uuid, null, null]);
    expect(screen.getByText('Transactions filed under March 2026')).toBeInTheDocument();
    expect(screen.getByText('Spending · March 2026')).toBeInTheDocument();
    // Back to the budget method on that period's month.
    await userEvent.click(screen.getByRole('combobox', { name: 'Namespace' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Budget method' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/reports/sankey?period=2026-03'));
  });

  it('goes back to the budget method on the month its days start in, not the session\'s last month', async () => {
    sessionStorage.setItem('selected-budget-period', '2026-03');
    renderReport(`${path}?start_date=2026-02-01&end_date=2026-02-28&node=untagged`);
    await tableRows();
    await userEvent.click(screen.getByRole('combobox', { name: 'Namespace' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Budget method' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/reports/sankey?period=2026-02'));
  });

  it('has no way to flip the diagram: money flows left to right', async () => {
    renderReport(path);
    await tableRows();
    expect(bands()[0]).toBe(`tag:${rootUuid} > tag:${tag(2)}: 300`);
    expect(screen.queryByRole('button', { name: /flip/i })).toBeNull();
  });

  describe('with income: the server sends its links income-left', () => {
    // Cash flow > Income > Salary (income: its links run toward the root), Cash flow > Food >
    // Groceries (outflow: away from it), and what is untagged. These are the links the server
    // sends, and the ones the page before the redesign gave the diagram as they came.
    const cash = uuidFor(9, 20);
    const t = (n: number) => uuidFor(9, 20 + n);
    const incomeFlow: z.input<typeof sankeyResponseSchema> = {
      ...flow,
      namespace: { uuid: cash, name: 'Cash flow', flow_measure: 'effective', max_depth: 2 },
      nodes: [
        { id: `tag:${t(3)}`, label: 'Salary', level: 2, color: '#118844' },
        { id: `tag:${t(1)}`, label: 'Income', level: 1, color: '#22aa55' },
        { id: `tag:${cash}`, label: 'Cash flow', level: 0, color: '#334455' },
        { id: `tag:${t(4)}`, label: 'Groceries', level: 2, color: '#aa2222' },
        { id: `tag:${t(2)}`, label: 'Food', level: 1, color: '#cc3333' },
        { id: 'untagged', label: 'Untagged', level: 1, color: '#9ca3af' },
      ],
      links: [
        { source: `tag:${cash}`, target: `tag:${t(2)}`, value: 400 },
        { source: `tag:${t(1)}`, target: `tag:${cash}`, value: 3000 },
        { source: `tag:${t(3)}`, target: `tag:${t(1)}`, value: 3000 },
        { source: `tag:${t(2)}`, target: `tag:${t(4)}`, value: 400 },
        { source: `tag:${cash}`, target: 'untagged', value: 50 },
      ],
      totals: {
        by_root_child: [
          { tag_uuid: t(1), label: 'Income', total: 3000 },
          { tag_uuid: t(2), label: 'Food', total: 400 },
        ],
        untagged_total: 50,
        balance_check: { income_total: 3000, outflow_total: 450, unallocated_residual: 2550 },
      },
      _drilldown: {},
    };
    const incomePath = `/reports/sankey/${cash}?start_date=2026-03-01&end_date=2026-03-14`;
    const leftToRight = [
      `tag:${cash} > tag:${t(2)}: 400`,
      `tag:${t(1)} > tag:${cash}: 3000`,
      `tag:${t(3)} > tag:${t(1)}: 3000`,
      `tag:${t(2)} > tag:${t(4)}: 400`,
      `tag:${cash} > untagged: 50`,
    ];

    it('draws the links as the server sent them: Salary feeding Income feeding the root, what it went to on the right', async () => {
      renderReport(incomePath, { 'GET /reports/sankey/:uuid': incomeFlow });
      await tableRows();
      expect(bands()).toEqual(leftToRight);
      expect(screen.queryByText(/Flipped/)).toBeNull();
      // The data table under the diagram says which way the money went: Salary into Income.
      await userEvent.click(screen.getByRole('button', { name: 'Show data' }));
      const data = within(screen.getAllByRole('table')[0] as HTMLElement).getAllByRole('row').slice(1).map((row) => [...row.querySelectorAll('th, td')].slice(0, 2).map((cell) => cell.textContent));
      expect(data).toEqual([
        ['Cash flow', 'Food'],
        ['Income', 'Cash flow'],
        ['Salary', 'Income'],
        ['Food', 'Groceries'],
        ['Cash flow', 'Untagged'],
      ]);
    });

    it.each(['direction=rl', 'flip=1', 'direction=rl&flip=1'])(
      'keeps money flowing left to right with an old address setting (%s), and drops it at the next change',
      async (old) => {
        renderReport(`${incomePath}&${old}`, { 'GET /reports/sankey/:uuid': incomeFlow });
        await tableRows();
        expect(bands()).toEqual(leftToRight);

        await userEvent.click(screen.getByRole('button', { name: 'Transfers' }));
        await waitFor(() => expect(screen.getByTestId('where').textContent).toContain('include_transfers=true'));
        const where = screen.getByTestId('where').textContent ?? '';
        expect(where).not.toContain('direction');
        expect(where).not.toContain('flip');
        expect(bands()).toEqual(leftToRight);
      },
    );

    it('drops old address settings when switching namespace', async () => {
      const other = uuidFor(9, 30);
      renderReport(`${incomePath}&flip=1&direction=rl`, {
        'GET /reports/sankey/:uuid': incomeFlow,
        'GET /tags/report-roots': [
          ...reportRoots,
          { ...reportRoots[0], id: 2, uuid: other, name: 'Who for' },
        ],
      });
      await tableRows();
      await userEvent.click(screen.getByRole('combobox', { name: 'Namespace' }));
      await userEvent.click(await screen.findByRole('option', { name: /Who for/ }));
      await waitFor(() => expect(screen.getByTestId('where').textContent).toContain(`/reports/sankey/${other}?`));
      const where = screen.getByTestId('where').textContent ?? '';
      expect(where).not.toContain('flip');
      expect(where).not.toContain('direction');
    });

    it('does not ask the server for a direction', async () => {
      renderReport(`${incomePath}&direction=rl`, { 'GET /reports/sankey/:uuid': incomeFlow });
      await tableRows();
      const calls = api.calls('GET /reports/sankey/:uuid');
      expect(calls).toHaveLength(1);
      expect(calls[0]?.query.has('direction')).toBe(false);
    });
  });

  it('asks again without untagged items, or with transfers, when a chip is pressed', async () => {
    renderReport(path);
    await tableRows();
    const last = () => {
      const calls = api.calls('GET /reports/sankey/:uuid');
      return calls[calls.length - 1]?.query;
    };
    expect([last()?.get('include_untagged'), last()?.get('include_transfers')]).toEqual(['true', 'false']);

    await userEvent.click(screen.getByRole('button', { name: 'Untagged' }));
    await waitFor(() => expect(last()?.get('include_untagged')).toBe('false'));
    await userEvent.click(screen.getByRole('button', { name: 'Transfers' }));
    await waitFor(() => expect(last()?.get('include_transfers')).toBe('true'));
  });

  it('says so when the report does not load, under its heading and filters', async () => {
    renderReport(path, { 'GET /reports/sankey/:uuid': { status: 500, body: { error: 'Internal server error', code: 'INTERNAL_ERROR', requestId: 'req-500' } } });
    expect(await screen.findByText("The report didn't load")).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Where the money went' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
