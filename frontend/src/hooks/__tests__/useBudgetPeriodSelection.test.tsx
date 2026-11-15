import { describe, it, expect, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { makeTestQueryClient } from '../../test/renderWithProviders';
import { mockApi } from '../../test/apiServer';
import { budgetPeriod, generalSetting } from '../../test/fixtures';
import { pinTimeZone } from '../../test/timeZone';
import type { BudgetPeriod } from '../../services/api';
import { SELECTED_PERIOD_STORAGE_KEY, periodLabel, useBudgetPeriodSelection, useSharedPeriodSelection } from '../useBudgetPeriodSelection';
import { todayIn } from '../useHouseholdToday';
import { usePageChrome } from '../../components/shell/pageChrome';

const october = budgetPeriod(2026, 10) as unknown as BudgetPeriod;
const november = budgetPeriod(2026, 11) as unknown as BudgetPeriod;

const setting = (value: string) => generalSetting({ setting_value: value, description: 'The household’s time zone' });

const render = (route: string) =>
  renderHook(() => useBudgetPeriodSelection([october, november]), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={makeTestQueryClient()}>
        <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
      </QueryClientProvider>
    ),
  });

// isCurrentMonth read the browser's month. At 11:30 pm on Oct 31 in Los Angeles it is
// already Nov 1 in UTC, the household's day (application_timezone UTC, or not set: the server's
// app_today() reads UTC): October isn't the household's month any more.
describe('useBudgetPeriodSelection: the household’s month', () => {
  pinTimeZone('America/Los_Angeles', '2026-11-01T06:30:00Z');
  afterEach(() => sessionStorage.clear());

  it("says the period shown is this month by the household's day, not the browser's", async () => {
    mockApi({ 'GET /settings/general': [setting('UTC')] });
    const { result } = render('/budgets?period=2026-10');
    await waitFor(() => expect(result.current.isCurrentMonth).toBe(false));
    expect(result.current.currentPeriod?.month_number).toBe(10);

    mockApi({ 'GET /settings/general': [setting('America/Los_Angeles')] });
    const there = render('/budgets?period=2026-10');
    await waitFor(() => expect(there.result.current.isCurrentMonth).toBe(true));
  });

  it("opens on the household's month when nothing names one", async () => {
    mockApi({ 'GET /settings/general': [] });
    const { result } = render('/budgets');
    await waitFor(() => expect(result.current.currentPeriod?.month_number).toBe(11));
    expect(result.current.isCurrentMonth).toBe(true);
  });
});

// One selection for the whole app: the header's stepper and every page that shows a period
// read and write the same one (the address's `period`, then this session's last choice).
describe('the shared period selection', () => {
  pinTimeZone('UTC', '2026-11-14T12:00:00Z');
  afterEach(() => sessionStorage.clear());

  const wrapper = (route: string) => ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={makeTestQueryClient()}>
      <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  /** The stepper and a page side by side at one address, as the shell has them. */
  const both = (route: string, page = true) =>
    renderHook(
      () => ({
        stepper: useSharedPeriodSelection([october, november]),
        page: page ? useBudgetPeriodSelection([october, november]) : null,
        chrome: usePageChrome(),
        address: useLocation().search,
      }),
      { wrapper: wrapper(route) },
    );

  it('a page that reads the period asks the header for the stepper, and names its period in the address', async () => {
    mockApi({ 'GET /settings/general': [] });
    const { result, unmount } = both('/budgets');
    expect(result.current.chrome.usesPeriod).toBe(true);
    await waitFor(() => expect(result.current.address).toBe('?period=2026-11'));
    unmount();

    // The stepper alone asks for nothing and leaves the address as it is.
    const alone = both('/accounts', false);
    await waitFor(() => expect(alone.result.current.stepper.currentPeriod?.month_number).toBe(11));
    expect(alone.result.current.chrome.usesPeriod).toBe(false);
    expect(alone.result.current.address).toBe('');
  });

  it('a step on either side shows on both, and is this session’s choice on the next page', async () => {
    mockApi({ 'GET /settings/general': [] });
    const { result, unmount } = both('/budgets?period=2026-11&view=list');
    act(() => result.current.stepper.selectPeriod(october));
    await waitFor(() => expect(result.current.page?.currentPeriod?.month_number).toBe(10));
    expect(result.current.stepper.currentPeriod?.month_number).toBe(10);
    // The address keeps what else it held.
    expect(result.current.address).toBe('?period=2026-10&view=list');
    expect(sessionStorage.getItem(SELECTED_PERIOD_STORAGE_KEY)).toBe('2026-10');

    act(() => result.current.page?.selectPeriod(november));
    await waitFor(() => expect(result.current.stepper.currentPeriod?.month_number).toBe(11));
    act(() => result.current.stepper.selectPeriod(october));
    await waitFor(() => expect(result.current.address).toBe('?period=2026-10&view=list'));
    unmount();

    // Another page, with no period in its address, opens on the one chosen.
    const next = both('/close-out');
    await waitFor(() => expect(next.result.current.address).toBe('?period=2026-10'));
    expect(next.result.current.page?.currentPeriod?.month_number).toBe(10);
    expect(next.result.current.page?.isCurrentMonth).toBe(false);
  });

  it('names a period as the stepper shows it', () => {
    expect(periodLabel(november)).toBe('November 2026');
    expect(periodLabel(october, 'short')).toBe('Oct 2026');
  });
});

describe('todayIn', () => {
  it('reads the day in the zone named, and the browser’s for a zone it doesn’t know', () => {
    const now = new Date('2026-11-01T06:30:00Z');
    expect(todayIn('UTC', now)).toBe('2026-11-01');
    expect(todayIn('America/Los_Angeles', now)).toBe('2026-10-31');
    expect(todayIn('Pacific/Kiritimati', now)).toBe('2026-11-01');
    expect(todayIn('Not/AZone', now)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
