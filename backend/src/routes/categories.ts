import { Router, Response } from 'express';
import { tenantHandler, AuthenticatedRequest } from '../utils/routeHandler.js';
import { parsedQuery, validateBody, validateQuery } from '../middleware/validate.js';
import { categoryCreateSchema, categoryDeleteQuery, categoryUpdateSchema, type CategoryWriteInput } from '@nuggets/shared';
import { createLogger } from '../utils/logger.js';
import { CategoryService } from '../services/categories/CategoryService.js';

const logger = createLogger({ service: 'CategoriesRoute' });

/**
 * A ledger's categories (/api/categories), four levels deep: list (as a tree shows them, each
 * with its parent's uuid, level and side), create (top-level with its designation, or under
 * another with `parent_uuid`), rename, re-designate or move with everything below it (PUT,
 * `parent_uuid`), delete (moving its budget items to another category, or to none, when
 * `?move_to=` says where). The handlers check the body (categoryCreateSchema /
 * categoryUpdateSchema) and call CategoryService; its refusals (CategoryError: not found, a name
 * taken among the siblings, a category in use or with subcategories, a tree past four levels or
 * a cycle, a "goes to" on the wrong side)
 * are answered by the route wrapper. Log lines carry ids, never a category's name.
 */
export function createCategoriesRoutes(): Router {
  const router = Router();
  const categories = new CategoryService();

  router.get('/', tenantHandler(async (_req: AuthenticatedRequest, res: Response) => {
    res.json(await categories.list());
  }));

  router.post('/', validateBody(categoryCreateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const created = await categories.create(req.body as CategoryWriteInput);
    logger.info({ userId: req.user.userId, categoryId: created.id }, 'Category created');
    res.status(201).json(created);
  }));

  router.put('/:uuid', validateBody(categoryUpdateSchema), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const uuid = String(req.params.uuid);
    const updated = await categories.update(uuid, req.body as CategoryWriteInput);
    logger.info({ userId: req.user.userId, categoryUuid: uuid, categoryId: updated.id }, 'Category updated');
    res.json(updated);
  }));

  router.delete('/:uuid', validateQuery(categoryDeleteQuery), tenantHandler(async (req: AuthenticatedRequest, res: Response) => {
    const uuid = String(req.params.uuid);
    const { move_to: moveTo } = parsedQuery(req, categoryDeleteQuery);
    const { id: categoryId, moved } = await categories.remove(uuid, moveTo);
    logger.info({ userId: req.user.userId, categoryUuid: uuid, categoryId, movedBudgetItems: moved }, 'Category deleted');
    res.status(204).send();
  }));

  return router;
}
