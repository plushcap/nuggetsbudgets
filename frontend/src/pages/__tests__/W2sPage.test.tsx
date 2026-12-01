import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { employer, person } from '../../test/paycheckFixtures';
import { w2, w2ListItem, w2Page } from '../../test/w2Fixtures';
import W2sPage from '../W2sPage';

/**
 * W-2s: a table of GET /w2s, newest tax year first, each with boxes 1, 2 and 5, whether it is a
 * W-2c and how many documents it has; the filters in the address; the Paychecks area's tabs.
 */

Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const robin = person(1, 'Robin');
const kit = person(2, 'Kit');
const acme = employer(1, 'Acme Corp', { ein: '12-3456789', w2_count: 2 });
const globex = employer(2, 'Globex');

const latest = w2({ n: 1, person: robin, employer: acme, tax_year: 2025, attachment_count: 2, corrected: true });
const earlier = w2({ n: 2, person: kit, employer: globex, tax_year: 2024, sequence: 2, wages: '41000.50', federal_income_tax: '3200.00', medicare_wages: '43000.00' });

let api: ReturnType<typeof mockApi>;
const show = (route = '/paychecks/w2s', routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /household-people': { people: [robin, kit] },
    'GET /employers': { employers: [acme, globex] },
    'GET /w2s': w2Page([w2ListItem(latest), w2ListItem(earlier)]),
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <W2sPage />
    </Theme>,
    { route },
  );
};

const lastList = () => {
  const calls = api.calls('GET /w2s');
  return calls[calls.length - 1];
};

/** The table's rows after the header, each as its cells' text. */
const rows = () =>
  within(screen.getByRole('region', { name: 'W-2s' }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('W-2s', () => {
  pinTimeZone('UTC', '2026-02-14T12:00:00Z');

  it('lists each W-2 with its year, person, employer, boxes 1, 2 and 5, a W-2c’s badge and its documents', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'W-2s' })).toBeInTheDocument();
    await screen.findByRole('link', { name: '2025 W-2, Robin, Acme Corp, corrected' });

    // Every year, unless the address names one.
    expect(Object.fromEntries(api.calls('GET /w2s')[0]?.query ?? [])).toEqual({ page: '1', limit: '50' });
    expect(rows()).toEqual([
      ['2025CorrectedRobin · Acme Corp', 'Robin', 'Acme Corp', '$84,000.00', '$9,800.00', '$90,000.00', '2'],
      ['2024 · W-2 2Kit · Globex', 'Kit', 'Globex', '$41,000.50', '$3,200.00', '$43,000.00', ''],
    ]);
    expect(screen.getByRole('img', { name: '2 documents' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '2025 W-2, Robin, Acme Corp, corrected' })).toHaveAttribute('href', `/paychecks/w2s/${latest.uuid}`);
    expect(screen.getByRole('link', { name: '2024 W-2 2, Kit, Globex' })).toHaveAttribute('href', `/paychecks/w2s/${earlier.uuid}`);
    expect(screen.getAllByRole('link', { name: 'Add W-2' })[0]).toHaveAttribute('href', '/paychecks/w2s/new');

    // The Paychecks area's tabs, W-2s current.
    const tabs = within(screen.getByRole('navigation', { name: 'Paychecks' }));
    expect(tabs.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/paychecks', '/paychecks/w2s', '/paychecks/pay-years']);
    expect(tabs.getAllByRole('link')[1]).toHaveAttribute('aria-current', 'page');
  });

  it('filters by person and by year through the address', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('link', { name: /2025 W-2/ });
    await user.click(screen.getByRole('combobox', { name: 'Person' }));
    await user.click(await screen.findByRole('option', { name: 'Kit' }));
    await waitFor(() => expect(lastList()?.query.get('person')).toBe(kit.uuid));
    // Adding one for that person starts with them.
    expect(screen.getAllByRole('link', { name: 'Add W-2' })[0]).toHaveAttribute('href', `/paychecks/w2s/new?person=${kit.uuid}`);

    await user.click(screen.getByRole('combobox', { name: 'Tax year' }));
    // Every year, then the last ten, newest first.
    const years = screen.getAllByRole('option').map((option) => option.textContent);
    expect(years.slice(0, 4)).toEqual(['All years', '2026', '2025', '2024']);
    expect(years).toHaveLength(11);
    await user.click(screen.getByRole('option', { name: '2024' }));
    await waitFor(() => {
      const last = lastList();
      expect(last?.query.get('year')).toBe('2024');
      expect(last?.query.get('person')).toBe(kit.uuid);
    });
  });

  it('reads its filters from the address, and offers a year outside the last ten', async () => {
    show(`/paychecks/w2s?person=${robin.uuid}&year=2010`);
    await screen.findByRole('link', { name: /2025 W-2/ });
    expect(Object.fromEntries(api.calls('GET /w2s')[0]?.query ?? [])).toEqual({ page: '1', limit: '50', person: robin.uuid, year: '2010' });
    expect(screen.getByRole('combobox', { name: 'Tax year' })).toHaveTextContent('2010');
    expect(screen.getByRole('combobox', { name: 'Person' })).toHaveTextContent('Robin');
  });

  it('takes a year no W-2 can be for as no year, rather than asking for it', async () => {
    show('/paychecks/w2s?year=1969');
    await screen.findByRole('link', { name: /2025 W-2/ });
    expect(api.calls('GET /w2s')[0]?.query.get('year')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Tax year' })).toHaveTextContent('All years');
  });

  it('says when there are none yet, and offers to add one', async () => {
    show('/paychecks/w2s', { 'GET /w2s': w2Page([]) });
    expect(await screen.findByRole('heading', { name: 'No W-2s yet' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Add W-2' })).toHaveLength(2);
  });

  it('says when none match the filters, and clears them', async () => {
    const user = userEvent.setup();
    show('/paychecks/w2s?year=2019', { 'GET /w2s': w2Page([]) });
    expect(await screen.findByRole('heading', { name: 'No W-2s match these filters' })).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
    await waitFor(() => expect(lastList()?.query.get('year')).toBeNull());
  });

  it('says when the list didn’t load, as one page: one heading, one container, and a retry', async () => {
    const user = userEvent.setup();
    let failing = true;
    const { container } = show('/paychecks/w2s', {
      'GET /w2s': () => (failing ? apiError(500, 'Internal server error', 'INTERNAL_ERROR') : w2Page([w2ListItem(latest)])),
    });
    expect(await screen.findByRole('heading', { level: 1, name: "W-2s didn't load" })).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(container.querySelectorAll('[data-page-width]')).toHaveLength(1);
    failing = false;
    await user.click(screen.getByRole('button', { name: /Try again/ }));
    expect(await screen.findByRole('link', { name: /2025 W-2, Robin/ })).toBeInTheDocument();
  });
});
