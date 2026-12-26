import { DOCUMENT_DEFAULT_FOLDER_KEYS, DOCUMENT_FOLDER_MAX_DEPTH, DOCUMENT_FOLDER_NAME_MAX, accountNumberTail, withAccountNumber, type DocumentRecordKind } from '@nuggets/shared';
import { getDb } from '../../db/withTenant.js';
import { ancestry, lockFolderTree, nextPlaceIn } from './folderTree.js';

/**
 * Where a record's documents go when an upload names no folder: its kind's default folder
 * (DOCUMENT_DEFAULT_FOLDER_KEYS), or, for the kinds in {@link RECORD_FOLDERS}, a folder of the
 * record's own in it (an account's: Accounts › "••1009 Everyday Checking").
 *
 * A record's folder is made at its first such upload, and is found by the record's column of
 * document_folders, never by its name or its place: renamed or moved, it stays the record's.
 * Deleted, the next upload makes another. A ledger that deleted the kind's default folder gets no
 * new ones, and its uploads go to the library's top.
 *
 * To give another kind folders of its own: a column in document_folders (a key to its table, ON
 * DELETE SET NULL, unique with tenant_id, as account_id), its default folder, and an entry here.
 */

interface RecordFolder {
  /** The document_folders column that names the record. */
  readonly column: 'account_id';
  /** What its folder is called when it is made. */
  readonly name: (id: number) => Promise<string | null>;
}

const RECORD_FOLDERS: Partial<Record<DocumentRecordKind, RecordFolder>> = {
  account: {
    column: 'account_id',
    name: async (id) => {
      const account = await getDb().selectFrom('accounts').select(['name', 'account_number']).where('id', '=', id).executeTakeFirst();
      if (!account) return null;
      // Its number's last four, as the pages show it, never the number in full; first, so a list
      // that cuts a long name still shows it. A name that ends with it already is enough.
      const tail = accountNumberTail(account.account_number);
      return tail === null || withAccountNumber(account.name, account.account_number) === account.name ? account.name : `${tail} ${account.name}`;
    },
  },
};

interface Folder {
  id: number;
  uuid: string;
}

/** The folder an upload goes in (null: the library's top), or the one it would make there first. */
interface DefaultFolder {
  folder: Folder | null;
  /** The record's folder still to be made in `folder`. */
  make: { column: RecordFolder['column']; name: string } | null;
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
  const mine = own && (await folders().where(own.column, '=', id).executeTakeFirst());
  if (mine) return { folder: mine, make: null };
  const key = DOCUMENT_DEFAULT_FOLDER_KEYS[kind];
  const folder = key === null ? null : ((await folders().where('default_key', '=', key).executeTakeFirst()) ?? null);
  // A kind's folder moved to the deepest level can't hold any: its records share it.
  if (!own || !folder || (await ancestry(folder.id)).length >= DOCUMENT_FOLDER_MAX_DEPTH) return { folder, make: null };
  const name = await own.name(id);
  return { folder, make: name === null ? null : { column: own.column, name: folderName(name) } };
}

/** The record's folder, made in `parent`: a folder of its name there that is no one's becomes it; one that is another's gets this one a number. */
async function makeRecordFolder(parent: Folder, column: RecordFolder['column'], name: string, id: number): Promise<Folder> {
  const siblings = await getDb().selectFrom('document_folders').select(['id', 'uuid', 'name', 'default_key', 'account_id']).where('parent_id', '=', parent.id).execute();
  const byName = new Map(siblings.map((folder) => [folder.name, folder]));
  const same = byName.get(name);
  if (same && same.default_key === null && same.account_id === null) {
    await getDb().updateTable('document_folders').set({ [column]: id }).where('id', '=', same.id).execute();
    return { id: same.id, uuid: same.uuid };
  }
  let free = name;
  for (let n = 2; byName.has(free); n++) free = folderName(name, ` (${n})`);
  return getDb()
    .insertInto('document_folders')
    .values({ name: free, parent_id: parent.id, sort_order: nextPlaceIn(parent.id), [column]: id })
    .returning(['id', 'uuid'])
    .executeTakeFirstOrThrow();
}

/** The folder record `id` of `kind`'s upload goes in, its own made now if it has none yet. On the upload's transaction. */
export async function defaultUploadFolder(kind: DocumentRecordKind, id: number): Promise<Folder | null> {
  const found = await findDefaultFolder(kind, id);
  if (!found.make) return found.folder;
  // Two first uploads at once: the second finds the first one's folder.
  await lockFolderTree();
  const { folder, make } = await findDefaultFolder(kind, id);
  return folder && make ? makeRecordFolder(folder, make.column, make.name, id) : folder;
}

/** Where record `id` of `kind`'s next upload goes, for its page to say (uploadFolderResponseSchema). */
export async function describeUploadFolder(kind: DocumentRecordKind, id: number): Promise<{ folder_uuid: string | null; new_folder_name: string | null }> {
  const { folder, make } = await findDefaultFolder(kind, id);
  return { folder_uuid: folder?.uuid ?? null, new_folder_name: make?.name ?? null };
}
