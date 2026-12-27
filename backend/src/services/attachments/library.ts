import { sql, type RawBuilder } from 'kysely';
import {
  DOCUMENT_FOLDER_DEFAULTS,
  DOCUMENT_FOLDER_MAX_DEPTH,
  type DocumentContentResponse,
  type DocumentFolder,
  type DocumentFolderListQuery,
  type DocumentFolderListResponse,
  type DocumentLink,
  type DocumentListQuery,
  type DocumentListResponse,
  type DocumentRecordKind,
  type DocumentResponse,
  type UploadedDocument,
  uniqueUuids,
} from '@nuggets/shared';
import { getDb, withTenant } from '../../db/withTenant.js';
import { violates } from '../../utils/errors.js';
import { containsPattern } from '../../utils/likePattern.js';
import { createLogger } from '../../utils/logger.js';
import { AttachmentService, KIND_FIELDS, OWNER_TABLES, recordIdOf, type CheckedFile, type OwnerField } from './AttachmentService.js';
import { attachmentAnswer, withBase64Document } from './documents.js';
import { DocumentLibraryError, ancestry, lockFolderTree, nextPlaceIn } from './folderTree.js';
import { linkTo } from './links.js';
import { pdfText } from './pdfText.js';
import { describeUploadFolder } from './recordFolders.js';

const logger = createLogger({ service: 'DocumentLibrary' });

/**
 * The documents library (routes/documents.ts, /api/documents): the ledger's folders, its documents
 * (every attachment) listed, filed and renamed, and put on records or taken off them. All on the
 * request's transaction (getDb()), under the ledger's RLS. A document's upload and its delete
 * change files, so they stay with AttachmentService, in transactions of their own.
 */

const folderNotFound = () => new DocumentLibraryError(404, 'FOLDER_NOT_FOUND', 'That folder isn’t there any more. Reload the page and try again.');
const documentNotFound = () => new DocumentLibraryError(404, 'DOCUMENT_NOT_FOUND', 'That document isn’t there any more. Reload the page and try again.');
const nameTaken = (name: string) =>
  new DocumentLibraryError(409, 'FOLDER_NAME_TAKEN', `There is a folder named “${name}” there already. Choose another name.`);

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

/**
 * The statement that seeds the active ledger's default folders, at the library's top, from
 * {@link documentFolderSeedParameter} ($1): what a new ledger and a test ledger run.
 */
export const DOCUMENT_FOLDERS_SEED_SQL = `
  INSERT INTO document_folders (name, default_key)
  SELECT name, key FROM jsonb_to_recordset($1::jsonb) AS x(name text, key text)`;

/** DOCUMENT_FOLDER_DEFAULTS as {@link DOCUMENT_FOLDERS_SEED_SQL}'s parameter. */
export const documentFolderSeedParameter = (): string => JSON.stringify(DOCUMENT_FOLDER_DEFAULTS);

/** The ids of the documents on the record `id` names by its attachment_links column. */
const documentsOn = (field: OwnerField, id: number) => getDb().selectFrom('attachment_links').select('attachment_id').where(field, '=', id);

/**
 * GET /api/documents/folders: every folder, with its documents' count, and the top's; for a record,
 * the counts are of its documents alone, and the answer says where its next upload goes.
 */
export async function listFolders({ kind, record }: Partial<DocumentFolderListQuery> = {}): Promise<DocumentFolderListResponse> {
  let on: { kind: DocumentRecordKind; id: number } | null = null;
  if (kind !== undefined && record !== undefined) {
    const id = await recordIdOf(kind, record);
    if (id === null) throw recordNotFound(kind);
    on = { kind, id };
  }
  let counted = getDb().selectFrom('attachments as a');
  if (on) counted = counted.where('a.id', 'in', documentsOn(KIND_FIELDS[on.kind], on.id));
  const folders = await getDb()
    .selectFrom('document_folders as f')
    .leftJoin('document_folders as p', 'p.id', 'f.parent_id')
    .select([
      'f.uuid',
      'p.uuid as parent_uuid',
      'f.name',
      'f.default_key',
      counted.whereRef('a.folder_id', '=', sql.ref('f.id')).select(sql<number>`count(*)::int`.as('n')).as('document_count'),
    ])
    .orderBy('f.sort_order')
    .orderBy('f.name')
    .orderBy('f.id')
    .execute();
  const counts = await counted
    .select([sql<number>`count(*)::int`.as('total'), sql<number>`(count(*) FILTER (WHERE a.folder_id IS NULL))::int`.as('unfiled')])
    .executeTakeFirstOrThrow();
  return {
    folders: folders.map((folder): DocumentFolder => ({ ...folder, document_count: folder.document_count ?? 0 })),
    unfiled: counts.unfiled,
    total: counts.total,
    ...(on && { upload_folder: await describeUploadFolder(on.kind, on.id) }),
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

/** A write filing documents in a folder found a moment ago: deleted meanwhile (its delete committed while this waited for the key check) is 404 too. */
async function intoFolder<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (err) {
    if (violates(err, 'foreignKey')) throw folderNotFound();
    throw err;
  }
}

/** The folder `uuid` names, or the top for null/undefined; a missing one is 404. */
async function folderIdOf(uuid: string | null | undefined): Promise<number | null> {
  return uuid == null ? null : (await folderByUuid(uuid)).id;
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

/** One folder, as {@link listFolders} answers it. */
async function folderAnswer(id: number): Promise<DocumentFolder> {
  const folder = await getDb()
    .selectFrom('document_folders as f')
    .leftJoin('document_folders as p', 'p.id', 'f.parent_id')
    .select([
      'f.uuid',
      'p.uuid as parent_uuid',
      'f.name',
      'f.default_key',
      (eb) => eb.selectFrom('attachments as a').whereRef('a.folder_id', '=', 'f.id').select(sql<number>`count(*)::int`.as('n')).as('document_count'),
    ])
    .where('f.id', '=', id)
    .executeTakeFirst();
  if (!folder) throw folderNotFound();
  return { ...folder, document_count: folder.document_count ?? 0 };
}

/** The folders in `parentId` (the top for null), in their order. */
async function folderIdsIn(parentId: number | null): Promise<number[]> {
  const rows = await getDb()
    .selectFrom('document_folders')
    .select('id')
    .where((eb) => (parentId === null ? eb('parent_id', 'is', null) : eb('parent_id', '=', parentId)))
    .orderBy('sort_order')
    .orderBy('name')
    .orderBy('id')
    .execute();
  return rows.map((row) => row.id);
}

/** The folders `ids` numbered 0, 1, 2, … in that order (only those whose place changes are written). */
async function numberInOrder(ids: readonly number[]): Promise<void> {
  if (ids.length === 0) return;
  await sql`
    UPDATE document_folders f SET sort_order = (o.place - 1)::int
      FROM unnest(${[...ids]}::int[]) WITH ORDINALITY AS o(id, place)
     WHERE f.id = o.id AND f.sort_order <> (o.place - 1)::int`.execute(getDb());
}

/** POST /api/documents/folders: a folder, at the top or in another. */
export async function createFolder(input: { name: string; parent_uuid?: string | null | undefined }): Promise<DocumentFolder> {
  await lockFolderTree();
  const parentId = await folderIdOf(input.parent_uuid);
  if (parentId !== null && (await ancestry(parentId)).length >= DOCUMENT_FOLDER_MAX_DEPTH) throw tooDeep();
  const row = await namedOnce(input.name, () =>
    getDb()
      .insertInto('document_folders')
      .values({ name: input.name, parent_id: parentId, sort_order: nextPlaceIn(parentId) })
      .returning('id')
      .executeTakeFirstOrThrow()
  );
  return folderAnswer(row.id);
}

/**
 * PATCH /api/documents/folders/:uuid: renamed, moved (never into itself or a folder under it), or put
 * at another place among the folders beside it: `position` (0 first; past the end is last), else
 * last when it moves to another parent.
 */
export async function updateFolder(
  uuid: string,
  input: { name?: string | undefined; parent_uuid?: string | null | undefined; position?: number | undefined }
): Promise<DocumentFolder> {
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
  if (parentId !== folder.parent_id || input.position !== undefined) {
    const others = (await folderIdsIn(parentId)).filter((id) => id !== folder.id);
    others.splice(Math.min(input.position ?? others.length, others.length), 0, folder.id);
    await numberInOrder(others);
  }
  return folderAnswer(folder.id);
}

/**
 * DELETE /api/documents/folders/:uuid: the folder, its documents and its folders moved up into its
 * parent first (the top for a top folder). A folder moved up whose name is taken there is refused,
 * nothing changed. With `onlyEmpty` (what a token may delete: an agent), only a folder with nothing in it, and never a
 * default one, which the app files uploads in.
 */
export async function deleteFolder(uuid: string, { onlyEmpty = false } = {}): Promise<{ uuid: string; moved_documents: number; moved_folders: number }> {
  await lockFolderTree();
  const folder = await folderByUuid(uuid);
  if (onlyEmpty) {
    if (folder.default_key !== null) throw new DocumentLibraryError(409, 'FOLDER_IS_DEFAULT', `The app files uploads in “${folder.name}”, so only a person can delete it, on the Documents page.`);
    // Held, so an upload into it under way is waited for, then counted.
    await getDb().selectFrom('document_folders').select('id').where('id', '=', folder.id).forUpdate().execute();
    const { rows } = await sql<{ used: boolean }>`
      SELECT EXISTS (SELECT 1 FROM attachments WHERE folder_id = ${folder.id}) OR EXISTS (SELECT 1 FROM document_folders WHERE parent_id = ${folder.id}) AS used`.execute(getDb());
    if (rows[0]?.used) throw new DocumentLibraryError(409, 'FOLDER_NOT_EMPTY', `“${folder.name}” has documents or folders in it. Move them first.`);
  }
  const documents = await getDb().updateTable('attachments').set({ folder_id: folder.parent_id }).where('folder_id', '=', folder.id).executeTakeFirst();
  const children = await getDb()
    .selectFrom('document_folders')
    .select(['id', 'name'])
    .where('parent_id', '=', folder.id)
    .orderBy('sort_order')
    .orderBy('name')
    .orderBy('id')
    .execute();
  for (const child of children) {
    // After the folders already there, in the order they had.
    await namedOnce(child.name, () =>
      getDb().updateTable('document_folders').set({ parent_id: folder.parent_id, sort_order: nextPlaceIn(folder.parent_id) }).where('id', '=', child.id).execute()
    );
  }
  await getDb().deleteFrom('document_folders').where('id', '=', folder.id).execute();
  logger.info({ folderId: folder.id, documents: Number(documents.numUpdatedRows), folders: children.length }, 'Document folder deleted');
  return { uuid: folder.uuid, moved_documents: Number(documents.numUpdatedRows), moved_folders: children.length };
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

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
      q = q.where('a.id', 'in', documentsOn(field, id));
    } else {
      q = q.where('a.id', 'in', getDb().selectFrom('attachment_links').select('attachment_id').where(field, 'is not', null));
    }
  }
  return q;
}

/** How the pages name a record of each kind: its name, else a few of its fields (`r` is the record, joined by its link). */
const LINK_LABELS: Readonly<Record<DocumentRecordKind, { joins?: RawBuilder<unknown>; label: RawBuilder<unknown> }>> = {
  transaction: { label: sql`concat_ws(' · ', r.transaction_date::text, coalesce(nullif(r.description, ''), 'Transaction'), r.amount::text)` },
  account: { label: sql`r.name` },
  paycheck: {
    joins: sql`JOIN employers e ON e.id = r.employer_id LEFT JOIN household_people hp ON hp.id = r.person_id`,
    label: sql`concat_ws(' · ', r.pay_date::text, e.name, hp.name)`,
  },
  w2: {
    joins: sql`JOIN employers e ON e.id = r.employer_id LEFT JOIN household_people hp ON hp.id = r.person_id`,
    label: sql`concat_ws(' · ', 'W-2 ' || r.tax_year::text, e.name, hp.name)`,
  },
  budget_item: { label: sql`r.name` },
  merchant: { label: sql`r.name` },
  goal: { label: sql`r.name` },
  loan: { label: sql`r.name` },
  holding_event: { label: sql`concat_ws(' · ', r.event_date::text, r.event_type)` },
  stock_grant: { joins: sql`JOIN securities s ON s.id = r.security_id`, label: sql`concat_ws(' · ', s.ticker || ' grant', r.grant_date::text, '#' || r.grant_number)` },
  stock_vest: { joins: sql`JOIN stock_grants g ON g.id = r.grant_id JOIN securities s ON s.id = g.security_id`, label: sql`concat_ws(' · ', s.ticker || ' vest', r.vest_date::text)` },
  tax_filing: { label: sql`r.tax_year::text || ' taxes'` },
};

interface LinkRow {
  attachment_id: number;
  kind: DocumentRecordKind;
  record_id: number;
  record_uuid: string;
  label: string | null;
}

/** The links of each of `ids`, with each record's name: one query, a branch per kind of record, in the order they were made. */
async function linkRows(ids: readonly number[]): Promise<LinkRow[]> {
  if (ids.length === 0) return [];
  const branches = (Object.keys(LINK_LABELS) as DocumentRecordKind[]).map((kind) => {
    const field = KIND_FIELDS[kind];
    const { joins, label } = LINK_LABELS[kind];
    return sql`SELECT l.id, l.attachment_id, ${kind}::text AS kind, r.id AS record_id, r.uuid AS record_uuid, ${label} AS label
                 FROM attachment_links l JOIN ${sql.table(OWNER_TABLES[field])} r ON r.id = ${sql.ref(`l.${field}`)} ${joins ?? sql``}
                WHERE l.attachment_id = ANY(${[...ids]}::int[])`;
  });
  const { rows } = await sql<LinkRow>`SELECT attachment_id, kind, record_id, record_uuid, label FROM (${sql.join(branches, sql` UNION ALL `)}) links ORDER BY id`.execute(getDb());
  return rows;
}

/** The records each of `ids` is on, as the answers name them. */
async function linksOf(ids: readonly number[]): Promise<Map<number, DocumentLink[]>> {
  const links = new Map<number, DocumentLink[]>();
  for (const row of await linkRows(ids)) {
    const list = links.get(row.attachment_id) ?? [];
    list.push({ kind: row.kind, record_uuid: row.record_uuid, label: row.label ?? '' });
    links.set(row.attachment_id, list);
  }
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
  const documents = await filteredDocuments(query);
  const count = await documents.select(sql<number>`count(*)::int`.as('total')).executeTakeFirst();
  const page = await documents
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
  await intoFolder(getDb().updateTable('attachments').set(changes).where('id', '=', id).execute());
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
 * ledger `tenantId` in the folder named (the top for none), on no record. Answered as documents, one
 * for each file; for a file the library has already, the one it has, where it is, `already_in_library`.
 */
export async function addLibraryFiles(
  tenantId: number,
  files: readonly CheckedFile[],
  fields: { name: string | null; notes: string | null; folderUuid: string | null | undefined }
): Promise<UploadedDocument[]> {
  const created = await attachments.create(tenantId, files, {}, { ...fields, folderUuid: fields.folderUuid ?? null, billDate: null });
  // One already there may be on records; it may also have been deleted since, and the rest still answer.
  const before = created.filter((row) => row.already_in_library).map((row) => row.id);
  const links = before.length === 0 ? new Map<number, DocumentLink[]>() : await withTenant(tenantId, () => linksOf(before));
  return created.map((row) => {
    const { uuid, name, original_filename, file_extension, file_size, mime_type, date_uploaded, notes, created_at, folder_uuid, already_in_library } = attachmentAnswer(row);
    return { uuid, name, original_filename, file_extension, file_size, mime_type, date_uploaded, notes, created_at, folder_uuid, links: links.get(row.id) ?? [], already_in_library };
  });
}

/** POST /api/documents/base64: one document sent as base64 (an agent's), added to the library as {@link addLibraryFiles}. */
export async function addLibraryBase64(
  tenantId: number,
  body: { file_name: string; content_base64: string; notes?: string | null | undefined; folder_uuid?: string | null | undefined }
): Promise<UploadedDocument[]> {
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
  const uuids = uniqueUuids(input.document_uuids);
  const rows = await getDb().selectFrom('attachments').select('id').where('uuid', 'in', uuids).orderBy('id').forUpdate().execute();
  if (rows.length !== uuids.length) throw documentNotFound();
  await intoFolder(getDb().updateTable('attachments').set({ folder_id: folderId }).where('id', 'in', rows.map((row) => row.id)).execute());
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
  try {
    await linkTo(id, KIND_FIELDS[input.kind], recordId);
  } catch (err) {
    // Deleted meanwhile (its delete committed while this waited for the key check).
    if (violates(err, 'foreignKey')) throw recordNotFound(input.kind);
    throw err;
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
  const link = (await linkRows([id])).find((candidate) => candidate.record_uuid === recordUuid.toLowerCase());
  if (link) await getDb().deleteFrom('attachment_links').where('attachment_id', '=', id).where(KIND_FIELDS[link.kind], '=', link.record_id).execute();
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
export async function documentContent(tenantId: number, uuid: string): Promise<DocumentContentResponse> {
  // The row in a short transaction; the file read and parsed (up to the parser's time limit) after it.
  const file = await attachments.file(tenantId, uuid);
  const base = { uuid: file.uuid, name: file.name, mime_type: file.mime_type };
  if (file.mime_type !== null && IMAGE_TYPES.has(file.mime_type)) return { ...base, readable: true, content_base64: file.bytes.toString('base64') };
  if (file.extension === '.pdf') {
    const read = await pdfText(file.bytes);
    if (read === null || read.text.trim() === '') return { ...base, readable: false };
    const truncated = read.text.length > MAX_TEXT_CHARS;
    return { ...base, readable: true, text: truncated ? read.text.slice(0, MAX_TEXT_CHARS) : read.text, pages: read.pages, truncated };
  }
  return { ...base, readable: false };
}
