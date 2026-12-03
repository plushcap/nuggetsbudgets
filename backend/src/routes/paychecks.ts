import { Router, type Request, type Response } from 'express';
import {
  employerCreateSchema,
  employerListQuery,
  employerUpdateSchema,
  paycheckBulkCreateSchema,
  paycheckCategoryCreateSchema,
  paycheckCategoryMergeSchema,
  paycheckCategoryOrderSchema,
  paycheckCategoryRuleCreateSchema,
  paycheckCategoryRuleListQuery,
  paycheckCategoryRuleUpdateSchema,
  paycheckCategoryUpdateSchema,
  paycheckCreateSchema,
  paycheckDepositsSchema,
  paycheckLatestQuery,
  paycheckLineItemsSchema,
  paycheckListQuery,
  paycheckSummaryQuery,
  paycheckUpdateSchema,
} from '@nuggets/shared';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import { requireTenantAdmin } from '../middleware/tenant.js';
import { tenantHandler, tenantNetworkHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { createLogger } from '../utils/logger.js';
import { deleteWithDocuments } from '../services/attachments/documents.js';
import {
  PAYCHECK_DOCUMENTS,
  addPaycheckLineItems,
  createPaycheck,
  createPaychecks,
  deletePaycheck,
  getPaycheck,
  latestPaycheck,
  listPaychecks,
  paycheckSummary,
  replacePaycheckLineItems,
  setPaycheckDeposits,
  updatePaycheck,
  type PaycheckActor,
} from '../services/paychecks/paychecks.js';
import { createEmployer, deleteEmployer, listEmployers, updateEmployer } from '../services/paychecks/employers.js';
import {
  categoryTree,
  createCategory,
  deleteCategory,
  mergeCategory,
  reorderCategories,
  restoreDefaults,
  updateCategory,
} from '../services/paychecks/categories.js';
import { createRule, deleteRule, listRules, updateRule } from '../services/paychecks/rules.js';
import { addDocumentRoutes } from './documents.js';

const logger = createLogger({ service: 'PaycheckRoutes' });

const param = (req: Request, name: string): string => String(req.params[name]);
const actorOf = (req: AuthenticatedRequest): PaycheckActor => ({ userId: req.user.userId });

/**
 * A ledger's paychecks (/api/paychecks): each paystub's gross-to-net detail (services/paychecks).
 * Shared household data: any member reads and writes them. The MCP tools reach most (TOKEN_ROUTES).
 *
 *   GET/POST /                       the list (newest first, paged) / one paycheck with its line items
 *   POST     /bulk                   up to 100, each saved whole or not at all
 *   GET      /latest                 a person's last paycheck from an employer, to copy
 *   GET      /summary                the line items by group and category, per month or year
 *   GET/PUT/DELETE /:uuid            one paycheck: whole / header and line items replaced / gone
 *   PUT/POST /:uuid/line-items       the line items replaced / added, with the new gross and net pay
 *   PUT      /:uuid/deposits         the transactions it was deposited as
 *   GET/POST /:uuid/attachments      its documents / added as a form (routes/documents.ts)
 *   POST     /:uuid/attachments/base64   one added as base64 (an agent's tool)
 */
export function createPaychecksRoutes(): Router {
  const router = Router();

  router.get('/', validateQuery(paycheckListQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await listPaychecks(parsedQuery(req, paycheckListQuery)));
  }));

  router.post('/', validateBody(paycheckCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createPaycheck(req.body, actorOf(req)));
  }));

  router.post('/bulk', validateBody(paycheckBulkCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await createPaychecks(req.body, actorOf(req)));
  }));

  router.get('/latest', validateQuery(paycheckLatestQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await latestPaycheck(parsedQuery(req, paycheckLatestQuery)));
  }));

  router.get('/summary', validateQuery(paycheckSummaryQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await paycheckSummary(parsedQuery(req, paycheckSummaryQuery)));
  }));

  router.get('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await getPaycheck(param(req, 'uuid')));
  }));

  router.put('/:uuid', validateBody(paycheckUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updatePaycheck(param(req, 'uuid'), req.body, actorOf(req)));
  }));

  // Its documents' files go once the delete has committed (services/attachments/documents.ts).
  router.delete('/:uuid', tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    await deleteWithDocuments(tenantId, () => deletePaycheck(param(req, 'uuid')));
    res.json({ deleted: true, uuid: param(req, 'uuid') });
  }));

  router.put('/:uuid/line-items', validateBody(paycheckLineItemsSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await replacePaycheckLineItems(param(req, 'uuid'), req.body, actorOf(req)));
  }));

  router.post('/:uuid/line-items', validateBody(paycheckLineItemsSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await addPaycheckLineItems(param(req, 'uuid'), req.body, actorOf(req)));
  }));

  router.put('/:uuid/deposits', validateBody(paycheckDepositsSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await setPaycheckDeposits(param(req, 'uuid'), req.body, actorOf(req)));
  }));

  addDocumentRoutes(router, PAYCHECK_DOCUMENTS, logger);

  return router;
}

/** Employers (/api/employers): any member's, as an import makes them. One with paychecks is archived, not deleted. */
export function createEmployersRoutes(): Router {
  const router = Router();

  router.get('/', validateQuery(employerListQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await listEmployers(parsedQuery(req, employerListQuery)));
  }));

  router.post('/', validateBody(employerCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createEmployer(req.body, req.user.userId));
  }));

  router.put('/:uuid', validateBody(employerUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateEmployer(param(req, 'uuid'), req.body, req.user.userId));
  }));

  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteEmployer(param(req, 'uuid'));
    res.json({ deleted: true });
  }));

  return router;
}

/**
 * The paycheck categories (/api/paycheck-categories), groups and their categories: members read
 * the tree; its changes are a ledger admin's.
 *
 *   GET      /                       the tree: every group, each with its categories
 *   POST     /                       a group (effect) or a category (group_uuid)
 *   PUT      /order                  every group, or one group's categories, in a new order
 *   POST     /restore-defaults       the missing defaults added back
 *   PUT/DELETE /:uuid                a group or category changed / deleted
 *   POST     /:uuid/merge            merged into another (into_uuid) of the same effect
 */
export function createPaycheckCategoriesRoutes(): Router {
  const router = Router();

  router.get('/', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json(await categoryTree());
  }));

  router.post('/', requireTenantAdmin, validateBody(paycheckCategoryCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createCategory(req.body, req.user.userId));
  }));

  router.put('/order', requireTenantAdmin, validateBody(paycheckCategoryOrderSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await reorderCategories(req.body, req.user.userId));
  }));

  router.post('/restore-defaults', requireTenantAdmin, tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await restoreDefaults(req.user.userId));
  }));

  router.put('/:uuid', requireTenantAdmin, validateBody(paycheckCategoryUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateCategory(param(req, 'uuid'), req.body, req.user.userId));
  }));

  router.delete('/:uuid', requireTenantAdmin, tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteCategory(param(req, 'uuid'));
    res.json({ deleted: true });
  }));

  router.post('/:uuid/merge', requireTenantAdmin, validateBody(paycheckCategoryMergeSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await mergeCategory(param(req, 'uuid'), req.body, req.user.userId));
  }));

  return router;
}

/** An employer's category rules (/api/paycheck-category-rules): any member's, as an import makes them. */
export function createPaycheckCategoryRulesRoutes(): Router {
  const router = Router();

  router.get('/', validateQuery(paycheckCategoryRuleListQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await listRules(parsedQuery(req, paycheckCategoryRuleListQuery)));
  }));

  router.post('/', validateBody(paycheckCategoryRuleCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createRule(req.body, req.user.userId));
  }));

  router.put('/:uuid', validateBody(paycheckCategoryRuleUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateRule(param(req, 'uuid'), req.body, req.user.userId));
  }));

  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteRule(param(req, 'uuid'));
    res.json({ deleted: true });
  }));

  return router;
}
