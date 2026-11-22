import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { builtin, employer, line, listItem, paycheck, paycheckPage, person, report } from '../../test/paycheckFixtures';
import PaychecksPage from '../PaychecksPage';

/**
 * Paychecks: the year's figures from GET /paychecks/summary, the filters in the address, and a
 * table of GET /paychecks with each one's gross, taxes, other deductions (as printed) and net.
 */

Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const robin = person(1, 'Robin');
const kit = person(2, 'Kit');
const acme = employer(1, 'Acme Corp', { paycheck_count: 2 });

const first = paycheck({
  n: 1,
  person: robin,
  employer: acme,
  lines: [
    line(1, builtin('regular_pay'), 'REGULAR', '2500.00', { hours: '80.00', rate: '31.2500' }),
    line(2, builtin('federal_income_tax'), 'FED WH', '-300.00'),
    line(3, builtin('social_security'), 'FICA', '-155.00'),
    line(4, builtin('traditional_401k'), '401K', '-125.00'),
    line(5, builtin('medical'), 'MED PRETAX', '-80.50'),
  ],
  attachment_count: 1,
});
const second = paycheck({ n: 2, person: robin, employer: acme, pay_date: '2026-10-30', sequence: 2, lines: [line(6, builtin('bonus'), 'BONUS', '500.00'), line(7, builtin('federal_income_tax'), 'FED WH', '-110.00')] });

const yearSummary = report({
  period: 'year',
  periods: [
    { period: '2025', paycheck_count: 20, gross_pay: '50000.00', net_pay: '36000.00', totals: { earnings: '50000.00', taxes: '-9000.00', retirement: '-4000.00', health_benefits: '-1000.00', other_deductions: '0.00', employer_paid: '2000.00' } },
    { period: '2026', paycheck_count: 2, gross_pay: '3000.00', net_pay: '2229.50', totals: { earnings: '3000.00', taxes: '-565.00', retirement: '-125.00', health_benefits: '-80.50', other_deductions: '0.00', employer_paid: '0.00' } },
  ],
  rows: [],
});

let api: ReturnType<typeof mockApi>;
const show = (route = '/paychecks', routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /household-people': { people: [robin, kit] },
    'GET /employers': { employers: [acme] },
    'GET /paychecks/summary': yearSummary,
    'GET /paychecks': paycheckPage([listItem(first), listItem(second)]),
    ...routes,
  });
  return renderWithProviders(<Theme><PaychecksPage /></Theme>, { route });
};

/** A table's rows after the header, each as its cells' text. */
/** The last request the list asked for. */
const lastList = () => {
  const calls = api.calls('GET /paychecks');
  return calls[calls.length - 1];
};

const rows = () =>
  within(screen.getByRole('region', { name: 'Paychecks' }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('Paychecks', () => {
  pinTimeZone('UTC', '2026-11-14T12:00:00Z');

  it('shows this year’s figures and its paychecks, deductions as printed', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Paychecks' })).toBeInTheDocument();
    await screen.findByRole('link', { name: /Nov 13, 2026, Robin, Acme Corp/ });

    // The list and the band are this year's.
    const list = api.calls('GET /paychecks')[0];
    expect(Object.fromEntries(list?.query ?? [])).toEqual({ page: '1', limit: '50', from: '2026-01-01', to: '2026-12-31' });
    expect(api.calls('GET /paychecks/summary').map((req) => Object.fromEntries(req.query))).toContainEqual({ period: 'year', from: '2026-01-01', to: '2026-12-31' });

    const band = within(screen.getByRole('group', { name: 'Paychecks, 2026 to date' }));
    await waitFor(() => expect(band.getByText('$3,000.00')).toBeInTheDocument());
    expect(band.getByText('$565.00')).toBeInTheDocument();
    expect(band.getByText('$125.00')).toBeInTheDocument();
    expect(band.getByText('$2,229.50')).toBeInTheDocument();
    expect(band.getByText(/2 paychecks/)).toBeInTheDocument();

    expect(rows()).toEqual([
      ['Nov 13, 2026Robin · Acme Corp', 'Robin', 'Acme Corp', '$2,500.00', '$455.00', '$205.50', '$1,839.50', ''],
      ['Oct 30, 2026 · check 2Robin · Acme Corp', 'Robin', 'Acme Corp', '$500.00', '$110.00', '$0.00', '$390.00', ''],
    ]);
    // A paperclip where a document is attached.
    expect(screen.getByRole('img', { name: '1 document' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Nov 13, 2026, Robin, Acme Corp/ })).toHaveAttribute('href', `/paychecks/${first.uuid}`);
  });

  it('filters by person, and by every year, through the address', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('link', { name: /Nov 13, 2026/ });
    await user.click(screen.getByRole('combobox', { name: 'Person' }));
    await user.click(await screen.findByRole('option', { name: 'Kit' }));
    await waitFor(() => expect(lastList()?.query.get('person')).toBe(kit.uuid));

    await user.click(screen.getByRole('combobox', { name: 'Year' }));
    // The years with paychecks, newest first, then every year.
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['2026', '2025', 'All years']);
    await user.click(screen.getByRole('option', { name: 'All years' }));
    await waitFor(() => {
      const last = lastList();
      expect(last?.query.get('from')).toBeNull();
      expect(last?.query.get('person')).toBe(kit.uuid);
    });
    // Every year's figures: 2025's and 2026's.
    expect(await within(screen.getByRole('group', { name: 'Paychecks, All years' })).findByText('$53,000.00')).toBeInTheDocument();
  });

  it('says when there are none yet, and offers to add one', async () => {
    show('/paychecks', { 'GET /paychecks': paycheckPage([]), 'GET /paychecks/summary': report({ period: 'year', periods: [], rows: [] }) });
    expect(await screen.findByRole('heading', { name: 'No paychecks yet' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Add paycheck' })[0]).toHaveAttribute('href', '/paychecks/new');
  });

  it('says when the list didn’t load, as one page: one heading, one container, and a retry', async () => {
    const user = userEvent.setup();
    const { container } = show('/paychecks', { 'GET /paychecks': apiError(500, 'Internal server error', 'INTERNAL_ERROR') });
    expect(await screen.findByRole('heading', { level: 1, name: "Paychecks didn't load" })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(container.querySelectorAll('[data-page-width]')).toHaveLength(1);
    expect(screen.getByText('Reference req-500')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(api.calls('GET /paychecks')).toHaveLength(2));
  });
});
