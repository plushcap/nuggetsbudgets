import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import fs, { promises as fsp } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import {
  employerCreateSchema,
  employerListQuery,
  employerUpdateSchema,
  paycheckAttachmentBase64Schema,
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
import { requireWellFormedIds } from '../middleware/routeParams.js';
import { refuseNulFields } from '../middleware/nulText.js';
import { largeJsonBody } from '../middleware/largeJsonBody.js';
import { getCurrentTenantId } from '../context/requestContext.js';
import { tenantHandler, tenantNetworkHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { createLogger } from '../utils/logger.js';
import { DomainError } from '../services/domainErrors.js';
import { UPLOAD_DIR, type CheckedFile } from '../services/attachments/AttachmentService.js';
import { ALLOWED_EXTENSIONS, ATTACHMENT_UPLOAD_LIMITS, checkUploadedFile, temporaryUploadName } from '../services/attachments/uploadChecks.js';
import {
  addPaycheckLineItems,
  createPaycheck,
  createPaychecks,
  getPaycheck,
  latestPaycheck,
  listPaychecks,
  paycheckSummary,
  replacePaycheckLineItems,
  setPaycheckDeposits,
  updatePaycheck,
  type PaycheckActor,
} from '../services/paychecks/paychecks.js';
import {
  attachPaycheckBase64,
  attachPaycheckFiles,
  deletePaycheckAndFiles,
  listPaycheckAttachments,
  paycheckIdForUpload,
} from '../services/paychecks/attachments.js';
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

const logger = createLogger({ service: 'PaycheckRoutes' });

const param = (req: Request, name: string): string => String(req.params[name]);
const actorOf = (req: AuthenticatedRequest): PaycheckActor => ({ userId: req.user.userId });

/** The paycheck an upload names, found before multer writes a byte of it (after the mount's guards and requireWellFormedIds). */
const uploadPaycheck = new WeakMap<Request, number>();

async function paycheckForUpload(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const tenantId = getCurrentTenantId();
  if (typeof tenantId !== 'number') {
    next(new DomainError(400, 'NO_ACTIVE_TENANT', 'No active tenant selected'));
    return;
  }
  try {
    uploadPaycheck.set(req, await paycheckIdForUpload(tenantId, param(req, 'uuid')));
    next();
  } catch (err) {
    next(err);
  }
}

/** A paycheck's documents as a form (field `attachments`): the attachment upload's limits and kinds, into the uploads directory under a temporary name. */
const paycheckUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
      cb(null, UPLOAD_DIR);
    },
    filename: (_req, file, cb) => cb(null, temporaryUploadName(file.originalname, randomUUID())),
  }),
  limits: ATTACHMENT_UPLOAD_LIMITS,
  // Browsers send a file's name as UTF-8 bytes; multer's default reads them as Latin-1.
  defParamCharset: 'utf8',
  fileFilter: (_req, file, cb) => cb(null, ALLOWED_EXTENSIONS.includes(path.extname(file.originalname).toLowerCase())),
});

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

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
 *   GET/POST /:uuid/attachments      its documents / added as a form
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

  // Its documents' files go once the delete has committed (services/paychecks/attachments.ts).
  router.delete('/:uuid', tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    await deletePaycheckAndFiles(tenantId, param(req, 'uuid'));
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

  router.get('/:uuid/attachments', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json({ attachments: await listPaycheckAttachments(param(req, 'uuid')) });
  }));

  // The paycheck is found before multer writes any file; each file's bytes are checked against
  // its name before a row names it, and a file not attached is removed from its temporary path.
  router.post(
    '/:uuid/attachments',
    requireWellFormedIds,
    paycheckForUpload,
    paycheckUpload.array('attachments'),
    refuseNulFields,
    tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      try {
        const paycheckId = uploadPaycheck.get(req);
        if (paycheckId === undefined) throw new Error('A paycheck upload ran without its paycheck');
        if (files.length === 0) {
          res.status(400).json({ error: 'No valid files uploaded (allowed: PDF, DOC, DOCX, JPG, PNG, XLS, XLSX; max 5MB)' });
          return;
        }
        const checked: CheckedFile[] = [];
        for (const file of files) checked.push({ path: file.path, originalname: file.originalname, ...(await checkUploadedFile(file)) });
        const created = await attachPaycheckFiles(tenantId, paycheckId, checked, { name: text(req.body.name), notes: text(req.body.notes) });
        logger.info({ userId: req.user.userId, paycheckId, count: created.length }, 'Paycheck documents uploaded');
        res.status(201).json({ attachments: created });
      } finally {
        await Promise.all(files.map((f) => fsp.unlink(f.path).catch(() => undefined)));
      }
    }),
  );

  // The body is parsed here, after the mount's guards, up to 8 MB (middleware/largeJsonBody.ts).
  router.post('/:uuid/attachments/base64', ...largeJsonBody, validateBody(paycheckAttachmentBase64Schema), tenantNetworkHandler(async (req: AuthenticatedRequest, res: Response, tenantId) => {
    const created = await attachPaycheckBase64(tenantId, param(req, 'uuid'), req.body);
    logger.info({ userId: req.user.userId, count: created.length }, 'Paycheck document attached');
    res.status(201).json({ attachments: created });
  }));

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
