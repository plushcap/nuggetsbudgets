import { DOCUMENT_DEFAULT_FOLDER_KEYS, DOCUMENT_FOLDER_MAX_DEPTH, DOCUMENT_FOLDER_NAME_MAX, TAX_DOCUMENT_FOLDERS, accountNumberTail, taxDocumentFolder, withAccountNumber, type DocumentRecordKind, type UploadFolderResponse } from '@nuggets/shared';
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
 * Tax documents (a W-2's, a tax year's) go in Taxes by year, then kind: Taxes › 2026 › W2s
 * ({@link TAX_FOLDERS}). Those folders are no record's: they are found by their names, and made at
 * the first document, so one a person or an agent made is used.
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

/** The kinds whose documents go in a folder of their tax year: the year, and the folder in it (null: by the file's name). */
const TAX_FOLDERS: Partial<Record<DocumentRecordKind, { year: (id: number) => Promise<number | undefined>; folder: string | null }>> = {
  w2: { year: async (id) => (await getDb().selectFrom('w2s').select('tax_year').where('id', '=', id).executeTakeFirst())?.tax_year, folder: TAX_DOCUMENT_FOLDERS.w2 },
  tax_filing: { year: async (id) => (await getDb().selectFrom('tax_filings').select('tax_year').where('id', '=', id).executeTakeFirst())?.tax_year, folder: null },
};

interface Folder {
  id: number;
  uuid: string;
}

/** The columns that name a folder's record: a folder with none of them is no one's. */
const RECORD_COLUMNS = [...new Set(Object.values(RECORD_FOLDERS).map((own) => own.column))];

/** Where an upload goes. */
interface DefaultFolder {
  /** The folder it goes in, or, with `newNames`, the one those are made in; null for the library's top. */
  folder: Folder | null;
  /** The folders still to be made, each in the one before; the last is where it goes. */
  newNames: readonly string[];
  /** The record the folder is, or will be, of: a vest's is its grant. */
  ownerId: number;
  /** `folder` has the record's name and is no one's yet: the upload makes it the record's. */
  adopt: boolean;
  /** `folder` is a tax year's, in which the file's name chooses. */
  inYear?: boolean;
}

/** `text` as a folder's name (documentFolderCreateSchema's rules): control characters out, `suffix` after it, and no longer than a name may be. */
function folderName(text: string, suffix = ''): string {
  const clean = [...text].map((char) => (char.charCodeAt(0) < 0x20 ? ' ' : char)).join('').trim() || 'Untitled';
  return `${[...clean].slice(0, DOCUMENT_FOLDER_NAME_MAX - suffix.length).join('')}${suffix}`;
}

const folders = () => getDb().selectFrom('document_folders').select(['id', 'uuid']);

/** The folder `path` names under `parent`, or the part of it still to be made. */
async function walk(parent: Folder, path: readonly string[]): Promise<Pick<DefaultFolder, 'folder' | 'newNames'>> {
  let folder = parent;
  for (const [i, name] of path.entries()) {
    const next = await folders().where('parent_id', '=', folder.id).where('name', '=', name).executeTakeFirst();
    if (!next) return { folder, newNames: path.slice(i) };
    folder = next;
  }
  return { folder, newNames: [] };
}

/**
 * Where record `id` of `kind`'s documents go by default; nothing is written. On the caller's
 * transaction (getDb()). With no `fileName`, a tax year's is the year's folder, where the file's
 * name will choose.
 */
async function findDefaultFolder(kind: DocumentRecordKind, id: number, fileName?: string): Promise<DefaultFolder> {
  const own = RECORD_FOLDERS[kind];
  const ownerId = (await own?.ownerOf?.(id)) ?? id;
  const existing = (folder: Folder | null): DefaultFolder => ({ folder, newNames: [], adopt: false, ownerId });
  const mine = own && (await folders().where(own.column, '=', ownerId).executeTakeFirst());
  if (mine) return existing(mine);
  const key = DOCUMENT_DEFAULT_FOLDER_KEYS[kind];
  const parent = key === null ? null : ((await folders().where('default_key', '=', key).executeTakeFirst()) ?? null);
  const tax = TAX_FOLDERS[kind];
  const year = parent && (await tax?.year(id));
  if (tax && parent && year) {
    // Taxes moved too deep to hold a year's folders: its documents share it.
    if ((await ancestry(parent.id)).length + 2 > DOCUMENT_FOLDER_MAX_DEPTH) return existing(parent);
    const inYear = tax.folder ?? (fileName === undefined ? null : taxDocumentFolder(fileName));
    return { ...(await walk(parent, [String(year), ...(inYear === null ? [] : [inYear])])), adopt: false, ownerId, inYear: inYear === null };
  }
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
    return { folder: { id: same.id, uuid: same.uuid }, newNames: [], adopt: true, ownerId };
  }
  let free = name;
  for (let n = 2; byName.has(free); n++) free = folderName(name, ` (${n})`);
  return { folder: parent, newNames: [free], adopt: false, ownerId };
}

/** The folder record `id` of `kind`'s upload named `fileName` goes in, made now if it isn't there yet. On the upload's transaction. */
export async function defaultUploadFolder(kind: DocumentRecordKind, id: number, fileName: string): Promise<Folder | null> {
  const found = await findDefaultFolder(kind, id, fileName);
  if (found.newNames.length === 0 && !found.adopt) {
    if (!found.folder) return null;
    // Held to the end of the upload, so it can't be deleted under it; one deleted just now is looked for again.
    if (await folders().where('id', '=', found.folder.id).forKeyShare().executeTakeFirst()) return found.folder;
  }
  // Two first uploads at once: the second finds the first one's folder. The lock lasts while the
  // upload's files are written: a failed one leaves no empty folder.
  await lockFolderTree();
  const { folder, newNames, adopt, ownerId } = await findDefaultFolder(kind, id, fileName);
  const own = RECORD_FOLDERS[kind];
  if (!folder) return folder;
  if (own && adopt) await getDb().updateTable('document_folders').set({ [own.column]: ownerId }).where('id', '=', folder.id).execute();
  let into = folder;
  for (const name of newNames) {
    into = await getDb()
      .insertInto('document_folders')
      .values({ name, parent_id: into.id, sort_order: nextPlaceIn(into.id), ...(own && { [own.column]: ownerId }) })
      .returning(['id', 'uuid'])
      .executeTakeFirstOrThrow();
  }
  return into;
}

/** Where record `id` of `kind`'s next upload goes, for its page to say (uploadFolderResponseSchema). */
export async function describeUploadFolder(kind: DocumentRecordKind, id: number): Promise<UploadFolderResponse> {
  const { folder, newNames, inYear } = await findDefaultFolder(kind, id);
  return { folder_uuid: folder?.uuid ?? null, new_folder_name: newNames.length > 0 ? newNames.join(' › ') : null, ...(inYear && { by_file_name: true }) };
}
