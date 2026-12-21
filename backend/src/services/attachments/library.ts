import path from 'path';
import { CompiledQuery, sql, type Kysely, type Transaction } from 'kysely';
import type { DB } from '../../db/schema.generated.js';
import {
  DOCUMENT_FOLDER_DEFAULTS,
  DOCUMENT_FOLDER_MAX_DEPTH,
  type DocumentContentResponse,
  type DocumentFolder,
  type DocumentFolderListResponse,
  type DocumentLink,
  type DocumentListQuery,
  type DocumentListResponse,
  type DocumentRecordKind,
  type DocumentResponse,
} from '@nuggets/shared';
import { getDb, withTenant } from '../../db/withTenant.js';
import { refuseIfBusy } from '../../utils/apiError.js';
import { violates } from '../../utils/errors.js';
import { containsPattern } from '../../utils/likePattern.js';
import { createLogger } from '../../utils/logger.js';
import { DomainError } from '../domainErrors.js';
import { AttachmentService, KIND_FIELDS, OWNER_TABLES, storedFilePath, type CheckedFile, type OwnerField } from './AttachmentService.js';
import { attachmentAnswer, withBase64Document } from './documents.js';
import { readStoredFile } from './fileEncryption.js';
import { pdfText } from './pdfText.js';

const logger = createLogger({ service: 'DocumentLibrary' });

/**
 * The documents library (routes/documents.ts, /api/documents): the ledger's folders, its documents
 * (every attachment) listed, filed and renamed, and put on records or taken off them. All on the
 * request's transaction (getDb()), under the ledger's RLS. A document's upload and its delete
 * change files, so they stay with AttachmentService, in transactions of their own.
 */

/** A refusal of the library's: a folder or a document that isn't there, a name taken, a cycle. */
export class DocumentLibraryError extends DomainError {}

const folderNotFound = () => new DocumentLibraryError(404, 'FOLDER_NOT_FOUND', 'That folder isn’t there any more. Reload the page and try again.');
const documentNotFound = () => new DocumentLibraryError(404, 'DOCUMENT_NOT_FOUND', 'That document isn’t there any more. Reload the page and try again.');
const nameTaken = (name: string) =>
  new DocumentLibraryError(409, 'FOLDER_NAME_TAKEN', `There is a folder named “${name}” there already. Choose another name.`);

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

/** pg_advisory_xact_lock's class for a ledger's folder tree ('DOCF'). */
const FOLDER_TREE_LOCK_CLASS = 0x444f4346;

/**
 * The ledger's lock on its folder tree, to the end of the transaction: a move checks for a cycle
 * and the depth, then writes, one at a time. A wait past the lock timeout is a 409 to try again.
 */
async function lockFolderTree(): Promise<void> {
  await refuseIfBusy(
    () => sql`SELECT pg_advisory_xact_lock(${FOLDER_TREE_LOCK_CLASS}::int, current_tenant_id())`.execute(getDb()),
    new DocumentLibraryError(409, 'RECORD_BUSY', 'Another folder was being changed at the same time, so nothing was saved. Try again.'),
    { logger, message: 'Could not take the document folder tree lock in time' }
  );
}

/**
 * The statement that seeds the active ledger's default folders, two levels deep, from
 * {@link documentFolderSeedParameter} ($1): what a new ledger and a test ledger run.
 */
export const DOCUMENT_FOLDERS_SEED_SQL = `
  WITH input AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(name text, key text, parent text)),
       tops AS (
         INSERT INTO document_folders (name, default_key)
         SELECT name, key FROM input WHERE parent IS NULL
         RETURNING id, default_key
       )
  INSERT INTO document_folders (name, default_key, parent_id)
  SELECT i.name, i.key, t.id FROM input i JOIN tops t ON t.default_key = i.parent`;

/** DOCUMENT_FOLDER_DEFAULTS as {@link DOCUMENT_FOLDERS_SEED_SQL}'s parameter: each folder, with its parent's key. */
export const documentFolderSeedParameter = (): string =>
  JSON.stringify(
    DOCUMENT_FOLDER_DEFAULTS.flatMap((top) => [
      { name: top.name, key: top.key, parent: null },
      ...(top.children ?? []).map((child) => {
        if (child.children) throw new Error('The default folders nest two levels deep at most');
        return { name: child.name, key: child.key, parent: top.key };
      }),
    ])
  );

/**
 * Seeds ledger `tenantId`'s default folders in `db`, a control-plane transaction making the
 * ledger, with the ledger set while they go in (as the paycheck categories' seed:
 * paychecks/defaults.ts). Both ways a ledger is made call it.
 */
export async function seedDocumentFolderDefaults(db: Transaction<DB> | Kysely<DB>, tenantId: number): Promise<void> {
  const before = await sql<{ setting: string | null }>`SELECT current_setting('app.current_tenant_id', true) AS setting`.execute(db);
  await sql`SELECT set_config('app.current_tenant_id', ${String(tenantId)}, true)`.execute(db);
  await db.executeQuery(CompiledQuery.raw(DOCUMENT_FOLDERS_SEED_SQL, [documentFolderSeedParameter()]));
  await sql`SELECT set_config('app.current_tenant_id', ${before.rows[0]?.setting ?? ''}, true)`.execute(db);
}

/** GET /api/documents/folders: every folder, with its documents' count, and the top's. */
export async function listFolders(): Promise<DocumentFolderListResponse> {
  const folders = await getDb()
    .selectFrom('document_folders as f')
    .leftJoin('document_folders as p', 'p.id', 'f.parent_id')
    .select([
      'f.uuid',
      'p.uuid as parent_uuid',
      'f.name',
      'f.default_key',
      (eb) => eb.selectFrom('attachments as a').whereRef('a.folder_id', '=', 'f.id').select(sql<number>`count(*)::int`.as('n')).as('document_count'),
    ])
    .orderBy('f.name')
    .orderBy('f.id')
    .execute();
  const counts = await getDb()
    .selectFrom('attachments')
    .select([sql<number>`count(*)::int`.as('total'), sql<number>`(count(*) FILTER (WHERE folder_id IS NULL))::int`.as('unfiled')])
    .executeTakeFirstOrThrow();
  return {
    folders: folders.map((folder): DocumentFolder => ({ ...folder, document_count: folder.document_count ?? 0 })),
    unfiled: counts.unfiled,
    total: counts.total,
  };
}

interface FolderRow {
  id: number;
  uuid: string;
  parent_id: number | null;
  name: string;
  default_key: string | null;
}

async function folderByUuid(uuid: string): Promise<FolderRow> {
  const folder = await getDb().selectFrom('document_folders').select(['id', 'uuid', 'parent_id', 'name', 'default_key']).where('uuid', '=', uuid).executeTakeFirst();
  if (!folder) throw folderNotFound();
  return folder;
}

/** The folder `uuid` names, or the top for null/undefined; a missing one is 404. */
async function folderIdOf(uuid: string | null | undefined): Promise<number | null> {
  return uuid == null ? null : (await folderByUuid(uuid)).id;
}

/** How many folders there are from the top down to `id` (a top folder is 1), and the ids on the way. */
async function ancestry(id: number): Promise<number[]> {
  const { rows } = await sql<{ id: number }>`
    WITH RECURSIVE up(id, parent_id, depth) AS (
        SELECT id, parent_id, 1 FROM document_folders WHERE id = ${id}
      UNION ALL
        SELECT f.id, f.parent_id, up.depth + 1 FROM document_folders f JOIN up ON f.id = up.parent_id WHERE up.depth < 100
    )
    SELECT id FROM up ORDER BY depth`.execute(getDb());
  return rows.map((row) => row.id);
}

/** How deep the folders under `id` go below it (0 with none under it). */
async function heightBelow(id: number): Promise<number> {
  const { rows } = await sql<{ height: number }>`
    WITH RECURSIVE down(id, depth) AS (
        SELECT id, 0 FROM document_folders WHERE id = ${id}
      UNION ALL
        SELECT f.id, down.depth + 1 FROM document_folders f JOIN down ON f.parent_id = down.id WHERE down.depth < 100
    )
    SELECT max(depth)::int AS height FROM down`.execute(getDb());
  return rows[0]?.height ?? 0;
}

const tooDeep = () =>
  new DocumentLibraryError(400, 'FOLDER_TOO_DEEP', `Folders nest ${DOCUMENT_FOLDER_MAX_DEPTH} deep at most. Choose a folder nearer the top.`);

/** A folder write that hit the name's unique key is that name being taken. */
async function namedOnce<T>(name: string, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (violates(err, 'unique', 'document_folders_name_key')) throw nameTaken(name);
    throw err;
  }
}

const folderAnswer = async (id: number): Promise<DocumentFolder> => {
  const folders = await listFolders();
  const row = await getDb().selectFrom('document_folders').select('uuid').where('id', '=', id).executeTakeFirstOrThrow();
  const folder = folders.folders.find((f) => f.uuid === row.uuid);
  if (!folder) throw folderNotFound();
  return folder;
};

/** POST /api/documents/folders: a folder, at the top or in another. */
export async function createFolder(input: { name: string; parent_uuid?: string | null | undefined }): Promise<DocumentFolder> {
  await lockFolderTree();
  const parentId = await folderIdOf(input.parent_uuid);
  if (parentId !== null && (await ancestry(parentId)).length >= DOCUMENT_FOLDER_MAX_DEPTH) throw tooDeep();
  const row = await namedOnce(input.name, () =>
    getDb().insertInto('document_folders').values({ name: input.name, parent_id: parentId }).returning('id').executeTakeFirstOrThrow()
  );
  return folderAnswer(row.id);
}

/** PATCH /api/documents/folders/:uuid: renamed, or moved (never into itself or a folder under it). */
export async function updateFolder(uuid: string, input: { name?: string | undefined; parent_uuid?: string | null | undefined }): Promise<DocumentFolder> {
  await lockFolderTree();
  const folder = await folderByUuid(uuid);
  let parentId = folder.parent_id;
  if (input.parent_uuid !== undefined) {
    parentId = await folderIdOf(input.parent_uuid);
    if (parentId !== null) {
      const above = await ancestry(parentId);
      if (above.includes(folder.id)) {
        throw new DocumentLibraryError(400, 'FOLDER_CYCLE', 'A folder can’t go inside itself, or inside a folder in it.');
      }
      if (above.length + 1 + (await heightBelow(folder.id)) > DOCUMENT_FOLDER_MAX_DEPTH) throw tooDeep();
    }
  }
  const name = input.name ?? folder.name;
  await namedOnce(name, () => getDb().updateTable('document_folders').set({ name, parent_id: parentId }).where('id', '=', folder.id).execute());
  return folderAnswer(folder.id);
}

/**
 * DELETE /api/documents/folders/:uuid: the folder, its documents and its folders moved up into its
 * parent first (the top for a top folder). A folder moved up whose name is taken there is refused,
 * nothing changed.
 */
export async function deleteFolder(uuid: string): Promise<{ uuid: string; moved_documents: number; moved_folders: number }> {
  await lockFolderTree();
  const folder = await folderByUuid(uuid);
  const documents = await getDb().updateTable('attachments').set({ folder_id: folder.parent_id }).where('folder_id', '=', folder.id).executeTakeFirst();
  const children = await getDb().selectFrom('document_folders').select(['id', 'name']).where('parent_id', '=', folder.id).execute();
  for (const child of children) {
    await namedOnce(child.name, () => getDb().updateTable('document_folders').set({ parent_id: folder.parent_id }).where('id', '=', child.id).execute());
  }
  await getDb().deleteFrom('document_folders').where('id', '=', folder.id).execute();
  logger.info({ folderId: folder.id, documents: Number(documents.numUpdatedRows), folders: children.length }, 'Document folder deleted');
  return { uuid: folder.uuid, moved_documents: Number(documents.numUpdatedRows), moved_folders: children.length };
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/** The id of the record of `kind` that `uuid` names, or null; on the caller's transaction. */
export async function recordIdOf(kind: DocumentRecordKind, uuid: string): Promise<number | null> {
  const row = await getDb().selectFrom(OWNER_TABLES[KIND_FIELDS[kind]]).select('id').where('uuid', '=', uuid).executeTakeFirst();
  return row?.id ?? null;
}

const recordNotFound = (kind: DocumentRecordKind) =>
  new DocumentLibraryError(404, 'RECORD_NOT_FOUND', `That ${kind.replace('_', ' ')} isn’t there any more. Reload the page and try again.`);

/** The documents a query asks for: their table alone, filtered on its own columns and on links by id. */
async function filteredDocuments(query: DocumentListQuery) {
  let q = getDb().selectFrom('attachments as a');
  if (query.folder === 'none') q = q.where('a.folder_id', 'is', null);
  else if (query.folder !== undefined) q = q.where('a.folder_id', 'in', getDb().selectFrom('document_folders').select('id').where('uuid', '=', query.folder));
  if (query.search !== undefined && query.search.trim() !== '') {
    const pattern = containsPattern(query.search.trim());
    q = q.where((eb) => eb.or([eb('a.name', 'ilike', pattern), eb('a.original_filename', 'ilike', pattern)]));
  }
  if (query.linked !== undefined) {
    q = q.where((eb) => {
      const linked = eb.exists(eb.selectFrom('attachment_links as l').whereRef('l.attachment_id', '=', 'a.id').select('l.id'));
      return query.linked ? linked : eb.not(linked);
    });
  }
  if (query.kind !== undefined) {
    const field: OwnerField = KIND_FIELDS[query.kind];
    if (query.record !== undefined) {
      const id = (await recordIdOf(query.kind, query.record)) ?? -1;
      q = q.where('a.id', 'in', getDb().selectFrom('attachment_links').select('attachment_id').where(field, '=', id));
    } else {
      q = q.where('a.id', 'in', getDb().selectFrom('attachment_links').select('attachment_id').where(field, 'is not', null));
    }
  }
  return q;
}

/** The records each of `ids` is on, with each record's name: one query per kind of record. */
async function linksOf(ids: readonly number[]): Promise<Map<number, DocumentLink[]>> {
  const links = new Map<number, DocumentLink[]>();
  if (ids.length === 0) return links;
  const add = (rows: readonly { attachment_id: number; record_uuid: string; label: string | null }[], kind: DocumentRecordKind) => {
    for (const row of rows) {
      const list = links.get(row.attachment_id) ?? [];
      list.push({ kind, record_uuid: row.record_uuid, label: row.label ?? '' });
      links.set(row.attachment_id, list);
    }
  };
  const db = getDb();
  const idList = [...ids];
  // One at a time: they share the request's connection.
  const transactions = await sql<{ attachment_id: number; record_uuid: string; label: string }>`
      SELECT l.attachment_id, t.uuid AS record_uuid,
             concat_ws(' · ', t.transaction_date::text, coalesce(nullif(t.description, ''), 'Transaction'), t.amount::text) AS label
        FROM attachment_links l JOIN transactions t ON t.id = l.transaction_id
       WHERE l.attachment_id = ANY(${idList}::int[]) ORDER BY l.id`.execute(db);
  const accounts = await sql<{ attachment_id: number; record_uuid: string; label: string }>`
      SELECT l.attachment_id, x.uuid AS record_uuid, x.name AS label
        FROM attachment_links l JOIN accounts x ON x.id = l.account_id
       WHERE l.attachment_id = ANY(${idList}::int[]) ORDER BY l.id`.execute(db);
  const paychecks = await sql<{ attachment_id: number; record_uuid: string; label: string }>`
      SELECT l.attachment_id, p.uuid AS record_uuid, concat_ws(' · ', p.pay_date::text, e.name, hp.name) AS label
        FROM attachment_links l JOIN paychecks p ON p.id = l.paycheck_id
        JOIN employers e ON e.id = p.employer_id
        LEFT JOIN household_people hp ON hp.id = p.person_id
       WHERE l.attachment_id = ANY(${idList}::int[]) ORDER BY l.id`.execute(db);
  const w2s = await sql<{ attachment_id: number; record_uuid: string; label: string }>`
      SELECT l.attachment_id, w.uuid AS record_uuid, concat_ws(' · ', 'W-2 ' || w.tax_year::text, e.name, hp.name) AS label
        FROM attachment_links l JOIN w2s w ON w.id = l.w2_id
        JOIN employers e ON e.id = w.employer_id
        LEFT JOIN household_people hp ON hp.id = w.person_id
       WHERE l.attachment_id = ANY(${idList}::int[]) ORDER BY l.id`.execute(db);
  const budgetItems = await sql<{ attachment_id: number; record_uuid: string; label: string }>`
      SELECT l.attachment_id, x.uuid AS record_uuid, x.name AS label
        FROM attachment_links l JOIN budget_items x ON x.id = l.budget_item_id
       WHERE l.attachment_id = ANY(${idList}::int[]) ORDER BY l.id`.execute(db);
  const merchants = await sql<{ attachment_id: number; record_uuid: string; label: string }>`
      SELECT l.attachment_id, x.uuid AS record_uuid, x.name AS label
        FROM attachment_links l JOIN merchants x ON x.id = l.merchant_id
       WHERE l.attachment_id = ANY(${idList}::int[]) ORDER BY l.id`.execute(db);
  const goals = await sql<{ attachment_id: number; record_uuid: string; label: string }>`
      SELECT l.attachment_id, x.uuid AS record_uuid, x.name AS label
        FROM attachment_links l JOIN goals x ON x.id = l.goal_id
       WHERE l.attachment_id = ANY(${idList}::int[]) ORDER BY l.id`.execute(db);
  const holdingEvents = await sql<{ attachment_id: number; record_uuid: string; label: string }>`
      SELECT l.attachment_id, h.uuid AS record_uuid, concat_ws(' · ', h.event_date::text, h.event_type) AS label
        FROM attachment_links l JOIN holding_events h ON h.id = l.holding_event_id
       WHERE l.attachment_id = ANY(${idList}::int[]) ORDER BY l.id`.execute(db);
  add(transactions.rows, 'transaction');
  add(accounts.rows, 'account');
  add(paychecks.rows, 'paycheck');
  add(w2s.rows, 'w2');
  add(budgetItems.rows, 'budget_item');
  add(merchants.rows, 'merchant');
  add(goals.rows, 'goal');
  add(holdingEvents.rows, 'holding_event');
  return links;
}

const DOCUMENT_COLUMNS = [
  'a.id', 'a.uuid', 'a.name', 'a.original_filename', 'a.file_extension', 'a.file_size', 'a.mime_type', 'a.date_uploaded', 'a.notes', 'a.created_at',
] as const;

/** The documents `ids` names, in that order, as the answers carry them. */
async function documentsByIds(ids: readonly number[]): Promise<DocumentResponse[]> {
  if (ids.length === 0) return [];
  const rows = await getDb()
    .selectFrom('attachments as a')
    .leftJoin('document_folders as f', 'f.id', 'a.folder_id')
    .select([...DOCUMENT_COLUMNS, 'f.uuid as folder_uuid'])
    .where('a.id', 'in', [...ids])
    .execute();
  const links = await linksOf(ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    const { id: _id, ...document } = attachmentAnswer(row);
    return [{ ...document, links: links.get(id) ?? [] }];
  });
}

/** GET /api/documents: a page of the documents the query asks for, newest first. */
export async function listDocuments(query: DocumentListQuery): Promise<DocumentListResponse> {
  const count = await (await filteredDocuments(query)).select(sql<number>`count(*)::int`.as('total')).executeTakeFirst();
  const page = await (await filteredDocuments(query))
    .select('a.id')
    .orderBy('a.created_at', 'desc')
    .orderBy('a.id', 'desc')
    .limit(query.limit)
    .offset((query.page - 1) * query.limit)
    .execute();
  return { documents: await documentsByIds(page.map((row) => row.id)), total: count?.total ?? 0, page: query.page, limit: query.limit };
}

async function documentIdOf(uuid: string): Promise<number> {
  const row = await getDb().selectFrom('attachments').select('id').where('uuid', '=', uuid).executeTakeFirst();
  if (!row) throw documentNotFound();
  return row.id;
}

/** GET /api/documents/:uuid: one document, its folder and the records it is on. */
export async function getDocument(uuid: string): Promise<DocumentResponse> {
  const [document] = await documentsByIds([await documentIdOf(uuid)]);
  if (!document) throw documentNotFound();
  return document;
}

/** The documents `uuids` names (in the order given), for an upload's answer. */
export async function documentsByUuids(uuids: readonly string[]): Promise<DocumentResponse[]> {
  if (uuids.length === 0) return [];
  const rows = await getDb().selectFrom('attachments').select(['id', 'uuid']).where('uuid', 'in', [...uuids]).execute();
  const byUuid = new Map(rows.map((row) => [row.uuid, row.id]));
  return documentsByIds(uuids.flatMap((uuid) => byUuid.get(uuid) ?? []));
}

/** PATCH /api/documents/:uuid: its name, notes or folder. */
export async function updateDocument(
  uuid: string,
  input: { name?: string | undefined; notes?: string | null | undefined; folder_uuid?: string | null | undefined }
): Promise<DocumentResponse> {
  const id = await documentIdOf(uuid);
  const changes: { name?: string; notes?: string | null; folder_id?: number | null } = {};
  if (input.name !== undefined) changes.name = input.name;
  if (input.notes !== undefined) changes.notes = input.notes;
  if (input.folder_uuid !== undefined) changes.folder_id = await folderIdOf(input.folder_uuid);
  await getDb().updateTable('attachments').set(changes).where('id', '=', id).execute();
  return getDocument(uuid);
}

// ---------------------------------------------------------------------------
// Adding documents (files: transactions of their own, as AttachmentService's)
// ---------------------------------------------------------------------------

const attachments = new AttachmentService();

/**
 * The folder an upload names, checked in ledger `tenantId` before a byte of it is written: a 404
 * for one that isn't the ledger's. Null (the top) and undefined (the default) need no check.
 */
export async function checkUploadFolder(tenantId: number, folderUuid: string | null | undefined): Promise<void> {
  if (typeof folderUuid === 'string') await withTenant(tenantId, () => folderByUuid(folderUuid));
}

/**
 * POST /api/documents/upload: files an upload has written and checked, added to the library of
 * ledger `tenantId` in the folder named (the top for none), on no record. Answered as documents.
 */
export async function addLibraryFiles(
  tenantId: number,
  files: readonly CheckedFile[],
  fields: { name: string | null; notes: string | null; folderUuid: string | null | undefined }
): Promise<DocumentResponse[]> {
  const created = await attachments.create(tenantId, files, {}, { ...fields, folderUuid: fields.folderUuid ?? null, billDate: null });
  return withTenant(tenantId, () => documentsByUuids(created.map((row) => row.uuid)));
}

/** POST /api/documents/base64: one document sent as base64 (an agent's), added to the library as {@link addLibraryFiles}. */
export async function addLibraryBase64(
  tenantId: number,
  body: { file_name: string; content_base64: string; notes?: string | null | undefined; folder_uuid?: string | null | undefined }
): Promise<DocumentResponse[]> {
  return withBase64Document(
    body,
    () => checkUploadFolder(tenantId, body.folder_uuid),
    (file) => addLibraryFiles(tenantId, [file], { name: null, notes: body.notes ?? null, folderUuid: body.folder_uuid })
  );
}

/** DELETE /api/documents/:uuid: the document, from every record it is on, and its file. */
export async function deleteDocument(tenantId: number, uuid: string): Promise<void> {
  await attachments.remove(tenantId, uuid);
}

/** POST /api/documents/move: the documents named into a folder (or the top). One not there is 404, nothing moved. */
export async function moveDocuments(input: { document_uuids: readonly string[]; folder_uuid: string | null }): Promise<{ moved: number }> {
  const folderId = await folderIdOf(input.folder_uuid);
  const uuids = [...new Set(input.document_uuids.map((u) => u.toLowerCase()))];
  const rows = await getDb().selectFrom('attachments').select('id').where('uuid', 'in', uuids).orderBy('id').forUpdate().execute();
  if (rows.length !== uuids.length) throw documentNotFound();
  await getDb().updateTable('attachments').set({ folder_id: folderId }).where('id', 'in', rows.map((row) => row.id)).execute();
  return { moved: rows.length };
}

/**
 * POST /api/documents/:uuid/links: the document put on a record (once: putting it on again changes
 * nothing). A record that isn't this ledger's is 404.
 */
export async function linkDocument(uuid: string, input: { kind: DocumentRecordKind; record_uuid: string }): Promise<DocumentResponse> {
  const id = await documentIdOf(uuid);
  const recordId = await recordIdOf(input.kind, input.record_uuid);
  if (recordId === null) throw recordNotFound(input.kind);
  const field = KIND_FIELDS[input.kind];
  const there = await getDb().selectFrom('attachment_links').select('id').where('attachment_id', '=', id).where(field, '=', recordId).executeTakeFirst();
  if (!there) {
    try {
      await getDb().insertInto('attachment_links').values({ attachment_id: id, [field]: recordId }).execute();
    } catch (err) {
      // Deleted meanwhile (its delete committed while this waited for the key check).
      if (violates(err, 'foreignKey')) throw recordNotFound(input.kind);
      throw err;
    }
  }
  return getDocument(uuid);
}

/**
 * DELETE /api/documents/:uuid/links/:recordUuid: the document taken off the record `recordUuid`
 * names, whichever kind it is (it stays in the library, and on its other records). Off it already
 * is no change.
 */
export async function unlinkDocument(uuid: string, recordUuid: string): Promise<DocumentResponse> {
  const id = await documentIdOf(uuid);
  const link = (await linksOf([id])).get(id)?.find((candidate) => candidate.record_uuid === recordUuid.toLowerCase());
  if (link) {
    const recordId = await recordIdOf(link.kind, link.record_uuid);
    if (recordId !== null) {
      await getDb().deleteFrom('attachment_links').where('attachment_id', '=', id).where(KIND_FIELDS[link.kind], '=', recordId).execute();
    }
  }
  return getDocument(uuid);
}

// ---------------------------------------------------------------------------
// Reading a document (an agent's)
// ---------------------------------------------------------------------------

/** The most text a read answers: a long statement's first pages. */
const MAX_TEXT_CHARS = 100_000;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg']);

/**
 * GET /api/documents/:uuid/content: what an agent can read of a document. A PDF's text, page by
 * page (at most MAX_TEXT_CHARS); a picture's bytes, base64; anything else (an Office file, a PDF
 * with no text in it, a scan) unreadable.
 */
export async function documentContent(uuid: string): Promise<DocumentContentResponse> {
  const row = await getDb().selectFrom('attachments').select(['uuid', 'name', 'mime_type', 'safe_filename', 'file_extension']).where('uuid', '=', uuid).executeTakeFirst();
  if (!row) throw documentNotFound();
  const file = row.safe_filename ? storedFilePath(row.safe_filename) : null;
  if (!file) throw documentNotFound();
  let bytes: Buffer;
  try {
    bytes = await readStoredFile(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new DocumentLibraryError(404, 'DOCUMENT_FILE_MISSING', 'The document’s file is missing.');
    throw err;
  }
  const base = { uuid: row.uuid, name: row.name, mime_type: row.mime_type };
  const extension = (row.file_extension ? `.${row.file_extension}` : path.extname(row.safe_filename)).toLowerCase();
  if (row.mime_type !== null && IMAGE_TYPES.has(row.mime_type)) return { ...base, readable: true, content_base64: bytes.toString('base64') };
  if (extension === '.pdf') {
    const read = await pdfText(bytes);
    if (read === null || read.text.trim() === '') return { ...base, readable: false };
    const truncated = read.text.length > MAX_TEXT_CHARS;
    return { ...base, readable: true, text: truncated ? read.text.slice(0, MAX_TEXT_CHARS) : read.text, pages: read.pages, truncated };
  }
  return { ...base, readable: false };
}
