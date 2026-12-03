import { Router } from 'express';
import {
  budgetAmountUpdateSchema,
  budgetEventsQuery,
  budgetItemCreateSchema,
  budgetItemMatchingRuleCountsQuery,
  budgetItemMatchingRuleOrderSchema,
  budgetItemMatchingRuleSchema,
  budgetItemMatchingRulesQuery,
  budgetItemUpdateSchema,
  budgetPeriodCreateSchema,
  budgetPeriodItemsQuery,
  budgetPeriodsQuery,
  budgetRuleBulkActiveSchema,
  budgetItemDeletionReportQuery,
  budgetItemDeletionSchema,
  deletionDeleteAttachmentsSchema,
  deletionMoveAttachmentsSchema,
  deletionMoveBalanceSchema,
  deletionMoveTransfersSchema,
  deletionReassignTransactionsSchema,
  mergeBudgetItemSchema,
  type BudgetRuleBulkActiveInput,
} from '@nuggets/shared';
import BudgetService from '../services/BudgetService.js';
import { tenantHandler, tenantNetworkHandler, AuthenticatedRequest } from '../utils/routeHandler.js';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import { requireTenantAdmin, type TenantRequest } from '../middleware/tenant.js';
import { BudgetItemArchiveService } from '../services/budgetItems/BudgetItemArchiveService.js';
import { BudgetItemDeletionFixes } from '../services/budgetItems/BudgetItemDeletionFixes.js';
import { deletionReport } from '../services/budgetItems/BudgetItemDeletionReport.js';
import { BudgetItemDeletionService } from '../services/budgetItems/BudgetItemDeletionService.js';
import { createBudgetItem, listBudgetItems, updateBudgetItem } from '../services/budgetItems/BudgetItemEditor.js';
import { BudgetItemMatchingRules } from '../services/budgetItems/BudgetItemMatchingRules.js';
import { setRulesActive } from '../services/budgetItems/BudgetItemRuleBulk.js';
import { findRuleConflicts } from '../services/budgetItems/BudgetItemRuleConflicts.js';
import { BudgetItemRuleMatchCounts } from '../services/budgetItems/BudgetItemRuleMatchCounts.js';
import { BudgetItemRuleOrder } from '../services/budgetItems/BudgetItemRuleOrder.js';
import {
  budgetEvents,
  budgetPeriodItems,
  budgetPeriodSummary,
  envelopeTransfers,
  envelopeBalanceThroughPeriod,
  listBudgetPeriods,
} from '../services/budgetPeriods/BudgetPeriodReads.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger({ service: 'BudgetsRoute' });

/**
 * /api/budgets: budget items, budget periods and their items, the budget event log, and
 * the budget items' matching rules. Each route checks its input (a shared
 * schema) and calls a service: BudgetService for every change to budget data (the only
 * writer of the event log), services/budgetPeriods/ for the period reads,
 * services/budgetItems/ for the items and their rules. The services take no pool: they run
 * on the request's tenant transaction. A refusal they throw (not found 404, a value they
 * can't take 400, a change the item's money doesn't allow 409) propagates to the route
 * wrapper, which answers it and rolls back what was written.
 */
export function createBudgetRoutes(): Router {
  const router = Router();
  const budgetService = new BudgetService();
  const archives = new BudgetItemArchiveService();
  const deletions = new BudgetItemDeletionService();
  const fixes = new BudgetItemDeletionFixes(budgetService);
  const rules = new BudgetItemMatchingRules();
  const ruleOrder = new BudgetItemRuleOrder();
  const ruleCounts = new BudgetItemRuleMatchCounts();

  // ====================================================================
  // BUDGET ITEMS ENDPOINTS
  // ====================================================================

  // Get all budget items
  router.get('/items', tenantHandler(async (_req: AuthenticatedRequest, res) => {
    res.json(await listBudgetItems());
  }));

  // Create budget item. budgetItemCreateSchema (shared) checks its name, vocabulary and
  // dates; the other fields pass through.
  router.post('/items', validateBody(budgetItemCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.status(201).json(await createBudgetItem(req.body, req.user.userId));
  }));

  // Update budget item: the fields sent, under the item's row lock (BudgetItemEditor).
  router.put('/items/:uuid', validateBody(budgetItemUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    const uuid = String(req.params.uuid);
    logger.info({ uuid, updateKeys: Object.keys(req.body) }, 'Updating budget item');
    res.json(await updateBudgetItem(uuid, req.body, req.user.userId));
  }));

  /**
   * What archiving, deleting or merging an item touches: its transactions,
   * rules, budget history and envelope balance.
   * GET /api/budgets/items/:uuid/usage
   */
  router.get('/items/:uuid/usage', tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await archives.usage(String(req.params.uuid)));
  }));

  /**
   * Archive: hide it everywhere new work happens, keeping its history. An
   * envelope with a balance is refused (409).
   * POST /api/budgets/items/:uuid/archive
   */
  router.post('/items/:uuid/archive', tenantHandler(async (req: AuthenticatedRequest, res) => {
    await archives.archive(String(req.params.uuid), req.user.userId);
    res.json({ message: 'Budget item archived' });
  }));

  /** POST /api/budgets/items/:uuid/restore */
  router.post('/items/:uuid/restore', tenantHandler(async (req: AuthenticatedRequest, res) => {
    await archives.restore(String(req.params.uuid), req.user.userId);
    res.json({ message: 'Budget item restored' });
  }));

  /**
   * Move its transactions (and rules) to another item of the same kind, then archive it
   * (409 BUDGET_ITEM_KIND_MISMATCH for one of another kind).
   * POST /api/budgets/items/:uuid/merge — Body: { into_uuid, move_rules? }
   */
  router.post('/items/:uuid/merge', validateBody(mergeBudgetItemSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await archives.merge(String(req.params.uuid), req.body.into_uuid, req.body.move_rules, req.user.userId));
  }));

  /**
   * Delete an item nothing references. One with transactions or budget
   * history is refused (409): archive or merge it, or review its delete
   * (GET /item-deletion/report), which lists what to fix first.
   * DELETE /api/budgets/items/:uuid
   */
  router.delete('/items/:uuid', tenantHandler(async (req: AuthenticatedRequest, res) => {
    await archives.delete(String(req.params.uuid), req.user.userId);
    res.json({ message: 'Budget item deleted successfully' });
  }));

  // ====================================================================
  // DELETING BUDGET ITEMS WITH HISTORY
  // ====================================================================

  /**
   * What deleting the items would do: what blocks it, with what each fix needs, and what goes
   * with them (BudgetItemDeletionReport). Any member; `may_delete` says whether the caller may
   * run the delete (a ledger admin).
   * GET /api/budgets/item-deletion/report?items=<uuid>,<uuid>
   */
  router.get('/item-deletion/report', validateQuery(budgetItemDeletionReportQuery), tenantHandler(async (req: AuthenticatedRequest, res) => {
    const { items } = parsedQuery(req, budgetItemDeletionReportQuery);
    res.json(await deletionReport(items, (req as TenantRequest).tenant?.isAdmin === true));
  }));

  /**
   * Delete the items and everything that goes with them, once nothing blocks it (409
   * BUDGET_ITEM_DELETE_BLOCKED with the fresh report otherwise). A ledger admin's: a member
   * deletes only an item nothing references (DELETE /items/:uuid).
   * POST /api/budgets/item-deletion — Body: { items: [uuid, …] }
   */
  router.post('/item-deletion', requireTenantAdmin, validateBody(budgetItemDeletionSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await deletions.delete(req.body.items, req.user.userId));
  }));

  /** Move the item's transactions (not the ones a closed month keeps) to an item of the same kind. */
  router.post('/items/:uuid/deletion-fixes/reassign-transactions', validateBody(deletionReassignTransactionsSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await fixes.reassignTransactions(String(req.params.uuid), req.body.into_uuid, req.user.userId));
  }));

  /** Unfile the item's transactions (not the ones a closed month keeps): no budget item, back to review. */
  router.post('/items/:uuid/deletion-fixes/unfile-transactions', tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await fixes.unfileTransactions(String(req.params.uuid), req.user.userId));
  }));

  /** Move the envelope's money left to an envelope of the same kind, in the current open period; `preview` changes nothing. */
  router.post('/items/:uuid/deletion-fixes/move-balance', validateBody(deletionMoveBalanceSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await fixes.moveBalance(String(req.params.uuid), req.body.into_uuid, req.user.userId, req.body.preview));
  }));

  /** Move the attachments named to another budget item. */
  router.post('/items/:uuid/deletion-fixes/move-attachments', validateBody(deletionMoveAttachmentsSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await fixes.moveAttachments(String(req.params.uuid), req.body.into_uuid, req.body.attachment_uuids, req.user.userId));
  }));

  /** Delete the attachments named (their files once that has committed); one on something else too is only taken off the item. */
  router.post('/items/:uuid/deletion-fixes/delete-attachments', validateBody(deletionDeleteAttachmentsSchema), tenantNetworkHandler(async (req: AuthenticatedRequest, res, tenantId) => {
    res.json(await fixes.deleteAttachments(tenantId, String(req.params.uuid), req.body.attachment_uuids, req.user.userId));
  }));

  /** Move the item's side of the budget moves named to an item of the same kind, in the same period; `preview` changes nothing. */
  router.post('/items/:uuid/deletion-fixes/move-transfers', validateBody(deletionMoveTransfersSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await fixes.moveTransfers(String(req.params.uuid), req.body.into_uuid, req.body.event_uuids, req.user.userId, req.body.preview));
  }));

  // ====================================================================
  // BUDGET PERIODS ENDPOINTS
  // ====================================================================

  // Get all budget periods; ?open=true: only the ones a transaction can be filed under
  // (not closed, not archived).
  router.get('/periods', validateQuery(budgetPeriodsQuery), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await listBudgetPeriods(parsedQuery(req, budgetPeriodsQuery).open === true));
  }));

  // Get budget period summary
  router.get('/periods/:uuid/summary', tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json({ summary: await budgetPeriodSummary(String(req.params.uuid)) });
  }));

  // Create budget period: the period's row, and how many items it was given. It takes in
  // the month's transactions that have no period yet (not one a member took out of a period),
  // as POST /api/budget-periods does (the same BudgetService.createMonthPeriod). A month that
  // has its period is a 409 (BudgetPeriodExistsError).
  //
  // Note: this app is transaction-based; envelope rollover doesn't apply. The SQL
  // function `create_budget_period_with_items` still has a `p_auto_rollover` parameter,
  // which changes nothing (every item's `starting` is 0 either way), so the service doesn't
  // pass it. POST /api/budget-periods still checks an `auto_rollover` in its body (true or
  // false, else 400) and ignores it.
  router.post('/periods', validateBody(budgetPeriodCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    const { period, budgetItemsCreated } = await budgetService.createMonthPeriod(req.body.year, req.body.month, req.user.userId);
    res.status(201).json({ ...period, budgetItemsCreated });
  }));

  // Get budget period items: every item's row with its figures, or one item's
  // (?budget_item_uuid=, which computes only its row).
  router.get('/periods/:uuid/items', validateQuery(budgetPeriodItemsQuery), tenantHandler(async (req: AuthenticatedRequest, res) => {
    const { budget_item_uuid } = parsedQuery(req, budgetPeriodItemsQuery);
    res.json({ success: true, data: await budgetPeriodItems(String(req.params.uuid), budget_item_uuid) });
  }));

  // Get envelope account transfers for a budget period
  router.get('/periods/:uuid/envelope-transfers', tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json({ success: true, data: await envelopeTransfers(String(req.params.uuid)) });
  }));

  // Each envelope account's money through a budget period, as its envelopes count it
  router.get('/periods/:uuid/envelope-balance', tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json({ success: true, data: await envelopeBalanceThroughPeriod(String(req.params.uuid)) });
  }));

  // ====================================================================
  // BUDGET PERIOD ITEMS ENDPOINTS
  // ====================================================================

  // Update budget period item budget amount: recorded as an event of the difference.
  router.put('/period-items/:uuid/budget', validateBody(budgetAmountUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await budgetService.setPeriodItemBudget(String(req.params.uuid), req.body.amount, req.user.userId, req.body.description));
  }));

  // ====================================================================
  // BUDGET EVENTS ENDPOINT
  // ====================================================================

  // Get budget events history: GET /api/budgets/events?budget_item_uuid=&period_uuid=&limit=
  // Answers { success, data } with BudgetService's event rows (the
  // bill page sent uuids, which were ignored, and read `data` off a bare array).
  router.get('/events', validateQuery(budgetEventsQuery), tenantHandler(async (req: AuthenticatedRequest, res) => {
    const { budget_item_uuid, period_uuid, limit } = parsedQuery(req, budgetEventsQuery);
    res.json({ success: true, data: await budgetEvents({ budgetItemUuid: budget_item_uuid, periodUuid: period_uuid, limit }) });
  }));

  // ============================================================================
  // BUDGET ITEM MATCHING RULES ENDPOINTS
  // ============================================================================

  // Get budget item matching rules: the active ones, or one item's.
  router.get('/item-matching-rules', validateQuery(budgetItemMatchingRulesQuery), tenantHandler(async (req: AuthenticatedRequest, res) => {
    const { budget_item_uuid, budget_item_id } = parsedQuery(req, budgetItemMatchingRulesQuery);
    res.json(await rules.list({ budgetItemUuid: budget_item_uuid, budgetItemId: budget_item_id }));
  }));

  // How many recent transactions the rules match, one item's or all: the Rules page's test panel.
  // Its counting runs outside a transaction (the regex worker may take a while), reading in a short one.
  router.get('/item-matching-rules/match-counts', validateQuery(budgetItemMatchingRuleCountsQuery), tenantNetworkHandler(async (req: AuthenticatedRequest, res, tenantId) => {
    const { budget_item_uuid } = parsedQuery(req, budgetItemMatchingRuleCountsQuery);
    res.json(await ruleCounts.counts(tenantId, { budgetItemUuid: budget_item_uuid }));
  }));

  // Put one budget item's rules in a new order (every rule of the item, by uuid): their priorities follow it.
  router.put('/items/:uuid/matching-rule-order', validateBody(budgetItemMatchingRuleOrderSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await ruleOrder.reorder(String(req.params.uuid), req.body.rule_uuids));
  }));

  // Create budget item matching rule
  router.post('/item-matching-rules', validateBody(budgetItemMatchingRuleSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.status(201).json(await rules.create(req.body));
  }));

  // Update budget item matching rule: the body replaces it, checked as a new rule is.
  router.put('/item-matching-rules/:uuid', validateBody(budgetItemMatchingRuleSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await rules.update(String(req.params.uuid), req.body));
  }));

  // Delete budget item matching rule
  router.delete('/item-matching-rules/:uuid', tenantHandler(async (req: AuthenticatedRequest, res) => {
    await rules.delete(String(req.params.uuid));
    res.status(204).send();
  }));

  // Where two rules for different budget items match the same transaction: the Budget matching page's warnings.
  router.get('/item-matching-rules/conflicts', tenantHandler(async (_req: AuthenticatedRequest, res) => {
    res.json(await findRuleConflicts());
  }));

  // Pause or resume several rules at once (by uuid, all or none).
  router.put('/item-matching-rules/bulk/active', validateBody(budgetRuleBulkActiveSchema), tenantHandler(async (req: AuthenticatedRequest, res) => {
    const { rule_uuids, is_active } = req.body as BudgetRuleBulkActiveInput;
    res.json(await setRulesActive(rule_uuids, is_active));
  }));

  return router;
}
