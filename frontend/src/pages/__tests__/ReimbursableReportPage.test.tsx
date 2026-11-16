import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { renderWithProviders } from '../../test/renderWithProviders';
import { mockApi, type ApiRequest, type ApiRoute } from '../../test/apiServer';
import { reimbursableReport, uuidFor } from '../../test/fixtures';
import { pinTimeZone } from '../../test/timeZone';
import ReimbursableReportPage from '../ReimbursableReportPage';

/**
 * Reimbursable: GET /reports/reimbursable for the tag named Reimbursable (or one chosen), as a
 * band, a group table and the expenses still owed, a page at a time; both exported as CSV. The
 * amounts here are made up.
 */

const saved = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }));
vi.mock('../../utils/saveBlob', () => ({ saveBlob: (blob: Blob, name: string) => saved.files.push({ blob, name }) }));
Object.assign(window.HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const tagUuid = uuidFor(9, 1);
const owedRows = [
  { transaction_uuid: uuidFor(1, 3), transaction_date: '2026-03-04', description: 'Parking', merchant_name: null, account_name: 'Checking', amount: '-10.00', owed: '10.00', group: 'Reimbursable' },
  { transaction_uuid: uuidFor(1, 2), transaction_date: '2026-03-03', description: '@cmd taxi', merchant_name: 'Cabs', account_name: 'Checking', amount: '-40.00', owed: '40.00', group: 'Work B' },
  { transaction_uuid: uuidFor(1, 1), transaction_date: '2026-02-10', description: 'Hotel', merchant_name: null, account_name: 'Card', amount: '-50.00', owed: '30.00', group: 'Work A' },
];

const answer = (req: ApiRequest) => {
  const page = Number(req.query.get('page') ?? 1);
  const limit = Number(req.query.get('limit') ?? 25);
  return reimbursableReport({
    tag: { uuid: tagUuid, name: 'Reimbursable', color: null, chosen_by_name: !req.query.get('tag_uuid') },
    totals: { spent: '200.00', paid_back: '120.00', owed: '80.00', transaction_count: 5 },
    groups: [
      { tag_uuid: uuidFor(9, 2), name: 'Work A', is_parent: false, spent: '150.00', paid_back: '120.00', owed: '30.00', transaction_count: 3 },
      { tag_uuid: uuidFor(9, 3), name: 'Work B', is_parent: false, spent: '40.00', paid_back: '0.00', owed: '40.00', transaction_count: 1 },
      { tag_uuid: tagUuid, name: 'Reimbursable', is_parent: true, spent: '10.00', paid_back: '0.00', owed: '10.00', transaction_count: 1 },
    ],
    outstanding: { total: owedRows.length, amount: '80.00', page, limit, rows: owedRows.slice((page - 1) * limit, page * limit) },
  });
};

let api: ReturnType<typeof mockApi>;
const renderPage = (route = '/reports/reimbursable', routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({ 'GET /reports/reimbursable': answer, 'GET /tags': [], 'GET /settings/general': [], ...routes });
  return renderWithProviders(<Theme><ReimbursableReportPage /></Theme>, { route });
};
const rowsOf = async (title: string) =>
  within(await screen.findByRole('region', { name: title }))
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));
const asked = () => api.calls('GET /reports/reimbursable').map((req) => Object.fromEntries(req.query));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
  saved.files = [];
});

describe('Reimbursable', () => {
  pinTimeZone('UTC', '2026-03-14T12:00:00Z');

  it('reads the tag named Reimbursable: what was spent, paid back and is still owed', async () => {
    renderPage();
    expect(await rowsOf('By group')).toEqual([
      ['Work A', '$150.00', '$120.00', '$30.00', '3'],
      ['Work B', '$40.00', '$0.00', '$40.00', '1'],
      ['Reimbursable (no sub-tag)', '$10.00', '$0.00', '$10.00', '1'],
      ['Total', '$200.00', '$120.00', '$80.00', '5'],
    ]);
    expect(asked()[0]).toEqual({ page: '1', limit: '25' });
    expect(await rowsOf('Still owed')).toEqual([
      ['Mar 4, 2026', 'ParkingChecking', 'Reimbursable (no sub-tag)', '($10.00)', '$10.00'],
      ['Mar 3, 2026', '@cmd taxiCabs · Checking', 'Work B', '($40.00)', '$40.00'],
      ['Feb 10, 2026', 'HotelCard', 'Work A', '($50.00)', '$30.00'],
    ]);
    expect(screen.getByRole('link', { name: 'Hotel' })).toHaveAttribute('href', `/transactions/${uuidFor(1, 1)}`);
    const band = within(screen.getByRole('group', { name: 'Reimbursable, all time' }));
    expect(band.getByText('$80.00')).toBeInTheDocument();
    expect(band.getByText('3 expenses not paid back')).toBeInTheDocument();
    expect(screen.getByText(/Reading the tag named/)).toBeInTheDocument();
  });

  it('reads the tag the address names', async () => {
    renderPage(`/reports/reimbursable?tag=${tagUuid}`);
    await rowsOf('By group');
    expect(asked()[0]).toEqual({ tag_uuid: tagUuid, page: '1', limit: '25' });
    expect(screen.queryByText(/Reading the tag named/)).not.toBeInTheDocument();
  });

  it('exports what is still owed (every page) and the groups as CSV, each cell escaped', async () => {
    renderPage();
    await rowsOf('Still owed');
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Still owed' }));
    await waitFor(() => expect(saved.files).toHaveLength(1));
    expect(asked().slice(1)).toEqual([{ tag_uuid: tagUuid, page: '1', limit: '200' }]);
    expect(saved.files[0].name).toBe('reimbursable-reimbursable-owed.csv');
    expect(await saved.files[0].blob.text()).toBe(
      [
        'date,description,merchant,account,group,amount,owed',
        '2026-03-04,Parking,,Checking,Reimbursable (no sub-tag),-10.00,10.00',
        "2026-03-03,'@cmd taxi,Cabs,Checking,Work B,-40.00,40.00",
        '2026-02-10,Hotel,,Card,Work A,-50.00,30.00',
      ].join('\n'),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'By group' }));
    await waitFor(() => expect(saved.files).toHaveLength(2));
    expect(await saved.files[1].blob.text()).toBe(
      [
        'group,spent,paid_back,owed,transactions',
        'Work A,150.00,120.00,30.00,3',
        'Work B,40.00,0.00,40.00,1',
        'Reimbursable (no sub-tag),10.00,0.00,10.00,1',
        'Total,200.00,120.00,80.00,5',
      ].join('\n'),
    );
  });

  it("leads with what the groups still owe, not the net a group's overpayment takes from", async () => {
    renderPage('/reports/reimbursable', {
      'GET /reports/reimbursable': (req: ApiRequest) => {
        const base = answer(req);
        return {
          ...base,
          totals: { spent: '210.00', paid_back: '190.00', owed: '20.00', transaction_count: 7 },
          groups: [...base.groups, { tag_uuid: uuidFor(9, 4), name: 'Work C', is_parent: false, spent: '10.00', paid_back: '70.00', owed: '-60.00', transaction_count: 2 }],
        };
      },
    });
    const band = within(await screen.findByRole('group', { name: 'Reimbursable, all time' }));
    expect(band.getByText('Still owed').closest('.stat')?.querySelector('.stat-value')).toHaveTextContent('$80.00');
    expect(screen.getByText('More came back than was spent')).toBeInTheDocument();
    expect(screen.getByText(/Work C: \$60\.00 more/)).toBeInTheDocument();
    // The table's total owes what the band says, not the $20.00 net Work C's extra takes from.
    const groups = await rowsOf('By group');
    expect(groups[groups.length - 1]).toEqual(['Total', '$210.00', '$190.00', '$80.00', '7']);
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'By group' }));
    await waitFor(() => expect(saved.files).toHaveLength(1));
    const lines = (await saved.files[0].blob.text()).split('\n');
    expect(lines[lines.length - 1]).toBe('Total,210.00,190.00,80.00,7');
  });

  it('ignores a tag in the address that is not one, and asks for the tag named Reimbursable', async () => {
    renderPage('/reports/reimbursable?tag=not-a-tag');
    await rowsOf('By group');
    expect(asked()[0]).toEqual({ page: '1', limit: '25' });
  });

  it('ignores a tag shaped like a uuid that the report would refuse, and asks for the tag named Reimbursable', async () => {
    renderPage('/reports/reimbursable?tag=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
    await rowsOf('By group');
    expect(asked()[0]).toEqual({ page: '1', limit: '25' });
  });

  it('says how to set it up when there is no Reimbursable tag', async () => {
    renderPage('/reports/reimbursable', {
      'GET /reports/reimbursable': (req: ApiRequest) => ({ ...answer(req), tag: null, groups: [], totals: { spent: 0, paid_back: 0, owed: 0, transaction_count: 0 } }),
    });
    expect(await screen.findByText('No Reimbursable tag yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open tags' })).toHaveAttribute('href', '/tags');
    expect(screen.queryByRole('button', { name: 'Export CSV' })).not.toBeInTheDocument();
  });
});
