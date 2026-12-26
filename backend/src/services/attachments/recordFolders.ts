import { DOCUMENT_DEFAULT_FOLDER_KEYS, DOCUMENT_FOLDER_MAX_DEPTH, DOCUMENT_FOLDER_NAME_MAX, accountNumberTail, withAccountNumber, type DocumentRecordKind, type UploadFolderResponse } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { ancestry, lockFolderTree, nextPlaceIn } from './folderTree.js';

/**
 * Where a record's documents go when an upload names no folder: its kind's default folder
 * (DOCUMENT_DEFAULT_FOLDER_KEYS), or, for the kinds in {@link RECORD_FOLDERS}, a folder of the
 * record's own in it (an account's: Accounts › "••1009 Everyday Checking"; a budget
 * item's: Bills › "Streaming"; a stock grant's: RSUs › "2025.05", which its vests' go in too).
 *
 * A record's folder is made at its first such upload, and is found by the record's column of
 * document_folders, never by its name or its place: renamed or moved, it stays the record's.
 * Deleted, the next upload makes another. A ledger that deleted the kind's default folder gets no
 * new ones, and its uploads go to the library's top.
 *
 * To give another kind folders of its own: a column in document_folders (a key to its table, ON
 * DELETE SET NULL, unique with tenant_id, as account_id) and in its document_folders_one_record
 * check, its default folder, and an entry here. The column is named as the kind's in
 * attachment_links (KIND_FIELDS): AttachmentService reads the key's name from it.
 */

interface RecordFolder {
  /** The document_folders column that names the record. */
  readonly column: 'account_id' | 'budget_item_id' | 'stock_grant_id';
  /** For a kind whose documents go in another record's folder: that record's id. */
  readonly ownerOf?: (id: number) => Promise<number | null>;
  /** What its folder is called when it is made. */
  readonly name: (id: number) => Promise<string | null>;
}

const stockGrantFolder: RecordFolder = {
  column: 'stock_grant_id',
  // Its year and month.
  name: async (id) => (await getDb().selectFrom('stock_grants').select('grant_date').where('id', '=', id).executeTakeFirst())?.grant_date.slice(0, 7).replace('-', '.') ?? null,
};

const RECORD_FOLDERS: Partial<Record<DocumentRecordKind, RecordFolder>> = {
  account: {
    column: 'account_id',
    name: async (id) => {
      const account = await getDb().selectFrom('accounts').select(['name', 'account_number']).where('id', '=', id).executeTakeFirst();
      if (!account) return null;
      // Its number's last four, as the pages show it, never the number in full; first, so a list
      // that cuts a long name still shows it. A name that ends with it already is enough.
      const { name, account_number: number } = account;
      return withAccountNumber(name, number) === name ? name : `${accountNumberTail(number)} ${name}`;
    },
  },
  budget_item: {
    column: 'budget_item_id',
    name: async (id) => (await getDb().selectFrom('budget_items').select('name').where('id', '=', id).executeTakeFirst())?.name ?? null,
  },
  stock_grant: stockGrantFolder,
  stock_vest: {
    ...stockGrantFolder,
    ownerOf: async (id) => (await getDb().selectFrom('stock_vests').select('grant_id').where('id', '=', id).executeTakeFirst())?.grant_id ?? null,
  },
};

interface Folder {
  id: number;
  uuid: string;
}

/** The columns that name a folder's record: a folder with none of them is no one's. */
const RECORD_COLUMNS = [...new Set(Object.values(RECORD_FOLDERS).map((own) => own.column))];

/** Where an upload goes. */
interface DefaultFolder {
  /** The folder it goes in, or, with `newName`, the one that folder is made in; null for the library's top. */
  folder: Folder | null;
  /** The name of the record's own folder, still to be made. */
  newName: string | null;
  /** The record the folder is, or will be, of: a vest's is its grant. */
  ownerId: number;
  /** `folder` has the record's name and is no one's yet: the upload makes it the record's. */
  adopt: boolean;
}

/** `text` as a folder's name (documentFolderCreateSchema's rules): control characters out, `suffix` after it, and no longer than a name may be. */
function folderName(text: string, suffix = ''): string {
  const clean = [...text].map((char) => (char.charCodeAt(0) < 0x20 ? ' ' : char)).join('').trim() || 'Untitled';
  return `${[...clean].slice(0, DOCUMENT_FOLDER_NAME_MAX - suffix.length).join('')}${suffix}`;
}

const folders = () => getDb().selectFrom('document_folders').select(['id', 'uuid']);

/** Where record `id` of `kind`'s documents go by default; nothing is written. On the caller's transaction (getDb()). */
async function findDefaultFolder(kind: DocumentRecordKind, id: number): Promise<DefaultFolder> {
  const own = RECORD_FOLDERS[kind];
  const ownerId = (await own?.ownerOf?.(id)) ?? id;
  const existing = (folder: Folder | null): DefaultFolder => ({ folder, newName: null, adopt: false, ownerId });
  const mine = own && (await folders().where(own.column, '=', ownerId).executeTakeFirst());
  if (mine) return existing(mine);
  const key = DOCUMENT_DEFAULT_FOLDER_KEYS[kind];
  const parent = key === null ? null : ((await folders().where('default_key', '=', key).executeTakeFirst()) ?? null);
  // A kind's folder moved to the deepest level can't hold any: its records share it.
  if (!own || !parent || (await ancestry(parent.id)).length >= DOCUMENT_FOLDER_MAX_DEPTH) return existing(parent);
  const recordName = await own.name(ownerId);
  if (recordName === null) return existing(parent);

  // A folder of its name there that is no one's becomes it; one that is another's gives this one a number.
  const name = folderName(recordName);
  const siblings = await folders().select(['name', 'default_key', ...RECORD_COLUMNS]).where('parent_id', '=', parent.id).execute();
  const byName = new Map(siblings.map((folder) => [folder.name, folder]));
  const same = byName.get(name);
  if (same && same.default_key === null && RECORD_COLUMNS.every((column) => same[column] === null)) {
    return { folder: { id: same.id, uuid: same.uuid }, newName: null, adopt: true, ownerId };
  }
  let free = name;
  for (let n = 2; byName.has(free); n++) free = folderName(name, ` (${n})`);
  return { folder: parent, newName: free, adopt: false, ownerId };
}

/** The folder record `id` of `kind`'s upload goes in, its own made now if it has none yet. On the upload's transaction. */
export async function defaultUploadFolder(kind: DocumentRecordKind, id: number): Promise<Folder | null> {
  const found = await findDefaultFolder(kind, id);
  if (found.newName === null && !found.adopt) {
    if (!found.folder) return null;
    // Held to the end of the upload, so it can't be deleted under it; one deleted just now is looked for again.
    if (await folders().where('id', '=', found.folder.id).forKeyShare().executeTakeFirst()) return found.folder;
  }
  // Two first uploads at once: the second finds the first one's folder. The lock lasts while the
  // upload's files are written: a failed one leaves no empty folder.
  await lockFolderTree();
  const { folder, newName, adopt, ownerId } = await findDefaultFolder(kind, id);
  const own = RECORD_FOLDERS[kind];
  if (!own || !folder) return folder;
  if (adopt) await getDb().updateTable('document_folders').set({ [own.column]: ownerId }).where('id', '=', folder.id).execute();
  if (newName === null) return folder;
  return getDb()
    .insertInto('document_folders')
    .values({ name: newName, parent_id: folder.id, sort_order: nextPlaceIn(folder.id), [own.column]: ownerId })
    .returning(['id', 'uuid'])
    .executeTakeFirstOrThrow();
}

/** Where record `id` of `kind`'s next upload goes, for its page to say (uploadFolderResponseSchema). */
export async function describeUploadFolder(kind: DocumentRecordKind, id: number): Promise<UploadFolderResponse> {
  const { folder, newName } = await findDefaultFolder(kind, id);
  return { folder_uuid: folder?.uuid ?? null, new_folder_name: newName };
}
