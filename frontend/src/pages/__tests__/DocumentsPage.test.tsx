import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Theme } from '@radix-ui/themes';
import toast from 'react-hot-toast';
import type { DocumentFolder, DocumentResponse } from '@nuggets/shared';
import { mockApi, type ApiRequest } from '../../test/apiServer';
import { uuidFor } from '../../test/fixtures';
import { renderWithProviders } from '../../test/renderWithProviders';
import DocumentsPage from '../DocumentsPage';

/** The Documents page: a folder shows the folders in it above its documents, and says what an upload found. */

vi.mock('react-hot-toast', () => {
  const toast = { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 'progress') };
  return { default: toast, toast };
});

const folder = (n: number, name: string, parent_uuid: string | null, document_count = 0): DocumentFolder => ({ uuid: uuidFor(3, n), name, parent_uuid, default_key: null, document_count });
const paychecks = folder(1, 'Paychecks', null);
const amazon = folder(2, 'Made-up Co', paychecks.uuid, 1);
const year = folder(3, '2025', amazon.uuid, 4);
const empty = folder(4, 'Insurance', null);
const document: DocumentResponse = {
  uuid: uuidFor(4, 1), name: 'stub.pdf', original_filename: 'stub.pdf', file_extension: 'pdf', file_size: 2048, mime_type: 'application/pdf',
  date_uploaded: '2026-12-01T12:00:00.000Z', notes: null, created_at: '2026-12-01T12:00:00.000Z', folder_uuid: amazon.uuid, links: [],
};

let api: ReturnType<typeof mockApi>;
beforeEach(() => {
  vi.clearAllMocks();
  api = mockApi({
    'GET /documents/folders': { folders: [paychecks, amazon, year, empty], unfiled: 0, total: 5 },
    'GET /documents': ({ query }: ApiRequest) => {
      const documents = query.get('folder') === amazon.uuid ? [document] : [];
      return { documents, total: documents.length, page: 1, limit: 50 };
    },
    'POST /documents/upload': { status: 201, body: { documents: [{ ...document, already_in_library: false }, { ...document, already_in_library: true }] } },
    'POST /documents/move': { moved: 1 },
  });
});
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

const show = (route: string) =>
  renderWithProviders(
    <Theme>
      <DocumentsPage />
    </Theme>,
    { route }
  );
const row = async (name: RegExp) => (await within(await screen.findByRole('table')).findByRole('button', { name })).closest('tr')!;

describe('DocumentsPage', () => {
  it('shows only the top folders until one is opened', async () => {
    show('/documents');
    const folders = await screen.findByRole('navigation', { name: 'Folders' });
    expect(within(folders).getByText('Paychecks')).toBeInTheDocument();
    expect(within(folders).queryByText('Made-up Co')).not.toBeInTheDocument();
    await userEvent.click(within(folders).getByRole('button', { name: 'Folders in Paychecks' }));
    expect(within(folders).getByText('Made-up Co')).toBeInTheDocument();
    expect(within(folders).queryByText('2025')).not.toBeInTheDocument();
  });

  it('keeps its heading when the documents don’t load, and offers another try', async () => {
    api = mockApi({ 'GET /documents/folders': { status: 500, body: { error: 'Internal server error', code: 'INTERNAL_ERROR', requestId: 'req-500' } }, 'GET /documents': { documents: [], total: 0, page: 1, limit: 50 } });
    show('/documents');
    expect(await screen.findByRole('button', { name: 'Try again' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Reference req-500');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Documents');
  });

  it('goes back a page when the one shown has no documents left', async () => {
    api = mockApi({
      'GET /documents/folders': { folders: [paychecks, amazon, year, empty], unfiled: 0, total: 54 },
      'GET /documents': ({ query }: ApiRequest) => ({ documents: query.get('page') === '2' ? [] : [document], total: 50, page: Number(query.get('page') ?? 1), limit: 50 }),
    });
    show(`/documents?folder=${amazon.uuid}&page=2`);
    expect(await row(/2025/)).toHaveTextContent('4 documents');
    expect(screen.queryByText('No documents here yet')).not.toBeInTheDocument();
  });

  it('shows a folder’s folders, each with every document under it, and opens one', async () => {
    show(`/documents?folder=${paychecks.uuid}`);
    expect(await row(/Made-up Co/)).toHaveTextContent('5 documents');
    expect(screen.queryByText('No documents here yet')).not.toBeInTheDocument();
    // Only the folders right in it.
    expect(within(screen.getByRole('table')).queryByRole('button', { name: '2025' })).not.toBeInTheDocument();

    await userEvent.click(within(screen.getByRole('table')).getByRole('button', { name: /Made-up Co/ }));
    expect(await row(/^2025/)).toHaveTextContent('4 documents');
    const rows = within(screen.getByRole('table')).getAllByRole('row').map((each) => each.textContent);
    await screen.findByText('stub.pdf');
    expect(rows[1]).toContain('2025');
  });

  it('says a folder with neither documents nor folders is empty', async () => {
    show(`/documents?folder=${empty.uuid}`);
    expect(await screen.findByText('No documents here yet')).toBeInTheDocument();
  });

  it('searches documents alone', async () => {
    show(`/documents?folder=${paychecks.uuid}&search=nothing`);
    expect(await screen.findByText('No documents match')).toBeInTheDocument();
  });

  it('uploads files dropped on a folder’s row once, to that folder, and says which it had already', async () => {
    show(`/documents?folder=${paychecks.uuid}`);
    const files = ['a.pdf', 'b.pdf'].map((name) => new File(['%PDF-1.4'], name, { type: 'application/pdf' }));
    fireEvent.drop(await row(/Made-up Co/), { dataTransfer: { types: ['Files'], files } });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('1 file uploaded to Paychecks › Made-up Co; 1 file already in Documents, not added again', { id: 'progress' })
    );
    expect(api.calls('POST /documents/upload').map((call) => call.query.get('folder'))).toEqual([amazon.uuid]);
  });

  it('files documents dropped on a folder’s row in it', async () => {
    show(`/documents?folder=${paychecks.uuid}`);
    const getData = () => JSON.stringify([document.uuid]);
    fireEvent.drop(await row(/Made-up Co/), { dataTransfer: { types: ['application/x-nuggets-documents'], files: [], getData } });
    await waitFor(() => expect(api.calls('POST /documents/move')).toHaveLength(1));
    expect(api.calls('POST /documents/move')[0]?.body).toEqual({ document_uuids: [document.uuid], folder_uuid: amazon.uuid });
    expect(api.calls('POST /documents/upload')).toHaveLength(0);
  });

  it('selects only what is listed: a document that left the list is neither counted nor moved', async () => {
    const other: DocumentResponse = { ...document, uuid: uuidFor(4, 2), name: 'other.pdf' };
    let listed = [document, other];
    api = mockApi({
      'GET /documents/folders': { folders: [paychecks, empty], unfiled: 0, total: 2 },
      'GET /documents': () => ({ documents: listed, total: listed.length, page: 1, limit: 50 }),
      'POST /documents/upload': { status: 201, body: { documents: [{ ...document, already_in_library: false }] } },
      'POST /documents/move': { moved: 1 },
    });
    show('/documents');
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select stub.pdf' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select other.pdf' }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();

    // An upload lists the documents again, and one of the two is on another page now.
    listed = [other];
    fireEvent.drop(screen.getByText('other.pdf'), { dataTransfer: { types: ['Files'], files: [new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' })] } });
    expect(await screen.findByText('1 selected')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Move to/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Insurance/ }));
    await waitFor(() => expect(api.calls('POST /documents/move')[0]?.body).toEqual({ document_uuids: [other.uuid], folder_uuid: empty.uuid }));
  });
});
