import { z } from 'zod';
import { dayText, instant, nullableDayText, nullableInstant, responseCount } from './responses.js';

/**
 * An attachment as the API answers it: the fields every attachment answer has,
 * and those only an upload's carries (the row's id and its stored file name), optional here. It is
 * a document of the library (documents.ts), which can be on other records too. file_size is a bigint, which pg sends as text, read as a number.
 */
export const attachmentResponseSchema = z.object({
  uuid: z.uuid(),
  name: z.string(),
  original_filename: z.string(),
  safe_filename: z.string(),
  file_extension: z.string(),
  file_size: responseCount.nullable(),
  mime_type: z.string().nullable(),
  date_uploaded: nullableInstant,
  bill_date: nullableDayText,
  notes: z.string().nullable(),
  attachment_type: z.string().nullable(),
  created_at: instant,
  /** The document's folder in the library (none: the library's top). */
  folder_uuid: z.uuid().nullable().optional(),
  // An upload's answer: the rest of the row.
  id: z.number().int().optional(),
  file_name: z.string().optional(),
});
export type AttachmentResponse = z.infer<typeof attachmentResponseSchema>;

/**
 * Where a record's upload goes when it names no folder: `folder_uuid` (null: the library's top), or,
 * for a record that gets a folder of its own and has none yet, the one the upload makes there,
 * `new_folder_name` (a path, "2026 › W2s", when it makes two). `by_file_name`: in there, each file
 * goes in the folder of its kind, which its name says (a tax year's: taxDocumentFolder).
 */
export const uploadFolderResponseSchema = z.object({
  folder_uuid: z.uuid().nullable(),
  new_folder_name: z.string().nullable(),
  by_file_name: z.boolean().optional(),
});
export type UploadFolderResponse = z.infer<typeof uploadFolderResponseSchema>;

/** A transaction a budget item's document is on: its day, and what the pages call it (its merchant, else its description; none for neither). */
export const documentTransactionSchema = z.object({
  uuid: z.uuid(),
  transaction_date: dayText,
  name: z.string().nullable(),
});
export type DocumentTransaction = z.infer<typeof documentTransactionSchema>;

/**
 * A document in a record's list. A budget item's list is a history: it has the documents on the
 * item and those on the transactions filed under it, each once, with the three fields here;
 * another record's leaves them out.
 */
export const recordAttachmentResponseSchema = attachmentResponseSchema.extend({
  /** The day it is listed by: its latest transaction's, else its bill's, else the day it was uploaded. */
  day: dayText.optional(),
  /** Whether it is on the item itself; false for one only on the item's transactions. */
  on_record: z.boolean().default(true),
  /** The item's transactions it is on, latest first (a split's receipt is on the transaction that was split). */
  transactions: z.array(documentTransactionSchema).default([]),
});
export type RecordAttachmentResponse = z.infer<typeof recordAttachmentResponseSchema>;
/** As the server sends one. */
export type RecordAttachmentAnswer = z.input<typeof recordAttachmentResponseSchema>;

/** GET /api/transactions/:uuid/attachments and the other records': the record's documents, newest first, and where its next upload goes. */
export const attachmentListResponseSchema = z.object({ attachments: z.array(recordAttachmentResponseSchema), upload_folder: uploadFolderResponseSchema });
/** As the server sends it. */
export type AttachmentListAnswer = z.input<typeof attachmentListResponseSchema>;
export type AttachmentListResponse = z.infer<typeof attachmentListResponseSchema>;

/**
 * POST /api/attachments/upload and a record's …/attachments: an attachment for each file sent, in
 * order, each the whole row. A file whose bytes a document of the library has already isn't stored
 * again: that document, in the folder it is in, is put on the record, with `already_in_library`.
 */
export const attachmentUploadResponseSchema = z.object({
  attachments: z.array(
    attachmentResponseSchema.required({
      id: true,
      file_name: true,
    }).extend({ already_in_library: z.boolean().default(false) })
  ),
});
export type AttachmentUploadResponse = z.infer<typeof attachmentUploadResponseSchema>;

/**
 * POST /api/paychecks/:uuid/attachments/base64 and /api/w2s/:uuid/attachments/base64: a record's
 * document for a client that can't send a form (an agent's tool). Blank notes are none, as a
 * form's are.
 */
export const documentBase64Schema = z.object({
  file_name: z.string().trim().min(1).max(255),
  /** The file's bytes, base64; at most the upload limit once decoded (the server checks). */
  content_base64: z.string().min(1).max(7_000_000),
  notes: z
    .string()
    .trim()
    .max(1000, 'Notes must be 1000 characters or fewer.')
    .transform((text) => (text === '' ? null : text))
    .nullable()
    .optional(),
  /** The folder it goes in; left out, the record's default folder. */
  folder_uuid: z.uuid().nullable().optional(),
});
export type DocumentBase64Body = z.infer<typeof documentBase64Schema>;

/** DELETE /api/attachments/:uuid and /api/documents/:uuid: the document deleted, from every record. */
export const attachmentDeletedResponseSchema = z.object({ message: z.string(), uuid: z.uuid() });
