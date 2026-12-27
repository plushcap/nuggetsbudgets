import path from 'path';
import { promises as fsp } from 'fs';
import { sql } from 'kysely';
import { getDb, withTenant } from '../../db/withTenant.js';
import { DomainError, defaultErrorCode } from '../domainErrors.js';
import { errorCode, violates } from '../../utils/errors.js';
import { UPLOAD_DIR } from '../../utils/uploadDir.js';
import { readStoredFile, writeStoredFile } from './fileEncryption.js';
import { contentSha256, documentWithContent, hashDocumentsOfSizes, lockContents } from './duplicates.js';
import { linkTo } from './links.js';
import { defaultUploadFolder } from './recordFolders.js';
import type { DocumentRecordKind } from '@nuggets/shared';

/**
 * The ledger's documents (the library: services/attachments/library.ts): files, each in a folder or
 * none, on any number of records (attachment_links: transactions, accounts, budget items,
 * merchants, holding events, paychecks, W-2s, goals, loans, stock grants and their vests).
 * The rows are tenant-scoped (RLS): every statement runs on getDb(), under the ledger. The
 * bytes live flat in the uploads directory, named by the row's database-generated
 * safe_filename (`<uuid>_<sanitized-original>`), encrypted (fileEncryption.ts): they are
 * written with writeStoredFile and read with readStoredFile, never directly.
 *
 * A file is a write outside the database, so what changes one runs its own short
 * transaction (withTenant), and changes the file by its outcome: an upload moves its
 * files to their names inside the transaction and removes them if it then rolls back (a later
 * file's insert failed, or the commit); a delete removes the file once the row's delete has
 * committed. A crash in between leaves at worst a file no row names, never a row naming a
 * file that is gone. That file, and one a row deleted with what it hangs off (ON DELETE
 * CASCADE) named, the daily retention job removes (purgeOrphanAttachmentFiles).
 */

/** Where the files are: the uploads directory, which backups include (utils/uploadDir.ts). */
export { UPLOAD_DIR };

/**
 * The file an attachment's `safe_filename` names, inside UPLOAD_DIR, or null for a name that
 * would resolve outside it. The database generates the name and sanitises it to
 * [a-zA-Z0-9._-] (no path separators); every read and delete checks the resolved path
 * anyway, against any future change to that generation.
 */
export function storedFilePath(safeFilename: string, uploadDir: string = UPLOAD_DIR): string | null {
  const root = path.resolve(uploadDir);
  const resolved = path.resolve(root, safeFilename);
  return resolved.startsWith(root + path.sep) ? resolved : null;
}

/** An attachment request refused: answered with its status, `{ error, code, message }`. */
export class AttachmentError extends DomainError {
  constructor(status: 400 | 404, message: string) {
    super(status, defaultErrorCode(status), message);
  }
}

const attachmentNotFound = () => new AttachmentError(404, 'Attachment not found');

/** attachments.name: varchar(255). */
const NAME_MAX_CHARS = 255;
/**
 * The file's name on disk, safe_filename: the row's uuid, '_', and the file's name made safe
 * (generate_safe_filename), all ASCII. A file system holds a name of 255 bytes at most (the
 * column, and original_filename, hold 500).
 */
const SAFE_NAME_MAX_CHARS = 255;
const SAFE_NAME_PREFIX_CHARS = 37;
/** attachments.original_filename: varchar(500). */
const FILE_NAME_MAX_CHARS = 500;

/** Characters as Postgres counts them for a varchar: code points. */
const charCount = (text: string) => [...text].length;

/**
 * Refuses (400) an attachment whose name (the one sent, else its file's) its row can't hold, or
 * whose file's name its file can't be stored under: the insert failed on the first, 22001,
 * and the rename on the second, ENAMETOOLONG, each a 500. The file's name made safe is what
 * generate_safe_filename makes of it (each character but [a-zA-Z0-9._-] an underscore, then a run
 * of them one).
 */
function refuseNamesTooLong(name: string, fileName: string): void {
  if (charCount(name) > NAME_MAX_CHARS) {
    throw new AttachmentError(400, `An attachment's name can be at most ${NAME_MAX_CHARS} characters.`);
  }
  const safe = fileName.replace(/[^a-zA-Z0-9._-]/gu, '_').replace(/_+/g, '_');
  // The file's own name is kept too, whole (one over 500 characters whose safe name
  // collapses to a short one failed that insert, a 500).
  if (charCount(fileName) > FILE_NAME_MAX_CHARS || SAFE_NAME_PREFIX_CHARS + safe.length > SAFE_NAME_MAX_CHARS) {
    throw new AttachmentError(400, 'The file\'s name is too long. Rename the file and upload it again.');
  }
}

/**
 * The entity an attachment hangs off. Each is a column of attachments (a multi-FK
 * "exclusive arc") and its parent table, which is checked under RLS so an attachment
 * can't point at another tenant's row.
 */
export const ENTITY_FIELDS = {
  transaction_id: 'transactions',
  budget_item_id: 'budget_items',
  merchant_id: 'merchants',
  holding_event_id: 'holding_events',
} as const;
export type EntityField = keyof typeof ENTITY_FIELDS;
export type EntityIds = Partial<Record<EntityField, number>>;

/**
 * Every kind of record a document can be on: a column of attachment_links each, and its table
 * (checked under RLS, so a document can't be put on another ledger's row). The upload form names
 * one of {@link ENTITY_FIELDS} by its id; a record's own routes name theirs in the path
 * (documents.ts), and the library's links by kind and uuid (library.ts).
 */
export const OWNER_TABLES = {
  ...ENTITY_FIELDS,
  paycheck_id: 'paychecks',
  w2_id: 'w2s',
  account_id: 'accounts',
  goal_id: 'goals',
  loan_id: 'loans',
  stock_grant_id: 'stock_grants',
  stock_vest_id: 'stock_vests',
  tax_filing_id: 'tax_filings',
} as const;
export type OwnerField = keyof typeof OWNER_TABLES;
export type OwnerIds = Partial<Record<OwnerField, number>>;

/** Each kind of record (DOCUMENT_RECORD_KINDS) and its attachment_links column. */
export const KIND_FIELDS: Readonly<Record<DocumentRecordKind, OwnerField>> = {
  transaction: 'transaction_id',
  account: 'account_id',
  paycheck: 'paycheck_id',
  w2: 'w2_id',
  budget_item: 'budget_item_id',
  merchant: 'merchant_id',
  goal: 'goal_id',
  loan: 'loan_id',
  holding_event: 'holding_event_id',
  stock_grant: 'stock_grant_id',
  stock_vest: 'stock_vest_id',
  tax_filing: 'tax_filing_id',
};
const FIELD_KINDS = Object.fromEntries(Object.entries(KIND_FIELDS).map(([kind, field]) => [field, kind])) as Record<OwnerField, DocumentRecordKind>;

/** A file the upload has checked, still at its temporary path. */
export interface CheckedFile {
  /** Where multer wrote it, inside UPLOAD_DIR. */
  path: string;
  originalname: string;
  mimeType: string;
  size: number;
}

const ATTACHMENT_COLUMNS = [
  'a.id', 'a.uuid', 'a.name', 'a.original_filename', 'a.safe_filename', 'a.file_extension',
  'a.file_size', 'a.mime_type', 'a.date_uploaded', 'a.bill_date', 'a.notes', 'a.file_name',
  'a.attachment_type', 'a.created_at',
] as const;

/**
 * Run `write`, an insert of a document in its folder, of links to the rows `entityIds` names or of a folder of one's own, checked a moment before:
 * one deleted meanwhile (a budget item delete holds its row FOR UPDATE, and the key check waits
 * for it) makes the database refuse the insert, and that is the row not being there: the 404
 * "Referenced … not found" the check answers; never a 500.
 */
async function ownersStillThere<T>(entityIds: OwnerIds, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (violates(err, 'foreignKey', 'attachments_folder_id_fkey')) throw new AttachmentError(404, 'Folder not found');
    const gone = (Object.keys(entityIds) as OwnerField[]).find((field) => violates(err, 'foreignKey', [`attachment_links_${field}_fkey`, `document_folders_${field}_fkey`]) || (field === 'stock_vest_id' && violates(err, 'foreignKey', 'document_folders_stock_grant_id_fkey')));
    if (gone === undefined) throw err;
    throw new AttachmentError(404, `Referenced ${gone.replace(/_id$/, '')} not found`);
  }
}

/** The id of the record of `kind` that `uuid` names, or null; on the caller's transaction (getDb(), under RLS). */
export async function recordIdOf(kind: DocumentRecordKind, uuid: string): Promise<number | null> {
  const row = await getDb().selectFrom(OWNER_TABLES[KIND_FIELDS[kind]]).select('id').where('uuid', '=', uuid).executeTakeFirst();
  return row?.id ?? null;
}

/** The first record an upload goes on, or null for the library alone. */
function firstRecord(entityIds: OwnerIds): { column: OwnerField; id: number } | null {
  const [first] = Object.entries(entityIds) as [OwnerField, number][];
  return first === undefined ? null : { column: first[0], id: first[1] };
}

/**
 * The folder an upload's documents go in, on the caller's transaction: the one `folderUuid` names
 * (404 when it isn't this ledger's), none for null, and when it is left out the default folder of
 * the first record they go on (recordFolders.ts, which may make it), for a file of this name.
 */
async function uploadFolder(folderUuid: string | null | undefined, entityIds: OwnerIds, fileName: string): Promise<{ id: number } | null> {
  if (folderUuid === null) return null;
  if (folderUuid !== undefined) {
    const folder = await getDb().selectFrom('document_folders').select('id').where('uuid', '=', folderUuid).executeTakeFirst();
    if (!folder) throw new AttachmentError(404, 'Folder not found');
    return folder;
  }
  const first = firstRecord(entityIds);
  return first === null ? null : defaultUploadFolder(FIELD_KINDS[first.column], first.id, fileName);
}

/** An attachment's stored file, as {@link AttachmentService.storedFile} finds it. */
export interface StoredFile {
  uuid: string;
  name: string;
  mime_type: string | null;
  /** Its path inside UPLOAD_DIR. */
  path: string;
  /** Its extension, lower case with the dot: how it is served. */
  extension: string;
  downloadName: string;
}

export class AttachmentService {
  /**
   * Refuses (404 "Referenced … not found") an upload naming a row that isn't this ledger's:
   * the attachment would otherwise point at another tenant's row. Checked under RLS, on
   * getDb().
   */
  private async assertEntitiesExist(entityIds: OwnerIds): Promise<void> {
    for (const field of Object.keys(entityIds) as OwnerField[]) {
      const exists = await sql<{ present: boolean }>`SELECT EXISTS(SELECT 1 FROM ${sql.table(OWNER_TABLES[field])} WHERE id = ${entityIds[field]}) AS present`.execute(getDb());
      if (!exists.rows[0]?.present) throw new AttachmentError(404, `Referenced ${field.replace(/_id$/, '')} not found`);
    }
  }

  /**
   * {@link assertEntitiesExist} for ledger `tenantId`, in a short transaction of its own: what
   * an upload checks before any of its files is written, while the request's body is
   * still being read. {@link create} checks again as it inserts.
   */
  async checkEntities(tenantId: number, entityIds: OwnerIds): Promise<void> {
    await withTenant(tenantId, () => this.assertEntitiesExist(entityIds));
  }

  /**
   * Attaches `files` to the entity `entityIds` names in ledger `tenantId` (one or more of its
   * columns, checked again here under RLS), with the upload's `name` (each file's own name when
   * none), notes and bill date, in one transaction of its own. Each file is moved from its
   * temporary path to the name its row was given; if the transaction then rolls back (a later
   * file's insert failed, or the commit), the files moved go too, so no file is left that no
   * row names. A file whose bytes the ledger has already isn't stored: the document it has goes on
   * the records, where it is filed and under its own name, with the upload's notes and bill date
   * where it has none (duplicates.ts). Answers a row for each file, in
   * order, file_size a number, `already_in_library` saying which.
   */
  async create(
    tenantId: number,
    files: readonly CheckedFile[],
    entityIds: OwnerIds,
    fields: { name: string | null; notes: string | null; billDate: string | null; folderUuid?: string | null | undefined }
  ) {
    for (const file of files) refuseNamesTooLong(fields.name ?? file.originalname, file.originalname);
    const hashed: { file: CheckedFile; sha256: string }[] = [];
    for (const file of files) hashed.push({ file, sha256: contentSha256(await fsp.readFile(file.path)) });
    const moved: string[] = [];
    try {
      return await withTenant(tenantId, async () => {
        await this.assertEntitiesExist(entityIds);
        await lockContents(hashed.map(({ sha256 }) => sha256));
        await hashDocumentsOfSizes(files.map((file) => file.size), storedFilePath);
        const created = [];
        for (const { file, sha256 } of hashed) {
          const existing = await documentWithContent(sha256, firstRecord(entityIds), storedFilePath);
          if (existing !== null) {
            // What the upload says of it fills in what the document doesn't say; it replaces nothing.
            if (fields.notes !== null || fields.billDate !== null) {
              await getDb()
                .updateTable('attachments')
                .set({ notes: sql`COALESCE(notes, ${fields.notes}::text)`, bill_date: sql`COALESCE(bill_date, ${fields.billDate}::date)` })
                .where('id', '=', existing)
                .execute();
            }
            await this.putOn(existing, entityIds);
            created.push({ ...(await this.row(existing)), already_in_library: true });
            continue;
          }
          const folder = await ownersStillThere(entityIds, () => uploadFolder(fields.folderUuid, entityIds, file.originalname));
          // Inserted with empty safe_filename/file_extension/file_name so the
          // generate_safe_filename BEFORE-INSERT trigger derives them from the
          // uuid + original filename. tenant_id defaults to the RLS GUC.
          const row = await ownersStillThere(entityIds, () => getDb()
            .insertInto('attachments')
            .values({
              folder_id: folder?.id ?? null,
              name: fields.name ?? file.originalname,
              original_filename: file.originalname,
              safe_filename: '',
              file_extension: '',
              file_name: '',
              file_size: String(file.size),
              content_sha256: sha256,
              mime_type: file.mimeType,
              notes: fields.notes,
              bill_date: fields.billDate,
              attachment_type: 'document',
            })
            .returning(['id', 'safe_filename'])
            .executeTakeFirstOrThrow());
          await this.putOn(row.id, entityIds);

          // The file is stored, encrypted, under its final, database-derived name; the caller
          // removes the temporary one.
          const finalPath = path.join(UPLOAD_DIR, row.safe_filename);
          await writeStoredFile(finalPath, await fsp.readFile(file.path));
          moved.push(finalPath);
          created.push({ ...(await this.row(row.id)), already_in_library: false });
        }
        return created;
      });
    } catch (err) {
      await Promise.all(moved.map((file) => fsp.unlink(file).catch(() => undefined)));
      throw err;
    }
  }

  /** Puts attachment `id` on the rows `entityIds` names; on one already is no change. */
  private async putOn(id: number, entityIds: OwnerIds): Promise<void> {
    for (const [field, recordId] of Object.entries(entityIds) as [OwnerField, number][]) {
      await ownersStillThere(entityIds, () => linkTo(id, field, recordId));
    }
  }

  /** Attachment `id` as an upload answers it. */
  private async row(id: number) {
    const { file_size: size, ...row } = await getDb()
      .selectFrom('attachments as a')
      .leftJoin('document_folders as f', 'f.id', 'a.folder_id')
      .select(ATTACHMENT_COLUMNS)
      .select('f.uuid as folder_uuid')
      .where('a.id', '=', id)
      .executeTakeFirstOrThrow();
    return { ...row, file_size: size == null ? null : Number(size) };
  }

  /**
   * The stored file of the attachment `uuid` names, on the caller's transaction: RLS scopes the
   * lookup to the caller's ledger, so another ledger's attachment is not found.
   */
  async storedFile(uuid: string): Promise<StoredFile> {
    const row = await getDb()
      .selectFrom('attachments')
      .select(['uuid', 'name', 'mime_type', 'safe_filename', 'original_filename', 'file_extension'])
      .where('uuid', '=', uuid)
      .executeTakeFirst();
    if (!row || !row.safe_filename) throw attachmentNotFound();
    const resolved = storedFilePath(row.safe_filename);
    if (!resolved) throw new AttachmentError(400, 'Invalid attachment path');
    return {
      uuid: row.uuid,
      name: row.name,
      mime_type: row.mime_type,
      path: resolved,
      extension: (row.file_extension ? `.${row.file_extension}` : path.extname(row.safe_filename)).toLowerCase(),
      downloadName: row.original_filename || row.safe_filename,
    };
  }

  /**
   * The attachment `uuid` names in ledger `tenantId` and its bytes (decrypted): the row found in a
   * short transaction of its own, the file read after it has ended.
   */
  async file(tenantId: number, uuid: string): Promise<StoredFile & { bytes: Buffer }> {
    const stored = await withTenant(tenantId, () => this.storedFile(uuid));
    try {
      return { ...stored, bytes: await readStoredFile(stored.path) };
    } catch (err) {
      if (errorCode(err) === 'ENOENT') throw new AttachmentError(404, 'Attachment file missing');
      throw err;
    }
  }

  /**
   * Deletes the attachment `uuid` names in ledger `tenantId` (RLS scopes it to the ledger), in
   * a transaction of its own, then its file, best effort. The file goes only once the delete
   * has committed: removed inside the request's transaction, a rollback left the row
   * naming a file that was gone.
   */
  async remove(tenantId: number, uuid: string): Promise<void> {
    const deleted = await withTenant(tenantId, () =>
      getDb().deleteFrom('attachments').where('uuid', '=', uuid).returning(['safe_filename']).executeTakeFirst()
    );
    if (!deleted) throw attachmentNotFound();
    // A missing file shouldn't fail the request, nor a name outside UPLOAD_DIR (the row is
    // gone either way): only a file inside it is removed.
    const file = deleted.safe_filename ? storedFilePath(deleted.safe_filename) : null;
    if (file) await fsp.unlink(file).catch(() => undefined);
  }
}
