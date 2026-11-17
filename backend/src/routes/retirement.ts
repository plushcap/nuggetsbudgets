import { Router, Response, type NextFunction, type Request } from 'express';
import multer from 'multer';
import {
  householdPersonCreateSchema,
  householdPersonUpdateSchema,
  retirementAccountFieldsQuery,
  retirementAccountSettingsBodySchema,
  retirementAccountsBulkBodySchema,
  retirementCashFlowFieldsQuery,
  retirementCashFlowsBulkBodySchema,
  retirementPersonFieldsQuery,
  retirementSpendingFieldsQuery,
  retirementCashFlowCreateSchema,
  retirementCashFlowUpdateSchema,
  retirementPlanCreateSchema,
  retirementProjectionQuery,
  retirementPlanPersonBodySchema,
  retirementPlanUpdateSchema,
  retirementSpendingBulkBodySchema,
  retirementSpendingBulkResetSchema,
  retirementSpendingItemPutSchema,
  SS_STATEMENT_MAX_BYTES,
  socialSecurityStatementUploadSchema,
  type RetirementSpendingBulkResetBody,
  type SocialSecurityStatementUpload,
} from '@nuggets/shared';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import { requireTenantAdmin } from '../middleware/tenant.js';
import { answerMalformedId, hasMalformedId } from '../middleware/routeParams.js';
import { tenantHandler, tenantNetworkHandler, AuthenticatedRequest } from '../utils/routeHandler.js';
import {
  createHouseholdPerson,
  deleteHouseholdPerson,
  listHouseholdPeople,
  updateHouseholdPerson,
} from '../services/retirement/HouseholdPeopleService.js';
import {
  bulkCashFlows,
  createCashFlow,
  createPlan,
  deleteAccountSettings,
  deleteCashFlow,
  deletePlan,
  deletePlanPerson,
  deleteScenario,
  deleteSpendingItem,
  listCashFlows,
  listPlans,
  putAccountSettings,
  putAccountsSettings,
  putPlanPerson,
  putSpendingItem,
  putSpendingItems,
  resetSpendingItems,
  updateCashFlow,
  updatePlan,
} from '../services/retirement/RetirementPlanService.js';
import { buildRetirementModel } from '../services/retirement/RetirementModelService.js';
import {
  deleteSocialSecurityStatement,
  getSocialSecurityStatement,
  putSocialSecurityStatement,
} from '../services/retirement/SocialSecurityStatementService.js';
import { retirementClaiming, retirementProjection } from '../services/retirement/RetirementProjectionService.js';
import { runModelWarnings } from '../services/retirement/simulationRunner.js';
import { withTenant } from '../db/withTenant.js';

const param = (req: AuthenticatedRequest, name: string): string => String(req.params[name]);

/**
 * multer's limits for a Statement data file: one file of at most SS_STATEMENT_MAX_BYTES (a real one
 * is about 10 KB) and nothing else of size. Kept in memory: it is parsed, never stored. Over a limit
 * is a 400 UPLOAD_REJECTED (413 for the file too large), by answerError.
 */
export const SS_STATEMENT_UPLOAD_LIMITS = {
  fileSize: SS_STATEMENT_MAX_BYTES,
  files: 1,
  fields: 5,
  parts: 6,
  fieldSize: 1024,
} as const;

const statementUpload = multer({ storage: multer.memoryStorage(), limits: SS_STATEMENT_UPLOAD_LIMITS }).single('file');

/**
 * A statement upload's body: the file itself (multipart, field `file`), as the page sends it, or
 * JSON `{ xml }` with its text, as the MCP tool does. Runs after the mount's guards
 * (authenticateToken, resolveTenant, requireTenantMember), so nothing is read before them; a
 * malformed person id is the 404 it would be anyway.
 */
function statementBody(req: Request, res: Response, next: NextFunction): void {
  if (hasMalformedId(res)) {
    answerMalformedId(res);
    return;
  }
  if (req.is('multipart/form-data')) {
    statementUpload(req, res, (err?: unknown) => {
      if (err) {
        next(err);
        return;
      }
      if (req.file) {
        next();
        return;
      }
      validateBody(socialSecurityStatementUploadSchema)(req, res, next);
    });
    return;
  }
  validateBody(socialSecurityStatementUploadSchema)(req, res, next);
}

/**
 * The household's people: GET/POST /api/household-people, PUT/DELETE /api/household-people/:uuid,
 * and an adult's SSA Statement: GET/POST/DELETE /api/household-people/:uuid/social-security-statement.
 * Any member of the ledger may use them; they are shared household data.
 */
export function createHouseholdPeopleRoutes(): Router {
  const router = Router();

  router.get('/', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json(await listHouseholdPeople());
  }));

  router.post('/', validateBody(householdPersonCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createHouseholdPerson(req.body, req.user.userId));
  }));

  router.put('/:uuid', validateBody(householdPersonUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateHouseholdPerson(param(req, 'uuid'), req.body, req.user.userId));
  }));

  // A person's SSA Statement: the latest one uploaded (a new one replaces it). Earnings figures are
  // personal data: the services log ids only.
  router.get('/:uuid/social-security-statement', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json({ statement: await getSocialSecurityStatement(param(req, 'uuid')) });
  }));

  router.post('/:uuid/social-security-statement', statementBody, tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const xml = req.file ? req.file.buffer.toString('utf8') : (req.body as SocialSecurityStatementUpload).xml;
    res.status(201).json({ statement: await putSocialSecurityStatement(param(req, 'uuid'), xml, req.user.userId) });
  }));

  router.delete('/:uuid/social-security-statement', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteSocialSecurityStatement(param(req, 'uuid'));
    res.json({ deleted: true });
  }));

  // A person in a plan is 409 PERSON_IN_USE.
  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteHouseholdPerson(param(req, 'uuid'));
    res.json({ deleted: true });
  }));

  return router;
}

/**
 * Retirement plans and scenarios, mounted at /api/retirement. Any member of the ledger may use all
 * of it but deleting the base plan, a ledger admin's (DELETE /plans/:uuid: it removes every
 * scenario, setting and cash flow, with no undo); a member deletes a scenario with DELETE
 * /scenarios/:uuid. A refusal the services throw (a RetirementError) propagates to the route
 * wrapper.
 */
export function createRetirementRoutes(): Router {
  const router = Router();

  /** The base plan (null until one is started; none is made here) and its scenarios. */
  router.get('/plans', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json(await listPlans());
  }));

  /** Start the base plan, or a scenario of it (a copy of another, with copy_from_plan_uuid). Body: { name, parent_plan_uuid?, notes?, copy_from_plan_uuid? } */
  router.post('/plans', validateBody(retirementPlanCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createPlan(req.body, req.user.userId));
  }));

  /** Name, notes, settings. */
  router.put('/plans/:uuid', validateBody(retirementPlanUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updatePlan(param(req, 'uuid'), req.body, req.user.userId));
  }));

  /** Delete a plan, a ledger admin's: the base plan's scenarios go with it. Not open to MCP tokens. */
  router.delete('/plans/:uuid', requireTenantAdmin, tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deletePlan(param(req, 'uuid'));
    res.json({ deleted: true });
  }));

  /** Delete a scenario, any member's; the base plan is 400 NOT_A_SCENARIO. */
  router.delete('/scenarios/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteScenario(param(req, 'uuid'));
    res.json({ deleted: true });
  }));

  /**
   * The engine's input for the plan, the scenario merged, with each row's source and the
   * baselines. The model is read in a short transaction; its own warnings (which run a
   * projection) are worked out after it, in a worker thread (runModelWarnings), not on the main
   * thread. A plan past the limits has PLAN_TOO_LARGE in their place.
   */
  router.get('/plans/:uuid/model', tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    const answer = await withTenant(tenantId, () => buildRetirementModel(param(req, 'uuid'), { modelWarnings: false }));
    if (!answer.warnings.some((w) => w.code === 'PLAN_TOO_LARGE')) {
      const gone = new AbortController();
      res.once('close', () => {
        if (!res.writableFinished) gone.abort();
      });
      answer.warnings.push(...(await runModelWarnings(answer.model, { signal: gone.signal })));
    }
    res.json(answer);
  }));

  /**
   * The plan's projection, worked out here by the engine the page runs: the summary, the earliest
   * retirement, the sustainable spending (a month in the first full year of retirement), the years (`detail`: summary or years), the warnings,
   * the disclosure and the assumptions. In dollars. For the MCP tools; the page runs it itself.
   * A year's `marginal_rate_percent` is its federal ordinary-income bracket, not the rate on gains.
   * `simulate=true` adds the market simulation (`paths` and `seed` in place of the plan's; the
   * paths at most RETIREMENT_ROUTE_SIMULATION_MAX_PATHS here, and fewer for a large plan, within
   * SIMULATION_WORK_BUDGET: at most 10 to 14 s of CPU on a fast machine for the largest plan, a typical plan's
   * 1,500 or so paths about 5 s; `paths_capped` says when it ran fewer; 422 SIMULATION_TOO_LARGE past it). So no request
   * transaction: the model is read in a short one, and all of the engine's work runs after it in a
   * worker thread with a time limit (503 SIMULATION_TIMED_OUT or SIMULATION_BUSY past it,
   * SIMULATION_FAILED when the worker fails; 429 PROJECTION_IN_PROGRESS while the user has another
   * running; simulationRunner.ts), ended when the client goes away.
   */
  router.get('/plans/:uuid/projection', validateQuery(retirementProjectionQuery), tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    const { detail, simulate, paths, seed } = parsedQuery(req, retirementProjectionQuery);
    // The response's close before it is sent: the client went away (a request's own 'close' also
    // comes when its body has been read, which a GET's is at once).
    const gone = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) gone.abort();
    });
    res.json(await retirementProjection(tenantId, req.user.userId, param(req, 'uuid'), detail, simulate ? { paths, seed } : null, { signal: gone.signal }));
  }));

  /**
   * The claiming optimizer's suggestions for the plan (optimizeClaiming in @nuggets/shared): the claim
   * ages, and a married survivor's survivor claim age, that let the plan spend the most for life at
   * steady returns, the best, the top three and each person's alone, in dollars. Never applied: the
   * page's Apply saves them as a plan person's write does. As the projection: no request
   * transaction, the work in a worker thread within its budget and time limit, ended when the
   * client goes away.
   */
  router.get('/plans/:uuid/claiming', tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    const gone = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) gone.abort();
    });
    res.json(await retirementClaiming(tenantId, req.user.userId, param(req, 'uuid'), { signal: gone.signal }));
  }));

  // A plan's rows. PUT lays the body over the row (or the base's, in a scenario); DELETE removes
  // it: in a scenario, back to the base's. DELETE with ?fields=a,b takes only those fields of a
  // scenario's row back to the base's (each with its group); the rest stay its own.
  router.put('/plans/:uuid/people/:personUuid', validateBody(retirementPlanPersonBodySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await putPlanPerson(param(req, 'uuid'), param(req, 'personUuid'), req.body, req.user.userId));
  }));
  router.delete('/plans/:uuid/people/:personUuid', validateQuery(retirementPersonFieldsQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deletePlanPerson(param(req, 'uuid'), param(req, 'personUuid'), parsedQuery(req, retirementPersonFieldsQuery).fields);
    res.json({ deleted: true });
  }));

  // Several accounts at once, all or none: the same settings for each.
  router.put('/plans/:uuid/accounts', validateBody(retirementAccountsBulkBodySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await putAccountsSettings(param(req, 'uuid'), req.body, req.user.userId));
  }));
  router.put('/plans/:uuid/accounts/:accountUuid', validateBody(retirementAccountSettingsBodySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await putAccountSettings(param(req, 'uuid'), param(req, 'accountUuid'), req.body, req.user.userId));
  }));
  router.delete('/plans/:uuid/accounts/:accountUuid', validateQuery(retirementAccountFieldsQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteAccountSettings(param(req, 'uuid'), param(req, 'accountUuid'), parsedQuery(req, retirementAccountFieldsQuery).fields);
    res.json({ deleted: true });
  }));

  // Several items at once, all or none: one fate (PUT), or back to the default or the base's (reset).
  router.put('/plans/:uuid/spending', validateBody(retirementSpendingBulkBodySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await putSpendingItems(param(req, 'uuid'), req.body, req.user.userId));
  }));
  router.post('/plans/:uuid/spending/reset', validateBody(retirementSpendingBulkResetSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await resetSpendingItems(param(req, 'uuid'), (req.body as RetirementSpendingBulkResetBody).budget_item_uuids));
  }));
  router.put('/plans/:uuid/spending/:budgetItemUuid', validateBody(retirementSpendingItemPutSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await putSpendingItem(param(req, 'uuid'), param(req, 'budgetItemUuid'), req.body, req.user.userId));
  }));
  router.delete('/plans/:uuid/spending/:budgetItemUuid', validateQuery(retirementSpendingFieldsQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteSpendingItem(param(req, 'uuid'), param(req, 'budgetItemUuid'), parsedQuery(req, retirementSpendingFieldsQuery).fields);
    res.json({ deleted: true });
  }));

  /** The plan's own cash flows (a scenario's: its changes and additions). */
  router.get('/plans/:uuid/cash-flows', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await listCashFlows(param(req, 'uuid')));
  }));
  router.post('/plans/:uuid/cash-flows', validateBody(retirementCashFlowCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createCashFlow(param(req, 'uuid'), req.body, req.user.userId));
  }));
  // Several flows at once, all or none: taken out of the plan, or their start or end set.
  router.post('/plans/:uuid/cash-flows/bulk', validateBody(retirementCashFlowsBulkBodySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await bulkCashFlows(param(req, 'uuid'), req.body, req.user.userId));
  }));
  router.put('/plans/:uuid/cash-flows/:flowUuid', validateBody(retirementCashFlowUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateCashFlow(param(req, 'uuid'), param(req, 'flowUuid'), req.body, req.user.userId));
  }));
  router.delete('/plans/:uuid/cash-flows/:flowUuid', validateQuery(retirementCashFlowFieldsQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteCashFlow(param(req, 'uuid'), param(req, 'flowUuid'), parsedQuery(req, retirementCashFlowFieldsQuery).fields);
    res.json({ deleted: true });
  }));

  return router;
}
