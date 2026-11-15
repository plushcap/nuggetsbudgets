import { Router, Response } from 'express';
import { budgetPeriodManagedCreateSchema, budgetItemTransferSchema, budgetPeriodsQuery } from '@nuggets/shared';
import { tenantHandler, AuthenticatedRequest } from '../utils/routeHandler.js';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import { requireTenantAdmin, type TenantRequest } from '../middleware/tenant.js';
import { BudgetService } from '../services/BudgetService.js';
import { closedPeriodReviewCount, closeEarlierPeriods, closeOutStatus, closePeriod, reopenPeriod, type CloseOutStatus } from '../services/budgetPeriods/periodClose.js';
import { tenantMoneyText } from '../services/tenantMoneyFormat.js';
import {
  budgetPeriodsForManagement,
  periodItemBudgetActivity,
  periodItemTransactions,
} from '../services/budgetPeriods/BudgetPeriodReads.js';

/**
 * /api/budget-periods: the budget-period settings page (its periods with their counts,
 * creating, archiving, restoring and deleting one), the budget page's transfers and item
 * activity, and closing a period: its close-out checks, closing it (a member, once they are
 * done and every earlier period is closed), closing the earlier ones as they are and reopening
 * it (an admin).
 * Each route checks its input (a shared schema) and calls a service:
 * BudgetService for every change to budget data, services/budgetPeriods/ for the reads.
 * A period or period item is named by its uuid. A refusal the service
 * throws (not found 404, a month that has its period or a busy row 409, missing funds
 * 400) propagates to the route wrapper, which answers it and rolls back what was written.
 */
export function createBudgetPeriodRoutes(): Router {
  const router = Router();
  const budgetService = new BudgetService();

  /**
   * GET /api/budget-periods/management
   * Get all budget periods with statistics for management interface, each with its place in
   * the closing order; ?open=true: only the ones a transaction can be filed under (not closed,
   * not archived).
   */
  router.get('/management', validateQuery(budgetPeriodsQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json({
      ...(await budgetPeriodsForManagement(parsedQuery(req, budgetPeriodsQuery).open === true)),
      // Closing earlier months as they are is an admin's (POST /:uuid/close-earlier enforces it).
      may_close_earlier: (req as TenantRequest).tenant?.isAdmin === true,
    });
  }));

  /**
   * POST /api/budget-periods
   * Create a new budget period, taking in the month's transactions that have no period
   * (not one a member took out of a period), unless associate_transactions is false
   */
  router.post('/', validateBody(budgetPeriodManagedCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { year, month, auto_rollover, associate_transactions } = req.body;
    const created = await budgetService.createMonthPeriod(year, month, req.user.userId, {
      autoRollover: auto_rollover,
      associateTransactions: associate_transactions,
    });
    res.status(201).json({
      success: true,
      message: 'Budget period created successfully',
      period_id: created.period.id,
      budget_items_created: created.budgetItemsCreated,
      transactions_associated: created.transactionsAssociated,
    });
  }));

  /**
   * DELETE /api/budget-periods/:uuid
   * Delete a budget period that has no transactions, with its items and budget events. One
   * that has transactions is refused (409 BUDGET_PERIOD_HAS_TRANSACTIONS): archive it instead.
   */
  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const result = await budgetService.deletePeriod(String(req.params.uuid));
    res.json({
      success: true,
      message: `Budget period "${result.name}" deleted successfully`,
      budget_items_deleted: result.budgetItemsDeleted,
      budget_transactions_deleted: result.budgetTransactionsDeleted,
    });
  }));

  /**
   * POST /api/budget-periods/:uuid/archive
   * Archive a budget period: hidden from the period pickers, its transactions and budget kept.
   */
  router.post('/:uuid/archive', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const period = await budgetService.archivePeriod(String(req.params.uuid));
    res.json({ success: true, message: `Budget period "${period.name}" archived`, period });
  }));

  /**
   * POST /api/budget-periods/:uuid/restore
   * Restore an archived budget period to the period pickers.
   */
  router.post('/:uuid/restore', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const period = await budgetService.restorePeriod(String(req.params.uuid));
    res.json({ success: true, message: `Budget period "${period.name}" restored`, period });
  }));

  /**
   * The close-out's answer: the checks, the period's place in the closing order, and what this
   * caller may do: reopen the period (an admin of the ledger, once no later period is closed)
   * and close the earlier ones as they are (an admin too). The routes themselves enforce both.
   */
  const closeOutAnswer = <T extends CloseOutStatus>(req: AuthenticatedRequest, status: T) => {
    const admin = (req as TenantRequest).tenant?.isAdmin === true;
    return {
      ...status,
      may_reopen: admin,
      can_reopen: status.closed && admin && status.reopen_first === null,
      can_close_earlier: admin && status.earlier_closable > 0,
    };
  };

  /**
   * GET /api/budget-periods/closed-review-count
   * How many transactions need review in a closed month (the Home page's warning).
   */
  router.get('/closed-review-count', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json({ count: await closedPeriodReviewCount() });
  }));

  /**
   * GET /api/budget-periods/:uuid/close-out
   * The period's close-out checks, whether it is closed, and why it can't be closed yet.
   */
  router.get('/:uuid/close-out', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(closeOutAnswer(req, await closeOutStatus(String(req.params.uuid))));
  }));

  /**
   * POST /api/budget-periods/:uuid/close
   * Close the period: its budget and transactions become read-only. Refused (409) while an
   * earlier period is open, a close-out check isn't finished, or before its last day has passed.
   */
  router.post('/:uuid/close', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(closeOutAnswer(req, await closePeriod(String(req.params.uuid), req.user.userId)));
  }));

  /**
   * POST /api/budget-periods/:uuid/close-earlier
   * Close every ended, open period before this one as it is, without its close-out checks.
   * Admins of the ledger only. The period named stays open.
   */
  router.post('/:uuid/close-earlier', requireTenantAdmin, tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(closeOutAnswer(req, await closeEarlierPeriods(String(req.params.uuid), req.user.userId)));
  }));

  /**
   * POST /api/budget-periods/:uuid/reopen
   * Reopen a closed period, so it can be changed again. Admins of the ledger only. Refused
   * (409) while a later period is closed: periods are reopened newest first.
   */
  router.post('/:uuid/reopen', requireTenantAdmin, tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(closeOutAnswer(req, await reopenPeriod(String(req.params.uuid), req.user.userId)));
  }));

  /**
   * POST /api/budget-periods/:periodUuid/transfer
   * Transfer money between budget items within a period
   */
  router.post('/:periodUuid/transfer', validateBody(budgetItemTransferSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const result = await budgetService.transferInPeriod(String(req.params.periodUuid), req.body, req.user.userId);
    // The amount recorded, not the text as sent: ".5", "+5" or "5.000" was echoed back, which
    // the answer's own schema refuses.
    res.json({
      success: true,
      message: `Successfully transferred ${await tenantMoneyText(result.amount)} from ${result.fromName} to ${result.toName}`,
      transferUuid: result.eventUuid,
      fromItem: result.fromName,
      toItem: result.toName,
      amount: result.amount,
    });
  }));

  /**
   * GET /api/budget-periods/items/:budgetPeriodItemUuid/budget-activity
   * Get budget activity (transfers, budget updates) for a budget item
   */
  router.get('/items/:budgetPeriodItemUuid/budget-activity', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await periodItemBudgetActivity(String(req.params.budgetPeriodItemUuid)));
  }));

  /**
   * GET /api/budget-periods/items/:budgetPeriodItemUuid/transactions
   * Get actual transactions for a budget item
   */
  router.get('/items/:budgetPeriodItemUuid/transactions', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await periodItemTransactions(String(req.params.budgetPeriodItemUuid)));
  }));

  return router;
}
