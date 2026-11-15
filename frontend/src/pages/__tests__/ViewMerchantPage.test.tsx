import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { pinTimeZone } from '../../test/timeZone';
import ViewMerchantPage from '../ViewMerchantPage';

// The charts need a laid-out DOM; render the bars they are given instead.
vi.mock('@nivo/bar', () => ({
  ResponsiveBar: ({ data }: { data: { month: string; total: number }[] }) => (
    <ol aria-label="monthly spending">{data.map((d) => <li key={d.month}>{`${d.month}: ${d.total}`}</li>)}</ol>
  ),
}));
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useParams: () => ({ merchantUuid: 'm1' }) };
});

// The server buckets the merchant's spending by its 'YYYY-MM' month; the
// page only labels each month. `since` is 24 months before the household's today. `net` is the
// plain sum of the pre-signed amounts (spending below zero), `total` the sum of their sizes: in
// July a 1.00 refund against 8.00 spent is 9.00 of sizes and 7.00 spent.
type Summary = {
  merchant_uuid: string;
  since: string;
  transaction_count: number;
  rule_count: number;
  monthly: { month: string; total: string; net: string }[];
  by_budget_item: { budget_item_uuid: string | null; budget_item_name: string | null; total: string; net: string }[];
};
const cafe: Summary = {
  merchant_uuid: 'm1',
  since: '2024-07-27',
  transaction_count: 3,
  rule_count: 2,
  monthly: [
    { month: '2026-06', total: '15.00', net: '-15.00' },
    { month: '2026-07', total: '9.00', net: '-7.00' },
  ],
  by_budget_item: [
    { budget_item_uuid: null, budget_item_name: null, total: '17.50', net: '-16.50' },
    { budget_item_uuid: 'b1', budget_item_name: 'Eating out', total: '5.50', net: '-5.50' },
  ],
};
// The summary the page is given; a test sets another with `withSummary`.
const shown = vi.hoisted(() => ({ spending: undefined as unknown }));
shown.spending = cafe;
const withSummary = async (summary: Summary, run: () => Promise<void>) => {
  shown.spending = summary;
  try {
    await run();
  } finally {
    shown.spending = cafe;
  }
};

// The merchant's transactions in all, as the server's pagination counts them, the ones
// the page shown holds, and the pages the table asked for: [page, limit].
const list = vi.hoisted(() => ({ total: 0, rows: [] as unknown[], monthTotal: 1, pagesAsked: [] as Array<[number, number]> }));

// Other merchants in the ledger, as GET /merchants answers them: with each one's counts, or
// with ?fields=lite only the names. None by default.
const others = vi.hoisted(() => ({
  merchants: [] as { id: number; uuid: string; name: string; transaction_count: number; rule_count: number }[],
}));

vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/queries')>()),
  useMerchantQuery: () => ({
    data: { id: 1, uuid: 'm1', name: 'Corner Cafe', merchant_website: 'https://www.cornercafe.example/', created_at: '2026-01-05T12:00:00.000Z' },
    isLoading: false,
    isError: false,
  }),
  useMerchantsQuery: (opts?: { lite?: boolean }, options?: { enabled?: boolean }) => {
    if (options?.enabled === false) return { data: undefined, isLoading: false };
    const all = [{ id: 1, uuid: 'm1', name: 'Corner Cafe', transaction_count: 3, rule_count: 0 }, ...others.merchants];
    return { data: opts?.lite ? all.map(({ id, uuid, name }) => ({ id, uuid, name })) : all, isLoading: false };
  },
  useMerchantSpendingQuery: () => ({ data: shown.spending, isLoading: false, isError: false }),
  usePaginatedTransactionsQuery: (page: number, limit: number, filters?: Record<string, string>) => {
    // The page's count of this month's transactions asks for one row from the month's first day.
    const total = filters?.date_from ? list.monthTotal : list.total;
    if (!filters?.date_from) list.pagesAsked.push([page, limit]);
    return {
      data: { transactions: filters?.date_from ? [] : list.rows, pagination: { total, totalPages: Math.ceil(total / limit), page, limit } },
      isLoading: false,
      isError: false,
    };
  },
  useBudgetItemsQuery: () => ({ data: [], isLoading: false }),
  useBudgetPeriodsQuery: () => ({ data: [], isLoading: false }),
  useUsersQuery: () => ({ data: [], isLoading: false }),
  useTagsQuery: () => ({ data: [], isLoading: false }),
  useBulkUpdateTransactionsMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const renderPage = () => renderWithProviders(<Theme><ViewMerchantPage /></Theme>);

// On the merchant page every monthly bar was labelled with the month
// before, and a transaction on the 1st was counted in the month before.
describe('ViewMerchantPage monthly chart in Los Angeles', () => {
  pinTimeZone('America/Los_Angeles', '2026-07-27T12:00:00-07:00');

  it('labels each month the server bucketed as that month', async () => {
    renderPage();
    const bars = await screen.findByRole('list', { name: 'monthly spending' });
    expect(Array.from(bars.children).map((li) => li.textContent)).toEqual(['Jun 2026: 15', 'Jul 2026: 7']);
  });
});

describe('ViewMerchantPage header and band', () => {
  it('names the merchant, and leads to its rules and its editor', async () => {
    list.total = 3;
    try {
      renderPage();
      expect(await screen.findByRole('heading', { level: 1, name: 'Corner Cafe' })).toBeInTheDocument();
      expect(screen.getByText('cornercafe.example · 3 transactions · 2 matching rules')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Rules' })).toHaveAttribute('href', '/settings/merchants/m1/rules');
      expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/settings/merchants/m1/edit');
      expect(screen.getByRole('link', { name: '2 matching rules' })).toHaveAttribute('href', '/settings/merchants/m1/rules');
    } finally {
      list.total = 0;
    }
  });

  it('sums the past 24 months, picks out the household’s month, and names the largest budget item', async () => {
    list.total = 3;
    try {
      renderPage();
      const band = await screen.findByRole('group', { name: 'Spending at this merchant' });
      expect(within(band).getByText('Past 24 months').parentElement).toHaveTextContent('Past 24 months$22.003 transactions in all');
      // `since` is 2024-07-27, so the household's month is July 2026.
      expect(within(band).getByText('This month').parentElement).toHaveTextContent('This month$7.001 transaction');
      expect(within(band).getByText('Mostly').parentElement).toHaveTextContent('MostlyNo budget item75.0% of spending');
    } finally {
      list.total = 0;
    }
  });

  // A refund takes from what was spent; the sum of the sizes added it on (16.00 for 8.00 spent and 8.00 back).
  it('counts a refund against the spending, never as more of it', async () => {
    await withSummary(
      {
        ...cafe,
        monthly: [{ month: '2026-07', total: '48.00', net: '-32.00' }],
        by_budget_item: [
          { budget_item_uuid: 'b1', budget_item_name: 'Eating out', total: '40.00', net: '-24.00' },
          { budget_item_uuid: null, budget_item_name: null, total: '8.00', net: '-8.00' },
        ],
      },
      async () => {
        renderPage();
        const band = await screen.findByRole('group', { name: 'Spending at this merchant' });
        expect(within(band).getByText('Past 24 months').parentElement).toHaveTextContent('$32.00');
        expect(within(band).getByText('Mostly').parentElement).toHaveTextContent('MostlyEating out75.0% of spending');
        expect(Array.from((await screen.findByRole('list', { name: 'monthly spending' })).children).map((li) => li.textContent)).toEqual(['Jul 2026: 32']);
      },
    );
  });

  // Both sides of a transfer carry the merchant: nothing was spent, though twice the amount moved.
  it('shows a transfer’s two sides as nothing spent', async () => {
    await withSummary(
      {
        ...cafe,
        monthly: [
          { month: '2026-06', total: '5400.00', net: '0.00' },
          { month: '2026-07', total: '5400.00', net: '0.00' },
        ],
        by_budget_item: [{ budget_item_uuid: null, budget_item_name: null, total: '10800.00', net: '0.00' }],
      },
      async () => {
        renderPage();
        const band = await screen.findByRole('group', { name: 'Spending at this merchant' });
        expect(within(band).getByText('Past 24 months').parentElement).toHaveTextContent('$0.00');
        expect(within(band).getByText('This month').parentElement).toHaveTextContent('$0.00');
        expect(within(band).getByText('Mostly').parentElement).toHaveTextContent('Mostly—');
        expect(band).not.toHaveTextContent('of spending');
        expect(screen.getByText('Money in and out cancel in the past 24 months')).toBeInTheDocument();
        expect(screen.queryByRole('list', { name: 'monthly spending' })).not.toBeInTheDocument();
        expect(screen.getByText('No spending by budget item')).toBeInTheDocument();
      },
    );
  });

  // A merchant that pays the household (an employer) isn't somewhere it spends.
  it('calls money that came in income, not spending', async () => {
    await withSummary(
      {
        ...cafe,
        monthly: [{ month: '2026-07', total: '2600.00', net: '2600.00' }],
        by_budget_item: [{ budget_item_uuid: 'b2', budget_item_name: 'Pay', total: '2600.00', net: '2600.00' }],
      },
      async () => {
        renderPage();
        const band = await screen.findByRole('group', { name: 'Income from this merchant' });
        expect(within(band).getByText('Received, past 24 months').parentElement).toHaveTextContent('$2,600.00');
        expect(within(band).getByText('Received this month').parentElement).toHaveTextContent('$2,600.00');
        expect(within(band).getByText('Mostly').parentElement).toHaveTextContent('MostlyPay100.0% of income');
        expect(screen.getByRole('region', { name: 'Income by budget item' })).toBeInTheDocument();
      },
    );
  });

  it('shares the spending out by budget item', async () => {
    renderPage();
    const card = await screen.findByRole('region', { name: 'Spending by budget item' });
    expect(within(within(card).getByRole('list')).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'No budget item$16.50 · 75.0%',
      'Eating out$5.50 · 25.0%',
    ]);
  });
});

describe('ViewMerchantPage transactions', () => {
  const row = (n: number, extra: Record<string, unknown> = {}) => ({
    id: n,
    uuid: `tx-${n}`,
    description: `card payment ${n}`,
    merchant_name: 'Corner Cafe',
    amount: -4.5 * n,
    transaction_date: `2026-07-0${n}`,
    type: 'expense',
    status: 'cleared',
    review_status: 'reviewed',
    is_split_parent: false,
    account_name: 'Daily card',
    budget_item_uuid: 'b1',
    budget_item_name: 'Eating out',
    ...extra,
  });

  it('lists each one by its date, account, budget item and amount, and says which need a review', async () => {
    list.total = 2;
    list.rows = [row(2, { review_status: 'unreviewed', budget_item_uuid: null, budget_item_name: null }), row(1)];
    try {
      renderPage();
      const table = within(await screen.findByRole('region', { name: 'Transactions' })).getByRole('table');
      const [, first, second] = within(table).getAllByRole('row');
      expect(first).toHaveTextContent('Daily card');
      expect(first).toHaveTextContent('No budget item');
      expect(first).toHaveTextContent('Needs review');
      expect(first).toHaveTextContent('($9.00)');
      expect(within(first as HTMLElement).getAllByRole('link')[0]).toHaveAttribute('href', expect.stringMatching(/^\/transactions\/tx-2\?returnTo=/));
      // The Budget item column's link, and the one a phone shows under the account in its place (no stylesheet here hides either).
      const itemLinks = within(second as HTMLElement).getAllByRole('link', { name: 'Eating out' });
      expect(itemLinks).toHaveLength(2);
      itemLinks.forEach((link) => expect(link).toHaveAttribute('href', '/budget-items/b1/view'));
      expect(itemLinks.map((link) => Boolean(link.closest('.sm\\:hidden'))).sort()).toEqual([false, true]);
      expect(itemLinks.map((link) => Boolean(link.closest('td.max-sm\\:hidden'))).sort()).toEqual([false, true]);
      expect(second).not.toHaveTextContent('Needs review');
    } finally {
      list.total = 0;
      list.rows = [];
    }
  });

  // After the merchant's transactions were reassigned or deleted while a later
  // page was open, the table said "Page 3 of 2" with nothing in it, and stayed so.
  it('goes back to the last page when the list shrinks under the page shown', async () => {
    list.total = 120; // three pages of 50, the default size
    try {
      const { rerender } = renderPage();
      await userEvent.click(await screen.findByRole('button', { name: 'Page 3' }));
      expect(screen.getByRole('button', { name: 'Page 3' })).toHaveAttribute('aria-current', 'page');

      list.total = 80; // two pages now
      rerender(<Theme><ViewMerchantPage /></Theme>);
      expect(await screen.findByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-current', 'page');
      expect(screen.queryByRole('button', { name: 'Page 3' })).not.toBeInTheDocument();
    } finally {
      list.total = 0;
    }
  });

  // The footer holds the rows-per-page picker: shown while a size could change what shows,
  // so someone who chose 200 can choose again, even with every row on one page.
  it('shows the footer and its rows-per-page picker for more rows than the smallest size, on one page too', async () => {
    list.total = 40; // one page of 50
    try {
      const { rerender } = renderPage();
      expect(await screen.findByRole('combobox', { name: 'Rows per page' })).toHaveTextContent('50');
      expect(screen.getByText('Showing 1 to 40 of 40 transactions')).toBeInTheDocument();

      list.total = 25; // fits one page at every size
      rerender(<Theme><ViewMerchantPage /></Theme>);
      expect(screen.queryByRole('combobox', { name: 'Rows per page' })).not.toBeInTheDocument();
    } finally {
      list.total = 0;
    }
  });

  it('asks for the size chosen in its footer, from the page holding the first row shown', async () => {
    // jsdom lacks the pointer-capture APIs Radix Select calls.
    Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });
    list.total = 300;
    list.pagesAsked.length = 0;
    try {
      renderPage();
      await userEvent.click(await screen.findByRole('button', { name: 'Page 3' }));
      expect(list.pagesAsked[list.pagesAsked.length - 1]).toEqual([3, 50]);

      // Page 3 of 50 starts at row 101, which is on page 2 of 100.
      await userEvent.click(screen.getByRole('combobox', { name: 'Rows per page' }));
      await userEvent.click(await screen.findByRole('option', { name: '100' }));
      expect(list.pagesAsked[list.pagesAsked.length - 1]).toEqual([2, 100]);
      expect(localStorage.getItem('transaction-page-size')).toBe('100');
    } finally {
      list.total = 0;
      localStorage.removeItem('transaction-page-size');
    }
  });
});

// The duplicates card reads the lite list, which has no counts, so it names each candidate
// and leaves the counts to the merge dialog, which reads the full list once it opens.
describe('ViewMerchantPage merchant duplicates', () => {
  it('names each similar merchant, and the merge dialog says how many transactions each carries, before and after', async () => {
    others.merchants = [
      { id: 2, uuid: 'm2', name: 'Corner Cafe Downtown', transaction_count: 5, rule_count: 1 },
      { id: 3, uuid: 'm3', name: 'Hardware Barn', transaction_count: 9, rule_count: 0 },
    ];
    try {
      renderPage();
      expect(await screen.findByText('“Corner Cafe Downtown” looks like this merchant.')).toBeInTheDocument();
      expect(screen.queryByText(/Hardware Barn/)).not.toBeInTheDocument();
      // No count is shown, or asked for, until the dialog opens.
      expect(screen.queryByText(/5 transactions/)).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Review merge' }));
      const dialog = await screen.findByRole('dialog', { name: 'Merge duplicates into Corner Cafe' });
      const candidate = within(dialog).getByRole('checkbox', { name: 'Corner Cafe Downtown' });
      expect(candidate).toHaveAccessibleDescription('5 transactions · 1 rule');
      expect(within(dialog).queryByRole('checkbox', { name: 'Hardware Barn' })).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Merge merchant' })).toBeDisabled();
      expect(within(dialog).getByText('After the merge').closest('.kv-row')).toHaveTextContent(/^After the merge3 transactions$/);

      await userEvent.click(candidate);
      expect(within(dialog).getByText('Corner Cafe now').closest('.kv-row')).toHaveTextContent(/^Corner Cafe now3 transactions$/);
      expect(within(dialog).getByText('After the merge').closest('.kv-row')).toHaveTextContent(/^After the merge8 transactions$/);
      expect(within(dialog).getByRole('note')).toHaveTextContent('Corner Cafe Downtown will be deleted');
      expect(within(dialog).getByRole('button', { name: 'Merge merchant' })).toBeEnabled();
    } finally {
      others.merchants = [];
    }
  });
});

// The administrative actions are behind the header's menu, each with its confirmation.
describe('ViewMerchantPage more actions', () => {
  const openMenu = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    return screen.findByRole('menu');
  };

  it('asks before assigning a budget item to every transaction, with the count', async () => {
    list.total = 60;
    try {
      renderPage();
      await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: 'Assign a budget item to all…' }));
      const dialog = await screen.findByRole('dialog', { name: 'Assign a budget item to all transactions' });
      expect(dialog).toHaveTextContent('File all 60 transactions for Corner Cafe under one budget item.');
      expect(within(dialog).getByRole('note')).toHaveTextContent('This updates 60 transactions');
      // Nothing is assigned until a budget item is chosen.
      expect(within(dialog).getByRole('button', { name: 'Assign to all' })).toBeDisabled();
    } finally {
      list.total = 0;
    }
  });

  it('offers to merge it into another merchant, and to delete it', async () => {
    renderPage();
    const menu = await openMenu();
    expect(within(menu).getByRole('menuitem', { name: 'Merge into another merchant…' })).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Delete merchant…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete merchant' });
    expect(dialog).toHaveTextContent('Corner Cafe');
    expect(within(dialog).getByRole('button', { name: 'Delete merchant' })).toBeInTheDocument();
  });
});
