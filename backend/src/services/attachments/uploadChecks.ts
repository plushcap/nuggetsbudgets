import path from 'path';
import { randomUUID } from 'crypto';
import { promises as fsp } from 'fs';
import { isUuid } from '@nuggets/shared';
import { UploadRejectedError } from '../../utils/imageUpload.js';
import { sanitizeImage, sniffFileType, SNIFF_BYTES, type SniffedType } from '../../utils/uploadSafety.js';
import type { CheckedFile } from './AttachmentService.js';

/**
 * What an attachment's file may be, and the check its bytes get before a row names it: the
 * attachment upload's (routes/attachments.ts), and a paycheck's documents (routes/paychecks.ts,
 * as a form or as base64).
 */

export const ALLOWED_EXTENSIONS = ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.xls', '.xlsx'];

// What each allowed extension's bytes must be, and the type stored
// for it: the extension and the browser's MIME type are the uploader's word, the first
// bytes aren't. Office formats are a ZIP (.docx, .xlsx) or an OLE2 file (.doc, .xls).
const EXTENSION_TYPES: Record<string, { sniffed: SniffedType; mimeType: string }> = {
  '.pdf': { sniffed: 'application/pdf', mimeType: 'application/pdf' },
  '.png': { sniffed: 'image/png', mimeType: 'image/png' },
  '.jpg': { sniffed: 'image/jpeg', mimeType: 'image/jpeg' },
  '.jpeg': { sniffed: 'image/jpeg', mimeType: 'image/jpeg' },
  '.docx': { sniffed: 'application/zip', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  '.xlsx': { sniffed: 'application/zip', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  '.doc': { sniffed: 'application/x-ole-storage', mimeType: 'application/msword' },
  '.xls': { sniffed: 'application/x-ole-storage', mimeType: 'application/vnd.ms-excel' },
};

/**
 * multer's limits: 10 files of up to 5 MB, and the few fields the form has. Without the
 * count limits one request could carry thousands of 5 MB files onto the uploads volume.
 * Over a limit is a 400 UPLOAD_REJECTED (413 for a file too large), by answerError.
 */
export const ATTACHMENT_UPLOAD_LIMITS = {
  fileSize: 5 * 1024 * 1024,
  files: 10,
  fields: 20,
  parts: 30,
  fieldSize: 64 * 1024,
} as const;

/** An upload form's text field (a name, notes), trimmed; blank or missing is none. */
export const formText = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** An upload's answer when none of its files was of a kind it takes (multer's fileFilter left them out). */
export const NO_VALID_FILES = 'No valid files uploaded (allowed: PDF, DOC, DOCX, JPG, PNG, XLS, XLSX; max 5MB)';

/** An upload's files, each checked ({@link checkUploadedFile}) in turn, before any row names one. */
export async function checkUploadedFiles(files: readonly { path: string; originalname: string; size: number }[]): Promise<CheckedFile[]> {
  const checked: CheckedFile[] = [];
  for (const file of files) checked.push({ path: file.path, originalname: file.originalname, ...(await checkUploadedFile(file)) });
  return checked;
}

/**
 * Check a file's bytes (written at `file.path`) against its name's extension, and strip an
 * image's metadata in place. Returns the type to store and the size on disk, or throws
 * UploadRejectedError.
 */
export async function checkUploadedFile(file: { path: string; originalname: string; size: number }): Promise<{ mimeType: string; size: number }> {
  const expected = EXTENSION_TYPES[path.extname(file.originalname).toLowerCase()];
  const handle = await fsp.open(file.path, 'r');
  let head: Buffer;
  try {
    const buffer = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, SNIFF_BYTES, 0);
    head = buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  if (!expected || sniffFileType(head) !== expected.sniffed) {
    throw new UploadRejectedError(`“${path.basename(file.originalname)}” isn’t the kind of file its name says it is.`);
  }
  if (expected.sniffed === 'image/jpeg' || expected.sniffed === 'image/png') {
    const image = sanitizeImage(await fsp.readFile(file.path));
    await fsp.writeFile(file.path, image.data);
    return { mimeType: expected.mimeType, size: image.data.length };
  }
  return { mimeType: expected.mimeType, size: file.size };
}

const TEMPORARY_PREFIX = 'temp_';

/**
 * An uploaded file's temporary name in the uploads directory, until its row gives it the real
 * one: 'temp_', a new uuid, '_', the name sent. That name is the uploader's: any directory part
 * and unsafe characters go, so it can't leave the directory.
 */
export const temporaryUploadName = (originalname: string): string =>
  `${TEMPORARY_PREFIX}${randomUUID()}_${path.basename(String(originalname)).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100)}`;

/** Whether `name` is an upload's temporary name ({@link temporaryUploadName}), or a stored file's while it is written. */
export const isTemporaryUploadName = (name: string): boolean => name.startsWith(TEMPORARY_PREFIX);

/**
 * A name the attachment code gives a file in the uploads directory: a stored file's
 * safe_filename (the row's uuid, '_', its name made safe: generate_safe_filename) or an
 * upload's before it has one ({@link temporaryUploadName}). Nothing else there is an
 * attachment's (the old `<kind>-images` folders, a file someone put there).
 */
export function isAttachmentFileName(name: string): boolean {
  const rest = name.startsWith(TEMPORARY_PREFIX) ? name.slice(TEMPORARY_PREFIX.length) : name;
  return rest[36] === '_' && isUuid(rest.slice(0, 36));
}

/** An upload's status: 201 when it added a document, 200 when the library had every file already. */
export const uploadStatus = (documents: readonly { already_in_library: boolean }[]): 200 | 201 => (documents.every((document) => document.already_in_library) ? 200 : 201);
