import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useEffect } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import type { BillForecastMonth, BillMonthView } from '@nuggets/shared';
import { renderWithProviders } from '../../test/renderWithProviders';
import BillsPage from '../BillsPage';

Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const api = vi.hoisted(() => ({
  month: vi.fn(),
  forecast: vi.fn(),
  resolve: vi.fn(),
  candidates: vi.fn(),
  link: vi.fn(),
  dueDates: vi.fn(),
  place: vi.fn(),
  periods: vi.fn(),
}));
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    getBillMonth: (month?: string) => api.month(month),
    getBillForecast: (months: number) => api.forecast(months),
    resolveBillOccurrence: (uuid: string, body: unknown) => api.resolve(uuid, body),
    getBillPaymentCandidates: (uuid: string, query?: string) => api.candidates(uuid, query),
    linkBillPayment: (uuid: string, transactionUuid: string) => api.link(uuid, transactionUuid),
    getBillDueDates: (billUuid: string) => api.dueDates(billUuid),
    placeBillPayment: (billUuid: string, transactionUuid: string, dueDate: string) => api.place(billUuid, transactionUuid, dueDate),
    getBudgetPeriods: () => api.periods(),
    getGeneralSettings: () => Promise.resolve([]),
  };
});
vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

/** The ledger's budget periods: October to December 2026, which the header's stepper steps through. */
const periods = [10, 11, 12].map((month) => ({
  id: month,
  uuid: `period-2026-${month}`,
  name: `2026-${month}`,
  month: ['October', 'November', 'December'][month - 10],
  year: 2026,
  month_number: month,
  start_date: `2026-${month}-01`,
  end_date: `2026-${month}-28`,
  status: month === 11 ? 'active' : 'closed',
}));

const internet = { uuid: 'bill-internet', name: 'Internet', varies: false, loan: null };
const electric = { uuid: 'bill-electric', name: 'Electric', varies: true, loan: null };

const november: BillMonthView = {
  month: '2026-11',
  today: '2026-11-15',
  totals: { expected: 190, paid: 92.5, remaining: 90 },
  occurrences: [
    {
      uuid: 'occ-internet', bill: internet, due_date: '2026-11-05', expected: 100, paid: 92.5, status: 'paid',
      paid_date: '2026-11-03', resolution: null, note: null,
      payments: [{ transaction_uuid: 'tx-1', date: '2026-11-03', amount: 92.5, description: 'EXAMPLE CABLE', account: 'Checking', matched_by: 'auto' }],
    },
    {
      uuid: 'occ-electric', bill: electric, due_date: '2026-11-25', expected: 90, paid: 0, status: 'upcoming',
      paid_date: null, resolution: null, note: null, payments: [],
    },
  ],
  unplaced: [{ transaction_uuid: 'tx-early', date: '2026-11-10', amount: 600, description: 'ACME INSURANCE', account: 'Card', bill: { uuid: 'bill-car', name: 'Car insurance', varies: false, loan: null } }],
};

const forecast: BillForecastMonth[] = [
  { month: '2026-11', total: 182.5, items: [] },
  { month: '2026-12', total: 790, items: [{ bill: internet, due_date: '2026-12-05', amount: 100, basis: 'expected' }] },
];

let search = '';
const LocationProbe = () => {
  const location = useLocation();
  useEffect(() => {
    search = location.search;
  }, [location.search]);
  return null;
};

const renderPage = (route = '/bills') =>
  renderWithProviders(
    <Theme>
      <BillsPage />
      <LocationProbe />
    </Theme>,
    { route },
  );

/** A Stat's figure and note: the cell its label is in. */
const stat = (label: string) => within(screen.getByRole('group', { name: /^Bills in / })).getByText(label).parentElement as HTMLElement;

describe('BillsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    search = '';
    api.month.mockResolvedValue(november);
    api.forecast.mockResolvedValue(forecast);
    api.periods.mockResolvedValue(periods);
  });

  it('links a loan’s bill to its loan, and lists a payment on top of the month’s as extra principal', async () => {
    const mortgage = { uuid: 'bill-mortgage', name: 'Cabin payment', varies: false, loan: { uuid: 'loan-1', name: 'Cabin mortgage' } };
    api.month.mockResolvedValue({
      ...november,
      occurrences: [{ ...november.occurrences[1]!, bill: mortgage, status: 'paid' }],
      unplaced: [...november.unplaced, { ...november.unplaced[0]!, transaction_uuid: 'tx-extra', bill: mortgage }],
    });
    renderPage('/bills?month=2026-11');
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('link', { name: 'Cabin mortgage' })).toHaveAttribute('href', '/loans/loan-1');
    expect(screen.getByText('Extra principal')).toBeInTheDocument();
    expect(screen.getByText('Payments without a due date')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Assign the Nov 10 Cabin payment payment' })).toBeInTheDocument();
  });

  it('doesn’t call a loan’s payment extra while its month’s isn’t made', async () => {
    const mortgage = { uuid: 'bill-mortgage', name: 'Cabin payment', varies: false, loan: { uuid: 'loan-1', name: 'Cabin mortgage' } };
    api.month.mockResolvedValue({ ...november, occurrences: [{ ...november.occurrences[1]!, bill: mortgage }], unplaced: [{ ...november.unplaced[0]!, bill: mortgage }] });
    renderPage('/bills?month=2026-11');
    expect(await screen.findByText('Payments without a due date')).toBeInTheDocument();
    expect(screen.queryByText('Extra principal')).not.toBeInTheDocument();
  });

  it("shows the month's bills, their status and what paid them, with the month's totals", async () => {
    renderPage('/bills?month=2026-11');
    const table = await screen.findByRole('table');
    expect(api.month).toHaveBeenCalledWith('2026-11');
    expect(screen.getByText('Planning · November 2026')).toBeInTheDocument();

    const internetRow = within(table).getByRole('row', { name: /Internet/ });
    expect(within(internetRow).getByText('Paid')).toBeInTheDocument();
    expect(internetRow).toHaveTextContent('$92.50 on Nov 3 · Checking');
    expect(within(internetRow).getByRole('link', { name: 'EXAMPLE CABLE' })).toHaveAttribute('href', '/transactions/tx-1');
    expect(within(internetRow).getByRole('link', { name: 'Internet' })).toHaveAttribute('href', '/budget-items/bill-internet/view');
    expect(within(within(table).getByRole('row', { name: /Electric/ })).getByText('Upcoming')).toBeInTheDocument();

    expect(stat('Expected')).toHaveTextContent('$190.00');
    expect(stat('Expected')).toHaveTextContent('2 bills');
    expect(stat('Paid')).toHaveTextContent('$92.50');
    expect(stat('Paid')).toHaveTextContent('1 bill');
    expect(stat('Still to pay')).toHaveTextContent('$90.00');
    expect(screen.getByText('Payments without a due date')).toBeInTheDocument();
    expect(screen.getByText('Car insurance')).toBeInTheDocument();
  });

  it('says how far a payment was from what was expected', async () => {
    renderPage('/bills?month=2026-11');
    const internetRow = within(await screen.findByRole('table')).getByRole('row', { name: /Internet/ });
    expect(within(internetRow).getByText('$7.50 less than expected')).toBeInTheDocument();
  });

  it('counts the overdue bills under what is still to pay', async () => {
    api.month.mockResolvedValue({
      ...november,
      occurrences: [november.occurrences[0], { ...november.occurrences[1], due_date: '2026-11-12', status: 'overdue' }],
    });
    renderPage('/bills?month=2026-11');
    await screen.findByRole('table');
    expect(stat('Still to pay')).toHaveTextContent('1 overdue');
  });

  it("shows the selected budget period's month, which the header's stepper steps", async () => {
    renderPage('/bills?period=2026-12');
    await waitFor(() => expect(api.month).toHaveBeenCalledWith('2026-12'));
    expect(api.month).not.toHaveBeenCalledWith('2026-11');
    expect(screen.getByText('Planning · December 2026')).toBeInTheDocument();
  });

  it('turns a month that has a budget period into that period in the URL', async () => {
    renderPage('/bills?month=2026-10');
    await waitFor(() => expect(search).toBe('?period=2026-10'));
    expect(api.month).toHaveBeenCalledWith('2026-10');
    expect(api.month).toHaveBeenCalledTimes(1);
    await screen.findByRole('table');
    expect(screen.queryByText(/has no budget period/)).not.toBeInTheDocument();
  });

  it('shows a month no budget period covers, and walks on from it month by month', async () => {
    // "Back to" names the period of the household's today: pinned to the fixtures' November, so
    // the test doesn't depend on the day it runs (on 1 December it went back to December).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-15T12:00:00Z'));
    try {
      renderPage('/bills?month=2027-03');
      await waitFor(() => expect(api.month).toHaveBeenCalledWith('2027-03'));
      expect(await screen.findByText('March 2027 has no budget period')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Back to November 2026' })).toBeInTheDocument();

      await userEvent.click(screen.getByRole('link', { name: 'Bills in April 2027' }));
      await waitFor(() => expect(api.month).toHaveBeenLastCalledWith('2027-04'));
      await userEvent.click(await screen.findByRole('link', { name: 'Bills in March 2027' }));
      await waitFor(() => expect(api.month).toHaveBeenLastCalledWith('2027-03'));

      await userEvent.click(screen.getByRole('link', { name: 'Back to November 2026' }));
      await waitFor(() => expect(api.month).toHaveBeenLastCalledWith('2026-11'));
      expect(search).toBe('?period=2026-11');
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers the month after the last budget period, which the stepper cannot reach', async () => {
    renderPage('/bills?period=2026-12');
    await screen.findByRole('table');
    expect(screen.getByRole('link', { name: 'Bills in January 2027' })).toHaveAttribute('href', '/bills?period=2026-12&month=2027-01');
    // November has a period: the stepper leads there, so the page offers no link of its own.
    expect(screen.queryByRole('link', { name: 'Bills in November 2026' })).not.toBeInTheDocument();
  });

  it('skips a due date with a note', async () => {
    api.resolve.mockResolvedValue({ ...november.occurrences[1], status: 'skipped', resolution: 'skipped' });
    renderPage('/bills?month=2026-11');
    const table = await screen.findByRole('table');
    await userEvent.click(within(table).getByRole('button', { name: /Actions for Electric/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Skip this time…' }));
    await userEvent.type(await screen.findByLabelText('Why'), 'Credit applied');
    await userEvent.click(screen.getByRole('button', { name: 'Skip' }));

    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith('occ-electric', { resolution: 'skipped', note: 'Credit applied' }));
  });

  it("links a payment from the bill's recent transactions", async () => {
    api.candidates.mockResolvedValue([
      { transaction_uuid: 'tx-elec', date: '2026-11-20', amount: 88, description: 'CITY POWER', account: 'Checking', budget_item: 'Electric', linked_due_date: null },
    ]);
    api.link.mockResolvedValue(november.occurrences[1]);
    renderPage('/bills?month=2026-11');
    await userEvent.click(within(await screen.findByRole('table')).getByRole('button', { name: /Actions for Electric/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Link a payment…' }));
    // The dialog lists its transactions as a table, and as rows for a phone: the table's button.
    const dialog = await screen.findByRole('dialog', { name: 'Link a payment' });
    await userEvent.click(within(await within(dialog).findByRole('table')).getByRole('button', { name: 'Link' }));

    await waitFor(() => expect(api.link).toHaveBeenCalledWith('occ-electric', 'tx-elec'));
  });

  it('records a payment from the row of a bill that is not paid yet', async () => {
    api.resolve.mockResolvedValue({ ...november.occurrences[1], status: 'paid', resolution: 'paid_manually' });
    renderPage('/bills?month=2026-11');
    const table = await screen.findByRole('table');
    // A paid bill has nothing to record.
    expect(within(table).queryByRole('button', { name: /Record payment for Internet/ })).not.toBeInTheDocument();
    await userEvent.click(within(table).getByRole('button', { name: /Record payment for Electric/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Mark paid by hand…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Mark paid' }));

    await waitFor(() =>
      expect(api.resolve).toHaveBeenCalledWith('occ-electric', { resolution: 'paid_manually', paid_date: '2026-11-15', paid_amount: 90, note: null }),
    );
  });

  it('assigns a payment no due date took to one of its bill’s due dates', async () => {
    api.dueDates.mockResolvedValue([{ due_date: '2026-12-01', status: 'upcoming', expected: 600 }]);
    api.place.mockResolvedValue(november.occurrences[1]);
    renderPage('/bills?month=2026-11');
    await userEvent.click(await screen.findByRole('button', { name: /Assign the Nov 10 Car insurance payment/ }));
    await userEvent.click(await screen.findByRole('combobox', { name: 'Due date' }));
    await userEvent.click(await screen.findByRole('option', { name: /Dec 1, 2026/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Assign' }));

    await waitFor(() => expect(api.place).toHaveBeenCalledWith('bill-car', 'tx-early', '2026-12-01'));
  });

  it('keeps the forecast behind "Next 12 months", and shows it by month', async () => {
    renderPage('/bills?month=2026-11');
    await screen.findByRole('table');
    expect(api.forecast).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Next 12 months' }));
    expect(await screen.findByRole('button', { name: 'December 2026: $790.00 in 1 bill' })).toBeInTheDocument();
    expect(api.forecast).toHaveBeenCalledWith(12);
  });

  it("opens a forecast month's bills, with a link to that month's page", async () => {
    renderPage('/bills?period=2026-11&forecast=1');
    await userEvent.click(await screen.findByRole('button', { name: 'December 2026: $790.00 in 1 bill' }));
    expect(screen.getByText('December 2026: $790.00')).toBeInTheDocument();

    // The month's own table is first; the opened forecast month's comes after it.
    const tables = screen.getAllByRole('table');
    const billsOfMonth = tables[tables.length - 1];
    const row = within(billsOfMonth).getByRole('row', { name: /Internet/ });
    expect(row).toHaveTextContent('Dec 5');
    expect(row).toHaveTextContent('$100.00');
    expect(within(row).getByText('Expected')).toBeInTheDocument();
    // December has a budget period in this ledger, but the link names the month: the page turns it into the period.
    expect(screen.getByRole('link', { name: 'Open December 2026' })).toHaveAttribute('href', '/bills?period=2026-11&month=2026-12');

    // The month the page already shows offers no link to itself.
    await userEvent.click(screen.getByRole('button', { name: 'November 2026: $182.50 in 0 bills' }));
    expect(screen.getByText('No bills are due this month.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Open / })).not.toBeInTheDocument();
  });

  it('says so when the bills do not load, and tries again', async () => {
    api.month.mockRejectedValueOnce(new Error('offline'));
    renderPage('/bills?month=2026-11');
    expect(await screen.findByText('Couldn’t load the bills. Try again in a moment.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Bills' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  // The page took the browser's day: a member in Los Angeles on the evening of Nov 30 was
  // shown November, when the household (in UTC here, as the server's app_today()) is in December.
  it("opens a ledger without budget periods on the household's month, not the browser's", async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T03:00:00Z'));
    try {
      api.periods.mockResolvedValue([]);
      renderPage();
      await waitFor(() => expect(api.month).toHaveBeenLastCalledWith('2026-12'));
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('says a month has no bills, without figures', async () => {
    api.month.mockResolvedValue({ ...november, totals: { expected: 0, paid: 0, remaining: 0 }, occurrences: [], unplaced: [] });
    renderPage('/bills?month=2026-11');
    expect(await screen.findByText('No bills due in November 2026')).toBeInTheDocument();
    expect(screen.queryByText('Still to pay')).not.toBeInTheDocument();
  });
});
