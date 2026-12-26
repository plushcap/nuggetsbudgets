import { Router, type Response } from 'express';
import { stockGrantBodySchema, stockGrantLastDaySchema, stockVestUpdateSchema } from '@nuggets/shared';
import { validateBody } from '../middleware/validate.js';
import { tenantHandler, tenantNetworkHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { createLogger } from '../utils/logger.js';
import { priceHistoryService } from '../services/investments/PriceHistoryService.js';
import {
  STOCK_GRANT_DOCUMENTS,
  STOCK_VEST_DOCUMENTS,
  createStockGrant,
  deleteStockGrant,
  getStockGrant,
  getStockVest,
  listStockGrants,
  setLastDay,
  updateStockGrant,
  updateStockVest,
  type StockGrantActor,
} from '../services/stockGrants/stockGrants.js';
import { addDocumentRoutes } from './documents.js';

const logger = createLogger({ service: 'StockGrantRoutes' });

const uuidOf = (req: AuthenticatedRequest): string => String(req.params.uuid);
const actorOf = (req: AuthenticatedRequest): StockGrantActor => ({ userId: req.user.userId });

/**
 * A ledger's stock grants, RSUs (/api/stock-grants; services/stockGrants). Shared household data:
 * any member reads and writes them. The MCP tools reach most (TOKEN_ROUTES).
 *
 *   GET/POST /                       every grant with its vests, prices and withholding rates / one more
 *   POST     /last-day               a person's last day at an employer: the vests after it are forfeited
 *   POST     /prices                 the past year's closes fetched for the stocks that lack them
 *   GET/PUT/DELETE /:uuid            one grant: with its documents / replaced, its vests by uuid / gone
 *   GET/POST /:uuid/attachments      its documents (routes/documents.ts), as base64 at …/base64 too
 */
export function createStockGrantRoutes(): Router {
  const router = Router();

  router.get('/', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json(await listStockGrants());
  }));

  router.post('/', validateBody(stockGrantBodySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createStockGrant(req.body, actorOf(req)));
  }));

  router.post('/last-day', validateBody(stockGrantLastDaySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await setLastDay(req.body));
  }));

  router.post('/prices', tenantNetworkHandler(async (_req: AuthenticatedRequest, res: Response, tenantId) => {
    res.json(await priceHistoryService.fillYear(tenantId));
  }));

  router.get('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await getStockGrant(uuidOf(req)));
  }));

  router.put('/:uuid', validateBody(stockGrantBodySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateStockGrant(uuidOf(req), req.body, actorOf(req)));
  }));

  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteStockGrant(uuidOf(req));
    res.json({ deleted: true, uuid: uuidOf(req) });
  }));

  addDocumentRoutes(router, STOCK_GRANT_DOCUMENTS, logger);

  return router;
}

/**
 * One vest of a grant (/api/stock-vests): what happened when it vested, and its documents.
 *
 *   GET/PATCH /:uuid                 the vest, its grant and what near its day may be its own / recorded
 *   GET/POST  /:uuid/attachments     its documents (routes/documents.ts), as base64 at …/base64 too
 */
export function createStockVestRoutes(): Router {
  const router = Router();

  router.get('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await getStockVest(uuidOf(req)));
  }));

  router.patch('/:uuid', validateBody(stockVestUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateStockVest(uuidOf(req), req.body, actorOf(req)));
  }));

  addDocumentRoutes(router, STOCK_VEST_DOCUMENTS, logger);

  return router;
}
