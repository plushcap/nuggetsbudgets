import { Router, type NextFunction, type Request, type Response } from 'express';
import { promises as fsp } from 'fs';
import { w2AttachmentBase64Schema, w2CreateSchema, w2ListQuery, w2UpdateSchema } from '@nuggets/shared';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import { requireWellFormedIds } from '../middleware/routeParams.js';
import { refuseNulFields } from '../middleware/nulText.js';
import { largeJsonBody } from '../middleware/largeJsonBody.js';
import { getCurrentTenantId } from '../context/requestContext.js';
import { tenantHandler, tenantNetworkHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { createLogger } from '../utils/logger.js';
import { DomainError } from '../services/domainErrors.js';
import type { CheckedFile } from '../services/attachments/AttachmentService.js';
import { checkUploadedFile } from '../services/attachments/uploadChecks.js';
import { documentUpload } from '../services/attachments/documents.js';
import { createW2, getW2, listW2s, updateW2, type W2Actor } from '../services/w2s/w2s.js';
import { attachW2Base64, attachW2Files, deleteW2AndFiles, listW2Attachments, w2IdForUpload } from '../services/w2s/attachments.js';

const logger = createLogger({ service: 'W2Routes' });

const param = (req: Request, name: string): string => String(req.params[name]);
const actorOf = (req: AuthenticatedRequest): W2Actor => ({ userId: req.user.userId });

/** The W-2 an upload names, found before multer writes a byte of it (after the mount's guards and requireWellFormedIds). */
const uploadW2 = new WeakMap<Request, number>();

async function w2ForUpload(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const tenantId = getCurrentTenantId();
  if (typeof tenantId !== 'number') {
    next(new DomainError(400, 'NO_ACTIVE_TENANT', 'No active tenant selected'));
    return;
  }
  try {
    uploadW2.set(req, await w2IdForUpload(tenantId, param(req, 'uuid')));
    next();
  } catch (err) {
    next(err);
  }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * A ledger's W-2s (/api/w2s): each employer's statement of a household person's pay and
 * withholding for a tax year, as its boxes and lines (services/w2s). Shared household data: any
 * member reads and writes them. The MCP tools reach most (TOKEN_ROUTES).
 *
 *   GET/POST /                       the list (newest year first, paged) / one W-2 with its lines
 *   GET/PUT/DELETE /:uuid            one W-2: whole / every field and line replaced / gone, documents and all
 *   GET/POST /:uuid/attachments      its documents / added as a form
 *   POST     /:uuid/attachments/base64   one added as base64 (an agent's tool)
 */
export function createW2Routes(): Router {
  const router = Router();

  router.get('/', validateQuery(w2ListQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await listW2s(parsedQuery(req, w2ListQuery)));
  }));

  router.post('/', validateBody(w2CreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createW2(req.body, actorOf(req)));
  }));

  router.get('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await getW2(param(req, 'uuid')));
  }));

  router.put('/:uuid', validateBody(w2UpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateW2(param(req, 'uuid'), req.body, actorOf(req)));
  }));

  // Its documents' files go once the delete has committed (services/w2s/attachments.ts).
  router.delete('/:uuid', tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    await deleteW2AndFiles(tenantId, param(req, 'uuid'));
    res.json({ deleted: true, uuid: param(req, 'uuid') });
  }));

  router.get('/:uuid/attachments', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json({ attachments: await listW2Attachments(param(req, 'uuid')) });
  }));

  // The W-2 is found before multer writes any file; each file's bytes are checked against its
  // name before a row names it, and a file not attached is removed from its temporary path.
  router.post(
    '/:uuid/attachments',
    requireWellFormedIds,
    w2ForUpload,
    documentUpload.array('attachments'),
    refuseNulFields,
    tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      try {
        const w2Id = uploadW2.get(req);
        if (w2Id === undefined) throw new Error('A W-2 upload ran without its W-2');
        if (files.length === 0) {
          res.status(400).json({ error: 'No valid files uploaded (allowed: PDF, DOC, DOCX, JPG, PNG, XLS, XLSX; max 5MB)' });
          return;
        }
        const checked: CheckedFile[] = [];
        for (const file of files) checked.push({ path: file.path, originalname: file.originalname, ...(await checkUploadedFile(file)) });
        const created = await attachW2Files(tenantId, w2Id, checked, { name: text(req.body.name), notes: text(req.body.notes) });
        logger.info({ userId: req.user.userId, w2Id, count: created.length }, 'W-2 documents uploaded');
        res.status(201).json({ attachments: created });
      } finally {
        await Promise.all(files.map((f) => fsp.unlink(f.path).catch(() => undefined)));
      }
    }),
  );

  // The body is parsed here, after the mount's guards, up to 8 MB (middleware/largeJsonBody.ts).
  router.post('/:uuid/attachments/base64', ...largeJsonBody, validateBody(w2AttachmentBase64Schema), tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    const created = await attachW2Base64(tenantId, param(req, 'uuid'), req.body);
    logger.info({ userId: req.user.userId, count: created.length }, 'W-2 document attached');
    res.status(201).json({ attachments: created });
  }));

  return router;
}
