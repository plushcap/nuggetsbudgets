import { Router, type Response } from 'express';
import {
  paymentCardSchema,
  storeCreateSchema,
  storeOrderChargeUpdateSchema,
  storeOrderImportSchema,
  storeOrderItemBudgetsSchema,
  storeOrderListQuery,
  storeOrderMissingQuery,
  storeOrderSplitSchema,
  storeUpdateSchema,
} from '@nuggets/shared';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import { tenantHandler, type AuthenticatedRequest } from '../utils/routeHandler.js';
import { listPaymentCards, savePaymentCard } from '../services/storeOrders/cards.js';
import { importOrders } from '../services/storeOrders/importOrders.js';
import {
  chargeCandidates,
  deleteCharge,
  deleteOrder,
  getOrder,
  listOrders,
  orderOfTransaction,
  setItemBudgets,
  splitByItems,
  transactionsWithoutOrder,
  updateCharge,
} from '../services/storeOrders/storeOrders.js';
import { createStore, deleteStore, listStores, updateStore } from '../services/storeOrders/stores.js';

const uuidOf = (req: AuthenticatedRequest): string => String(req.params.uuid);

/**
 * The stores a household orders from (/api/stores), each with the merchants its charges come in
 * under. Shared data: any member reads and writes it. The MCP tools reach most (TOKEN_ROUTES).
 *
 *   GET/POST /             every store / one more
 *   PUT/DELETE /:uuid      the fields sent / gone, when it has no orders
 */
export function createStoreRoutes(): Router {
  const router = Router();

  router.get('/', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json(await listStores());
  }));

  router.post('/', validateBody(storeCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.status(201).json(await createStore(req.body));
  }));

  router.put('/:uuid', validateBody(storeUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateStore(uuidOf(req), req.body));
  }));

  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteStore(uuidOf(req));
    res.json({ deleted: true, uuid: uuidOf(req) });
  }));

  return router;
}

/**
 * Store orders (/api/store-orders; services/storeOrders): what was bought, linked to the
 * transactions that paid for it.
 *
 *   GET    /                              a page of orders
 *   POST   /import                        orders of a store, each saved once by its number
 *   GET    /missing                       the stores' transactions no order explains
 *   GET/PUT /cards                        the card endings the charges show / whose card one is
 *   GET    /transaction/:transactionUuid  the order a transaction paid for
 *   PATCH/DELETE /charges/:uuid           a charge's transaction, or that it was paid elsewhere / gone
 *   GET    /charges/:uuid/candidates      the transactions it may be
 *   POST   /charges/:uuid/split           its transaction split by the items it paid for
 *   GET/DELETE /:uuid                     one order / gone
 *   PUT    /:uuid/item-budgets            the budget item each product goes under
 */
export function createStoreOrderRoutes(): Router {
  const router = Router();

  router.get('/', validateQuery(storeOrderListQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await listOrders(parsedQuery(req, storeOrderListQuery)));
  }));

  router.post('/import', validateBody(storeOrderImportSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await importOrders(req.body, req.user.userId));
  }));

  router.get('/missing', validateQuery(storeOrderMissingQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await transactionsWithoutOrder(parsedQuery(req, storeOrderMissingQuery)));
  }));

  router.get('/cards', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json(await listPaymentCards());
  }));

  router.put('/cards', validateBody(paymentCardSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await savePaymentCard(req.body));
  }));

  router.get('/transaction/:transactionUuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await orderOfTransaction(String(req.params.transactionUuid)));
  }));

  router.patch('/charges/:uuid', validateBody(storeOrderChargeUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await updateCharge(uuidOf(req), req.body));
  }));

  router.delete('/charges/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await deleteCharge(uuidOf(req)));
  }));

  router.get('/charges/:uuid/candidates', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await chargeCandidates(uuidOf(req)));
  }));

  router.post('/charges/:uuid/split', validateBody(storeOrderSplitSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await splitByItems(uuidOf(req), req.body, req.user.userId));
  }));

  router.get('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await getOrder(uuidOf(req)));
  }));

  router.put('/:uuid/item-budgets', validateBody(storeOrderItemBudgetsSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    res.json(await setItemBudgets(uuidOf(req), req.body));
  }));

  router.delete('/:uuid', tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    await deleteOrder(uuidOf(req));
    res.json({ deleted: true, uuid: uuidOf(req) });
  }));

  return router;
}
