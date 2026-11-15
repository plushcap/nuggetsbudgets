import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useEffect } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import { QueryClientProvider } from '@tanstack/react-query';
import { makeTestQueryClient } from '../../test/renderWithProviders';
import { apiErrorFrom } from '../../services/api/base';
import PeriodStepper from '../../components/shell/PeriodStepper';
import BudgetPage from '../BudgetPage';

/**
 * Which period the Budget page shows. The URL's `period` names it (a uuid or
 * YYYY-MM), else this session's saved choice, else today's month; the page writes
 * the shown period's YYYY-MM back into the URL, and a choice goes into both.
 *
 * The page has no period control of its own: the header's stepper changes the one selected
 * period, so it is rendered beside the page here, as the shell does.
 */

// jsdom lacks the pointer-capture and scroll APIs Radix Select and DropdownMenu call.
Object.assign(window.HTMLElement.prototype, {
  hasPointerCapture: () => false,
  releasePointerCapture: () => {},
  scrollIntoView: () => {},
});

const periods = vi.hoisted(() =>
  [1, 2, 3].map((month) => ({
    id: month,
    uuid: `uuid-2026-${month}`,
    name: `2026-${month}`,
    month: ['January', 'February', 'March'][month - 1],
    year: 2026,
    month_number: month,
    start_date: `2026-0${month}-01`,
    end_date: `2026-0${month}-28`,
    status: month === 2 ? 'active' : 'closed',
  })),
);
const empty = vi.hoisted(() => [] as never[]);
// The periods query's data, which a refetch after creating a period replaces.
const query = vi.hoisted(() => ({ periods: [] as unknown[], created: null as unknown }));
const createPeriod = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: toast, toast }));

/** What the API helpers reject with for a 409 answer of `body`. */
const conflict = (body: Record<string, unknown>) =>
  apiErrorFrom(new Response(null, { status: 409, statusText: 'Conflict' }), body);

vi.mock('../../hooks/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/queries')>();
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    ...actual,
    useBudgetPeriodsQuery: () => ({
      data: query.periods,
      isLoading: false,
      refetch: async () => {
        if (query.created) query.periods = [...query.periods, query.created];
        return { data: query.periods };
      },
    }),
    useBudgetPeriodItemsQuery: () => ({ data: { success: true, data: empty }, isLoading: false, isError: false }),
    useAccountsQuery: () => ({ data: empty }),
    useBudgetItemsQuery: () => ({ data: empty }),
    useCreateBudgetPeriodMutation: () => ({ mutateAsync: createPeriod, isPending: false }),
    useUpdateBudgetAmountMutation: mutation,
  };
});

// The URL as the page last set it. It's copied in an effect, which runs after the render that
// shows the period, so a test reads it in waitFor rather than right after the period shows.
let location = '';
const LocationProbe = () => {
  const { search } = useLocation();
  useEffect(() => {
    location = search;
  }, [search]);
  return null;
};

const renderAt = (route: string) =>
  render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <Theme>
        <MemoryRouter initialEntries={[route]}>
          <PeriodStepper />
          <BudgetPage />
          <LocationProbe />
        </MemoryRouter>
      </Theme>
    </QueryClientProvider>,
  );

/** The period the page shows: its header's eyebrow names it ("Planning · March 2026"). */
const shownPeriod = () => screen.getByText(/^Planning · /);
/**
 * The header's button that opens the create dialog. It is there only on a period whose next
 * month has none, and names that month: the tests that create one start on March, the newest.
 */
const CREATE_PERIOD = /^Create \w+ period$/;
const NEWEST = '/budgets?period=2026-03';
const showsNewest = () => waitFor(() => expect(shownPeriod()).toHaveTextContent('March 2026'));
/** The header stepper's label, which opens the list of periods. */
const periodPicker = () => screen.getByRole('button', { name: /^Budget period: / });

beforeEach(() => {
  sessionStorage.clear();
  location = '';
  query.periods = periods;
  query.created = null;
  createPeriod.mockReset();
});

describe('BudgetPage period selection', () => {
  it("shows the URL's period by uuid and rewrites the URL to its YYYY-MM", async () => {
    renderAt('/budgets?period=uuid-2026-3');
    await waitFor(() => expect(shownPeriod()).toHaveTextContent('March 2026'));
    await waitFor(() => expect(location).toBe('?period=2026-03'));
  });

  it("shows this session's saved period when the URL names none, and puts it in the URL", async () => {
    sessionStorage.setItem('selected-budget-period', '2026-01');
    renderAt('/budgets');
    await waitFor(() => expect(shownPeriod()).toHaveTextContent('January 2026'));
    await waitFor(() => expect(location).toBe('?period=2026-01'));
  });

  it('shows the first period for a URL period that names none', async () => {
    renderAt('/budgets?period=2031-05');
    await waitFor(() => expect(shownPeriod()).toHaveTextContent('January 2026'));
    await waitFor(() => expect(location).toBe('?period=2026-01'));
  });

  // An archived period (Settings → Budget Periods) leaves the stepper's list, but a URL can
  // still name it, and the list then has it, as the period shown.
  it("leaves an archived period out of the stepper's list, unless it's the one shown", async () => {
    query.periods = periods.map((p) => (p.month_number === 2 ? { ...p, archived_at: '2026-11-01T12:00:00.000Z' } : p));
    const options = async () => {
      await userEvent.click(periodPicker());
      const names = (await screen.findAllByRole('menuitemradio')).map((option) => option.textContent);
      await userEvent.keyboard('{Escape}');
      return names;
    };

    const first = renderAt('/budgets?period=2026-01');
    await waitFor(() => expect(shownPeriod()).toHaveTextContent('January 2026'));
    expect(await options()).toEqual(['March 2026', 'January 2026']);
    first.unmount();

    renderAt('/budgets?period=2026-02');
    await waitFor(() => expect(shownPeriod()).toHaveTextContent('February 2026'));
    expect(await options()).toEqual(['March 2026', 'February 2026', 'January 2026']);
  });

  // An archived period still holds its month: creating the month shows it, and says where it is
  // restored, rather than refusing with nothing shown.
  it("shows a month's archived period rather than create it", async () => {
    query.periods = periods.map((p) => (p.month_number === 2 ? { ...p, archived_at: '2026-11-01T12:00:00.000Z' } : p));
    renderAt(NEWEST);
    await showsNewest();

    await userEvent.click(screen.getByRole('button', { name: CREATE_PERIOD }));
    const dialog = await screen.findByRole('dialog');
    const [monthPicker, yearPicker] = within(dialog).getAllByRole('combobox');
    await userEvent.click(monthPicker!);
    await userEvent.click(await screen.findByRole('option', { name: 'February' }));
    await userEvent.click(yearPicker!);
    await userEvent.click(await screen.findByRole('option', { name: '2026' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create period' }));

    await waitFor(() => expect(shownPeriod()).toHaveTextContent('February 2026'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(createPeriod).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(
      "February 2026 has an archived budget period, so it's shown. Restore it in Settings → Budget Periods to list it again",
    );
  });

  it("a period chosen in the header's stepper shows on the page, and goes into the URL and the session", async () => {
    renderAt('/budgets?period=2026-01');
    await waitFor(() => expect(shownPeriod()).toHaveTextContent('January 2026'));
    await userEvent.click(periodPicker());
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'February 2026' }));
    await waitFor(() => expect(shownPeriod()).toHaveTextContent('February 2026'));
    await waitFor(() => expect(location).toBe('?period=2026-02'));
    expect(sessionStorage.getItem('selected-budget-period')).toBe('2026-02');
  });

  // The header offers one month: the one after the period shown, where the stepper can't go.
  // The button names it and the dialog opens on it, so creating it is two clicks.
  it('offers the month after the period shown, and creates it as offered', async () => {
    createPeriod.mockResolvedValue({ id: 51, budgetItemsCreated: 0 });
    renderAt(NEWEST);
    await showsNewest();

    await userEvent.click(screen.getByRole('button', { name: 'Create April period' }));
    const dialog = await screen.findByRole('dialog');
    const [monthPicker, yearPicker] = within(dialog).getAllByRole('combobox');
    expect(monthPicker).toHaveTextContent('April');
    expect(yearPicker).toHaveTextContent('2026');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create period' }));
    expect(createPeriod).toHaveBeenCalledWith([2026, 4]);
  });

  it('offers no period to create while the month after the one shown has one', async () => {
    renderAt('/budgets?period=2026-01');
    await waitFor(() => expect(shownPeriod()).toHaveTextContent('January 2026'));
    expect(screen.queryByRole('button', { name: /^Create .*period$/ })).toBeNull();

    // Stepping to the newest period brings the offer, for the month after it.
    await userEvent.click(periodPicker());
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'March 2026' }));
    await showsNewest();
    expect(screen.getByRole('button', { name: 'Create April period' })).toBeInTheDocument();
  });

  // A gap is offered from the period before it, even though later periods exist.
  it('offers a missing month between two periods, from the one before it', async () => {
    query.periods = periods.filter((p) => p.month_number !== 2);
    renderAt('/budgets?period=2026-01');
    await waitFor(() => expect(shownPeriod()).toHaveTextContent('January 2026'));
    expect(screen.getByRole('button', { name: 'Create February period' })).toBeInTheDocument();
  });

  // An archived period still holds its month, so there is nothing to create after the one before it.
  it("offers no period to create while the next month's period is archived", async () => {
    query.periods = periods.map((p) => (p.month_number === 3 ? { ...p, archived_at: '2026-11-01T12:00:00.000Z' } : p));
    renderAt('/budgets?period=2026-02');
    await waitFor(() => expect(shownPeriod()).toHaveTextContent('February 2026'));
    expect(screen.queryByRole('button', { name: /^Create .*period$/ })).toBeNull();
  });

  it('offers January of the next year after a December, whichever year that is', async () => {
    query.periods = [{ ...periods[0], id: 60, uuid: 'uuid-2019-12', name: '2019-12', month: 'December', year: 2019, month_number: 12, start_date: '2019-12-01', end_date: '2019-12-31' }];
    createPeriod.mockResolvedValue({ id: 61, budgetItemsCreated: 0 });
    renderAt('/budgets?period=2019-12');
    await waitFor(() => expect(shownPeriod()).toHaveTextContent('December 2019'));

    await userEvent.click(screen.getByRole('button', { name: 'Create January period' }));
    const dialog = await screen.findByRole('dialog');
    const [monthPicker, yearPicker] = within(dialog).getAllByRole('combobox');
    expect(monthPicker).toHaveTextContent('January');
    expect(yearPicker).toHaveTextContent('2020');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create period' }));
    expect(createPeriod).toHaveBeenCalledWith([2020, 1]);
  });

  // POST /budgets/periods answers with the period row itself; the page looked for a
  // `data.periodId` it doesn't have, so the new period was never selected.
  it('shows a period it has just created', async () => {
    const year = 2026; // the dialog opens on the month after March 2026, and keeps its year
    query.created = {
      id: 99, uuid: 'uuid-new', name: `${year}-6`, month: 'June', year, month_number: 6,
      start_date: `${year}-06-01`, end_date: `${year}-06-30`, status: 'upcoming',
    };
    createPeriod.mockResolvedValue({ ...(query.created as object), budgetItemsCreated: 0 });
    renderAt(NEWEST);
    await showsNewest();

    await userEvent.click(screen.getByRole('button', { name: CREATE_PERIOD }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getAllByRole('combobox')[0]);
    await userEvent.click(await screen.findByRole('option', { name: 'June' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create period' }));

    expect(createPeriod).toHaveBeenCalledWith([year, 6]);
    await waitFor(() => expect(shownPeriod()).toHaveTextContent(`June ${year}`));
    await waitFor(() => expect(location).toBe(`?period=${year}-06`));
  });

  // Another member created the month after this page loaded its list: the POST answers 409,
  // and the page used to keep the dialog open with a generic error until it was reloaded.
  it('shows the existing period when someone else created the month first', async () => {
    const year = 2026; // the dialog opens on the month after March 2026, and keeps its year
    query.created = {
      id: 98, uuid: 'uuid-theirs', name: `${year}-7`, month: 'July', year, month_number: 7,
      start_date: `${year}-07-01`, end_date: `${year}-07-31`, status: 'upcoming',
    };
    createPeriod.mockRejectedValue(conflict({ error: 'Budget period for 7/2026 already exists', code: 'BUDGET_PERIOD_EXISTS' }));
    renderAt(NEWEST);
    await showsNewest();

    await userEvent.click(screen.getByRole('button', { name: CREATE_PERIOD }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getAllByRole('combobox')[0]);
    await userEvent.click(await screen.findByRole('option', { name: 'July' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create period' }));

    await waitFor(() => expect(shownPeriod()).toHaveTextContent(`July ${year}`));
    await waitFor(() => expect(location).toBe(`?period=${year}-07`));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  // Creating a period takes in the month's transactions; one another request holds makes it a
  // 409 that saved nothing. The dialog stays open with the server's reason, to try again.
  it("says why when the month's transactions are busy, and keeps the dialog open", async () => {
    const reason = 'A transaction is being changed by another request, so nothing was saved. Try again.';
    createPeriod.mockRejectedValue(conflict({ error: reason, code: 'TRANSACTION_BUSY' }));
    renderAt(NEWEST);
    await showsNewest();

    await userEvent.click(screen.getByRole('button', { name: CREATE_PERIOD }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getAllByRole('combobox')[0]);
    await userEvent.click(await screen.findByRole('option', { name: 'August' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create period' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(reason));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
