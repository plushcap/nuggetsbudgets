import { Router, type Response } from 'express';
import { TAX_JURISDICTIONS, taxFilingCreateSchema, taxFilingUpdateSchema, taxFormSchema, taxPaymentSchema, taxReturnSchema } from '@nuggets/shared';
import { validateBody } from '../middleware/validate.js';
import { tenantHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { createLogger } from '../utils/logger.js';
import {
  TAX_FILING_DOCUMENTS,
  addTaxPayment,
  createTaxFiling,
  deleteTaxFiling,
  deleteTaxForm,
  deleteTaxPayment,
  deleteTaxReturn,
  getTaxFiling,
  listTaxFilings,
  setTaxForm,
  setTaxReturn,
  taxPaymentCandidates,
  updateTaxFiling,
  updateTaxPayment,
  type TaxFilingActor,
} from '../services/taxFilings/taxFilings.js';
import { addDocumentRoutes } from './documents.js';

const logger = createLogger({ service: 'TaxFilingRoutes' });

const uuidOf = (req: AuthenticatedRequest): string => String(req.params.uuid);
const actorOf = (req: AuthenticatedRequest): TaxFilingActor => ({ userId: req.user.userId });

/**
 * A ledger's tax filings (/api/tax-filings; services/taxFilings). Shared household data: any member
 * reads and writes them. The MCP tools reach most (TOKEN_ROUTES). Every write but a delete of the
 * filing answers the filing as it then is.
 *
 *   GET/POST /                               the years begun, and the two to estimate / a year begun
 *   GET/PUT/DELETE /:uuid                    one year with its estimate, forms and documents / its settings and typed figures / gone
 *   PUT/DELETE /:uuid/returns/federal, …/state  the federal or state return filed or extended / not
 *   GET      /:uuid/payment-candidates       transactions that look like a tax office's
 *   POST     /:uuid/payments                 money paid or refunded; PUT/DELETE /:uuid/payments/:paymentUuid
 *   PUT      /:uuid/forms                    a form marked or added; DELETE /:uuid/forms/:formUuid
 *   GET/POST /:uuid/attachments              its documents (routes/documents.ts), as base64 at …/base64 too
 */
export function createTaxFilingRoutes(): Router {
  const router = Router();

  router.get('/', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json(await listTaxFilings());
  }));

  router.post('/', validateBody(taxFilingCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createTaxFiling(req.body, actorOf(req)));
  }));

  router.get('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await getTaxFiling(uuidOf(req)));
  }));

  router.put('/:uuid', validateBody(taxFilingUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateTaxFiling(uuidOf(req), req.body, actorOf(req)));
  }));

  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteTaxFiling(uuidOf(req));
    res.json({ deleted: true, uuid: uuidOf(req) });
  }));

  // Written out, not a parameter: a token's path matches a uuid or a number for one (middleware/tokenAccess.ts).
  for (const jurisdiction of TAX_JURISDICTIONS) {
    router.put(`/:uuid/returns/${jurisdiction}`, validateBody(taxReturnSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
      res.json(await setTaxReturn(uuidOf(req), jurisdiction, req.body, actorOf(req)));
    }));

    router.delete(`/:uuid/returns/${jurisdiction}`, tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
      res.json(await deleteTaxReturn(uuidOf(req), jurisdiction, actorOf(req)));
    }));
  }

  router.get('/:uuid/payment-candidates', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await taxPaymentCandidates(uuidOf(req)));
  }));

  router.post('/:uuid/payments', validateBody(taxPaymentSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await addTaxPayment(uuidOf(req), req.body, actorOf(req)));
  }));

  router.put('/:uuid/payments/:paymentUuid', validateBody(taxPaymentSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateTaxPayment(uuidOf(req), String(req.params.paymentUuid), req.body, actorOf(req)));
  }));

  router.delete('/:uuid/payments/:paymentUuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await deleteTaxPayment(uuidOf(req), String(req.params.paymentUuid), actorOf(req)));
  }));

  router.put('/:uuid/forms', validateBody(taxFormSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await setTaxForm(uuidOf(req), req.body, actorOf(req)));
  }));

  router.delete('/:uuid/forms/:formUuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await deleteTaxForm(uuidOf(req), String(req.params.formUuid), actorOf(req)));
  }));

  addDocumentRoutes(router, TAX_FILING_DOCUMENTS, logger);

  return router;
}
