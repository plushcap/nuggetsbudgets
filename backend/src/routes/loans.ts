import { Router, type Response } from 'express';
import multer from 'multer';
import {
  loanCreateSchema,
  loanPaymentsQuery,
  loanPayoffOrderQuery,
  loanPlanCreateSchema,
  loanUpdateSchema,
  loanWhatIfQuery,
} from '@nuggets/shared';
import { LoanService } from '../services/loans/LoanService.js';
import { type AuthenticatedRequest, tenantHandler } from '../utils/routeHandler.js';
import { IMAGE_UPLOAD_LIMITS, imageFileFilter } from '../utils/imageUpload.js';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import { refuseNulFields } from '../middleware/nulText.js';
import { createLogger } from '../utils/logger.js';
import { addDocumentRoutes } from './documents.js';
import { LOAN_DOCUMENTS } from '../services/attachments/documents.js';

const logger = createLogger({ service: 'loans' });

// A picture is stored in the database (stored_images), so it rides the backups.
const upload = multer({ storage: multer.memoryStorage(), limits: IMAGE_UPLOAD_LIMITS, fileFilter: imageFileFilter });

/**
 * /api/loans: loans, each with the account its balance is in and the bill that pays it, their
 * payoff plans, payments and pictures. A loan, a plan, an account and a bill are named by uuid.
 * LoanService runs on the request's tenant transaction; a refusal of its propagates to the route
 * wrapper, which answers it and rolls back what was written.
 */
export function createLoanRoutes(): Router {
  const router = Router();
  const loans = new LoanService();
  const uuidOf = (req: AuthenticatedRequest) => String(req.params.uuid);
  const userOf = (req: AuthenticatedRequest) => req.user.userId;

  /** GET /api/loans: every loan with where it stands today, the archived ones too. */
  router.get('/', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json(await loans.list());
  }));

  /** POST /api/loans: a loan, with an account and a bill there are, or new ones (loanCreateSchema). */
  router.post('/', validateBody(loanCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json({ loan: await loans.create(req.body, userOf(req)) });
  }));

  /** GET /api/loans/payoff-order?extra_monthly: every loan paid off with one extra amount a month, highest rate first and smallest balance first. */
  router.get('/payoff-order', validateQuery(loanPayoffOrderQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await loans.payoffOrder(parsedQuery(req, loanPayoffOrderQuery).extra_monthly ?? 0));
  }));

  /** GET /api/loans/:uuid: the loan, and what was owed over time. */
  router.get('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await loans.detail(uuidOf(req)));
  }));

  /** PUT /api/loans/:uuid: the fields sent (loanUpdateSchema); `status` archives it or brings it back. */
  router.put('/:uuid', validateBody(loanUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json({ loan: await loans.update(uuidOf(req), req.body, userOf(req)) });
  }));

  /** DELETE /api/loans/:uuid: the loan, its rates and its plans; its account, bill, transactions and documents stay. */
  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await loans.delete(uuidOf(req), userOf(req));
    res.json({ message: 'Loan deleted' });
  }));

  /** GET /api/loans/:uuid/payments?limit: the latest payments under its bill, each split into interest, escrow and principal. */
  router.get('/:uuid/payments', validateQuery(loanPaymentsQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await loans.payments(uuidOf(req), parsedQuery(req, loanPaymentsQuery).limit ?? 60));
  }));

  /** GET /api/loans/:uuid/what-if: the loan paid another way, nothing saved (loanWhatIfQuery). */
  router.get('/:uuid/what-if', validateQuery(loanWhatIfQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await loans.whatIf(uuidOf(req), parsedQuery(req, loanWhatIfQuery)));
  }));

  /** POST /api/loans/:uuid/plans: save a payoff plan. */
  router.post('/:uuid/plans', validateBody(loanPlanCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json({ loan: await loans.addPlan(uuidOf(req), req.body, userOf(req)) });
  }));

  /** POST /api/loans/:uuid/plans/:planUuid/use: the bill's default monthly amount becomes the plan's payment. */
  router.post('/:uuid/plans/:planUuid/use', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json({ loan: await loans.usePlan(uuidOf(req), String(req.params.planUuid), userOf(req)) });
  }));

  /** DELETE /api/loans/:uuid/plans/:planUuid: the plan; the bill keeps its amount. */
  router.delete('/:uuid/plans/:planUuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json({ loan: await loans.deletePlan(uuidOf(req), String(req.params.planUuid), userOf(req)) });
  }));

  /** POST /api/loans/:uuid/image: its picture (multipart field `image`), in place of the one it had. */
  router.post('/:uuid/image', upload.single('image'), refuseNulFields, tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!req.file) {
      res.status(400).json({ error: 'No image file provided', code: 'VALIDATION_ERROR' });
      return;
    }
    res.json({ loan: await loans.setImage(uuidOf(req), req.file, userOf(req)) });
  }));

  /** DELETE /api/loans/:uuid/image */
  router.delete('/:uuid/image', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json({ loan: await loans.deleteImage(uuidOf(req)) });
  }));

  // The loan's documents (its note, its statements): in the documents library, in the Loans folder by default.
  addDocumentRoutes(router, LOAN_DOCUMENTS, logger);

  return router;
}
