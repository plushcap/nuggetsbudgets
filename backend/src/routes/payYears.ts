import { Router, type Request, type Response } from 'express';
import { payYearListQuery, payYearPathYear } from '@nuggets/shared';
import { parsedQuery, validateQuery } from '../middleware/validate.js';
import { requireTenantAdmin } from '../middleware/tenant.js';
import { tenantHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { DomainError } from '../services/domainErrors.js';
import { closePayYear, getPayYear, listPayYears, reopenPayYear } from '../services/payYears/payYears.js';

const param = (req: Request, name: string): string => String(req.params[name]);

/** The path's year, 1970 to 2100 (400 VALIDATION_ERROR otherwise); `:personUuid` is checked by the mount (a malformed one is a 404). */
function pathYear(req: Request): number {
  const parsed = payYearPathYear.safeParse(param(req, 'year'));
  if (!parsed.success) {
    throw new DomainError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'A pay year is a four-digit year.', { field: 'year' });
  }
  return parsed.data;
}

/**
 * A household person's pay years (/api/pay-years, services/payYears): each tax year's pay, made
 * complete from their W-2s where paychecks are missing, compared with their paystubs box by box,
 * and closable. Any member reads them and closes a year that has ended; a ledger admin reopens
 * one. The MCP tools read them (TOKEN_ROUTES); closing and reopening are the app's.
 *
 *   GET  /                              every person's years (or `person`'s), newest first
 *   GET  /:personUuid/:year             one year's summary: the pay, each employer's comparison, the checks
 *   POST /:personUuid/:year/close       closed: its summary saved, its paychecks and W-2s read-only
 *   POST /:personUuid/:year/reopen      opened again (ledger admins)
 */
export function createPayYearRoutes(): Router {
  const router = Router();

  router.get('/', validateQuery(payYearListQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await listPayYears(parsedQuery(req, payYearListQuery)));
  }));

  router.get('/:personUuid/:year', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await getPayYear(param(req, 'personUuid'), pathYear(req)));
  }));

  router.post('/:personUuid/:year/close', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await closePayYear(param(req, 'personUuid'), pathYear(req), req.user.userId));
  }));

  router.post('/:personUuid/:year/reopen', requireTenantAdmin, tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await reopenPayYear(param(req, 'personUuid'), pathYear(req), req.user.userId));
  }));

  return router;
}
