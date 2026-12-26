import { Router, type Request, type Response } from 'express';
import { DIVIDEND_YEARS, dividendStatementSchema } from '@nuggets/shared';
import { validateBody } from '../middleware/validate.js';
import { deleteDividendStatement, dividendYear, setDividendStatement } from '../services/dividends/dividendYear.js';
import { DividendError } from '../services/dividends/dividendErrors.js';
import { tenantHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';

function yearOf(req: Request): number {
  const text = String(req.params.year);
  const year = /^\d{4}$/.test(text) ? Number(text) : NaN;
  if (!(year >= DIVIDEND_YEARS.min && year <= DIVIDEND_YEARS.max)) throw new DividendError(400, 'INVALID_YEAR', `The year must be from ${DIVIDEND_YEARS.min} to ${DIVIDEND_YEARS.max}.`);
  return year;
}

/**
 * The dividends of a tax year (/api/dividends; services/dividends). Any member reads and writes
 * them. A person's answer about one transaction is PUT /api/transactions/:uuid/tax-type, and a
 * security's qualified percent PUT /api/investments/securities/:uuid.
 *
 *   GET        /:year                            what was found, by account and fund, and what to ask
 *   PUT/DELETE /:year/statements/:accountUuid    an account's 1099-DIV; answers the year
 */
export function createDividendRoutes(): Router {
  const router = Router();

  router.get('/:year', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await dividendYear(yearOf(req)));
  }));

  router.put('/:year/statements/:accountUuid', validateBody(dividendStatementSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await setDividendStatement(yearOf(req), String(req.params.accountUuid), req.body, req.user.userId));
  }));

  router.delete('/:year/statements/:accountUuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await deleteDividendStatement(yearOf(req), String(req.params.accountUuid)));
  }));

  return router;
}
