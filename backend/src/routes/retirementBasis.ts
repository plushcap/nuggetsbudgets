import { Router, Response } from 'express';
import {
  basisConversionSchema,
  basisEntryCreateSchema,
  basisEntryUpdateSchema,
  basisOpeningSchema,
  basisRuleCreateSchema,
  basisRuleUpdateSchema,
  basisTransactionEntriesSchema,
  type BasisConversionBody,
  type BasisEntryCreateBody,
  type BasisEntryUpdateBody,
  type BasisOpeningBody,
  type BasisRuleCreateBody,
  type BasisRuleUpdateBody,
  type BasisTransactionEntriesBody,
} from '@nuggets/shared';
import { validateBody } from '../middleware/validate.js';
import { tenantHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import {
  accountBasis,
  applyRules,
  createEntry,
  createRule,
  deleteEntry,
  deleteRule,
  putOpening,
  putTransactionEntries,
  recordConversion,
  transactionBasis,
  updateEntry,
  updateRule,
  type BasisActor,
} from '../services/retirementBasis/RetirementBasisService.js';

const param = (req: AuthenticatedRequest, name: string): string => String(req.params[name]);

/** The writer: a request with a personal access token (an MCP agent's) writes origin `agent`, a session `member`. */
const actorOf = (req: AuthenticatedRequest): BasisActor => ({
  userId: req.user.userId,
  origin: req.tokenTenantId !== undefined && req.tokenTenantId !== null ? 'agent' : 'member',
});

/**
 * A retirement account's tax basis (/api/retirement-basis): what its money counts as for tax,
 * beside its transactions (RetirementBasisService). Shared household data: any member of the
 * ledger may read and write it, as the retirement plan's. The MCP tools reach some (TOKEN_ROUTES).
 *
 *   GET    /accounts/:accountUuid               the layers, entries and rules
 *   POST   /accounts/:accountUuid/entries       an entry with no transaction
 *   POST   /accounts/:accountUuid/conversions   a conversion inside the account
 *   PUT    /accounts/:accountUuid/opening       the opening basis
 *   POST   /accounts/:accountUuid/rules         a tagging rule
 *   POST   /accounts/:accountUuid/apply-rules   tag the untagged transactions now
 *   PATCH/DELETE /entries/:uuid, /rules/:uuid
 *   GET/PUT /transactions/:transactionUuid      a transaction's entries (PUT replaces them all)
 */
export function createRetirementBasisRoutes(): Router {
  const router = Router();

  router.get('/accounts/:accountUuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await accountBasis(param(req, 'accountUuid')));
  }));

  router.post('/accounts/:accountUuid/entries', validateBody(basisEntryCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createEntry(param(req, 'accountUuid'), req.body as BasisEntryCreateBody, actorOf(req)));
  }));

  router.post('/accounts/:accountUuid/conversions', validateBody(basisConversionSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json({ entries: await recordConversion(param(req, 'accountUuid'), req.body as BasisConversionBody, actorOf(req)) });
  }));

  router.put('/accounts/:accountUuid/opening', validateBody(basisOpeningSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await putOpening(param(req, 'accountUuid'), req.body as BasisOpeningBody, actorOf(req)));
  }));

  router.post('/accounts/:accountUuid/rules', validateBody(basisRuleCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createRule(param(req, 'accountUuid'), req.body as BasisRuleCreateBody, actorOf(req)));
  }));

  router.post('/accounts/:accountUuid/apply-rules', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await applyRules(param(req, 'accountUuid')));
  }));

  router.patch('/entries/:uuid', validateBody(basisEntryUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateEntry(param(req, 'uuid'), req.body as BasisEntryUpdateBody, actorOf(req)));
  }));

  router.delete('/entries/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteEntry(param(req, 'uuid'));
    res.json({ deleted: true });
  }));

  router.patch('/rules/:uuid', validateBody(basisRuleUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateRule(param(req, 'uuid'), req.body as BasisRuleUpdateBody, actorOf(req)));
  }));

  router.delete('/rules/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteRule(param(req, 'uuid'));
    res.json({ deleted: true });
  }));

  router.get('/transactions/:transactionUuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await transactionBasis(param(req, 'transactionUuid')));
  }));

  router.put('/transactions/:transactionUuid', validateBody(basisTransactionEntriesSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await putTransactionEntries(param(req, 'transactionUuid'), req.body as BasisTransactionEntriesBody, actorOf(req)));
  }));

  return router;
}
