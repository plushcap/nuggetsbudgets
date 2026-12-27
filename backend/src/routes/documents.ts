import type { NextFunction, Request, Response, Router } from 'express';
import { promises as fsp } from 'fs';
import { documentBase64Schema } from '@nuggets/shared';
import { validateBody } from '../middleware/validate.js';
import { requireWellFormedIds } from '../middleware/routeParams.js';
import { refuseNulFields } from '../middleware/nulText.js';
import { largeJsonBody } from '../middleware/largeJsonBody.js';
import { getCurrentTenantId } from '../context/requestContext.js';
import { tenantHandler, tenantNetworkHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { uploadFolderCheck } from './documentLibrary.js';
import type { createLogger } from '../utils/logger.js';
import { DomainError } from '../services/domainErrors.js';
import { NO_VALID_FILES, checkUploadedFiles, formText, uploadStatus } from '../services/attachments/uploadChecks.js';
import {
  attachBase64Document,
  attachDocumentFiles,
  documentRecordForUpload,
  documentUpload,
  listRecordDocuments,
  type DocumentRecord,
} from '../services/attachments/documents.js';

const uuidParam = (req: Request): string => String(req.params.uuid);

/**
 * A record's documents (services/attachments/documents.ts), added to its router, which is mounted
 * behind the ledger's guards (a member's) and `ids()`:
 *
 *   GET  /:uuid/attachments          its documents, newest first, and the folder its
 *                                    next upload goes in
 *   POST /:uuid/attachments          added as a form (files in `attachments`, with `name` and `notes`),
 *                                    in the folder `?folder=` names (`none`: the top), else the
 *                                    record's default folder
 *   POST /:uuid/attachments/base64   one added as base64 (an agent's tool)
 *
 * The routes' log lines go on `logger`, the router's own.
 */
export function addDocumentRoutes(router: Router, record: DocumentRecord, logger: ReturnType<typeof createLogger>): void {
  /** The record an upload names, found before multer writes a byte of it (after the mount's guards and requireWellFormedIds). */
  const uploadRecord = new WeakMap<Request, number>();
  const folder = uploadFolderCheck();

  async function recordForUpload(req: Request, _res: Response, next: NextFunction): Promise<void> {
    const tenantId = getCurrentTenantId();
    if (typeof tenantId !== 'number') {
      next(new DomainError(400, 'NO_ACTIVE_TENANT', 'No active tenant selected'));
      return;
    }
    try {
      uploadRecord.set(req, await documentRecordForUpload(tenantId, record, uuidParam(req)));
      next();
    } catch (err) {
      next(err);
    }
  }

  router.get('/:uuid/attachments', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await listRecordDocuments(record, uuidParam(req)));
  }));

  // The record is found before multer writes any file; each file's bytes are checked against its
  // name before a row names it, and a file not attached is removed from its temporary path.
  router.post(
    '/:uuid/attachments',
    requireWellFormedIds,
    recordForUpload,
    ...folder.middleware,
    documentUpload.array('attachments'),
    refuseNulFields,
    tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      try {
        const id = uploadRecord.get(req);
        if (id === undefined) throw new Error(`A ${record.noun} upload ran without its record`);
        if (files.length === 0) {
          res.status(400).json({ error: NO_VALID_FILES });
          return;
        }
        const checked = await checkUploadedFiles(files);
        const created = await attachDocumentFiles(tenantId, record, id, checked, {
          name: formText(req.body.name),
          notes: formText(req.body.notes),
          folderUuid: folder.folderFor(req),
        });
        logger.info({ userId: req.user.userId, [record.logKey]: id, count: created.length }, `${record.noun} documents uploaded`);
        res.status(uploadStatus(created)).json({ attachments: created });
      } finally {
        await Promise.all(files.map((f) => fsp.unlink(f.path).catch(() => undefined)));
      }
    }),
  );

  // The body is parsed here, after the mount's guards, up to 8 MB (middleware/largeJsonBody.ts).
  router.post('/:uuid/attachments/base64', ...largeJsonBody, validateBody(documentBase64Schema), tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    const created = await attachBase64Document(tenantId, record, uuidParam(req), req.body);
    logger.info({ userId: req.user.userId, count: created.length }, `${record.noun} document attached`);
    res.status(uploadStatus(created)).json({ attachments: created });
  }));
}
