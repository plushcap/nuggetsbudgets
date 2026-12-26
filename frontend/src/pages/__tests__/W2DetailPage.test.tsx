import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import { Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test/renderWithProviders';
import { apiError, mockApi, type ApiRoute } from '../../test/apiServer';
import { pinTimeZone } from '../../test/timeZone';
import { UPLOADS_TO_TOP, uuidFor } from '../../test/fixtures';
import { employer, person } from '../../test/paycheckFixtures';
import { box12, box14, stateLine, w2 } from '../../test/w2Fixtures';
import { closedPayYearOf, openPayYearRoute, payYearClosedAnswer } from '../../test/payYearFixtures';
import W2DetailPage from '../W2DetailPage';

/**
 * One W-2: its boxes as printed, box 12's codes by what they report, box 14's and boxes 15-20's
 * lines, the facts (box b, box 13, a W-2c), its documents (upload, open, delete), and its delete,
 * which asks first and leaves its documents in the library.
 */

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() }, toast: { success: vi.fn(), error: vi.fn() } }));

const robin = person(1, 'Robin');
const acme = employer(1, 'Acme Corp', { ein: '12-3456789' });

const doc = {
  uuid: uuidFor(6, 1),
  name: 'w2-2025.pdf',
  original_filename: 'w2-2025.pdf',
  safe_filename: 'w2.pdf',
  file_extension: 'pdf',
  file_size: '20480',
  mime_type: 'application/pdf',
  date_uploaded: '2026-02-01T10:00:00.000Z',
  bill_date: null,
  notes: null,
  attachment_type: null,
  created_at: '2026-02-01T10:00:00.000Z',
};

const record = w2({
  n: 1,
  person: robin,
  employer: acme,
  corrected: true,
  dependent_care_benefits: '2500.00',
  lines: [
    box12(1, 'D', '6000.00'),
    box12(2, 'DD', '14200.50'),
    box14(3, 'CASDI', '1008.00'),
    stateLine(4, { locality: 'SF', local_wages: '84000.00', local_income_tax: '210.25' }),
  ],
  attachment_count: 1,
  attachments: [doc],
  notes: 'Mailed late.',
});

let api: ReturnType<typeof mockApi>;
const show = (routes: Record<string, ApiRoute> = {}) => {
  api = mockApi({
    'GET /documents/folders': { folders: [], unfiled: 0, total: 0 },
    'GET /settings/general': [],
    'GET /w2s/:uuid': record,
    'GET /w2s/:uuid/attachments': { attachments: [doc], upload_folder: UPLOADS_TO_TOP },
    'GET /pay-years/:personUuid/:year': openPayYearRoute(robin),
    ...routes,
  });
  return renderWithProviders(
    <Theme>
      <Routes>
        <Route path="/paychecks/w2s/:uuid" element={<W2DetailPage />} />
        <Route path="/paychecks/w2s" element={<p>The list</p>} />
      </Routes>
    </Theme>,
    { route: `/paychecks/w2s/${record.uuid}` },
  );
};

const lineOf = (region: string, label: string) =>
  within(screen.getByRole('region', { name: region }))
    .getByText(label)
    .closest('.kv-row');

afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

describe('A W-2', () => {
  pinTimeZone('UTC', '2026-02-14T12:00:00Z');

  it('shows its boxes as printed, its lines, and its facts', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Acme Corp, 2025 W-2' })).toBeInTheDocument();
    expect(screen.getAllByText('Corrected')[0]).toBeInTheDocument();

    expect(lineOf('Wages and taxes', '1 · Wages, tips, other compensation')).toHaveTextContent('$84,000.00');
    expect(lineOf('Wages and taxes', '2 · Federal income tax withheld')).toHaveTextContent('$9,800.00');
    expect(lineOf('Wages and taxes', '6 · Medicare tax withheld')).toHaveTextContent('$1,305.00');
    // The other boxes only where printed.
    expect(lineOf('Other boxes', '10 · Dependent care benefits')).toHaveTextContent('$2,500.00');
    expect(within(screen.getByRole('region', { name: 'Other boxes' })).queryByText('7 · Social security tips')).toBeNull();
    expect(lineOf('Box 12', 'D: Elective deferrals to a 401(k) plan')).toHaveTextContent('$6,000.00');
    expect(lineOf('Box 12', 'DD: Cost of employer-sponsored health coverage')).toHaveTextContent('$14,200.50');
    expect(lineOf('Box 14 · Other', 'CASDI')).toHaveTextContent('$1,008.00');

    const states = within(screen.getByRole('region', { name: 'State and local · Boxes 15–20' }));
    const cells = [...(states.getAllByRole('row')[1]?.querySelectorAll('th, td') ?? [])].map((cell) => cell.textContent);
    expect(cells).toEqual(['CA', '123-4567-8', '$84,000.00', '$4,100.00', '$84,000.00', '$210.25', 'SF']);

    expect(screen.getByText('Employer’s EIN (box b)').closest('.kv-row')).toHaveTextContent('12-3456789');
    expect(screen.getByText('Box 13').closest('.kv-row')).toHaveTextContent('Retirement plan');
    expect(screen.getByText('Mailed late.')).toBeInTheDocument();
    expect(await screen.findByText('w2-2025.pdf')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', `/paychecks/w2s/${record.uuid}/edit`);
  });

  it('deletes it after asking, saying its documents stay, and goes back to the list without reading it again', async () => {
    const user = userEvent.setup();
    let deleted = false;
    show({
      // Once deleted, it is gone: a read of it would be a 404.
      'GET /w2s/:uuid': () => (deleted ? apiError(404, 'W-2 not found', 'W2_NOT_FOUND') : record),
      'GET /w2s/:uuid/attachments': () => (deleted ? apiError(404, 'W-2 not found', 'W2_NOT_FOUND') : { attachments: [doc], upload_folder: UPLOADS_TO_TOP }),
      'DELETE /w2s/:uuid': () => {
        deleted = true;
        return { deleted: true, uuid: record.uuid };
      },
    });
    await screen.findByText('w2-2025.pdf');
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Delete Robin’s 2025 W-2 from Acme Corp, with its boxes and lines? Its document stays in Documents.');
    // Nothing is deleted until it is confirmed.
    expect(api.calls('DELETE /w2s/:uuid')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.calls('DELETE /w2s/:uuid')).toHaveLength(1));
    expect(api.calls('DELETE /w2s/:uuid')[0]?.params.uuid).toBe(record.uuid);
    expect(await screen.findByText('The list')).toBeInTheDocument();
    // The deleted W-2 isn't read again on its way out (a 404, toasted).
    expect(api.calls('GET /w2s/:uuid')).toHaveLength(1);
    expect(api.calls('GET /w2s/:uuid/attachments')).toHaveLength(1);
    const toast = (await import('react-hot-toast')).default;
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });

  it('keeps it when the delete is cancelled', async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(api.calls('DELETE /w2s/:uuid')).toHaveLength(0);
    expect(screen.getByRole('heading', { level: 1, name: 'Acme Corp, 2025 W-2' })).toBeInTheDocument();
  });

  it('uploads a document to the W-2', async () => {
    const user = userEvent.setup();
    show({ 'POST /w2s/:uuid/attachments': { status: 201, body: { attachments: [doc] } } });
    await screen.findByText('w2-2025.pdf');
    const card = within(screen.getByRole('heading', { level: 3, name: 'Documents' }).closest('.rt-Card') as HTMLElement);
    const file = new File(['%PDF-1.4'], 'w2-copy.pdf', { type: 'application/pdf' });
    expect(card.getByRole('button', { name: 'Upload' })).toBeInTheDocument();
    await user.upload((card.getByRole('button', { name: 'Upload' }).parentElement as HTMLElement).querySelector<HTMLInputElement>('input[type="file"]')!, file);
    await waitFor(() => expect(api.calls('POST /w2s/:uuid/attachments')).toHaveLength(1));
    const sent = api.calls('POST /w2s/:uuid/attachments')[0];
    expect(sent?.params.uuid).toBe(record.uuid);
    expect((sent?.body as FormData).getAll('attachments').map((f) => (f as File).name)).toEqual(['w2-copy.pdf']);
  });

  it('says its pay year is closed, with a link to the year, and keeps Edit and Delete off', async () => {
    show({ 'GET /pay-years/:personUuid/:year': closedPayYearOf(robin, 2025) });
    const notice = (await screen.findByText('2025 is closed')).closest('.rt-CalloutRoot') as HTMLElement;
    expect(notice).toHaveTextContent('2025 is closed for Robin: its paychecks and W-2s can’t be changed. A ledger admin can reopen it from Pay years.');
    expect(within(notice).getByRole('link', { name: 'Open the 2025 pay year' })).toHaveAttribute('href', `/paychecks/pay-years/${robin.uuid}/2025`);
    // The year is the W-2's tax year.
    expect(api.calls('GET /pay-years/:personUuid/:year')[0]?.params).toEqual({ personUuid: robin.uuid, year: '2025' });
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    // Its documents can still change.
    expect(await screen.findByText('w2-2025.pdf')).toBeInTheDocument();
  });

  it('says so, with a link to the year, when a delete is refused because the year was closed meanwhile', async () => {
    const user = userEvent.setup();
    vi.mocked((await import('react-hot-toast')).default.error).mockClear();
    show({ 'DELETE /w2s/:uuid': payYearClosedAnswer(robin, 2025) });
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    const refusal = (await screen.findByText('The 2025 pay year is closed')).closest('.rt-CalloutRoot') as HTMLElement;
    expect(refusal).toHaveTextContent('A ledger admin can reopen it from Pay years.');
    expect(within(refusal).getByRole('link', { name: 'Open the 2025 pay year' })).toHaveAttribute('href', `/paychecks/pay-years/${robin.uuid}/2025`);
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    expect(vi.mocked((await import('react-hot-toast')).default.error)).not.toHaveBeenCalled();
  });

  it('says it isn’t there for a 404', async () => {
    show({ 'GET /w2s/:uuid': apiError(404, 'W-2 not found', 'W2_NOT_FOUND'), 'GET /w2s/:uuid/attachments': { attachments: [], upload_folder: UPLOADS_TO_TOP } });
    expect(await screen.findByRole('heading', { level: 1, name: 'W-2 not found' })).toBeInTheDocument();
  });
});
