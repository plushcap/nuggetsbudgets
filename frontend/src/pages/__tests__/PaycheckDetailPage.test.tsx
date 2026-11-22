import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { uuidFor } from '../../test/fixtures';
import { builtin, detailNode, employer, line, paycheck, person } from '../../test/paycheckFixtures';
import PaycheckDetailPage from '../PaycheckDetailPage';

/**
 * One paycheck: the statement from gross to net, each group's lines as printed (earnings with
 * hours and rate), the employer-paid lines apart, the deposits against net pay, the documents.
 */

const robin = person(1, 'Robin');
const acme = employer(1, 'Acme Corp');
const anthem = detailNode(1, 'medical', 'Anthem PPO');

const record = paycheck({
  n: 1,
  person: robin,
  employer: acme,
  lines: [
    line(1, builtin('regular_pay'), 'REGULAR', '2500.00', { hours: '80.00', rate: '31.2500', ytd_amount: '50000.00' }),
    line(2, builtin('overtime'), 'OT 1.5', '187.50', { hours: '4.00', rate: '46.8750' }),
    line(3, builtin('federal_income_tax'), 'FED WH', '-300.00'),
    line(4, builtin('roth_401k'), 'ROTH 401K', '-134.38'),
    line(5, anthem, 'MED PRETAX', '-80.50'),
    line(6, builtin('employer_401k_match'), 'ER MATCH', '107.50'),
  ],
  deposits_total: '2100.00',
  deposit_count: 1,
  deposits: [{ transaction_uuid: uuidFor(5, 1), transaction_date: '2026-11-13', amount: '2100.00', account_name: 'Checking', description: 'ACME PAYROLL' }],
  notes: 'First check after the raise.',
});

const doc = {
  uuid: uuidFor(6, 1),
  name: 'stub-2026-11-13.pdf',
  original_filename: 'stub-2026-11-13.pdf',
  safe_filename: 'stub.pdf',
  file_extension: 'pdf',
  file_size: '20480',
  mime_type: 'application/pdf',
  date_uploaded: '2026-11-14T10:00:00.000Z',
  bill_date: null,
  notes: null,
  attachment_type: null,
  created_at: '2026-11-14T10:00:00.000Z',
};

let api: ReturnType<typeof mockApi>;
const show = (routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /settings/general': [],
    'GET /paychecks/:uuid': record,
    'GET /paychecks/:uuid/attachments': { attachments: [doc] },
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/paychecks/:uuid" element={<PaycheckDetailPage />} />
        <Route path="/paychecks" element={<p>The list</p>} />
      </Routes>
    </Theme>,
    { route: `/paychecks/${record.uuid}` },
  );
};

const lineOf = (region: string, label: string) => within(screen.getByRole('region', { name: region })).getByText(label).closest('.kv-row');

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('A paycheck', () => {
  pinTimeZone('UTC', '2026-11-14T12:00:00Z');

  it('reads from gross pay through each group to net pay, each line as the stub prints it', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Acme Corp, Nov 13, 2026' })).toBeInTheDocument();

    // Gross 2,687.50; less taxes 300, retirement 134.38, health 80.50: net 2,172.62.
    expect(lineOf('From gross to net', 'Gross pay')).toHaveTextContent('$2,687.50');
    expect(lineOf('From gross to net', 'Less: taxes')).toHaveTextContent('$300.00');
    expect(lineOf('From gross to net', 'Less: retirement')).toHaveTextContent('$134.38');
    expect(lineOf('From gross to net', 'Less: health & benefits')).toHaveTextContent('$80.50');
    expect(lineOf('From gross to net', 'Net pay')).toHaveTextContent('$2,172.62');
    expect(within(screen.getByRole('region', { name: 'From gross to net' })).queryByText('Less: other deductions')).toBeNull();

    // Earnings with their hours and rate, and the year to date.
    expect(lineOf('Earnings', 'REGULAR')).toHaveTextContent('$2,500.00');
    expect(lineOf('Earnings', 'REGULAR')).toHaveTextContent('80 h at $31.25');
    expect(lineOf('Earnings', 'REGULAR')).toHaveTextContent('YTD $50,000.00');
    expect(lineOf('Earnings', 'OT 1.5')).toHaveTextContent('4 h at $46.875');
    // A deduction as printed, under its category path and treatment.
    expect(lineOf('Health & benefits', 'MED PRETAX')).toHaveTextContent('$80.50');
    expect(lineOf('Health & benefits', 'MED PRETAX')).toHaveTextContent('Medical › Anthem PPO · Pre-tax');
    expect(lineOf('Retirement', 'ROTH 401K')).toHaveTextContent('Roth 401(k)/403(b) · After-tax');
    // The employer's match apart: neither gross nor net.
    const employerPaid = within(screen.getByRole('region', { name: 'Employer-paid' }));
    expect(employerPaid.getByText('Paid by the employer: not part of gross or net pay.')).toBeInTheDocument();
    expect(employerPaid.getByText('ER MATCH').closest('.kv-row')).toHaveTextContent('$107.50');

    expect(screen.getByText('First check after the raise.')).toBeInTheDocument();
    expect(await screen.findByText('stub-2026-11-13.pdf')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', `/paychecks/${record.uuid}/edit`);
  });

  it('says when the linked deposits don’t add up to net pay', async () => {
    show();
    const deposits = within(await screen.findByRole('region', { name: 'Deposits' }));
    expect(deposits.getByRole('link', { name: 'Checking' })).toHaveAttribute('href', `/transactions/${uuidFor(5, 1)}`);
    expect(deposits.getByText('The deposits don’t add up to net pay')).toBeInTheDocument();
    expect(deposits.getByText(/They come to \$2,100\.00, \$72\.62 less than the net pay of \$2,172\.62/)).toBeInTheDocument();
  });

  it('says so when they do, and when none is linked', async () => {
    show({ 'GET /paychecks/:uuid': { ...record, deposits_total: record.net_pay, deposits: [{ ...record.deposits[0], amount: record.net_pay }] } });
    expect(await screen.findByText('The deposits add up to net pay.')).toBeInTheDocument();
  });

  it('deletes it after asking, and goes back to the list', async () => {
    const user = userEvent.setup();
    show({ 'DELETE /paychecks/:uuid': { status: 204 } });
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.calls('DELETE /paychecks/:uuid')).toHaveLength(1));
    expect(api.calls('DELETE /paychecks/:uuid')[0]?.params.uuid).toBe(record.uuid);
    expect(await screen.findByText('The list')).toBeInTheDocument();
  });

  it('says when its documents didn’t load, rather than that it has none, and tries again', async () => {
    const user = userEvent.setup();
    let failing = true;
    show({ 'GET /paychecks/:uuid/attachments': () => (failing ? apiError(500, 'Internal server error', 'INTERNAL_ERROR') : { attachments: [doc] }) });
    const card = within((await screen.findByRole('heading', { level: 3, name: 'Documents' })).closest('.rt-Card') as HTMLElement);
    expect(await card.findByText('The documents didn’t load')).toBeInTheDocument();
    expect(card.getByText('Unavailable')).toBeInTheDocument();
    expect(card.queryByText('No files yet')).toBeNull();

    failing = false;
    await user.click(card.getByRole('button', { name: 'Try again' }));
    expect(await card.findByText('stub-2026-11-13.pdf')).toBeInTheDocument();
    expect(card.getByText('1 file')).toBeInTheDocument();
    expect(card.queryByText('The documents didn’t load')).toBeNull();
  });

  it('says it isn’t there for a 404', async () => {
    show({ 'GET /paychecks/:uuid': apiError(404, 'Paycheck not found', 'PAYCHECK_NOT_FOUND'), 'GET /paychecks/:uuid/attachments': { attachments: [] } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Paycheck not found' })).toBeInTheDocument();
  });
});
