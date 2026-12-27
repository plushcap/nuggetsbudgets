import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation } from 'react-router-dom';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import type { DocumentFolder, DocumentResponse } from '@nuggets/shared';
import { mockApi, type ApiRequest } from '../../../test/apiServer';
import { uuidFor } from '../../../test/fixtures';
import { renderWithProviders } from '../../../test/renderWithProviders';
import DocumentBrowser from '../DocumentBrowser';

/** The explorer on a record's page: the documents linked to it, in the folders they are in, whichever those are. */

vi.mock('react-hot-toast', () => {
  const toast = { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 'progress') };
  return { default: toast, toast };
});
Object.assign(Element.prototype, { hasPointerCapture: () => false, setPointerCapture: () => {}, releasePointerCapture: () => {}, scrollIntoView: () => {} });

const account = uuidFor(1, 1);
const paycheck = uuidFor(1, 2);
const folder = (n: number, name: string, parent_uuid: string | null, document_count = 0): DocumentFolder => ({ uuid: uuidFor(3, n), name, parent_uuid, default_key: null, document_count });
const accounts = folder(1, 'Accounts', null);
const taxes = folder(2, 'Taxes', null);
const year = folder(3, '2025', taxes.uuid);
const forms = folder(4, '1099s', year.uuid, 1);
const insurance = folder(5, 'Insurance', null);
const made = (n: number, name: string, over: Partial<DocumentResponse>): DocumentResponse => ({
  uuid: uuidFor(4, n), name, original_filename: name, file_extension: 'pdf', file_size: 2048, mime_type: 'application/pdf',
  date_uploaded: '2026-12-01T12:00:00.000Z', notes: null, created_at: '2026-12-01T12:00:00.000Z', folder_uuid: null,
  links: [{ kind: 'account', record_uuid: account, label: 'Everyday' }], ...over,
});
const form = made(1, '1099-INT.pdf', { folder_uuid: forms.uuid });
const letter = made(2, 'letter.pdf', { links: [{ kind: 'account', record_uuid: account, label: 'Everyday' }, { kind: 'paycheck', record_uuid: paycheck, label: 'Made-up Co' }] });

/** What the record's upload route answers: the attachment's row, with no links. */
const stored = { ...form, links: undefined };

let refuses: string | null;
let api: ReturnType<typeof mockApi>;
beforeEach(() => {
  vi.clearAllMocks();
  refuses = null;
  api = mockApi({
    'GET /documents/folders': { folders: [accounts, taxes, year, forms, insurance], unfiled: 1, total: 2, upload_folder: { folder_uuid: accounts.uuid, new_folder_name: '••1009 Everyday' } },
    'GET /documents': ({ query }: ApiRequest) => {
      const of = query.get('folder');
      const documents = [form, letter].filter((each) => of === null || each.folder_uuid === of);
      return { documents, total: documents.length, page: 1, limit: 50 };
    },
    'POST /accounts/:uuid/attachments': { status: 201, body: { attachments: [{ ...stored, safe_filename: 'made-up.sealed', bill_date: null, attachment_type: null, id: 1, file_name: 'made-up.sealed', already_in_library: false }] } },
    'DELETE /documents/:uuid/links/:record': ({ params }: ApiRequest) => (params.uuid === refuses ? { status: 500, body: { error: 'Internal server error' } } : { ...letter, links: [] }),
    'POST /documents/move': { moved: 1 },
  });
});
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

const Address = () => <output aria-label="address">{useLocation().search}</output>;
const show = (route = '/accounts/x?tab=documents&page=3&search=coffee') =>
  renderWithProviders(
    <Theme>
      <DocumentBrowser record={{ kind: 'account', uuid: account }} />
      <Address />
    </Theme>,
    { route },
  );
const folders = () => screen.findByRole('navigation', { name: 'Folders' });
const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr')!;
const drop = (on: Element) => fireEvent.drop(on, { dataTransfer: { types: ['Files'], files: [new File(['%PDF-1.4'], 'new.pdf', { type: 'application/pdf' })] } });

describe('DocumentBrowser on a record', () => {
  it('asks for the record’s documents alone, and shows only the folders they are in, closed', async () => {
    show();
    expect(await rowOf('1099-INT.pdf')).toHaveTextContent('Taxes › 2025 › 1099s');
    for (const route of ['GET /documents', 'GET /documents/folders']) {
      const { query } = api.calls(route)[0]!;
      expect([query.get('kind'), query.get('record')]).toEqual(['account', account]);
    }
    // The page's own search and page number are the register's, not this list's.
    expect(api.calls('GET /documents')[0]!.query.get('search')).toBeNull();
    expect(within(await folders()).getAllByRole('listitem').map((each) => each.textContent)).toEqual(['All documents2', 'Not in a folder1', 'Taxes1']);
    expect(screen.queryByRole('button', { name: 'New folder' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Taxes: more' })).not.toBeInTheDocument();
  });

  it('names a document’s other records, not the one whose page this is', async () => {
    show();
    expect(await rowOf('letter.pdf')).toHaveTextContent('Paycheck: Made-up Co');
    expect(screen.queryByText(/Everyday$/)).not.toBeInTheDocument();
    expect(screen.queryByText('Not on a record yet')).not.toBeInTheDocument();
  });

  it('opens a folder, kept in the address beside the page’s own choices', async () => {
    show();
    await userEvent.click(within(await folders()).getByRole('button', { name: 'Folders in Taxes' }));
    await userEvent.click(within(await folders()).getByRole('button', { name: /^2025/ }));
    expect(screen.getByLabelText('address')).toHaveTextContent(`?tab=documents&page=3&search=coffee&doc-folder=${year.uuid}`);
    expect((await screen.findByRole('table')).textContent).toContain('1099s');
  });

  it('uploads to the record: in its own folder, or in the one shown or dropped on', async () => {
    show();
    await rowOf('letter.pdf');
    expect(screen.getByRole('combobox', { name: 'Uploads go to' })).toHaveTextContent('Accounts › ••1009 Everyday (new folder)');
    drop(document.querySelector('[data-drop-target]')!);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('1 file uploaded to Accounts › ••1009 Everyday', { id: 'progress' }));
    drop(within(await folders()).getByText('All documents').closest('li')!);
    drop(within(await folders()).getByText('Taxes').closest('li')!);
    await waitFor(() => expect(api.calls('POST /accounts/:uuid/attachments')).toHaveLength(3));
    expect(api.calls('POST /accounts/:uuid/attachments').map((call) => call.query.get('folder'))).toEqual([null, null, taxes.uuid]);
  });

  it('uploads to a folder picked for it, one with none of the record’s documents too, until another is shown', async () => {
    show();
    await rowOf('letter.pdf');
    await userEvent.click(screen.getByRole('combobox', { name: 'Uploads go to' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Insurance' }));
    drop(document.querySelector('[data-drop-target]')!);
    await waitFor(() => expect(api.calls('POST /accounts/:uuid/attachments').map((call) => call.query.get('folder'))).toEqual([insurance.uuid]));
    await userEvent.click(within(await folders()).getByRole('button', { name: /^Taxes/ }));
    expect(screen.getByRole('combobox', { name: 'Uploads go to' })).toHaveTextContent('Taxes');
  });

  it('keeps no selection for documents out of sight', async () => {
    show();
    await rowOf('letter.pdf');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select letter.pdf' }));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search by name' }), 'x');
    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
  });

  it('says how many came off when one of several fails, and keeps only the rest selected', async () => {
    refuses = letter.uuid;
    show();
    await rowOf('letter.pdf');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select every document shown' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove from this record' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('(1 of 2 were removed)')));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it('takes a document off the record once that is confirmed, and deletes nothing', async () => {
    show();
    await rowOf('letter.pdf');
    await userEvent.click(screen.getByRole('button', { name: 'letter.pdf: more' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove from this record' }));
    expect(await screen.findByText(/It stays in Documents/)).toBeInTheDocument();
    expect(api.calls('DELETE /documents/:uuid/links/:record')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.calls('DELETE /documents/:uuid/links/:record')).toHaveLength(1));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Removed from this record'));
  });
});
