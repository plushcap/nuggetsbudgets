import { Router, type Request, type Response } from 'express';
import { w2CreateSchema, w2ListQuery, w2SummaryQuery, w2UpdateSchema } from '@nuggets/shared';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import { tenantHandler, tenantNetworkHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { createLogger } from '../utils/logger.js';
import { deleteWithDocuments } from '../services/attachments/documents.js';
import { W2_DOCUMENTS, createW2, deleteW2, getW2, listW2s, updateW2, w2Summary, type W2Actor } from '../services/w2s/w2s.js';
import { addDocumentRoutes } from './documents.js';

const logger = createLogger({ service: 'W2Routes' });

const param = (req: Request, name: string): string => String(req.params[name]);
const actorOf = (req: AuthenticatedRequest): W2Actor => ({ userId: req.user.userId });

/**
 * A ledger's W-2s (/api/w2s): each employer's statement of a household person's pay and
 * withholding for a tax year, as its boxes and lines (services/w2s). Shared household data: any
 * member reads and writes them. The MCP tools reach most (TOKEN_ROUTES).
 *
 *   GET/POST /                       the list (newest year first, paged) / one W-2 with its lines
 *   GET      /summary                each tax year's W-2s added up (the W-2s page's chart)
 *   GET/PUT/DELETE /:uuid            one W-2: whole / every field and line replaced / gone, documents and all
 *   GET/POST /:uuid/attachments      its documents / added as a form (routes/documents.ts)
 *   POST     /:uuid/attachments/base64   one added as base64 (an agent's tool)
 */
export function createW2Routes(): Router {
  const router = Router();

  router.get('/', validateQuery(w2ListQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await listW2s(parsedQuery(req, w2ListQuery)));
  }));

  router.get('/summary', validateQuery(w2SummaryQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await w2Summary(parsedQuery(req, w2SummaryQuery)));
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

  // Its documents' files go once the delete has committed (services/attachments/documents.ts).
  router.delete('/:uuid', tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    await deleteWithDocuments(tenantId, () => deleteW2(param(req, 'uuid')));
    res.json({ deleted: true, uuid: param(req, 'uuid') });
  }));

  addDocumentRoutes(router, W2_DOCUMENTS, logger);

  return router;
}
