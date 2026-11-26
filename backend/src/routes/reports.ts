import { Router, Response } from 'express';
import {
  envelopeBalancesQuery,
  monthlyStatementQuery,
  reimbursableQuery,
  sankeyReportQuery,
  moneyFlowQuery,
  spendingByMerchantQuery,
} from '@nuggets/shared';
import { tenantHandler, AuthenticatedRequest } from '../utils/routeHandler.js';
import { parsedQuery, validateQuery } from '../middleware/validate.js';
import { SankeyReportService } from '../services/reports/SankeyReportService.js';
import { monthlyStatement } from '../services/reports/monthlyStatement.js';
import { spendingByMerchant } from '../services/reports/merchantRanking.js';
import { envelopeBalances } from '../services/reports/envelopeBalances.js';
import { reimbursable } from '../services/reports/reimbursable.js';
import { MoneyFlowService } from '../services/reports/MoneyFlowService.js';

/**
 * The ledger's reports (/api/reports), mounted behind authenticateToken, resolveTenant and
 * requireTenantMember: every member may read them. Each query is parsed with its shared schema
 * (@nuggets/shared reports.ts); the reports are services/reports/'s. A page's CSV is written in
 * the browser from the same answer, so the file holds the figures the page shows.
 */
export function createReportsRoutes(): Router {
  const router = Router();
  const sankey = new SankeyReportService();
  const moneyFlow = new MoneyFlowService();

  router.get('/sankey/:rootTagUuid', validateQuery(sankeyReportQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const q = parsedQuery(req, sankeyReportQuery);
    res.json(await sankey.getReport({
      rootTagUuid: req.params.rootTagUuid as string,
      startDate: q.start_date,
      endDate: q.end_date,
      budgetPeriodUuid: q.budget_period_uuid,
      direction: q.direction,
      includeUntagged: q.include_untagged,
      includeTransfers: q.include_transfers,
      flowMeasureOverride: q.flow_measure_override,
    }));
  }));

  // The money flow by category: the main Sankey.
  router.get('/money-flow', validateQuery(moneyFlowQuery), tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    const q = parsedQuery(_req, moneyFlowQuery);
    res.json(await moneyFlow.getReport({
      startDate: q.start_date,
      endDate: q.end_date,
      budgetPeriodUuid: q.budget_period_uuid,
      flowMeasure: q.flow_measure,
      includeUncategorized: q.include_uncategorized,
      includeTransfers: q.include_transfers,
    }));
  }));

  // One budget period's statement: its income, spending and goals against the plan.
  router.get('/monthly-statement', validateQuery(monthlyStatementQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const q = parsedQuery(req, monthlyStatementQuery);
    res.json(await monthlyStatement(q.budget_period_uuid));
  }));

  // Merchants ranked by net spending over a range of days, a page at a time.
  router.get('/spending-by-merchant', validateQuery(spendingByMerchantQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const q = parsedQuery(req, spendingByMerchantQuery);
    res.json(await spendingByMerchant({ startDate: q.start_date, endDate: q.end_date, page: q.page, limit: q.limit }));
  }));

  // Each envelope's balance at the end of each period up to the one named.
  router.get('/envelope-balances', validateQuery(envelopeBalancesQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const q = parsedQuery(req, envelopeBalancesQuery);
    res.json(await envelopeBalances({ budgetPeriodUuid: q.budget_period_uuid, periods: q.periods }));
  }));

  // A reimbursable tag's spending, money back and what is still owed.
  router.get('/reimbursable', validateQuery(reimbursableQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const q = parsedQuery(req, reimbursableQuery);
    res.json(await reimbursable({ tagUuid: q.tag_uuid, page: q.page, limit: q.limit }));
  }));

  return router;
}
