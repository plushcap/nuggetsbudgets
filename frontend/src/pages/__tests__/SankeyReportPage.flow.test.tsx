import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import type { moneyFlowResponseSchema, reportRootListResponseSchema, sankeyResponseSchema } from '@nuggets/shared';
import type { z } from 'zod';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRoute } from '../../test/apiServer';
import { budgetPeriod, budgetPeriodItem, category, uuidFor } from '../../test/fixtures';
import { pinTimeZone } from '../../test/timeZone';
import SankeyReportPage, { categoryFlowColors } from '../SankeyReportPage';

/**
 * The money-flow report's views: the money flow by category, the main one (`/reports/sankey`),
 * over the selected budget month or a range of days; the budget method's own flow for the
 * selected period (`/reports/sankey/budget-method`); and a tag namespace's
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
];

const rootUuid = uuidFor(9, 1);
const tag = (n: number) => uuidFor(9, n);
const reportRoots: z.input<typeof reportRootListResponseSchema> = [
  {
    id: 1, uuid: rootUuid, name: 'Spending', color: null, icon: null, description: null, report_flow_measure: null,
    created_at: '2026-01-01T12:00:00.000Z', updated_at: null, descendant_count: 3, budget_item_tagging_count: 4,
  },
];

// Income in; Spending > Food > Groceries and Spending > Fun out; what is untagged; what was saved.
const flow: z.input<typeof sankeyResponseSchema> = {
  namespace: { uuid: rootUuid, name: 'Spending', flow_measure: 'actual', max_depth: 2 },
  period: { start_date: '2026-03-01', end_date: '2026-03-14', budget_period_uuid: null, budget_period_name: null, basis: 'dates', planned_periods: null },
  direction: 'lr',
  nodes: [
    { id: `tag:${rootUuid}`, label: 'Spending', level: 0, color: '#aa5500', side: 'root', kind: 'root', tag_uuid: rootUuid, value: 1000 },
    { id: `in:${tag(5)}`, label: 'Income', level: 1, color: '#2255aa', side: 'in', kind: 'tag', tag_uuid: tag(5), value: 1000 },
    { id: `out:${tag(2)}`, label: 'Food', level: 1, color: '#22aa55', side: 'out', kind: 'tag', tag_uuid: tag(2), value: 300 },
    { id: `out:${tag(3)}`, label: 'Groceries', level: 2, color: '#118844', side: 'out', kind: 'tag', tag_uuid: tag(3), value: 250 },
    { id: `out:${tag(4)}`, label: 'Fun', level: 1, color: '#aa22aa', side: 'out', kind: 'tag', tag_uuid: tag(4), value: 75.5 },
    { id: 'out:untagged', label: 'Untagged', level: 1, color: '#9ca3af', side: 'out', kind: 'untagged', tag_uuid: null, value: 20 },
    { id: 'saved', label: 'Saved', level: 1, color: '#64748b', side: 'out', kind: 'balance', tag_uuid: null, value: 604.5 },
  ],
  links: [
    { source: `in:${tag(5)}`, target: `tag:${rootUuid}`, value: 1000 },
    { source: `tag:${rootUuid}`, target: `out:${tag(2)}`, value: 300 },
    { source: `out:${tag(2)}`, target: `out:${tag(3)}`, value: 250 },
    { source: `tag:${rootUuid}`, target: `out:${tag(4)}`, value: 75.5 },
    { source: `tag:${rootUuid}`, target: 'out:untagged', value: 20 },
    { source: `tag:${rootUuid}`, target: 'saved', value: 604.5 },
  ],
  totals: { money_in: 1000, money_out: 395.5, saved: 604.5, untagged_in: 0, untagged_out: 20 },
  _drilldown: {
    [`in:${tag(5)}`]: [{ label: 'Salary', budget_item_uuid: uuidFor(3, 20), amount: 1000, count: 2 }],
    [`out:${tag(2)}`]: [{ label: 'Dining out', budget_item_uuid: uuidFor(3, 21), amount: -50, count: 3 }],
    [`out:${tag(3)}`]: [{ label: 'Supermarket', budget_item_uuid: uuidFor(3, 22), amount: -250, count: 5 }],
    [`out:${tag(4)}`]: [{ label: 'Fun money', budget_item_uuid: uuidFor(3, 23), amount: -75.5, count: 1 }],
    'out:untagged': [{ label: 'Odds and ends', budget_item_uuid: uuidFor(3, 24), amount: -20, count: 1 }],
  },
};

// The money flow by category in March 2026: Income › Salary in; Home (› Utilities) and Savings
// out; what is uncategorized; what was saved.
const cat = (n: number) => uuidFor(35, n);
const categories = [
  category({ id: 1, name: 'Income', designation: 'income' }),
  category({ id: 2, name: 'Salary', parent_uuid: cat(1), side: 'income' }),
  category({ id: 4, name: 'Home' }),
  category({ id: 5, name: 'Utilities', parent_uuid: cat(4) }),
  category({ id: 6, name: 'Savings' }),
];
const moneyFlow: z.input<typeof moneyFlowResponseSchema> = {
  flow_measure: 'actual',
  max_depth: 2,
  period: { start_date: '2026-03-01', end_date: '2026-03-31', budget_period_uuid: march.uuid, budget_period_name: 'March 2026', basis: 'budget_period', planned_periods: null },
  nodes: [
    { id: 'root', label: 'Money flow', level: 0, color: '#64748b', side: 'root', kind: 'root', tag_uuid: null, value: 4000 },
    { id: `in:${cat(1)}`, label: 'Income', level: 1, color: '', side: 'in', kind: 'category', tag_uuid: cat(1), value: 4000 },
    { id: `in:${cat(2)}`, label: 'Salary', level: 2, color: '', side: 'in', kind: 'category', tag_uuid: cat(2), value: 4000 },
    { id: `out:${cat(4)}`, label: 'Home', level: 1, color: '', side: 'out', kind: 'category', tag_uuid: cat(4), value: 1500 },
    { id: `out:${cat(5)}`, label: 'Utilities', level: 2, color: '', side: 'out', kind: 'category', tag_uuid: cat(5), value: 300 },
    { id: `out:${cat(6)}`, label: 'Savings', level: 1, color: '', side: 'out', kind: 'category', tag_uuid: cat(6), value: 500 },
    { id: 'out:uncategorized', label: 'Uncategorized', level: 1, color: '#9ca3af', side: 'out', kind: 'uncategorized', tag_uuid: null, value: 100 },
    { id: 'saved', label: 'Saved', level: 1, color: '#64748b', side: 'out', kind: 'balance', tag_uuid: null, value: 1900 },
  ],
  links: [
    { source: `in:${cat(2)}`, target: `in:${cat(1)}`, value: 4000 },
    { source: `in:${cat(1)}`, target: 'root', value: 4000 },
    { source: 'root', target: `out:${cat(4)}`, value: 1500 },
    { source: `out:${cat(4)}`, target: `out:${cat(5)}`, value: 300 },
    { source: 'root', target: `out:${cat(6)}`, value: 500 },
    { source: 'root', target: 'out:uncategorized', value: 100 },
    { source: 'root', target: 'saved', value: 1900 },
  ],
  totals: { money_in: 4000, money_out: 2100, saved: 1900, untagged_in: 0, untagged_out: 100 },
  _drilldown: {
    [`in:${cat(2)}`]: [{ label: 'Paycheck', budget_item_uuid: uuidFor(3, 30), amount: 4000, count: 2 }],
    [`out:${cat(4)}`]: [{ label: 'Rent', budget_item_uuid: uuidFor(3, 31), amount: -1200, count: 1 }],
    [`out:${cat(5)}`]: [{ label: 'Power', budget_item_uuid: uuidFor(3, 32), amount: -300, count: 3 }],
    [`out:${cat(6)}`]: [{ label: 'Emergency fund', budget_item_uuid: uuidFor(3, 33), amount: -500, count: 1 }],
    'out:uncategorized': [{ label: 'Not filed under a budget item', budget_item_uuid: null, amount: -100, count: 2 }],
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
    'GET /reports/money-flow': moneyFlow,
    'GET /categories': categories,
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

describe('Money flow: the budget method', () => {
  // A day in March 2026, the newest of the fixture's periods.
  pinTimeZone('UTC', '2026-03-14T12:00:00Z');

  it("divides the period's income among spending, envelopes and what is left, with no block for goals", async () => {
    renderReport('/reports/sankey/budget-method');
    expect(await screen.findByRole('heading', { level: 1, name: 'Where the money went' })).toBeInTheDocument();
    // It stays on its own address: no namespace is chosen for it.
    await waitFor(() => expect(api.calls('GET /budgets/periods/:uuid/items')[0]?.params['uuid']).toBe(march.uuid));
    expect(api.calls('GET /reports/sankey/:uuid')).toHaveLength(0);

    // 5,000 in; 1,200 + 300.10 spent; 500 to envelopes; 2,999.90 left. A savings goal isn't in the budget.
    expect(await tableRows()).toEqual([
      ['Monthly spending', '$1,500.10', '30.0%'],
      ['Envelopes', '$500.00', '10.0%'],
      ['Left this month', '$2,999.90', '60.0%'],
    ]);
    expect(bands()).toEqual(['income > spending: 1500.1', 'income > envelopes: 500', 'income > left: 2999.9']);
    expect(screen.queryByRole('button', { name: 'Block Goals' })).not.toBeInTheDocument();
    expect(screen.getByText('March 2026')).toBeInTheDocument();
    expect(screen.getByText('Income this period:').textContent).toBe('Income this period: $5,000.00');
  });

  // The budget method counts what is filed under the period (its items' figures), and a namespace
  // opened from it is that period's report, counted the same way, not the days it covers.
  it('says it counts what is filed under the period, and opens a namespace on that period', async () => {
    renderReport('/reports/sankey/budget-method');
    await tableRows();
    expect(screen.getByText('Transactions filed under March 2026')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'View' }));
    await userEvent.click(await screen.findByRole('option', { name: /^Spending/ }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(`/reports/sankey/${rootUuid}?budget_period=${march.uuid}`));
  });

  it('shows the month its address names', async () => {
    renderReport('/reports/sankey/budget-method?period=2026-02');
    await waitFor(() => expect(api.calls('GET /budgets/periods/:uuid/items')[0]?.params['uuid']).toBe(periods[0].uuid));
    expect(await screen.findByText('February 2026')).toBeInTheDocument();
    // What is left is "this month's" only for the household's month today.
    expect((await tableRows()).map((row) => row[0])).toContain('Left in February 2026');
  });

  it('draws no band for a month that spent more than came in, and shows what is left as negative', async () => {
    renderReport('/reports/sankey/budget-method', {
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
      ['Left this month', '($200.00)', '—'],
    ]);
    expect(bands()).toEqual(['income > spending: 1200']);
  });

  it('drills into a block from its row, with a trail back out', async () => {
    renderReport('/reports/sankey/budget-method');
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
    await waitFor(async () => expect((await tableRows()).map((row) => row[0])).toEqual(['Monthly spending', 'Envelopes', 'Left this month']));
    expect(screen.getByTestId('where').textContent).not.toContain('node=');
  });

  it('drills into a block clicked on the diagram, and lists the income behind it', async () => {
    renderReport('/reports/sankey/budget-method');
    await tableRows();
    await userEvent.click(screen.getByRole('button', { name: 'Block Envelopes' }));
    await waitFor(async () => expect(await tableRows()).toEqual([['Car repairs', '$500.00', '10.0%']]));

    await userEvent.click(screen.getByRole('link', { name: 'See income sources' }));
    await waitFor(async () =>
      expect(await tableRows()).toEqual([
        ['Salary', '$4,000.00', '80.0%'],
        ['Side work', '$1,000.00', '20.0%'],
      ]),
    );
  });

  it('opens on the block its address names', async () => {
    renderReport('/reports/sankey/budget-method?node=envelopes');
    await waitFor(async () => expect(await tableRows()).toEqual([['Car repairs', '$500.00', '10.0%']]));
  });

  it('exports the table as it stands, drilled in, as CSV', async () => {
    renderReport('/reports/sankey/budget-method?node=spending');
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
    renderReport('/reports/sankey/budget-method', { 'GET /tags/report-roots': [] });
    await tableRows();
    expect(await screen.findByText('Flows by tag')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Tags page' })).toHaveAttribute('href', '/tags');
  });

  it('says so for a ledger with no budget period', async () => {
    renderReport('/reports/sankey/budget-method', { 'GET /budgets/periods': [] });
    expect(await screen.findByText('No budget period yet')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Where the money went' })).toBeInTheDocument();
  });
});

describe('Money flow: a tag namespace', () => {
  pinTimeZone('UTC', '2026-03-14T12:00:00Z');
  const path = `/reports/sankey/${rootUuid}`;
  const topRows = [
    ['IncomeMoney in', '$1,000.00', '100.0%'],
    ['FoodMoney out', '$300.00', '30.0%'],
    ['FunMoney out', '$75.50', '7.6%'],
    ['UntaggedMoney out', '$20.00', '2.0%'],
    ['SavedMoney out', '$604.50', '60.5%'],
  ];

  it("lists the namespace's blocks of both sides with their share of money in, and the balance", async () => {
    renderReport(path);
    expect(await tableRows()).toEqual(topRows);
    // The first of the month through today, as the report is asked for.
    const asked = api.calls('GET /reports/sankey/:uuid')[0];
    expect([asked.query.get('start_date'), asked.query.get('end_date')]).toEqual(['2026-03-01', '2026-03-14']);
    expect(screen.getByText('Spending · Mar 1 – Mar 14, 2026')).toBeInTheDocument();
    // The footer's figures (the rows' "Money in" and "Money out" say which side a block is on).
    const footer = (prefix: string) => screen.getAllByText(new RegExp(`^${prefix}`)).map((el) => el.textContent).find((text) => text?.includes('$'));
    expect(footer('Money in')).toBe('Money in $1,000.00');
    expect(footer('Money out')).toBe('Money out $395.50');
    expect(footer('Saved')).toBe('Saved $604.50');
  });

  it('says From savings when more went out than came in', async () => {
    renderReport(path, {
      'GET /reports/sankey/:uuid': { ...flow, totals: { ...flow.totals, saved: -25 } },
    });
    await tableRows();
    expect(screen.getByText(/^From savings/).textContent).toBe('From savings $25.00');
  });

  it("exports the namespace's table as CSV, named for its days", async () => {
    renderReport(path);
    await tableRows();
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(saved.files).toHaveLength(1));
    expect(saved.files[0].name).toBe('money-flow-spending-2026-03-01-to-2026-03-14.csv');
    expect(await saved.files[0].blob.text()).toBe(
      [
        'level,name,detail,amount,share_of_income',
        'Spending,Income,Money in,1000.00,100.0%',
        'Spending,Food,Money out,300.00,30.0%',
        'Spending,Fun,Money out,75.50,7.6%',
        'Spending,Untagged,Money out,20.00,2.0%',
        'Spending,Saved,Money out,604.50,60.5%',
      ].join('\n'),
    );
  });

  it("keeps each line's sign in a drilled list that has money in and money out", async () => {
    renderReport(`${path}?node=out:${tag(4)}`, {
      'GET /reports/sankey/:uuid': {
        ...flow,
        _drilldown: {
          ...flow._drilldown,
          [`out:${tag(4)}`]: [
            { label: 'Fun money', budget_item_uuid: uuidFor(3, 23), amount: -85.5, count: 2 },
            { label: 'Not filed under a budget item', budget_item_uuid: null, amount: 10, count: 1 },
          ],
        },
      },
    });
    expect(await tableRows()).toEqual([
      ['Fun money2 transactions', '($85.50)', '8.6%'],
      ['Not filed under a budget item1 transaction', '$10.00', '1.0%'],
    ]);
  });

  it('drills down the tag tree to the budget items behind a tag, with a trail of the way', async () => {
    renderReport(path);
    await tableRows();
    await userEvent.click(screen.getByRole('link', { name: 'Food' }));
    // The tag under it, then the budget item whose money is Food's own.
    await waitFor(async () =>
      expect(await tableRows()).toEqual([
        ['Groceries', '$250.00', '25.0%'],
        ['Dining out3 transactions', '$50.00', '5.0%'],
      ]),
    );
    await userEvent.click(screen.getByRole('link', { name: 'Groceries' }));
    await waitFor(async () => expect(await tableRows()).toEqual([['Supermarket5 transactions', '$250.00', '25.0%']]));
    expect(screen.getByRole('link', { name: 'Supermarket' })).toHaveAttribute('href', `/budget-items/${uuidFor(3, 22)}/view`);

    const trail = within(screen.getByRole('navigation', { name: 'Drill-down trail' }));
    expect(trail.getByRole('link', { name: 'Spending' })).toBeInTheDocument();
    expect(trail.getByText('Groceries')).toHaveAttribute('aria-current', 'page');
    await userEvent.click(trail.getByRole('link', { name: 'Food' }));
    await waitFor(async () => expect((await tableRows()).map((row) => row[0])).toEqual(['Groceries', 'Dining out3 transactions']));
  });

  it('drills into a block clicked on the diagram, and back out when the namespace itself is clicked', async () => {
    renderReport(path);
    await tableRows();
    await userEvent.click(screen.getByRole('button', { name: 'Block Untagged' }));
    await waitFor(async () => expect(await tableRows()).toEqual([['Odds and ends1 transaction', '$20.00', '2.0%']]));
    expect(screen.getByTestId('where').textContent).toContain('node=out%3Auntagged');

    await userEvent.click(screen.getByRole('button', { name: 'Block Spending' }));
    await waitFor(async () => expect((await tableRows()).map((row) => row[0])).toEqual(topRows.map((row) => row[0])));
  });

  it("opens an address of the page before money in had its own side on that tag's block", async () => {
    renderReport(`${path}?node=untagged`);
    expect(await tableRows()).toEqual([['Odds and ends1 transaction', '$20.00', '2.0%']]);
  });

  it('says it counts the transactions dated in its days', async () => {
    renderReport(path);
    await tableRows();
    expect(screen.getByText('Transactions dated Mar 1 – Mar 14, 2026')).toBeInTheDocument();
  });

  it('says Planned counts the budget months wholly inside its days', async () => {
    renderReport(`${path}?flow_measure=allocated`, {
      'GET /reports/sankey/:uuid': {
        ...flow,
        namespace: { ...flow.namespace, flow_measure: 'allocated' },
        period: { ...flow.period, planned_periods: 2 },
      },
    });
    await tableRows();
    expect(api.calls('GET /reports/sankey/:uuid')[0]?.query.get('flow_measure_override')).toBe('allocated');
    expect(screen.getByText('Planned amounts of the 2 budget months wholly inside Mar 1 – Mar 14, 2026')).toBeInTheDocument();
    expect(screen.getByText(/^Left unplanned/).textContent).toBe('Left unplanned $604.50');
  });

  it("asks for a budget period's report by the period, and says it counts what is filed under it", async () => {
    renderReport(`${path}?budget_period=${march.uuid}`, {
      'GET /reports/sankey/:uuid': {
        ...flow,
        period: { start_date: '2026-03-01', end_date: '2026-03-31', budget_period_uuid: march.uuid, budget_period_name: 'March 2026', basis: 'budget_period', planned_periods: null },
      },
    });
    await tableRows();
    const asked = api.calls('GET /reports/sankey/:uuid')[0];
    expect([asked.query.get('budget_period_uuid'), asked.query.get('start_date'), asked.query.get('end_date')]).toEqual([march.uuid, null, null]);
    expect(screen.getByText('Transactions filed under March 2026')).toBeInTheDocument();
    expect(screen.getByText('Spending · March 2026')).toBeInTheDocument();
    // Back to the budget method on that period's month.
    await userEvent.click(screen.getByRole('combobox', { name: 'View' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Budget method' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/reports/sankey/budget-method?period=2026-03'));
  });

  it('goes back to the budget method on the month its days start in, not the session\'s last month', async () => {
    sessionStorage.setItem('selected-budget-period', '2026-03');
    renderReport(`${path}?start_date=2026-02-01&end_date=2026-02-28&node=untagged`);
    await tableRows();
    await userEvent.click(screen.getByRole('combobox', { name: 'View' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Budget method' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/reports/sankey/budget-method?period=2026-02'));
  });

  it('draws the links as the server sent them: money in on the left, the root in the middle, money out on the right', async () => {
    renderReport(path);
    await tableRows();
    expect(bands()).toEqual([
      `in:${tag(5)} > tag:${rootUuid}: 1000`,
      `tag:${rootUuid} > out:${tag(2)}: 300`,
      `out:${tag(2)} > out:${tag(3)}: 250`,
      `tag:${rootUuid} > out:${tag(4)}: 75.5`,
      `tag:${rootUuid} > out:untagged: 20`,
      `tag:${rootUuid} > saved: 604.5`,
    ]);
    expect(screen.queryByRole('button', { name: /flip/i })).toBeNull();
  });

  it.each(['direction=rl', 'flip=1', 'direction=rl&flip=1'])(
    'keeps money flowing left to right with an old address setting (%s), and drops it at the next change',
    async (old) => {
      renderReport(`${path}?${old}`);
      await tableRows();
      await userEvent.click(screen.getByRole('button', { name: 'Transfers' }));
      await waitFor(() => expect(screen.getByTestId('where').textContent).toContain('include_transfers=true'));
      const where = screen.getByTestId('where').textContent ?? '';
      expect(where).not.toContain('direction');
      expect(where).not.toContain('flip');
      const calls = api.calls('GET /reports/sankey/:uuid');
      expect(calls.every((call) => !call.query.has('direction'))).toBe(true);
    },
  );

  it('drops old address settings when switching namespace', async () => {
    const other = uuidFor(9, 30);
    renderReport(`${path}?flip=1&direction=rl`, {
      'GET /tags/report-roots': [...reportRoots, { ...reportRoots[0], id: 2, uuid: other, name: 'Who for' }],
    });
    await tableRows();
    await userEvent.click(screen.getByRole('combobox', { name: 'View' }));
    await userEvent.click(await screen.findByRole('option', { name: /Who for/ }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toContain(`/reports/sankey/${other}`));
    const where = screen.getByTestId('where').textContent ?? '';
    expect(where).not.toContain('flip');
    expect(where).not.toContain('direction');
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

describe('Money flow: by category (the main view)', () => {
  pinTimeZone('UTC', '2026-03-14T12:00:00Z');
  const asked = () => {
    const calls = api.calls('GET /reports/money-flow');
    return calls[calls.length - 1]?.query;
  };
  const topRows = [
    ['IncomeMoney in', '$4,000.00', '100.0%'],
    ['HomeMoney out', '$1,500.00', '37.5%'],
    ['SavingsMoney out', '$500.00', '12.5%'],
    ['UncategorizedMoney out', '$100.00', '2.5%'],
    ['SavedMoney out', '$1,900.00', '47.5%'],
  ];

  it('opens on the selected budget month: what is filed under it, by category, both sides and the balance', async () => {
    renderReport('/reports/sankey');
    expect(await tableRows()).toEqual(topRows);
    expect(screen.getByRole('combobox', { name: 'View' })).toHaveTextContent('Categories');
    const query = asked();
    expect(Object.fromEntries(query ?? [])).toEqual({
      budget_period_uuid: march.uuid,
      flow_measure: 'actual',
      include_uncategorized: 'true',
      include_transfers: 'false',
    });
    expect(api.calls('GET /reports/sankey/:uuid')).toHaveLength(0);
    expect(screen.getByText('Transactions filed under March 2026')).toBeInTheDocument();
    expect(screen.getByText('Categories · March 2026')).toBeInTheDocument();
    // The address names the month it shows.
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/reports/sankey?period=2026-03'));
    const footer = (prefix: string) => screen.getAllByText(new RegExp(`^${prefix}`)).map((el) => el.textContent).find((text) => text?.includes('$'));
    expect(footer('Money in')).toBe('Money in $4,000.00');
    expect(footer('Money out')).toBe('Money out $2,100.00');
    expect(footer('Saved')).toBe('Saved $1,900.00');
    expect(footer('Uncategorized')).toBe('Uncategorized $0.00 in, $100.00 out');
  });

  it('offers Categories first, then the budget method, then the tag namespaces', async () => {
    renderReport('/reports/sankey');
    await tableRows();
    await userEvent.click(screen.getByRole('combobox', { name: 'View' }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Categories', 'Budget method', 'Spending (4 tagged)']);
  });

  it('shows the month its address names (the Reports page links one)', async () => {
    renderReport('/reports/sankey?period=2026-02');
    await waitFor(() => expect(asked()?.get('budget_period_uuid')).toBe(periods[0].uuid));
  });

  it('draws the links as the server sent them, income on the left and spending on the right', async () => {
    renderReport('/reports/sankey');
    await tableRows();
    expect(bands()).toEqual([
      `in:${cat(2)} > in:${cat(1)}: 4000`,
      `in:${cat(1)} > root: 4000`,
      `root > out:${cat(4)}: 1500`,
      `out:${cat(4)} > out:${cat(5)}: 300`,
      `root > out:${cat(6)}: 500`,
      'root > out:uncategorized: 100',
      'root > saved: 1900',
    ]);
  });

  it('drills down the category tree to the budget items behind a category, with a trail back out', async () => {
    renderReport('/reports/sankey');
    await tableRows();
    await userEvent.click(screen.getByRole('link', { name: 'Home' }));
    await waitFor(async () =>
      expect(await tableRows()).toEqual([
        ['Utilities', '$300.00', '7.5%'],
        ['Rent1 transaction', '$1,200.00', '30.0%'],
      ]),
    );
    await userEvent.click(screen.getByRole('link', { name: 'Utilities' }));
    await waitFor(async () => expect(await tableRows()).toEqual([['Power3 transactions', '$300.00', '7.5%']]));
    expect(screen.getByRole('link', { name: 'Power' })).toHaveAttribute('href', `/budget-items/${uuidFor(3, 32)}/view`);
    const trail = within(screen.getByRole('navigation', { name: 'Drill-down trail' }));
    expect(trail.getByText('Utilities')).toHaveAttribute('aria-current', 'page');
    await userEvent.click(trail.getByRole('link', { name: 'All categories' }));
    await waitFor(async () => expect(await tableRows()).toEqual(topRows));
  });

  it('drills into a block clicked on the diagram, and back out when the root is clicked', async () => {
    renderReport('/reports/sankey');
    await tableRows();
    await userEvent.click(screen.getByRole('button', { name: 'Block Uncategorized' }));
    await waitFor(async () => expect(await tableRows()).toEqual([['Not filed under a budget item2 transactions', '$100.00', '2.5%']]));
    await userEvent.click(screen.getByRole('button', { name: 'Block Money flow' }));
    await waitFor(async () => expect(await tableRows()).toEqual(topRows));
  });

  it('counts a range of days once Dates is chosen, starting from the month’s days', async () => {
    renderReport('/reports/sankey');
    await tableRows();
    await userEvent.click(screen.getByRole('combobox', { name: 'Window' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Dates' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/reports/sankey?start_date=2026-03-01&end_date=2026-03-31'));
    await waitFor(() => expect(asked()?.get('start_date')).toBe('2026-03-01'));
    expect([asked()?.get('end_date'), asked()?.get('budget_period_uuid')]).toEqual(['2026-03-31', null]);
    // And back to a budget month: the one the days start in.
    await userEvent.click(screen.getByRole('combobox', { name: 'Window' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Budget month' }));
    await waitFor(() => expect(asked()?.get('budget_period_uuid')).toBe(march.uuid));
  });

  it('asks for Planned, without the uncategorized, or with transfers, as chosen', async () => {
    renderReport('/reports/sankey');
    await tableRows();
    await userEvent.click(screen.getByRole('combobox', { name: 'Measure' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Planned' }));
    await waitFor(() => expect(asked()?.get('flow_measure')).toBe('allocated'));
    await userEvent.click(screen.getByRole('button', { name: 'Uncategorized' }));
    await waitFor(() => expect(asked()?.get('include_uncategorized')).toBe('false'));
    await userEvent.click(screen.getByRole('button', { name: 'Transfers' }));
    await waitFor(() => expect(asked()?.get('include_transfers')).toBe('true'));
  });

  it('says Left unplanned for Planned, and From savings when more went out than came in', async () => {
    renderReport('/reports/sankey?flow_measure=allocated', { 'GET /reports/money-flow': { ...moneyFlow, flow_measure: 'allocated' } });
    await tableRows();
    expect(screen.getByText(/^Left unplanned/).textContent).toBe('Left unplanned $1,900.00');
    expect(screen.getByText('Planned amounts of March 2026')).toBeInTheDocument();
  });

  it('says From savings when more went out than came in', async () => {
    renderReport('/reports/sankey', { 'GET /reports/money-flow': { ...moneyFlow, totals: { ...moneyFlow.totals, saved: -25 } } });
    await tableRows();
    expect(screen.getByText(/^From savings/).textContent).toBe('From savings $25.00');
  });

  it('exports the table as it stands as CSV, named for its days', async () => {
    renderReport('/reports/sankey');
    await tableRows();
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(saved.files).toHaveLength(1));
    expect(saved.files[0].name).toBe('money-flow-categories-2026-03-01-to-2026-03-31.csv');
    expect(await saved.files[0].blob.text()).toBe(
      [
        'level,name,detail,amount,share_of_income',
        'All categories,Income,Money in,4000.00,100.0%',
        'All categories,Home,Money out,1500.00,37.5%',
        'All categories,Savings,Money out,500.00,12.5%',
        'All categories,Uncategorized,Money out,100.00,2.5%',
        'All categories,Saved,Money out,1900.00,47.5%',
      ].join('\n'),
    );
  });

  it('opens the budget method, or a tag namespace, on the same month', async () => {
    renderReport('/reports/sankey');
    await tableRows();
    await userEvent.click(screen.getByRole('combobox', { name: 'View' }));
    await userEvent.click(await screen.findByRole('option', { name: /^Spending/ }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(`/reports/sankey/${rootUuid}?budget_period=${march.uuid}`));
  });

  it('comes back from the budget method on its month', async () => {
    renderReport('/reports/sankey/budget-method?period=2026-02');
    await tableRows();
    await userEvent.click(screen.getByRole('combobox', { name: 'View' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Categories' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/reports/sankey?period=2026-02'));
    await waitFor(() => expect(asked()?.get('budget_period_uuid')).toBe(periods[0].uuid));
  });

  it('comes back from a tag namespace on its days', async () => {
    renderReport(`/reports/sankey/${rootUuid}?start_date=2026-02-01&end_date=2026-02-28`);
    await tableRows();
    await userEvent.click(screen.getByRole('combobox', { name: 'View' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Categories' }));
    await waitFor(() => expect(asked()?.get('start_date')).toBe('2026-02-01'));
    expect(asked()?.get('end_date')).toBe('2026-02-28');
  });

  it('counts a range of days, this month so far, in a ledger with no budget month', async () => {
    renderReport('/reports/sankey', { 'GET /budgets/periods': [] });
    await tableRows();
    expect([asked()?.get('start_date'), asked()?.get('end_date'), asked()?.get('budget_period_uuid')]).toEqual(['2026-03-01', '2026-03-14', null]);
    expect(screen.getByRole('combobox', { name: 'Window' })).toBeDisabled();
  });

  it('says how to start when the ledger has no categories', async () => {
    renderReport('/reports/sankey', { 'GET /categories': [] });
    expect(await screen.findByText('No categories yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings → Categories' })).toHaveAttribute('href', '/settings/categories');
    expect(screen.getByRole('link', { name: 'category rules' })).toHaveAttribute('href', '/settings/category-rules');
  });

  it('says so when the report does not load', async () => {
    renderReport('/reports/sankey', { 'GET /reports/money-flow': { status: 500, body: { error: 'Internal server error', code: 'INTERNAL_ERROR', requestId: 'req-500' } } });
    expect(await screen.findByText("The report didn't load")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('colours each top-level category from the theme, and everything under it the same, on both sides', () => {
    const palette = { series: ['s1', 's2', 's3'], accent: 'accent', axis: 'axis', textStrong: 'ink', positive: 'green', warning: 'amber' };
    const colors = categoryFlowColors(moneyFlow as Parameters<typeof categoryFlowColors>[0], palette);
    expect(Object.fromEntries(colors)).toEqual({
      root: 'ink',
      [`in:${cat(1)}`]: 's1',
      [`in:${cat(2)}`]: 's1',
      [`out:${cat(4)}`]: 's2',
      [`out:${cat(5)}`]: 's2',
      [`out:${cat(6)}`]: 's3',
      'out:uncategorized': 'axis',
      saved: 'green',
    });
    // A category on both sides keeps its one colour; From savings is amber.
    const both = {
      nodes: [
        ...moneyFlow.nodes.filter((node) => node.id !== 'saved'),
        { id: `in:${cat(4)}`, label: 'Home', level: 1, color: '', side: 'in' as const, kind: 'category' as const, tag_uuid: cat(4), value: 10 },
        { id: 'from_savings', label: 'From savings', level: 1, color: '', side: 'in' as const, kind: 'balance' as const, tag_uuid: null, value: 5 },
      ],
      links: [...moneyFlow.links, { source: `in:${cat(4)}`, target: 'root', value: 10 }, { source: 'from_savings', target: 'root', value: 5 }],
    };
    const again = categoryFlowColors(both as Parameters<typeof categoryFlowColors>[0], palette);
    expect(again.get(`in:${cat(4)}`)).toBe('s2');
    expect(again.get('from_savings')).toBe('amber');
  });
});
