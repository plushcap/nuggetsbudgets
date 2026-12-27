// The documents library (/api/documents): the ledger's folders, and every document it has (an
// attachment, on any number of records or on none). The work is in
// services/attachments/library.ts; an upload's and a delete's files are written in
// transactions of their own (tenantNetworkHandler), everything else on the request's.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { promises as fsp } from 'fs';
import {
  documentFolderCreateSchema,
  documentFolderListQuery,
  documentFolderUpdateSchema,
  documentLinkSchema,
  documentListQuery,
  documentMoveSchema,
  documentUpdateSchema,
  documentUploadQuery,
  libraryDocumentBase64Schema,
  uploadFolderChoice,
} from '@nuggets/shared';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import { refuseNulFields } from '../middleware/nulText.js';
import { largeJsonBody } from '../middleware/largeJsonBody.js';
import { getCurrentTenantId } from '../context/requestContext.js';
import { tenantHandler, tenantNetworkHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { createLogger } from '../utils/logger.js';
import { DomainError } from '../services/domainErrors.js';
import { NO_VALID_FILES, checkUploadedFiles, formText, uploadStatus } from '../services/attachments/uploadChecks.js';
import { documentUpload } from '../services/attachments/documents.js';
import {
  addLibraryBase64,
  addLibraryFiles,
  checkUploadFolder,
  createFolder,
  deleteDocument,
  deleteFolder,
  documentContent,
  getDocument,
  linkDocument,
  listDocuments,
  listFolders,
  moveDocuments,
  unlinkDocument,
  updateDocument,
  updateFolder,
} from '../services/attachments/library.js';

const logger = createLogger({ service: 'DocumentLibraryRoute' });

const uuidParam = (req: Request): string => String(req.params.uuid);

/**
 * The folder an upload's query names (`?folder=`: a uuid, `none`, or left out), checked in the
 * request's ledger before multer writes a byte; `folderFor` gives it to the handler.
 */
export function uploadFolderCheck() {
  const chosen = new WeakMap<Request, string | null | undefined>();
  const check = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const tenantId = getCurrentTenantId();
    if (typeof tenantId !== 'number') {
      next(new DomainError(400, 'NO_ACTIVE_TENANT', 'No active tenant selected'));
      return;
    }
    try {
      const folder = uploadFolderChoice(parsedQuery(req, documentUploadQuery).folder);
      await checkUploadFolder(tenantId, folder);
      chosen.set(req, folder);
      next();
    } catch (err) {
      next(err);
    }
  };
  return { middleware: [validateQuery(documentUploadQuery), check] as const, folderFor: (req: Request) => chosen.get(req) };
}

export function createDocumentLibraryRoutes(): Router {
  const router = Router();

  // --- Folders -------------------------------------------------------------
  router.get('/folders', validateQuery(documentFolderListQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await listFolders(parsedQuery(req, documentFolderListQuery)));
  }));

  router.post('/folders', validateBody(documentFolderCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const folder = await createFolder(req.body);
    logger.info({ userId: req.user.userId, folderUuid: folder.uuid }, 'Document folder created');
    res.status(201).json(folder);
  }));

  router.patch('/folders/:uuid', validateBody(documentFolderUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateFolder(uuidParam(req), req.body));
  }));

  router.delete('/folders/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    // An agent's token deletes only an empty folder; a person, on the page, one with what is in it moved up.
    res.json(await deleteFolder(uuidParam(req), { onlyEmpty: req.patId !== undefined }));
  }));

  // --- Documents -----------------------------------------------------------
  router.get('/', validateQuery(documentListQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await listDocuments(parsedQuery(req, documentListQuery)));
  }));

  // Many files at once, into the folder `?folder=` names (the top without one), on no record:
  // the folder is checked before multer writes a byte, each file's bytes against its name
  // before a row names it, and a file not added is removed from its temporary path.
  const upload = uploadFolderCheck();
  router.post(
    '/upload',
    ...upload.middleware,
    documentUpload.array('attachments'),
    refuseNulFields,
    tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      try {
        if (files.length === 0) {
          res.status(400).json({ error: NO_VALID_FILES });
          return;
        }
        const checked = await checkUploadedFiles(files);
        const documents = await addLibraryFiles(tenantId, checked, {
          name: formText(req.body.name),
          notes: formText(req.body.notes),
          folderUuid: upload.folderFor(req),
        });
        logger.info({ userId: req.user.userId, count: documents.length }, 'Documents uploaded');
        res.status(uploadStatus(documents)).json({ documents });
      } finally {
        await Promise.all(files.map((f) => fsp.unlink(f.path).catch(() => undefined)));
      }
    }),
  );

  // The body is parsed here, after the mount's guards, up to 8 MB (middleware/largeJsonBody.ts).
  router.post('/base64', ...largeJsonBody, validateBody(libraryDocumentBase64Schema), tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    const documents = await addLibraryBase64(tenantId, req.body);
    logger.info({ userId: req.user.userId, count: documents.length }, 'Document added');
    res.status(uploadStatus(documents)).json({ documents });
  }));

  router.post('/move', validateBody(documentMoveSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await moveDocuments(req.body));
  }));

  router.get('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await getDocument(uuidParam(req)));
  }));

  router.patch('/:uuid', validateBody(documentUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateDocument(uuidParam(req), req.body));
  }));

  router.delete('/:uuid', tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    const uuid = uuidParam(req);
    await deleteDocument(tenantId, uuid);
    logger.info({ userId: req.user.userId, attachmentUuid: uuid }, 'Document deleted');
    res.json({ message: 'Document deleted', uuid });
  }));

  // What an agent can read of it: a PDF's text, a picture's bytes. Reading a PDF runs in a
  // worker with a time limit (services/attachments/pdfText.ts).
  // The row is read in a short transaction of its own, the file after it (tenantNetworkHandler).
  router.get('/:uuid/content', tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await documentContent(tenantId, uuidParam(req)));
  }));

  router.post('/:uuid/links', validateBody(documentLinkSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await linkDocument(uuidParam(req), req.body));
  }));

  router.delete('/:uuid/links/:recordUuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await unlinkDocument(uuidParam(req), String(req.params.recordUuid)));
  }));

  return router;
}
