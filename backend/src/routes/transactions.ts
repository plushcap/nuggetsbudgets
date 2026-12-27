import { Router, Response } from 'express';
import { setTransactionActivity } from '../services/activity/setActivity.js';
import { setTransactionTaxType } from '../services/dividends/taxTypes.js';
import { tenantHandler, AuthenticatedRequest } from '../utils/routeHandler.js';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import {
  transactionCreateSchema,
  bulkTransactionsCreateSchema,
  transactionBulkTagSchema,
  transactionBulkUpdateSchema,
  transactionListQuerySchema,
  transactionNeighboursQuerySchema,
  transactionPageQuerySchema,
  transactionSplitSchema,
  transactionUnsplitQuerySchema,
  transactionUpdateSchema,
  type BulkTransactionsCreateInput,
  type TransactionBulkTagInput,
  type TransactionBulkUpdateInput,
  type TransactionCreateInput,
  type TransactionSplitInput,
  type TransactionUpdateInput,
} from '@nuggets/shared';
import { bodyKeys, createLogger } from '../utils/logger.js';
import { toCents } from '../utils/money.js';
import {
  addTagsToTransactions,
  addTransactionTag,
  bulkCreateTransactions,
  bulkUpdateTransactions,
  createTransaction,
  deleteTransaction,
  transactionDetailOrRefuse,
  listTransactions,
  listTransactionsPage,
  removeTransactionTag,
  splitTransaction,
  transactionNeighbours,
  unsplitTransaction,
  updateTransaction,
  type SplitInput,
} from '../services/transactions/index.js';
import { transactionCategorySetSchema, transactionActivitySetSchema, transactionTaxTypeSetSchema, type TransactionCategorySetInput, type TransactionActivitySetBody, type TransactionTaxTypeSetInput } from '@nuggets/shared';
import { setTransactionCategory } from '../services/transactions/categories.js';

/**
 * /api/transactions. Each handler reads and checks its input, calls the transactions
 * service (services/transactions/), and shapes the answer; a refusal the service
 * throws (a TransactionRefusal, a 409 TRANSACTION_BUSY) and any other error propagate
 * to the route wrapper, which answers them. The handler runs in the request's tenant
 * transaction, which an answer of 400 or more, or an error, rolls back.
 */

import { addDocumentRoutes } from './documents.js';
import { TRANSACTION_DOCUMENTS } from '../services/attachments/documents.js';

const logger = createLogger({ service: 'TransactionsRoute' });

export function createTransactionsRoutes(): Router {
  const router = Router();

  // Get all transactions with optional filtering (at most TRANSACTION_LIST_MAX of them).
  // Number and date filters are checked first: a value that isn't one is 400.
  router.get('/', validateQuery(transactionListQuerySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { limit, ...filters } = parsedQuery(req, transactionListQuerySchema);
    const { rows, truncated } = await listTransactions(filters, limit);

    // The body stays a plain array, so a truncated list says so in a header,
    // and the log shows a caller that needs filters or pagination.
    if (truncated) {
      res.setHeader('X-Result-Truncated', 'true');
      logger.warn(
        { limit, filters: bodyKeys(req.query) },
        'GET /transactions hit the row cap; result may be truncated — caller should add filters or use /paginated',
      );
    }
    res.json(rows);
  }));

  // One page of transactions (the transactions and tasks pages)
  router.get('/paginated', validateQuery(transactionPageQuerySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { page, limit, ...filters } = parsedQuery(req, transactionPageQuerySchema);
    const { transactions, total } = await listTransactionsPage(filters, limit, (page - 1) * limit);
    res.json({
      transactions,
      pagination: { total, totalPages: Math.ceil(total / limit), page, limit },
    });
  }));

  // Get transaction by UUID
  router.get('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await transactionDetailOrRefuse(String(req.params.uuid)));
  }));

  // The transactions above and below one in the paged list with these filters (the detail
  // page's previous and next). The filters are /paginated's, checked the same way.
  router.get('/:uuid/neighbours', validateQuery(transactionNeighboursQuerySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await transactionNeighbours(String(req.params.uuid), parsedQuery(req, transactionNeighboursQuerySchema)));
  }));

  // What a person says the transaction is for taxes, or (null) back to what is found.
  router.put('/:uuid/tax-type', validateBody(transactionTaxTypeSetSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await setTransactionTaxType(String(req.params.uuid), req.body as TransactionTaxTypeSetInput, req.user.userId));
  }));

  // What a person says the transaction is in its investment account, or (null) back to what is found.
  router.put('/:uuid/activity', validateBody(transactionActivitySetSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await setTransactionActivity(String(req.params.uuid), req.body as TransactionActivitySetBody, req.user.userId));
  }));

  // A person's category for the transaction, or (null) back to the rules and its budget item's.
  router.put('/:uuid/category', validateBody(transactionCategorySetSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { category_uuid } = req.body as TransactionCategorySetInput;
    res.json(await setTransactionCategory(String(req.params.uuid), category_uuid, req.user.userId));
  }));

  // Apply tag to transaction
  router.post('/:uuid/tags/:tagUuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await addTransactionTag(String(req.params.uuid), String(req.params.tagUuid), req.user.userId);
    res.json({ success: true });
  }));

  // Remove tag from transaction
  router.delete('/:uuid/tags/:tagUuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await removeTransactionTag(String(req.params.uuid), String(req.params.tagUuid), req.user.userId);
    res.json({ success: true });
  }));

  // Put several tags on several transactions at once: all of them, or (a uuid that names
  // nothing in this ledger: 400 INVALID_REFERENCE) none.
  router.post('/bulk/tags', validateBody(transactionBulkTagSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { transactionUuids, tagUuids } = req.body as TransactionBulkTagInput;
    res.json(await addTagsToTransactions(transactionUuids, tagUuids, req.user.userId));
  }));

  // Bulk update transactions (review status, envelope, assignee) - MUST come before :uuid route
  router.put('/bulk', validateBody(transactionBulkUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { transactionUuids, updates } = req.body as TransactionBulkUpdateInput;
    res.json(await bulkUpdateTransactions(transactionUuids, updates));
  }));

  // Update transaction by UUID. The body is checked by transactionUpdateSchema: a
  // date that wasn't a real day, or a field of the wrong kind, reached the UPDATE (a 500).
  router.put('/:uuid', validateBody(transactionUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateTransaction(String(req.params.uuid), req.body as TransactionUpdateInput));
  }));

  // Create transaction
  router.post('/', validateBody(transactionCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const transaction = await createTransaction(req.body as TransactionCreateInput);
    res.status(201).json({ message: 'Transaction created successfully', transaction });
  }));

  // Bulk-create transactions (agent-driven statement/CSV backfill): see bulkCreateTransactions.
  router.post('/bulk', validateBody(bulkTransactionsCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const result = await bulkCreateTransactions(req.body as BulkTransactionsCreateInput);
    res.status(result.dry_run ? 200 : 201).json(result);
  }));

  // Delete transaction
  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteTransaction(String(req.params.uuid));
    res.json({ message: 'Transaction deleted successfully' });
  }));

  // Split a transaction into multiple budget allocations (or re-split one). The body is
  // checked by transactionSplitSchema: two splits or more, each amount whole cents.
  router.post('/:uuid/split', validateBody(transactionSplitSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { splits, unlink_bills: unlinkBills = false } = req.body as TransactionSplitInput;
    const splitCents = splits.map((split) => {
      const cents = toCents(split.amount);
      // transactionSplitSchema refuses an amount toCents can't read.
      if (cents === null) throw new Error('A split amount passed the schema but is not whole cents');
      return cents;
    });
    res.json(await splitTransaction(String(req.params.uuid), splits as SplitInput[], splitCents, req.user.userId, { unlinkBills }));
  }));

  // Unsplit a transaction (remove all children and restore parent)
  router.delete('/:uuid/unsplit', validateQuery(transactionUnsplitQuerySchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { unlink_bills: unlinkBills } = parsedQuery(req, transactionUnsplitQuerySchema);
    res.json(await unsplitTransaction(String(req.params.uuid), { unlinkBills }));
  }));

  // Its documents: listed, uploaded (into its kind's folder by default), added as base64.
  addDocumentRoutes(router, TRANSACTION_DOCUMENTS, logger);

  return router;
}
