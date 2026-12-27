import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Theme } from '@radix-ui/themes';
import type { DocumentFolder } from '@nuggets/shared';
import { mockApi } from '../../../test/apiServer';
import { uuidFor } from '../../../test/fixtures';
import { renderWithProviders } from '../../../test/renderWithProviders';
import RecordDocumentsCard from '../RecordDocumentsCard';

/** The card says where an upload goes by default, a folder the upload makes included, and leaves the choice to the server until someone picks one. */

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() }, toast: { success: vi.fn(), error: vi.fn() } }));

const item = uuidFor(1, 1);
const bills: DocumentFolder = { uuid: uuidFor(2, 1), parent_uuid: null, name: 'Bills', default_key: 'bills', document_count: 0 };
const own: DocumentFolder = { uuid: uuidFor(2, 2), parent_uuid: bills.uuid, name: 'Made-up Power', default_key: null, document_count: 1 };

let api: ReturnType<typeof mockApi>;
afterEach(() => {
  expect(api.unhandled).toEqual([]);
  vi.unstubAllGlobals();
});

const show = (folders: DocumentFolder[], upload: () => { folder_uuid: string | null; new_folder_name: string | null; by_file_name?: boolean }) => {
  api = mockApi({
    'GET /documents/folders': () => ({ folders, unfiled: 0, total: 0 }),
    'GET /budget-items/:uuid/attachments': () => ({ attachments: [], upload_folder: upload() }),
    'POST /budget-items/:uuid/attachments': { status: 201, body: { attachments: [] } },
  });
  renderWithProviders(
    <Theme>
      <RecordDocumentsCard kind="budget_item" recordUuid={item} confirmAsync={vi.fn()} />
    </Theme>
  );
};
const picker = () => screen.findByRole('combobox', { name: 'Uploads go to' });

describe('RecordDocumentsCard', () => {
  it('names the folder the first upload makes, then the record’s own', async () => {
    const folders = [bills];
    show(folders, () => (folders.length === 1 ? { folder_uuid: bills.uuid, new_folder_name: own.name } : { folder_uuid: own.uuid, new_folder_name: null }));
    expect(await picker()).toHaveTextContent('Bills › Made-up Power (new folder)');

    folders.push(own);
    const file = new File(['%PDF-1.4'], 'statement.pdf', { type: 'application/pdf' });
    fireEvent.drop(document.querySelector('[data-drop-target]')!, { dataTransfer: { types: ['Files'], files: [file] } });
    await waitFor(() => expect(api.calls('POST /budget-items/:uuid/attachments')).toHaveLength(1));
    // Named by no folder: the server's default.
    expect(api.calls('POST /budget-items/:uuid/attachments')[0]?.query.get('folder')).toBeNull();
    await waitFor(async () => expect((await picker()).textContent).toBe('Bills › Made-up Power'));
  });

  it('says a tax year’s files go by the form in their names', async () => {
    show([bills], () => ({ folder_uuid: bills.uuid, new_folder_name: '2025', by_file_name: true }));
    expect(await picker()).toHaveTextContent('Bills › 2025, by the form in the file’s name');
  });

  it('names the library’s top when there is no default folder', async () => {
    show([bills], () => ({ folder_uuid: null, new_folder_name: null }));
    expect(await picker()).toHaveTextContent('Documents (no folder)');
  });
});
